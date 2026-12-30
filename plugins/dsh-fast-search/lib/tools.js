/**
 * find_files 工具定义。
 *
 * 描述的第一句必须说清能力边界：这是"按 glob + 修改时间 + 可选内容模式"找文件的工具，
 * 也是 pwsh `Get-ChildItem -Recurse` / `Select-String` 的快速替代——内置 grep/glob 没有
 * 时间过滤，模型过去只能退回 PowerShell 全量枚举（cz 仓库 78 万文件，一次要 10 分钟）。
 *
 * 参数 schema 手写成标准 JSON Schema（不导入任何 `@deepseek-ai/*` 包）。
 * maxResults 的 maximum 直接注入配置上限：模型必须能从 schema 看出上限，而不是越界后被钳制
 * 才知道（2026-12-30 的教训）。
 *
 * @module dsh-fast-search/tools
 */

/**
 * 按归一化配置生成工具定义。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @returns {readonly any[]} 工具定义数组。
 */
export function toolsFor(config) {
  return [
    {
      name: "find_files",
      description:
        "Find files under a directory by glob, modification time and optional content pattern — the fast replacement " +
        "for pwsh Get-ChildItem -Recurse / Select-String on large trees. " +
        "Skips node_modules, .git, dist, build and other default excludes, filters with modifiedAfter / modifiedBefore " +
        "(ISO date/time or relative like \"-20m\", \"-7d\"), and with pattern returns matching lines with line numbers. " +
        "Returns paths relative to the searched directory, newest first. Read-only, with its own time budget: a slow " +
        "search returns partial results instead of hanging.",
      isConcurrencySafe: true,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Directory to search. Defaults to the session workspace; a relative path resolves against it.",
          },
          include: {
            type: "array",
            items: { type: "string" },
            description:
              "Glob patterns for files to include, e.g. [\"*.md\", \"*.json\"]. A pattern without \"/\" matches the " +
              "basename at any depth; with \"/\" it is anchored at the search root. Omit to include every file.",
          },
          exclude: {
            type: "array",
            items: { type: "string" },
            description:
              "Extra glob patterns to exclude (same syntax as include). The defaults already skip node_modules, .git, " +
              "dist, build, out, coverage, .next, target, .venv, __pycache__ and .cache.",
          },
          modifiedAfter: {
            type: "string",
            description:
              "Only files modified at or after this time: ISO date/time (\"2026-12-27\", \"2026-12-27T10:00:00+08:00\") " +
              "or relative (\"-20m\", \"-2h\", \"-7d\", \"-2w\"). A bare date means local midnight.",
          },
          modifiedBefore: {
            type: "string",
            description: "Only files modified at or before this time; same formats as modifiedAfter.",
          },
          pattern: {
            type: "string",
            description:
              "Optional content search over the matching files: a regular expression by default (literal with " +
              "literal=true). Returns matching lines with line numbers, grouped by file.",
          },
          literal: {
            type: "boolean",
            description: "Treat pattern as a literal string instead of a regular expression. Default false.",
          },
          ignoreCase: {
            type: "boolean",
            description: "Case-insensitive content matching. Default false.",
          },
          maxResults: {
            type: "integer",
            minimum: 1,
            maximum: config.maxResults,
            description:
              `Maximum files (no pattern) or matching lines (with pattern) to return. Default ${config.maxResults}, ` +
              `allowed 1–${config.maxResults}; values outside the range are clamped to the nearest bound (not an error).`,
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
  ];
}
