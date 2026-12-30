/**
 * 模型指引。
 *
 * 每个请求都会带着它，所以它必须同时做到三件事——说清与官方工具的分工、
 * 说清作用域边界、说清读完去哪儿。
 *
 * 分工必须写在这里，而不是只写在工具描述里：模型是在「已经搜了一次没搜到」
 * 之后才想起还有别的工具，提示词要提前拦住这一次。DSH 0.4.0-rc.1 起官方
 * `session_search` / `session_event_search` 换成了折叠子串索引（CJK 安全、带排名），
 * 但只覆盖调用方工作区且省略调用方会话；本插件的价值是跨项目、调用方自身、
 * 工具结果、事件类型/表层过滤与按步阅读。
 *
 * @module dsh-session-lens/prompt
 */

export const PROMPT_TEXT =
  "Session history tools. The official session_search / session_event_search use an indexed, CJK-safe substring " +
  "search with ranked hits, but session_search covers only the caller workspace and omits the caller session " +
  "(session_event_search targets one authorized session). Prefer them for workspace-scoped search of titles, " +
  "prompts, responses, thinking and tool calls. Use this plugin's tools when you need to go beyond that: " +
  "session_projects lists every project on this machine; session_find searches across projects (default: caller " +
  "workspace; pass scope=\"all\" to search every project, which the official session_search cannot see) and returns " +
  "step-numbered hits; session_grep is a literal substring scan over event text, including tool results and the " +
  "caller's own session (scope=session default, or workspace/all with a scan budget), and can filter by event type " +
  "and surface. session_find uses the session-search index when available (folded substring matching, CJK-safe); " +
  "if only the legacy FTS5 backend is available, short Chinese terms usually miss, so retry with session_grep or " +
  "the official session_search. For reading: session_read takes mode text|surface|raw or mode outline first " +
  "(outline labels every line with a step range s40–52, and from/to then read exactly that range; large reads " +
  "truncate and tell you the from/after_seq to continue); the official session_event_read reads one single event, " +
  "and session_trace / session_event_trace read lineage. Everything read is read-only and fenced as " +
  "<foreign-session>; cite its cwd when you quote it. Secrets are masked by default; pass include_secrets only " +
  "when the exact value is required.";
