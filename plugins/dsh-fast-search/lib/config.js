/**
 * 配置归一化。
 *
 * 插件的 config 来自 profile patch 的 insert 行，可能缺字段、传错类型。这里做的是
 * **保守收口**而不是抛异常：插件加载失败会让 find_files 工具直接消失，比"配置写错了
 * 但插件还在跑"更糟。
 *
 * 本包不导出 Cordis `Config`（schemastery）——手写 plain schema 曾导致冷启动崩溃
 * （见 2026-11-06 的 dsh-resume 事故），所以校验全部放在运行时。
 *
 * @module dsh-fast-search/config
 */

/**
 * 默认排除的目录/文件名（任意层级，按 basename 匹配）。
 *
 * 这一份清单是本插件"快"的主要来源：像 cz 这种 78 万文件的仓库，99.9% 的文件都在
 * node_modules 里；不排除它们，ripgrep 也要扫很久。用户可以用 exclude 参数追加，
 * 或在 profile 里用 defaultExcludes 整体替换。
 */
export const DEFAULT_EXCLUDES = Object.freeze([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  ".bzr",
  ".jj",
  ".sl",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  "target",
  ".venv",
  "__pycache__",
  ".cache",
]);

/** 缺省配置。所有键都在这里有一份唯一真源。 */
export const DEFAULTS = Object.freeze({
  /** 一次最多返回多少个文件（无 pattern）或命中行（有 pattern）。 */
  maxResults: 100,
  /** 单次检索的总时间预算（毫秒）。到点返回已得的部分结果并注明。 */
  timeoutMs: 20_000,
  /** 默认排除的目录/文件名。 */
  defaultExcludes: DEFAULT_EXCLUDES,
  /** 内容检索时单个文件的最大字节数（超过就跳过，避免把巨型日志整个读进内存）。 */
  maxContentFileBytes: 5 * 1024 * 1024,
  /** 每行命中预览的最大字符数。 */
  maxLineChars: 240,
  /** 显式指定 rg.exe 路径（留空 = 自动找 DSH 自带的那一个；找不到就退回纯 Node 遍历）。 */
  rgPath: "",
});

/** 每个数值字段的合法区间；越界按最近的边界收口，而不是报错。 */
const RANGES = Object.freeze({
  maxResults: [1, 500],
  timeoutMs: [1_000, 120_000],
  maxContentFileBytes: [64 * 1024, 64 * 1024 * 1024],
  maxLineChars: [80, 2_000],
});

/**
 * 把一个原始配置对象收口成完整、类型正确的配置。
 * @param {unknown} raw profile patch 传进来的 config。
 * @returns {typeof DEFAULTS} 归一化后的配置（冻结）。
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === "object" ? raw : {};
  /** @type {any} */
  const out = { ...DEFAULTS, defaultExcludes: [...DEFAULTS.defaultExcludes] };

  for (const key of Object.keys(RANGES)) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      const [min, max] = RANGES[key];
      out[key] = Math.trunc(Math.min(max, Math.max(min, value)));
    }
  }
  if (Array.isArray(source.defaultExcludes)) {
    const list = source.defaultExcludes
      .filter((item) => typeof item === "string" && item.trim() !== "")
      .map((item) => item.trim());
    out.defaultExcludes = [...new Set(list)];
  }
  if (typeof source.rgPath === "string" && source.rgPath.trim() !== "") {
    out.rgPath = source.rgPath.trim();
  }
  return Object.freeze(out);
}
