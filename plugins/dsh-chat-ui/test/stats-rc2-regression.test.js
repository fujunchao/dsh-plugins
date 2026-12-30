/**
 * 0.3.0-rc.2 真实回归测试：用一段从真实会话日志裁出来的事件切片
 * （`fixtures/rc2-target-slice.json`，保留原事件的字段形状）驱动宿主投影，
 * 再把投影结果 + rc2 实际会给出的 `turn-tail` / `modelSelection` 形状喂给
 * 汇总线组件。
 *
 * 复现用户截图里只出现「用时 / 总 Token / 花费 —」的现场：
 *   - 这一轮里有 3 次 429 重试（`assistant/attempt` 无 provider/model 归因），
 *     于是官方 `tokenUsage.routes` 是 undefined；
 *   - 首步冷启动的 usage 没带 `cacheReadTokens`，官方聚合的 cacheReadTokens 也是 undefined；
 *   - 选择记录/请求头用的是适配器默认强度，`modelSelection` 投影把 reasoningEffort 省掉了；
 *   - 页面重载后 `assistant-step` 的 `finalNode.timing.firstTokenTime` 是 null
 *     （0.4.0-rc.1 起 `finalNode` 更是不再携带 `timing`）；
 *   - 模型 id 是 `deepseek-v4.1-flash-sg`，旧预置价目表里没有它。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import {
  PRESET_PRICES, __applyTurnStats, __initTurnStatsState, apply, inject, turnStatsProjectionDefinition,
} from '../lib/index.js'

const fixture = JSON.parse(
  fs.readFileSync(new URL('./fixtures/rc2-target-slice.json', import.meta.url), 'utf8'),
)

/** 把整段事件按顺序折一遍。 */
function fold(events) {
  let state = __initTurnStatsState()
  for (const event of events) state = __applyTurnStats(state, event)
  return state
}

/** 折出线格式视图。 */
function viewOf(events) {
  return turnStatsProjectionDefinition.wire.view(fold(events))
}

test('turnStats 投影：真实 rc2 切片里重试/缺桶/默认强度/重载流都折得出来', () => {
  const state = fold(fixture)
  const turns = turnStatsProjectionDefinition.wire.view(state)
  const turn = turns['1']

  assert.equal(turn.turn, 1)
  assert.equal(turn.provider, 'deepseek')
  assert.equal(turn.model, 'deepseek-v4.1-flash-sg')
  assert.deepEqual(turn.models, ['deepseek-v4.1-flash-sg'])
  // 请求头里写着生效的适配器默认强度；modelSelection 投影里没有这个字段。
  assert.equal(turn.effort, 'max')
  // 首步没有 cacheReadTokens，其他步有：总和照常累加，缺失桶按 0。
  assert.deepEqual(turn.usage, {
    uncachedInputTokens: 55425,
    cacheReadTokens: 693120,
    cacheWriteTokens: 0,
    outputTokens: 1375,
  })
  // 首 token 时间取自落盘的压缩流（重载后 timing.firstTokenTime 会丢；0.4.0-rc.1 起
  // assistant-step.finalNode 已整体不带 timing，投影是均速的唯一来源）。
  assert.equal(turn.decodeTokens, 1375)
  assert.equal(turn.decodeMs, 4824)
  assert.equal(turn.startTime, 1797300729142)
  assert.equal(turn.endTime, 1797305543789)
  assert.equal(turn.steps, 4)

  // 两个 schema 门面接受自己的输出（视图引用必须原样返回，发布对比靠引用）。
  assert.equal(turnStatsProjectionDefinition.stateSchema.parse(state), state)
  assert.equal(turnStatsProjectionDefinition.wire.viewSchema.parse(turns), turns)

  // 不关心的事件必须返回同一个 state 引用，避免无意义发布。
  for (const event of [
    { type: 'tool/call', data: { turn: 1, step: 1 } },
    { type: 'user/message', data: { content: [] } },
    { type: 'session/title', data: {} },
  ]) {
    assert.equal(__applyTurnStats(state, event), state)
  }

  // 状态要能过 JSON 落盘再种回来（session-projection-cache 的持久化前提）。
  const restored = turnStatsProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const next = { type: 'turn/start', seq: 9999, time: 1797305600000, data: { turn: 2 } }
  const after = __applyTurnStats(restored, next)
  assert.equal(after.turns['1'].usage.cacheReadTokens, 693120)
  // 新一轮没有新请求头时继承上一轮最后的请求头（route/effort），不会被清空。
  assert.equal(after.turns['2'].effort, 'max')
  assert.equal(after.turns['2'].provider, 'deepseek')
})

test('turnStats 投影：同一 step 的重试样本按官方替换语义记桶，不重不漏', () => {
  const events = [
    { type: 'turn/start', time: 1000, data: { turn: 1 } },
    { type: 'request/header', time: 1001, data: { header: { config: { provider: 'deepseek', model: 'm', reasoningEffort: 'high' } } } },
    { type: 'step/start', time: 1010, data: { turn: 1, step: 1 } },
    // 第一次尝试：在重试前已经消耗 100/20 并被记入日志。
    { type: 'assistant/attempt', time: 1100, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: 1100, chunk: { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } } }] } },
    { type: 'llm/retry', time: 1110, data: { turn: 1, step: 1 } },
    { type: 'llm/retry-started', time: 1120, data: { turn: 1, step: 1 } },
    // 重试成功：第二笔独立计费，应累加而不是覆盖。
    { type: 'assistant/message', time: 1300, data: { turn: 1, step: 1, usage: { inputTokens: 200, outputTokens: 40, totalTokens: 240, cacheReadTokens: 50 }, message: { source: { provider: 'deepseek', model: 'm' } }, stream: [] } },
  ]
  const turn = viewOf(events)['1']
  assert.deepEqual(turn.usage, {
    uncachedInputTokens: 300,
    cacheReadTokens: 50,
    cacheWriteTokens: 0,
    outputTokens: 60,
  })
  assert.equal(turn.provider, 'deepseek')
  assert.equal(turn.model, 'm')
  assert.equal(turn.effort, 'high')

  // 同一 step 的重复结算（没有 retry-started）按替换处理，不能重复计数。
  const duplicate = [
    { type: 'turn/start', time: 1000, data: { turn: 1 } },
    { type: 'step/start', time: 1010, data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', time: 1100, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: 1100, chunk: { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } } }] } },
    { type: 'assistant/message', time: 1300, data: { turn: 1, step: 1, usage: { inputTokens: 200, outputTokens: 40, totalTokens: 240 }, message: { source: { provider: 'deepseek', model: 'm' } }, stream: [] } },
  ]
  assert.deepEqual(viewOf(duplicate)['1'].usage, {
    uncachedInputTokens: 200,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 40,
  })
})

test('turnStats 投影：预置价目表覆盖默认模型 deepseek-v4.1-flash-sg', () => {
  assert.deepEqual(PRESET_PRICES['deepseek-v4.1-flash-sg'], { input: 0.15, cacheRead: 0.003, output: 0.6 })
  assert.deepEqual(PRESET_PRICES['deepseek-v4.1-flash'], PRESET_PRICES['deepseek-v4.1-flash-sg'])
})

test('宿主 apply 把 turnStats 投影登记进 sessionProjections', async () => {
  assert.deepEqual(inject, ['sessionProjections'])
  const registered = []
  await apply({ sessionProjections: { register: async (definition) => { registered.push(definition); return {} } } })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].key, 'turnStats')
  assert.equal(registered[0].wire.summary, false)
  assert.equal(registered[0].stateVersion, 1)
})

// ---------------------------------------------------------------- 汇总线集成

function reactStub() {
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: 'Fragment',
    useCallback: (fn) => fn,
    useEffect: () => {},
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useSyncExternalStore: (subscribe, read) => read(),
  }
}

function textOf(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) textOf(item, out)
    return out.join(' ')
  }
  if (node === null || node === undefined || node === false) return out.join(' ')
  if (typeof node !== 'object') {
    out.push(String(node))
    return out.join(' ')
  }
  for (const child of node.children ?? []) textOf(child, out)
  return out.join(' ')
}

async function loadEntry() {
  const registrations = []
  globalThis.window = { __ModuleLoader__: { load: (entry) => { registrations.push(entry); return entry } } }
  globalThis.document = {
    createElement: () => ({ dataset: {}, textContent: '' }),
    querySelector: () => null,
    head: { appendChild: () => {} },
  }
  await import('../lib/client.js')
  return registrations[0]
}

function install(entry) {
  const realRequire = (name) => {
    if (name === 'react') return reactStub()
    if (name === 'react-dom') return { createPortal: (child) => child }
    throw new Error('unexpected require: ' + name)
  }
  const exportsObject = entry.factory(realRequire)
  const slotCalls = []
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    locale: { register: () => () => {}, bind: () => (key, params) => (params === undefined ? key : key + ':' + JSON.stringify(params)) },
    slots: {
      inject: (slotName, factory) => factory(),
      register: (registration, component) => { slotCalls.push({ registration, component }); return () => {} },
    },
    configForms: { get: (entryId) => (entryId === 'turn-stats' ? null : null) },
  }
  exportsObject.__sections.stats.apply(ctx)
  const tail = slotCalls.find((call) => call.registration.name === 'conversation.chat.turnTail')
  return { exportsObject, tail }
}

/** 按 rc.1 实际会给出的形状，把切片重建成重载后的 TurnLocation（finalNode 已不带 timing）。 */
function replayTurn() {
  const messages = []
  for (const event of fixture) {
    if (event.type === 'assistant/message') messages.push(event)
  }
  const steps = messages.map((message) => ({
    data: {
      get: (key) => (key === 'assistant-step'
        ? {
          finalNode: {
            usage: message.data.usage,
          },
        }
        : undefined),
    },
  }))
  const startEvent = fixture.find((event) => event.type === 'turn/start')
  const endEvent = fixture.find((event) => event.type === 'turn/end')
  return {
    turn: 1,
    start: startEvent,
    end: endEvent,
    steps,
    data: {
      get: (key) => (key === 'turn-tail'
        ? {
          turn: 1,
          seq: endEvent.seq,
          time: endEvent.time,
          // rc2 `deriveTurnTokenUsage` 在这段事件上的实际输出：routes / 缓存桶都是缺省。
          tokenUsage: { uncachedInputTokens: 55425, outputTokens: 1375, totalTokens: 749920 },
        }
        : undefined),
    },
  }
}

test('汇总线组件：rc2 真实数据下七段齐全，不再只剩用时/Token/花费—', async () => {
  const entry = await loadEntry()
  const { tail } = install(entry)
  const turn = replayTurn()
  const turns = viewOf(fixture)
  const selection = { lastUsed: { provider: 'deepseek', model: 'deepseek-v4.1-flash-sg' }, next: { provider: 'deepseek', model: 'deepseek-v4.1-flash-sg' } }
  const useProjection = (key) => {
    if (key === 'turnStats') return turns
    if (key === 'modelSelection') return selection
    return undefined
  }
  const translate = (key, params) => (params === undefined ? key : key + ':' + JSON.stringify(params))
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { prices: PRESET_PRICES }, revision: 1 }),
    subscribe: () => () => {},
  }
  const text = textOf(tail.component({ turn, t: translate, scope, useProjection }))

  assert.match(text, /model deepseek-v4\.1-flash-sg/)
  assert.match(text, /effort max/)
  assert.match(text, /speed 285 tok\/s/)
  assert.match(text, /duration 1h20m/)
  assert.match(text, /tokens 750K/)
  assert.match(text, /cache 92\.6%/)
  assert.match(text, /cost \$0\.0112/)
  assert.doesNotMatch(text, /cost —/)

  // 投影缺席（旧宿主 / 只刷新页面没重启宿主）时仍能显示模型与花费，
  // 但均速/缓存/默认强度只有投影才能恢复；rc.1 起没有 finalNode.timing 实时兜底。
  const legacyOnly = tail.component({
    turn,
    t: translate,
    scope,
    useProjection: (key) => (key === 'modelSelection' ? selection : undefined),
  })
  const legacyText = textOf(legacyOnly)
  assert.match(legacyText, /model deepseek-v4\.1-flash-sg/)
  assert.match(legacyText, /duration 1h20m/)
  assert.match(legacyText, /tokens 750K/)
  assert.match(legacyText, /cost \$0\.0091/)
  assert.doesNotMatch(legacyText, /speed /)
})
