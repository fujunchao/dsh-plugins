/**
 * dsh-chat-ui 宿主半边。
 *
 * 一个包收拢对话区的三处增强：对话引用（quote-ref）、思考块滚动窗口
 * （thinking-scroll）与每条回复的统计条（turn-stats）。三者的浏览器半都在
 * `lib/client.js` 里；宿主半只做两件事：
 *   1. 声明合并后的 Config（引用、滚动、统计三组字段）。字段全部 `.volatile()`，
 *      设置卡里的改动立即生效，不会重启插件；
 *   2. 注册 `turnStats` 会话投影（`ctx.sessionProjections`）：从**完整的原始会话
 *      事件流**里按轮折叠出每一轮的精确统计（四桶 token、模型路由、实际强度、
 *      首 token→完成时长）。客户端通过标准的 `useProjection("turnStats")` 读取，
 *      不再依赖 `turn-tail.tokenUsage` 的“全有或全无”可选项；客户端均速也只认该投影
 *      （0.4.0-rc.1 起 `assistant-step.finalNode` 已不带 `timing`）。
 *
 * 为什么统计要放在宿主投影里（0.3.0-rc.2 起）：
 *   - `tokenUsage.routes` 只在「每一次请求都有 provider/model 归因」时才出现；
 *     一次 429 重试的 `assistant/attempt` 没有归因，整个 routes 就没了 → 模型段消失；
 *   - `tokenUsage.cacheReadTokens` 只在「每一次请求都上报缓存桶」时才出现；首步冷
 *     启动不上报，整轮就没有缓存命中率 → 缓存段消失；
 *   - `modelSelection` 投影会把“适配器默认的强度”省略（`adapterDefaults.
 *     reasoningEffort === true`），而实际请求头 `request/header` 里写着生效值；
 *   - 页面重载后 `assistant-step` 的 `firstTokenTime` 是 null（实时 chunk 不落盘；
 *     0.4.0-rc.1 起 `finalNode` 更是整体移除了 `timing`），但 `assistant/message`
 *     自带压缩后的 `stream` 记录，里面有首 token 时间戳；
 *   - 预算里没有 `deepseek-v4.1-flash-sg` 这个常见别名 → 花费显示 `—`。
 *
 * 投影的状态是普通 JSON（可被 session-projection-cache 落盘）；视图就是
 * `state.turns` 这张表，按轮号取用。
 */
import z from "@deepseek-ai/schemastery";

/** 插件名；与行 id、设置命名空间保持一致。 */
const name = "chat-ui";

/** 设置命名空间 = profile 里这一行的 entry id。 */
const SETTINGS_NAMESPACE = "chat-ui";

/** 会话投影键：按轮统计。客户端用 `useProjection("turnStats")` 读取。 */
const TURN_STATS_KEY = "turnStats";

/** 投影状态结构版本；状态字段或折叠语义变化时递增。 */
const TURN_STATS_VERSION = 1;

/** 单价：美元 / 每百万 token。四项都允许缺省，缺省即「未配置」。 */
const priceRow = z.object({
  /** 未命中缓存的输入单价。 */
  input: z.number().min(0),
  /** 缓存读取单价；缺省时按 input 价计。 */
  cacheRead: z.number().min(0),
  /** 缓存写入单价；缺省时按 input 价计。 */
  cacheWrite: z.number().min(0),
  /** 输出单价。 */
  output: z.number().min(0),
});

/**
 * 预置价目表（美元 / 每百万 token），来源见 README 的「价目表来源」一节。
 *
 * 只写官方页面上明确列出的格子；官方没有单独定价的桶（例如 DeepSeek 与 GLM 的
 * 缓存写入、Gemini 的缓存读取）一律留空，运行时按输入价计——宁可保守略高，
 * 也不凭猜测编一个数出来。
 *
 * 换成别的供应商/中转时，直接在设置卡里改这张表即可；这里只是首次安装时的
 * 可用起点。
 */
const PRESET_PRICES = Object.freeze({
  // DeepSeek 官方：空闲档价格（高峰时段为其 2 倍；北京时间工作日 9–12、14–18 为高峰）。
  // deepseek-flash、旧名 deepseek-v4.1-flash 与新加坡别名 deepseek-v4.1-flash-sg
  // 由同一个 V4.1 Flash 模型提供服务，同价（`-sg` 是默认 agent 用的路由 id）。
  "deepseek-flash": { input: 0.15, cacheRead: 0.003, output: 0.6 },
  "deepseek-v4.1-flash": { input: 0.15, cacheRead: 0.003, output: 0.6 },
  "deepseek-v4.1-flash-sg": { input: 0.15, cacheRead: 0.003, output: 0.6 },
  "deepseek-v4-pro": { input: 0.66, cacheRead: 0.022, output: 1.98 },
  // 智谱 Z.ai 官方（USD）。
  "glm-5.4": { input: 1.4, cacheRead: 0.26, output: 4.4 },
  "glm-5.3-flash": { input: 0.15, cacheRead: 0.03, output: 0.5 },
  // MiniMax 官方。
  "minimax-m4": { input: 0.8, cacheRead: 0.05, output: 3.1 },
  // Google Gemini 4 官方标准档。
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
  "gemini-4-neon": { input: 3, output: 15 },
  "gemini-4-carbon": { input: 4, output: 20 },
});

export const Config = z.object({
  // ---- 对话引用（原 dsh-quote-ref）----
  /** 一条引用最多送给模型多少字符（200–40000，超出截断）。 */
  maxChars: z.number().step(1).min(200).max(40000).default(4000).volatile(),
  /** 引用块头部是否带「第 N 轮 · 用户/助手」来源后缀。 */
  includeOrigin: z.boolean().default(true).volatile(),
  /** 仅诊断用：设置后浏览器半在加载时发一个 GET 探针（默认不发任何网络请求）。 */
  probeUrl: z.string().default("").volatile(),
  // ---- 思考块滚动窗口（原 dsh-thinking-scroll）----
  /** 展开后思考正文的限高，单位视口百分比（20–80）。 */
  maxHeightVh: z.number().step(1).min(20).max(80).default(40).volatile(),
  /** 流式输出时自动钉底跟随；手动上滚暂停，滚回底部恢复。 */
  autoFollow: z.boolean().default(true).volatile(),
  // ---- 回复统计条（原 dsh-turn-stats）----
  /** 价格表：模型标识 → 四项单价（美元 / 每百万 token）。 */
  prices: z.dict(priceRow).default({ ...PRESET_PRICES }).volatile(),
  /** 汇总条里显示模型名。 */
  showModel: z.boolean().default(true).volatile(),
  /** 汇总条里显示推理强度。 */
  showEffort: z.boolean().default(true).volatile(),
  /** 汇总条里显示均速（tok/s）。 */
  showSpeed: z.boolean().default(true).volatile(),
  /** 汇总条里显示整轮用时。 */
  showDuration: z.boolean().default(true).volatile(),
  /** 汇总条里显示总 token。 */
  showTokens: z.boolean().default(true).volatile(),
  /** 汇总条里显示缓存命中率。 */
  showCache: z.boolean().default(true).volatile(),
  /** 汇总条里显示花费。 */
  showCost: z.boolean().default(true).volatile(),
  /** 花费保留的小数位（0–6）。 */
  costDecimals: z.number().step(1).min(0).max(6).default(4).volatile(),
  /** 花费前缀符号。 */
  currency: z.string().default("$").volatile(),
});

// ---------------------------------------------------------------- 投影折叠

/** 四桶 token 的安全计数：非有限负数一律按 0。 */
function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** 一轮的四个计费桶（与客户端 `costOf` 的字段名一致）。 */
function zeroUsage() {
  return { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
}

/** 空轮记录：既是折叠状态，也是给客户端的线格式（wire view）。 */
function emptyTurn(turn) {
  return {
    turn,
    startTime: null,
    endTime: null,
    provider: null,
    model: null,
    models: [],
    effort: null,
    usage: zeroUsage(),
    decodeMs: 0,
    decodeTokens: 0,
    steps: 0,
  };
}

/** 折叠状态：各轮记录 + 当前轮/上一次用量样本/最近请求头。 */
function initState() {
  return {
    turns: {},
    openTurn: null,
    lastSample: null,
    lastHeader: null,
  };
}

/** `request/header` → 这一轮实际生效的 provider/model/强度。 */
function headerInfo(header) {
  const config = header !== null && header !== undefined && typeof header.config === "object" && header.config !== null
    ? header.config
    : {};
  const text = (value) => (typeof value === "string" && value !== "" ? value : null);
  return {
    provider: text(config.provider),
    model: text(config.model),
    effort: text(config.reasoningEffort),
  };
}

/**
 * 压缩流里最后一条 `usage` 片段（与 `lastAssistantStreamChunk(stream, "usage")`
 * 等价：usage 不是增量 chunk，永远以原始 `chunk` 记录出现，从后往前找即可）。
 */
function lastStreamUsage(stream) {
  if (!Array.isArray(stream)) return undefined;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record !== null && typeof record === "object" && record.type === "chunk"
      && record.chunk !== null && typeof record.chunk === "object" && record.chunk.type === "usage") {
      return record.chunk.usage;
    }
  }
  return undefined;
}

/** 单次请求上报的 usage → 四桶；缺 input/output 的样本不参与计费。 */
function usageBuckets(usage) {
  if (usage === null || usage === undefined || typeof usage !== "object") return null;
  if (typeof usage.inputTokens !== "number" || !Number.isFinite(usage.inputTokens) || usage.inputTokens < 0) return null;
  if (typeof usage.outputTokens !== "number" || !Number.isFinite(usage.outputTokens) || usage.outputTokens < 0) return null;
  return {
    uncachedInputTokens: usage.inputTokens,
    cacheReadTokens: count(usage.cacheReadTokens),
    cacheWriteTokens: count(usage.cacheWriteTokens),
    outputTokens: usage.outputTokens,
  };
}

/** 取一次助手事件（message 或 attempt）的用量：优先 message.usage，否则流里最后一条 usage。 */
function usageOf(event) {
  const data = event.data;
  if (data === null || data === undefined || typeof data !== "object") return undefined;
  if (event.type === "assistant/message" && data.usage !== undefined) return data.usage;
  return lastStreamUsage(data.stream);
}

/** 一个 chunk 是否算「首 token」（与 dsh-llm 的 `isTokenDelta` 一致）。 */
function isTokenDelta(chunk) {
  if (chunk === null || typeof chunk !== "object") return false;
  if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") {
    return typeof chunk.text === "string" && chunk.text !== "";
  }
  if (chunk.type === "tool-call-delta") {
    return (typeof chunk.argumentsDelta === "string" && chunk.argumentsDelta !== "") || chunk.name !== undefined;
  }
  return false;
}

/** 打包 run 里第一个合格成员的重建时间（与 dsh-llm 的 `runFirstMemberTime` 一致）。 */
function firstRunMemberTime(run, predicate) {
  const fragments = run.type === "tool-call-chunks" ? run.args : run.texts;
  const dt = run.dt;
  if (!Array.isArray(fragments) || !Array.isArray(dt)) return undefined;
  let time = run.time0;
  for (let index = 0; index < fragments.length; index += 1) {
    if (index > 0) time += count(dt[index - 1]);
    if (typeof fragments[index] === "string" && predicate(fragments[index])) return time;
  }
  return undefined;
}

/**
 * 从持久化的压缩流里读首 token 时间戳（与 dsh-llm 的
 * `assistantStreamFirstTokenTime` 一致）。实时流与重载后的历史都走这里，
 * 所以重载后均速也能恢复。
 */
function firstTokenTime(stream) {
  if (!Array.isArray(stream)) return null;
  for (const record of stream) {
    if (record === null || typeof record !== "object") continue;
    let time;
    if (record.type === "chunk") {
      if (isTokenDelta(record.chunk)) time = record.time;
    } else if (record.type === "tool-call-chunks" && record.name !== undefined) {
      time = record.time0;
    } else if (record.type === "text-chunks" || record.type === "reasoning-chunks") {
      time = firstRunMemberTime(record, (fragment) => fragment !== "");
    }
    if (typeof time === "number" && Number.isFinite(time)) return time;
  }
  return null;
}

/** 是否同一组四桶。 */
function sameBuckets(left, right) {
  return left.uncachedInputTokens === right.uncachedInputTokens
    && left.cacheReadTokens === right.cacheReadTokens
    && left.cacheWriteTokens === right.cacheWriteTokens
    && left.outputTokens === right.outputTokens;
}

/**
 * 把一次请求的 usage 记到某一轮上。与官方 `tokenUsage` 投影同一套替换语义：
 * 同一个 step 上一次样本占的桶会被本次替换；`llm/retry-started` 会清掉
 * `lastSample`，于是重试后的新尝试是累加而不是替换。这样 429 失败尝试的
 * 0 用量不会吞掉成功请求的桶。
 */
function addSample(state, turnNo, stepNo, sample) {
  const buckets = usageBuckets(sample);
  if (buckets === null) return state;
  const turn = state.turns[turnNo];
  if (turn === undefined) return state;
  const last = state.lastSample;
  const replaces = last !== null && last.turn === turnNo && last.step === stepNo;
  if (replaces && sameBuckets(last.buckets, buckets)) return state;
  const previous = replaces ? last.buckets : null;
  const usage = {
    uncachedInputTokens: turn.usage.uncachedInputTokens - (previous === null ? 0 : previous.uncachedInputTokens) + buckets.uncachedInputTokens,
    cacheReadTokens: turn.usage.cacheReadTokens - (previous === null ? 0 : previous.cacheReadTokens) + buckets.cacheReadTokens,
    cacheWriteTokens: turn.usage.cacheWriteTokens - (previous === null ? 0 : previous.cacheWriteTokens) + buckets.cacheWriteTokens,
    outputTokens: turn.usage.outputTokens - (previous === null ? 0 : previous.outputTokens) + buckets.outputTokens,
  };
  return {
    ...state,
    turns: { ...state.turns, [turnNo]: { ...turn, usage } },
    lastSample: { turn: turnNo, step: stepNo, buckets },
  };
}

/** 对某一轮做一次不可变更新；返回原 state 引用表示无变化。 */
function updateTurn(state, turnNo, update) {
  const turn = state.turns[turnNo];
  if (turn === undefined) return state;
  const next = update(turn);
  if (next === turn) return state;
  return { ...state, turns: { ...state.turns, [turnNo]: next } };
}

/**
 * 投影的纯折叠：按事件顺序维护每一轮的事实。
 * 不关心的 / 不改变任何线格式字段的事件一律返回原 `state` 引用，避免无谓发布。
 */
function applyTurnStats(state, event) {
  if (state === null || typeof state !== "object" || state.turns === null || typeof state.turns !== "object") {
    state = initState();
  }
  const data = event.data !== null && typeof event.data === "object" ? event.data : null;
  if (data === null) return state;

  switch (event.type) {
    case "request/header": {
      const header = headerInfo(data.header);
      const next = { ...state, lastHeader: header };
      if (state.openTurn === null || state.turns[state.openTurn] === undefined) return next;
      return updateTurn(next, state.openTurn, (turn) => {
        const provider = header.provider ?? turn.provider;
        const model = header.model ?? turn.model;
        const effort = header.effort ?? turn.effort;
        if (provider === turn.provider && model === turn.model && effort === turn.effort) return turn;
        return { ...turn, provider, model, effort };
      });
    }

    case "turn/start": {
      const turnNo = data.turn;
      const header = state.lastHeader;
      const turn = {
        ...emptyTurn(turnNo),
        startTime: typeof event.time === "number" && Number.isFinite(event.time) ? event.time : null,
        provider: header === null ? null : header.provider,
        model: header === null ? null : header.model,
        effort: header === null ? null : header.effort,
      };
      return { ...state, turns: { ...state.turns, [turnNo]: turn }, openTurn: turnNo, lastSample: null };
    }

    case "step/start":
      return updateTurn(state, data.turn, (turn) => ({ ...turn, steps: turn.steps + 1 }));

    case "assistant/message": {
      const turnNo = data.turn;
      const stepNo = data.step;
      let next = state;
      if (next.turns[turnNo] === undefined) {
        next = { ...next, turns: { ...next.turns, [turnNo]: emptyTurn(turnNo) }, openTurn: turnNo };
      }
      next = addSample(next, turnNo, stepNo, usageOf(event));

      const source = data.message !== null && typeof data.message === "object" && data.message.source !== null
        && typeof data.message.source === "object" ? data.message.source : null;
      const provider = source !== null && typeof source.provider === "string" && source.provider !== "" ? source.provider : null;
      const model = source !== null && typeof source.model === "string" && source.model !== "" ? source.model : null;

      // 均速：首 token（持久化压缩流里的时间戳）→ 本条消息的完成时间，且本步要有输出 token。
      const first = firstTokenTime(data.stream);
      const usage = usageOf(event);
      const outputTokens = usage !== null && usage !== undefined && typeof usage.outputTokens === "number"
        && Number.isFinite(usage.outputTokens) && usage.outputTokens > 0 ? usage.outputTokens : 0;
      const decodeMs = first !== null && typeof event.time === "number" && event.time >= first && outputTokens > 0
        ? event.time - first
        : 0;

      next = updateTurn(next, turnNo, (turn) => {
        const models = model !== null && !turn.models.includes(model) ? [...turn.models, model] : turn.models;
        const nextProvider = provider ?? turn.provider;
        const nextModel = model ?? turn.model;
        if (models === turn.models && nextProvider === turn.provider && nextModel === turn.model
          && decodeMs === 0 && outputTokens === 0) return turn;
        return {
          ...turn,
          models,
          provider: nextProvider,
          model: nextModel,
          decodeMs: turn.decodeMs + decodeMs,
          decodeTokens: turn.decodeTokens + (decodeMs > 0 ? outputTokens : 0),
        };
      });
      return next;
    }

    case "assistant/attempt":
      return addSample(state, data.turn, data.step, usageOf(event));

    case "llm/retry-started": {
      const last = state.lastSample;
      if (last === null || last.turn !== data.turn || last.step !== data.step) return state;
      return { ...state, lastSample: null };
    }

    case "turn/end": {
      const turnNo = data.turn;
      if (state.turns[turnNo] === undefined) return state;
      const withEnd = updateTurn(state, turnNo, (turn) => ({
        ...turn,
        endTime: typeof event.time === "number" && Number.isFinite(event.time) ? event.time : turn.endTime,
      }));
      if (withEnd === state) return state;
      return { ...withEnd, openTurn: null, lastSample: null };
    }

    default:
      return state;
  }
}

/**
 * 只做形状校验的 schema 门面：状态永远是我们自己写出的普通 JSON，宿主只会
 * 在从持久缓存种入状态前调用 `.parse`（见 `dsh-session-data` 的 state.ts），
 * 这里不需要引入 zod，也不再复制一份状态字段的完整校验规则。
 */
const stateSchema = {
  parse(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("turnStats projection state must be an object");
    }
    if (value.turns === null || typeof value.turns !== "object" || Array.isArray(value.turns)) {
      throw new TypeError("turnStats projection state must carry a turns table");
    }
    return value;
  },
};

const viewSchema = {
  parse(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("turnStats projection view must be an object keyed by turn number");
    }
    return value;
  },
};

/**
 * `turnStats` 会话投影单元。
 *
 * 状态字段：`turns`（各轮线格式记录）、`openTurn`（请求头归到哪一轮）、
 * `lastSample`（同一 step 的样本替换）、`lastHeader`（无新请求头时的继承）。
 * 线格式视图就是 `state.turns`，因此无关事件不会产生新对象、不触发客户端重渲染。
 */
export const turnStatsProjectionDefinition = {
  key: TURN_STATS_KEY,
  stateVersion: TURN_STATS_VERSION,
  stateSchema,
  init: initState,
  apply: applyTurnStats,
  wire: {
    viewSchema,
    view: (state) => state.turns,
    summary: false,
  },
};

/**
 * 宿主插件入口：把 `turnStats` 投影登记进投影注册表。
 * 登记的释放归本插件 fiber；插件停用即移除该投影。
 */
export const inject = ["sessionProjections"];

export async function apply(ctx) {
  await ctx.sessionProjections.register(turnStatsProjectionDefinition);
}

export { SETTINGS_NAMESPACE, TURN_STATS_KEY, PRESET_PRICES, name, initState as __initTurnStatsState, applyTurnStats as __applyTurnStats };
