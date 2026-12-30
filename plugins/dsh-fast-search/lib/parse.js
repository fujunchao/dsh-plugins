/**
 * 参数解析与校验。
 *
 * 模型给的参数是不可信输入：时间格式、大小、glob 列表、正则、maxResults 都在这里收口，
 * 错误信息要能直接告诉模型怎么改（例如 "Set literal=true ..."）。
 *
 * @module dsh-fast-search/parse
 */

import { statSync } from "node:fs";
import path from "node:path";

import { normalizeGlob } from "./glob.js";

const RELATIVE = /^-\s*(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/i;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const UNIT_MS = Object.freeze({
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
});

const SIZE_TEXT = /^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb|t|tb)?$/i;
const SIZE_UNIT = Object.freeze({
  b: 1,
  k: 1024,
  kb: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
});

/**
 * 把时间参数解析成毫秒时间戳。
 *
 * 接受三种写法：
 *  - 相对时间：`-20m`、`-2h`、`-7d`、`-30s`、`-2w`（相对当前时刻往前推）；
 *  - 纯日期：`2026-12-27`（按**本地时间**当天 0 点，和 PowerShell 的 `Get-Date '2026-12-27'` 一致）；
 *  - 完整 ISO 时间：`2026-12-27T10:00:00+08:00`（交给 Date.parse）。
 *
 * @param {unknown} value 模型传的原始值。
 * @param {string} field 字段名（用于报错）。
 * @param {number} [now] 当前时刻（毫秒），测试可注入。
 * @returns {number} 毫秒时间戳。
 */
export function parseWhen(value, field, now = Date.now()) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  const text = value.trim();
  if (text.toLowerCase() === "now") return now;

  const relative = RELATIVE.exec(text);
  if (relative !== null) {
    const amount = Number(relative[1]);
    if (!Number.isFinite(amount)) throw new Error(`${field} is not a valid relative time: ${text}`);
    return now - Math.round(amount * UNIT_MS[relative[2].toLowerCase()]);
  }

  const dateOnly = DATE_ONLY.exec(text);
  if (dateOnly !== null) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const ms = new Date(year, month - 1, day).getTime();
    const check = new Date(ms);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
      throw new Error(`${field} is not a valid date: ${text}`);
    }
    return ms;
  }

  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) {
    throw new Error(
      `${field} is not a valid time: ${text} (use an ISO date/time like "2026-12-27" or a relative value like "-20m", "-2h", "-7d")`,
    );
  }
  return ms;
}

/**
 * 把大小参数解析成字节数。
 *
 * 接受字节数（数字）或带单位的字符串：`500kb`、`10mb`、`1gb`、`2t`（也接受 `k`/`m`/`g` 简写，
 * 不带单位按字节算）。单位按 1024 进制。
 *
 * @param {unknown} value 模型传的原始值。
 * @param {string} field 字段名（用于报错）。
 * @returns {number} 字节数（非负整数）。
 */
export function parseSize(value, field) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === "string") {
    const match = SIZE_TEXT.exec(value.trim());
    if (match !== null) {
      const amount = Number(match[1]);
      const unit = (match[2] ?? "b").toLowerCase();
      return Math.round(amount * SIZE_UNIT[unit]);
    }
  }
  throw new Error(`${field} must be a size like "500kb", "10mb", "1gb" (or a non-negative byte count)`);
}

/**
 * 解析 glob 列表参数：接受字符串或字符串数组，去掉空项。
 * @param {unknown} value 原始值。
 * @param {string} field 字段名。
 * @returns {string[]} 规整后的 glob 列表。
 */
function parseGlobList(value, field) {
  if (value === undefined || value === null) return [];
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (list === null) throw new Error(`${field} must be an array of glob strings`);
  const out = [];
  for (const item of list) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`${field} entries must be non-empty glob strings`);
    }
    out.push(normalizeGlob(item.trim()));
  }
  return out;
}

/**
 * 解析目录参数：`path` 单个、`paths` 多个，合并去重并校验存在性。
 * @param {unknown} rawPath 单个目录参数。
 * @param {unknown} rawPaths 多个目录参数。
 * @param {string} cwd 调用方会话的工作目录（相对路径的基准）。
 * @returns {string[]} 绝对目录列表（至少一个）。
 */
function parseRoots(rawPath, rawPaths, cwd) {
  const values = [];
  const push = (value, field) => {
    if (value === undefined || value === null) return;
    const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
    if (list === null) throw new Error(`${field} must be a directory path or an array of directory paths`);
    for (const item of list) {
      if (typeof item !== "string" || item.trim() === "") {
        throw new Error(`${field} entries must be non-empty directory paths`);
      }
      values.push(item.trim());
    }
  };
  // 给了 path 或 paths 就只搜它们；两者都没给才回落到会话工作目录。
  // （只给 paths 时不再自动把 cwd 也算进去——否则模型传两个目录会莫名多搜一个根，
  // 而且与 cwd 重叠时会产生重复结果。）
  push(rawPath, "path");
  const hasPaths = rawPaths !== undefined && rawPaths !== null
    && (Array.isArray(rawPaths) ? rawPaths.length > 0 : true);
  if ((rawPath === undefined || rawPath === null) && !hasPaths) values.push(".");
  push(rawPaths, "paths");

  const roots = [];
  for (const value of values) {
    const resolved = path.resolve(cwd, value);
    let info;
    try {
      info = statSync(resolved);
    } catch {
      throw new Error(`path does not exist: ${resolved}`);
    }
    if (!info.isDirectory()) throw new Error(`path is not a directory: ${resolved}`);
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

/**
 * 把工具参数解析成检索输入。
 * @param {unknown} raw 模型传的参数对象。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @param {string} cwd 调用方会话的工作目录（path 缺省时的搜索根）。
 * @param {number} [now] 当前时刻（毫秒），测试可注入。
 * @returns {{roots: string[], include: string[], exclude: string[], modifiedAfterMs: number | undefined, modifiedBeforeMs: number | undefined, modifiedAfterText: string | undefined, modifiedBeforeText: string | undefined, pattern: string | undefined, literal: boolean, ignoreCase: boolean, pathPattern: string | undefined, minSize: number | undefined, maxSize: number | undefined, minSizeText: string | undefined, maxSizeText: string | undefined, useDefaultExcludes: boolean, maxResults: number, timeoutMs: number, maxContentFileBytes: number, maxLineChars: number}} 检索输入。
 */
export function parseArgs(raw, config, cwd, now = Date.now()) {
  const args = raw !== null && typeof raw === "object" ? raw : {};

  const input = {
    roots: parseRoots(args.path, args.paths, cwd),
    include: parseGlobList(args.include, "include"),
    exclude: parseGlobList(args.exclude, "exclude"),
    modifiedAfterMs: undefined,
    modifiedBeforeMs: undefined,
    modifiedAfterText: undefined,
    modifiedBeforeText: undefined,
    pattern: undefined,
    literal: false,
    ignoreCase: false,
    pathPattern: undefined,
    minSize: undefined,
    maxSize: undefined,
    minSizeText: undefined,
    maxSizeText: undefined,
    useDefaultExcludes: true,
    maxResults: config.maxResults,
    timeoutMs: config.timeoutMs,
    maxContentFileBytes: config.maxContentFileBytes,
    maxLineChars: config.maxLineChars,
  };

  if (args.modifiedAfter !== undefined && args.modifiedAfter !== null) {
    input.modifiedAfterMs = parseWhen(args.modifiedAfter, "modifiedAfter", now);
    input.modifiedAfterText = String(args.modifiedAfter).trim();
  }
  if (args.modifiedBefore !== undefined && args.modifiedBefore !== null) {
    input.modifiedBeforeMs = parseWhen(args.modifiedBefore, "modifiedBefore", now);
    input.modifiedBeforeText = String(args.modifiedBefore).trim();
  }
  if (input.modifiedAfterMs !== undefined && input.modifiedBeforeMs !== undefined
    && input.modifiedAfterMs > input.modifiedBeforeMs) {
    throw new Error("modifiedAfter is later than modifiedBefore; swap them or widen the range");
  }

  if (args.minSize !== undefined && args.minSize !== null && args.minSize !== "") {
    input.minSize = parseSize(args.minSize, "minSize");
    input.minSizeText = String(args.minSize).trim();
  }
  if (args.maxSize !== undefined && args.maxSize !== null && args.maxSize !== "") {
    input.maxSize = parseSize(args.maxSize, "maxSize");
    input.maxSizeText = String(args.maxSize).trim();
  }
  if (input.minSize !== undefined && input.maxSize !== undefined && input.minSize > input.maxSize) {
    throw new Error("minSize is larger than maxSize; swap them or widen the range");
  }

  if (typeof args.useDefaultExcludes === "boolean") input.useDefaultExcludes = args.useDefaultExcludes;
  if (typeof args.literal === "boolean") input.literal = args.literal;
  if (typeof args.ignoreCase === "boolean") input.ignoreCase = args.ignoreCase;

  if (args.pattern !== undefined && args.pattern !== null) {
    if (typeof args.pattern !== "string" || args.pattern === "") {
      throw new Error("pattern must be a non-empty string when given");
    }
    input.pattern = args.pattern;
    if (!input.literal) {
      try {
        // 只做合法性校验；真正的匹配在 ripgrep 或 Node 回退里执行。
        new RegExp(input.pattern, input.ignoreCase ? "i" : "");
      } catch (error) {
        throw new Error(
          `pattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}. Set literal=true to search for the text as-is.`,
        );
      }
    }
  }

  if (args.pathPattern !== undefined && args.pathPattern !== null) {
    if (typeof args.pathPattern !== "string" || args.pathPattern.trim() === "") {
      throw new Error("pathPattern must be a non-empty string when given");
    }
    input.pathPattern = args.pathPattern;
    try {
      new RegExp(input.pathPattern, input.ignoreCase ? "i" : "");
    } catch (error) {
      throw new Error(
        `pathPattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (typeof args.maxResults === "number" && Number.isFinite(args.maxResults)) {
    input.maxResults = Math.min(config.maxResults, Math.max(1, Math.trunc(args.maxResults)));
  }

  return input;
}
