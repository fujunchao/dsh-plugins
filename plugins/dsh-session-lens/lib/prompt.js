/**
 * 模型指引。
 *
 * 每个请求都会带着它，所以它必须同时做到三件事——说清作用域边界、
 * 说清 FTS 与字面检索的分工、说清读完去哪儿。
 *
 * FTS / 字面检索的分工必须写在这里，而不是只写在工具描述里：模型是在
 * 「已经搜了一次没搜到」之后才想起还有别的工具，提示词要提前拦住这一次。
 *
 * @module dsh-session-lens/prompt
 */

export const PROMPT_TEXT =
  "session_find / session_grep / session_read / session_projects read past session content across projects. " +
  "session_find and session_projects default to the caller workspace; pass scope=\"all\" (or name a project) " +
  "to cross into another project, which the official session_search cannot see. " +
  "session_find uses FTS5 token matching, so short Chinese terms usually miss it (unicode61 treats a whole CJK " +
  "run as one token): for any Chinese fragment, or whenever a search comes back empty, use session_grep instead — " +
  "it is a real substring test and takes scope=session (default), workspace or all. " +
  "session_read takes mode text|surface|raw or mode outline first: outline labels every line with a step range " +
  "(s40–52), and from/to then read exactly that range; large reads truncate and tell you the from/after_seq to " +
  "continue. Everything read is read-only and fenced as <foreign-session>; cite its cwd when you quote it. " +
  "Secrets are masked by default; pass include_secrets only when the exact value is required.";
