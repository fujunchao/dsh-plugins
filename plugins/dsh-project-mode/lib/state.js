/**
 * 插件自有状态：~/.dsh/project-mode.json
 *
 * 为什么不放 loader 配置、也不写 agent-preset-registry 的全局默认：
 *   - 全局默认只有一份，按项目选模式必须按项目分别记；
 *   - loader 配置改动会重挂插件行，而这份状态希望「改完下一个新建会话就生效」；
 *   - 与工作区既有插件一致：自己的 JSON 文件 + 原子写 + 0600。
 *
 * 状态形状：
 *   {
 *     version: 1,
 *     mappings: { [workspaceId]: presetId },   // 项目（工作区）→ Agent 预设
 *     lastApply: { ... } | null                 // 最近一次自动应用（或跳过）的结果，诊断用
 *   }
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

/** 状态文件格式版本；升级时按版本迁移。 */
export const STATE_VERSION = 1

/**
 * 状态文件路径（`~/.dsh/project-mode.json`）。
 * 环境变量 `DSH_PROJECT_MODE_STATE` 可覆盖它——测试与多实例部署要用。
 */
export function stateFilePath() {
  const override = process.env.DSH_PROJECT_MODE_STATE
  if (typeof override === 'string' && override.length > 0) return override
  return join(homedir(), '.dsh', 'project-mode.json')
}

/** 一份空状态：没有任何项目映射，也没有应用记录。 */
export function emptyState() {
  return { version: STATE_VERSION, mappings: {}, lastApply: null }
}

/** 只保留非空字符串。 */
function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 收敛映射表：`{ [workspaceId]: presetId }`。
 * 键或值不是非空字符串的条目一律丢弃；值只认字符串（不接受对象 / 数组）。
 */
export function normalizeMappings(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const workspaceId = text(rawKey)
    const presetId = text(rawValue)
    if (workspaceId.length === 0 || presetId.length === 0) continue
    out[workspaceId] = presetId
  }
  return out
}

/** 收敛「最近一次自动应用」记录；不是对象则视为没有记录。 */
export function normalizeLastApply(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  return {
    at: text(raw.at),
    sessionId: text(raw.sessionId),
    workspaceId: text(raw.workspaceId),
    projectTitle: text(raw.projectTitle),
    preset: text(raw.preset),
    presetName: text(raw.presetName),
    resolvedBy: raw.resolvedBy === 'directory' ? 'directory' : 'workspace',
    // 'explicit-preset' = 调用方显式指定了模式（如「创建插件」入口），项目映射被跳过
    skipped: raw.skipped === 'explicit-preset' ? 'explicit-preset' : null,
    ok: raw.ok === true,
    error: text(raw.error).length > 0 ? text(raw.error) : null,
  }
}

/** 把任意输入收敛成一份合法状态：缺字段补默认，类型不对丢弃。 */
export function normalizeState(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyState()
  return {
    version: STATE_VERSION,
    mappings: normalizeMappings(raw.mappings),
    lastApply: normalizeLastApply(raw.lastApply),
  }
}

/**
 * 读状态。文件不存在是正常情况；文件损坏也不阻塞启动——用空状态并带回一条
 * warning，让它出现在配置页上，而不是只躺在日志里。
 */
export function readState(file = stateFilePath()) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { state: emptyState(), warning: '状态文件结构异常（顶层应为对象），已按空配置处理' }
    }
    return { state: normalizeState(raw), warning: null }
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      return { state: emptyState(), warning: null }
    }
    return {
      state: emptyState(),
      warning: `状态文件读取失败，已按空配置处理：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** 原子写状态：先写临时文件再 rename，避免半个文件。 */
export function writeState(next, file = stateFilePath()) {
  const state = normalizeState(next)
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  return state
}

/** 读取单个项目的映射；没有配置返回 null（= 跟随全局默认）。 */
export function getMapping(state, workspaceId) {
  const id = text(workspaceId)
  if (id.length === 0) return null
  const mappings = state?.mappings
  if (mappings === null || typeof mappings !== 'object' || Array.isArray(mappings)) return null
  return text(mappings[id]).length > 0 ? text(mappings[id]) : null
}

/**
 * 写入或清除单个项目的映射（纯函数，返回新 state）。
 * presetId 为空（null / 空串）表示删除映射 = 该项目恢复「跟随全局默认」。
 */
export function setMapping(state, workspaceId, presetId) {
  const id = text(workspaceId)
  if (id.length === 0) return state
  const mappings = normalizeMappings(state?.mappings)
  const preset = text(presetId)
  if (preset.length === 0) delete mappings[id]
  else mappings[id] = preset
  return { ...state, mappings }
}

/**
 * 带缓存的状态存储。外部不会改这个文件，所以读到内存即可；
 * `update` 走「读 — 改 — 写」，写成功后刷新缓存。
 */
export function createStore(file = stateFilePath()) {
  let cache = null
  return {
    path: file,
    read() {
      if (cache === null) cache = readState(file)
      return cache
    },
    /** @param {(state: object) => object} mutate */
    update(mutate) {
      const current = this.read()
      const next = writeState(mutate(structuredClone(current.state)), file)
      cache = { state: next, warning: null }
      return next
    },
    /** 只更新 lastApply，失败静默（诊断信息不值得打断会话创建）。 */
    reportApply(entry) {
      try {
        this.update((state) => ({ ...state, lastApply: entry }))
      } catch {
        // 状态文件写不进去时不影响主流程
      }
    },
  }
}
