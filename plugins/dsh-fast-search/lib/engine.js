/**
 * 检索引擎：枚举候选 → 按修改时间过滤 → 可选内容匹配。
 *
 * 顺序很关键：
 *  1. 枚举：ripgrep `--files` 带 include/exclude，或纯 Node 遍历（回退）。默认排除
 *     node_modules/.git/dist/... —— 这是"快"的来源。
 *  2. 过滤：对候选逐个 `stat`，按 modifiedAfter/modifiedBefore 过滤并按 mtime 倒序。
 *  3. 内容：有 pattern 时，只对过滤后的文件列表跑 `rg --json`（分块传参），命中行数到
 *     maxResults 即停；没有 ripgrep 时用 Node 逐行正则。
 *
 * 全程受一个时间预算约束：到点返回已得的部分结果并标 timedOut，不挂死、不拖住会话。
 *
 * @module dsh-fast-search/engine
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { resolveRgPath, runRg } from "./rg.js";
import { walkFiles } from "./walk.js";

/** 候选枚举的硬上限：再大就说明过滤条件写得太宽，提前收口并提示。 */
export const MAX_CANDIDATES = 200_000;

/** stat 并发度：Windows 上 48 个并发足够把磁盘打满，又不会耗尽句柄。 */
const STAT_CONCURRENCY = 48;

/** 每次传给 rg 的文件数 / 总字符数上限（Windows 命令行上限约 32k 字符）。 */
const RG_CHUNK_FILES = 150;
const RG_CHUNK_CHARS = 12_000;

/**
 * 把正则元字符转义，供 literal 模式在 Node 回退路径里构造正则。
 * @param {string} text 字面文本。
 * @returns {string} 转义后的正则源码。
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 把命中行规整成单行预览：压缩空白、去首尾、按 maxLineChars 截断。
 * @param {string} text 原始行文本。
 * @param {number} maxChars 最大字符数。
 * @returns {string} 预览文本。
 */
export function previewLine(text, maxChars) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * 并发地对候选文件做 stat 并按 mtime 过滤。
 * @param {string[]} candidates 候选文件绝对路径。
 * @param {object} input 解析后的输入（含 root / modifiedAfterMs / modifiedBeforeMs）。
 * @param {number} deadline 时间预算截止时刻（毫秒）。
 * @param {AbortSignal | undefined} signal 取消信号。
 * @returns {Promise<{entries: {abs: string, rel: string, mtimeMs: number, size: number}[], timedOut: boolean, aborted: boolean}>} 过滤结果。
 */
async function statAndFilter(candidates, input, deadline, signal) {
  const entries = [];
  let cursor = 0;
  let timedOut = false;
  let aborted = false;

  const worker = async () => {
    while (true) {
      if (aborted || timedOut) return;
      if (signal !== undefined && signal !== null && signal.aborted) {
        aborted = true;
        return;
      }
      if (Date.now() > deadline) {
        timedOut = true;
        return;
      }
      const index = cursor;
      cursor += 1;
      if (index >= candidates.length) return;
      const absolute = candidates[index];
      let info;
      try {
        info = await stat(absolute);
      } catch {
        continue; // 文件在枚举后被删 / 无权限：跳过
      }
      if (!info.isFile()) continue;
      if (input.modifiedAfterMs !== undefined && info.mtimeMs < input.modifiedAfterMs) continue;
      if (input.modifiedBeforeMs !== undefined && info.mtimeMs > input.modifiedBeforeMs) continue;
      entries.push({
        abs: absolute,
        rel: path.relative(input.root, absolute) || path.basename(absolute),
        mtimeMs: info.mtimeMs,
        size: info.size,
      });
    }
  };

  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, Math.max(1, candidates.length)) }, worker));
  return { entries, timedOut, aborted };
}

/**
 * 把文件列表切成适合放进命令行参数的块。
 * @param {{abs: string}[]} entries 已按 mtime 倒序的文件。
 * @returns {{abs: string}[][]} 分块。
 */
function chunkEntries(entries) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const entry of entries) {
    const length = entry.abs.length + 3;
    if (current.length > 0 && (current.length >= RG_CHUNK_FILES || chars + length > RG_CHUNK_CHARS)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(entry);
    chars += length;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * 用 ripgrep 在给定文件列表里做内容匹配（按 mtime 倒序，命中到上限即停）。
 * @param {string} rgPath rg 可执行文件。
 * @param {{abs: string, rel: string, mtimeMs: number}[]} entries 候选文件。
 * @param {object} input 解析后的输入。
 * @param {object} state 跨调用共享的状态（matches / truncated / timedOut / aborted）。
 * @param {number} deadline 时间预算截止时刻。
 * @param {AbortSignal | undefined} signal 取消信号。
 * @returns {Promise<void>} 结果写入 state。
 */
async function contentWithRg(rgPath, entries, input, state, deadline, signal) {
  // -j1：单线程按参数顺序搜索文件。默认多线程下命中顺序不确定，"最新的在前"与
  // "命中到上限即停"都会变成随机取样；候选文件已经按 mtime 倒序排好，单线程才能保证
  // 先看到最新的文件。
  const baseArgs = ["--no-config", "--no-messages", "--no-ignore", "--hidden", "--json", "-j1"];
  if (input.literal) baseArgs.push("-F");
  if (input.ignoreCase) baseArgs.push("-i");

  for (const chunk of chunkEntries(entries)) {
    if (state.aborted || state.timedOut || state.matches.length >= input.maxResults) break;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      state.timedOut = true;
      break;
    }
    const argv = [...baseArgs, "-e", input.pattern, "--", ...chunk.map((entry) => entry.abs)];
    const byAbs = new Map(chunk.map((entry) => [path.resolve(entry.abs), entry]));
    const run = await runRg(rgPath, argv, {
      cwd: input.root,
      timeoutMs: remaining,
      signal,
      onLine: (line) => {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          return true; // 非 JSON 行（异常输出）忽略
        }
        if (record?.type !== "match") return true;
        const data = record.data ?? {};
        const fileText = data.path?.text;
        if (typeof fileText !== "string") return true;
        const absolute = path.resolve(input.root, fileText);
        const entry = byAbs.get(absolute);
        const rel = entry?.rel ?? path.relative(input.root, absolute);
        const mtimeMs = entry?.mtimeMs ?? 0;
        state.matches.push({
          rel,
          abs: absolute,
          mtimeMs,
          line: Number(data.line_number ?? 0),
          text: previewLine(data.lines?.text ?? "", input.maxLineChars ?? 240),
        });
        if (state.matches.length >= input.maxResults) {
          state.truncated = true;
          return false;
        }
        return true;
      },
    });
    if (run.timedOut) state.timedOut = true;
    if (run.aborted) state.aborted = true;
    if (run.error !== undefined && run.code === null && state.matches.length === 0) {
      // rg 起不来（路径失效等）：交给调用方退回 Node 内容匹配。
      state.rgFailed = run.error;
      return;
    }
  }
}

/**
 * 纯 Node 内容匹配（ripgrep 不可用时的回退）。
 * @param {{abs: string, rel: string, mtimeMs: number, size: number}[]} entries 候选文件。
 * @param {object} input 解析后的输入。
 * @param {object} state 共享状态。
 * @param {number} deadline 时间预算截止时刻。
 * @param {AbortSignal | undefined} signal 取消信号。
 * @returns {Promise<void>} 结果写入 state。
 */
async function contentWithNode(entries, input, state, deadline, signal) {
  const flags = input.ignoreCase ? "i" : "";
  const matcher = input.literal
    ? new RegExp(escapeRegExp(input.pattern), flags)
    : new RegExp(input.pattern, flags);

  for (const entry of entries) {
    if (state.aborted || state.timedOut || state.matches.length >= input.maxResults) break;
    if (signal !== undefined && signal !== null && signal.aborted) {
      state.aborted = true;
      break;
    }
    if (Date.now() > deadline) {
      state.timedOut = true;
      break;
    }
    if (entry.size > input.maxContentFileBytes) continue;
    let text;
    try {
      text = await readFile(entry.abs, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue; // 二进制文件跳过
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!matcher.test(lines[index])) continue;
      state.matches.push({
        rel: entry.rel,
        abs: entry.abs,
        mtimeMs: entry.mtimeMs,
        line: index + 1,
        text: previewLine(lines[index], input.maxLineChars ?? 240),
      });
      if (state.matches.length >= input.maxResults) {
        state.truncated = true;
        break;
      }
    }
  }
}

/**
 * 执行一次检索。
 * @param {ReturnType<import("./parse.js").parseArgs>} input 解析后的输入。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @param {{signal?: AbortSignal, now?: number, rgPath?: string | null, allowPath?: boolean}} [options] 选项（测试可注入 rgPath / allowPath）。
 * @returns {Promise<object>} 检索结果（供 format.js 渲染）。
 */
export async function searchFiles(input, config, options = {}) {
  const started = Date.now();
  const deadline = started + input.timeoutMs;
  const signal = options.signal;
  const excludes = [...new Set([...config.defaultExcludes, ...input.exclude])];
  const rgPath = options.rgPath !== undefined
    ? options.rgPath
    : resolveRgPath(config, { allowPath: options.allowPath });

  const state = {
    matches: [],
    truncated: false,
    timedOut: false,
    aborted: false,
    candidateCapHit: false,
    rgFailed: undefined,
  };

  // ── 1. 枚举候选 ──────────────────────────────────────────────────────────
  let candidates = [];
  let backend = rgPath !== null ? "rg" : "node";
  if (rgPath !== null) {
    const argv = ["--no-config", "--files", "--no-ignore", "--hidden", "--no-messages"];
    for (const glob of input.include) argv.push("-g", glob);
    for (const glob of excludes) argv.push("-g", `!${glob}`);
    argv.push("--", input.root);
    const run = await runRg(rgPath, argv, {
      cwd: input.root,
      timeoutMs: Math.max(1, deadline - Date.now()),
      signal,
      maxLines: MAX_CANDIDATES,
    });
    candidates = run.lines
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line) => path.resolve(input.root, line));
    if (run.timedOut) state.timedOut = true;
    if (run.aborted) state.aborted = true;
    if (run.stopped) state.candidateCapHit = true;
    if (run.error !== undefined && candidates.length === 0 && run.code === null) {
      // rg 起不来：退回 Node 遍历。
      backend = "node";
      const walk = await walkFiles(input.root, {
        include: input.include,
        excludes,
        deadline,
        signal,
        maxFiles: MAX_CANDIDATES,
      });
      candidates = walk.files;
      if (walk.timedOut) state.timedOut = true;
      if (walk.aborted) state.aborted = true;
      if (walk.truncated) state.candidateCapHit = true;
    }
  } else {
    const walk = await walkFiles(input.root, {
      include: input.include,
      excludes,
      deadline,
      signal,
      maxFiles: MAX_CANDIDATES,
    });
    candidates = walk.files;
    if (walk.timedOut) state.timedOut = true;
    if (walk.aborted) state.aborted = true;
    if (walk.truncated) state.candidateCapHit = true;
  }

  // ── 2. stat + mtime 过滤 ────────────────────────────────────────────────
  const filtered = await statAndFilter(candidates, input, deadline, signal);
  if (filtered.timedOut) state.timedOut = true;
  if (filtered.aborted) state.aborted = true;
  const entries = filtered.entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));

  const result = {
    root: input.root,
    include: input.include,
    exclude: excludes,
    modifiedAfterText: input.modifiedAfterText,
    modifiedBeforeText: input.modifiedBeforeText,
    pattern: input.pattern,
    literal: input.literal,
    ignoreCase: input.ignoreCase,
    maxResults: input.maxResults,
    timeoutMs: input.timeoutMs,
    maxLineChars: config.maxLineChars,
    backend,
    candidates: candidates.length,
    eligible: entries.length,
    files: [],
    matches: [],
    matchedFileCount: 0,
    truncated: state.truncated,
    timedOut: state.timedOut,
    aborted: state.aborted,
    candidateCapHit: state.candidateCapHit,
    elapsedMs: 0,
  };

  // ── 3. 无 pattern：直接返回文件页 ─────────────────────────────────────────
  if (input.pattern === undefined) {
    result.files = entries.slice(0, input.maxResults).map((entry) => ({
      rel: entry.rel,
      mtimeMs: entry.mtimeMs,
      size: entry.size,
    }));
    result.truncated = state.truncated || entries.length > result.files.length;
    result.elapsedMs = Date.now() - started;
    return result;
  }

  // ── 4. 有 pattern：内容匹配 ───────────────────────────────────────────────
  if (backend === "rg" && rgPath !== null) {
    await contentWithRg(rgPath, entries, input, state, deadline, signal);
    if (state.rgFailed !== undefined && state.matches.length === 0) {
      backend = "node";
      state.matches = [];
      state.truncated = false;
      await contentWithNode(entries, input, state, deadline, signal);
    }
  } else {
    await contentWithNode(entries, input, state, deadline, signal);
  }

  result.backend = backend;
  result.matches = state.matches.sort(
    (a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel) || a.line - b.line,
  );
  result.matchedFileCount = new Set(result.matches.map((match) => match.rel)).size;
  result.truncated = state.truncated;
  result.timedOut = state.timedOut;
  result.aborted = state.aborted;
  result.elapsedMs = Date.now() - started;
  return result;
}
