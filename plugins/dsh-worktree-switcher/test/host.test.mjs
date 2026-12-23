/**
 * Host 半集成测试：在系统临时目录里建真实 git 仓库，验证状态读取、工作树切换、
 * 分支工作树创建、远程跟踪分支、忙碌拒绝、HTTP 路由与参数校验。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

import {
  apply as hostApply,
  handleHttp,
  parseWorktreeList,
  performAction,
  samePath,
  validateBranchName,
} from '../lib/index.js'

/** 同步跑一条 git 命令（测试准备用）。 */
function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/** 建一个含 main / feature/login / develop 三个本地分支的临时仓库；仓库放在临时根目录的 repo/ 下，便于在仓库外放旁路工作树。 */
async function setupRepo(t) {
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'dws-host-')))
  t.after(async () => { await fsp.rm(root, { recursive: true, force: true }) })
  const repo = path.join(root, 'repo')
  await fsp.mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'DWS Tester')
  git(repo, 'config', 'user.email', 'tester@example.invalid')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'config', 'core.autocrlf', 'false')
  await fsp.writeFile(path.join(repo, 'README.md'), '# demo\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'checkout', '-q', '-b', 'feature/login')
  await fsp.writeFile(path.join(repo, 'login.txt'), 'login feature\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'add login feature')
  const featureTip = git(repo, 'rev-parse', 'HEAD').trim()
  git(repo, 'checkout', '-q', 'main')
  git(repo, 'branch', 'develop')
  return { root, repo, featureTip, mainTip: git(repo, 'rev-parse', 'main').trim() }
}

/** 伪造 Host ctx：单个已加载 Agent + 会真实改 cwd 的 workingDirectory。 */
function harness(cwd) {
  const state = { cwd }
  const agent = {
    id: 'sess-1',
    session: { id: 'sess-1' },
    busy: false,
    runMaintenance(job) {
      if (this.busy) throw new Error('agent "sess-1" already has active work')
      return job(new AbortController().signal)
    },
  }
  const ctx = {
    agents: new Map([['sess-1', agent]]),
    workingDirectory: {
      async ensure() { return fsp.realpath(state.cwd) },
      async set(_agent, target) {
        const real = await fsp.realpath(target)
        state.cwd = real
        return real
      },
      get() { return state.cwd },
    },
  }
  return { ctx, agent, state }
}

/** 业务成功时的 value；失败时抛出带 code 的对象，方便断言。 */
async function call(ctx, request) {
  try {
    return { ok: true, value: await performAction(ctx, ctx.agents.get('sess-1'), request) }
  } catch (error) {
    return { ok: false, code: error?.code, message: error?.message }
  }
}

test('parseWorktreeList 解析常规、分离 HEAD、锁定与 bare 条目', () => {
  const parsed = parseWorktreeList([
    'worktree C:/repo',
    'HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'branch refs/heads/main',
    '',
    'worktree C:/repo/.agents/worktrees/detached',
    'HEAD bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'detached',
    'locked reason here',
    '',
    'worktree C:/bare.git',
    'bare',
    '',
  ].join('\n'))
  assert.equal(parsed.length, 3)
  assert.deepEqual(parsed[0], { path: 'C:/repo', head: 'a'.repeat(40), branch: 'main', detached: false, bare: false, locked: false, prunable: false })
  assert.equal(parsed[1].branch, null)
  assert.equal(parsed[1].detached, true)
  assert.equal(parsed[1].locked, true)
  assert.equal(parsed[2].bare, true)
})

test('validateBranchName 接受合法名并拒绝明显非法名', () => {
  for (const good of ['feature/my-task', 'fix_123', 'release/v2.0', 'a/b/c']) assert.equal(validateBranchName(good), good)
  for (const bad of ['', 'has space', '-dash', 'a..b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a@{b}', '/lead', 'trail/', 'a//b', '.hidden', 'a/.hidden', 'a.lock', 'end.', '@']) {
    assert.throws(() => validateBranchName(bad), (error) => error.code === 'INVALID_BRANCH_NAME', JSON.stringify(bad))
  }
})

test('status：初始仓库只列主干与本地分支，且当前在主工作树', async (t) => {
  const { repo } = await setupRepo(t)
  const { ctx } = harness(repo)
  const result = await call(ctx, { action: 'status' })
  assert.equal(result.ok, true)
  const info = result.value
  assert.equal(info.current.branch, 'main')
  assert.equal(info.current.linked, false)
  assert.equal(info.worktrees.length, 1)
  assert.equal(info.worktrees[0].main, true)
  assert.equal(info.worktrees[0].current, true)
  assert.equal(info.worktrees[0].exists, true)
  assert.equal(info.repoRoot, repo)
  assert.deepEqual(info.branches.map((branch) => branch.name).sort(), ['develop', 'feature/login', 'main'])
  assert.equal(info.branches.find((branch) => branch.name === 'main').ref, 'refs/heads/main')
  assert.deepEqual(info.remotes, [])
})

test('switch-branch：未检出的本地分支在建好池内工作树后切换过去，且工作区干净', async (t) => {
  const { repo, featureTip } = await setupRepo(t)
  const { ctx, state } = harness(repo)
  const result = await call(ctx, { action: 'switch-branch', name: 'feature/login' })
  assert.equal(result.ok, true, result.message)
  const info = result.value
  const expected = path.join(repo, '.agents', 'worktrees', 'feature', 'login')
  assert.equal(info.current.branch, 'feature/login')
  assert.equal(info.current.commit, featureTip.slice(0, 7))
  assert.equal(info.current.linked, true)
  assert.equal(samePath(info.current.path, expected), true)
  assert.equal(samePath(state.cwd, expected), true)
  assert.equal(info.pool, path.join(repo, '.agents', 'worktrees'))
  const created = info.worktrees.find((item) => item.branch === 'feature/login')
  assert.equal(created.poolName, 'feature/login')
  assert.equal(created.exists, true)
  assert.equal(created.current, true)
  assert.equal(created.main, false)
  // .gitignore 让池内容不进入主工作树状态；工作树自身完全干净。
  assert.equal((await fsp.readFile(path.join(repo, '.agents', 'worktrees', '.gitignore'), 'utf8')), '*\n')
  assert.equal(git(repo, 'status', '--porcelain').trim(), '')
  assert.equal(git(expected, 'status', '--porcelain').trim(), '')
  assert.equal(git(expected, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature/login')
  assert.equal(await fsp.readFile(path.join(expected, 'login.txt'), 'utf8'), 'login feature\n')
  // 主工作树仍停在 main，未被切分支。
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main')
})

test('switch-worktree 与 exit：在多个工作树之间往返，并拒绝未知路径', async (t) => {
  const { repo } = await setupRepo(t)
  const { ctx, state } = harness(repo)
  const first = await call(ctx, { action: 'switch-branch', name: 'develop' })
  assert.equal(first.ok, true, first.message)
  const developPath = first.value.current.path
  const mainPath = repo

  const unknown = await call(ctx, { action: 'switch-worktree', path: path.join(repo, 'no-such-dir') })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'WORKTREE_NOT_FOUND')
  assert.equal(samePath(state.cwd, developPath), true)

  const back = await call(ctx, { action: 'switch-worktree', path: mainPath })
  assert.equal(back.ok, true, back.message)
  assert.equal(back.value.current.branch, 'main')
  assert.equal(back.value.current.linked, false)
  assert.equal(samePath(state.cwd, mainPath), true)

  await call(ctx, { action: 'switch-worktree', path: developPath })
  assert.equal(samePath(state.cwd, developPath), true)
  const exited = await call(ctx, { action: 'exit' })
  assert.equal(exited.ok, true, exited.message)
  assert.equal(exited.value.current.branch, 'main')
  assert.equal(samePath(state.cwd, mainPath), true)
})

test('分支已被池外工作树检出时：直接进入那个工作树，不再新建', async (t) => {
  const { root, repo } = await setupRepo(t)
  const external = path.join(root, 'external-develop')
  git(repo, 'worktree', 'add', '-q', external, 'develop')
  const { ctx, state } = harness(repo)

  const listed = await call(ctx, { action: 'status' })
  const externalItem = listed.value.worktrees.find((item) => item.branch === 'develop')
  assert.ok(externalItem)
  assert.equal(externalItem.poolName, null)
  assert.equal(externalItem.main, false)

  const switched = await call(ctx, { action: 'switch-branch', name: 'develop' })
  assert.equal(switched.ok, true, switched.message)
  assert.equal(samePath(switched.value.current.path, external), true)
  assert.equal(samePath(state.cwd, external), true)
  assert.equal(switched.value.worktrees.filter((item) => item.branch === 'develop').length, 1)
  assert.equal(await fsp.stat(path.join(repo, '.agents', 'worktrees', 'develop')).then(() => true, () => false), false)
})

test('switch-remote：没有同名本地分支时创建跟踪分支与工作树', async (t) => {
  const { repo, featureTip } = await setupRepo(t)
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/demo.git')
  git(repo, 'update-ref', 'refs/remotes/origin/release/2.0', featureTip)
  git(repo, 'update-ref', 'refs/remotes/origin/feature/login', featureTip)
  const { ctx } = harness(repo)

  const before = await call(ctx, { action: 'status' })
  const remoteGroup = before.value.remotes.find((group) => group.name === 'origin')
  assert.ok(remoteGroup)
  assert.deepEqual(remoteGroup.branches.map((branch) => branch.name).sort(), ['feature/login', 'release/2.0'])

  const result = await call(ctx, { action: 'switch-remote', remote: 'origin', branch: 'release/2.0' })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.value.current.branch, 'release/2.0')
  assert.equal(result.value.current.commit, featureTip.slice(0, 7))
  assert.equal(result.value.current.linked, true)
  const created = result.value.branches.find((branch) => branch.name === 'release/2.0')
  assert.ok(created, '本地应出现 release/2.0')
  assert.equal(created.upstream, 'origin/release/2.0')
  assert.equal(git(result.value.current.path, 'rev-parse', '--abbrev-ref', '@{upstream}').trim(), 'origin/release/2.0')

  // 远程分支已有同名本地分支：再点一次应进已有工作树而不是报错或重复创建。
  const again = await call(ctx, { action: 'switch-remote', remote: 'origin', branch: 'release/2.0' })
  assert.equal(again.ok, true, again.message)
  assert.equal(again.value.worktrees.filter((item) => item.branch === 'release/2.0').length, 1)
})

test('create-branch：从指定本地分支新建分支、工作树并切换；校验重名与非法名', async (t) => {
  const { repo, featureTip } = await setupRepo(t)
  const { ctx } = harness(repo)

  const invalid = await call(ctx, { action: 'create-branch', name: 'bad name', from: null })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'INVALID_BRANCH_NAME')
  const existing = await call(ctx, { action: 'create-branch', name: 'develop', from: null })
  assert.equal(existing.ok, false)
  assert.equal(existing.code, 'BRANCH_EXISTS')
  const missingBase = await call(ctx, { action: 'create-branch', name: 'feat/x', from: 'no-such-branch' })
  assert.equal(missingBase.ok, false)
  assert.equal(missingBase.code, 'BRANCH_NOT_FOUND')

  const created = await call(ctx, { action: 'create-branch', name: 'feat/new-ui', from: 'feature/login' })
  assert.equal(created.ok, true, created.message)
  const info = created.value
  assert.equal(info.current.branch, 'feat/new-ui')
  assert.equal(info.current.commit, featureTip.slice(0, 7))
  assert.equal(samePath(info.current.path, path.join(repo, '.agents', 'worktrees', 'feat', 'new-ui')), true)
  assert.equal(git(info.current.path, 'rev-parse', 'HEAD').trim(), featureTip)
  assert.equal(git(info.current.path, 'status', '--porcelain').trim(), '')
  // 起点是 feature/login 的提交，而不是它当前所在的工作树分支。
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main')

  // 从当前 HEAD 新建：此时 HEAD 在 feat/new-ui，新分支应与它同提交。
  const second = await call(ctx, { action: 'create-branch', name: 'feat/child', from: null })
  assert.equal(second.ok, true, second.message)
  assert.equal(second.value.current.branch, 'feat/child')
  assert.equal(second.value.current.commit, featureTip.slice(0, 7))
})

test('空仓库（尚无提交）可以读状态，但拒绝创建分支工作树', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dws-empty-'))
  t.after(async () => { await fsp.rm(root, { recursive: true, force: true }) })
  const repo = await fsp.realpath(root)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'DWS Tester')
  git(repo, 'config', 'user.email', 'tester@example.invalid')
  git(repo, 'config', 'commit.gpgsign', 'false')
  const { ctx } = harness(repo)
  const status = await call(ctx, { action: 'status' })
  assert.equal(status.ok, true, status.message)
  assert.equal(status.value.current.branch, 'main')
  assert.equal(status.value.current.commit, null)
  const created = await call(ctx, { action: 'create-branch', name: 'feat/x', from: null })
  assert.equal(created.ok, false)
  assert.equal(created.code, 'NO_COMMIT')
})

test('会话忙碌时拒绝写操作并保持目录不变；只读 status 不受影响', async (t) => {
  const { repo } = await setupRepo(t)
  const { ctx, agent, state } = harness(repo)
  agent.busy = true
  const status = await call(ctx, { action: 'status' })
  assert.equal(status.ok, true)
  for (const request of [
    { action: 'switch-branch', name: 'develop' },
    { action: 'create-branch', name: 'feat/busy', from: null },
    { action: 'exit' },
  ]) {
    const result = await call(ctx, request)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'BUSY', request.action)
    assert.equal(samePath(state.cwd, repo), true)
  }
  assert.equal(git(repo, 'branch', '--list', 'feat/busy').trim(), '')
})

test('非 Git 目录返回 NOT_A_GIT_REPO；未知 action 返回 UNKNOWN_ACTION', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dws-plain-'))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }) })
  const { ctx } = harness(await fsp.realpath(dir))
  const status = await call(ctx, { action: 'status' })
  assert.equal(status.ok, false)
  assert.equal(status.code, 'NOT_A_GIT_REPO')
  const unknown = await call(ctx, { action: 'drop-database' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'UNKNOWN_ACTION')
})

test('路径重名时池内目录退到连字符形式，不覆盖已有目录', async (t) => {
  const { repo } = await setupRepo(t)
  const { ctx } = harness(repo)
  // 先在池里放一个名为 feature 的普通文件，挡住 feature/login 的第一候选路径。
  await fsp.mkdir(path.join(repo, '.agents', 'worktrees'), { recursive: true })
  await fsp.writeFile(path.join(repo, '.agents', 'worktrees', 'feature'), 'occupied\n')
  const result = await call(ctx, { action: 'switch-branch', name: 'feature/login' })
  assert.equal(result.ok, true, result.message)
  assert.equal(samePath(result.value.current.path, path.join(repo, '.agents', 'worktrees', 'feature-login')), true)
  assert.equal(result.value.current.branch, 'feature/login')
})

class FakeRes extends EventEmitter {
  constructor() {
    super()
    this.status = 0
    this.headers = null
    this.body = ''
    this.writableEnded = false
    this.destroyed = false
  }
  writeHead(status, headers) {
    this.status = status
    this.headers = headers
  }
  end(chunk) {
    if (chunk !== undefined) this.body += String(chunk)
    this.writableEnded = true
    this.emit('close')
  }
}

function fakeReq(method, url, body) {
  const req = body === undefined ? new Readable({ read() { this.push(null) } }) : Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  req.url = url
  return req
}

test('apply 注册带鉴权语义的 HTTP 路由；handleHttp 能完成 status 往返并拒绝无 Peer / 错误方法', async (t) => {
  const { repo } = await setupRepo(t)
  const { ctx } = harness(repo)
  const routes = []
  let disposed = false
  const fakeWeb = {
    register(route) {
      routes.push(route)
      return () => { disposed = true }
    },
    effect(fn) { fn() },
    logger: { info() {}, warn() {} },
  }
  hostApply({
    ...ctx,
    logger: { info() {} },
    inject(deps, callback) {
      assert.deepEqual(deps, ['webServer'])
      callback({ webServer: fakeWeb, effect: fakeWeb.effect, logger: fakeWeb.logger })
    },
  })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/dsh-worktree-switcher')
  assert.equal(typeof routes[0].handler, 'function')
  assert.equal(disposed, false)

  const owner = { id: 'peer-1', principal: { kind: 'owner' } }
  const res1 = new FakeRes()
  await handleHttp(ctx, fakeReq('POST', '/dsh-worktree-switcher/api', { action: 'status', sessionId: 'sess-1' }), res1, owner)
  assert.equal(res1.status, 200)
  const payload1 = JSON.parse(res1.body)
  assert.equal(payload1.ok, true)
  assert.equal(payload1.value.current.branch, 'main')

  const res2 = new FakeRes()
  await handleHttp(ctx, fakeReq('GET', '/dsh-worktree-switcher/api'), res2, owner)
  assert.equal(res2.status, 405)

  const res3 = new FakeRes()
  await handleHttp(ctx, fakeReq('POST', '/dsh-worktree-switcher/api', { action: 'status', sessionId: 'sess-1' }), res3, undefined)
  assert.equal(res3.status, 403)

  const res4 = new FakeRes()
  await handleHttp(ctx, fakeReq('GET', '/dsh-worktree-switcher/health'), res4, owner)
  assert.equal(res4.status, 200)
  assert.equal(JSON.parse(res4.body).ok, true)

  const res5 = new FakeRes()
  await handleHttp(ctx, fakeReq('POST', '/dsh-worktree-switcher/api', { action: 'status', sessionId: 'missing' }), res5, owner)
  assert.equal(res5.status, 200)
  assert.equal(JSON.parse(res5.body).ok, false)
  assert.equal(JSON.parse(res5.body).error.code, 'SESSION_NOT_LOADED')

  const res6 = new FakeRes()
  await handleHttp(ctx, fakeReq('POST', '/dsh-worktree-switcher/api', { action: 'switch-branch', sessionId: 'sess-1', name: 'develop' }), res6, owner)
  assert.equal(JSON.parse(res6.body).ok, true)
  assert.equal(JSON.parse(res6.body).value.current.branch, 'develop')
})
