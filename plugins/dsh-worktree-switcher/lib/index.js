/**
 * dsh-worktree-switcher — Host 半。
 *
 * 职责：在「会话」与「Git 工作树」之间搭一座只读优先的桥，供浏览器半的
 * 「工作树切换器」调用：
 *   - status：列出当前仓库的全部工作树、本地分支与远程分支，以及会话当前所在；
 *   - switch-worktree / exit：把会话的工作目录切到已有工作树（或回到主工作树）；
 *   - switch-branch：切到某个本地分支；若该分支尚未被任何工作树检出，就在
 *     `<主工作树>/.agents/worktrees/<分支名>` 为它建一个工作树再切过去；
 *   - switch-remote：远程分支没有同名本地分支时，新建同名本地分支（--track
 *     跟踪该远程分支）并检出到新工作树；
 *   - create-branch：从当前 HEAD 或某个本地分支新建分支，建工作树并切过去。
 *
 * 所有目录变更都走宿主官方 `ctx.workingDirectory.set`，因此会像原生切换一样
 * 追加 `workspace-root/change` 记录、向模型排入目录变更通知，Forge 面板也会
 * 因该事件自动重新检查检出。写操作包在 `agent.runMaintenance` 里执行：会话
 * 正在跑一轮时直接拒绝（BUSY），不会在一轮中途换目录。
 *
 * 浏览器半只通过本插件注册的 HTTP 路由通信（`/dsh-worktree-switcher/api`），
 * 路由沿用 webServer 的默认鉴权；所有路径与分支名都由宿主侧重新核对，不信任
 * 客户端传入的任意路径。
 */

import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import path from 'node:path'

/** Cordis 插件名（与 cordis.patch.yml 的行 id 一致）。 */
export const name = 'worktree-switcher'

/** 硬依赖：解析会话的 Agent、读写会话工作目录。webServer 通过可选 ctx.inject 获取。 */
export const inject = ['agents', 'workingDirectory']

/** 路由前缀（webServer prefix 路由）。 */
const ROUTE_PREFIX = '/dsh-worktree-switcher'
/** 唯一的 JSON API 入口。 */
const API_PATH = `${ROUTE_PREFIX}/api`
/** 健康检查（只读）。 */
const HEALTH_PATH = `${ROUTE_PREFIX}/health`
/** 工作树池相对主工作树根目录的位置，与 DSH 内置工作树服务保持一致。 */
const POOL_REL = path.join('.agents', 'worktrees')
/** 请求体上限。 */
const MAX_BODY_BYTES = 64 * 1024
/** 只读 git 命令的时限。 */
const READ_TIMEOUT_MS = 30_000
/** 建工作树 / 检出文件的时限（大仓库可能较慢）。 */
const WRITE_TIMEOUT_MS = 180_000

/** 预期内的业务失败：code 供客户端翻译，message 是给用户看的中文原因。 */
class SwitcherError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SwitcherError'
    this.code = code
  }
}

/** 把任意异常压成一行文本。 */
function safeMessage(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 由取消信号构造一个标准的 AbortError。 */
function abortError(signal) {
  const reason = signal?.reason
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const error = new Error('操作已取消')
  error.name = 'AbortError'
  return error
}

/** 判断路径是否存在（含悬空链接）。 */
async function existsPath(target) {
  try {
    await fsp.lstat(target)
    return true
  } catch {
    return false
  }
}

/** 解析成规范绝对路径；目录暂时缺失时退回 path.resolve。 */
async function canonical(target) {
  const resolved = path.resolve(target)
  try {
    return await fsp.realpath(resolved)
  } catch {
    return resolved
  }
}

/** 比较两个已规范化的路径；Windows 上忽略大小写与末尾分隔符。 */
export function samePath(left, right) {
  const a = path.resolve(String(left)).replace(/[\\/]+$/, '')
  const b = path.resolve(String(right)).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** git 命令的基础环境：不弹交互提示、不抢索引锁、不分页。 */
const GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_PAGER: 'cat',
}

/**
 * 运行一条 git 命令。失败不抛异常，而是返回退出码与输出，交给调用方判断。
 * @param {string} cwd - 命令工作目录。
 * @param {string[]} args - git 参数（不含可执行文件名）。
 * @param {{ timeout?: number, signal?: AbortSignal, env?: Record<string, string | undefined> }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runGit(cwd, args, options = {}) {
  const { timeout = READ_TIMEOUT_MS, signal, env } = options
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal))
      return
    }
    execFile('git', args, {
      cwd,
      windowsHide: true,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...GIT_ENV, ...env },
      signal,
    }, (error, stdout, stderr) => {
      if (signal?.aborted) {
        reject(abortError(signal))
        return
      }
      const out = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '')
      const err = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '')
      if (error === null || error === undefined) {
        resolve({ code: 0, stdout: out, stderr: err })
        return
      }
      if (error.code === 'ENOENT') {
        reject(new SwitcherError('GIT_NOT_FOUND', '找不到 git 命令，请确认已安装 Git 并加入 PATH'))
        return
      }
      if (error.killed === true) {
        resolve({ code: -1, stdout: out, stderr: `${err}\n命令超时（${timeout} ms）`.trim() })
        return
      }
      const code = typeof error.code === 'number' ? error.code : -1
      resolve({ code, stdout: out, stderr: err || safeMessage(error) })
    })
  })
}

/** 取 git 输出里的错误说明（stderr 优先）。 */
function gitText(result) {
  const text = (result.stderr || result.stdout || '').trim()
  return text.split(/\r?\n/).slice(-6).join('\n') || `git 退出码 ${result.code}`
}

/**
 * 解析 `git worktree list --porcelain` 的输出。
 * @param {string} stdout - 原始输出。
 * @returns {Array<{ path: string, head: string | null, branch: string | null, detached: boolean, bare: boolean, locked: boolean, prunable: boolean }>}
 */
export function parseWorktreeList(stdout) {
  const entries = []
  let current = null
  const flush = () => {
    if (current !== null) {
      entries.push(current)
      current = null
    }
  }
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '')
    if (line === '') {
      flush()
      continue
    }
    const space = line.indexOf(' ')
    const key = space < 0 ? line : line.slice(0, space)
    const value = space < 0 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      flush()
      current = { path: value, head: null, branch: null, detached: false, bare: false, locked: false, prunable: false }
      continue
    }
    if (current === null) continue
    if (key === 'HEAD') current.head = value
    else if (key === 'branch') current.branch = value.startsWith('refs/heads/') ? value.slice('refs/heads/'.length) : value
    else if (key === 'detached') current.detached = true
    else if (key === 'bare') current.bare = true
    else if (key === 'locked') current.locked = true
    else if (key === 'prunable') current.prunable = true
  }
  flush()
  return entries
}

/**
 * 校验一个「准备新建的本地分支名」；不合法时抛 INVALID_BRANCH_NAME。
 * 这里只做保守的预检，最终仍以 `git check-ref-format` 为准。
 * @param {string} value - 原始分支名（调用方已 trim）。
 * @returns {string} 同一个分支名。
 */
export function validateBranchName(value) {
  const invalid = (reason) => new SwitcherError('INVALID_BRANCH_NAME', reason)
  if (typeof value !== 'string' || value.length === 0) throw invalid('分支名不能为空')
  if (value.length > 200) throw invalid('分支名过长（最多 200 个字符）')
  if (/[\x00-\x20\x7f~^:?*[\]\\]/.test(value)) throw invalid('分支名不能包含空格或 ~ ^ : ? * [ ] \\ 等特殊字符')
  if (value.startsWith('-')) throw invalid('分支名不能以 - 开头')
  if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) throw invalid('分支名中的 / 不能连续、开头或结尾')
  if (value.endsWith('.') || value.includes('..') || value.includes('@{')) throw invalid('分支名不能包含 .. 、@{ 或以 . 结尾')
  if (value === '@' || value === '.') throw invalid('分支名不能是 @ 或 .')
  if (value.split('/').some(part => part.length === 0 || part.startsWith('.') || part.endsWith('.lock'))) {
    throw invalid('分支名的每一段都不能以 . 开头或以 .lock 结尾')
  }
  return value
}

/** 候选目录是否可用：它自己不存在，且池内到它的每一级已存在的祖先都是目录。 */
async function poolPathAvailable(pool, candidate) {
  const parts = path.relative(pool, candidate).split(path.sep)
  let current = pool
  for (const part of parts) {
    current = path.join(current, part)
    let stat
    try {
      stat = await fsp.lstat(current)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return true
      return false
    }
    if (!stat.isDirectory()) return false
    if (current === candidate) return false
  }
  return true
}

/** 为「即将检出的分支」挑一个池内尚未被占用的目录；重名时退到连字符形式或加序号。 */
async function choosePoolPath(pool, branchName) {
  const segments = branchName.split('/').filter(part => part.length > 0 && part !== '.' && part !== '..')
  const bases = [path.join(pool, ...segments), path.join(pool, branchName.replaceAll('/', '-'))]
  for (let index = 0; index < 100; index += 1) {
    for (const base of bases) {
      const candidate = index === 0 ? base : `${base}-${index + 1}`
      if (await poolPathAvailable(pool, candidate)) return candidate
    }
  }
  throw new SwitcherError('POOL_EXHAUSTED', `无法为分支 ${branchName} 在工作树池中分配目录`)
}

/** 读取仓库配置里的 filter.* 驱动，生成一次命令级的禁用覆盖（与内置工作树服务一致）。 */
async function filterOverrides(repoRoot, signal) {
  const configured = await runGit(repoRoot, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], { signal })
  const drivers = new Set()
  if (configured.code === 0) {
    for (const key of configured.stdout.split('\0')) {
      const match = /^filter\.(.+)\.(clean|smudge|process|required)$/.exec(key)
      if (match !== null) drivers.add(match[1])
    }
  }
  const overrides = { GIT_CONFIG_COUNT: String(drivers.size * 4) }
  let index = 0
  for (const driver of drivers) {
    for (const attribute of ['clean', 'smudge', 'process', 'required']) {
      overrides[`GIT_CONFIG_KEY_${index}`] = `filter.${driver}.${attribute}`
      overrides[`GIT_CONFIG_VALUE_${index}`] = attribute === 'required' ? 'false' : ''
      index += 1
    }
  }
  return overrides
}

/**
 * 在池内建一个工作树并检出文件。只做文件系统与 Git 操作，不切换会话目录。
 * - 新分支（newBranch 非 null）：`worktree add --no-checkout -b <newBranch> [--track] -- <target> <ref>`；
 * - 已有分支（attachBranch 非 null）：先以 `<commit>` 分离检出到目标目录，再把该工作树的
 *   HEAD 指向 `refs/heads/<attachBranch>`。这样不依赖短名的 ref 消歧（同名 tag 也不会误判），
 *   也不会把 `refs/heads/<name>` 当成提交而误检出为分离 HEAD。
 * 失败时可能留下已创建的工作树或分支（与内置服务一样保留产物并在错误里说明）。
 */
async function addWorktree(info, { target, ref, newBranch = null, track = false, attachBranch = null, signal }) {
  const pool = info.pool
  try {
    await fsp.mkdir(pool, { recursive: true })
    const ignore = path.join(pool, '.gitignore')
    try {
      await fsp.writeFile(ignore, '*\n', { flag: 'wx' })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
    await fsp.mkdir(path.dirname(target), { recursive: true })
  } catch (error) {
    throw new SwitcherError('GIT_FAILED', `无法准备工作树目录 ${pool}：${safeMessage(error)}`)
  }
  const addArgs = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'worktree', 'add', '--no-checkout']
  if (newBranch !== null) {
    addArgs.push('-b', newBranch)
    if (track) addArgs.push('--track')
  } else {
    addArgs.push('--detach')
  }
  addArgs.push('--', target, ref)
  const added = await runGit(info.repoRoot, addArgs, { timeout: WRITE_TIMEOUT_MS, signal })
  if (added.code !== 0) {
    throw new SwitcherError('GIT_FAILED', `创建工作树失败：${gitText(added)}`)
  }
  if (attachBranch !== null) {
    const attached = await runGit(target, ['symbolic-ref', 'HEAD', `refs/heads/${attachBranch}`], { timeout: READ_TIMEOUT_MS, signal })
    if (attached.code !== 0) {
      throw new SwitcherError('GIT_FAILED', `工作树已创建在 ${target}，但无法把它挂到分支 ${attachBranch}：${gitText(attached)}`)
    }
  }
  const overrides = await filterOverrides(target, signal)
  const reset = await runGit(target, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    'reset', '--hard', '--no-recurse-submodules', 'HEAD',
  ], { timeout: WRITE_TIMEOUT_MS, signal, env: overrides })
  if (reset.code !== 0) {
    throw new SwitcherError('GIT_FAILED', `工作树已创建在 ${target}，但检出文件失败：${gitText(reset)}`)
  }
}

/**
 * 读取会话当前目录所在的仓库、全部工作树与分支。
 * @returns {Promise<object>} 供浏览器半渲染的状态快照。
 */
async function inspect(ctx, agent, signal) {
  let cwd
  try {
    cwd = await ctx.workingDirectory.ensure(agent, signal)
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    throw new SwitcherError('CWD_UNAVAILABLE', `当前会话的工作目录不可用：${safeMessage(error)}`)
  }
  const top = await runGit(cwd, ['rev-parse', '--show-toplevel'], { signal })
  if (top.code !== 0) {
    const text = gitText(top)
    if (/not a git repository/i.test(text)) throw new SwitcherError('NOT_A_GIT_REPO', '当前目录不在 Git 仓库中')
    throw new SwitcherError('GIT_FAILED', `无法读取 Git 仓库：${text}`)
  }
  const topPath = await canonical(top.stdout.trim())
  const list = await runGit(topPath, ['worktree', 'list', '--porcelain'], { signal })
  if (list.code !== 0) throw new SwitcherError('GIT_FAILED', `无法列出工作树：${gitText(list)}`)
  const raw = parseWorktreeList(list.stdout)
  if (raw.length === 0) throw new SwitcherError('NOT_A_GIT_REPO', '当前目录不在 Git 仓库中')

  const mainRaw = raw[0]
  const mainRoot = mainRaw.bare ? null : await canonical(mainRaw.path)
  const poolRoot = mainRoot ?? topPath
  const pool = path.join(poolRoot, POOL_REL)

  const worktrees = []
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index]
    const resolved = await canonical(entry.path)
    const exists = entry.bare ? false : await existsPath(resolved)
    const relative = path.relative(pool, resolved)
    const inPool = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
    const unborn = entry.head === null || /^0+$/.test(entry.head)
    worktrees.push({
      path: resolved,
      branch: entry.branch,
      commit: unborn ? null : entry.head.slice(0, 7),
      detached: entry.detached,
      bare: entry.bare,
      main: index === 0,
      current: samePath(resolved, topPath),
      linked: !(index === 0 && !entry.bare),
      locked: entry.locked,
      prunable: entry.prunable,
      exists,
      poolName: inPool ? relative.split(path.sep).join('/') : null,
    })
  }
  let current = worktrees.find(item => item.current)
  if (current === undefined) {
    // 极少数情况下 toplevel 不在 worktree list 中（例如仓库刚被外部改动）；兜底自行读 HEAD。
    const sym = await runGit(topPath, ['symbolic-ref', '--short', '-q', 'HEAD'], { signal })
    const head = await runGit(topPath, ['rev-parse', '--short', 'HEAD'], { signal })
    current = {
      path: topPath,
      branch: sym.code === 0 ? sym.stdout.trim() : null,
      commit: head.code === 0 ? head.stdout.trim() : null,
      detached: sym.code !== 0,
      bare: false,
      main: samePath(topPath, mainRoot ?? topPath),
      current: true,
      linked: !samePath(topPath, mainRoot ?? topPath),
      locked: false,
      prunable: false,
      exists: true,
      poolName: null,
    }
    worktrees.unshift(current)
  }

  const remotesResult = await runGit(topPath, ['remote'], { signal })
  const remoteNames = remotesResult.code === 0
    ? remotesResult.stdout.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
    : []
  const refs = await runGit(topPath, [
    'for-each-ref', '--sort=-committerdate',
    '--format=%(refname)%00%(objectname:short)%00%(committerdate:short)%00%(upstream:short)%00%(symref)%00%(subject)',
    'refs/heads', 'refs/remotes',
  ], { signal })
  const branches = []
  const remoteMap = new Map(remoteNames.map(remote => [remote, []]))
  if (refs.code === 0) {
    for (const line of refs.stdout.split(/\r?\n/)) {
      if (line === '') continue
      const fields = line.split('\0')
      const [refname, commit = '', date = '', upstream = '', symref = '', ...subjectParts] = fields
      const subject = subjectParts.join('\0').trim()
      if (refname.startsWith('refs/heads/')) {
        branches.push({
          name: refname.slice('refs/heads/'.length),
          ref: refname,
          commit,
          date,
          upstream: upstream === '' ? null : upstream,
          subject,
        })
      } else if (refname.startsWith('refs/remotes/') && symref === '') {
        const rest = refname.slice('refs/remotes/'.length)
        const remote = remoteNames.filter(candidate => rest.startsWith(`${candidate}/`)).sort((a, b) => b.length - a.length)[0]
        if (remote === undefined) continue
        const branch = rest.slice(remote.length + 1)
        if (branch === '' || branch === 'HEAD') continue
        remoteMap.get(remote).push({ name: branch, ref: refname, full: `${remote}/${branch}`, commit, date, subject })
      }
    }
  }
  const remotes = [...remoteMap.entries()]
    .filter(([, list]) => list.length > 0)
    .map(([remote, list]) => ({ name: remote, branches: list }))

  return { repoRoot: mainRoot ?? topPath, pool, current, worktrees, branches, remotes }
}

/** 把写操作放进 Agent 的维护时段：忙时同步抛错 → 统一映射成 BUSY。 */
async function exclusive(agent, signal, work) {
  if (typeof agent.runMaintenance !== 'function') return await work(signal)
  let task
  try {
    task = agent.runMaintenance(async (maintenanceSignal) => {
      const combined = signal === undefined ? maintenanceSignal : AbortSignal.any([signal, maintenanceSignal])
      return await work(combined)
    })
  } catch {
    throw new SwitcherError('BUSY', '当前会话正在运行，请等这一轮结束后再切换')
  }
  try {
    return await task
  } catch (error) {
    if (signal?.aborted) throw new SwitcherError('CANCELLED', '操作已取消')
    throw error
  }
}

/** 在池内为新分支/未检出分支创建工作树，然后把会话切过去。 */
async function createAndSwitch(ctx, agent, info, { ref, newBranch = null, track = false, attachBranch = null, signal }) {
  const label = newBranch ?? attachBranch ?? ref.replace(/^refs\/heads\//, '')
  const target = await choosePoolPath(info.pool, label)
  await addWorktree(info, { target, ref, newBranch, track, attachBranch, signal })
  await ctx.workingDirectory.set(agent, target, signal)
  return await inspect(ctx, agent, signal)
}

/** 切到某个本地分支：已被别的检出占用就进那个工作树；否则为它在池内建工作树。 */
async function switchLocalBranch(ctx, agent, info, branchName, signal) {
  const owner = info.worktrees.find(item => item.branch === branchName && !item.bare)
  if (owner !== undefined) {
    if (!owner.exists) {
      throw new SwitcherError('WORKTREE_MISSING', `分支 ${branchName} 所在的工作树目录不存在：${owner.path}`)
    }
    if (owner.current) return info
    await ctx.workingDirectory.set(agent, owner.path, signal)
    return await inspect(ctx, agent, signal)
  }
  const tip = await runGit(info.repoRoot, ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branchName}^{commit}`], { signal })
  if (tip.code !== 0) throw new SwitcherError('BRANCH_NOT_FOUND', `本地分支已不存在：${branchName}`)
  return await createAndSwitch(ctx, agent, info, { ref: tip.stdout.trim(), attachBranch: branchName, signal })
}

/**
 * 执行一次业务动作；所有输入都在这里重新校验。
 * @param {object} ctx - Host 插件上下文（agents / workingDirectory）。
 * @param {object} agent - 目标会话的 Agent。
 * @param {{ action?: string } & Record<string, unknown>} request - 客户端请求体。
 * @param {AbortSignal} [signal] - 取消信号。
 * @returns {Promise<object>} 最新的仓库状态快照。
 */
export async function performAction(ctx, agent, request, signal) {
  const action = typeof request?.action === 'string' ? request.action : ''
  if (action === 'status') return await inspect(ctx, agent, signal)

  if (action === 'switch-worktree' || action === 'exit') {
    return await exclusive(agent, signal, async (innerSignal) => {
      const info = await inspect(ctx, agent, innerSignal)
      if (action === 'exit') {
        const main = info.worktrees.find(item => item.main && !item.bare)
        if (main === undefined) throw new SwitcherError('NO_MAIN_WORKTREE', '这个仓库没有可返回的主工作树')
        if (!main.exists) throw new SwitcherError('WORKTREE_MISSING', `主工作树目录不存在：${main.path}`)
        if (main.current) return info
        await ctx.workingDirectory.set(agent, main.path, innerSignal)
        return await inspect(ctx, agent, innerSignal)
      }
      const requested = typeof request.path === 'string' && request.path !== '' ? await canonical(request.path) : ''
      const target = requested === '' ? undefined : info.worktrees.find(item => samePath(item.path, requested))
      if (target === undefined || target.bare) {
        throw new SwitcherError('WORKTREE_NOT_FOUND', '目标工作树已不在仓库列表中，请刷新后重试')
      }
      if (!target.exists) throw new SwitcherError('WORKTREE_MISSING', `工作树目录不存在：${target.path}`)
      if (target.current) return info
      await ctx.workingDirectory.set(agent, target.path, innerSignal)
      return await inspect(ctx, agent, innerSignal)
    })
  }

  if (action === 'switch-branch' || action === 'switch-remote') {
    return await exclusive(agent, signal, async (innerSignal) => {
      const info = await inspect(ctx, agent, innerSignal)
      if (action === 'switch-remote') {
        const remote = typeof request.remote === 'string' ? request.remote : ''
        const branch = typeof request.branch === 'string' ? request.branch : ''
        const group = info.remotes.find(item => item.name === remote)
        const entry = group?.branches.find(item => item.name === branch)
        if (entry === undefined) throw new SwitcherError('BRANCH_NOT_FOUND', `远程分支已不存在：${remote}/${branch}`)
        const local = info.branches.find(item => item.name === branch)
        if (local !== undefined) return await switchLocalBranch(ctx, agent, info, branch, innerSignal)
        return await createAndSwitch(ctx, agent, info, { ref: entry.ref, newBranch: branch, track: true, signal: innerSignal })
      }
      const branch = typeof request.name === 'string' ? request.name : ''
      if (!info.branches.some(item => item.name === branch)) {
        throw new SwitcherError('BRANCH_NOT_FOUND', `本地分支已不存在：${branch}`)
      }
      return await switchLocalBranch(ctx, agent, info, branch, innerSignal)
    })
  }

  if (action === 'create-branch') {
    const branchName = validateBranchName(String(request.name ?? '').trim())
    return await exclusive(agent, signal, async (innerSignal) => {
      const info = await inspect(ctx, agent, innerSignal)
      const format = await runGit(info.repoRoot, ['check-ref-format', `refs/heads/${branchName}`], { signal: innerSignal })
      if (format.code !== 0) throw new SwitcherError('INVALID_BRANCH_NAME', `分支名不合法：${branchName}`)
      const existing = await runGit(info.repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { signal: innerSignal })
      if (existing.code === 0) throw new SwitcherError('BRANCH_EXISTS', `本地分支已存在：${branchName}`)
      if (existing.code !== 1) throw new SwitcherError('GIT_FAILED', `无法检查分支：${gitText(existing)}`)
      const from = request.from === null || request.from === undefined || request.from === '' ? null : String(request.from)
      let base
      let baseLabel
      if (from !== null) {
        if (!info.branches.some(item => item.name === from)) throw new SwitcherError('BRANCH_NOT_FOUND', `起点分支已不存在：${from}`)
        base = await runGit(info.repoRoot, ['rev-parse', '--verify', '--end-of-options', `refs/heads/${from}^{commit}`], { signal: innerSignal })
        baseLabel = `分支 ${from}`
      } else {
        // HEAD 取「会话当前所在工作树」的 HEAD，而不是主工作树的 HEAD。
        base = await runGit(info.current.path, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], { signal: innerSignal })
        baseLabel = '当前 HEAD'
      }
      if (base.code !== 0) throw new SwitcherError('NO_COMMIT', `${baseLabel} 还没有可用的提交，无法创建工作树`)
      return await createAndSwitch(ctx, agent, info, { ref: base.stdout.trim(), newBranch: branchName, signal: innerSignal })
    })
  }

  throw new SwitcherError('UNKNOWN_ACTION', `未知操作：${action}`)
}

/** 读取并限制大小的请求体。 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > limit) {
        fail(new SwitcherError('BAD_REQUEST', '请求体过大'))
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', fail)
  })
}

/** 写 JSON 响应；连接已关闭时安静跳过。 */
function sendJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** 把异常映射成可过线的 { code, message }。 */
function publicError(error) {
  if (error instanceof SwitcherError) return { code: error.code, message: error.message }
  if (error instanceof Error && error.name === 'AbortError') return { code: 'CANCELLED', message: '操作已取消' }
  return { code: 'INTERNAL', message: safeMessage(error) }
}

/**
 * HTTP 路由处理：GET /health；POST /api 执行一个业务动作。
 * @param {object} ctx - Host 插件上下文。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @param {import('node:http').ServerResponse} res - 响应。
 * @param {object} [peer] - webServer 传入的已认证 Peer。
 */
export async function handleHttp(ctx, req, res, peer) {
  const url = new URL(req.url ?? '/', 'http://dsh.local')
  if (url.pathname === HEALTH_PATH) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET only' } })
      return
    }
    sendJson(res, 200, { ok: true, value: { plugin: 'dsh-worktree-switcher', version: 1 } })
    return
  }
  if (url.pathname !== API_PATH) {
    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'unknown route' } })
    return
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST only' } })
    return
  }
  if (peer === undefined || peer === null) {
    sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: '需要已认证的连接' } })
    return
  }
  let request
  try {
    const raw = await readBody(req, MAX_BODY_BYTES)
    request = JSON.parse(raw)
  } catch (error) {
    sendJson(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: `请求格式错误：${safeMessage(error)}` } })
    return
  }
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    sendJson(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '请求体必须是 JSON 对象' } })
    return
  }
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId : ''
  if (sessionId === '') {
    sendJson(res, 200, { ok: false, error: { code: 'BAD_REQUEST', message: '缺少 sessionId' } })
    return
  }
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) {
    sendJson(res, 200, { ok: false, error: { code: 'SESSION_NOT_LOADED', message: '当前会话尚未就绪，请稍后重试' } })
    return
  }
  const controller = new AbortController()
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  try {
    const value = await performAction(ctx, agent, request, controller.signal)
    sendJson(res, 200, { ok: true, value })
  } catch (error) {
    sendJson(res, 200, { ok: false, error: publicError(error) })
  } finally {
    res.off('close', onClose)
  }
}

/**
 * 插件入口：注册 HTTP 路由（webServer 不存在时安静地保持未激活）。
 * @param {object} ctx - Host 插件上下文。
 */
export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    const dispose = webCtx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: (req, res, peer) => {
        handleHttp(ctx, req, res, peer).catch((error) => {
          webCtx.logger?.warn?.('[dsh-worktree-switcher] 请求处理异常：', error)
          sendJson(res, 500, { ok: false, error: publicError(error) })
        })
      },
    })
    webCtx.effect(() => dispose, 'worktree-switcher: api route')
  })
  ctx.logger?.info?.('[dsh-worktree-switcher] 宿主半就绪')
}

/** 仅供测试使用的内部实现。 */
export const __internals = {
  SwitcherError,
  runGit,
  inspect,
  addWorktree,
  choosePoolPath,
  gitText,
  readBody,
  publicError,
}
