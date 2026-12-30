/**
 * 新建会话入口：把「项目 → 模式」映射作为显式 `agentPreset` 交给 Host。
 *
 * 为什么不能只靠 `agent/created`（见 docs/adr/0004）：
 *   - DSH 的「新会话」会复用工作区里已有的空白会话（`sessionController.create`
 *     收到 `sessionId`）。复用已加载的空白 Agent 时 Host 直接调
 *     `agentPresets.select(agent, 请求的 preset ?? 全局默认)`，**不会**触发
 *     `agent/created`；复用持久化的空白会话时触发的是 `agent/created` 且
 *     `source === 'resume'`，也被「只处理新建」的资格过滤排除。
 *   - 两条复用路径都会把空白会话切到全局默认（`ptc`），项目映射因此失效。
 *
 * Host 的 `sessionController.create` 是客户端 `sessions.create` 的唯一入口：
 * 在请求里带上 `agentPreset`，Host 就会让复用、新建、恢复后的空白会话都按该
 * 模式组装；请求已显式指定 `agentPreset` 时原样放行（调用方优先）。
 * 这条注入只发生在「新建会话请求」上，不监听用户手动切换，所以不会把会话里
 * 手动选回的模式改回去。
 */
import { getMapping } from './state.js'

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 计算一次创建请求要不要套用项目映射。
 *
 * @param deps.ctx 宿主上下文（能 `ctx.get` 服务）
 * @param deps.store 状态存储
 * @param deps.request `sessionController.create` 的请求对象
 * @returns {Promise<null | {
 *   ok: boolean,
 *   workspaceId: string,
 *   projectTitle: string,
 *   presetId: string,
 *   presetName: string,
 *   resolvedBy: 'workspace'|'directory',
 *   error: string|null,
 * }>} null = 不干预（未映射 / 显式指定 / 无法解析项目）
 */
export async function planProjectPresetForCreate({ ctx, store, request }) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) return null
  // 调用方显式指定模式（如「创建插件」「创建预设」入口传 cordis）：不覆盖。
  if (request.agentPreset !== undefined) return null

  const registry = ctx.get?.('workspaceRegistry')
  if (registry === undefined || registry === null) return null

  let workspace = null
  let resolvedBy = 'workspace'

  if (typeof request.workspaceId === 'string' && request.workspaceId.trim().length > 0) {
    const id = request.workspaceId.trim()
    try {
      const found = typeof registry.get === 'function' ? registry.get(id) : undefined
      workspace = found !== undefined && found !== null
        ? found
        : { id, title: '' }
    } catch {
      workspace = { id, title: '' }
    }
  } else if (typeof request.cwd === 'string' && request.cwd.length > 0) {
    resolvedBy = 'directory'
    if (typeof registry.resolveByPath !== 'function') return null
    try {
      workspace = await registry.resolveByPath(request.cwd)
    } catch {
      return null
    }
    if (workspace === undefined || workspace === null) return null
  } else {
    return null
  }

  const workspaceId = typeof workspace.id === 'string' ? workspace.id : ''
  if (workspaceId.length === 0) return null

  const { state } = store.read()
  const presetId = getMapping(state, workspaceId)
  if (presetId === null) return null

  const base = {
    ok: false,
    workspaceId,
    projectTitle: typeof workspace.title === 'string' ? workspace.title : '',
    presetId,
    presetName: '',
    resolvedBy,
    error: null,
  }

  const presets = ctx.get?.('agentPresets')
  if (presets === undefined || presets === null || typeof presets.list !== 'function') {
    return { ...base, error: '宿主没有可用的 agentPresets 服务，已回退到全局默认模式' }
  }

  let roster = []
  try {
    roster = await presets.list()
  } catch (error) {
    return { ...base, error: `读取模式名册失败，已回退到全局默认模式：${errorMessage(error)}` }
  }
  const target = Array.isArray(roster)
    ? roster.find((row) => row !== null && typeof row === 'object' && row.id === presetId) ?? null
    : null
  if (target === null) {
    return { ...base, error: `映射的模式「${presetId}」已不存在，已回退到全局默认模式` }
  }
  const presetName = typeof target.name === 'string' && target.name.length > 0 ? target.name : presetId
  if (typeof target.broken === 'string' && target.broken.length > 0) {
    return { ...base, presetName, error: `映射的模式「${presetName}」加载失败，已回退到全局默认模式` }
  }
  return { ...base, ok: true, presetName }
}

/**
 * 包装 `sessionController.create`，在请求缺省 `agentPreset` 时注入项目映射。
 * 任何失败都不阻断会话创建：解析失败就按原请求放行（Host 回退全局默认）。
 *
 * @param deps.ctx 宿主上下文（提供 workspaceRegistry / agentPresets）
 * @param deps.store 状态存储
 * @param deps.logger 可选日志器
 * @param deps.controller sessionController 服务
 * @returns 卸载函数（恢复原始 create）
 */
export function installCreateInterceptor({ ctx, store, logger, controller }) {
  if (controller === undefined || controller === null || typeof controller.create !== 'function') {
    return () => {}
  }
  const original = controller.create
  const warn = (message) => {
    try {
      logger?.warn?.(`project-mode: ${message}`)
    } catch {
      // 日志器缺席时保持安静
    }
  }
  const report = (entry) => {
    try {
      store.reportApply(entry)
    } catch {
      // 诊断记录失败不影响主流程
    }
  }
  const now = () => new Date().toISOString()

  const wrapped = async function (request, ...rest) {
    let plan = null
    let next = request
    try {
      plan = await planProjectPresetForCreate({ ctx, store, request })
      if (plan !== null && plan.ok === true) {
        next = { ...request, agentPreset: plan.presetId }
      } else if (plan !== null && plan.ok === false) {
        warn(plan.error)
        report({
          at: now(),
          sessionId: typeof request?.sessionId === 'string' ? request.sessionId : '',
          workspaceId: plan.workspaceId,
          projectTitle: plan.projectTitle,
          preset: plan.presetId,
          presetName: plan.presetName,
          resolvedBy: plan.resolvedBy,
          skipped: null,
          ok: false,
          error: plan.error,
        })
      }
    } catch (error) {
      // 兜底：解析失败绝不阻断会话创建，按原请求放行。
      warn(`解析新建会话的项目模式失败，已回退到全局默认模式：${errorMessage(error)}`)
      plan = null
      next = request
    }

    const result = await original.call(this, next, ...rest)

    if (plan !== null && plan.ok === true) {
      report({
        at: now(),
        sessionId: typeof result?.sessionId === 'string' ? result.sessionId : '',
        workspaceId: plan.workspaceId,
        projectTitle: plan.projectTitle,
        preset: plan.presetId,
        presetName: plan.presetName,
        resolvedBy: plan.resolvedBy,
        skipped: null,
        ok: true,
        error: null,
      })
    }
    return result
  }
  wrapped.__projectModeOriginal = original

  controller.create = wrapped
  return () => {
    try {
      if (controller.create?.__projectModeOriginal === original) controller.create = original
    } catch {
      // 卸载期的错误不掩盖其它清理
    }
  }
}
