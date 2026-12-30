import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../lib/index.js'

const PRESETS = [
  { id: 'standard', name: '标准模式', order: 1 },
  { id: 'ptc', name: 'PTC 模式', order: 2 },
  { id: 'chat', name: '聊天模式', order: 3 },
  { id: 'cordis', name: '创造模式', order: 4 },
]

/**
 * 假宿主：模拟 DSH 0.4.0-rc.2 的「新会话」行为（已核对宿主源码）。
 *
 * - `sessionController.create(request)` 是客户端 `sessions.create` 的宿主入口。
 * - 未指定 `agentPreset` 时，Host 使用全局默认 `ptc`。
 * - 工作区里已有空白会话时，Host 复用它：若目标 preset 与已记录的不同，
 *   走 `agentPresets.select` 把记录切到目标（复用路径不触发 `agent/created`）。
 * - 没有空白会话时，Host 新建 Agent，并按 `header.agentPreset = 目标 preset`
 *   触发 `agent/created`（`source: 'startup'`）。
 */
function fakeHost({ mappings = {}, blankPreset = 'ptc', hasBlank = true, registry, presetRows = PRESETS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'project-mode-'))
  const stateFile = join(dir, 'project-mode.json')
  writeFileSync(stateFile, JSON.stringify({ version: 1, mappings, lastApply: null }))
  process.env.DSH_PROJECT_MODE_STATE = stateFile

  const workspaceRows = registry ?? [{ id: 'ws-cz', title: 'cz', path: 'D:\\work\\cz' }]
  const services = {}
  const disposers = []
  const listeners = new Map()
  const session = { id: 'session-blank', header: { cwd: 'D:\\work\\cz' }, preset: blankPreset }
  let blankExists = hasBlank
  let sessionSeq = 0

  const agent = { id: session.id, ctx: { fake: 'agent-ctx' }, session }

  const presets = {
    defaultId: 'ptc',
    calls: { select: [], list: 0 },
    async list() {
      this.calls.list += 1
      return presetRows
    },
    async select(target, id) {
      this.calls.select.push({ agent: target, id })
      target.session.preset = id
      return id
    },
  }

  const workspaceRegistry = {
    resolveBySession: () => undefined,
    resolveByPath: async (cwd) => workspaceRows.find((row) => row.path === cwd),
    list: () => workspaceRows,
    get: (id) => workspaceRows.find((row) => row.id === id),
    environments: { mainDirectory: () => 'D:\\work\\cz' },
  }

  const controller = {
    async create(request) {
      this.lastRequest = request
      const target = request.agentPreset ?? presets.defaultId
      if (blankExists && request.sessionId !== undefined) {
        // reuseLive：同一 Agent，Host 调用 select 切到目标 preset；不发 agent/created。
        if (target !== session.preset) await presets.select(agent, target)
        return { sessionId: session.id, agentPreset: target }
      }
      // 新建：Host 以目标 preset 组装 Agent，header.agentPreset 记录目标 preset。
      sessionSeq += 1
      const fresh = {
        id: `session-new-${sessionSeq}`,
        header: { cwd: request.cwd ?? 'D:\\work\\cz', agentPreset: target },
        preset: target,
      }
      const freshAgent = { id: fresh.id, ctx: {}, session: fresh }
      if (listeners.has('agent/created')) {
        await listeners.get('agent/created')({ agent: freshAgent, source: 'startup' })
      }
      return { sessionId: fresh.id, agentPreset: fresh.preset }
    },
  }

  Object.assign(services, { agentPresets: presets, workspaceRegistry, sessionController: controller })

  const ctx = {
    logger: { warn() {}, info() {} },
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      if (!deps.every((name) => services[name] !== undefined)) return () => {}
      return callback(ctx)
    },
    get(name) {
      return services[name]
    },
    webServer: undefined,
  }

  const originalCreate = controller.create
  apply(ctx)

  return {
    controller,
    originalCreate,
    presets,
    session,
    workspaceRegistry,
    stateFile,
    listeners,
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          dispose()
        } catch {
          // 清理期错误不掩盖断言
        }
      }
      delete process.env.DSH_PROJECT_MODE_STATE
      rmSync(dir, { recursive: true, force: true })
    },
    lastApply() {
      return JSON.parse(readFileSync(stateFile, 'utf8')).lastApply
    },
    /** 模拟点击「新会话」：客户端先找到空白会话，再带着它的 id 请求 Host。 */
    newSession(workspaceId = 'ws-cz') {
      return controller.create({ workspaceId, ...(blankExists ? { sessionId: session.id } : {}) })
    },
  }
}

test('复现：新会话复用已有空白会话时，仍应按项目映射切到创造模式（而不是全局默认 ptc）', async () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'cordis' }, blankPreset: 'ptc', hasBlank: true })
  try {
    const created = await host.newSession('ws-cz')
    assert.equal(created.agentPreset, 'cordis', '复用空白会话后应记录为项目映射的模式')
    assert.equal(host.session.preset, 'cordis', '会话的当前 preset 应是创造模式，而不是 ptc')
    const last = host.lastApply()
    assert.equal(last.ok, true)
    assert.equal(last.preset, 'cordis')
    assert.equal(last.workspaceId, 'ws-cz')
    assert.equal(last.skipped, null)
  } finally {
    host.dispose()
  }
})

test('新建会话（工作区没有空白会话）：项目映射生效，且不被记为「显式指定跳过」', async () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'cordis' }, hasBlank: false })
  try {
    const created = await host.newSession('ws-cz')
    assert.equal(created.agentPreset, 'cordis')
    const last = host.lastApply()
    assert.equal(last.ok, true)
    assert.equal(last.skipped, null)
    assert.equal(last.preset, 'cordis')
  } finally {
    host.dispose()
  }
})

test('调用方显式指定的模式优先于项目映射（如创造模式入口传 cordis）', async () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'chat' }, hasBlank: false })
  try {
    const created = await host.controller.create({ workspaceId: 'ws-cz', agentPreset: 'cordis' })
    assert.equal(created.agentPreset, 'cordis')
  } finally {
    host.dispose()
  }
})

test('未映射的项目跟随全局默认（ptc），不被注入任何模式', async () => {
  const host = fakeHost({
    mappings: { 'ws-other': 'cordis' },
    hasBlank: true,
    registry: [
      { id: 'ws-cz', title: 'cz', path: 'D:\\work\\cz' },
      { id: 'ws-other', title: 'other', path: 'D:\\work\\other' },
    ],
  })
  try {
    const created = await host.newSession('ws-cz')
    assert.equal(created.agentPreset, 'ptc')
    assert.equal(host.lastApply(), null)
  } finally {
    host.dispose()
  }
})

test('映射的模式不存在：不注入、回退全局默认，并记录失败原因', async () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'ghost' }, hasBlank: true })
  try {
    const created = await host.newSession('ws-cz')
    assert.equal(created.agentPreset, 'ptc')
    const last = host.lastApply()
    assert.equal(last.ok, false)
    assert.match(last.error, /ghost.*不存在/)
  } finally {
    host.dispose()
  }
})

test('映射的模式加载失败（broken）：不注入、回退全局默认，并记录失败原因', async () => {
  const host = fakeHost({
    mappings: { 'ws-cz': 'cordis' },
    hasBlank: true,
    presetRows: [{ id: 'cordis', name: '创造模式', broken: 'plugin failed to activate' }],
  })
  try {
    const created = await host.newSession('ws-cz')
    assert.equal(created.agentPreset, 'ptc')
    const last = host.lastApply()
    assert.equal(last.ok, false)
    assert.match(last.error, /创造模式.*加载失败/)
  } finally {
    host.dispose()
  }
})

test('只给 cwd 的创建请求：按目录解析项目后套用映射', async () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'cordis' }, hasBlank: false })
  try {
    const created = await host.controller.create({ cwd: 'D:\\work\\cz' })
    assert.equal(created.agentPreset, 'cordis')
    const last = host.lastApply()
    assert.equal(last.resolvedBy, 'directory')
    assert.equal(last.preset, 'cordis')
  } finally {
    host.dispose()
  }
})

test('插件卸载后恢复原始 sessionController.create', () => {
  const host = fakeHost({ mappings: { 'ws-cz': 'cordis' } })
  try {
    assert.notEqual(host.controller.create, host.originalCreate, '加载后应安装包装')
    host.dispose()
    assert.equal(host.controller.create, host.originalCreate, '卸载后应恢复原始 create')
  } finally {
    rmSync(join(tmpdir(), 'project-mode-'), { recursive: true, force: true })
  }
})
