/**
 * dsh-project-mode —— 项目模式
 *
 * 一件事：为侧边栏的每个「项目」（工作区）指定新建会话默认使用的 Agent 预设。
 *   - 新建会话创建时（`agent/created` 钩子，早于首轮）按项目查映射，调
 *     `agentPresets.select(agent, presetId)` 切到目标预设；
 *   - 未配置的项目、以及任何失败，都回退到 DSH 全局默认模式；
 *   - 不写全局默认、不锁定会话、不干预恢复 / 分叉 / 子代理会话。
 *
 * 本插件不导出 Config：全部配置放在 `~/.dsh/project-mode.json`，由插件页读写，
 * 避免 loader 配置与插件状态两套真源（也避免手写 plain schema 的坑）。
 */
import { createStore } from './state.js'
import { installHooks } from './hooks.js'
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
