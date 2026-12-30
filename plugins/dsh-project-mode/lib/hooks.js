/**
 * 宿主钩子：新建会话时按项目（工作区）自动选择 Agent 预设。
 *
 * 机制依据（见 docs/adr/0001）：
 *   - `agent/created` 是 serial 且被 await 的事件：在会话创建 resolve 前、AgentLoop 处理排队
 *     输入前触发。listener 抛错会让会话创建失败 → 本监听器任何路径都不向外抛。
 *   - `agentPresets.select(agent, presetId)` 在「没有运行中的轮次、且尚未在已记录预设下开过
 *     轮次」时可用：recompose Agent 并追加 `agent-preset/selected` 事件；否则抛
 *     `agent-preset/locked`。与原生「首轮前在界面切换模式」走同一条路径，所以重启恢复后
 *     仍是所选模式（日志里的 `agent-preset/selected` 才是权威值，header 只是创建时初值）。
 *   - 只处理真正新建的根会话：`source === 'startup'`、非子代理、非 seeded（fork）。
 *     恢复、分叉、子代理、压缩一律不干预，尊重会话自己的选择。
 */
import { getMapping } from './state.js'

/**
 * 这个 agent 该不该套用项目模式。
 * 与 dsh-model-tuning 的 `isEligibleForDefaults` 同口径：
 *   - `resume`：续跑既有会话，尊重它自己的选择；
 *   - `isSeeded`：从别的会话 fork 出来的，应继承父会话的预设；
 *   - `origin === 'subagent'`：子代理会话不参与。
 */
export function isEligibleForProjectMode({ source, header }) {
  if (source !== 'startup') return false
  if (header !== null && typeof header === 'object') {
    if (header.origin === 'subagent') return false
    if (header.isSeeded === true) return false
  }
  return true
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 解析会话所属项目（工作区）。
 *
 * 顺序：
 *   ① `workspaceRegistry.resolveBySession(session.id)` —— 权威来源，worktree 里开的会话
 *      仍归属原项目；项目重命名不影响映射。
 *   ② 兜底：会话目录 → `workspaceRegistry.resolveByPath(cwd)` 匹配项目主目录
 *      （新建初期尚未挂到工作区时靠它）。
 *   ③ 仍未命中 → null（不干预，跟随全局默认）。
 *
 * @returns {Promise<{workspaceId: string, title: string, resolvedBy: 'workspace'|'directory'}|null>}
 */
export async function resolveProject({ ctx, session, warn }) {
  const registry = ctx.get?.('workspaceRegistry')
  if (registry === undefined || registry === null) return null

  const sessionId = typeof session?.id === 'string' ? session.id : ''
  if (sessionId.length > 0 && typeof registry.resolveBySession === 'function') {
    try {
      const workspace = registry.resolveBySession(sessionId)
      if (workspace !== undefined && workspace !== null && typeof workspace.id === 'string' && workspace.id.length > 0) {
        return {
          workspaceId: workspace.id,
          title: typeof workspace.title === 'string' ? workspace.title : '',
          resolvedBy: 'workspace',
        }
      }
    } catch (error) {
      warn?.(`按会话解析项目失败：${errorMessage(error)}`)
    }
  }

  // 兜底：会话目录 → 项目主目录。
  // header.cwd 是创建时的原始项目目录（首轮前不会有目录变更事件），优先用它；
  // workingDirectory.get() 在会话没有 cwd 时会返回部署默认目录（process.cwd()），
  // 拿它去匹配项目可能把「没有项目目录的会话」误认成「启动目录恰好是某项目的会话」，
  // 所以只在它能给出非默认目录时采用。
  let cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
  if (cwd.length === 0) {
    try {
      const workingDirectory = ctx.get?.('workingDirectory')
      if (workingDirectory !== undefined && typeof workingDirectory.get === 'function') {
        const value = workingDirectory.get(session)
        const fallback = typeof workingDirectory.defaultDirectory === 'string' ? workingDirectory.defaultDirectory : ''
        if (typeof value === 'string' && value.length > 0 && value !== fallback) cwd = value
      }
    } catch {
      // 工作目录服务缺席或抛错时不干预
    }
  }
  if (cwd.length === 0 || typeof registry.resolveByPath !== 'function') return null

  try {
    const workspace = await registry.resolveByPath(cwd)
    if (workspace !== undefined && workspace !== null && typeof workspace.id === 'string' && workspace.id.length > 0) {
      return {
        workspaceId: workspace.id,
        title: typeof workspace.title === 'string' ? workspace.title : '',
        resolvedBy: 'directory',
      }
    }
  } catch (error) {
    warn?.(`按目录解析项目失败：${errorMessage(error)}`)
  }
  return null
}

/**
 * 装钩子。
 * @param deps.ctx 宿主 ctx
 * @param deps.store 状态存储（createStore 的返回值）
 * @param deps.logger 可选日志器
 * @returns 卸载函数
 */
export function installHooks({ ctx, store, logger }) {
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

  const dispose = ctx.on('agent/created', async ({ agent, source }) => {
    try {
      const session = agent?.session
      const header = session?.header ?? null
      if (!isEligibleForProjectMode({ source, header })) return

      const { state } = store.read()
      const project = await resolveProject({ ctx, session, warn })
      if (project === null) return
      const presetId = getMapping(state, project.workspaceId)
      if (presetId === null) return

      const base = {
        at: now(),
        sessionId: typeof session?.id === 'string' ? session.id : '',
        workspaceId: project.workspaceId,
        projectTitle: project.title,
        preset: presetId,
        presetName: '',
        resolvedBy: project.resolvedBy,
        skipped: null,
        ok: false,
        error: null,
      }
      const fail = (message) => {
        warn(message)
        report({ ...base, ok: false, error: message })
      }

      const presets = ctx.get?.('agentPresets')
      if (presets === undefined || presets === null || typeof presets.select !== 'function') {
        fail('宿主没有可用的 agentPresets 服务，已回退到全局默认模式')
        return
      }

      // 调用方显式指定的模式优先于项目映射：
      // 官方「创建插件」「创建预设」等入口会以 agentPreset: 'cordis' 创建会话，
      // header.agentPreset 是「请求的预设 ?? 全局默认」，所以只有它不同于全局默认时
      // 才能判定为显式指定；此时不覆盖，只记一条「已跳过」的诊断。
      // 局限：显式请求恰好等于全局默认时无法与「未指定」区分（header 只存最终值）。
      // 例外：`requested === presetId` 说明 sessionController.create 入口已经把我们
      // 自己的项目映射注入成显式 agentPreset（见 session-create.js），不是调用方
      // 的显式选择；此时继续走下面的校验与 select（已是目标模式时 select 会直接返回）。
      const defaultId = typeof presets.defaultId === 'string' && presets.defaultId.length > 0 ? presets.defaultId : null
      const requested = typeof header?.agentPreset === 'string' && header.agentPreset.length > 0 ? header.agentPreset : null
      if (requested !== null && requested !== defaultId && requested !== presetId) {
        report({
          ...base,
          preset: requested,
          presetName: '',
          ok: true,
          error: null,
          skipped: 'explicit-preset',
        })
        return
      }

      // 校验目标预设仍在名册里、且没有激活失败；不通过就回退到全局默认。
      let target = null
      try {
        const roster = typeof presets.list === 'function' ? await presets.list() : []
        if (Array.isArray(roster)) {
          target = roster.find((row) => row !== null && typeof row === 'object' && row.id === presetId) ?? null
        }
      } catch (error) {
        fail(`读取模式名册失败，已回退到全局默认模式：${errorMessage(error)}`)
        return
      }
      if (target === null) {
        fail(`映射的模式「${presetId}」已不存在，已回退到全局默认模式`)
        return
      }
      const presetName = typeof target.name === 'string' && target.name.length > 0 ? target.name : presetId
      base.presetName = presetName
      if (typeof target.broken === 'string' && target.broken.length > 0) {
        fail(`映射的模式「${presetName}」加载失败，已回退到全局默认模式`)
        return
      }

      try {
        // 已是目标预设时 select 自身会直接返回（不重复记录、不触发 tools/change）。
        await presets.select(agent, presetId)
        report({ ...base, ok: true })
      } catch (error) {
        fail(`自动切换模式失败，已回退到全局默认模式：${errorMessage(error)}`)
      }
    } catch (error) {
      // 兜底：listener 抛错会让会话创建失败，这里绝不能再抛。
      warn(`项目模式处理异常：${errorMessage(error)}`)
    }
  })

  return () => {
    try {
      dispose?.()
    } catch {
      // 卸载期的错误不掩盖其它清理
    }
  }
}
