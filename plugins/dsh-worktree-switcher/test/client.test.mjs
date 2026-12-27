/**
 * 浏览器半的纯函数与接线测试：不依赖真实 DOM，只验证分组/过滤/定位/文案、
 * 样式令牌约束，以及 apply() 是否把切换器正确注册为 hero.options 的遮蔽条目。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

let registration = null
globalThis.window = {
  __ModuleLoader__: {
    load(definition) { registration = definition },
  },
}
await import('../lib/client.js')

const reactStub = {
  createElement: () => null,
  Fragment: Symbol('Fragment'),
  useCallback: (fn) => fn,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [value, () => {}],
}
const client = registration.factory((name) => {
  if (name === 'react') return reactStub
  throw new Error(`unexpected require: ${name}`)
})
const { NS, zh, en, branchNameProblem, buildMenuModel, menuPlacement, describeError, poolPreviewPath } = client.__internals

/** 一份覆盖各种状态（当前在链接工作树、主工作树、缺失/锁定/分离/bare）的快照。 */
function sampleInfo() {
  return {
    repoRoot: 'C:/repo',
    pool: 'C:/repo/.agents/worktrees',
    current: { path: 'C:/repo/.agents/worktrees/feat', branch: 'feat', commit: 'aaa1111', detached: false, linked: true },
    worktrees: [
      { path: 'C:/repo', branch: 'main', commit: 'bbb2222', detached: false, bare: false, main: true, current: false, locked: false, prunable: false, exists: true, poolName: null },
      { path: 'C:/repo/.agents/worktrees/feat', branch: 'feat', commit: 'aaa1111', detached: false, bare: false, main: false, current: true, locked: false, prunable: false, exists: true, poolName: 'feat' },
      { path: 'C:/repo/.agents/worktrees/gone', branch: 'gone', commit: 'ccc3333', detached: false, bare: false, main: false, current: false, locked: true, prunable: true, exists: false, poolName: 'gone' },
      { path: 'C:/repo/.agents/worktrees/det', branch: null, commit: 'ddd4444', detached: true, bare: false, main: false, current: false, locked: false, prunable: false, exists: true, poolName: 'det' },
      { path: 'C:/bare.git', branch: null, commit: null, detached: false, bare: true, main: false, current: false, locked: false, prunable: false, exists: false, poolName: null },
    ],
    branches: [
      { name: 'main', commit: 'bbb2222', date: '2026-12-01', upstream: null, subject: 'init' },
      { name: 'feat', commit: 'aaa1111', date: '2026-12-10', upstream: null, subject: 'feature' },
      { name: 'develop', commit: 'ddd4444', date: '2026-12-05', upstream: 'origin/develop', subject: 'dev work' },
      { name: 'release/2.0', commit: 'eee5555', date: '2026-12-08', upstream: 'origin/release/2.0', subject: 'release prep' },
    ],
    remotes: [
      {
        name: 'origin',
        branches: [
          { name: 'develop', ref: 'refs/remotes/origin/develop', full: 'origin/develop', commit: 'ddd4444', date: '2026-12-05', subject: 'dev' },
          { name: 'feature/remote-only', ref: 'refs/remotes/origin/feature/remote-only', full: 'origin/feature/remote-only', commit: 'fff6666', date: '2026-12-09', subject: 'remote only' },
        ],
      },
    ],
  }
}

test('模块注册 id 与包名一致，导出 apply / inject', () => {
  assert.equal(registration.id, 'dsh-worktree-switcher')
  assert.equal(typeof client.apply, 'function')
  assert.deepEqual(client.inject, ['slots', 'locale'])
  assert.equal(NS, 'worktree-switcher')
})

test('中英文字典键完全一致，且每个错误码都有对应文案', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const code of [
    'INVALID_BRANCH_NAME', 'BRANCH_EXISTS', 'WORKTREE_NOT_FOUND', 'WORKTREE_MISSING', 'BRANCH_NOT_FOUND',
    'BUSY', 'NOT_A_GIT_REPO', 'SESSION_NOT_LOADED', 'GIT_NOT_FOUND', 'GIT_FAILED', 'CANCELLED',
    'NO_COMMIT', 'NO_MAIN_WORKTREE', 'CWD_UNAVAILABLE', 'POOL_EXHAUSTED', 'BAD_REQUEST', 'UNKNOWN_ACTION', 'NETWORK', 'UNKNOWN',
  ]) {
    assert.ok(`error.${code}` in zh, `zh missing error.${code}`)
    assert.ok(`error.${code}` in en, `en missing error.${code}`)
  }
  // 文案占位符两语一致。
  for (const key of Object.keys(zh)) {
    const placeholders = (text) => (text.match(/\{[a-zA-Z]+\}/g) || []).sort().join(',')
    assert.equal(placeholders(zh[key]), placeholders(en[key]), key)
  }
})

test('buildMenuModel：工作树主目录在前、当前项禁用、缺失项禁用、bare 不出现', () => {
  const model = buildMenuModel(sampleInfo(), '')
  assert.deepEqual(model.worktrees.map((item) => item.name), ['main', 'detached @ ddd4444', 'feat', 'gone'])
  const [main, detached, feat, gone] = model.worktrees
  assert.equal(main.main, true)
  assert.equal(main.disabled, false)
  assert.equal(main.current, false)
  assert.equal(feat.current, true)
  assert.equal(feat.disabled, true)
  assert.equal(feat.poolName, 'feat')
  assert.equal(gone.missing, true)
  assert.equal(gone.disabled, true)
  assert.equal(gone.locked, true)
  assert.equal(detached.current, false)
  assert.equal(detached.disabled, false)
  assert.equal(model.exit, true)
  assert.equal(model.empty, false)
})

test('buildMenuModel：本地组排除已检出分支并按日期倒序；远程组排除已有本地同名分支', () => {
  const model = buildMenuModel(sampleInfo(), '')
  assert.deepEqual(model.local.map((item) => item.name), ['release/2.0', 'develop'])
  assert.deepEqual(model.remote.map((item) => item.full), ['origin/feature/remote-only'])
  assert.equal(model.local[0].kind, 'local')
  assert.equal(model.remote[0].kind, 'remote')
  assert.equal(model.remote[0].remote, 'origin')
  assert.equal(model.remote[0].branch, 'feature/remote-only')
})

test('buildMenuModel：搜索覆盖分支名、路径与提交说明；无匹配时 empty', () => {
  const info = sampleInfo()
  const release = buildMenuModel(info, 'RELEASE')
  assert.deepEqual(release.local.map((item) => item.name), ['release/2.0'])
  assert.equal(release.worktrees.length, 0)
  assert.equal(release.remote.length, 0)
  assert.equal(release.empty, false)

  const byPath = buildMenuModel(info, '.agents/worktrees/gone')
  assert.deepEqual(byPath.worktrees.map((item) => item.name), ['gone'])

  const bySubject = buildMenuModel(info, 'remote only')
  assert.deepEqual(bySubject.remote.map((item) => item.full), ['origin/feature/remote-only'])

  const none = buildMenuModel(info, 'zzz-no-such')
  assert.equal(none.empty, true)
  assert.equal(none.exit, true)
})

test('buildMenuModel：在当前即主工作树时 exit 为 false；空快照安全', () => {
  const info = sampleInfo()
  info.worktrees = info.worktrees.map((item) => ({ ...item, current: item.main === true }))
  info.current = { path: 'C:/repo', branch: 'main', commit: 'bbb2222', detached: false, linked: false }
  assert.equal(buildMenuModel(info, '').exit, false)
  assert.deepEqual(buildMenuModel(null, ''), { worktrees: [], local: [], remote: [], exit: false, empty: true, hiddenLocal: 0, hiddenRemote: 0 })
  assert.equal(buildMenuModel(undefined, 'x').empty, true)
})

test('buildMenuModel：无搜索词时截断本地 50 / 远程 30 并给出隐藏数量；搜索时放开', () => {
  const info = sampleInfo()
  info.branches = Array.from({ length: 55 }, (_, index) => ({ name: `local-${String(index).padStart(2, '0')}`, commit: 'aaaaaaa', date: `2026-11-${String((index % 28) + 1).padStart(2, '0')}`, upstream: null, subject: '' }))
  info.remotes = [{ name: 'origin', branches: Array.from({ length: 35 }, (_, index) => ({ name: `remote-${String(index).padStart(2, '0')}`, ref: 'refs/remotes/origin/x', full: `origin/remote-${String(index).padStart(2, '0')}`, commit: 'bbbbbbb', date: '2026-11-01', subject: '' })) }]
  const all = buildMenuModel(info, '')
  assert.equal(all.local.length, 50)
  assert.equal(all.hiddenLocal, 5)
  assert.equal(all.remote.length, 30)
  assert.equal(all.hiddenRemote, 5)
  const searched = buildMenuModel(info, 'local-54')
  assert.deepEqual(searched.local.map((item) => item.name), ['local-54'])
  assert.equal(searched.hiddenLocal, 0)
  const searchedRemote = buildMenuModel(info, 'remote-34')
  assert.deepEqual(searchedRemote.remote.map((item) => item.full), ['origin/remote-34'])
})

test('menuPlacement：优先向下展开，底部空间不足时翻到上方，左右夹在视口内', () => {
  const top = menuPlacement({ top: 40, bottom: 68, left: 900, right: 1000 }, { width: 1100, height: 800 })
  assert.deepEqual(top, { top: 74, left: 616, width: 384, maxHeight: 430 })

  const bottom = menuPlacement({ top: 740, bottom: 768, left: 100, right: 200 }, { width: 1100, height: 800 })
  assert.equal(bottom.maxHeight, 430)
  assert.equal(bottom.top, 304)
  assert.equal(bottom.left, 8)

  const narrow = menuPlacement({ top: 40, bottom: 68, left: 10, right: 60 }, { width: 320, height: 600 })
  assert.equal(narrow.width, 304)
  assert.equal(narrow.left, 8)
  assert.ok(narrow.top + narrow.maxHeight <= 600)
})

test('branchNameProblem 与 Host 同口径', () => {
  for (const good of ['feature/my-task', 'fix_123', 'release/v2.0', 'a/b/c']) assert.equal(branchNameProblem(good), null, good)
  for (const bad of ['', ' ', 'has space', '-dash', 'a..b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a@{b}', '/lead', 'trail/', 'a//b', '.hidden', 'a/.hidden', 'a.lock', 'end.', '@', 'x'.repeat(201)]) {
    assert.equal(branchNameProblem(bad), 'INVALID_BRANCH_NAME', JSON.stringify(bad))
  }
})

test('describeError：已知错误码本地化，Git 失败附带原因，未知错误码兜底', () => {
  const tZh = (key, params = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  const tEn = (key, params = {}) => (en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  assert.equal(describeError(tZh, { code: 'BUSY', message: 'agent busy' }), zh['error.BUSY'])
  assert.equal(describeError(tEn, { code: 'BUSY' }), en['error.BUSY'])
  const gitFailed = describeError(tZh, { code: 'GIT_FAILED', message: '创建工作树失败：fatal: boom' })
  assert.ok(gitFailed.startsWith(zh['error.GIT_FAILED']))
  assert.ok(gitFailed.includes('fatal: boom'))
  assert.equal(describeError(tZh, { code: 'SOMETHING_NEW', message: 'boom' }), '操作失败：boom')
  assert.equal(describeError(tZh, null), zh['error.UNKNOWN'])
  assert.equal(poolPreviewPath(' feature/x '), 'feature/x')
  assert.equal(poolPreviewPath(''), '…')
})

test('样式只用主题令牌：没有硬编码彩色值，所有 --dsw-* 变量属于主题/基础令牌白名单', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const styles = source.slice(source.indexOf('const STYLES = `'), source.indexOf('// ------------------------------------------------------------------ 组件'))
  const allowed = new Set([
    '--dsw-radius-sm', '--dsw-radius-lg', '--dsw-radius-xs',
    '--dsw-focus-ring-width', '--dsw-focus-ring-color', '--ds-font-family-code',
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-overlay',
    '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-brand-primary',
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-label-on-color',
    '--dsw-alias-state-error-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-state-success-primary', '--dsw-alias-state-business-primary',
    '--dsw-alias-interactive-bg-hover', '--dsw-alias-bg-hover', '--dsw-alias-bg-sunken',
  ])
  for (const match of styles.matchAll(/var\((--[a-z0-9-]+)/g)) {
    assert.ok(allowed.has(match[1]), `未登记的 CSS 变量 ${match[1]}`)
  }
  const hex = [...styles.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase())
  assert.deepEqual([...new Set(hex)], ['#fff'])
  assert.equal(/url\(http|@import/.test(styles), false)
  assert.equal(/@deepseek-ai\/dsh-client-ui-primitives/.test(source), false)
})

test('apply：注册字典、样式与遮蔽内置单元的同名条目（rc.1 内置 id worktree-ui.option，priority -1）', () => {
  const calls = { locale: [], effects: [], inject: [], register: [] }
  const disposers = []
  const ctx = {
    effect(fn, label) {
      calls.effects.push(label)
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    locale: {
      register(ns, dicts) {
        calls.locale.push({ ns, dicts })
        return () => {}
      },
    },
    slots: {
      inject(key, callback) {
        calls.inject.push(key)
        return callback()
      },
      register(options, component) {
        calls.register.push({ options, component })
        return () => {}
      },
    },
  }
  client.apply(ctx)
  assert.equal(calls.locale.length, 1)
  assert.equal(calls.locale[0].ns, 'worktree-switcher')
  assert.equal(calls.locale[0].dicts.zh, zh)
  assert.equal(calls.locale[0].dicts.en, en)
  assert.deepEqual(calls.inject, ['conversation.hero.options'])
  assert.equal(calls.register.length, 1)
  const { options, component } = calls.register[0]
  assert.equal(options.name, 'conversation.hero.options')
  // 0.4.0-rc.1 起内置工作树选项的 hero.options 条目 id 是 worktree-ui.option；
  // 同 id + 更低 priority 才会遮蔽它（旧版 id 为 forge-panel.worktree）。
  assert.equal(options.id, 'worktree-ui.option')
  assert.equal(options.priority, -1)
  assert.equal(options.locale, 'worktree-switcher')
  assert.equal(typeof component, 'function')
  // document 不存在的 Node 环境里样式回调安静跳过，其余 disposer 可正常执行。
  assert.equal(calls.effects.length, 3)
  for (const disposer of disposers) disposer()
})
