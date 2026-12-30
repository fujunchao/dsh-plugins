import assert from 'node:assert/strict'
import { test } from 'node:test'

import { installHooks, isEligibleForProjectMode, resolveProject } from '../lib/hooks.js'

const PRESETS = [
  { id: 'standard', name: '标准', order: 1 },
  { id: 'ptc', name: 'PTC 模式', order: 2 },
  { id: 'chat', name: '聊天模式', order: 3 },
  { id: 'cordis', name: '创造模式', order: 4 },
  { id: 'liangshen', name: '梁神模式', order: 5 },
]

function fakePresets({ rows = PRESETS, select, list, defaultId = 'ptc' } = {}) {
  const calls = { select: [], list: 0 }
  return {
    calls,
    service: {
      defaultId,
      async list() {
        calls.list += 1
        if (list !== undefined) return list()
        return rows
      },
      async select(agent, id) {
        calls.select.push({ agent, id })
        if (select !== undefined) return select(agent, id)
        return id
      },
    },
  }
}

function fakeRegistry({ resolveBySession, resolveByPath, workspaces = [], get } = {}) {
  return {
    resolveBySession: resolveBySession ?? (() => undefined),
    resolveByPath: resolveByPath ?? (async () => undefined),
    list: () => workspaces,
    get: get ?? (() => undefined),
  }
}

function memoryStore(mappings = {}) {
  let state = { version: 1, mappings: { ...mappings }, lastApply: null }
  return {
    read: () => ({ state, warning: null }),
    update: (mutate) => {
      state = mutate(state)
      return state
    },
    reportApply: (entry) => {
      state = { ...state, lastApply: entry }
    },
    get lastApply() {
      return state.lastApply
    },
    get state() {
      return state
    },
  }
}

function harness({ mappings = {}, presets, workspaceRegistry, workingDirectory, header = { cwd: 'D:\\work\\proj' }, sessionId = 'sess-1' } = {}) {
  const listeners = new Map()
  const services = { agentPresets: presets, workspaceRegistry, workingDirectory }
  const ctx = {
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    get(name) {
      return services[name]
    },
  }
  const store = memoryStore(mappings)
  const warnings = []
  const logger = { warn: (message) => warnings.push(message) }
  const dispose = installHooks({ ctx, store, logger })
  const agent = { id: sessionId, ctx: { fake: 'agent-ctx' }, session: { id: sessionId, header } }
  const fire = (source = 'startup') => listeners.get('agent/created')({ agent, source })
  return { ctx, store, agent, fire, dispose, warnings, listeners }
}

test('资格过滤：只认真正新建的根会话', () => {
  assert.equal(isEligibleForProjectMode({ source: 'startup', header: {} }), true)
  assert.equal(isEligibleForProjectMode({ source: 'startup', header: null }), true)
  assert.equal(isEligibleForProjectMode({ source: 'startup', header: { origin: 'root', isSeeded: false } }), true)
  assert.equal(isEligibleForProjectMode({ source: 'resume', header: {} }), false)
  assert.equal(isEligibleForProjectMode({ source: 'clear', header: {} }), false)
  assert.equal(isEligibleForProjectMode({ source: 'compact', header: {} }), false)
  assert.equal(isEligibleForProjectMode({ source: 'startup', header: { origin: 'subagent' } }), false)
  assert.equal(isEligibleForProjectMode({ source: 'startup', header: { isSeeded: true } }), false)
})

test('resolveProject：resolveBySession 命中时以工作区为准，不查目录', async () => {
  let byPathCalled = 0
  const registry = fakeRegistry({
    resolveBySession: () => ({ id: 'ws-1', title: '项目一' }),
    resolveByPath: async () => {
      byPathCalled += 1
      return { id: 'ws-other', title: '别的' }
    },
  })
  const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
  const result = await resolveProject({ ctx, session: { id: 's1', header: { cwd: 'D:\\work\\proj' } } })
  assert.deepEqual(result, { workspaceId: 'ws-1', title: '项目一', resolvedBy: 'workspace' })
  assert.equal(byPathCalled, 0)
})

test('resolveProject：resolveBySession 未命中/抛错时退回会话目录 → 项目主目录', async () => {
  const seen = []
  const registry = fakeRegistry({
    resolveBySession: () => {
      throw new Error('boom')
    },
    resolveByPath: async (cwd) => {
      seen.push(cwd)
      return { id: 'ws-dir', title: '按目录' }
    },
  })
  const workingDirectory = { get: () => 'D:\\work\\proj', defaultDirectory: 'D:\\default' }
  const ctx = {
    get: (name) => (name === 'workspaceRegistry' ? registry : name === 'workingDirectory' ? workingDirectory : undefined),
  }
  const warnings = []
  const result = await resolveProject({ ctx, session: { id: 's1', header: {} }, warn: (m) => warnings.push(m) })
  assert.deepEqual(result, { workspaceId: 'ws-dir', title: '按目录', resolvedBy: 'directory' })
  assert.deepEqual(seen, ['D:\\work\\proj'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /按会话解析项目失败/)
})

test('resolveProject：workingDirectory 缺席时用 header.cwd 兜底', async () => {
  const seen = []
  const registry = fakeRegistry({
    resolveByPath: async (cwd) => {
      seen.push(cwd)
      return { id: 'ws-cwd', title: '按 cwd' }
    },
  })
  const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
  const result = await resolveProject({ ctx, session: { id: 's1', header: { cwd: 'D:\\work\\proj' } } })
  assert.equal(result.resolvedBy, 'directory')
  assert.deepEqual(seen, ['D:\\work\\proj'])
})

test('resolveProject：header.cwd 优先于 workingDirectory.get（首轮前两者一致，取更直接的来源）', async () => {
  const seen = []
  const registry = fakeRegistry({
    resolveByPath: async (cwd) => {
      seen.push(cwd)
      return { id: 'ws-cwd', title: '按 cwd' }
    },
  })
  const workingDirectory = { get: () => 'D:\\from-projection', defaultDirectory: 'D:\\default' }
  const ctx = {
    get: (name) => (name === 'workspaceRegistry' ? registry : name === 'workingDirectory' ? workingDirectory : undefined),
  }
  await resolveProject({ ctx, session: { id: 's1', header: { cwd: 'D:\\work\\proj' } } })
  assert.deepEqual(seen, ['D:\\work\\proj'])
})

test('resolveProject：workingDirectory.get 只给出部署默认目录时不被采用（避免把无目录会话误认成项目）', async () => {
  let called = 0
  const registry = fakeRegistry({
    resolveByPath: async () => {
      called += 1
      return { id: 'ws-default', title: '默认目录项目' }
    },
  })
  const workingDirectory = { get: () => 'D:\\default', defaultDirectory: 'D:\\default' }
  const ctx = {
    get: (name) => (name === 'workspaceRegistry' ? registry : name === 'workingDirectory' ? workingDirectory : undefined),
  }
  assert.equal(await resolveProject({ ctx, session: { id: 's1', header: {} } }), null)
  assert.equal(called, 0)
})

test('resolveProject：无工作区服务 / 无匹配 / 目录不存在时返回 null，不抛错', async () => {
  assert.equal(await resolveProject({ ctx: { get: () => undefined }, session: { id: 's1', header: {} } }), null)

  const noMatch = fakeRegistry()
  const ctx1 = { get: (name) => (name === 'workspaceRegistry' ? noMatch : undefined) }
  assert.equal(await resolveProject({ ctx: ctx1, session: { id: 's1', header: { cwd: 'D:\\work\\proj' } } }), null)

  const missingDir = fakeRegistry({
    resolveByPath: async () => {
      throw new Error('ENOENT')
    },
  })
  const ctx2 = { get: (name) => (name === 'workspaceRegistry' ? missingDir : undefined) }
  const warnings = []
  assert.equal(await resolveProject({ ctx: ctx2, session: { id: 's1', header: { cwd: 'D:\\gone' } }, warn: (m) => warnings.push(m) }), null)
  assert.equal(warnings.length, 1)
})

test('命中映射：新建会话调用 agentPresets.select 并记录成功', async () => {
  const presets = fakePresets()
  const registry = fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) })
  const h = harness({ mappings: { 'ws-1': 'liangshen' }, presets: presets.service, workspaceRegistry: registry })
  await h.fire('startup')

  assert.equal(presets.calls.select.length, 1)
  assert.equal(presets.calls.select[0].agent, h.agent)
  assert.equal(presets.calls.select[0].id, 'liangshen')
  assert.equal(h.store.lastApply.ok, true)
  assert.equal(h.store.lastApply.sessionId, 'sess-1')
  assert.equal(h.store.lastApply.workspaceId, 'ws-1')
  assert.equal(h.store.lastApply.projectTitle, '项目一')
  assert.equal(h.store.lastApply.preset, 'liangshen')
  assert.equal(h.store.lastApply.presetName, '梁神模式')
  assert.equal(h.store.lastApply.resolvedBy, 'workspace')
  assert.equal(h.store.lastApply.error, null)
  assert.deepEqual(h.warnings, [])
})

test('未命中映射 / 不在任何项目里：完全不调用 select，也不写记录', async () => {
  const presets = fakePresets()
  const unmapped = harness({
    mappings: { 'ws-other': 'liangshen' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  await unmapped.fire('startup')
  assert.equal(presets.calls.select.length, 0)
  assert.equal(unmapped.store.lastApply, null)

  const outside = harness({
    mappings: { 'ws-1': 'liangshen' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry(),
  })
  await outside.fire('startup')
  assert.equal(presets.calls.select.length, 0)
  assert.equal(outside.store.lastApply, null)
})

test('非新建会话（resume / seeded / 子代理 / clear / compact）：不调用 select，不写记录', async () => {
  for (const [label, source, header] of [
    ['resume', 'resume', { cwd: 'D:\\work\\proj' }],
    ['seeded', 'startup', { cwd: 'D:\\work\\proj', isSeeded: true }],
    ['subagent', 'startup', { cwd: 'D:\\work\\proj', origin: 'subagent' }],
    ['clear', 'clear', { cwd: 'D:\\work\\proj' }],
    ['compact', 'compact', { cwd: 'D:\\work\\proj' }],
  ]) {
    const presets = fakePresets()
    const h = harness({
      mappings: { 'ws-1': 'liangshen' },
      presets: presets.service,
      workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
      header,
    })
    await h.fire(source)
    assert.equal(presets.calls.select.length, 0, `${label} 不应触发 select`)
    assert.equal(h.store.lastApply, null, `${label} 不应写记录`)
  }
})

test('调用方显式指定的模式（如「创建插件」入口传 cordis）优先于项目映射：不调用 select，记录「已跳过」', async () => {
  const presets = fakePresets({ defaultId: 'ptc' })
  const h = harness({
    mappings: { 'ws-1': 'chat' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
    header: { cwd: 'D:\\work\\proj', agentPreset: 'cordis' },
  })
  await h.fire('startup')
  assert.equal(presets.calls.select.length, 0, '显式请求的模式不应被项目映射覆盖')
  assert.equal(h.store.lastApply.ok, true)
  assert.equal(h.store.lastApply.skipped, 'explicit-preset')
  assert.equal(h.store.lastApply.preset, 'cordis')
  assert.equal(h.store.lastApply.error, null)
})

test('header.agentPreset 等于全局默认（= 未显式指定）时，项目映射照常套用', async () => {
  const presets = fakePresets({ defaultId: 'ptc' })
  const h = harness({
    mappings: { 'ws-1': 'chat' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
    header: { cwd: 'D:\\work\\proj', agentPreset: 'ptc' },
  })
  await h.fire('startup')
  assert.equal(presets.calls.select.length, 1)
  assert.equal(presets.calls.select[0].id, 'chat')
  assert.equal(h.store.lastApply.skipped, null)
})

test('全局没有默认模式时，任何非空 header.agentPreset 都视为显式指定', async () => {
  const presets = fakePresets({ defaultId: undefined })
  const h = harness({
    mappings: { 'ws-1': 'chat' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
    header: { cwd: 'D:\\work\\proj', agentPreset: 'standard' },
  })
  await h.fire('startup')
  assert.equal(presets.calls.select.length, 0)
  assert.equal(h.store.lastApply.skipped, 'explicit-preset')
})

test('映射的模式已不存在：不调用 select，记录失败原因，会话创建不被阻断', async () => {
  const presets = fakePresets()
  const h = harness({
    mappings: { 'ws-1': 'ghost' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  await assert.doesNotReject(() => h.fire('startup'))
  assert.equal(presets.calls.select.length, 0)
  assert.equal(h.store.lastApply.ok, false)
  assert.match(h.store.lastApply.error, /ghost.*不存在/)
  assert.equal(h.store.lastApply.preset, 'ghost')
  assert.equal(h.warnings.length, 1)
})

test('映射的模式加载失败（broken）：不调用 select，记录失败原因', async () => {
  const presets = fakePresets({
    rows: [{ id: 'liangshen', name: '梁神模式', broken: 'plugin failed to activate' }],
  })
  const h = harness({
    mappings: { 'ws-1': 'liangshen' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  await assert.doesNotReject(() => h.fire('startup'))
  assert.equal(presets.calls.select.length, 0)
  assert.equal(h.store.lastApply.ok, false)
  assert.match(h.store.lastApply.error, /梁神模式.*加载失败/)
  assert.equal(h.store.lastApply.presetName, '梁神模式')
})

test('select 抛错（locked / 任意异常）：吞掉异常、记录失败原因、不阻断会话创建', async () => {
  for (const [message, pattern] of [
    ['agent-preset/locked: This session has already started', /already started/],
    ['boom', /boom/],
  ]) {
    const presets = fakePresets({
      select: () => {
        throw new Error(message)
      },
    })
    const h = harness({
      mappings: { 'ws-1': 'liangshen' },
      presets: presets.service,
      workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
    })
    await assert.doesNotReject(() => h.fire('startup'))
    assert.equal(presets.calls.select.length, 1)
    assert.equal(h.store.lastApply.ok, false)
    assert.match(h.store.lastApply.error, pattern)
    assert.equal(h.warnings.length, 1)
  }
})

test('宿主没有 agentPresets 服务：记录失败并安静返回', async () => {
  const h = harness({
    mappings: { 'ws-1': 'liangshen' },
    presets: undefined,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  await assert.doesNotReject(() => h.fire('startup'))
  assert.equal(h.store.lastApply.ok, false)
  assert.match(h.store.lastApply.error, /agentPresets/)
})

test('读取模式名册抛错：记录失败，不调用 select', async () => {
  const presets = fakePresets({
    list: () => {
      throw new Error('roster down')
    },
  })
  const h = harness({
    mappings: { 'ws-1': 'liangshen' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  await assert.doesNotReject(() => h.fire('startup'))
  assert.equal(presets.calls.select.length, 0)
  assert.equal(h.store.lastApply.ok, false)
  assert.match(h.store.lastApply.error, /roster down/)
})

test('兜底路径（按目录命中）也记录 resolvedBy=directory', async () => {
  const presets = fakePresets()
  const h = harness({
    mappings: { 'ws-dir': 'ptc' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({
      resolveByPath: async (cwd) => (cwd === 'D:\\work\\proj' ? { id: 'ws-dir', title: '按目录' } : undefined),
    }),
  })
  await h.fire('startup')
  assert.equal(presets.calls.select.length, 1)
  assert.equal(presets.calls.select[0].id, 'ptc')
  assert.equal(h.store.lastApply.ok, true)
  assert.equal(h.store.lastApply.resolvedBy, 'directory')
})

test('store.read 抛错或状态文件异常：监听器仍不向宿主抛错', async () => {
  const presets = fakePresets()
  const listeners = new Map()
  const ctx = {
    on(event, listener) {
      listeners.set(event, listener)
      return () => {}
    },
    get: (name) => (name === 'agentPresets' ? presets.service : name === 'workspaceRegistry' ? fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: 'P' }) }) : undefined),
  }
  const warnings = []
  const dispose = installHooks({
    ctx,
    store: {
      read() {
        throw new Error('disk gone')
      },
      reportApply() {},
    },
    logger: { warn: (m) => warnings.push(m) },
  })
  const agent = { id: 's1', ctx: {}, session: { id: 's1', header: {} } }
  await assert.doesNotReject(() => listeners.get('agent/created')({ agent, source: 'startup' }))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /disk gone/)
  dispose()
})

test('卸载函数会取消 agent/created 监听', () => {
  const presets = fakePresets()
  const h = harness({
    mappings: { 'ws-1': 'liangshen' },
    presets: presets.service,
    workspaceRegistry: fakeRegistry({ resolveBySession: () => ({ id: 'ws-1', title: '项目一' }) }),
  })
  assert.equal(h.listeners.has('agent/created'), true)
  h.dispose()
  assert.equal(h.listeners.has('agent/created'), false)
})
