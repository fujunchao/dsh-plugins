/**
 * 跨区检索：按内容找会话。
 *
 * 作用域是**本插件和官方工具唯一的行为差异**，所以它是显式参数而不是默认能力：
 * 不传 `scope` 时只看调用方工作区；跨项目必须写 `scope: "all"`——这样对话记录里
 * 每一次跨区都留得下痕迹，模型不会不声不响地把别的项目拉进上下文。
 *
 * 引擎选择（DSH 0.4.0-rc.1 起）：优先走新的 `ctx.sessionSearch`（折叠后子串 +
 * trigram/CJK 倒排，中文两字词可命中、带排名）；它不可用或失败时退回旧的
 * `ctx.sessionQuery.searchSessions`（FTS5 unicode61 分词，中文两字词召回极低）。
 * 输出首行会写明这次用的是哪个引擎，避免模型把旧 FTS 的零命中当成“真的没有”。
 *
 * 命中行自带步号，于是“搜到”到“读到”只差一次 `session_read`。
 *
 * @module dsh-session-lens/find
 */

import { CODES, LensError, clampedInt } from "./errors.js";
import { resolveCaller, sessionRef } from "./caller.js";
import { readTitles } from "./projects.js";
import { stepOfSeq, stepStartSeqs, stepLabel } from "./steps.js";
import { formatTime } from "./render.js";
import { redactSecrets } from "./redact.js";

/** 引擎标签：写进结果首行，让模型知道这次命中的匹配语义。 */
const ENGINE_INDEX = "会话搜索索引（子串匹配，CJK 安全）";
const ENGINE_FTS = "旧 FTS5 分词（中文两字词召回低）";

/**
 * 构造 `searchSessions` 的会话过滤器。
 * @param {"workspace" | "all"} scope 作用域。
 * @param {string | undefined} callerCwd 调用方 cwd。
 * @returns {readonly any[]} 会话过滤器数组。
 */
export function scopeFilters(scope, callerCwd) {
  if (scope === "all") return [];
  return [{ kind: "cwd", values: [callerCwd] }];
}

/**
 * 检索期间需要丢弃的记录：调用方自己，以及（默认）子会话。
 * @param {readonly {header: any}[]} records 命中记录。
 * @param {{callerId: string, includeSubagents: boolean}} options 过滤选项。
 * @returns {any[]} 保留的记录。
 */
export function keepRecords(records, options) {
  return records.filter((record) => {
    const header = record?.header;
    if (header?.id === options.callerId) return false;
    if (!options.includeSubagents && header?.origin === "subagent") return false;
    return true;
  });
}

/**
 * 渲染一条命中。
 * @param {number} index 从 1 开始的序号。
 * @param {any} hit 归一化后的命中（`header` / `bestMatch` / 可选 `title`）。
 * @param {{title: string, step: number | undefined}} extra 补充信息。
 * @returns {string} 三行文本：序号与标题、定位行、摘录。
 */
export function renderHit(index, hit, extra) {
  const header = hit.header;
  const title = extra.title === "" ? "(无标题)" : extra.title;
  const where = header.cwd ?? "(no cwd)";
  const location = extra.step === undefined ? "?" : stepLabel(extra.step);
  const snippet = String(hit.bestMatch?.snippet ?? "").replace(/\s+/g, " ").trim();
  return [
    `${index}. ${title} · ${where}`,
    `   ${header.id} · ${location} · ${formatTime(header.createdAt)} · ref=${sessionRef(header.id)}`,
    `   "${snippet}"`,
  ].join("\n");
}

/**
 * 把新索引（`ctx.sessionSearch`）的命中统一成旧路径的形状，后续渲染与步号映射共用一套逻辑。
 * @param {any} hit `SessionSearchSessionHit`。
 * @returns {{header: any, bestMatch: any, title: string}} 归一化命中。
 */
function normalizeIndexHit(hit) {
  return {
    header: { id: hit.sessionId, cwd: hit.cwd, createdAt: hit.createdAt },
    bestMatch: { seq: hit.match?.seq ?? null, snippet: hit.match?.snippet ?? "" },
    title: hit.title ?? "",
  };
}

/**
 * 新索引查询：全局或指定工作区；调用方与子会话在服务端过滤。
 * @param {any} service `ctx.sessionSearch` 服务。
 * @param {{query: string, scope: "workspace" | "all", caller: any, includeSubagents: boolean, limit: number, signal: AbortSignal | undefined}} request 查询参数。
 * @returns {Promise<{items: any[], hasMore: boolean, complete: boolean}>} 归一化结果。
 */
async function searchViaIndex(service, request) {
  const capabilities = service.capabilities?.() ?? {};
  const maxLimit =
    Number.isInteger(capabilities.maxLimit) && capabilities.maxLimit > 0 ? capabilities.maxLimit : request.limit;
  const result = await service.search(
    {
      query: request.query,
      scope:
        request.scope === "all"
          ? { kind: "global" }
          : { kind: "workspace", paths: [request.caller.cwd] },
      excludeSessionIds: [request.caller.id],
      // `SessionOrigin` 只有 subagent / side / rewind；null 表示普通顶层会话。
      // 默认只排除 subagent，与旧路径 keepRecords 的口径一致。
      origins: request.includeSubagents ? undefined : [null, "side", "rewind"],
      limit: Math.min(request.limit, maxLimit),
    },
    { signal: request.signal },
  );
  return {
    items: (result.items ?? []).map(normalizeIndexHit),
    hasMore: result.hasMore === true,
    complete: result.complete !== false,
  };
}

/**
 * 旧 FTS5 查询（回退路径）。
 * @param {any} ctx 插件上下文。
 * @param {{query: string, scope: "workspace" | "all", caller: any, limit: number, signal: AbortSignal | undefined}} request 查询参数。
 * @returns {Promise<{items: any[], hasMore: boolean, complete: boolean}>} 旧路径结果。
 */
async function searchViaQuery(ctx, request) {
  const page = await ctx.sessionQuery.searchSessions(
    {
      query: request.query,
      sessionFilters: scopeFilters(request.scope, request.caller.cwd),
      limit: Math.min(request.limit * 4, 100),
    },
    { signal: request.signal },
  );
  return { items: page.items ?? [], hasMore: false, complete: true };
}

/**
 * 把搜索失败包成插件错误（保留后端错误码）。
 * @param {unknown} error 原始错误。
 * @param {string} label 动作名。
 * @returns {LensError} 插件错误。
 */
function wrapSearchError(error, label) {
  const code = typeof error?.code === "string" ? error.code : "SESSION_LENS_SEARCH_FAILED";
  const message = error instanceof Error ? error.message : String(error);
  return new LensError(code, `${label} failed: ${message}`, { cause: error });
}

/**
 * `session_find` 的完整执行。
 * @param {any} ctx 插件上下文。
 * @param {any} config 归一化配置。
 * @param {any} args 模型参数。
 * @param {any} exec 工具执行上下文。
 * @returns {Promise<string>} 工具结果文本。
 */
export async function executeFind(ctx, config, args, exec) {
  const signal = exec?.signal;
  const caller = await resolveCaller(ctx, exec, signal);
  const query = typeof args?.query === "string" ? args.query.trim() : "";
  if (query === "") throw new LensError(CODES.badArgs, "query must be a non-empty string");

  const scope = args?.scope === "all" ? "all" : "workspace";
  if (scope === "workspace" && caller.cwd === undefined) {
    return (
      "调用方会话没有 cwd，所以“当前工作区”这个作用域无意义。" +
      '跨项目检索请显式传 scope: "all"。'
    );
  }
  const includeSubagents = typeof args?.include_subagents === "boolean" ? args.include_subagents : config.includeSubagentsDefault;
  // limit 越界按最近边界钳制而不是报错：模型多要几条不代表调用有错（见 errors.js clampedInt）。
  const requestedLimit = args?.limit;
  const limit = requestedLimit === undefined ? config.maxFindResults : clampedInt(requestedLimit, 1, config.maxFindResults, "limit");
  const limitNote =
    requestedLimit !== undefined && Math.trunc(requestedLimit) !== limit
      ? `（limit ${Math.trunc(requestedLimit)} 超出允许范围 1–${config.maxFindResults}，已按 ${limit} 处理）`
      : "";
  const includeSecrets = args?.include_secrets === true;
  const redacted = config.redactSecrets && !includeSecrets;

  // 新索引优先；不可用或失败时回退旧 FTS5（保留旧宿主/无 provider 部署的可用性）。
  let engine = ENGINE_FTS;
  let page;
  let indexFailure;
  let indexEnabled = false;
  const service = typeof ctx.get === "function" ? ctx.get("sessionSearch") : undefined;
  try {
    indexEnabled = service !== undefined && service !== null && service.capabilities?.().enabled === true;
  } catch {
    indexEnabled = false;
  }
  if (indexEnabled) {
    try {
      page = await searchViaIndex(service, { query, scope, caller, includeSubagents, limit, signal });
      engine = ENGINE_INDEX;
    } catch (error) {
      if (signal?.aborted) throw wrapSearchError(error, "session search");
      indexFailure = error;
    }
  }
  if (page === undefined) {
    try {
      page = await searchViaQuery(ctx, { query, scope, caller, limit, signal });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const indexNote =
        indexFailure === undefined
          ? ""
          : `；新会话搜索索引也不可用（${indexFailure instanceof Error ? indexFailure.message : String(indexFailure)}）`;
      const code = typeof error?.code === "string" ? error.code : "SESSION_LENS_SEARCH_FAILED";
      throw new LensError(
        code,
        `session search failed: ${message}${indexNote}。可改用 session_grep（字面子串）或工作区内的官方 session_search`,
        { cause: error },
      );
    }
  }

  const kept = keepRecords(page.items, { callerId: caller.id, includeSubagents }).slice(0, limit);
  const scopeNote =
    scope === "all"
      ? "scope=all（跨全部项目）"
      : `scope=workspace（仅 ${caller.cwd}）`;
  const subagentNote = includeSubagents ? "包含子会话" : "子会话已排除";
  const engineNote = engine;
  const extraNotes = [];
  if (page.hasMore) extraNotes.push("还有更多命中未展示：缩小查询或调大 limit。");
  if (!page.complete) {
    extraNotes.push("搜索索引只覆盖了部分历史（仍在建立或存在缺口），可能漏掉一些命中；稍后重试或改用 session_grep。");
  }

  if (kept.length === 0) {
    const hints = [
      engine === ENGINE_INDEX
        ? "换个更短的词或去掉引号（子串匹配，不是语义搜索）"
        : '用 session_grep 再搜一次同一个词：它走字面子串匹配，中文两字词也能命中；工作区内也可先用官方 session_search（新索引，CJK 安全）',
      scope === "workspace" ? '跨项目再试一次：加 scope: "all"' : "",
      includeSubagents ? "" : "子代理里可能才有答案：加 include_subagents: true",
    ].filter((hint) => hint !== "");
    const output = [
      `没有命中（${scopeNote} · ${subagentNote} · 引擎：${engineNote}）。可尝试：`,
      ...hints.map((hint) => `- ${hint}`),
      ...extraNotes,
    ].join("\n");
    return limitNote === "" ? output : `${output}\n${limitNote}`;
  }

  const titles =
    engine === ENGINE_INDEX
      ? new Map(kept.map((hit) => [hit.header.id, hit.title ?? ""]))
      : await readTitles(ctx, kept, signal);
  const lines = [`命中 ${kept.length} 个会话（${scopeNote} · ${subagentNote} · 引擎：${engineNote}）`];
  for (const [index, hit] of kept.entries()) {
    lines.push(
      renderHit(index + 1, hit, {
        title: titles.get(hit.header.id) ?? "",
        step: await stepOfHit(ctx, hit),
      }),
    );
  }
  lines.push("");
  lines.push('读正文：session_read(session_id="…", from=<步号>, to=<步号>)');
  for (const note of extraNotes) lines.push(note);
  if (limitNote !== "") lines.push(limitNote);
  const output = lines.join("\n");
  return redacted ? redactSecrets(output) : output;
}

/**
 * 命中事件的步号。拿不到就返回 undefined——定位只是便捷信息，不该让整次检索失败。
 * @param {any} ctx 插件上下文。
 * @param {any} hit 归一化命中。
 * @returns {Promise<number | undefined>} 步号。
 */
async function stepOfHit(ctx, hit) {
  const seq = hit?.bestMatch?.seq;
  if (typeof seq !== "number") return undefined;
  try {
    const records = await ctx.sessionQuery.listEvents(hit.header.id);
    return stepOfSeq(stepStartSeqs(records), seq);
  } catch {
    return undefined;
  }
}
