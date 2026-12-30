/**
 * dsh-project-mode —— 项目模式
 *
 * 一件事：为侧边栏的每个「项目」（工作区）指定新建会话默认使用的 Agent 预设。
 *   - 新建会话请求（`sessionController.create`）缺省 `agentPreset` 时，把项目映射
 *     作为显式 `agentPreset` 交给 Host：新建、复用空白会话都按项目模式创建；
 *   - `agent/created` 钩子兜底不经过 `sessionController.create` 的创建路径；
 *   - 未配置的项目、以及任何失败，都回退到 DSH 全局默认模式；
 *   - 不写全局默认、不锁定会话、不干预恢复 / 分叉 / 子代理会话。
 *
 * 本插件不导出 Config：全部配置放在 `~/.dsh/project-mode.json`，由插件页读写，
 * 避免 loader 配置与插件状态两套真源（也避免手写 plain schema 的坑）。
 */
import { createStore } from './state.js'
import { installHooks } from './hooks.js'
import { installCreateInterceptor } from './session-create.js'
import { createRoutes, ROUTE_PREFIX } from './routes.js'

export const name = 'project-mode'

/**
 * 配置页挂在 webServer 上；agentPresets / workspaceRegistry / workingDirectory
 * 都是可选探测（ctx.get），缺席时降级并告警，不阻止插件加载。
 */
export const inject = ['webServer']

/** @param {import('@deepseek-ai/cordis').Context} ctx 宿主上下文 */
export function apply(ctx) {
  const logger = ctx.logger
  const store = createStore()
  const { warning } = store.read()
  if (warning !== null) logger?.warn?.(`project-mode: ${warning}`)

  ctx.effect(() => installHooks({ ctx, store, logger }), 'project-mode: hooks')

  // 新建会话请求入口：把项目映射作为显式 agentPreset 交给 Host，覆盖「复用
  // 空白会话」的两条路径（不触发 agent/created / source=resume）。见
  // docs/adr/0004。sessionController 在无 Web 的组合里可能缺席，此时只是不装。
  ctx.effect(
    () =>
      ctx.inject(['sessionController'], (sessionCtx) => {
        const controller = sessionCtx.get?.('sessionController') ?? sessionCtx.sessionController
        return installCreateInterceptor({ ctx: sessionCtx, store, logger, controller })
      }),
    'project-mode: new-session preset injection',
  )

  ctx.effect(() => {
    const webServer = ctx.webServer
    if (webServer === undefined || typeof webServer.register !== 'function') {
      logger?.warn?.('project-mode: 没有可用的 webServer，配置页不可用')
      return () => {}
    }
    const { handler } = createRoutes({ ctx, store })
    const dispose = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
    logger?.info?.(`project-mode: 配置页已挂在 ${ROUTE_PREFIX}`)
    return () => {
      try {
        dispose?.()
      } catch {
        // 卸载期的错误不再上抛
      }
    }
  }, 'project-mode: routes')
}
