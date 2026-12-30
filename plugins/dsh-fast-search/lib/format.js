/**
 * 把检索结果渲染成模型可读的文本。
 *
 * 版式固定为：第一行说明搜索根与生效的过滤条件，第二行给统计（命中了多少、扫了多少、
 * 花了多久、用的哪个后端），随后是结果正文，最后按需附截断/超时/中止说明。
 * 时间一律按本地时区显示成 `YYYY-MM-DD HH:mm`。
 *
 * @module dsh-fast-search/format
 */

/**
 * 把毫秒时间戳格式化为本地时间 `YYYY-MM-DD HH:mm`。
 * @param {number} ms 毫秒时间戳。
 * @returns {string} 本地时间字符串。
 */
export function formatTime(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 渲染一次检索的结果。
 * @param {object} result searchFiles 返回的结果。
 * @returns {string} 给模型看的文本。
 */
export function formatResult(result) {
  const lines = [];

  // ── 头部：搜索根 + 生效条件 ──────────────────────────────────────────────
  const filters = [];
  if (result.include.length > 0) filters.push(`include=${result.include.join(", ")}`);
  if (result.modifiedAfterText !== undefined) filters.push(`modifiedAfter=${result.modifiedAfterText}`);
  if (result.modifiedBeforeText !== undefined) filters.push(`modifiedBefore=${result.modifiedBeforeText}`);
  if (result.pathPattern !== undefined) filters.push(`pathPattern=${result.pathPattern}`);
  if (result.minSizeText !== undefined) filters.push(`minSize=${result.minSizeText}`);
  if (result.maxSizeText !== undefined) filters.push(`maxSize=${result.maxSizeText}`);
  if (result.exclude.length > 0) filters.push(`exclude=${result.exclude.join(", ")}`);
  const rootLabel = result.roots.length > 1 ? "Search roots" : "Search root";
  lines.push(`${rootLabel}: ${result.roots.join("; ")}${filters.length > 0 ? `  [${filters.join("; ")}]` : ""}`);

  const backendNote = result.backend === "rg" ? "ripgrep" : "node walker (ripgrep not found)";
  const elapsed = (result.elapsedMs / 1000).toFixed(2);
  const stats = [];
  if (result.pattern !== undefined) {
    const how = result.literal ? "literal" : "regex";
    const caseNote = result.ignoreCase ? ", case-insensitive" : "";
    stats.push(`${result.matches.length} matching line(s) in ${result.matchedFileCount} file(s) for pattern "${result.pattern}" (${how}${caseNote})`);
  } else {
    stats.push(`${result.eligible} matching file(s)`);
  }
  stats.push(`scanned ${result.candidates} candidate file(s) in ${elapsed}s via ${backendNote}`);
  lines.push(stats.join("; "));

  // ── 正文 ────────────────────────────────────────────────────────────────
  if (result.pattern === undefined) {
    if (result.files.length === 0) {
      lines.push("");
      lines.push("No matching files.");
    } else {
      lines.push("");
      for (const file of result.files) lines.push(`${formatTime(file.mtimeMs)}  ${file.path}`);
    }
  } else if (result.matches.length === 0) {
    lines.push("");
    lines.push("No matching lines.");
  } else {
    lines.push("");
    let lastPath = undefined;
    for (const match of result.matches) {
      if (match.path !== lastPath) {
        lines.push(`${formatTime(match.mtimeMs)}  ${match.path}`);
        lastPath = match.path;
      }
      lines.push(`  L${match.line}: ${match.text}`);
    }
  }

  // ── 脚注：截断 / 超时 / 中止 / 候选上限 ──────────────────────────────────
  const notes = [];
  if (result.timedOut) {
    notes.push(
      `Stopped at the ${(result.timeoutMs / 1000).toFixed(0)}s time budget; the results above are partial. Narrow path/include/exclude, or raise timeoutMs in the plugin config.`,
    );
  }
  if (result.aborted) notes.push("The search was aborted; the results above are partial.");
  if (result.truncated) {
    const limit = result.maxResultsLimit ?? result.maxResults;
    if (result.pattern === undefined) {
      notes.push(`Showing ${result.files.length} of ${result.eligible} matching files; narrow include/modifiedAfter or raise maxResults (max ${limit}).`);
    } else {
      notes.push(`Showing the first ${result.matches.length} matching lines (newest files first); narrow the pattern/include or raise maxResults (max ${limit}).`);
    }
  }
  if (result.candidateCapHit) {
    notes.push("Candidate enumeration hit the file cap; narrow path/include/exclude to see everything.");
  }
  if (result.pattern === undefined && result.files.length === 0 && !result.timedOut && !result.aborted) {
    notes.push("Relax include/modifiedAfter/modifiedBefore/pathPattern/minSize/maxSize, or check path.");
  }
  if (notes.length > 0) {
    lines.push("");
    for (const note of notes) lines.push(`Note: ${note}`);
  }
  return lines.join("\n");
}
