/**
 * 模型指引。
 *
 * 每个请求都会带着它，所以它必须把"什么时候用 find_files"说死：内置 grep/glob 没有
 * 修改时间过滤，模型遇到"最近改过的文件"时最容易退回 `pwsh Get-ChildItem -Recurse`，
 * 那正是 2026-12-30 两次 10 分钟卡死的来源。
 *
 * @module dsh-fast-search/prompt
 */

export const PROMPT_TEXT =
  "find_files searches the local filesystem fast: glob include/exclude, modifiedAfter/modifiedBefore " +
  "(ISO date/time or relative like \"-20m\", \"-7d\"), minSize/maxSize (\"10mb\"), pathPattern (regex on the " +
  "root-relative path with \"/\" separators), several roots via paths, and an optional content pattern; it returns " +
  "newest-first relative paths with mtimes, and matching lines with line numbers when pattern is given. It skips " +
  "node_modules, .git, dist, build and other default excludes (useDefaultExcludes=false to search inside them), and " +
  "stops at its own time budget with partial results. Use find_files (or grep/glob) for repo-wide or large-directory " +
  "searches — especially \"files changed since X\" — instead of pwsh Get-ChildItem -Recurse / Select-String, which " +
  "enumerates every file first and can run for minutes on trees that contain node_modules.";
