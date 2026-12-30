/**
 * dsh-session-notify · 宿主半
 *
 * 只做两件事：
 * 1. 声明 Config（schemastery），让「设置 → 插件」里出现可调的卡片；
 * 2. 暴露一个本地回环路由，把 DSH 窗口拉到前台 —— 这是浏览器半做不到的。
 *
 * 为什么需要宿主半拉窗口：通知在渲染进程里弹（window.Notification 走 Chromium
 * 的 Web Notification 通道，不需要任何 AUMID / COM 注册），点击回调也可靠，但
 * 点击**不会**激活 BrowserWindow —— 渲染进程没有窗口控制权。而 DSH 自带
 * `dsh://open` 协议，主进程的 focusPrimaryWindow() 会 restore + show + focus。
 * 本进程用 explorer.exe 走 ShellExecute 触发它，避开「直接启动 exe 会继承
 * ELECTRON_RUN_AS_NODE 导致立刻退出」的坑（实测）。
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { CLICK_PROTOCOL, consumePendingSession, normalizeToastPayload, toastLaunchUri } from './notify-core.js'

export const name = 'dsh-session-notify'
export const inject = ['webServer']

/** 浏览器半与宿主半之间的私有路由前缀。 */
const PREFIX = '/dsh-session-notify'

/** 同一窗口的拉起请求在这个间隔内只执行一次，避免连点放大成多次二次实例。 */
const RAISE_DEBOUNCE_MS = 400

/** 协议注册表位置（当前用户，无需管理员权限）。 */
const CLICK_REGISTRY_KEY = 'HKCU\\Software\\Classes\\dsh-session-notify'

/** 宿主半调用 PowerShell 显示 toast 的超时。 */
const TOAST_TIMEOUT_MS = 8_000

/**
 * 与宿主半同目录的两个辅助脚本：
 * - toast.ps1：PowerShell + WinRT 显示 toast（由 Node 用隐藏窗口启动）。
 * - notify-click.vbs：点击协议处理器。必须由 GUI 子系统的 wscript.exe 运行 ——
 *   用 powershell.exe 时 Windows 11 会先由默认终端（Windows Terminal）建一个
 *   可见的黑色终端窗口，`-WindowStyle Hidden` 来不及生效。
 */
const TOAST_SCRIPT = fileURLToPath(new URL('./toast.ps1', import.meta.url))
const CLICK_SCRIPT = fileURLToPath(new URL('./notify-click.vbs', import.meta.url))

/** 每次生成唯一 payload 文件的后缀。 */
let toastSequence = 0

/**
 * 当前 DSH 桌面应用的 AUMID。Electron 未打包应用的默认规则是
 * `electron.app.<应用名>`，而可执行文件名就是应用名。
 * @returns {string} Windows toast 使用的 AUMID。
 */
function desktopAumid() {
  const override = process.env.DSH_SESSION_NOTIFY_AUMID
  if (typeof override === 'string' && override !== '') return override
  const exe = basename(process.execPath ?? '', '.exe')
  return exe === '' ? 'electron.app.DeepSeek Harness' : `electron.app.${exe}`
}

/**
 * 注册自定义点击协议。失败时返回 false，客户端会退回浏览器通知。
 * @returns {boolean} 是否可用。
 */
function registerClickProtocol() {
  if (process.platform !== 'win32') return false
  if (!existsSync(CLICK_SCRIPT)) return false
  // wscript.exe 是 GUI 子系统程序，不会创建控制台窗口；VBS 内部再写 pending 并拉起 DSH。
  const command = `wscript.exe //B //NoLogo "${CLICK_SCRIPT}" "%1"`
  const add = (args) => spawnSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' }).status === 0
  return add(['add', CLICK_REGISTRY_KEY, '/ve', '/d', `URL:${CLICK_PROTOCOL}`, '/f'])
    && add(['add', CLICK_REGISTRY_KEY, '/v', 'URL Protocol', '/d', '', '/f'])
    && add(['add', `${CLICK_REGISTRY_KEY}\\shell\\open\\command`, '/ve', '/d', command, '/f'])
}

/**
 * 只移除我们自己指向当前脚本的协议注册，不覆盖其他安装。
 */
function unregisterClickProtocol() {
  if (process.platform !== 'win32') return
  const query = spawnSync('reg.exe', ['query', `${CLICK_REGISTRY_KEY}\\shell\\open\\command`, '/ve'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (query.status === 0 && String(query.stdout).includes(CLICK_SCRIPT)) {
    spawnSync('reg.exe', ['delete', CLICK_REGISTRY_KEY, '/f'], { windowsHide: true, stdio: 'ignore' })
  }
}

/**
 * 用 PowerShell 的 WinRT 接口显示一条带 launch 参数的 Windows toast。
 * @param {{ title: string, body: string, tag: string, sessionId: string }} content - 已校验的内容。
 * @returns {Promise<boolean>} 是否成功交给系统显示。
 */
function showNativeToast(content) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !existsSync(TOAST_SCRIPT)) {
      resolve(false)
      return
    }
    toastSequence = (toastSequence + 1) % 1_000_000
    const payloadPath = join(tmpdir(), `dsh-session-notify-${process.pid}-${Date.now()}-${toastSequence}.json`)
    const payload = {
      ...content,
      launch: toastLaunchUri(content.sessionId),
      aumid: desktopAumid(),
    }
    let settled = false
    let timer
    let stderr = ''
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        unlinkSync(payloadPath)
      } catch {
        /* 已删除 */
      }
      resolve(ok)
    }
    try {
      writeFileSync(payloadPath, JSON.stringify(payload), 'utf8')
    } catch (error) {
      console.warn('[dsh-session-notify] 写 toast 载荷失败：', error)
      finish(false)
      return
    }
    let child
    try {
      child = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden', '-File', TOAST_SCRIPT, payloadPath,
      ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      console.warn('[dsh-session-notify] 启动 toast 脚本失败：', error)
      finish(false)
      return
    }
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 500) stderr += String(chunk)
    })
    child.on('error', (error) => {
      console.warn('[dsh-session-notify] toast 脚本失败：', error)
      finish(false)
    })
    child.on('close', (code) => {
      if (code !== 0 && stderr !== '') console.warn('[dsh-session-notify] toast 脚本报错：', stderr.trim())
      finish(code === 0)
    })
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
      finish(false)
    }, TOAST_TIMEOUT_MS)
  })
}

/**
 * 读取 JSON 请求正文，带大小上限。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @param {number} limit - 最大字节数。
 * @returns {Promise<any>} 解析后的 JSON。
 */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

/** 缓存多少个会话的「最后一条助手消息」。超出按插入序淘汰最旧的。 */
const TEXT_CACHE_LIMIT = 300
/** 单条缓存文本的上限，避免把超长回复整段留在内存里。 */
const TEXT_CACHE_CHARS = 400

/**
 * 全部字段 volatile：DSH 的设置表单按 volatile 字段自动生成，改完立即生效，
 * 不需要重启，也不需要重启插件行。
 */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile()
    .description('总开关。关闭后不再弹出任何系统通知。'),
  onComplete: z.boolean().default(true).volatile()
    .description('一轮回复结束时通知（包括代理用文字反问你的情况）。'),
  onQuestion: z.boolean().default(true).volatile()
    .description('代理调用 ask_user_question 提问、或需要你审批时通知。'),
  onError: z.boolean().default(true).volatile()
    .description('轮次报错、被中断时通知。'),
  privacyMode: z.boolean().default(false).volatile()
    .description('隐私模式：通知里不出现任何会话内容，只显示「会话需要你」。'),
  rateLimit: z.boolean().default(true).volatile()
    .description('限流：60 秒内最多 3 条，超出的合并成一条「另有 N 个会话在等你」。'),
  includeProjectName: z.boolean().default(true).volatile()
    .description('标题带上项目（工作区）名，形如「cz · 修复圆弧方向」。'),
})

/**
 * 只接受本机回环来源。页面在 dsh-app:// 下运行，转发到宿主时来源是 loopback。
 * @param {import('node:http').IncomingMessage} req - 宿主收到的请求。
 * @returns {boolean} 是否来自本机。
 */
function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * 用 explorer.exe 触发 dsh://open，让主进程执行 focusPrimaryWindow()。
 *
 * 三个要点：
 * 1. 走 explorer 而不是直接 spawn exe：本进程带着 ELECTRON_RUN_AS_NODE=1，
 *    子进程会继承它，导致被启动的「应用」实际跑成纯 Node 而立刻退出（实测）。
 * 2. detached + stdio:ignore：不阻塞宿主，也不把 explorer 的输出现到日志里。
 * 3. unref()：宿主退出时不被这个子进程拖住。
 * @returns {boolean} 是否成功发起。
 */
function raiseWindow() {
  // 非 Windows 没有 dsh:// 的激活路径，也不该在别的平台上假装成功。
  if (process.platform !== 'win32') return false
  try {
    const child = spawn('explorer.exe', ['dsh://open'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', (error) => {
      console.warn('[dsh-session-notify] 拉起窗口失败：', error)
    })
    child.unref()
    return true
  } catch (error) {
    console.warn('[dsh-session-notify] 拉起窗口失败：', error)
    return false
  }
}

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主插件上下文。
 */
export function apply(ctx) {
  /** @type {number} 上一次成功发起拉起的时刻。 */
  let lastRaiseAt = 0

  /** 点击协议是否可用；不可用时客户端退回 Web Notification。 */
  const protocolReady = registerClickProtocol()
  ctx.effect(() => () => unregisterClickProtocol(), 'session-notify: click protocol')

  /**
   * 每个会话最后一条助手消息的纯文本。客户端在弹通知时按需来取 ——
   * 比让浏览器半 retain 一个它没打开的会话（会触发历史加载）便宜得多。
   * @type {Map<string, string>}
   */
  const lastText = new Map()

  /**
   * 每个会话最近一次的轮次结果：`{ outcome, detail }`。
   * outcome ∈ completed | aborted | blocked | error | max-tokens | interrupted | forked。
   * 客户端只看得到 running 翻转，看不到「为什么结束」；这一层补上。
   * @type {Map<string, { outcome: string, detail: string }>}
   */
  const lastOutcome = new Map()

  /** 把一条记录塞进有上限的 Map，超限抛掉最早插入的那条。 */
  const remember = (map, id, value) => {
    map.delete(id)
    map.set(id, value)
    if (map.size > TEXT_CACHE_LIMIT) {
      const oldest = map.keys().next()
      if (!oldest.done) map.delete(oldest.value)
    }
  }

  /**
   * 从一条 assistant/message 事件里抽正文。
   * @param {any} event - 会话事件。
   * @returns {string} 纯文本；非助手消息返回空串。
   */
  const assistantTextOf = (event) => {
    if (event?.type !== 'assistant/message') return ''
    const blocks = event.data?.message?.content
    if (!Array.isArray(blocks)) return ''
    const parts = []
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
    return parts.join(' ')
  }

  /**
   * 从一条 turn/end 事件里抽出结果与可读的错误文本。
   * @param {any} event - 会话事件。
   * @returns {{ outcome: string, detail: string } | undefined} 轮次结果。
   */
  const turnOutcomeOf = (event) => {
    if (event?.type !== 'turn/end') return undefined
    const reason = event.data?.reason
    const kind = typeof reason?.kind === 'string' ? reason.kind : 'completed'
    let detail = ''
    if (kind === 'error') {
      const failure = reason.error
      // LlmFailure 的 message 在顶层；兼容 { error: { message } } 的扁平形式。
      const message = failure?.message ?? failure?.error?.message ?? failure?.code ?? ''
      detail = typeof message === 'string' ? message : ''
    } else if (kind === 'aborted') {
      const cause = reason.reason
      const why = typeof cause === 'string' ? cause : cause?.kind ?? ''
      detail = typeof why === 'string' ? why : ''
    }
    return { outcome: kind, detail }
  }

  ctx.effect(() => {
    const off = ctx.on('session/event', (session, event) => {
      const id = String(session.id)
      const outcome = turnOutcomeOf(event)
      if (outcome !== undefined) remember(lastOutcome, id, outcome)
      const text = assistantTextOf(event)
      if (text !== '') remember(lastText, id, text.slice(0, TEXT_CACHE_CHARS))
    })
    return () => off?.()
  }, 'session-notify: session event cache')

  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://dsh.local')
        const route = url.pathname.slice(PREFIX.length)

        if (route === '/toast') {
          if (req.method !== 'POST') {
            res.writeHead(405, { 'content-type': 'text/plain' })
            res.end('method not allowed')
            return
          }
          if (!isLoopback(req)) {
            res.writeHead(403, { 'content-type': 'text/plain' })
            res.end('forbidden')
            return
          }
          if (!protocolReady) {
            res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: false, error: 'click protocol unavailable' }))
            return
          }
          let input
          try {
            input = await readJsonBody(req, 16 * 1024)
          } catch {
            res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: false, error: 'invalid json' }))
            return
          }
          const content = normalizeToastPayload(input)
          if (content === undefined) {
            res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: false, error: 'invalid toast payload' }))
            return
          }
          const shown = await showNativeToast(content)
          res.writeHead(shown ? 200 : 500, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: shown }))
          return
        }

        if (route === '/pending') {
          if (req.method !== 'GET') {
            res.writeHead(405, { 'content-type': 'text/plain' })
            res.end('method not allowed')
            return
          }
          if (!isLoopback(req)) {
            res.writeHead(403, { 'content-type': 'text/plain' })
            res.end('forbidden')
            return
          }
          const pending = consumePendingSession()
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, sessionId: pending.sessionId }))
          return
        }

        if (route === '/raise') {
          if (req.method !== 'POST') {
            res.writeHead(405, { 'content-type': 'text/plain' })
            res.end('method not allowed')
            return
          }
          if (!isLoopback(req)) {
            res.writeHead(403, { 'content-type': 'text/plain' })
            res.end('forbidden')
            return
          }
          const now = Date.now()
          const throttled = now - lastRaiseAt < RAISE_DEBOUNCE_MS
          const raised = throttled ? false : raiseWindow()
          if (raised) lastRaiseAt = now
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, raised, throttled }))
          return
        }

        if (route === '/health') {
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, platform: process.platform, protocolReady }))
          return
        }

        if (route === '/text') {
          if (!isLoopback(req)) {
            res.writeHead(403, { 'content-type': 'text/plain' })
            res.end('forbidden')
            return
          }
          const sessionId = url.searchParams.get('sessionId') ?? ''
          const text = lastText.get(sessionId) ?? ''
          const outcome = lastOutcome.get(sessionId)
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({
            ok: true,
            text,
            outcome: outcome?.outcome ?? '',
            detail: outcome?.detail ?? '',
          }))
          return
        }

        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
      },
    })
    return () => dispose()
  }, 'session-notify: raise route')

  ctx.logger?.info?.('[dsh-session-notify] 宿主半就绪')
}
