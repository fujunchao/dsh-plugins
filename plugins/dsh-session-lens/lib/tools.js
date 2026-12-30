/**
 * 四个工具的定义。
 *
 * 描述的第一句**必须是可判定的作用域边界**（“本工作区” vs “本机每个项目”）——这是
 * 模型区分本插件与官方 `session_*` 五件套的唯一可靠依据，名字前缀做不到这件事。
 *
 * 描述还必须说清**与官方工具的分工**和**匹配方式**：官方 `session_search` /
 * `session_event_search` 自 DSH 0.4.0-rc.1 起是折叠子串索引（CJK 安全、带排名），
 * 但只覆盖调用方工作区且省略调用方会话；`session_find` 优先接同一套新索引（可跨项目），
 * 只有新索引不可用才回退旧 FTS5 分词；`session_grep` 始终是字面子串。
 * 两者搞混的代价很具体——旧 FTS 下中文两字词召回只有 0.02%，模型会以为“真的没有”。
 *
 * 参数 schema 手写成标准 JSON Schema（`type` / `properties` / `required` /
 * `additionalProperties` / `enum`），因为这层不导入任何 `@deepseek-ai/*` 包。
 *
 * 计数参数（`limit`）的 `maximum` 由归一化配置注入：模型必须能从 schema 直接看出
 * 「最多只能要 10 条」，而不是等传 30 被拒后才知道（2026-12-30 实测教训）。
 *
 * @module dsh-session-lens/tools
 */

/**
 * 按归一化配置生成四个工具定义。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @returns {readonly any[]} 工具定义数组。
 */
export function toolsFor(config) {
  return [
  {
    name: "session_projects",
    description:
      "List the projects on this machine and the sessions inside them. " +
      "Scope: EVERY project on this machine, not just the caller workspace. " +
      "Use it when you do not know which project some work lives in, or when the question names a different " +
      "project. Directories that hold sessions but are not registered projects stay folded unless " +
      "include_unregistered is true. Pass project (a title or path fragment) to expand one project's sessions. " +
      "For content search inside the caller workspace, prefer the official session_search.",
    isConcurrencySafe: false,
    parameters: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Project title or path fragment. Omit it to list every project.",
        },
        include_unregistered: {
          type: "boolean",
          description: "Also list cwd buckets that hold sessions but are not registered projects.",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "session_find",
    description:
      "Search past session content across projects. " +
      'Scope: the caller workspace ONLY by default; pass scope="all" to search EVERY project on this machine, ' +
      "which the official session_search cannot see. " +
      "Prefer the official session_search for workspace-scoped searches (indexed, CJK-safe, ranked); use this tool " +
      "for cross-project search, step-numbered hits, or subagent control. " +
      "Uses the session-search index when available (folded substring matching, CJK-safe); falls back to FTS5 token " +
      "matching otherwise. Each hit names the session, its project, the step number and a snippet, so a session_read " +
      "call can open exactly that step range. Excludes the caller session and, by default, subagent sessions.",
    isConcurrencySafe: false,
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Text to search for. With the session-search index: folded substring matching (every word must appear; " +
            "quote words to match them as one phrase; CJK-safe). With the legacy FTS5 fallback: token matching " +
            "(not a substring scan); short Chinese terms usually miss — use session_grep or the official " +
            "session_search.",
        },
        scope: {
          type: "string",
          enum: ["workspace", "all"],
          description: '"workspace" (default) only searches the caller workspace; "all" searches every project.',
        },
        include_subagents: {
          type: "boolean",
          description: "Also search subagent sessions (half of all sessions on a busy machine).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: config.maxFindResults,
          description:
            `Maximum number of sessions to return. Default ${config.maxFindResults}, allowed 1–${config.maxFindResults}; ` +
            "values outside the range are clamped to the nearest bound (not an error).",
        },
        include_secrets: {
          type: "boolean",
          description: "Return snippets unmasked. Off by default; only when the exact value is required.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "session_grep",
    description:
      "Literal substring search over session event text (CJK-safe). " +
      "Scope: one session by default (the caller's own, or the given session_id); pass scope=\"workspace\" " +
      'or scope="all" to scan across sessions, which is budgeted and reports how many sessions it covered. ' +
      "Prefer the official session_search / session_event_search for indexed, ranked, workspace-scoped search; use " +
      "session_grep for the caller's own session, tool-result text (official search does not index tool results by " +
      "default), event type/surface filters, or when a search comes back empty. Matching here is a real substring " +
      "test (case-insensitive, whitespace-flexible), so any fragment matches. " +
      "Returns the step label, seq, event type and a snippet for each hit.",
    isConcurrencySafe: false,
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Literal text to find. Whitespace-separated parts match with any gap between them.",
        },
        session_id: {
          type: "string",
          description: 'Session id or dsh-session: reference. Only used when scope is "session" (the default). Omit to search the calling session.',
        },
        scope: {
          type: "string",
          enum: ["session", "workspace", "all"],
          description:
            '"session" (default) searches one session; "workspace" scans the caller workspace\'s sessions newest-first; ' +
            '"all" scans every project on this machine. Cross-session scans are budgeted: at most maxGrepScanSessions ' +
            "sessions per call, newest first; the result reports how many were scanned and how many older ones remain. " +
            "Pass offset to continue into older sessions.",
        },
        type: {
          type: "array",
          items: { type: "string" },
          description: 'Only match these event types, e.g. ["tool/result", "assistant/message"].',
        },
        surface: {
          type: "array",
          items: { type: "string", enum: ["current", "shadowed", "log-only"] },
          description: "Only match events with these surface states.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: config.maxGrepResults,
          description:
            `Maximum number of hits (session scope) or matched sessions (cross-session scope) to show. ` +
            `Default ${config.maxGrepResults}, allowed 1–${config.maxGrepResults}; values outside the range are clamped ` +
            "to the nearest bound (not an error).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description:
            "Cross-session scopes only (workspace / all): number of newest-first sessions to skip before the scan budget " +
            "starts. Default 0. To continue into older sessions, pass the value reported by the previous result " +
            "(offset + scanned). Ignored in session scope.",
        },
        include_secrets: {
          type: "boolean",
          description: "Return snippets unmasked. Off by default; only when the exact value is required.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "session_read",
    description:
      "Read one session on this machine, including sessions from other projects. " +
      "modes: outline (a directory: one line per step, paragraph or turn, each line naming the step range, " +
      "user question, tool counts and size), text (user + assistant " +
      "words only), surface (what that session's model actually saw, including tool calls and results; default), " +
      "raw (unabridged event log). Reads that exceed the budget truncate and return the from/after_seq to continue; " +
      "a whole session that does not fit returns its outline first. For a single event use the official " +
      "session_event_read; use session_read for step ranges and whole-session reading. Read-only: nothing is " +
      "resumed, forked, renamed or deleted. Secrets are masked unless include_secrets is true.",
    isConcurrencySafe: true,
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session id or dsh-session: reference. Omit to read the calling session.",
        },
        mode: {
          type: "string",
          enum: ["outline", "text", "surface", "raw"],
          description: "Reading depth. Defaults to surface.",
        },
        from: {
          type: "integer",
          description: "First step to read (0 includes the prologue before the first step). Omit to start at the beginning.",
        },
        to: {
          type: "integer",
          description: "Last step to read, inclusive. Omit to read to the end.",
        },
        after_seq: {
          type: "integer",
          description: "Resume after this event seq (the continuation hint returns it). Omit for a fresh read.",
        },
        include_secrets: {
          type: "boolean",
          description: "Return credential values unmasked. Off by default; only when the exact value is required.",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  ];
}
