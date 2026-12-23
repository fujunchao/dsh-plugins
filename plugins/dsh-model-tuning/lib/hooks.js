/**
 * 宿主钩子：新会话默认（模型 + 团队）、模型默认思考等级与换模型时的档位保持。
 *
 * 机制依据（见 docs/adr/0002、0005、0009）：
 *   - `agent/created` 是 serial 且被 await 的事件，发生在第一次 prompt 组装之前，
 *     因此在这里 `agent.model.select()` 一定先于首个请求生效；它写的是会话内的
 *     `model/selection`，优先于 `agentDefaultModel`，且只在新建会话时发生一次。
 *   - 团队走 `ctx.agentTeams.setEnabled()`（与上游 defaultEnabled 同一实现），
 *     不写 `agent-team` 的 loader 配置（那需要重载插件行）。
 *   - 换模型时的「模型默认档位（锁定优先）」与「跨模型保持档位」合成单一决策函数、
 *     单一 `session/event` 监听器与单次 `agent.model.select()`，避免多监听器互相覆盖。
 */
import { getModelEffort, normalizeSelection } from './state.js'

/**
 * 这个 agent 该不该被插件默认处理。
 * 只认真正新建的根会话：
 *   - `resume`：续跑既有会话，尊重它自己的选择；
 *   - `isSeeded`：从别的会话 fork 出来的，应继承父会话的选择；
 *   - `origin === 'subagent'`：子代理会话不参与。
 */
export function isEligibleForDefaults({ source, header }) {
  if (source !== 'startup') return false
  if (header !== null && typeof header === 'object') {
    if (header.origin === 'subagent') return false
    if (header.isSeeded === true) return false
  }
  return true
}

/**
 * 换模型后应该把思考档位补成哪一档（单一决策函数，见 ADR 0009 第 5 条）。
 *
 * 判据与目标值分离：
 *   1. 同模型内改档（`prev` 与 `next` 是同一个 provider/model）→ 一律不动；
 *   2. 仅当事件里的档位属于「上游自动填充」时才出手：
 *      - `next.reasoningEffort === null`（例如目标不支持供应商默认档位时上游省略该字段、
 *        界面显示 Default，或通过搜索框回车选模型时省略该字段）；
 *      - 或 `next.reasoningEffort === defaultEffort`（`ModelSelect` 自动塞进的供应商默认档）。
 *      用户显式挑过的非默认档位一律不动。
 *   3. 目标档位优先级（均要求落在 `supported` 集合内）：
 *      ① 目标模型设了默认档位且 `locked !== false` → 套用模型默认档位；
 *      ② 全局 `carryEffort` 开启且上一档受目标模型支持 → 沿用上一档；
 *      ③ 目标模型设了默认档位但未锁定（`locked === false`）→ 仅作兜底套用模型默认档位；
 *      ④ 其余 → 不干预（返回 null）。
 *
 * @returns {string | null} 需要补正成的目标档位；null 表示不需要补正
 */
export function decideEffortOnSwitch({
  prev,
  next,
  supported,
  defaultEffort,
  modelRule = null,
  carryEffort = true,
}) {
  if (next === null) return null
  if (!Array.isArray(supported) || supported.length === 0) return null
  // 同一个模型内的档位变化是用户手动调档，绝不干预。
  if (prev !== null && prev.provider === next.provider && prev.model === next.model) return null

  // 只有「上游自动填充的档位」才干预：要么为空（Default/搜索框选模型），要么恰好等于目标默认档。
  const isAutoEffort = next.reasoningEffort === null
    || (defaultEffort !== null && next.reasoningEffort === defaultEffort)
  if (!isAutoEffort) return null

  const ruleEffort = modelRule !== null
    && typeof modelRule === 'object'
    && typeof modelRule.effort === 'string'
    && supported.includes(modelRule.effort)
    ? modelRule.effort
    : null
  const ruleLocked = ruleEffort !== null && modelRule.locked !== false
  const prevEffort = prev !== null
    && typeof prev.reasoningEffort === 'string'
    && prev.reasoningEffort.length > 0
    && supported.includes(prev.reasoningEffort)
    ? prev.reasoningEffort
    : null

  let target = null
  if (ruleLocked) {
    target = ruleEffort
  } else if (carryEffort === true && prevEffort !== null) {
    target = prevEffort
  } else if (ruleEffort !== null) {
    target = ruleEffort
  }

  if (target === null || target === next.reasoningEffort) return null
  return target
}

/**
 * 换模型后要不要把上一档补回来（兼容旧签名：不含模型默认档位规则）。
 */
export function shouldCarryEffort({ prev, next, supported, defaultEffort }) {
  if (prev === null) return false
  const target = decideEffortOnSwitch({
    prev,
    next,
    supported,
    defaultEffort,
    modelRule: null,
    carryEffort: true,
  })
  return target !== null && target === prev.reasoningEffort
}

/** 判断两个归一化后的选择是否完全一致。 */
function sameSelection(left, right) {
  if (left === right) return true
  if (left === null || right === null) return false
  return left.provider === right.provider
    && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort
}

/**
 * 内存缓存缺席时（如重启后恢复旧会话、或插件热重载后的活跃会话），
 * 从会话历史中倒序找到本次事件之前最近一次生效的模型选择。
 */
async function readPreviousSelection(session, beforeSeq) {
  if (session === null || session === undefined || typeof session.readEvents !== 'function') return null
  if (typeof beforeSeq !== 'number' || beforeSeq <= 0) return null
  try {
    const events = await session.readEvents(0, beforeSeq)
    if (!Array.isArray(events)) return null
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const entry = events[i]
      if (entry === null || typeof entry !== 'object') continue
      if (entry.type === 'model/selection') {
        const parsed = normalizeSelection(entry.data)
        if (parsed !== null) return parsed
      } else if (entry.type === 'request/header') {
        const header = entry.data?.header
        const config = header?.config
        if (config !== null && typeof config === 'object') {
          const adapterDefaulted = header?.adapterDefaults?.reasoningEffort === true
          const parsed = normalizeSelection({
            provider: config.provider,
            model: config.model,
            reasoningEffort: adapterDefaulted ? null : config.reasoningEffort,
          })
          if (parsed !== null) return parsed
        }
      }
    }
  } catch {
    // 历史读取失败时保守降级，不影响主流程
  }
  return null
}

/** 把内部选择整理成 `agent.model.select()` 要的形状（省略 null 档位）。 */
export function toModelSelection(selection) {
  return {
    provider: selection.provider,
    model: selection.model,
    ...selection.reasoningEffort === null ? {} : { reasoningEffort: selection.reasoningEffort },
  }
}

/**
 * 装钩子。
 * @param deps.ctx 宿主 ctx
 * @param deps.store 状态存储（createStore 的返回值）
 * @param deps.tuner 设置读写器（createTuner 的返回值）
 * @param deps.logger 可选日志器
 * @returns 卸载函数
 */
export function installHooks({ ctx, store, tuner, logger }) {
  const disposers = []
  /** 每个会话最后一次被观测到的选择，用于判断"上一档"。 */
  const lastSelection = new Map()
  /** 按「会话 + 事件 seq」去重，确保同一条事件只处理一次，但不阻断同一会话内来回切换。 */
  const handledEvents = new Set()
  /** 没有提供 seq 的事件（常见于单测桩）退化为按对象引用去重。 */
  const handledRefs = new WeakSet()

  const warn = (message) => {
    try {
      logger?.warn?.(`model-tuning: ${message}`)
    } catch {
      // 日志器缺席时保持安静
    }
  }
  const agentOf = (session) => {
    try {
      return ctx.get?.('agents')?.get?.(session.id)
    } catch {
      return undefined
    }
  }
  const now = () => new Date().toISOString()

  // ── 新会话默认 ──────────────────────────────────────────────────────────
  disposers.push(ctx.on('agent/created', async ({ agent, source, signal }) => {
    const { state } = store.read()
    const header = agent.session?.header ?? null
    const sessionId = agent.session?.id ?? agent.id ?? ''
    // 无论新建还是恢复会话，先把当前已知选择记进 lastSelection，
    // 避免用户打开旧会话或空白新会话第一次切模型时拿不到 prev。
    const initial = normalizeSelection(agent.model?.current?.() ?? null)
    if (sessionId.length > 0 && initial !== null) {
      lastSelection.set(sessionId, initial)
      if (lastSelection.size > 2000) lastSelection.clear()
    }

    if (!isEligibleForDefaults({ source, header })) return

    if (state.defaults !== null) {
      try {
        let target = state.defaults
        // 新会话默认选了「跟随模型默认」时，若该模型单独配了默认思考等级，一并套用。
        if (target.reasoningEffort === null) {
          const rule = getModelEffort(state, target.provider, target.model)
          if (rule !== null) {
            const support = await tuner.modelReasoning(target.provider, target.model, signal)
            if (support.supported.length === 0 || support.supported.includes(rule.effort)) {
              target = { ...target, reasoningEffort: rule.effort }
            }
          }
        }
        if (sessionId.length > 0) lastSelection.set(sessionId, target)
        agent.model.select(toModelSelection(target))
        store.reportApply({ at: now(), sessionId, ok: true, error: null })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        store.reportApply({ at: now(), sessionId, ok: false, error: message })
        warn(`默认模型写入失败：${message}`)
      }
    } else if (initial !== null && initial.reasoningEffort === null) {
      // 未设插件新会话默认模型，但 DSH 原生默认落在了无档位（Default）上：
      // 若该模型单独配了默认思考等级，在首个请求前补齐，避免一开会话就是 Default。
      const rule = getModelEffort(state, initial.provider, initial.model)
      if (rule !== null) {
        try {
          const support = await tuner.modelReasoning(initial.provider, initial.model, signal)
          if (support.supported.includes(rule.effort)) {
            const target = { ...initial, reasoningEffort: rule.effort }
            if (sessionId.length > 0) lastSelection.set(sessionId, target)
            agent.model.select(toModelSelection(target))
          }
        } catch (error) {
          warn(`模型默认档位写入失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }

    if (state.teamDefaultEnabled) {
      const teams = ctx.get?.('agentTeams')
      const subagents = ctx.get?.('subagents')
      if (teams === undefined || typeof teams.setEnabled !== 'function') {
        warn('团队默认已开启，但宿主没有 agentTeams 服务')
        return
      }
      try {
        if (subagents !== undefined && typeof subagents.rootOf === 'function' && subagents.rootOf(agent) !== agent) return
        await teams.setEnabled(agent, true, signal)
      } catch (error) {
        warn(`团队默认开启失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }))

  // ── 换模型时套用模型默认档位 / 保持上一档 ───────────────────────────────
  disposers.push(ctx.on('session/event', (session, event) => {
    if (event?.type !== 'model/selection') return
    if (typeof event.seq === 'number') {
      const eventKey = `${session.id}|${event.seq}`
      if (handledEvents.has(eventKey)) return
      handledEvents.add(eventKey)
      if (handledEvents.size > 2000) handledEvents.clear()
    } else {
      if (handledRefs.has(event)) return
      handledRefs.add(event)
    }
    const next = normalizeSelection(event.data)
    if (next === null) return
    const cachedPrev = lastSelection.get(session.id) ?? null
    lastSelection.set(session.id, next)
    if (lastSelection.size > 2000) lastSelection.clear()
    if (session.header?.origin === 'subagent') return
    const { state } = store.read()
    const modelRule = getModelEffort(state, next.provider, next.model)
    // 既没给目标模型设默认档位、又关了跨模型保持 → 无需再发起任何异步查询。
    if (modelRule === null && !state.carryEffort) return
    // 已经知道是同模型内改档 → 直接结束，绝不干预用户手动调档。
    if (cachedPrev !== null && cachedPrev.provider === next.provider && cachedPrev.model === next.model) return

    // 不在事件分发栈里同步 append：推到微任务，并在里面再判一次。
    queueMicrotask(() => {
      void (async () => {
        const prev = cachedPrev !== null
          ? cachedPrev
          : await readPreviousSelection(session, event.seq)
        // 异步等待期间如果又有新的选择进来，说明本次事件已过期，立刻放弃。
        if (!sameSelection(lastSelection.get(session.id) ?? null, next)) return
        const latestState = store.read().state
        const latestRule = getModelEffort(latestState, next.provider, next.model)
        const support = await tuner.modelReasoning(next.provider, next.model)
        if (!sameSelection(lastSelection.get(session.id) ?? null, next)) return
        const targetEffort = decideEffortOnSwitch({
          prev,
          next,
          supported: support.supported,
          defaultEffort: support.defaultEffort,
          modelRule: latestRule,
          carryEffort: latestState.carryEffort,
        })
        if (targetEffort === null) return
        const agent = agentOf(session)
        if (agent === undefined || agent.model === undefined) return
        try {
          agent.model.select({
            provider: next.provider,
            model: next.model,
            reasoningEffort: targetEffort,
          })
        } catch (error) {
          warn(`思考档位自动切换失败：${error instanceof Error ? error.message : String(error)}`)
        }
      })().catch((error) => {
        warn(`思考档位自动切换异常：${error instanceof Error ? error.message : String(error)}`)
      })
    })
  }))

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // 卸载期的错误不掩盖其它清理
      }
    }
  }
}
