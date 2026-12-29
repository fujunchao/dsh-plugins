import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'client.js'), 'utf8')

/**
 * 在最小浏览器桩里加载客户端插件。只模拟通知链路用到的服务，避免引入 DOM 依赖。
 * @param {{ toastOk?: boolean, pendingSessionId?: string }} options - 桩行为。
 */
function loadClient(options = {}) {
  const { toastOk = true, pendingSessionId = 'session-target' } = options
  const calls = []
  const effects = []
  const notifications = []
  const listeners = { window: new Map(), document: new Map() }
  let moduleDefinition
  let statusSubscriber
  let status = new Map([['session-target', { running: true }]])

  class FakeNotification {
    constructor(title, settings) {
      this.title = title
      this.settings = settings
      notifications.push(this)
    }
    close() {}
  }
  FakeNotification.permission = 'granted'

  const rows = {
    'session-current': {
      displayTitle: '当前会话', cwd: 'D:\\work\\cz', running: false, retainedBy: { mainView: 1 },
    },
    'session-target': {
      displayTitle: '目标会话', cwd: 'D:\\work\\cz', running: true, retainedBy: { mainView: 0 },
    },
  }
  const sessions = {
    list: {
      getSnapshot: () => ({ phase: 'ready', ids: Object.keys(rows), byId: rows }),
      subscribe: () => () => {},
    },
    scopeOf: () => undefined,
  }
  const uiSession = {
    sessionStatus: {
      getSnapshot: () => status,
      subscribe: (callback) => {
        statusSubscriber = callback
        return () => {}
      },
    },
  }
  const uiWorkspace = { openSession: (id) => calls.push({ type: 'openSession', id }) }

  const fetch = async (url, init = {}) => {
    calls.push({ type: 'fetch', url, init })
    const json = async (value) => ({ ok: true, json: async () => value })
    if (url.startsWith('/dsh-session-notify/text')) {
      return json({ ok: true, text: '已经完成', outcome: 'completed', detail: '' })
    }
    if (url === '/dsh-session-notify/toast') {
      return { ok: toastOk, json: async () => ({ ok: toastOk }) }
    }
    if (url === '/dsh-session-notify/pending') {
      return json({ ok: true, sessionId: pendingSessionId })
    }
    if (url === '/dsh-session-notify/raise') {
      return json({ ok: true, raised: true })
    }
    return { ok: false, json: async () => ({}) }
  }

  const add = (scope) => (type, callback) => {
    const list = listeners[scope].get(type) ?? []
    list.push(callback)
    listeners[scope].set(type, list)
  }
  const remove = (scope) => (type, callback) => {
    const list = listeners[scope].get(type) ?? []
    listeners[scope].set(type, list.filter((entry) => entry !== callback))
  }
  const document = {
    hidden: false,
    hasFocus: () => true,
    addEventListener: add('document'),
    removeEventListener: remove('document'),
    createElement: () => ({ dataset: {}, style: {}, textContent: '', remove() {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
  }
  const window = {
    addEventListener: add('window'),
    removeEventListener: remove('window'),
    __ModuleLoader__: { load(definition) { moduleDefinition = definition } },
  }
  const services = {
    sessions,
    uiSession,
    uiWorkspace,
    remote: { $on: () => () => {} },
  }
  const ctx = {
    configForms: undefined,
    effect(factory) {
      const cleanup = factory()
      effects.push(cleanup)
      return cleanup
    },
    on: () => () => {},
    get: (name) => services[name],
    slots: { inject: () => () => {}, register: () => () => {} },
  }
  const React = { createElement: () => ({}), useSyncExternalStore: () => ({}), useState: () => [null, () => {}] }
  const context = vm.createContext({
    window,
    document,
    Notification: FakeNotification,
    fetch,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URLSearchParams,
  })
  vm.runInContext(source, context, { filename: 'lib/client.js' })
  const exports = moduleDefinition.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  exports.apply(ctx)

  return {
    calls,
    notifications,
    effects,
    emit(scope, type) {
      for (const callback of listeners[scope].get(type) ?? []) callback()
    },
    settleSessions(nextRunning) {
      status = new Map([['session-target', { running: nextRunning }]])
      statusSubscriber?.()
    },
    cleanup() {
      for (const cleanup of effects.reverse()) {
        if (typeof cleanup === 'function') cleanup()
      }
    },
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 25))

test('a finished turn shows a host toast and a click hands the session back to openSession', async (t) => {
  const harness = loadClient()
  t.after(() => harness.cleanup())

  harness.settleSessions(false)
  await tick()

  const toastCall = harness.calls.find((call) => call.url === '/dsh-session-notify/toast')
  assert.ok(toastCall, 'the notification must go through the host toast endpoint')
  const payload = JSON.parse(toastCall.init.body)
  assert.equal(payload.sessionId, 'session-target')
  assert.equal(payload.body, '已经完成')
  assert.match(payload.tag, /^sn-[a-z0-9]+$/u)
  assert.equal(harness.notifications.length, 0, 'host toast success must not also create a Web Notification')

  // 真实点击走协议 → 协议脚本写待跳转会话 → 窗口重新聚焦时客户端消费它。
  harness.emit('window', 'focus')
  await tick()
  assert.deepEqual(harness.calls.filter((call) => call.type === 'openSession'), [{ type: 'openSession', id: 'session-target' }])
})

test('when the host toast is unavailable the browser notification fallback still jumps back on click', async (t) => {
  const harness = loadClient({ toastOk: false })
  t.after(() => harness.cleanup())

  harness.settleSessions(false)
  await tick()
  assert.equal(harness.notifications.length, 1)
  assert.equal(harness.notifications[0].settings.tag.length <= 48, true)

  harness.notifications[0].onclick()
  await tick()
  assert.deepEqual(harness.calls.filter((call) => call.type === 'openSession'), [{ type: 'openSession', id: 'session-target' }])
  assert.ok(harness.calls.some((call) => call.type === 'fetch' && call.url === '/dsh-session-notify/raise'))
})
