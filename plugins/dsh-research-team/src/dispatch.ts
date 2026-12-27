/**
 * One-shot subagent dispatch helper: spawn a team member with its persona,
 * wait for settlement, and return the final assistant text.
 *
 * Uses `ctx.subagents.startActivation({ provider: 'spawn', ..., delivery: 'caller' })`
 * — the DSH 0.2.2 起 only one-shot seam (the old
 * `ctx.subagents.start('spawn', ...)` was removed in 0.2.1-alpha.1). `delivery:
 * 'caller'` means the caller receives the result promise instead of a parent
 * completion notice, which is exactly the previous one-shot semantics.
 *
 * `persona` is no longer a start option (0.2.2 removed it from
 * {@link SubagentStartRequest}); the role persona is prepended to the task text
 * here. That is behaviorally equivalent for a one-shot member — the persona is
 * fixed instructions the child reads before its assignment — and avoids
 * requiring one Agent Preset per role.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import { personaFor, type RoleId } from './personas.js'

/** The subset of DSH's subagent service this plugin depends on. */
export type AppContext = Context & {
  subagents: {
    startActivation(spec: {
      provider: string
      label: string
      prompt: { type: 'text'; text: string }[]
      parent: unknown
      signal: AbortSignal
      delivery: 'parent' | 'caller'
    }): Promise<{ result: Promise<SubagentResult>; dispose(): Promise<void> }>
  }
}

export interface DispatchOpts {
  parent: unknown
  signal: AbortSignal
  role: RoleId
  label: string
  task: string
  forceJson?: boolean
  /** Per-member wall-clock budget in ms (default 10 min, 0 = no timeout). */
  timeoutMs?: number
}

export interface DispatchResult {
  ok: boolean
  text: string
  stopReason: string
  diagnostic?: string
}

const JSON_NOTE =
  '\n\n【输出格式强制】你的最终输出必须是单个 JSON 对象（不要 markdown 代码围栏、不要额外说明文字），字段名与类型严格符合任务中列出的要求。'

/** Drop a leading YAML front matter block: the persona files were written as
 * Agent Preset documents, and once the persona travels inside a prompt the
 * `name`/`color`/`maxTurns` header is noise. */
function stripFrontMatter(text: string): string {
  const match = text.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  return match ? text.slice(match[0].length) : text
}

/** Find the matching `}` for the `{` at `start` (string/escape aware). -1 if unbalanced. */
function balancedObjectEnd(text: string, start: number): number {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (esc) {
      esc = false
      continue
    }
    if (ch === '\\') {
      esc = true
      continue
    }
    if (ch === '"') {
      inStr = !inStr
      continue
    }
    if (inStr) continue
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** Try one JSON candidate: strict first, then a trailing-comma-tolerant retry. */
function tryParseJson(candidate: string): { value: unknown } | undefined {
  const trimmed = candidate.trim()
  if (trimmed === '') return undefined
  try {
    return { value: JSON.parse(trimmed) }
  } catch {
    /* fall through to the trailing-comma retry */
  }
  const relaxed = trimmed.replace(/,\s*([}\]])/g, '$1')
  if (relaxed !== trimmed) {
    try {
      return { value: JSON.parse(relaxed) }
    } catch {
      /* not JSON after all */
    }
  }
  return undefined
}

/**
 * Extract the first parseable JSON object from model text.
 *
 * Member output is not always clean JSON: it may be wrapped in a markdown
 * fence, preceded/followed by prose, or contain stray braces before the real
 * object. We try the whole text, every fenced block, then every balanced
 * `{...}` candidate (string/escape aware) and return the first object that
 * parses. A trailing comma before `}`/`]` is tolerated as a last resort.
 */
export function extractJson(text: string): unknown {
  if (typeof text !== 'string') throw new Error('no parseable JSON object in member output')
  const source = text.replace(/^\uFEFF/, '')
  const whole = tryParseJson(source)
  if (whole !== undefined) return whole.value

  const fences = [...source.matchAll(/```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/g)]
    .map((match) => match[1])
    .filter((block): block is string => typeof block === 'string')
  for (const block of fences) {
    const parsed = tryParseJson(block)
    if (parsed !== undefined) return parsed.value
  }

  // Scan every balanced object candidate; a stray `{` in prose must not hide
  // the real payload later in the same text.
  for (const candidate of [...fences, source]) {
    for (let start = candidate.indexOf('{'); start >= 0; start = candidate.indexOf('{', start + 1)) {
      const end = balancedObjectEnd(candidate, start)
      if (end < 0) continue
      const parsed = tryParseJson(candidate.slice(start, end + 1))
      if (parsed !== undefined) return parsed.value
    }
  }
  throw new Error('no parseable JSON object in member output')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Normalise a model-supplied list of strings (also tolerates a single string). */
function textList(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()]
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (item === null || item === undefined) return ''
      if (typeof item === 'object') return JSON.stringify(item)
      return String(item)
    })
    .filter((item) => item !== '')
}

/** Lightweight shape check: throws when the object is not an outline. */
export interface OutlineJson {
  title: string
  date?: string
  sections: string[]
  rationale?: string
  parallel?: boolean
}

/** Parse + lightly validate the planner's OUTLINE JSON (rc.1: no provider-side schema). */
export function parseOutline(text: string): OutlineJson {
  const raw = extractJson(text)
  if (!isRecord(raw)) throw new Error('outline output is not a JSON object')
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (title === '') throw new Error('outline output has no title')
  const sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (isRecord(item)) {
        const heading = item.title ?? item.name ?? item.heading ?? item.section
        if (typeof heading === 'string') return heading.trim()
      }
      return ''
    })
    .filter((item) => item !== '')
  if (sections.length === 0) throw new Error('outline output has no sections')
  const outline: OutlineJson = { title, sections }
  if (typeof raw.date === 'string' && raw.date.trim() !== '') outline.date = raw.date.trim()
  if (typeof raw.rationale === 'string' && raw.rationale.trim() !== '') outline.rationale = raw.rationale.trim()
  if (typeof raw.parallel === 'boolean') outline.parallel = raw.parallel
  return outline
}

/** Lightweight review verdict object returned by the draft-reviewer members. */
export interface ReviewJson {
  verdict: string
  must_fix: string[]
  suggestions: string[]
  carry_over: string[]
}

/** Parse + lightly validate a REVIEW JSON. Missing arrays become []; a malformed verdict stays ''. */
export function parseReview(text: string): ReviewJson {
  const raw = extractJson(text)
  if (!isRecord(raw)) throw new Error('review output is not a JSON object')
  const hasReviewFields = ['verdict', 'must_fix', 'suggestions', 'carry_over'].some((key) => key in raw)
  if (!hasReviewFields) throw new Error('review output has no review fields')
  const rawVerdict = typeof raw.verdict === 'string' ? raw.verdict.trim() : ''
  const upper = rawVerdict.toUpperCase()
  const verdict = upper === 'PASS' ? 'PASS' : upper === 'REVISE' ? 'REVISE' : rawVerdict
  return {
    verdict,
    must_fix: textList(raw.must_fix),
    suggestions: textList(raw.suggestions),
    carry_over: textList(raw.carry_over),
  }
}

/** Lightweight report-frame object returned by the report-writer member. */
export interface FrameJson {
  table_of_contents: string
  introduction: string
  conclusion: string
  sources: string[]
}

/** Parse + lightly validate a FRAME JSON; missing required prose throws so callers degrade. */
export function parseFrame(text: string): FrameJson {
  const raw = extractJson(text)
  if (!isRecord(raw)) throw new Error('frame output is not a JSON object')
  const table_of_contents = typeof raw.table_of_contents === 'string' ? raw.table_of_contents.trim() : ''
  const introduction = typeof raw.introduction === 'string' ? raw.introduction.trim() : ''
  const conclusion = typeof raw.conclusion === 'string' ? raw.conclusion.trim() : ''
  if (table_of_contents === '' || introduction === '' || conclusion === '') {
    throw new Error('frame output is missing required sections')
  }
  return { table_of_contents, introduction, conclusion, sources: textList(raw.sources) }
}

/** Default per-member wall-clock budgets — 60 min everywhere (2026-09-26:
 * the report-publisher was disposed at 30:00.1 mid-output and the report fell
 * back to degraded assembly, so the user raised the floor to 1 hour).
 * glm-5.3-flash at max reasoning effort routinely thinks 10+ minutes before
 * emitting, and long web-research members legitimately run past 30 min. */
const ROLE_BUDGETS_MS: Record<RoleId, number> = {
  'topic-researcher': 60 * 60 * 1000,
  'research-planner': 60 * 60 * 1000,
  'draft-reviewer': 60 * 60 * 1000,
  'draft-reviser': 60 * 60 * 1000,
  'report-writer': 60 * 60 * 1000,
  'report-publisher': 60 * 60 * 1000,
  'research-chief-editor': 60 * 60 * 1000,
}

/** One dispatch attempt (no retry). */
async function dispatchOnce(ctx: AppContext, opts: DispatchOpts, budgetMs: number): Promise<DispatchResult> {
  // 角色人格 + 强制 JSON 提示拼进任务正文：人格在前，输出格式要求在最后（最强位置）。
  const instruction = stripFrontMatter(personaFor(opts.role)).trim()
  const formatNote = opts.forceJson ? JSON_NOTE : ''
  const run = await ctx.subagents.startActivation({
    provider: 'spawn',
    label: opts.label,
    prompt: [{ type: 'text', text: `${instruction}\n\n${opts.task}${formatNote}` }],
    parent: opts.parent,
    signal: opts.signal,
    // caller 投递：拿 result 而不发父级完成通知，与旧 start() 的一次性语义一致。
    delivery: 'caller',
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    if (Number.isFinite(budgetMs)) timer = setTimeout(() => resolve('timeout'), budgetMs)
  })
  try {
    const settled = await Promise.race([run.result.then(() => 'done' as const), timedOut])
    if (settled === 'timeout') {
      void run.dispose().catch(() => {})
      return { ok: false, text: '', stopReason: 'timeout', diagnostic: `成员 ${opts.label} 超过 ${Math.round(budgetMs / 60000)} 分钟预算，按超时降级处理` }
    }
    const result = await run.result
    // 只取 text 块：result.output 可能携带 reasoning/thinking 块（英文思考过程），
    // 拼进回传文本会稀释中文占比、引入元话语误判（2026-09-26 冒烟实证）。
    const text = result.output
      .map((b) => {
        if (!b || typeof b !== 'object' || !('text' in b)) return ''
        const blk = b as { type?: string; text: unknown }
        if (blk.type !== undefined && blk.type !== 'text') return ''
        return String(blk.text)
      })
      .join('')
      .trim()
    return {
      ok: result.stopReason === 'completed',
      text,
      stopReason: result.stopReason,
      ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    void run.dispose().catch(() => {})
  }
}

/**
 * Spawn one member as a one-shot child of `parent`, with the 兜底表's
 * dispatch-failure rule: an errored spawn settles after ONE retry (timeout
 * does not retry — the wall-clock budget is already spent).
 * `task` is the 研究参数卡 + phase-specific assignment text.
 * A member that exceeds its wall-clock budget settles as
 * `stopReason: 'timeout'` (the caller's degradation table decides what
 * happens next); the underlying run is disposed so a stuck request cannot
 * hold the whole pipeline forever.
 */
export async function dispatchMember(ctx: AppContext, opts: DispatchOpts): Promise<DispatchResult> {
  const budgetMs = opts.timeoutMs === 0
    ? Number.POSITIVE_INFINITY
    : (opts.timeoutMs ?? ROLE_BUDGETS_MS[opts.role])
  const first = await dispatchOnce(ctx, opts, budgetMs).catch((e: unknown) => ({
    ok: false,
    text: '',
    stopReason: 'error',
    diagnostic: e instanceof Error ? e.message : String(e),
  }))
  if (first.ok || first.stopReason === 'timeout') return first
  // 调度失败重试 1 次（原协议兜底表第一行）
  const second = await dispatchOnce(ctx, opts, budgetMs).catch((e: unknown) => ({
    ok: false,
    text: '',
    stopReason: 'error',
    diagnostic: e instanceof Error ? e.message : String(e),
  }))
  if (second.ok || second.stopReason !== first.stopReason || second.diagnostic !== first.diagnostic) return second
  return { ...second, diagnostic: `${second.diagnostic ?? 'dispatch failed'}（已重试 1 次仍失败）` }
}
