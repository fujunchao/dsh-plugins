import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStore } from '../lib/state.js'
import {
  decideEffortOnSwitch,
  installHooks,
  isEligibleForDefaults,
  shouldCarryEffort,
  toModelSelection,
} from '../lib/hooks.js'
import { setModelEffort } from '../lib/state.js'
import { createTuner } from '../lib/tune.js'

const tempStore = () => createStore(join(mkdtempSync(join(tmpdir(), 'model-tuning-hooks-')), 'state.json'))

/** 一个够用的假宿主：只实现钩子会碰到的服务。 */
function fakeCtx({ teams, subagents, llm, agents } = {}) {
  const handlers = new Map()
  return {
    handlers,
    logger: { warn() {}, info() {} },
    on(name, fn) {
      handlers.set(name, [...(handlers.get(name) ?? []), fn])
      return () => {}
    },
    get(name) {
      if (name === 'agentTeams') return teams
      if (name === 'subagents') return subagents
      if (name === 'llm') return llm
      if (name === 'agents') return agents
      return undefined
    },
    fire(name, ...args) {
      for (const fn of handlers.get(name) ?? []) return fn(...args)
      return undefined
    },
  }
}

function fakeAgent({ id = 's1', origin = 'user', isSeeded = false, selects = [] } = {}) {
  return {
    id,
    session: { id, header: { origin, isSeeded }, append() {} },
    model: {
      select(selection) {
        selects.push(selection)
      },
      current() {
        return undefined
      },
    },
    selects,
  }
}

test('isEligibleForDefaults：只认新建根会话', () => {
  const base = { source: 'startup', header: { origin: 'user' } }
  assert.equal(isEligibleForDefaults(base), true)
  assert.equal(isEligibleForDefaults({ ...base, source: 'resume' }), false)
  assert.equal(isEligibleForDefaults({ ...base, source: 'compact' }), false)
  assert.equal(isEligibleForDefaults({ ...base, header: { origin: 'subagent' } }), false)
  assert.equal(isEligibleForDefaults({ ...base, header: { origin: 'user', isSeeded: true } }), false)
})

test('shouldCarryEffort：只在"上游自动重置"时成立', () => {
  const supported = ['low', 'medium', 'high', 'max']
  const prev = { provider: 'p', model: 'a', reasoningEffort: 'max' }
  // 换模型、新档位 = 目标默认档、旧档受支持 → 补
  assert.equal(shouldCarryEffort({ prev, next: { provider: 'q', model: 'b', reasoningEffort: 'high' }, supported, defaultEffort: 'high' }), true)
  // 新档位不是默认档 = 用户显式挑的 → 不动
  assert.equal(shouldCarryEffort({ prev, next: { provider: 'q', model: 'b', reasoningEffort: 'low' }, supported, defaultEffort: 'high' }), false)
  // 目标不支持旧档 → 不动
  assert.equal(shouldCarryEffort({ prev, next: { provider: 'q', model: 'b', reasoningEffort: 'high' }, supported: ['low'], defaultEffort: 'high' }), false)
  // 同一个模型内换档 → 不关我们的事
  assert.equal(shouldCarryEffort({ prev, next: { provider: 'p', model: 'a', reasoningEffort: 'high' }, supported, defaultEffort: 'high' }), false)
  // 没有旧档 / 没有默认档 → 不动
  assert.equal(shouldCarryEffort({ prev: { ...prev, reasoningEffort: null }, next: { provider: 'q', model: 'b', reasoningEffort: 'high' }, supported, defaultEffort: 'high' }), false)
  assert.equal(shouldCarryEffort({ prev, next: { provider: 'q', model: 'b', reasoningEffort: 'high' }, supported, defaultEffort: null }), false)
})

test('toModelSelection：档位为 null 时省略该字段', () => {
  assert.deepEqual(toModelSelection({ provider: 'p', model: 'm', reasoningEffort: null }), { provider: 'p', model: 'm' })
  assert.deepEqual(toModelSelection({ provider: 'p', model: 'm', reasoningEffort: 'max' }), { provider: 'p', model: 'm', reasoningEffort: 'max' })
})

test('新会话默认：写入模型选择，并记录 lastApply', async () => {
  const store = tempStore()
  store.update((state) => ({ ...state, defaults: { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }))
  const ctx = fakeCtx()
  const dispose = installHooks({ ctx, store, tuner: createTuner(ctx) })
  const agent = fakeAgent()
  await ctx.fire('agent/created', { agent, source: 'startup', signal: undefined })
  assert.deepEqual(agent.selects, [{ provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' }])
  assert.equal(store.read().state.lastApply.ok, true)
  assert.equal(store.read().state.lastApply.sessionId, 's1')
  dispose()
})

test('新会话默认：不设默认时完全不动，续跑/fork/子代理也不动', async () => {
  const store = tempStore() // 默认 defaults = null
  const ctx = fakeCtx()
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  for (const scope of [
    { source: 'startup', agent: fakeAgent() },
    { source: 'resume', agent: fakeAgent({ id: 's2' }) },
    { source: 'startup', agent: fakeAgent({ id: 's3', isSeeded: true }) },
    { source: 'startup', agent: fakeAgent({ id: 's4', origin: 'subagent' }) },
  ]) {
    await ctx.fire('agent/created', { agent: scope.agent, source: scope.source })
    assert.deepEqual(scope.agent.selects, [], `${scope.source} 不应写入选择`)
  }
})

test('团队默认：开着才调 setEnabled，且只在根会话上', async () => {
  const store = tempStore()
  store.update((state) => ({ ...state, teamDefaultEnabled: true }))
  const calls = []
  const teams = { setEnabled: async (agent, enabled) => { calls.push([agent.id, enabled]) } }
  const subagents = { rootOf: (agent) => (agent.id === 'child' ? { id: 'parent' } : agent) }
  const ctx = fakeCtx({ teams, subagents })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  await ctx.fire('agent/created', { agent: fakeAgent({ id: 'root' }), source: 'startup' })
  assert.deepEqual(calls, [['root', true]])
  calls.length = 0
  await ctx.fire('agent/created', { agent: fakeAgent({ id: 'child' }), source: 'startup' })
  assert.deepEqual(calls, [], '非根会话不调 setEnabled（上游会抛 TEAM_LEAD_REQUIRED）')
})

test('档位保持：换模型后补回上一档，同一会话来回切换每次生效，同一事件 seq 严格去重', async () => {
  const store = tempStore() // carryEffort 默认 true
  const llm = {
    async resolveModelInfo(provider, model) {
      return { provider, model, reasoning: { efforts: ['low', 'high', 'max'], defaultEffort: 'high' } }
    },
  }
  const agent = fakeAgent({ id: 's9' })
  const agents = { get: (id) => (id === 's9' ? agent : undefined) }
  const ctx = fakeCtx({ llm, agents })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  const session = { id: 's9', header: { origin: 'user' }, append() {} }

  // 第一次：A/max 已是当前选择（仅仅是记录）
  ctx.fire('session/event', session, { seq: 1, type: 'model/selection', data: { provider: 'p', model: 'a', reasoningEffort: 'max' } })
  // 第二次：换到 q/b，上游自动塞了默认档 high
  const switchEvent = { seq: 2, type: 'model/selection', data: { provider: 'q', model: 'b', reasoningEffort: 'high' } }
  ctx.fire('session/event', session, switchEvent)
  // 同一个 seq 重放：严格去重不重复补
  ctx.fire('session/event', session, switchEvent)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(agent.selects, [{ provider: 'q', model: 'b', reasoningEffort: 'max' }], '应把 max 带过去')

  // 切回 A 后再切到 B（新 seq）：同一会话里来回切换必须每次生效
  ctx.fire('session/event', session, { seq: 4, type: 'model/selection', data: { provider: 'p', model: 'a', reasoningEffort: 'max' } })
  ctx.fire('session/event', session, { seq: 5, type: 'model/selection', data: { provider: 'q', model: 'b', reasoningEffort: 'high' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(agent.selects.length, 2)
  assert.deepEqual(agent.selects[1], { provider: 'q', model: 'b', reasoningEffort: 'max' })
})

test('档位保持：开关关掉后不再补正', async () => {
  const store = tempStore()
  store.update((state) => ({ ...state, carryEffort: false }))
  const llm = { async resolveModelInfo() { return { reasoning: { efforts: ['high', 'max'], defaultEffort: 'high' } } } }
  const agent = fakeAgent({ id: 's10' })
  const ctx = fakeCtx({ llm, agents: { get: () => agent } })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  const session = { id: 's10', header: { origin: 'user' }, append() {} }
  ctx.fire('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'a', reasoningEffort: 'max' } })
  ctx.fire('session/event', session, { type: 'model/selection', data: { provider: 'q', model: 'b', reasoningEffort: 'high' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(agent.selects, [])
})

test('档位保持：用户显式挑档（不等于默认档）时不动', async () => {
  const store = tempStore()
  const llm = { async resolveModelInfo() { return { reasoning: { efforts: ['low', 'high', 'max'], defaultEffort: 'high' } } } }
  const agent = fakeAgent({ id: 's11' })
  const ctx = fakeCtx({ llm, agents: { get: () => agent } })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  const session = { id: 's11', header: { origin: 'user' }, append() {} }
  ctx.fire('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'a', reasoningEffort: 'max' } })
  ctx.fire('session/event', session, { type: 'model/selection', data: { provider: 'q', model: 'b', reasoningEffort: 'low' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(agent.selects, [])
})

test('decideEffortOnSwitch：模型锁定默认 > 保持上一档 > 未锁定兜底，且处理 Default(null)', () => {
  const supported = ['low', 'medium', 'high', 'xhigh']
  const prevMax = { provider: 'cli', model: 'glm-5.4', reasoningEffort: 'max' }
  const prevLow = { provider: 'cli', model: 'glm-5.4', reasoningEffort: 'low' }
  const nextDefault = { provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: null }

  // 场景 1：切到 gemini-4-neon-cc-format（上游省略档位变成 Default），模型锁定默认 high → 直接切到 high
  assert.equal(
    decideEffortOnSwitch({
      prev: prevLow,
      next: nextDefault,
      supported,
      defaultEffort: null,
      modelRule: { effort: 'high', locked: true },
      carryEffort: true,
    }),
    'high',
  )

  // 场景 2：未锁定（仅兜底）+ 上一档 low 受支持 + carryEffort 开 → 沿用 low
  assert.equal(
    decideEffortOnSwitch({
      prev: prevLow,
      next: nextDefault,
      supported,
      defaultEffort: null,
      modelRule: { effort: 'high', locked: false },
      carryEffort: true,
    }),
    'low',
  )

  // 场景 3：未锁定（仅兜底）+ 上一档 max 不受支持 → 退回模型默认档位 high（不落到 Default）
  assert.equal(
    decideEffortOnSwitch({
      prev: prevMax,
      next: nextDefault,
      supported,
      defaultEffort: null,
      modelRule: { effort: 'high', locked: false },
      carryEffort: true,
    }),
    'high',
  )

  // 场景 4：未设模型默认，但开启了 carryEffort 且上一档 low 受支持 → 即使目标 defaultEffort=null 也能带过去
  assert.equal(
    decideEffortOnSwitch({
      prev: prevLow,
      next: nextDefault,
      supported,
      defaultEffort: null,
      modelRule: null,
      carryEffort: true,
    }),
    'low',
  )

  // 场景 5：同模型手动调档（哪怕调到 null/defaultEffort）→ 绝不干预
  assert.equal(
    decideEffortOnSwitch({
      prev: { provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: 'xhigh' },
      next: nextDefault,
      supported,
      defaultEffort: null,
      modelRule: { effort: 'high', locked: true },
      carryEffort: true,
    }),
    null,
  )

  // 场景 6：模型规则里的档位已不在 supported 里 → 安全跳过
  assert.equal(
    decideEffortOnSwitch({
      prev: prevMax,
      next: nextDefault,
      supported: ['low', 'medium'],
      defaultEffort: null,
      modelRule: { effort: 'high', locked: true },
      carryEffort: false,
    }),
    null,
  )
})

test('模型默认思考等级：切到 Default(null) 自动纠偏，旧会话首切与快速连切竞态均安全', async () => {
  const store = tempStore()
  store.update((state) => ({
    ...setModelEffort(state, 'cli', 'gemini-4-neon-cc-format', { effort: 'high', locked: true }),
    carryEffort: false,
  }))
  let resolveSlow
  const llm = {
    async resolveModelInfo(provider, model) {
      if (model === 'slow-model') {
        await new Promise((resolve) => { resolveSlow = resolve })
        return { provider, model, reasoning: { efforts: ['low', 'high'], defaultEffort: null } }
      }
      return { provider, model, reasoning: { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null } }
    },
  }
  const agent = fakeAgent({ id: 's-resume' })
  const ctx = fakeCtx({ llm, agents: { get: () => agent } })
  installHooks({ ctx, store, tuner: createTuner(ctx) })

  // 模拟重启后打开的旧会话（内存 lastSelection 为空），session.readEvents 返回历史上的 glm-5.4
  const session = {
    id: 's-resume',
    header: { origin: 'user' },
    append() {},
    async readEvents() {
      return [{ seq: 0, type: 'model/selection', data: { provider: 'cli', model: 'glm-5.4', reasoningEffort: 'max' } }]
    },
  }
  // 首次切到 gemini-4-neon-cc-format（无 reasoningEffort → Default）
  ctx.fire('session/event', session, { seq: 1, type: 'model/selection', data: { provider: 'cli', model: 'gemini-4-neon-cc-format' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(agent.selects, [{ provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: 'high' }])

  // 竞态验证：快速连切到 slow-model 后立刻切到 glm-5.4，slow-model 晚到的补正不能覆盖 glm-5.4
  store.update((state) => setModelEffort(state, 'cli', 'slow-model', { effort: 'low', locked: true }))
  ctx.fire('session/event', session, { seq: 2, type: 'model/selection', data: { provider: 'cli', model: 'slow-model' } })
  await new Promise((resolve) => setImmediate(resolve))
  ctx.fire('session/event', session, { seq: 3, type: 'model/selection', data: { provider: 'cli', model: 'glm-5.4', reasoningEffort: 'max' } })
  resolveSlow()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(agent.selects.length, 1, '过期的 slow-model 补正不得覆盖已经切换到的 glm-5.4')
})

test('新会话默认与模型默认档位联动：跟随模型默认时自动套用模型默认档位', async () => {
  const store = tempStore()
  store.update((state) => ({
    ...setModelEffort(state, 'cli', 'gemini-4-neon-cc-format', { effort: 'high', locked: true }),
    defaults: { provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: null },
  }))
  const llm = {
    async resolveModelInfo(provider, model) {
      return { provider, model, reasoning: { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null } }
    },
  }
  const ctx = fakeCtx({ llm })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  const agent = fakeAgent({ id: 's-new' })
  await ctx.fire('agent/created', { agent, source: 'startup' })
  assert.deepEqual(agent.selects, [{ provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: 'high' }])
})

test('未设插件新会话默认但原生默认落到 Default 时，自动补齐该模型的默认思考等级', async () => {
  const store = tempStore()
  store.update((state) => setModelEffort(state, 'cli', 'gemini-4-neon-cc-format', { effort: 'high', locked: true }))
  const llm = {
    async resolveModelInfo(provider, model) {
      return { provider, model, reasoning: { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null } }
    },
  }
  const ctx = fakeCtx({ llm })
  installHooks({ ctx, store, tuner: createTuner(ctx) })
  const agent = fakeAgent({ id: 's-native-default' })
  agent.model.current = () => ({ provider: 'cli', model: 'gemini-4-neon-cc-format' })
  await ctx.fire('agent/created', { agent, source: 'startup' })
  assert.deepEqual(agent.selects, [{ provider: 'cli', model: 'gemini-4-neon-cc-format', reasoningEffort: 'high' }])
})
