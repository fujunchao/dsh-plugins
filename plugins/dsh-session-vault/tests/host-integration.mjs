import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const pluginRoot = process.env.DSH_TEST_PLUGIN_ROOT ?? fileURLToPath(new URL('..', import.meta.url))
const requireHost = createRequire(join(process.env.DSH_TEST_HOST_ROOT ?? pluginRoot, 'package.json'))
const { Context } = await import(pathToFileURL(requireHost.resolve('@deepseek-ai/cordis')).href)
// 0.3.0：SessionStore 是独立插件包；Session 数据由 PersistedSessionDataService 提供，
// 持久化用真实的 JSONL 后端，不再伪造 list()/locate()。
const { SessionStore } = await import(pathToFileURL(requireHost.resolve('@deepseek-ai/dsh-session-store')).href)
const { default: PersistedSessionDataService } = await import(
  pathToFileURL(requireHost.resolve('@deepseek-ai/dsh-session-data-persisted')).href)
const jsonlPersistence = await import(
  pathToFileURL(requireHost.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href)
const host = await import(pathToFileURL(join(pluginRoot, 'lib/index.js')).href)

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

async function hasSessionArtifact(dir) {
  try {
    return (await readdir(dir)).some((name) => name.startsWith('session.') && !name.endsWith('.lock'))
  } catch {
    return false
  }
}

/**
 * 只模拟存储/工作区边界；SessionStore、SessionData、JSONL 持久化用目标版本的真实实现。
 * 工作区与 storageDomain 仍是 fixture（它们的内部状态由测试直接断言）。
 */
async function fixture(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-vault-integration-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = new Context()
  const requests = new EventEmitter()
  const logs = []
  const disposed = []
  let handler
  let vaultFiber
  let routeReady = deferred()
  const server = createServer((req, res) => {
    requests.emit(req.url)
    void handler(req, res)
  })
  t.after(async () => {
    server.closeAllConnections()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })
  ctx.logger.exporters.set('test', { levels: { default: 3 }, export: (message) => logs.push(message) })

  const ids = options.ids ?? ['session-a']
  const liveIds = options.liveIds ?? ids
  const startInTrash = options.startInTrash ?? true
  const workspacePath = join(home, 'workspace')
  await mkdir(workspacePath)
  const sourcePath = join(workspacePath, 'keep.txt')
  await writeFile(sourcePath, '工作区文件不得被会话清理修改\n')
  let state = {
    initialized: true,
    workspaceIds: ['workspace-a'],
    archivedSessionIds: options.archivedIds ?? [],
  }
  let value = { entries: [] }
  const cache = new Map()
  const visibilityWindows = []
  const clientVisibilityWindows = []
  // 模拟真实 Web 客户端的 SessionManager.summaries：连接时通过 session.list()
  // 拿到所有持久化/存活会话（包含冷会话），随后依赖 api-session/removed 增量移除。
  const clientSessionIds = new Set(ids)
  const liveData = new Map()
  // startInTrash 的 fixture 要先走插件自己的 trash 事务；运行中状态在该准备完成后才生效。
  let runningIds = startInTrash ? [] : (options.runningIds ?? [])
  let store
  const workspace = {
    title: '测试工作区', sessionIds: [...ids],
    async detachSession(id) {
      workspace.sessionIds = workspace.sessionIds.filter((candidate) => candidate !== id)
      await options.afterDetach?.(id)
    },
  }
  const recordVisibility = () => {
    visibilityWindows.push(...store.list().map((session) => session.id).filter((id) =>
      !state.archivedSessionIds.includes(id) && !workspace.sessionIds.includes(id)))
    clientVisibilityWindows.push(...[...clientSessionIds].filter((id) =>
      !state.archivedSessionIds.includes(id) && !workspace.sessionIds.includes(id)))
  }
  const domain = {
    global: { get: () => value, async set(next) { value = next } },
    async close() {},
  }
  const servicesReady = deferred()
  ctx.plugin({
    name: 'fixture-host-services',
    apply(serviceCtx) {
      store = new SessionStore(serviceCtx)
      serviceCtx.provide('agents', { get: (id) => runningIds.includes(id) ? { status: 'running' } : undefined })
      serviceCtx.provide('workspaceRegistry', {
        get archivedSessionIds() { return state.archivedSessionIds },
        list: () => [workspace],
        async archiveSession(id) {
          if (!state.archivedSessionIds.includes(id)) {
            state = { ...state, archivedSessionIds: [...state.archivedSessionIds, id] }
          }
        },
        async unarchiveSession(id) {
          if (!state.archivedSessionIds.includes(id)) return
          state = { ...state, archivedSessionIds: state.archivedSessionIds.filter((candidate) => candidate !== id) }
          recordVisibility()
        },
      })
      serviceCtx.provide('storageDomain', {
        open: async () => domain,
        get: () => ({ table: () => ({
          keys: () => cache.keys(), get: (id) => cache.get(id), delete: async (id) => cache.delete(id),
        }) }),
      })
      serviceCtx.provide('webServer', {
        register(route) { handler = route.handler; routeReady.resolve(); return () => {} },
      })
      servicesReady.resolve()
    },
  })
  await servicesReady.promise
  // 0.3.0 的真实持久化/数据层：JSONL 后端 + persisted sessionData provider。
  await ctx.plugin(jsonlPersistence, { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  const coldData = []
  for (const id of ids) {
    const data = await ctx.sessionData.create(id, { cwd: workspacePath })
    if (liveIds.includes(id)) {
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      await data.flush()
      ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      liveData.set(id, data)
    } else {
      // 仅持久化、不进入内存 Store 的冷会话。
      await data.flush()
      coldData.push(data)
    }
    cache.set(id, { rows: { title: { val: `测试 ${id}` } } })
  }
  // 空会话的 data.flush() 只追加事件，不冲刷 handle；服务级 flush 才会 materialize 空会话。
  await ctx.sessionPersistence.flush()
  for (const data of coldData) await data.close()
  // 与真实 Agent Loop 一致：session 被释放时关闭它持有的数据句柄。
  ctx.on('session/disposed', (session) => {
    disposed.push(session.id)
    // 与真实 SessionController 一致：session/disposed 转发 api-session/removed 给客户端。
    ctx.emit('api-session/removed', session.id)
    const data = liveData.get(session.id)
    if (data !== undefined) {
      liveData.delete(session.id)
      void data.close().catch(() => {})
    }
  })
  // 与真实 ClientSessions.handleSessionRemoved 一致：收到 api-session/removed 时从客户端列表移除。
  ctx.on('api-session/removed', (sessionId) => {
    clientSessionIds.delete(sessionId)
  })
  if (options.failList?.()) {
    ctx.sessionPersistence.list = async () => { throw new Error('模拟存储列举失败') }
  }
  async function loadVault() {
    routeReady = deferred()
    vaultFiber = ctx.plugin(host.default)
    await routeReady.promise
  }
  await loadVault()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/dsh-session-vault/api`
  async function request(method, body) {
    const response = await fetch(`${base}/${method}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.value
  }
  // startInTrash：走插件自己的 trash 事务，把已加载会话移入回收站（更贴近真实状态）。
  if (startInTrash) {
    const trashed = await request('batch', { action: 'trash', sessionIds: ids })
    assert.deepEqual(trashed.failed, [], JSON.stringify(trashed))
    assert.deepEqual(trashed.succeeded, ids)
  }
  runningIds = options.runningIds ?? []
  return {
    home, store, workspace, cache, sourcePath, logs, disposed, visibilityWindows, clientVisibilityWindows, clientSessionIds,
    state: () => state,
    entries: () => value.entries,
    snapshot: () => request('snapshot'),
    batch: (action, sessionIds = ids) => request('batch', { action, sessionIds }),
    snapshotRequested: () => once(requests, '/dsh-session-vault/api/snapshot'),
    clientUngrouped() {
      return [...clientSessionIds].filter((id) => !state.archivedSessionIds.includes(id) && !workspace.sessionIds.includes(id))
    },
    async ungrouped() {
      const sessionIds = [...new Set([
        ...store.list().map((session) => session.id),
        ...(await ctx.sessionPersistence.list()).map((row) => row.header.id),
      ])]
      return sessionIds.filter((id) => !state.archivedSessionIds.includes(id) && !workspace.sessionIds.includes(id))
    },
    async reload() { await vaultFiber.dispose(); await loadVault() },
  }
}

test('永久清除已加载会话并刷新后，不得出现未分组幽灵会话', { timeout: 15000 }, async (t) => {
  const app = await fixture(t)
  assert.deepEqual(await app.ungrouped(), [])
  assert.deepEqual(await app.batch('purge'), { succeeded: ['session-a'], failed: [] })
  assert.deepEqual((await app.snapshot()).counts, { active: 0, archived: 0, trash: 0 })
  assert.deepEqual(await app.ungrouped(), [])
  assert.equal(app.store.get('session-a'), undefined)
  assert.deepEqual(app.disposed, ['session-a'])
  assert.deepEqual(app.visibilityWindows, [], '解除隐藏时不得仍有无工作区的内存会话')
  assert.deepEqual(app.state().archivedSessionIds, [])
  assert.equal(app.cache.has('session-a'), false)
  assert.equal(existsSync(join(app.home, 'session-vault/purging/session-a')), false)
  assert.equal(await readFile(app.sourcePath, 'utf8'), '工作区文件不得被会话清理修改\n')
  assert.deepEqual(app.logs.filter((log) => log.type === 'warn'), [])
})

test('批量清除同时处理已加载与未加载会话', { timeout: 15000 }, async (t) => {
  const app = await fixture(t, { ids: ['session-a', 'session-b', 'session-c'], liveIds: ['session-a', 'session-b'] })
  assert.deepEqual(await app.batch('purge'), { succeeded: ['session-a', 'session-b', 'session-c'], failed: [] })
  await app.snapshot()
  assert.deepEqual(await app.ungrouped(), [])
  assert.deepEqual(app.store.list(), [])
  assert.deepEqual(app.state().archivedSessionIds, [])
  assert.equal(app.cache.size, 0)
})

test('移入回收站、恢复再清除，不影响其它会话', { timeout: 15000 }, async (t) => {
  const app = await fixture(t, { startInTrash: false, ids: ['session-a', 'session-b'] })
  assert.equal((await app.snapshot()).counts.active, 2)
  assert.deepEqual(await app.batch('trash', ['session-a']), { succeeded: ['session-a'], failed: [] })
  assert.deepEqual((await app.snapshot()).counts, { active: 1, archived: 0, trash: 1 })
  assert.ok(app.state().archivedSessionIds.includes('session-a'), '回收站会话不能被当作孤儿解除隐藏')
  assert.ok(app.store.get('session-a'), '可恢复删除不驱逐会话')
  assert.deepEqual(await app.batch('restore', ['session-a']), { succeeded: ['session-a'], failed: [] })
  assert.equal((await app.snapshot()).counts.active, 2)
  await app.batch('trash', ['session-a'])
  assert.deepEqual(await app.batch('purge', ['session-a']), { succeeded: ['session-a'], failed: [] })
  const snapshot = await app.snapshot()
  assert.deepEqual(snapshot.sessions.map((row) => row.sessionId), ['session-b'])
  assert.deepEqual(await app.ungrouped(), [])
  assert.equal(app.store.get('session-a'), undefined)
  assert.ok(app.store.get('session-b'))
  assert.ok(app.cache.has('session-b'))
})

test('清除与快照并发时，不得提前解除归档隐藏', { timeout: 15000 }, async (t) => {
  const reached = deferred()
  const release = deferred()
  const app = await fixture(t, { afterDetach: async () => { reached.resolve(); await release.promise } })
  const purge = app.batch('purge')
  await reached.promise
  const requested = app.snapshotRequested()
  const snapshot = app.snapshot()
  let snapshotCompleted = false
  snapshot.then(() => { snapshotCompleted = true })
  let hiddenDuringPurge
  let readCompletedDuringPurge
  try {
    await requested
    await setImmediate()
    hiddenDuringPurge = app.state().archivedSessionIds.includes('session-a')
    readCompletedDuringPurge = snapshotCompleted
  } finally {
    release.resolve()
    await Promise.all([purge, snapshot])
  }
  assert.equal(hiddenDuringPurge, true, '快照对账不能清掉正在执行清除事务的隐藏标记')
  assert.equal(readCompletedDuringPurge, false, '快照应等待清除事务提交完成')
  assert.deepEqual(await app.ungrouped(), [])
  assert.deepEqual(app.visibilityWindows, [])
})

test('内存清理失败时保持隐藏与重试目录，重载插件后完成清理', { timeout: 15000 }, async (t) => {
  const app = await fixture(t)
  const entry = app.store.liveEntryFor(app.store.get('session-a'))
  const detach = entry.detach
  entry.detach = () => { throw new Error('模拟内存会话释放失败') }
  const result = await app.batch('purge')
  assert.deepEqual(result.succeeded, [])
  assert.equal(result.failed[0]?.code, 'purge-pending')
  await app.snapshot()
  assert.deepEqual(await app.ungrouped(), [])
  assert.ok(app.state().archivedSessionIds.includes('session-a'))
  assert.ok(existsSync(join(app.home, 'session-vault/purging/session-a')))
  entry.detach = detach
  await app.reload()
  assert.equal(app.store.get('session-a'), undefined)
  assert.equal(existsSync(join(app.home, 'session-vault/purging/session-a')), false)
  assert.deepEqual(app.state().archivedSessionIds, [])
})

test('运行中会话禁止移入回收站', { timeout: 15000 }, async (t) => {
  const app = await fixture(t, { startInTrash: false, runningIds: ['session-a'] })
  const result = await app.batch('trash')
  assert.deepEqual(result.succeeded, [])
  assert.equal(result.failed.length, 1)
  assert.ok(app.store.get('session-a'))
  assert.equal((await app.snapshot()).counts.active, 1)
})

test('回收站中重新运行的会话不得被永久清除', { timeout: 15000 }, async (t) => {
  const app = await fixture(t, { runningIds: ['session-a'] })
  const result = await app.batch('purge')
  assert.deepEqual(result.succeeded, [])
  assert.equal(result.failed[0]?.code, 'session-busy')
  assert.equal(app.entries().length, 1)
  assert.ok(app.store.get('session-a'))
  assert.ok(await hasSessionArtifact(join(app.home, 'session-vault/trash/session-a')))
})

test('持久化列举失败时保留归档状态', { timeout: 15000 }, async (t) => {
  const app = await fixture(t, { startInTrash: false, archivedIds: ['session-a'], failList: () => true })
  assert.ok(app.state().archivedSessionIds.includes('session-a'))
  assert.ok(app.store.get('session-a'))
})

test('永久清除未加载的冷会话后，客户端不得把它们显示在未分组中', { timeout: 15000 }, async (t) => {
  const coldIds = ['session-c1', 'session-c2', 'session-c3']
  const app = await fixture(t, { ids: coldIds, liveIds: [] })
  assert.deepEqual(app.clientUngrouped(), [])
  assert.deepEqual(await app.batch('purge', coldIds), { succeeded: coldIds, failed: [] })
  assert.deepEqual(app.clientUngrouped(), [], '冷会话被永久清除后不得出现在客户端未分组列表中')
  assert.deepEqual([...app.clientSessionIds], [], '客户端会话列表应收到 api-session/removed 并移除已清除冷会话')
  assert.deepEqual(app.clientVisibilityWindows, [], '解除归档隐藏前必须先通知客户端移除，不得出现未分组闪烁')
  assert.deepEqual(await app.ungrouped(), [])
})

test('批量清空回收站不按会话数线性串行空等（性能回归防护）', { timeout: 20000 }, async (t) => {
  const ids = Array.from({ length: 10 }, (_, index) => `session-${String(index + 1).padStart(2, '0')}`)
  const app = await fixture(t, { ids, liveIds: ['session-01', 'session-02'] })
  const startedAt = performance.now()
  const result = await app.batch('purge', ids)
  const elapsedMs = performance.now() - startedAt
  assert.deepEqual(result, { succeeded: ids, failed: [] })
  assert.deepEqual(app.clientUngrouped(), [])
  assert.deepEqual(await app.ungrouped(), [])
  assert.ok(elapsedMs < 2500, `批量清空 10 个会话耗时 ${Math.round(elapsedMs)}ms，预期 < 2500ms（避免逐个串行空等卡顿）`)
})

test('批量清空纯冷会话回收站几乎无额外等待', { timeout: 20000 }, async (t) => {
  const ids = Array.from({ length: 12 }, (_, index) => `session-a${String(index + 1).padStart(2, '0')}`)
  const app = await fixture(t, { ids, liveIds: [] })
  const startedAt = performance.now()
  const result = await app.batch('purge', ids)
  const elapsedMs = performance.now() - startedAt
  assert.deepEqual(result, { succeeded: ids, failed: [] })
  assert.deepEqual(app.clientUngrouped(), [])
  assert.ok(elapsedMs < 1000, `批量清空 12 个冷会话耗时 ${Math.round(elapsedMs)}ms，预期 < 1000ms`)
})

test('批量清空回收站混有运行中会话时，其余会话正常清除且不产生未分组幽灵', { timeout: 15000 }, async (t) => {
  const ids = ['session-b1', 'session-b2', 'session-b3']
  const app = await fixture(t, { ids, liveIds: ['session-b2'], runningIds: ['session-b2'] })
  const result = await app.batch('purge', ids)
  assert.deepEqual(result.succeeded, ['session-b1', 'session-b3'])
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0]?.sessionId, 'session-b2')
  assert.equal(result.failed[0]?.code, 'session-busy')
  assert.deepEqual(app.clientUngrouped(), [])
  assert.deepEqual(await app.ungrouped(), [])
  assert.equal(app.entries().length, 1)
  assert.equal(app.entries()[0]?.sessionId, 'session-b2')
})
