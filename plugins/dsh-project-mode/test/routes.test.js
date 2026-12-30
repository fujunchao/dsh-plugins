import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'

import { createStore } from '../lib/state.js'
import { createRoutes, readPresetRoster, readWorkspaces } from '../lib/routes.js'

const ROSTER = {
  presets: [
    { id: 'standard', name: '标准', description: '标准模式', isDefault: false },
    { id: 'ptc', name: 'PTC 模式', description: 'PTC', isDefault: true },
    { id: 'liangshen', name: '梁神模式', description: '双工具起步', isDefault: false },
    { id: 'broken', name: '坏模式', broken: 'plugin failed to activate', isDefault: false },
  ],
}

const WORKSPACES = [
  { id: 'ws-1', title: '项目一', defaultEnvironmentId: 'env-1' },
  { id: 'ws-2', title: '项目二', defaultEnvironmentId: 'env-2' },
]

function makeRegistry(workspaces = WORKSPACES) {
  return {
    list: () => workspaces,
    get: (id) => workspaces.find((workspace) => workspace.id === id),
    environments: {
      mainDirectory: (envId) => (envId === 'env-1' ? 'D:\\work\\one' : envId === 'env-2' ? 'D:\\work\\two' : ''),
    },
  }
}

function makeAgentPresets(overrides = {}) {
  return {
    remoteExportList: async () => ROSTER,
    list: async () => ROSTER.presets,
    ...overrides,
  }
}

function makeHarness(t, { mappings = {}, presets = makeAgentPresets(), registry = makeRegistry(), presetsService = 'present', registryService = 'present', rawFile } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-project-mode-routes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'project-mode.json')
  if (rawFile !== undefined) writeFileSync(file, rawFile, 'utf8')
  const store = createStore(file)
  if (rawFile === undefined && Object.keys(mappings).length > 0) {
    store.update((state) => ({ ...state, mappings }))
  }
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return presetsService === 'present' ? presets : undefined
      if (name === 'workspaceRegistry') return registryService === 'present' ? registry : undefined
      return undefined
    },
  }
  const { handler } = createRoutes({ ctx, store })
  return { ctx, store, file, handler }
}

async function call(handler, method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this.body += Buffer.from(chunk).toString('utf8')
    },
  }
  await handler(req, res)
  let json = null
  if (res.body.length > 0) json = JSON.parse(res.body)
  return { status: res.statusCode, headers: res.headers, json }
}

test('GET /state：返回模式名册、项目（带路径）、映射、孤儿映射与最近应用', async (t) => {
  const h = makeHarness(t, { mappings: { 'ws-1': 'liangshen', 'ws-2': 'ghost', 'ws-gone': 'ptc' } })
  const { status, json } = await call(h.handler, 'GET', '/project-mode/state')
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.deepEqual(json.services, { agentPresets: true, workspaceRegistry: true })
  assert.equal(json.warning, null)
  assert.equal(json.presets.length, 4)
  assert.equal(json.presets.find((p) => p.id === 'broken').broken, 'plugin failed to activate')
  assert.equal(json.defaultPresetId, 'ptc')
  assert.deepEqual(json.workspaces, [
    { id: 'ws-1', title: '项目一', path: 'D:\\work\\one' },
    { id: 'ws-2', title: '项目二', path: 'D:\\work\\two' },
  ])
  assert.deepEqual(json.mappings, [
    { workspaceId: 'ws-1', presetId: 'liangshen', presetName: '梁神模式', valid: true },
    { workspaceId: 'ws-2', presetId: 'ghost', presetName: 'ghost', valid: false },
  ])
  assert.deepEqual(json.orphaned, [{ workspaceId: 'ws-gone', presetId: 'ptc', presetName: 'PTC 模式', valid: true }])
  assert.equal(json.lastApply, null)
})

test('GET /state：空映射是正常状态', async (t) => {
  const h = makeHarness(t)
  const { status, json } = await call(h.handler, 'GET', '/project-mode/state')
  assert.equal(status, 200)
  assert.deepEqual(json.mappings, [])
  assert.deepEqual(json.orphaned, [])
})

test('PUT /mapping：设置映射、覆盖映射、用 null 清除，并落盘', async (t) => {
  const h = makeHarness(t)
  const set = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'liangshen' })
  assert.equal(set.status, 200)
  assert.deepEqual(set.json.mappings, [{ workspaceId: 'ws-1', presetId: 'liangshen', presetName: '梁神模式', valid: true }])
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).mappings['ws-1'], 'liangshen')

  const overwrite = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'ptc' })
  assert.equal(overwrite.status, 200)
  assert.equal(overwrite.json.mappings[0].presetId, 'ptc')

  const cleared = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: null })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.json.mappings, [])
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).mappings, {})
})

test('DELETE /mapping：删除映射；已删除项目的残留映射也能清除', async (t) => {
  const h = makeHarness(t, { mappings: { 'ws-1': 'ptc', 'ws-gone': 'liangshen' } })
  const removed = await call(h.handler, 'DELETE', '/project-mode/mapping', { workspaceId: 'ws-1' })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.json.mappings, [])
  assert.equal(removed.json.orphaned.length, 1)

  const orphan = await call(h.handler, 'DELETE', '/project-mode/mapping', { workspaceId: 'ws-gone' })
  assert.equal(orphan.status, 200)
  assert.deepEqual(orphan.json.orphaned, [])
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).mappings, {})
})

test('PUT /mapping：未知项目 → 400 unknown-workspace，状态不变', async (t) => {
  const h = makeHarness(t)
  const res = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-nope', presetId: 'ptc' })
  assert.equal(res.status, 400)
  assert.equal(res.json.ok, false)
  assert.equal(res.json.error.code, 'unknown-workspace')
  assert.deepEqual(h.store.read().state.mappings, {})
})

test('PUT /mapping：未知模式 → 400 unknown-preset；加载失败的模式 → 400 broken-preset', async (t) => {
  const h = makeHarness(t)
  const unknown = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'ghost' })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'unknown-preset')
  assert.match(unknown.json.error.message, /ghost/)

  const broken = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'broken' })
  assert.equal(broken.status, 400)
  assert.equal(broken.json.error.code, 'broken-preset')
  assert.deepEqual(h.store.read().state.mappings, {})
})

test('PUT /mapping：缺 workspaceId / 非法 JSON → 400', async (t) => {
  const h = makeHarness(t)
  const missing = await call(h.handler, 'PUT', '/project-mode/mapping', { presetId: 'ptc' })
  assert.equal(missing.status, 400)
  assert.equal(missing.json.error.code, 'invalid')

  const badJson = await call(h.handler, 'PUT', '/project-mode/mapping', '{ not json')
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.error.code, 'invalid-json')
})

test('PUT /mapping：presetId 不是字符串/ null → 400，绝不把它当成删除', async (t) => {
  const h = makeHarness(t, { mappings: { 'ws-1': 'ptc' } })
  for (const bad of [5, true, { id: 'ptc' }, ['ptc']]) {
    const res = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: bad })
    assert.equal(res.status, 400)
    assert.equal(res.json.error.code, 'invalid')
    assert.match(res.json.error.message, /presetId/)
  }
  assert.deepEqual(h.store.read().state.mappings, { 'ws-1': 'ptc' }, '非法请求不应改动映射')
})

test('PUT /mapping：请求体是 null / 数组 → 400 invalid（不是 500）', async (t) => {
  const h = makeHarness(t)
  for (const bad of [null, [], 42, { a: 1 }]) {
    const res = await call(h.handler, 'PUT', '/project-mode/mapping', bad)
    assert.equal(res.status, 400)
    assert.equal(res.json.ok, false)
    assert.equal(res.json.error.code, 'invalid')
  }
  assert.deepEqual(h.store.read().state.mappings, {})
})

test('PUT /mapping：超过 1 MB 的请求体 → 413 too-large（客户端能拿到 JSON 信封）', async (t) => {
  const h = makeHarness(t)
  const huge = JSON.stringify({ workspaceId: 'ws-1', presetId: 'ptc', pad: 'x'.repeat(1_100_000) })
  const res = await call(h.handler, 'PUT', '/project-mode/mapping', huge)
  assert.equal(res.status, 413)
  assert.equal(res.json.ok, false)
  assert.equal(res.json.error.code, 'too-large')
  assert.deepEqual(h.store.read().state.mappings, {})
})

test('POST /mapping 不是受支持的方法 → 404', async (t) => {
  const h = makeHarness(t)
  const res = await call(h.handler, 'POST', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'ptc' })
  assert.equal(res.status, 404)
  assert.deepEqual(h.store.read().state.mappings, {})
})

test('没有 agentPresets 服务：GET 标出服务缺席；PUT 设置映射返回 503', async (t) => {
  const h = makeHarness(t, { presetsService: 'absent' })
  const got = await call(h.handler, 'GET', '/project-mode/state')
  assert.equal(got.status, 200)
  assert.equal(got.json.services.agentPresets, false)
  assert.deepEqual(got.json.presets, [])
  assert.equal(got.json.defaultPresetId, null)

  const put = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'ptc' })
  assert.equal(put.status, 503)
  assert.equal(put.json.error.code, 'no-presets')
})

test('没有 workspaceRegistry：GET 列出已有映射但不判孤儿；PUT 返回 400', async (t) => {
  const h = makeHarness(t, { mappings: { 'ws-1': 'ptc' }, registryService: 'absent' })
  const got = await call(h.handler, 'GET', '/project-mode/state')
  assert.equal(got.status, 200)
  assert.equal(got.json.services.workspaceRegistry, false)
  assert.deepEqual(got.json.workspaces, [])
  assert.equal(got.json.mappings.length, 1)
  assert.deepEqual(got.json.orphaned, [])

  const put = await call(h.handler, 'PUT', '/project-mode/mapping', { workspaceId: 'ws-1', presetId: 'ptc' })
  assert.equal(put.status, 400)
  assert.equal(put.json.error.code, 'unknown-workspace')
})

test('状态文件损坏：GET 返回空映射 + warning，不 500', async (t) => {
  const h = makeHarness(t, { rawFile: '{ broken' })
  const got = await call(h.handler, 'GET', '/project-mode/state')
  assert.equal(got.status, 200)
  assert.match(got.json.warning, /状态文件读取失败/)
  assert.deepEqual(got.json.mappings, [])
})

test('readPresetRoster：remoteExportList 缺席时退回 list()，不猜默认', async () => {
  const ctx = { get: () => ({ list: async () => [{ id: 'a', name: 'A' }, { id: 'b' }] }) }
  const roster = await readPresetRoster(ctx)
  assert.deepEqual(roster.presets.map((p) => [p.id, p.name, p.isDefault]), [['a', 'A', false], ['b', 'b', false]])
  assert.equal(roster.defaultPresetId, null)
  assert.equal(roster.error, null)
})

test('readPresetRoster / readWorkspaces：服务抛错时带回错误文案而不是抛出', async () => {
  const roster = await readPresetRoster({ get: () => ({ remoteExportList: async () => { throw new Error('rpc down') } }) })
  assert.match(roster.error, /rpc down/)
  assert.equal(roster.available, true)

  const workspaces = readWorkspaces({ get: () => ({ list: () => { throw new Error('registry down') } }) })
  assert.match(workspaces.error, /registry down/)
  assert.equal(workspaces.available, true)
})

test('未知路由 / 错误方法 → 404', async (t) => {
  const h = makeHarness(t)
  const unknown = await call(h.handler, 'GET', '/project-mode/nope')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'not-found')
  const wrongMethod = await call(h.handler, 'GET', '/project-mode/mapping')
  assert.equal(wrongMethod.status, 404)
})
