/**
 * 通知的纯逻辑与小工具。独立成零依赖模块，打包测试与 CI 无需安装依赖即可验证。
 */
import { readFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 我们自己注册的点击协议。 */
export const CLICK_PROTOCOL = 'dsh-session-notify'

/**
 * 点击 toast 后由协议处理脚本写入、由宿主半交给渲染进程消费的会话。
 * 不能放 os.tmpdir()：DSH 宿主与协议处理进程可能继承不同的 TEMP。
 */
export const PENDING_FILE = join(homedir(), '.dsh', 'session-notify-pending.json')

/** 待跳转会话的有效期；超过这个时间的残留记录不再执行，避免误跳旧会话。 */
export const PENDING_TTL_MS = 2 * 60_000

/** 允许的 toast 标题、正文与 tag 长度上限，挡掉异常大的请求。 */
export const TOAST_TITLE_LIMIT = 300
export const TOAST_BODY_LIMIT = 1_000
export const TOAST_TAG_LIMIT = 48

/** 会话标识允许的字符集。 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u

/**
 * 校验并裁剪客户端发来的 toast 内容。
 * @param {any} input - 请求正文。
 * @returns {{ title: string, body: string, tag: string, sessionId: string } | undefined} 规范化后的内容。
 */
export function normalizeToastPayload(input) {
  if (input === null || typeof input !== 'object') return undefined
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, TOAST_TITLE_LIMIT) : ''
  const body = typeof input.body === 'string' ? input.body.trim().slice(0, TOAST_BODY_LIMIT) : ''
  const tag = typeof input.tag === 'string' ? input.tag.trim() : ''
  if (title === '' || !/^[A-Za-z0-9._-]{1,48}$/u.test(tag)) return undefined
  const sessionId = typeof input.sessionId === 'string' && SESSION_ID_PATTERN.test(input.sessionId)
    ? input.sessionId
    : ''
  return { title, body, tag, sessionId }
}

/**
 * 协议点击 URI。会话为空时表示只拉窗口（汇总通知/无会话预览）。
 * @param {string} sessionId - 会话标识，可为空。
 * @returns {string} launch 属性使用的 URI。
 */
export function toastLaunchUri(sessionId) {
  return sessionId === ''
    ? `${CLICK_PROTOCOL}://click`
    : `${CLICK_PROTOCOL}://click?session=${encodeURIComponent(sessionId)}`
}

/**
 * 读取并删除待跳转会话。过期或损坏的记录一律丢弃。
 * @param {string} [file] - 待跳转文件路径。
 * @returns {{ sessionId: string | null }} 待跳转会话；没有时为 null。
 */
export function consumePendingSession(file = PENDING_FILE) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return { sessionId: null }
  }
  try {
    unlinkSync(file)
  } catch {
    /* 已被另一轮消费 */
  }
  try {
    const parsed = JSON.parse(raw)
    const at = Number(parsed?.at)
    const sessionId = typeof parsed?.sessionId === 'string' ? parsed.sessionId : ''
    if (!Number.isFinite(at) || Date.now() - at > PENDING_TTL_MS) return { sessionId: null }
    if (sessionId !== '' && !SESSION_ID_PATTERN.test(sessionId)) return { sessionId: null }
    return { sessionId: sessionId === '' ? null : sessionId }
  } catch {
    return { sessionId: null }
  }
}
