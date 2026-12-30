/**
 * 四个工具的定义。
 *
 * 描述的第一句**必须是可判定的作用域边界**（“本工作区” vs “本机每个项目”）——这是
 * 模型区分本插件与官方 `session_*` 五件套的唯一可靠依据，名字前缀做不到这件事。
 *
 * 描述还必须说清**匹配方式**：`session_find` 走 FTS5 分词，`session_grep` 走字面子串。
 * 两者搞混的代价很具体——中文两字词在 FTS 下的召回是 0.02%，模型会以为“真的没有”。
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
      "include_unregistered is true. Pass project (a title or path fragment) to expand one project's sessions.",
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
      "Search the text of past session content. " +
      'Scope: the caller workspace ONLY by default; pass scope="all" to search EVERY project on this machine, ' +
      "which the official session_search cannot see. Each hit names the session, its project, the step number and a " +
      "snippet, so a session_read call can open exactly that step range. Excludes the caller session and, by default, " +
      "subagent sessions.",
    isConcurrencySafe: false,
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Text to search for, matched as FTS5 tokens (not a substring scan, not semantic search). " +
            "Short Chinese terms usually miss: the unicode61 tokenizer treats a whole CJK run as one token. " +
            "Use session_grep when a search here comes back empty.",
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
      "Literal substring search over session event text — the CJK-safe counterpart of session_find. " +
      "Scope: one session by default (the caller's own, or the given session_id); pass scope=\"workspace\" " +
      'or scope="all" to scan across sessions, which is budgeted and reports how many sessions it covered. ' +
      "Use it whenever session_find / session_event_search miss a short Chinese term: those use FTS5 token " +
      "matching, whose unicode61 tokenizer treats a whole CJK run as one token, so two-character words are " +
      'almost never found (measured recall: 客户 0.02%, 产品 3.4%). Matching here is a real substring test ' +
      '(case-insensitive, whitespace-flexible), so any fragment matches. ' +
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
      "a whole session that does not fit returns its outline first. Read-only: nothing is resumed, forked, renamed " +
      "or deleted. Secrets are masked unless include_secrets is true.",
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
