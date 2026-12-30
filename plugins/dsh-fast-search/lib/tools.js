/**
 * find_files 工具定义。
 *
 * 描述的第一句必须说清能力边界：这是"按 glob + 修改时间 + 大小 + 路径正则 + 可选内容模式"
 * 找文件的工具，也是 pwsh `Get-ChildItem -Recurse` / `Select-String` 的快速替代——内置
 * grep/glob 没有时间/大小过滤，模型过去只能退回 PowerShell 全量枚举（cz 仓库 78 万文件，
 * 一次要 10 分钟）。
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
        "Find files under a directory by glob, modification time, size, path regex and optional content pattern — the fast " +
        "replacement for pwsh Get-ChildItem -Recurse / Select-String on large trees. " +
        "Skips node_modules, .git, dist, build and other default excludes (useDefaultExcludes=false to include them), filters " +
        "with modifiedAfter / modifiedBefore (ISO date/time or relative like \"-20m\", \"-7d\") and minSize / maxSize, " +
        "matches the relative path against pathPattern, and with pattern returns matching lines with line numbers. " +
        "Accepts one path or several via paths. Returns paths relative to the searched directory (absolute when several roots " +
        "are given), newest first. Read-only, with its own time budget: a slow search returns partial results instead of hanging.",
      isConcurrencySafe: true,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Directory to search. Defaults to the session workspace; a relative path resolves against it.",
          },
          paths: {
            type: "array",
            items: { type: "string" },
            description:
              "Directories to search in the same call (merged, newest first, de-duplicated). Use alone, or together with path " +
              "to add more; when neither path nor paths is given, the session workspace is searched. When more than one root " +
              "is given, results show absolute paths.",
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
          useDefaultExcludes: {
            type: "boolean",
            description:
              "Apply the default exclude list (node_modules, .git, dist, build, ...). Default true; set false to also search " +
              "inside those directories (only explicit exclude patterns apply then).",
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
          minSize: {
            type: "string",
            description: "Only files at least this size, e.g. \"500kb\", \"10mb\", \"1gb\" (units are 1024-based; a plain number is bytes).",
          },
          maxSize: {
            type: "string",
            description: "Only files at most this size; same formats as minSize.",
          },
          pathPattern: {
            type: "string",
            description:
              "Regular expression tested against the file's path relative to the search root, always with \"/\" separators " +
              "(e.g. \"^src/.*\\\\.ts$\", \"\\\\.test\\\\.js$\"). Use include/exclude for simple globs.",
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
            description: "Case-insensitive matching for pattern and pathPattern. Default false.",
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
