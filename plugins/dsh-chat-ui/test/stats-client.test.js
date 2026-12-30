/**
 * 统计一节（原 dsh-turn-stats）的单元测试（不渲染 DOM）。
 *
 * 覆盖三处最容易算错、而在界面上几乎看不出来的地方：
 *   1. `__ModuleLoader__` 协议与 turnTail 槽的接线（合并后的整包接线见 merged-entry.test.js）；
 *   2. 价格表查询顺序（provider/model → model → *）与花费公式；
 *   3. 从 TurnLocation + turnStats 投影里读事实（均速只认投影的 decodeMs/decodeTokens、
 *      缓存命中率、模型归因回退），以及各段数字的格式化。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

/** 够用的 React 空壳：本文件不渲染组件，只要顶层不炸。 */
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

let cachedEntry

/** 按浏览器模块表的协议加载 lib/client.js。 */
async function loadEntry() {
  if (cachedEntry !== undefined) return cachedEntry
  const registrations = []
  globalThis.window = {
    __ModuleLoader__: { load: (entry) => { registrations.push(entry); return entry } },
  }
  globalThis.document = {
    createElement: () => ({ dataset: {}, textContent: '' }),
    querySelector: () => null,
    head: { appendChild: () => {} },
  }
  await import('../lib/client.js')
  assert.equal(registrations.length, 1, 'client.js 必须注册且只注册一个模块')
  cachedEntry = registrations[0]
  return cachedEntry
}

/** 装一个假 ctx，收集 locale 与 slots 的调用。 */
function install(entry, react) {
  const realRequire = (name) => {
    if (name === 'react') return react
    if (name === 'react-dom') return { createPortal: (child) => child }
    throw new Error('unexpected require: ' + name)
  }
  const exportsObject = entry.factory(realRequire)
  const localeCalls = []
  const slotCalls = []
  const scope = { id: 'scope' }
  const slots = {
    inject(slotName, factory) {
      slotCalls.push({ kind: 'inject', slotName })
      return factory()
    },
    register(registration, component) {
      slotCalls.push({ kind: 'register', registration, component })
      return () => {}
    },
  }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    locale: {
      register: (namespace, dictionaries) => { localeCalls.push({ namespace, dictionaries }); return () => {} },
      bind: () => (key, params) => (params === undefined ? key : key + ':' + JSON.stringify(params)),
    },
    slots,
    configForms: { get: (entryId) => (entryId === 'chat-ui' ? scope : null) },
  }
  exportsObject.__sections.stats.apply(ctx)
  return { exportsObject, slotCalls, localeCalls, scope }
}

test('按 __ModuleLoader__ 协议注册；统计一节挂上 turnTail 槽并用自己的 locale 命名空间', async () => {
  const entry = await loadEntry()
  assert.equal(entry.id, 'dsh-chat-ui')
  assert.equal(typeof entry.factory, 'function')

  const { exportsObject, slotCalls, localeCalls } = install(entry, reactStub())
  assert.equal(exportsObject.SETTINGS_NAMESPACE, 'chat-ui')
  assert.equal(exportsObject.ROW_KEY, 'dsh-chat-ui#chat-ui')
  assert.deepEqual([...exportsObject.inject], ['slots', 'locale', 'configForms', 'inputTriggers', 'conversation', 'sessions'])

  assert.equal(localeCalls.length, 1)
  assert.equal(localeCalls[0].namespace, 'chat-ui.stats')

  const registrations = slotCalls.filter((call) => call.kind === 'register')
  assert.equal(registrations.length, 1)

  const tail = registrations.find((call) => call.registration.name === 'conversation.chat.turnTail')
  assert.equal(tail.registration.id, 'turn-stats')
  assert.equal(tail.registration.locale, 'chat-ui.stats')
  assert.equal(typeof tail.component, 'function')

  // 两份字典必须键对齐，少一个键界面上直接露出键名。
  const zhKeys = Object.keys(localeCalls[0].dictionaries.zh).sort()
  const enKeys = Object.keys(localeCalls[0].dictionaries.en).sort()
  assert.deepEqual(enKeys, zhKeys, 'zh / en 字典的键集合必须一致')
  assert.equal(localeCalls[0].dictionaries.zh.title, '回复统计条')
  assert.equal(localeCalls[0].dictionaries.en.title, 'Reply statistics strip')
})

test('汇总线：turnStats 投影给出均速，旧 finalNode.timing 不再兜底', async () => {
  const entry = await loadEntry()
  const { exportsObject, scope } = install(entry, reactStub())
  const { readTurn, priceFor, costOf, formatCost, formatSpeed, formatCacheHit } = exportsObject.__internals

  const turn = {
    turn: 7,
    start: { time: 1_000_000 },
    end: { time: 1_012_500 },
    data: {
      get: (key) => (key === 'turn-tail'
        ? {
          turn: 7,
          seq: 42,
          time: 1_012_500,
          tokenUsage: {
            uncachedInputTokens: 4_000,
            cacheReadTokens: 60_000,
            cacheWriteTokens: 0,
            outputTokens: 3_000,
            totalTokens: 67_000,
            routes: [{ provider: 'deepseek', model: 'deepseek-v4.1-flash' }],
          },
        }
        : undefined),
    },
    steps: [],
  }

  const selection = { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' }
  // 均速来自宿主自注册的 turnStats 投影：decodeMs=5s、decodeTokens=3000 → 600 tok/s。
  const facts = readTurn(turn, selection, { decodeMs: 5_000, decodeTokens: 3_000 })
  assert.equal(facts.turn, 7)
  assert.deepEqual(facts.models, ['deepseek-v4.1-flash'])
  assert.equal(facts.provider, 'deepseek')
  assert.equal(facts.priceModel, 'deepseek-v4.1-flash')
  assert.equal(facts.effort, 'max')
  // 投影的 decodeMs/decodeTokens 直接给出均速；不再从 assistant-step.finalNode.timing 累加。
  assert.equal(facts.speed, 600)
  assert.equal(facts.duration, 12_500)
  assert.equal(facts.totalTokens, 67_000)
  assert.deepEqual(facts.cacheHit, { cacheRead: 60_000, prompt: 64_000 })

  assert.equal(formatSpeed(facts.speed), '600 tok/s')
  assert.equal(formatSpeed(29.45), '29.5 tok/s')
  assert.equal(formatCacheHit(60_000, 64_000), '93.8%')
  // 全部命中才允许 100%；差一个 token 都不能显示 100%。
  assert.equal(formatCacheHit(64_000, 64_000), '100%')
  assert.equal(formatCacheHit(63_999, 64_000), '99.9%')
  assert.equal(formatCacheHit(0, 100), '0%')

  const prices = {
    'deepseek/deepseek-v4.1-flash': { input: 0.28, cacheRead: 0.028, output: 0.42 },
  }
  const price = priceFor(prices, 'deepseek', 'deepseek-v4.1-flash')
  assert.deepEqual(price, { input: 0.28, cacheRead: 0.028, cacheWrite: 0.28, output: 0.42 })

  const cost = costOf(facts.usage, price)
  // 4000 × 0.28 + 60000 × 0.028 + 0 × 0.28 + 3000 × 0.42 = 1120 + 1680 + 0 + 1260 = 4060 → $0.00406
  assert.equal(cost, 0.00406)
  assert.equal(formatCost(cost, 4, '$'), '$0.0041')
  assert.equal(formatCost(0.0123456, 4, '$'), '$0.0123')
  assert.equal(formatCost(0, 4, '$'), '$0.0000')
  // 小于可读下限时给出「<」而不是 0。
  assert.equal(formatCost(0.000001, 4, '$'), '<$0.0001')
  assert.equal(formatCost(1.5, 2, '¥'), '¥1.50')
  assert.ok(scope !== undefined)

  // 0.4.0-rc.1 起 assistant-step.finalNode 已 Omit<...,'timing'>；即使旧形状的 TurnLocation
  // 仍带着 timing，客户端也不再据此算实时均速。投影缺席时 speed 为 null（不显示该段）。
  const legacyTurn = {
    ...turn,
    steps: [{
      data: {
        get: () => ({
          finalNode: {
            timing: { stepStartTime: 1_000_500, firstTokenTime: 1_001_000, completedTime: 1_003_000 },
            usage: { outputTokens: 1_500 },
          },
        }),
      },
    }],
  }
  const noProjection = readTurn(legacyTurn, selection)
  assert.equal(noProjection.speed, null)
  assert.equal(noProjection.duration, 12_500)
  assert.equal(noProjection.totalTokens, 67_000)
})

test('价格表查询顺序：provider/model → model → *，缺 input/output 的条目不算命中', async () => {
  const entry = await loadEntry()
  const { exportsObject } = install(entry, reactStub())
  const { priceFor } = exportsObject.__internals

  const table = {
    '*': { input: 1, output: 2 },
    'deepseek-v4-pro': { input: 3, output: 4 },
    'deepseek/deepseek-v4-pro': { input: 5, output: 6 },
  }
  assert.deepEqual(priceFor(table, 'deepseek', 'deepseek-v4-pro'), {
    input: 5, output: 6, cacheRead: 5, cacheWrite: 5,
  })
  // provider 不匹配时退回裸 model 键。
  assert.deepEqual(priceFor(table, 'google', 'deepseek-v4-pro'), {
    input: 3, output: 4, cacheRead: 3, cacheWrite: 3,
  })
  // 完全没有条目时用 * 兜底。
  assert.deepEqual(priceFor(table, 'google', 'gemini-4-neon'), {
    input: 1, output: 2, cacheRead: 1, cacheWrite: 1,
  })
  // 只有 input 没有 output 的条目视为未配置，不能拿去算钱。
  assert.equal(priceFor({ 'x/y': { input: 1 } }, 'x', 'y'), null)
  assert.equal(priceFor({}, 'x', 'y'), null)
  assert.equal(priceFor(null, 'x', 'y'), null)
})

test('readTurn：缺 turn-tail 时不出内容；无 routes 时退回当前选择', async () => {
  const entry = await loadEntry()
  const { exportsObject } = install(entry, reactStub())
  const { readTurn } = exportsObject.__internals

  assert.equal(readTurn(undefined, null), null)
  assert.equal(readTurn({ data: { get: () => undefined }, steps: [] }, null), null)

  const turn = {
    start: { time: 100 },
    end: { time: 200 },
    data: {
      get: () => ({ turn: 3, seq: 9, time: 200, tokenUsage: { uncachedInputTokens: 10, outputTokens: 5, totalTokens: 15 } }),
    },
    steps: [],
  }
  const facts = readTurn(turn, { provider: 'cli', model: 'glm-5.4', reasoningEffort: 'high' })
  assert.equal(facts.priceModel, 'glm-5.4')
  assert.equal(facts.provider, 'cli')
  // 没有任何计费归因时，模型名退回当前会话选择，不再整段消失。
  assert.deepEqual(facts.models, ['glm-5.4'])
  assert.equal(facts.effort, 'high')
  // 没有 turnStats 投影就没有均速（rc.1 不再读 finalNode.timing）；没有缓存字段就没有命中率。
  assert.equal(facts.speed, null)
  assert.equal(facts.cacheHit, null)
  assert.equal(facts.duration, 100)
})

test('价格表草稿：行 ↔ 配置互相转换，重复键与非法数字被拦下', async () => {
  const entry = await loadEntry()
  const { exportsObject } = install(entry, reactStub())
  const { rowsFromPrices, tableFromRows } = exportsObject.__internals

  const rows = rowsFromPrices({ 'deepseek/x': { input: 1, output: 2, cacheRead: 0.1 } })
  assert.deepEqual(rows, [{ key: 'deepseek/x', input: '1', cacheRead: '0.1', cacheWrite: '', output: '2' }])

  const ok = tableFromRows([{ key: ' deepseek/x ', input: '1', cacheRead: '', cacheWrite: '', output: '2' }])
  // 缓存读写留空 => 不写进配置，运行时按输入价计。
  assert.deepEqual(ok, { table: { 'deepseek/x': { input: 1, output: 2 } } })

  assert.deepEqual(
    tableFromRows([{ key: 'a', input: '1', cacheRead: '', cacheWrite: '', output: '2' }, { key: 'a', input: '3', cacheRead: '', cacheWrite: '', output: '4' }]),
    { error: 'duplicate', key: 'a' },
  )
  assert.deepEqual(
    tableFromRows([{ key: 'b', input: '', cacheRead: '', cacheWrite: '', output: '4' }]),
    { error: 'invalid', key: 'b' },
  )
  assert.deepEqual(
    tableFromRows([{ key: 'c', input: '-1', cacheRead: '', cacheWrite: '', output: '4' }]),
    { error: 'invalid', key: 'c' },
  )
  // 空键的行直接忽略，不报错（用户点了「添加一行」还没填）。
  assert.deepEqual(tableFromRows([{ key: '  ', input: '', cacheRead: '', cacheWrite: '', output: '' }]), { table: {} })
})

test('normalizeSettings：缺字段回落到默认值，坏值也不炸', async () => {
  const entry = await loadEntry()
  const { exportsObject } = install(entry, reactStub())
  const { normalizeSettings } = exportsObject.__internals

  const empty = normalizeSettings(null)
  assert.deepEqual(empty.prices, {})
  assert.equal(empty.showModel, true)
  assert.equal(empty.costDecimals, 4)
  assert.equal(empty.currency, '$')

  const good = normalizeSettings({
    status: 'ready',
    value: { prices: { a: { input: 1, output: 2 } }, showSpeed: false, costDecimals: 2, currency: '¥' },
  })
  assert.deepEqual(good.prices, { a: { input: 1, output: 2 } })
  assert.equal(good.showSpeed, false)
  assert.equal(good.costDecimals, 2)
  assert.equal(good.currency, '¥')

  const broken = normalizeSettings({ status: 'ready', value: { prices: null, costDecimals: 99, currency: '' } })
  assert.deepEqual(broken.prices, {})
  assert.equal(broken.costDecimals, 4)
  assert.equal(broken.currency, '$')
})

test('格式化：token 压缩与时长进制', async () => {
  const entry = await loadEntry()
  const { exportsObject } = install(entry, reactStub())
  const { formatTokens, formatDuration } = exportsObject.__internals

  assert.equal(formatTokens(517), '517')
  assert.equal(formatTokens(12_240), '12.2K')
  assert.equal(formatTokens(64_300), '64.3K')
  assert.equal(formatTokens(1_234_567), '1.2M')
  assert.equal(formatTokens(0), '0')

  assert.equal(formatDuration(840), '840ms')
  assert.equal(formatDuration(12_400), '12.4s')
  assert.equal(formatDuration(72_000), '1m12s')
  assert.equal(formatDuration(120_000), '2m')
  assert.equal(formatDuration(3_930_000), '1h05m')
  assert.equal(formatDuration(3_600_000), '1h')
  assert.equal(formatDuration(null), null)
})

/** 把组件树摊平成文本，按「标签 值」拼回一行，用来断言用户实际看到的那行字。 */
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

test('汇总线组件：完整数据下拼出七段，未配价格时花费显示破折号', async () => {
  const entry = await loadEntry()
  const { exportsObject, slotCalls } = install(entry, reactStub())
  const tail = slotCalls.find((call) => call.kind === 'register' && call.registration.name === 'conversation.chat.turnTail')

  const turn = {
    turn: 7,
    start: { time: 1_000_000 },
    end: { time: 1_012_500 },
    data: {
      get: (key) => (key === 'turn-tail'
        ? {
          turn: 7,
          seq: 42,
          time: 1_012_500,
          tokenUsage: {
            uncachedInputTokens: 4_000,
            cacheReadTokens: 60_000,
            cacheWriteTokens: 0,
            outputTokens: 3_000,
            totalTokens: 67_000,
            routes: [{ provider: 'deepseek', model: 'deepseek-v4.1-flash' }],
          },
        }
        : undefined),
    },
  }
  // rc.1：均速来自 turnStats 投影（decodeMs=3s、decodeTokens=3000 → 1000 tok/s）。
  const turnStats = {
    7: {
      turn: 7,
      usage: { uncachedInputTokens: 4_000, cacheReadTokens: 60_000, cacheWriteTokens: 0, outputTokens: 3_000 },
      models: ['deepseek-v4.1-flash'],
      provider: 'deepseek',
      model: 'deepseek-v4.1-flash',
      effort: 'max',
      decodeMs: 3_000,
      decodeTokens: 3_000,
      startTime: 1_000_000,
      endTime: 1_012_500,
    },
  }
  const selection = { lastUsed: null, next: { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }
  const useProjection = (key) => (key === 'turnStats' ? turnStats : selection)
  const translate = (key, params) => (params === undefined ? key : key + ':' + JSON.stringify(params))

  // 价格表为空：花费必须显示 — ，不能显示 $0。
  const emptyScope = { getSnapshot: () => ({ status: 'ready', value: {}, revision: 1 }), subscribe: () => () => {} }
  const bare = tail.component({ turn, t: translate, scope: emptyScope, useProjection })
  const bareText = textOf(bare)
  assert.match(bareText, /model deepseek-v4\.1-flash/)
  assert.match(bareText, /effort max/)
  assert.match(bareText, /speed 1000 tok\/s/)
  assert.match(bareText, /duration 12.5s/)
  assert.match(bareText, /tokens 67K/)
  assert.match(bareText, /cache 93\.8%/)
  assert.match(bareText, /cost —/)

  // 配上价格后按四桶算钱。
  const pricedScope = {
    getSnapshot: () => ({
      status: 'ready',
      revision: 2,
      value: { prices: { 'deepseek/deepseek-v4.1-flash': { input: 0.28, cacheRead: 0.028, output: 0.42 } } },
    }),
    subscribe: () => () => {},
  }
  const priced = textOf(tail.component({ turn, t: translate, scope: pricedScope, useProjection }))
  assert.match(priced, /cost \$0\.0041/)

  // 关掉「花费」后该段整段消失。
  const hidden = textOf(tail.component({
    turn,
    t: translate,
    scope: {
      getSnapshot: () => ({ status: 'ready', revision: 3, value: { showCost: false } }),
      subscribe: () => () => {},
    },
    useProjection,
  }))
  assert.doesNotMatch(hidden, /cost/)
  assert.match(hidden, /tokens 67K/)
})

test('汇总线结构：心形分隔靠 CSS 造，花朵是最后一个纯装饰子节点', async () => {
  const entry = await loadEntry()
  const { exportsObject, slotCalls } = install(entry, reactStub())
  const tail = slotCalls.find((call) => call.kind === 'register' && call.registration.name === 'conversation.chat.turnTail')

  const turn = {
    turn: 7,
    start: { time: 1_000_000 },
    end: { time: 1_012_500 },
    data: {
      get: (key) => (key === 'turn-tail'
        ? {
          turn: 7,
          seq: 42,
          time: 1_012_500,
          tokenUsage: {
            uncachedInputTokens: 4_000,
            cacheReadTokens: 60_000,
            cacheWriteTokens: 0,
            outputTokens: 3_000,
            totalTokens: 67_000,
            routes: [{ provider: 'deepseek', model: 'deepseek-v4.1-flash' }],
          },
        }
        : undefined),
    },
  }
  const scope = { getSnapshot: () => ({ status: 'ready', value: {}, revision: 1 }), subscribe: () => () => {} }
  const turnStats = {
    7: {
      turn: 7,
      usage: { uncachedInputTokens: 4_000, cacheReadTokens: 60_000, cacheWriteTokens: 0, outputTokens: 3_000 },
      models: ['deepseek-v4.1-flash'],
      provider: 'deepseek',
      model: 'deepseek-v4.1-flash',
      effort: 'max',
      decodeMs: 3_000,
      decodeTokens: 3_000,
      startTime: 1_000_000,
      endTime: 1_012_500,
    },
  }
  const selection = { next: { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }
  const useProjection = (key) => (key === 'turnStats' ? turnStats : selection)
  const tree = tail.component({ turn, t: (key) => key, scope, useProjection })

  // 分隔符不再渲染成文本节点：文本里不能出现「·」，否则会与心形叠在一起。
  assert.doesNotMatch(textOf(tree), /·/)

  // 七个数据段 + 一个花朵；花朵必须是最后一个子节点且对读屏隐藏。
  // reactStub 的 createElement 不摊平 children 数组，这里按真实 React 的行为摊平一层。
  const children = tree.children.flat(Infinity)
  assert.equal(children.length, 8)
  const flower = children[children.length - 1]
  assert.equal(flower.type, 'svg')
  assert.equal(flower.props['aria-hidden'], 'true')
  assert.equal(flower.props.className, 'dtn-flower')

  // 缓存与花费带 data-kind，样式靠它上色；缺价格为破折号时标记 data-missing。
  const values = children.slice(0, 7).map((item) => item.children[1])
  assert.deepEqual(values.map((value) => value.props['data-kind'] ?? null),
    [null, null, null, null, null, 'cache', 'cost'])
  assert.equal(values[6].props['data-missing'], 'true')
})
