/**
 * 合并后的整包接线测试：一个包 = 一个模块 = 一个行 id（chat-ui）。
 *
 * 三节的细节各自在 scroll-selector / quote-bundle / stats-client 里测；
 * 这里守的是「合在一起之后」的契约：
 *   1. 只注册一个浏览器模块（id 必须是 dsh-chat-ui），inject 是三节服务的并集；
 *   2. apply 一次，三节各自挂到自己的槽：引用源 + 输入框 dock、turnTail；
 *   3. 设置只有一张卡：plugins.item 与 plugins.row.config 共用同一组件、同一个 scope，
 *      卡片 page 视图依次渲染「对话引用 / 思考块滚动窗口 / 回复统计条」三节。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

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

async function loadEntry() {
  const registrations = []
  globalThis.window = {
    __ModuleLoader__: { load: (entry) => { registrations.push(entry); return entry } },
  }
  globalThis.document = {
    createElement: () => ({ dataset: {}, textContent: '' }),
    querySelector: () => null,
    head: { appendChild: () => {} },
    documentElement: { style: { setProperty: () => {} } },
    body: {},
  }
  // 直接执行源码（不靠 import 缓存）：同一进程里其他测试文件可能先加载过本模块。
  new Function('window', SOURCE)(globalThis.window)
  assert.equal(registrations.length, 1, 'client.js 必须注册且只注册一个模块')
  return registrations[0]
}

function build(entry) {
  const react = reactStub()
  return entry.factory((name) => {
    if (name === 'react') return react
    if (name === 'react-dom') return { createPortal: (child) => child }
    throw new Error('unexpected require: ' + name)
  })
}

function makeCtx() {
  const record = { locales: [], slots: [], sources: [], effects: [] }
  const scope = {
    getSnapshot: () => ({
      status: 'ready',
      value: {
        maxHeightVh: 20,
        autoFollow: true,
        maxChars: 4000,
        includeOrigin: true,
        showCost: true,
        currency: '$',
        costDecimals: 4,
        prices: {},
      },
      revision: 3,
      user: { maxHeightVh: 20 },
      writable: true,
    }),
    subscribe: () => () => {},
    set: async () => true,
    mutate: async () => true,
  }
  const catalogScope = {
    getSnapshot: () => ({ status: 'ready', value: { providers: {} }, revision: 1 }),
    subscribe: () => () => {},
  }
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      record.effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace, dictionaries) {
        record.locales.push({ namespace, dictionaries })
        return () => {}
      },
      bind: (namespace) => (key, params) => (params === undefined ? `${namespace}:${key}` : `${namespace}:${key}:${JSON.stringify(params)}`),
    },
    slots: {
      inject(name, factory) { return factory() },
      register(registration, component) {
        record.slots.push({ registration, component })
        return () => {}
      },
    },
    configForms: {
      get: (ns) => (ns === 'chat-ui' ? scope : ns === 'llm-pi-ai' ? catalogScope : null),
      whileServed: (namespaces, fn) => fn(),
    },
    inputTriggers: {
      registerSource(source) {
        record.sources.push(source)
        return () => {}
      },
    },
    conversation: { input: { shell: () => undefined } },
    sessions: { scope: () => undefined },
  }
  return { ctx, record, scope, catalogScope }
}

test('整包：注册一个模块 dsh-chat-ui，inject 是三节所需服务的并集', async () => {
  const entry = await loadEntry()
  assert.equal(entry.id, 'dsh-chat-ui')
  const exportsObject = build(entry)
  assert.deepEqual([...exportsObject.inject], ['slots', 'locale', 'configForms', 'inputTriggers', 'conversation', 'sessions'])
  assert.equal(exportsObject.SETTINGS_NAMESPACE, 'chat-ui')
  assert.equal(exportsObject.ROW_KEY, 'dsh-chat-ui#chat-ui')
  assert.equal(exportsObject.TURN_STATS_PROJECTION, 'turnStats')
  assert.equal(typeof exportsObject.apply, 'function')
  assert.equal(typeof exportsObject.__test.bodyElementOf, 'function')
  assert.equal(typeof exportsObject.__internals.readTurn, 'function')
})

test('整包 apply：三节各就各位，只注册一张合并设置卡', async () => {
  const entry = await loadEntry()
  const exportsObject = build(entry)
  const { ctx, record } = makeCtx()
  exportsObject.apply(ctx, { maxHeightVh: 20, autoFollow: true, maxChars: 4000, includeOrigin: true })

  // 三节 locale + 合并设置卡自己的 locale
  assert.deepEqual(
    record.locales.map((entry) => entry.namespace).sort(),
    ['chat-ui.quote', 'chat-ui.scroll', 'chat-ui.settings', 'chat-ui.stats'],
  )
  for (const { dictionaries } of record.locales) {
    assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort(), 'zh / en 键集合必须一致')
  }

  // 引用：input-triggers 源 + 输入框 dock
  assert.equal(record.sources.length, 1)
  assert.equal(record.sources[0].name, 'quote-ref')
  const dock = record.slots.find((slot) => slot.registration.name === 'conversation.input.dock')
  assert.equal(dock.registration.id, 'quote-ref')
  assert.equal(dock.registration.locale, 'chat-ui.quote')

  // 统计：turnTail
  const tail = record.slots.find((slot) => slot.registration.name === 'conversation.chat.turnTail')
  assert.equal(tail.registration.id, 'turn-stats')
  assert.equal(tail.registration.locale, 'chat-ui.stats')

  // 设置：plugins.item + plugins.row.config（同一张卡，同一个 scope）
  const item = record.slots.find((slot) => slot.registration.name === 'plugins.item')
  const row = record.slots.find((slot) => slot.registration.name === 'plugins.row.config')
  assert.equal(item.registration.id, 'chat-ui')
  assert.equal(item.registration.order, 42)
  assert.equal(item.registration.locale, 'chat-ui.settings')
  assert.equal(item.registration.label(), 'chat-ui.settings:title')
  assert.equal(row.registration.key, 'dsh-chat-ui#chat-ui')
  assert.equal(item.component, row.component)
  assert.equal(record.slots.filter((slot) => slot.registration.name === 'plugins.item').length, 1)
  assert.equal(record.slots.filter((slot) => slot.registration.name === 'plugins.row.config').length, 1)

  const injectProps = item.registration.inject()
  assert.deepEqual(Object.keys(injectProps).sort(), ['catalogScope', 'scope', 't', 'tQuote', 'tScroll', 'tStats'])
  assert.equal(injectProps.scope, row.registration.inject().scope)
  assert.equal(item.component({ ...injectProps, view: 'summary' }), 'chat-ui.settings:summary')

  const page = item.component({ ...injectProps, view: 'page' })
  assert.equal(page.type, 'div')
  assert.equal(page.props.className, 'dcu-page')
  const sections = page.children.flat(Infinity)
  assert.equal(sections.length, 3)
  for (const section of sections) assert.equal(typeof section.type, 'function')

  // 三个分节都能在 ready 快照下渲染出内容（不抛错）。
  const quoteNode = sections[0].type({ scope: injectProps.scope, t: injectProps.tQuote })
  const scrollNode = sections[1].type({ scope: injectProps.scope, t: injectProps.tScroll })
  const statsNode = sections[2].type({ scope: injectProps.scope, catalogScope: injectProps.catalogScope, t: injectProps.tStats })
  assert.equal(quoteNode.type, 'section')
  assert.equal(scrollNode.type, 'section')
  assert.equal(statsNode.type, 'div')
  assert.equal(statsNode.props.className, 'dtn-card')
})
