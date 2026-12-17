import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const host = await import(`../lib/index.js?smoke=${Date.now()}`)
assert.equal(host.default.name, 'dsh-session-vault')
assert.equal(host.default.apply, host.apply)
assert.ok(host.default.inject.includes('storageDomain'))
assert.ok(host.default.inject.includes('sessions'), '内存会话清理必须声明 sessions 服务依赖')

const registrations = []
const injectedSlots = []
const fakeDocument = {
  getElementById: () => null,
  createElement: () => ({ id: '', textContent: '', remove() {} }),
  head: { append() {} },
}

let registration
const clientCode = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
vm.runInNewContext(clientCode, {
  window: {
    __ModuleLoader__: {
      load(value) {
        registration = value
      },
    },
  },
  document: fakeDocument,
  console,
  setTimeout,
  clearTimeout,
})

assert.equal(registration?.id, 'dsh-session-vault')
assert.equal(typeof registration?.factory, 'function')
const client = registration.factory((id) => {
  if (id === 'react' || id === 'react/jsx-runtime' || id === '@deepseek-ai/dsh-client-ui-primitives') return {}
  throw new Error(`客户端出现未声明的依赖：${id}`)
})
assert.equal(client.default.name, 'dsh-session-vault/client')
assert.equal(client.default.apply, client.apply)
assert.ok(client.default.inject.includes('slots'))

// apply 后应保留旧入口，并注册左侧栏入口与对应主面板
const fakeT = (key) => key
const ctx = {
  effect(callback) {
    callback()
  },
  locale: {
    register() {
      return () => {}
    },
    bind() {
      return fakeT
    },
  },
  sessions: {},
  workspaces: {},
  slots: {
    inject(name, callback) {
      injectedSlots.push(name)
      return callback()
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}
client.apply(ctx)

assert.deepEqual(
  [...new Set(injectedSlots)].sort(),
  ['main', 'plugins.item', 'settings.section', 'sidebar.panellist'],
)
const section = registrations.find((entry) => entry.options.name === 'settings.section')
const item = registrations.find((entry) => entry.options.name === 'plugins.item')
assert.ok(section, '旧入口 settings.section 必须保留')
assert.equal(section.options.id, 'dsh-session-vault')
assert.equal(section.options.order, 62)
assert.ok(item, '应注册 plugins.item 内置插件配置卡片入口')
assert.equal(item.options.id, 'dsh-session-vault')
assert.equal(item.options.order, 66)
assert.equal(typeof item.options.label, 'function')
assert.equal(typeof item.options.inject, 'function')
const injected = item.options.inject()
assert.equal(injected.sessions, ctx.sessions)
assert.equal(injected.workspaces, ctx.workspaces)
assert.equal(typeof injected.t, 'function')
assert.equal(typeof item.component, 'function')
const summary = item.component({ view: 'summary', t: injected.t })
assert.equal(typeof summary, 'string')
assert.ok(summary.length > 0)

const main = registrations.find((entry) => entry.options.name === 'main')
const panel = registrations.find((entry) => entry.options.name === 'sidebar.panellist')
assert.ok(main, '应注册左侧栏入口对应的 main 主面板')
assert.equal(main.options.key, 'session-vault')
assert.equal(typeof main.component, 'function')
const mainInjected = main.options.inject()
assert.equal(mainInjected.sessions, ctx.sessions)
assert.equal(mainInjected.workspaces, ctx.workspaces)

assert.ok(panel, '应注册 sidebar.panellist 左侧栏入口')
assert.equal(panel.options.id, main.options.key, '左栏入口 id 必须与 main 面板 key 相同')
assert.equal(panel.options.order, 22)
assert.equal(typeof panel.options.label, 'function')
assert.equal(panel.options.label(), 'nav')
assert.equal(typeof panel.component, 'function')

console.log('Host/Client 插件入口元数据有效')
