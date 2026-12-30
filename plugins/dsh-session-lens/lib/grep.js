/**
 * 字面检索：按内容找事件（子串匹配，不是分词匹配）。
 *
 * 为什么还需要它：DSH 0.4.0-rc.1 起官方 `session_search` / `session_event_search`
 * 与 `session_find` 的新索引都换成了折叠子串（CJK 安全），但官方索引默认**不索引
 * 工具结果**、不提供事件类型/表层过滤，也搜不到调用方会话自身；旧 `session_query`
 * 的 FTS5 回退路径则仍受 `unicode61` 分词之困——实测 `客户` 在全库 4150 条文档里
 * 只召回 1 条（0.02%）、`产品` 473→16、`报价` 33→4、`数量` 986→241。中文本来就
 * 没有空格分词，旧 FTS 在这里等于失灵。
 *
 * 本工具走 `ctx.sessionQuery.filterEvents` 的 `text` 子句：它把查询编译成
 * `new RegExp(pattern, "iu")` 做**真正的子串匹配**，中文、标点、任意两字词都对。
 * 代价是每次要把会话日志解码一遍（实测约 340ms/会话），所以跨会话检索必须
 * 有**明确的扫描预算**，并把「扫了几个、还剩几个没扫」如实报出来，而不是假装全量。
 *
 * @module dsh-session-lens/grep
 */

import { CODES, LensError, clampedInt } from "./errors.js";
import { parseSessionId, resolveCaller, sessionRef } from "./caller.js";
import { stepOfSeq, stepStartSeqs, stepLabel } from "./steps.js";
import { collapse, formatTime } from "./render.js";
import { redactSecrets } from "./redact.js";
import { readTitles } from "./projects.js";

/** 合法的检索范围。`session` 只搜一个会话，其余按最近会话往前扫。 */
export const GREP_SCOPES = Object.freeze(["session", "workspace", "all"]);

/** 跨会话模式下，单个会话最多展示几条命中（避免一个大会话刷屏）。 */
const PER_SESSION_PREVIEW = 3;

/** 摘要长度（字符）。 */
const SNIPPET_CHARS = 200;

/**
 * 构造 `filterEvents` 的过滤子句。
 * @param {string} query 已 trim 的字面查询。
 * @param {any} args 模型参数。
 * @returns {any[]} 过滤子句数组。
 */
export function buildGrepFilters(query, args) {
  /** @type {any[]} */
  const filters = [{ kind: "text", text: query }];
  const types = Array.isArray(args?.type) ? args.type.filter((value) => typeof value === "string" && value !== "") : [];
  if (types.length > 0) filters.push({ kind: "type", values: types });
  const surfaces = Array.isArray(args?.surface)
    ? args.surface.filter((value) => value === "current" || value === "shadowed" || value === "log-only")
    : [];
  if (surfaces.length > 0) filters.push({ kind: "surface", values: surfaces });
  return filters;
}

/**
 * 从一段文本里截出命中附近的摘要。
 *
 * 多词查询在 `filterEvents` 里是「空白灵活」的（会被拼成 `\s+`），但摘要定位
 * 只需要第一个词就够——它必然出现在命中文本里。
 * @param {string} text 事件文本。
 * @param {string} query 字面查询。
 * @returns {string} 单行摘要。
 */
export function snippetOf(text, query) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  if (flat === "") return "";
  const needle = query.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  const at = needle === "" ? -1 : flat.toLowerCase().indexOf(needle);
  if (at < 0) return collapse(flat, SNIPPET_CHARS);
  const lead = Math.floor(SNIPPET_CHARS / 3);
  const start = Math.max(0, at - lead);
  const end = Math.min(flat.length, start + SNIPPET_CHARS);
  const body = flat.slice(start, end);
  return `${start > 0 ? "…" : ""}${body}${end < flat.length ? "…" : ""}`;
}

/**
 * 取一个会话的步起点；失败不致命，只影响定位信息。
 * @param {any} ctx 插件上下文。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<number[]>} 步起点 seq。
 */
async function stepStartsOf(ctx, sessionId) {
  try {
    return stepStartSeqs(await ctx.sessionQuery.listEvents(sessionId));
  } catch {
    return [];
  }
}

/**
 * 限额并发地跑一组任务；单个失败只记录，不拖垮整次检索。
 * @template T, R
 * @param {readonly T[]} items 输入。
 * @param {number} concurrency 并发上限。
 * @param {(item: T) => Promise<R>} task 任务。
 * @returns {Promise<PromiseSettledResult<R>[]>} 与输入同序的结果。
 */
async function settlePool(items, concurrency, task) {
  /** @type {PromiseSettledResult<R>[]} */
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = { status: "fulfilled", value: await task(items[index]) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 单会话检索。
 * @param {any} ctx 插件上下文。
 * @param {any} config 归一化配置。
 * @param {string} targetId 目标会话。
 * @param {any[]} filters 过滤子句。
 * @param {number} limit 最多返回条数。
 * @returns {Promise<{hits: any[], total: number, steps: number[]}>} 命中与统计。
 */
async function grepOneSession(ctx, config, targetId, filters, limit) {
  const documents = await ctx.sessionQuery.filterEvents(targetId, filters);
  const steps = await stepStartsOf(ctx, targetId);
  const hits = documents.slice(0, limit).map((document) => ({
    document,
    step: stepOfSeq(steps, document.seq),
    snippet: snippetOf(document.text, String(filters[0].text)),
  }));
  return { hits, total: documents.length, steps };
}

/**
 * `session_grep` 的完整执行。
 * @param {any} ctx 插件上下文。
 * @param {any} config 归一化配置。
 * @param {any} args 模型参数。
 * @param {any} exec 工具执行上下文。
 * @returns {Promise<string>} 工具结果文本。
 */
export async function executeGrep(ctx, config, args, exec) {
  const signal = exec?.signal;
  const caller = await resolveCaller(ctx, exec, signal);
  const query = typeof args?.query === "string" ? args.query.trim() : "";
  if (query === "") throw new LensError(CODES.badArgs, "query must be a non-empty string");

  const includeSecrets = args?.include_secrets === true;
  const redacted = config.redactSecrets && !includeSecrets;
  // limit 越界按最近边界钳制而不是报错：模型多要几条不代表调用有错（见 errors.js clampedInt）。
  const requestedLimit = args?.limit;
  const limit = requestedLimit === undefined ? config.maxGrepResults : clampedInt(requestedLimit, 1, config.maxGrepResults, "limit");
  const limitNote =
    requestedLimit !== undefined && Math.trunc(requestedLimit) !== limit
      ? `（limit ${Math.trunc(requestedLimit)} 超出允许范围 1–${config.maxGrepResults}，已按 ${limit} 处理）`
      : "";
  const filters = buildGrepFilters(query, args);
  const scope = args?.scope === "all" ? "all" : args?.scope === "workspace" ? "workspace" : "session";

  if (scope === "session") {
    const targetId = args?.session_id === undefined ? caller.id : parseSessionId(args.session_id);
    const { hits, total } = await grepOneSession(ctx, config, targetId, filters, limit);
    if (hits.length === 0) {
      const lines = [
        `字面检索没有命中（会话 ${targetId}，共扫 ${total === 0 ? "0" : total} 条）。`,
        "- 换更短的词，或只留中文/英文的一段连续字符",
        '- 要跨会话找，用 scope: "workspace" 或 scope: "all"',
      ];
      if (limitNote !== "") lines.push(limitNote);
      return lines.join("\n");
    }
    const truncated = total > hits.length;
    const lines = [
      truncated
        ? `字面命中 ${total} 条（会话 ${targetId}，展示前 ${hits.length} 条）`
        : `字面命中 ${hits.length} 条（会话 ${targetId}，共 ${total} 条）`,
    ];
    for (const hit of hits) {
      const { document } = hit;
      lines.push(
        `- ${stepLabel(hit.step)} · seq ${document.seq} · ${document.type} · ${document.surface} · ${formatTime(document.time)}`,
      );
      lines.push(`  "${hit.snippet}"`);
    }
    if (truncated) {
      lines.push(
        `（还有 ${total - hits.length} 条命中未展示：${
          limit >= config.maxGrepResults
            ? `已达单次上限 ${limit}，请缩小 type/surface 过滤或改用更短的词`
            : `调大 limit（上限 ${config.maxGrepResults}）或缩小过滤`
        }）`,
      );
    }
    if (limitNote !== "") lines.push(limitNote);
    lines.push("");
    lines.push(`读上下文：session_read(session_id="${targetId}", mode="surface") 或按步号读`);
    const output = lines.join("\n");
    return redacted ? redactSecrets(output) : output;
  }

  // 跨会话：按最近创建的顺序扫，扫满预算就停，并如实报告覆盖范围。
  if (scope === "workspace" && caller.cwd === undefined) {
    return (
      "调用方会话没有 cwd，所以“当前工作区”这个范围无意义。" +
      '跨项目检索请显式传 scope: "all"。'
    );
  }
  const all = await ctx.sessionQuery.listSessions(signal);
  const inScope = scope === "all" ? all : all.filter((record) => record.header.cwd === caller.cwd);
  const ordered = [...inScope].sort(
    (left, right) => (right.header.createdAt ?? 0) - (left.header.createdAt ?? 0),
  );
  // 跨会话翻页：offset 是跳过的会话数（按最近创建排序），用来继续往更早的会话翻。
  const requestedOffset = args?.offset;
  const offset = requestedOffset === undefined ? 0 : clampedInt(requestedOffset, 0, Number.MAX_SAFE_INTEGER, "offset");
  const offsetNote =
    requestedOffset !== undefined && Math.trunc(requestedOffset) !== offset
      ? `（offset ${Math.trunc(requestedOffset)} 不能为负，已按 ${offset} 处理）`
      : "";
  const totalSessions = ordered.length;
  const start = Math.min(offset, totalSessions);
  const budget = config.maxGrepScanSessions;
  const scanned = ordered.slice(start, start + budget);
  const unscanned = totalSessions - start - scanned.length;

  const results = await settlePool(scanned, 4, async (record) => {
    const documents = await ctx.sessionQuery.filterEvents(record.header.id, filters);
    if (documents.length === 0) return { record, documents };
    const steps = await stepStartsOf(ctx, record.header.id);
    return { record, documents, steps };
  });

  const titles = await readTitles(
    ctx,
    results.filter((entry) => entry.status === "fulfilled").map((entry) => entry.value.record),
    signal,
  );

  /** @type {{record: any, documents: any[], steps: number[]}[]} */
  const matched = [];
  let failed = 0;
  for (const entry of results) {
    if (entry.status === "rejected") {
      failed += 1;
      continue;
    }
    const value = entry.value;
    if (value.documents.length > 0) matched.push({ record: value.record, documents: value.documents, steps: value.steps ?? [] });
  }
  matched.sort(
    (left, right) => (right.record.header.createdAt ?? 0) - (left.record.header.createdAt ?? 0),
  );

  const scopeNote = scope === "all" ? "全部项目" : `工作区 ${caller.cwd}`;
  const coverage =
    totalSessions === 0
      ? "没有可检索的会话"
      : scanned.length === 0
        ? `offset ${offset} 已越过全部 ${totalSessions} 个会话，本次没有可扫的会话`
        : start === 0 && unscanned === 0
          ? `已扫完全部 ${totalSessions} 个会话`
          : unscanned === 0
            ? `扫描第 ${start + 1}–${start + scanned.length} 个 / 共 ${totalSessions} 个会话（已扫到最早）`
            : `扫描第 ${start + 1}–${start + scanned.length} 个 / 共 ${totalSessions} 个会话（还有 ${unscanned} 个更早的未扫）`;
  const nextOffset = start + scanned.length;

  if (matched.length === 0) {
    const hints = [
      "字面匹配，换更短的词或去掉多余空格再试",
      scanned.length === 0 && totalSessions > 0
        ? `offset ${offset} 已越过全部 ${totalSessions} 个会话：把 offset 调小（从 0 开始）`
        : unscanned > 0
          ? `更早的会话还没扫：继续翻页传 offset: ${nextOffset}（本次已扫到第 ${nextOffset} 个）`
          : "",
      scanned.length === 0 ? "" : "也可以用 session_id 精确定位某个会话（scope 保持默认 session）",
      "子代理会话默认不在这里统计，需要时用 session_find 加 include_subagents",
    ].filter((hint) => hint !== "");
    const lines = [`字面检索没有命中（${scopeNote} · ${coverage}）。可尝试：`, ...hints.map((hint) => `- ${hint}`)];
    if (limitNote !== "") lines.push(limitNote);
    if (offsetNote !== "") lines.push(offsetNote);
    return lines.join("\n");
  }

  let shown = 0;
  const lines = [`字面命中 ${matched.length} 个会话（${scopeNote} · ${coverage}）`];
  for (const item of matched) {
    if (shown >= limit) break;
    const title = titles.get(item.record.header.id) ?? "";
    lines.push("");
    lines.push(`${shown + 1}. ${title === "" ? "(无标题)" : title} · ${item.record.header.cwd ?? "(no cwd)"}`);
    lines.push(`   ${item.record.header.id} · ${formatTime(item.record.header.createdAt)} · ref=${sessionRef(item.record.header.id)}`);
    for (const document of item.documents.slice(0, PER_SESSION_PREVIEW)) {
      const step = stepOfSeq(item.steps, document.seq);
      lines.push(
        `   - ${stepLabel(step)} · seq ${document.seq} · ${document.type} · "${snippetOf(document.text, query)}"`,
      );
    }
    if (item.documents.length > PER_SESSION_PREVIEW) {
      lines.push(`   - …另有 ${item.documents.length - PER_SESSION_PREVIEW} 条命中`);
    }
    shown += 1;
  }
  if (matched.length > shown) {
    lines.push(
      `\n（还有 ${matched.length - shown} 个命中会话未展示：${
        limit >= config.maxGrepResults
          ? `已达单次展示上限 ${limit}，可缩小范围，或调大插件配置 maxGrepResults`
          : `调大 limit（上限 ${config.maxGrepResults}）或缩小范围`
      }）`,
    );
  }
  if (unscanned > 0) {
    lines.push(`\n（还有 ${unscanned} 个更早的会话未扫：继续翻页传 offset: ${nextOffset}）`);
  }
  if (failed > 0) lines.push(`\n（有 ${failed} 个会话读取失败，通常是日志损坏或格式不兼容）`);
  if (limitNote !== "") lines.push(`\n${limitNote}`);
  if (offsetNote !== "") lines.push(`\n${offsetNote}`);
  lines.push("");
  lines.push('用 session_read(session_id="…") 读正文。');
  const output = lines.join("\n");
  return redacted ? redactSecrets(output) : output;
}
