/**
 * dsh-chat-ui 浏览器半边。
 *
 * 一个包收拢对话区的三处增强，单模块、单 factory，内部按功能分三节（各自一个 IIFE，
 * 作用域互不污染）：
 *   1. quote   —— 选中对话文字 → 输入框里的引用胶囊（原 dsh-quote-ref）；
 *   2. scroll  —— 展开的思考块限高可滚动 + 流式自动跟随（原 dsh-thinking-scroll）；
 *   3. stats   —— 每条回复下方一条统计带（原 dsh-turn-stats）。
 *
 * 三节共用同一个设置命名空间 `chat-ui`（= profile 行 id），设置卡在文件末尾统一注册：
 * 「插件 → 内置插件配置 → 对话区增强」与「插件 → dsh-chat-ui 这一行 → 配置」都能打开。
 * 数据全部来自本地会话日志与配置，不额外发请求。
 */
window.__ModuleLoader__.load({
  id: "dsh-chat-ui",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    // ===== section: quote =====
    const quote = (() => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    var reactDom = require("react-dom");
    var uiPrimitives = null;
    try {
      uiPrimitives = require("@deepseek-ai/dsh-client-ui-primitives");
    } catch (error) {
      uiPrimitives = null; /* the seed module is present in the shell; stay safe anyway */
    }

    var h = React.createElement;
    var createPortal = reactDom && typeof reactDom.createPortal === "function"
      ? reactDom.createPortal
      : function (child) { return child; };

    /** Locale namespace owned by the quote section. */
    var NS = "chat-ui.quote";
    /** Settings namespace shared by all three sections（= profile 行 id）。 */
    var SETTINGS_NAMESPACE = "chat-ui";
    /** input-triggers source name; also the chip.source routing key（已落盘的引用 chip 认这个值，勿改）. */
    var SOURCE = "quote-ref";
    /** Slot cell id inside conversation.input.dock (todo=0, goal=10, queue=20, us=30). */
    var DOCK_ID = "quote-ref";
    var DOCK_ORDER = 30;
    var PLUGIN_ID = "dsh-chat-ui";

    /** Hard cap for one quoted passage; the ref travels into localStorage with the draft. */
    var DEFAULT_MAX_CHARS = 4000;
    var HARD_MAX_CHARS = 40000;

    var TRANSCRIPT_ATTR = "data-conversation-content";
    var ROW_ATTR = "data-chat-flow-key";
    var COMPOSER_ATTR = "data-composer-card";

    var EMPTY = [];

    /** The dock entry that currently owns the floating bar (one bar across all occurrences). */
    var toolbarOwner = null;

    // ---------------------------------------------------------------- copy
    var zh = {
      title: "对话引用",
      description: "选中对话文字，插入输入框成为引用胶囊；发送时自动展开原文。",
      "settings.maxChars": "单条引用上限",
      "settings.maxCharsHint": "一条引用最多送给模型多少字符（200–40000，超出截断）。",
      "settings.includeOrigin": "带来源标注",
      "settings.includeOriginHint": "引用块头部附带「第 N 轮 · 用户/助手」。",
      "settings.probeUrl": "诊断探针地址",
      "settings.probeUrlHint": "仅诊断用：填写后浏览器半在加载时发一个 GET 探针；留空则不发任何网络请求。",
      "settings.overridden": "已覆盖",
      "settings.loading": "正在读取配置…",
      "settings.unavailable": "当前部署没有提供此配置命名空间。",
      "settings.readOnly": "当前 profile 不接受写入。",
      "settings.save": "保存",
      "settings.saving": "保存中…",
      "settings.discard": "放弃修改",
      "settings.saved": "设置已保存。",
      "settings.saveFailed": "保存失败，请检查配置或服务日志。",
      "settings.invalidChars": "单条引用上限需为 200–40000 的整数。",
      "toolbar.quote": "引用",
      "toolbar.copy": "复制",
      "toolbar.quoteTitle": "把选中的对话作为引用插入输入框：输入框只显示简短引用，发送时自动附上原文",
      "toolbar.copyTitle": "复制选中的文字",
      "toolbar.copied": "已复制",
      "summary.one": "1 条对话引用",
      "summary.n": "{n} 条对话引用",
      "summary.hint": "发送时自动附上引用原文",
      "label.empty": "引用",
      "error.insert": "无法插入引用：请先把光标放进输入框再重试",
      "error.busy": "消息正在发送，稍后再引用",
      "error.empty": "没有选中文字",
    };
    var en = {
      title: "Quote references",
      description: "Select conversation text to insert it as a quote chip in the composer; the original text expands on send.",
      "settings.maxChars": "Per-quote character limit",
      "settings.maxCharsHint": "Maximum characters one quote sends to the model (200–40000; longer text is truncated).",
      "settings.includeOrigin": "Include source label",
      "settings.includeOriginHint": "Prefix the quote block with the turn number and role it came from.",
      "settings.probeUrl": "Diagnostic probe URL",
      "settings.probeUrlHint": "Diagnostic only: when set, the browser half sends one GET probe on load; leave empty for no network request.",
      "settings.overridden": "Overridden",
      "settings.loading": "Loading settings…",
      "settings.unavailable": "This deployment does not expose the settings namespace.",
      "settings.readOnly": "This profile does not accept writes.",
      "settings.save": "Save",
      "settings.saving": "Saving…",
      "settings.discard": "Discard",
      "settings.saved": "Settings saved.",
      "settings.saveFailed": "Save failed. Check the configuration or service logs.",
      "settings.invalidChars": "The per-quote limit must be an integer between 200 and 40000.",
      "toolbar.quote": "Quote",
      "toolbar.copy": "Copy",
      "toolbar.quoteTitle": "Insert the selected conversation text as a quote reference (the composer shows only a short chip; the full text goes with the message)",
      "toolbar.copyTitle": "Copy the selected text",
      "toolbar.copied": "Copied",
      "summary.one": "1 conversation quote",
      "summary.n": "{n} conversation quotes",
      "summary.hint": "The quoted text is attached when you send",
      "label.empty": "Quote",
      "error.insert": "Could not insert the quote: focus the composer and try again",
      "error.busy": "A message is being sent; quote again in a moment",
      "error.empty": "Nothing is selected",
    };

    // --------------------------------------------------------------- style
    var CSS = [
      ".qr-bar{display:flex;align-items:center;gap:2px;padding:3px;border-radius:10px;",
      "background:var(--dsw-alias-bg-layer-3,#26282d);",
      "border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));",
      "box-shadow:0 10px 28px rgba(0,0,0,.34);backdrop-filter:blur(10px);",
      "font:inherit;user-select:none;}",
      ".qr-action{appearance:none;border:0;background:transparent;border-radius:7px;",
      "color:var(--dsw-alias-label-secondary,#c8c9cc);font:inherit;font-size:12px;line-height:20px;",
      "padding:2px 9px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;}",
      ".qr-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.18));",
      "color:var(--dsw-alias-label-primary,#fff);}",
      ".qr-action[data-primary=true]{color:var(--dsw-alias-label-primary,#fff);}",
      ".qr-action[data-primary=true]:hover{background:var(--dsw-alias-state-business-tertiary,rgba(49,91,255,.28));}",
      ".qr-glyph{font-size:11px;line-height:1;opacity:.85;}",
      ".qr-sep{width:1px;height:14px;background:var(--dsw-alias-border-l2,rgba(127,127,127,.24));margin:0 2px;}",
      ".qr-summary{display:flex;align-items:center;gap:8px;width:calc(100% - var(--dsh-composer-side-clearance,16px)*2);",
      "max-width:var(--dsh-composer-card-max-width,100%);margin:0 auto;padding:0 2px 6px;box-sizing:border-box;}",
      ".qr-pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:999px;",
      "background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.14));",
      "color:var(--dsw-alias-label-secondary,#b7b8bc);font-size:12px;line-height:24px;white-space:nowrap;}",
      ".qr-pill-glyph{font-size:11px;opacity:.8;}",
      ".qr-hint{color:var(--dsw-alias-label-tertiary,#8a8b90);font-size:11px;line-height:16px;}",
    ].join("");
    var CSS_ID = PLUGIN_ID + "/quote.css";

    function installStyles() {
      if (typeof document === "undefined" || !document.head) return;
      var selector = "style[data-plugin-css=\"" + CSS_ID + "\"]";
      if (document.querySelector(selector) !== null) return;
      var tag = document.createElement("style");
      tag.dataset.plugin = PLUGIN_ID;
      tag.dataset.pluginCss = CSS_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    // ------------------------------------------------------------- helpers
    function isString(value) {
      return typeof value === "string";
    }

    function normalizeText(value) {
      return String(value === null || value === undefined ? "" : value).replace(/\r\n/g, "\n").trim();
    }

    function positiveInt(value) {
      var parsed = Number(value);
      return isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
    }

    function readRole(value) {
      return value === "user" || value === "assistant" ? value : undefined;
    }

    /** Owner-private identity string stored on the chip; carries the quoted text itself. */
    function encodeQuote(quote) {
      var payload = { v: 1, t: normalizeText(quote.text) };
      if (quote.turn) payload.turn = positiveInt(quote.turn);
      if (quote.role) payload.role = readRole(quote.role);
      if (quote.nodeKey) payload.node = String(quote.nodeKey);
      if (quote.at) payload.at = positiveInt(quote.at);
      return JSON.stringify(payload);
    }

    function readQuote(ref) {
      if (!isString(ref) || ref === "") return { text: "" };
      if (ref.charAt(0) === "{") {
        try {
          var parsed = JSON.parse(ref);
          if (parsed && typeof parsed === "object") {
            return {
              text: normalizeText(parsed.t),
              turn: positiveInt(parsed.turn),
              role: readRole(parsed.role),
              nodeKey: isString(parsed.node) && parsed.node !== "" ? parsed.node : undefined,
            };
          }
        } catch (error) {
          /* not JSON: fall through and treat the ref as the raw text */
        }
      }
      return { text: normalizeText(ref) };
    }

    /** Short label rendered inside the composer chip (never the full text). */
    function labelFor(quote, t) {
      var flat = normalizeText(quote && quote.text).replace(/\s+/g, " ");
      if (flat === "") return t("label.empty");
      var chars = Array.from(flat);
      if (chars.length > 16) return chars.slice(0, 16).join("") + "\u2026";
      return flat;
    }

    /**
     * The model-facing form; the submit pipeline substitutes this for the chip.
     *
     * Deliberately locale-free: the prompt a model sees must not change when the UI language
     * changes (it would churn prompt caches and split transcripts).
     */
    function formatForModel(quote, options) {
      var text = normalizeText(quote && quote.text);
      if (text === "") return "";
      if (text.length > options.maxChars) text = text.slice(0, options.maxChars) + "\u2026";
      var origin = "";
      if (options.includeOrigin) {
        var parts = [];
        if (quote.turn) parts.push("\u7b2c " + quote.turn + " \u8f6e");
        if (quote.role) parts.push(quote.role === "user" ? "\u7528\u6237" : "\u52a9\u624b");
        if (parts.length > 0) origin = " \u00b7 " + parts.join(" \u00b7 ");
      }
      var body = text.split("\n").map(function (line) { return "> " + line; }).join("\n");
      return "\n\n\u3010\u5bf9\u8bdd\u5f15\u7528" + origin + "\u3011\n" + body + "\n\n";
    }

    // --------------------------------------------------- selection geometry
    function elementOf(node) {
      if (!node) return null;
      if (node.nodeType === 1) return node;
      return node.parentElement || null;
    }

    function closestOf(element, attribute) {
      if (!element || typeof element.closest !== "function") return null;
      return element.closest("[" + attribute + "]");
    }

    function readRow(element) {
      var row = closestOf(element, ROW_ATTR);
      if (!row) return null;
      return {
        turn: positiveInt(row.getAttribute("data-chat-turn")),
        kind: row.getAttribute("data-chat-flow-kind") || undefined,
        nodeKey: row.getAttribute("data-chat-node-key") || undefined,
      };
    }

    function roleOfKind(kind) {
      if (kind === "user" || kind === "steering") return "user";
      if (kind === "assistant-step" || kind === "assistant") return "assistant";
      return undefined;
    }

    /**
     * One read of the live DOM selection, or null when it is not a quotable transcript range.
     *
     * expectedSessionId keeps the embedded occurrences of conversation.content (the right-hand
     * subagent chat renders another transcript with its own composer) from feeding this one.
     */
    function readSelection(win, doc, expectedSessionId) {
      if (!win || !doc) return null;
      var selection = typeof win.getSelection === "function" ? win.getSelection() : null;
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
      var range = selection.getRangeAt(0);
      var text = normalizeText(selection.toString());
      if (text === "") return null;
      var startElement = elementOf(range.startContainer);
      var endElement = elementOf(range.endContainer);
      if (!startElement || !endElement) return null;
      var startRoot = closestOf(startElement, TRANSCRIPT_ATTR);
      var endRoot = closestOf(endElement, TRANSCRIPT_ATTR);
      if (!startRoot || startRoot !== endRoot) return null;
      if (expectedSessionId !== undefined) {
        var rootSession = startRoot.getAttribute("data-conversation-session");
        if (rootSession !== null && rootSession !== "" && rootSession !== expectedSessionId) return null;
      }
      if (closestOf(startElement, COMPOSER_ATTR) || closestOf(endElement, COMPOSER_ATTR)) return null;
      var rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
      var list = rects && rects.length > 0 ? rects : null;
      var first = list ? list[0] : range.getBoundingClientRect();
      var last = list ? list[list.length - 1] : first;
      if (!first || !last) return null;
      var row = readRow(startElement) || readRow(endElement);
      return {
        text: text,
        firstRect: { left: first.left, top: first.top, right: first.right, bottom: first.bottom, width: first.width, height: first.height },
        lastRect: { left: last.left, top: last.top, right: last.right, bottom: last.bottom, width: last.width, height: last.height },
        turn: row ? row.turn : undefined,
        role: row ? roleOfKind(row.kind) : undefined,
        nodeKey: row ? row.nodeKey : undefined,
      };
    }
    function clearSelection(win) {
      try {
        var selection = win && typeof win.getSelection === "function" ? win.getSelection() : null;
        if (selection && typeof selection.removeAllRanges === "function") selection.removeAllRanges();
      } catch (error) {
        /* removing the selection is best effort */
      }
    }

    // ------------------------------------------------------- shell plumbing
    function serviceOf(ctx, name) {
      try {
        if (typeof ctx.get === "function") return ctx.get(name);
        return ctx[name];
      } catch (error) {
        return undefined;
      }
    }

    function resolveShell(ctx, sessionId) {
      var conversation = serviceOf(ctx, "conversation");
      var input = conversation && conversation.input;
      if (!input) return undefined;
      try {
        if (typeof input.shell === "function") return input.shell(sessionId);
        if (typeof input.for === "function") {
          var sessions = serviceOf(ctx, "sessions");
          var actx = sessions && typeof sessions.scope === "function" ? sessions.scope(sessionId) : undefined;
          return actx ? input.for(actx) : undefined;
        }
      } catch (error) {
        return undefined;
      }
      return undefined;
    }

    function notify(ctx, sessionId, level, message) {
      try {
        var shell = resolveShell(ctx, sessionId);
        if (shell && typeof shell.notify === "function") shell.notify(level, message);
      } catch (error) {
        /* notifications are best effort */
      }
    }

    function buildChip(quote, options, t) {
      var text = normalizeText(quote && quote.text);
      if (text.length > options.maxChars) text = text.slice(0, options.maxChars);
      var label = labelFor({ text: text }, t);
      return {
        source: SOURCE,
        ref: encodeQuote({ text: text, turn: quote.turn, role: quote.role, nodeKey: quote.nodeKey, at: quote.at }),
        label: label,
        appearance: "session",
        clipboardText: label,
      };
    }

    /**
     * Insert one quote chip into the composer draft.
     *
     * Primary path: SessionInputShell.insertReference(chip, span) --- the same call the
     * @-reference pick path uses (undocumented but shipped). Degrades to plain text when the
     * shell does not expose it.
     */
    function insertQuoteChip(ctx, sessionId, quote, options, tRef) {
      var text = normalizeText(quote && quote.text);
      if (text === "") return "empty";
      var shell = resolveShell(ctx, sessionId);
      if (!shell) return "unavailable";
      var chip = buildChip(quote, options, tRef);
      var actions = shell.actions || {};
      var span;
      try {
        span = typeof actions.captureInsertion === "function" ? actions.captureInsertion() : undefined;
      } catch (error) {
        span = undefined;
      }
      if (span && typeof shell.insertReference === "function") {
        try {
          if (shell.insertReference(chip, span) === true) return "ok";
        } catch (error) {
          /* fall through to the plain-text degradation */
        }
      }
      if (span && typeof actions.insertText === "function") {
        var block = normalizeText(text).split("\n").map(function (line) { return "> " + line; }).join("\n");
        try {
          if (actions.insertText("\n" + block + "\n", span) === true) return "ok";
        } catch (error) {
          return "failed";
        }
      }
      var phase = shell.snapshot && shell.snapshot.phase;
      if (phase === "adjudicating" || phase === "submitting" || phase === "sending") return "busy";
      return "failed";
    }

    /** Whether a painted aria-modal dialog currently covers the transcript. */
    function hasOpenModal(doc) {
      if (!doc || typeof doc.querySelectorAll !== "function") return false;
      try {
        var nodes = doc.querySelectorAll("[role=\"dialog\"][aria-modal=\"true\"]");
        for (var index = 0; index < nodes.length; index++) {
          var node = nodes[index];
          if (typeof node.getClientRects === "function" && node.getClientRects().length > 0) return true;
        }
      } catch (error) {
        return false;
      }
      return false;
    }

    /** Click on a quote chip: bring the quoted message back into view. */
    function scrollToQuote(ref) {
      try {
        if (typeof document === "undefined" || !document.querySelector) return false;
        var quote = readQuote(ref);
        var selector = quote.nodeKey
          ? "[data-chat-flow-key][data-chat-node-key=\"" + String(quote.nodeKey).replace(/"/g, "") + "\"]"
          : quote.turn
            ? "[data-chat-flow-key][data-chat-turn=\"" + quote.turn + "\"]"
            : "";
        if (selector === "") return false;
        var row = document.querySelector(selector);
        if (!row || typeof row.scrollIntoView !== "function") return false;
        row.scrollIntoView({ block: "center", behavior: "smooth" });
        return true;
      } catch (error) {
        return false;
      }
    }

    /** Copy through the shell clipboard helper (falls back to the async Clipboard API). */
    function copyText(win, text) {
      try {
        if (uiPrimitives && typeof uiPrimitives.writeClipboard === "function") {
          return Promise.resolve(uiPrimitives.writeClipboard(text)).catch(function () { return false; });
        }
      } catch (error) {
        /* fall through to the platform clipboard */
      }
      try {
        if (win && win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === "function") {
          return Promise.resolve(win.navigator.clipboard.writeText(text)).then(function () { return true; }, function () { return false; });
        }
      } catch (error) {
        /* clipboard permissions are best effort */
      }
      return Promise.resolve(false);
    }
    // ---------------------------------------------------------- components
    /**
     * Composer extension entry: a floating quote toolbar for transcript selections plus a
     * one-line summary of the quote chips currently in the draft.
     */
    /**
     * Composer extension entry: a floating quote toolbar for transcript selections plus a
     * one-line summary of the quote chips currently in the draft.
     *
     * The dock entry renders once per mounted composer, including the embedded occurrence the
     * right-hand subagent chat owns, so every read of the live selection is filtered by this
     * entry's own sessionId and only one entry may own the floating bar at a time.
     */
    function QuoteDock(props) {
      var t = props.t;
      var useInput = props.useInput;
      var sessionId = props.sessionId;
      var insertQuote = props.insertQuote;
      var warn = props.warn;

      var occurrences = typeof useInput === "function"
        ? useInput(function (state) { return state && state.occurrences ? state.occurrences : EMPTY; })
        : EMPTY;
      var quotes = [];
      for (var index = 0; index < occurrences.length; index++) {
        if (occurrences[index] && occurrences[index].source === SOURCE) quotes.push(occurrences[index]);
      }

      var pendingPair = React.useState(null);
      var pending = pendingPair[0];
      var setPending = pendingPair[1];
      var copiedPair = React.useState(false);
      var copied = copiedPair[0];
      var setCopied = copiedPair[1];
      var token = React.useRef(null);
      if (token.current === null) token.current = {};
      var lastSnapshot = React.useRef(null);
      var copyTimer = React.useRef(null);

      function publish(next) {
        var self = token.current;
        if (next !== null) {
          if (toolbarOwner !== null && toolbarOwner !== self) next = null;
          else toolbarOwner = self;
        } else if (toolbarOwner === self) {
          toolbarOwner = null;
        }
        var previous = lastSnapshot.current;
        if (previous === next) return;
        if (previous !== null && next !== null
          && previous.text === next.text
          && previous.turn === next.turn
          && previous.role === next.role
          && previous.nodeKey === next.nodeKey
          && previous.firstRect.left === next.firstRect.left
          && previous.firstRect.top === next.firstRect.top
          && previous.lastRect.top === next.lastRect.top
          && previous.lastRect.width === next.lastRect.width) return;
        lastSnapshot.current = next;
        setPending(next);
      }

      React.useEffect(function () {
        if (typeof window === "undefined" || typeof document === "undefined") return undefined;
        var raf = 0;
        function read() {
          try {
            return readSelection(window, document, sessionId);
          } catch (error) {
            return null;
          }
        }
        function sync() {
          publish(read());
        }
        function schedule() {
          if (raf) cancelAnimationFrame(raf);
          raf = requestAnimationFrame(function () {
            raf = 0;
            sync();
          });
        }
        function onPointerDown(event) {
          var target = event && event.target;
          if (target && typeof target.closest === "function" && target.closest("[data-quote-toolbar]")) return;
          publish(null);
        }
        function onKeyDown(event) {
          if (event && event.key === "Escape") publish(null);
        }
        document.addEventListener("mousedown", onPointerDown, true);
        document.addEventListener("mouseup", schedule, true);
        document.addEventListener("keyup", schedule, true);
        document.addEventListener("selectionchange", schedule);
        document.addEventListener("keydown", onKeyDown, true);
        document.addEventListener("scroll", schedule, true);
        window.addEventListener("resize", schedule);
        return function () {
          if (raf) cancelAnimationFrame(raf);
          if (copyTimer.current !== null) clearTimeout(copyTimer.current);
          if (toolbarOwner === token.current) toolbarOwner = null;
          document.removeEventListener("mousedown", onPointerDown, true);
          document.removeEventListener("mouseup", schedule, true);
          document.removeEventListener("keyup", schedule, true);
          document.removeEventListener("selectionchange", schedule);
          document.removeEventListener("keydown", onKeyDown, true);
          document.removeEventListener("scroll", schedule, true);
          window.removeEventListener("resize", schedule);
        };
      }, [sessionId]);

      function commit() {
        if (!pending) return;
        var fresh = null;
        try {
          fresh = readSelection(window, document, sessionId);
        } catch (error) {
          fresh = null;
        }
        publish(null);
        clearSelection(window);
        if (!fresh) return;
        var outcome = "failed";
        try {
          if (typeof insertQuote === "function") {
            var result = insertQuote({
              text: fresh.text,
              turn: fresh.turn,
              role: fresh.role,
              nodeKey: fresh.nodeKey,
              at: Date.now(),
            });
            outcome = typeof result === "string" ? result : result === true ? "ok" : "failed";
          }
        } catch (error) {
          outcome = "failed";
        }
        if (outcome !== "ok" && typeof warn === "function") {
          warn(t(outcome === "busy" ? "error.busy" : outcome === "empty" ? "error.empty" : "error.insert"));
        }
      }

      function copy() {
        if (!pending) return;
        var text = pending.text;
        publish(null);
        copyText(window, text).then(function (ok) {
          if (!ok) return;
          setCopied(true);
          if (copyTimer.current !== null) clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(function () {
            copyTimer.current = null;
            setCopied(false);
          }, 1200);
        });
      }

      var toolbar = null;
      var modalOpen = hasOpenModal(typeof document === "undefined" ? undefined : document);
      if (pending && !modalOpen && typeof document !== "undefined") {
        var viewportWidth = (typeof window !== "undefined" && window.innerWidth) || 1024;
        var below = pending.firstRect.top < 64;
        var anchor = below ? pending.lastRect : pending.firstRect;
        var center = anchor.left + anchor.width / 2;
        var left = Math.min(Math.max(center, 92), Math.max(92, viewportWidth - 92));
        var style = {
          position: "fixed",
          left: Math.round(left) + "px",
          top: Math.round(below ? anchor.bottom + 10 : anchor.top - 10) + "px",
          transform: below ? "translateX(-50%)" : "translate(-50%, -100%)",
          zIndex: 1100,
        };
        toolbar = createPortal(
          h("div", {
            className: "qr-bar",
            style: style,
            "data-quote-toolbar": "",
            role: "toolbar",
            onMouseDown: function (event) { event.preventDefault(); },
          },
            h("button", {
              type: "button",
              className: "qr-action",
              "data-primary": "true",
              title: t("toolbar.quoteTitle"),
              onClick: commit,
            }, h("span", { className: "qr-glyph", "aria-hidden": "true" }, "\u275d"), t("toolbar.quote")),
            h("span", { className: "qr-sep", "aria-hidden": "true" }),
            h("button", {
              type: "button",
              className: "qr-action",
              title: copied ? t("toolbar.copied") : t("toolbar.copyTitle"),
              onClick: copy,
            }, copied ? t("toolbar.copied") : t("toolbar.copy"))
          ),
          document.body
        );
      }

      var summary = null;
      if (quotes.length > 0) {
        summary = h("div", { className: "qr-summary", "data-quote-summary": "" },
          h("span", { className: "qr-pill" },
            h("span", { className: "qr-pill-glyph", "aria-hidden": "true" }, "\u275d"),
            quotes.length === 1 ? t("summary.one") : t("summary.n", { n: quotes.length })
          ),
          h("span", { className: "qr-hint" }, t("summary.hint"))
        );
      }

      if (!summary && !toolbar) return null;
      return h(React.Fragment, null, summary, toolbar);
    }
    // --------------------------------------------------------------- apply
    function readOptions(config) {
      var source = config && typeof config === "object" ? config : {};
      var maxChars = Number(source.maxChars);
      if (!isFinite(maxChars) || maxChars < 200) maxChars = DEFAULT_MAX_CHARS;
      return {
        maxChars: Math.min(Math.floor(maxChars), HARD_MAX_CHARS),
        includeOrigin: source.includeOrigin !== false,
        probeUrl: isString(source.probeUrl) ? source.probeUrl : "",
      };
    }

    function sendProbe(url, detail) {
      try {
        if (typeof fetch !== "function") return;
        var endpoint = url + (url.indexOf("?") < 0 ? "?" : "&")
          + "plugin=" + encodeURIComponent(PLUGIN_ID)
          + "&detail=" + encodeURIComponent(String(detail || ""))
          + "&at=" + Date.now();
        fetch(endpoint, { method: "GET", cache: "no-store", mode: "cors" }).catch(function () { return undefined; });
      } catch (error) {
        /* diagnostics only */
      }
    }

    // ------------------------------------------------------- settings section

    /** 订阅一个 ConfigForm 快照（getSnapshot 在变更之间是稳定引用）。 */
    function useScopeSnapshot(scope) {
      return React.useSyncExternalStore(
        function (listener) { return scope.subscribe(listener); },
        function () { return scope.getSnapshot(); },
        function () { return scope.getSnapshot(); },
      );
    }

    function normalizeQuoteSettings(snapshot) {
      var raw = snapshot !== null && typeof snapshot === "object" && snapshot.status === "ready"
        && snapshot.value !== null && typeof snapshot.value === "object" ? snapshot.value : {};
      var maxChars = Number(raw.maxChars);
      return {
        maxChars: isFinite(maxChars) && maxChars >= 200
          ? Math.min(HARD_MAX_CHARS, Math.floor(maxChars))
          : DEFAULT_MAX_CHARS,
        includeOrigin: raw.includeOrigin !== false,
        probeUrl: isString(raw.probeUrl) ? raw.probeUrl : "",
      };
    }

    function userOverrides(snapshot, key) {
      return snapshot !== null && typeof snapshot === "object"
        && snapshot.user !== null && typeof snapshot.user === "object"
        && Object.hasOwn(snapshot.user, key);
    }

    /** 设置页里的「对话引用」一节（由合并后的设置卡渲染）。 */
    function QuoteRefSettingsSection(props) {
      var t = props.t;
      var scope = props.scope;
      var snapshot = useScopeSnapshot(scope);
      var current = normalizeQuoteSettings(snapshot);
      var revision = snapshot !== null && typeof snapshot === "object" ? snapshot.revision : -1;
      var ready = snapshot !== null && typeof snapshot === "object" && snapshot.status === "ready";
      var writable = snapshot === null || typeof snapshot !== "object" || snapshot.writable !== false;
      var draftState = React.useState(null);
      var draft = draftState[0];
      var setDraft = draftState[1];
      var touchedState = React.useState(false);
      var touched = touchedState[0];
      var setTouched = touchedState[1];
      var savingState = React.useState(false);
      var saving = savingState[0];
      var setSaving = savingState[1];
      var messageState = React.useState("");
      var message = messageState[0];
      var setMessage = messageState[1];
      var failedState = React.useState(false);
      var failed = failedState[0];
      var setFailed = failedState[1];

      React.useEffect(function () {
        if (!ready || touched) return;
        setDraft(null);
      }, [ready, revision, touched]);

      var view = draft === null ? current : draft;
      var edit = function (patch) {
        setDraft(Object.assign({}, view, patch));
        setTouched(true);
        setMessage("");
        setFailed(false);
      };
      var discard = function () {
        setDraft(null);
        setTouched(false);
        setMessage("");
        setFailed(false);
      };
      var save = function () {
        if (saving || !ready || !touched || !writable) return;
        if (!isFinite(view.maxChars) || view.maxChars < 200 || view.maxChars > HARD_MAX_CHARS
          || Math.floor(view.maxChars) !== view.maxChars) {
          setMessage(t("settings.invalidChars"));
          setFailed(true);
          return;
        }
        var ops = [];
        if (view.maxChars !== current.maxChars) ops.push({ op: "set", path: ["maxChars"], value: view.maxChars });
        if (view.includeOrigin !== current.includeOrigin) ops.push({ op: "set", path: ["includeOrigin"], value: view.includeOrigin });
        if (view.probeUrl !== current.probeUrl) ops.push({ op: "set", path: ["probeUrl"], value: view.probeUrl });
        if (ops.length === 0) { setTouched(false); return; }
        setSaving(true);
        setMessage("");
        setFailed(false);
        Promise.resolve(scope.mutate(ops, revision === -1 ? undefined : revision)).then(function (accepted) {
          if (!accepted) throw new Error("settings write was rejected");
          setDraft(null);
          setTouched(false);
          setMessage(t("settings.saved"));
        }).catch(function () {
          setMessage(t("settings.saveFailed"));
          setFailed(true);
        }).then(function () { setSaving(false); }, function () { setSaving(false); });
      };

      var body;
      if (snapshot === null || snapshot === undefined || snapshot.status === "loading") {
        body = h("p", { className: "dcu-note" }, t("settings.loading"));
      } else if (!ready) {
        body = h("p", { className: "dcu-note" }, t("settings.unavailable"));
      } else {
        body = h(React.Fragment, null,
          h("div", { className: "dts-field" },
            h("div", { className: "dts-field-head" },
              h("span", { className: "dts-label" }, t("settings.maxChars")),
              userOverrides(snapshot, "maxChars") ? h("span", { className: "dts-badge" }, t("settings.overridden")) : null),
            h("input", {
              className: "dcu-number",
              type: "number",
              min: 200,
              max: 40000,
              step: 100,
              value: view.maxChars,
              disabled: saving,
              onChange: function (event) {
                var next = Number(event.target.value);
                edit({ maxChars: isFinite(next) ? next : view.maxChars });
              },
            }),
            h("p", { className: "dts-hint" }, t("settings.maxCharsHint"))),
          h("div", { className: "dts-field" },
            h("div", { className: "dts-field-head" },
              h("span", { className: "dts-label" }, t("settings.includeOrigin")),
              userOverrides(snapshot, "includeOrigin") ? h("span", { className: "dts-badge" }, t("settings.overridden")) : null),
            h("label", { className: "dts-check" },
              h("input", {
                type: "checkbox",
                checked: view.includeOrigin === true,
                disabled: saving,
                onChange: function (event) { edit({ includeOrigin: event.target.checked }); },
              }),
              t("settings.includeOrigin")),
            h("p", { className: "dts-hint" }, t("settings.includeOriginHint"))),
          h("div", { className: "dts-field" },
            h("div", { className: "dts-field-head" },
              h("span", { className: "dts-label" }, t("settings.probeUrl")),
              userOverrides(snapshot, "probeUrl") ? h("span", { className: "dts-badge" }, t("settings.overridden")) : null),
            h("input", {
              className: "dcu-text",
              type: "text",
              value: view.probeUrl,
              placeholder: "https://…",
              disabled: saving,
              onChange: function (event) { edit({ probeUrl: event.target.value }); },
            }),
            h("p", { className: "dts-hint" }, t("settings.probeUrlHint"))),
          writable ? null : h("p", { className: "dcu-note" }, t("settings.readOnly")),
          h("div", { className: "dts-footer" },
            h("p", { className: "dts-message", "data-error": failed }, message),
            h("button", { type: "button", className: "dts-button", disabled: saving || !touched, onClick: discard }, t("settings.discard")),
            h("button", { type: "button", className: "dts-button dts-button-primary", disabled: saving || !touched || !writable, onClick: save }, t(saving ? "settings.saving" : "settings.save"))),
        );
      }
      return h("section", { className: "dcu-section" },
        h("div", { className: "dcu-section-head" },
          h("h3", { className: "dcu-section-title" }, t("title")),
          h("p", { className: "dcu-section-desc" }, t("description"))),
        body);
    }

    function apply(ctx, config) {
      var options = readOptions(config);
      var forms = ctx.configForms;
      var scope = forms === null || forms === undefined ? null : forms.get(SETTINGS_NAMESPACE);
      var syncOptions = function () {
        if (scope === null || scope === undefined || typeof scope.getSnapshot !== "function") return;
        var snapshot = scope.getSnapshot();
        if (snapshot === null || typeof snapshot !== "object" || snapshot.status !== "ready") return;
        if (snapshot.value === null || typeof snapshot.value !== "object") return;
        options = readOptions({
          maxChars: snapshot.value.maxChars === undefined ? options.maxChars : snapshot.value.maxChars,
          includeOrigin: snapshot.value.includeOrigin === undefined ? options.includeOrigin : snapshot.value.includeOrigin,
          probeUrl: snapshot.value.probeUrl === undefined ? options.probeUrl : snapshot.value.probeUrl,
        });
      };
      if (scope !== null && scope !== undefined) {
        ctx.effect(function () { return scope.subscribe(syncOptions); }, "dsh-chat-ui: quote options");
        syncOptions();
      }
      installStyles();

      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en });
      }, "dsh-chat-ui: quote dictionaries");
      var t = ctx.locale.bind(NS);

      /** Reference source: routing key for chip.source and the submit-time codec owner. */
      var source = {
        trigger: "@",
        name: SOURCE,
        order: 1000,
        showGroupTitle: false,
        candidates: function () { return Promise.resolve(EMPTY); },
        openReference: function (session, reference) {
          return scrollToQuote(reference ? reference.ref : undefined);
        },
        codec: {
          clipboardText: function (ref) { return labelFor(readQuote(ref), t); },
          serialize: function (ref) { return Promise.resolve(formatForModel(readQuote(ref), options)); },
        },
      };
      ctx.effect(function () {
        return ctx.inputTriggers.registerSource(source);
      }, "dsh-chat-ui: quote reference source");

      ctx.effect(function () {
        return ctx.slots.inject("conversation.input.dock", function () {
          return ctx.slots.register({
            name: "conversation.input.dock",
            id: DOCK_ID,
            order: DOCK_ORDER,
            locale: NS,
            inject: function (sessionId) {
              return {
                insertQuote: function (quote) {
                  return insertQuoteChip(ctx, sessionId, quote, options, t);
                },
                warn: function (message, level) {
                  notify(ctx, sessionId, level === "info" ? "info" : "error", message);
                },
              };
            },
          }, QuoteDock);
        });
      }, "dsh-chat-ui: quote composer dock");

      /** Debug handle: lets the Web console drive the same insertion path by hand. */
      if (typeof window !== "undefined") {
        window.__DSH_QUOTE_REF__ = {
          version: "0.1.0",
          source: SOURCE,
          insert: function (sessionId, text, meta) {
            var quote = {
              text: text,
              turn: meta && meta.turn,
              role: meta && meta.role,
              nodeKey: meta && meta.nodeKey,
              at: Date.now(),
            };
            return insertQuoteChip(ctx, sessionId, quote, options, t);
          },
          read: function (ref) { return readQuote(ref); },
          probe: function () { return readSelection(window, document); },
          format: function (ref) { return formatForModel(readQuote(ref), options); },
        };
      }

      if (options.probeUrl !== "") sendProbe(options.probeUrl, "loaded");
    }

    exports.apply = apply;
    exports.inject = ["slots", "locale", "inputTriggers", "conversation", "sessions"];
    exports.SettingsSection = QuoteRefSettingsSection;
    exports.__test = {
      NS: NS,
      SOURCE: SOURCE,
      zh: zh,
      en: en,
      encodeQuote: encodeQuote,
      readQuote: readQuote,
      labelFor: labelFor,
      formatForModel: formatForModel,
      readSelection: readSelection,
      buildChip: buildChip,
      insertQuoteChip: insertQuoteChip,
      readOptions: readOptions,
      QuoteDock: QuoteDock,
      apply: apply,
      inject: ["slots", "locale", "inputTriggers", "conversation", "sessions"],
    };
    return module.exports;
    })();

    // ===== section: scroll =====
    const scroll = (() => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");

    const SETTINGS_NAMESPACE = "chat-ui";
    const LOCALE_NAMESPACE = "chat-ui.scroll";
    const STYLE_CSS_ID = "dsh-chat-ui/scroll";
    const MAX_HEIGHT_VARIABLE = "--dts-max-height";
    const FOLLOW_BOTTOM_THRESHOLD_PX = 25;

    const DEFAULTS = { maxHeightVh: 40, autoFollow: true };

    const zh = {
      title: "思考块滚动窗口",
      description: "展开的思考正文限制高度并可滚动，流式输出时自动跟随最新内容。",
      expand: "展开设置",
      collapse: "收起设置",
      loading: "正在读取配置…",
      unavailable: "当前部署没有提供此配置命名空间。",
      maxHeight: "展开限高",
      maxHeightHint: "展开后的思考正文最高占用的视口高度（20–80vh）。",
      autoFollow: "流式时自动跟随",
      autoFollowHint: "思考仍在生成且已展开时自动滚到最新内容；手动上滚会暂停，滚回底部恢复。",
      overridden: "已覆盖",
      save: "保存",
      saving: "保存中…",
      discard: "放弃修改",
      saved: "设置已保存。",
      saveFailed: "保存失败，请检查配置或服务日志。",
    };

    const en = {
      title: "Thinking scroll window",
      description: "Expanded reasoning text is capped and scrollable, following the stream live.",
      expand: "Expand settings",
      collapse: "Collapse settings",
      loading: "Loading settings…",
      unavailable: "This deployment does not expose the settings namespace.",
      maxHeight: "Expanded height cap",
      maxHeightHint: "Maximum viewport height for expanded reasoning text (20–80vh).",
      autoFollow: "Follow while streaming",
      autoFollowHint: "Keep the latest reasoning visible while it streams; scrolling up pauses, returning to the bottom resumes.",
      overridden: "Overridden",
      save: "Save",
      saving: "Saving…",
      discard: "Discard changes",
      saved: "Settings saved.",
      saveFailed: "Save failed. Check the configuration or service logs.",
    };

    const styles = `
[data-variant="think"][data-expanded] > div > div:last-child,
[data-variant="think"][data-expanded] [class$="_thinkBody"] {
  max-height: var(--dts-max-height, 40vh);
  overflow-y: auto;
}
.dts-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:12px;list-style:none;transition:border-color .16s,background .16s}
.dts-card:hover,.dts-card[data-open=true]{border-color:var(--dsw-alias-label-dimmed)}
.dts-card[data-open=true]{background:var(--dsw-alias-bg-layer-2)}
.dts-header{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:transparent;border:0;border-radius:12px;display:flex;align-items:center;gap:12px;padding:14px 16px}
.dts-header:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dts-head-text{display:flex;min-width:0;flex:1;flex-direction:column;gap:4px}
.dts-name{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}
.dts-description{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}
.dts-chevron{color:var(--dsw-alias-label-tertiary);font-size:16px;transition:transform .16s}
.dts-card[data-open=true] .dts-chevron{transform:rotate(180deg)}
.dts-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding:4px 0 8px}
.dts-status{color:var(--dsw-alias-label-tertiary);margin:12px 0;font-size:12px;line-height:1.5}
.dts-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.dts-field+.dts-field{border-top:1px solid var(--dsw-alias-border-l2)}
.dts-field-head{display:flex;align-items:center;gap:8px}
.dts-label{min-width:0;flex:1;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:1.5}
.dts-badge{white-space:nowrap;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;padding:1px 8px;font-size:11px;line-height:17px}
.dts-hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}
.dts-range-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center}
.dts-range{width:100%;accent-color:var(--dsw-alias-brand-primary)}
.dts-value{white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:13px;font-variant-numeric:tabular-nums}
.dts-check{display:flex;align-items:center;gap:9px;color:var(--dsw-alias-label-primary);font-size:13px}
.dts-check input{width:16px;height:16px}
.dts-footer{border-top:1px solid var(--dsw-alias-border-l2);display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 0 4px}
.dts-message{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dts-message[data-error=true]{color:var(--dsw-alias-label-error)}
.dts-button{appearance:none;font:inherit;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);padding:5px 14px;font-size:13px;line-height:1.5}
.dts-button-primary{border-color:transparent;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}
.dts-button:disabled{opacity:.4;cursor:default}
`;

    function installStyles() {
      if (typeof document === "undefined") return;
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_CSS_ID)}]`) !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-chat-ui";
      tag.dataset.pluginCss = STYLE_CSS_ID;
      tag.textContent = styles;
      document.head.appendChild(tag);
    }

    function normalizeConfig(value) {
      const source = value !== null && typeof value === "object" ? value : {};
      const height = Number(source.maxHeightVh);
      return {
        maxHeightVh: Number.isFinite(height)
          ? Math.min(80, Math.max(20, Math.round(height)))
          : DEFAULTS.maxHeightVh,
        autoFollow: source.autoFollow === undefined ? DEFAULTS.autoFollow : source.autoFollow === true,
      };
    }

    let currentConfig = normalizeConfig(null);

    function applyConfigToDom() {
      if (typeof document === "undefined") return;
      document.documentElement.style.setProperty(MAX_HEIGHT_VARIABLE, `${currentConfig.maxHeightVh}vh`);
    }

    // The reasoning body is the last child div inside the DisclosureRow shell:
    // root[data-variant="think"][data-expanded] > shell > (header row, body).
    // The CSS-module class suffix ("_thinkBody") is the more stable signal and
    // is tried first; the structural path stays as a fallback for a shell whose
    // class naming changes.
    function bodyElementOf(block) {
      const semantic = block.querySelector('[class$="_thinkBody"]');
      if (semantic !== null) return semantic;
      return block.querySelector(":scope > div > div:last-child");
    }

    function isNearBottom(el) {
      return el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_BOTTOM_THRESHOLD_PX;
    }

    // The shipped UI pins only the outer conversation scroller to the bottom;
    // once the body is height-capped, streaming text accumulates out of view.
    // Each expanded body gets a stickiness state machine: content mutations pin
    // it to the bottom while "following"; a user scroll event that leaves the
    // bottom clears the flag, scrolling back to the bottom restores it. A
    // geometric near-bottom check alone cannot distinguish "user scrolled up"
    // from "a large streamed chunk pushed the bottom away", which would stop
    // the follow permanently after one burst.
    function startFollowWatcher() {
      if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
        return () => {};
      }

      const watchers = new Map();
      const PIN_EVENT_GUARD_MS = 80;

      const watchBody = (body, running) => {
        if (watchers.has(body)) return;
        const state = { following: running === true, lastPinAt: 0 };
        const onScroll = () => {
          if (Date.now() - state.lastPinAt < PIN_EVENT_GUARD_MS) return;
          state.following = isNearBottom(body);
        };
        const pin = () => {
          state.lastPinAt = Date.now();
          body.scrollTop = body.scrollHeight;
        };
        const observer = new MutationObserver(() => {
          if (body.isConnected !== true || currentConfig.autoFollow !== true) return;
          if (!state.following) return;
          pin();
        });
        body.addEventListener("scroll", onScroll, { passive: true });
        observer.observe(body, { childList: true, characterData: true, subtree: true });
        watchers.set(body, { observer, onScroll });
        if (state.following) pin();
      };

      const rescan = () => {
        for (const block of document.querySelectorAll('[data-variant="think"][data-expanded]')) {
          const body = bodyElementOf(block);
          if (body !== null) watchBody(body, block.dataset.state === "running");
        }
        for (const [body, { observer, onScroll }] of watchers) {
          if (body.isConnected !== true) {
            observer.disconnect();
            body.removeEventListener("scroll", onScroll);
            watchers.delete(body);
          }
        }
      };

      const documentObserver = new MutationObserver(rescan);
      documentObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-expanded", "data-state"],
      });
      rescan();

      return () => {
        documentObserver.disconnect();
        for (const [body, { observer, onScroll }] of watchers) {
          observer.disconnect();
          body.removeEventListener("scroll", onScroll);
        }
        watchers.clear();
      };
    }

    function useScopeSnapshot(scope) {
      return React.useSyncExternalStore(
        (listener) => scope.subscribe(listener),
        () => scope.getSnapshot(),
        () => scope.getSnapshot(),
      );
    }

    function userOverrides(snapshot, key) {
      return snapshot.user !== null
        && typeof snapshot.user === "object"
        && Object.hasOwn(snapshot.user, key);
    }

    /** 设置页里的「思考块滚动窗口」一节（由合并后的设置卡渲染）。 */
    function ThinkingScrollSettingsSection({ scope, t }) {
      const snapshot = useScopeSnapshot(scope) ?? { status: "loading", value: null };
      const [draft, setDraft] = React.useState(() => normalizeConfig(scope.getSnapshot().value));
      const [touched, setTouched] = React.useState(false);
      const [saving, setSaving] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const [failed, setFailed] = React.useState(false);

      const edit = (key, value) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setTouched(true);
        setMessage("");
        setFailed(false);
      };

      React.useEffect(() => {
        if (snapshot.status !== "ready" || touched) return;
        setDraft(normalizeConfig(snapshot.value));
      }, [snapshot.status, snapshot.revision, touched]);

      const baseline = normalizeConfig(snapshot.value);
      const ready = snapshot.status === "ready";
      const dirty = ready
        && (draft.maxHeightVh !== baseline.maxHeightVh || draft.autoFollow !== baseline.autoFollow);

      const discard = () => {
        setDraft(normalizeConfig(scope.getSnapshot().value));
        setTouched(false);
        setMessage("");
        setFailed(false);
      };

      const save = async () => {
        if (saving || !dirty || !ready) return;
        setSaving(true);
        setMessage("");
        setFailed(false);
        try {
          if (draft.maxHeightVh !== baseline.maxHeightVh) {
            if (!(await scope.set("maxHeightVh", draft.maxHeightVh))) throw new Error("settings write was rejected");
          }
          if (draft.autoFollow !== baseline.autoFollow) {
            if (!(await scope.set("autoFollow", draft.autoFollow))) throw new Error("settings write was rejected");
          }
          const accepted = normalizeConfig(scope.getSnapshot().value);
          setDraft(accepted);
          setTouched(false);
          setMessage(t("saved"));
        } catch {
          setMessage(t("saveFailed"));
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };

      let body;
      if (snapshot.status === "loading") {
        body = React.createElement("p", { className: "dts-status" }, t("loading"));
      } else if (!ready) {
        body = React.createElement("p", { className: "dts-status" }, t("unavailable"));
      } else {
        body = React.createElement(
          React.Fragment,
          null,
          React.createElement(
            "div",
            { className: "dts-field" },
            React.createElement(
              "div",
              { className: "dts-field-head" },
              React.createElement("span", { className: "dts-label" }, t("maxHeight")),
              userOverrides(snapshot, "maxHeightVh")
                ? React.createElement("span", { className: "dts-badge" }, t("overridden"))
                : null,
            ),
            React.createElement(
              "div",
              { className: "dts-range-row" },
              React.createElement("input", {
                className: "dts-range",
                type: "range",
                min: 20,
                max: 80,
                step: 1,
                value: draft.maxHeightVh,
                disabled: saving,
                onChange: (event) => edit("maxHeightVh", Number(event.target.value)),
              }),
              React.createElement("span", { className: "dts-value" }, `${draft.maxHeightVh} vh`),
            ),
            React.createElement("p", { className: "dts-hint" }, t("maxHeightHint")),
          ),
          React.createElement(
            "div",
            { className: "dts-field" },
            React.createElement(
              "div",
              { className: "dts-field-head" },
              React.createElement("span", { className: "dts-label" }, t("autoFollow")),
              userOverrides(snapshot, "autoFollow")
                ? React.createElement("span", { className: "dts-badge" }, t("overridden"))
                : null,
            ),
            React.createElement(
              "label",
              { className: "dts-check" },
              React.createElement("input", {
                type: "checkbox",
                checked: draft.autoFollow === true,
                disabled: saving,
                onChange: (event) => edit("autoFollow", event.target.checked),
              }),
              t("autoFollow"),
            ),
            React.createElement("p", { className: "dts-hint" }, t("autoFollowHint")),
          ),
          React.createElement(
            "div",
            { className: "dts-footer" },
            React.createElement(
              "p",
              { className: "dts-message", "data-error": failed },
              message,
            ),
            React.createElement("button", {
              type: "button",
              className: "dts-button",
              disabled: saving || !dirty,
              onClick: discard,
            }, t("discard")),
            React.createElement("button", {
              type: "button",
              className: "dts-button dts-button-primary",
              disabled: saving || !dirty,
              onClick: save,
            }, t(saving ? "saving" : "save")),
          ),
        );
      }

      return React.createElement(
        "section",
        { className: "dcu-section" },
        React.createElement(
          "div",
          { className: "dcu-section-head" },
          React.createElement(
            "h3",
            { className: "dcu-section-title" },
            t("title"),
          ),
          React.createElement(
            "p",
            { className: "dcu-section-desc" },
            t("description"),
          ),
        ),
        React.createElement("div", { className: "dcu-section-body" }, body),
      );
    }

    const inject = ["slots", "locale", "configForms"];

    function syncFromScope(scope) {
      const snapshot = scope.getSnapshot();
      if (snapshot === null || typeof snapshot !== "object" || snapshot.status !== "ready") return;
      currentConfig = normalizeConfig({ ...currentConfig, ...snapshot.value });
      applyConfigToDom();
    }

    function configValue(entry) {
      if (entry === null || typeof entry !== "object") return entry;
      if (typeof entry.get === "function") return entry.get();
      return entry;
    }

    function apply(ctx, config) {
      const source = config ?? {};
      currentConfig = normalizeConfig({
        ...DEFAULTS,
        maxHeightVh: configValue(source.maxHeightVh),
        autoFollow: configValue(source.autoFollow),
      });
      installStyles();
      applyConfigToDom();
      ctx.effect(() => ctx.locale.register(LOCALE_NAMESPACE, { zh, en }), "dsh-chat-ui: scroll locale");
      const scope = ctx.configForms.get(SETTINGS_NAMESPACE);
      ctx.effect(() => scope.subscribe(() => syncFromScope(scope)), "dsh-chat-ui: scroll settings sync");
      syncFromScope(scope);
      ctx.effect(() => startFollowWatcher(), "dsh-chat-ui: scroll follow watcher");
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.SettingsSection = ThinkingScrollSettingsSection;
    exports.__test = { bodyElementOf };
    return module.exports;
    })();

    // ===== section: stats =====
    const stats = (() => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;

    /** 设置命名空间与行 id 一致（三节共用；价格表就存在这里）。 */
    const SETTINGS_NAMESPACE = "chat-ui";
    /** 「插件」页里本插件那一行的配置入口 key：<包名>#<行 id>。 */
    const ROW_KEY = "dsh-chat-ui#chat-ui";
    /** 统计条自己的 locale 命名空间。 */
    const LOCALE_NAMESPACE = "chat-ui.stats";
    /** 汇总线在 turnTail 里的条目 id。 */
    const TAIL_ID = "turn-stats";
    /** 注入样式的标记，重复 apply 时不重复插入。 */
    const STYLE_ID = "dsh-chat-ui/stats";
    /** 读取「当前配置了哪些模型」用的只读命名空间（llm-pi-ai 的供应商/模型表）。 */
    const CATALOG_NAMESPACE = "llm-pi-ai";
    /** 宿主 `turnStats` 会话投影的键：按轮的四桶 token、路由、实际强度与均速。 */
    const TURN_STATS_PROJECTION = "turnStats";

    /** 汇总线用的小数位等显示默认值，和宿主 Config 的默认值保持一致。 */
    const DEFAULTS = {
      showModel: true,
      showEffort: true,
      showSpeed: true,
      showDuration: true,
      showTokens: true,
      showCache: true,
      showCost: true,
      costDecimals: 4,
      currency: "$",
    };

    const SHOW_FIELDS = [
      "showModel", "showEffort", "showSpeed", "showDuration", "showTokens", "showCache", "showCost",
    ];

    /** 开关字段 → 字典里对应的短标签。 */
    const SHOW_LABELS = {
      showModel: "model",
      showEffort: "effort",
      showSpeed: "speed",
      showDuration: "duration",
      showTokens: "tokens",
      showCache: "cache",
      showCost: "cost",
    };

    const zh = {
      title: "回复统计条",
      description: "每条回复下方显示模型、强度、均速、用时、总 Token、缓存命中率与本次花费。",
      model: "模型",
      effort: "强度",
      speed: "均速",
      duration: "用时",
      tokens: "总 Token",
      cache: "缓存",
      cost: "花费",
      costUnpriced: "该模型还没有配置单价：插件 → 对话区增强 → 配置",
      loading: "正在读取配置…",
      unavailable: "当前部署没有提供此配置命名空间。",
      readOnly: "当前 profile 不接受写入。",
      priceUnit: "单价单位：美元 / 每百万 token。键可以写 provider/model（精确）、model（同模型通用）或 *（兜底）；缓存读/写留空则按输入价计。",
      colModel: "模型键",
      colInput: "输入",
      colCacheRead: "缓存读",
      colCacheWrite: "缓存写",
      colOutput: "输出",
      modelPlaceholder: "deepseek/deepseek-v4.1-flash",
      unset: "同输入价",
      empty: "还没有配置任何单价，汇总线里的花费会显示「—」。",
      addRow: "添加一行",
      fillCatalog: "补齐当前配置里的模型",
      noCatalog: "读不到 llm-pi-ai 的模型表。",
      removeRow: "删除这一行",
      summary: "价格表已配置 {count} 个模型",
      summaryEmpty: "价格表还没有配置单价",
      display: "汇总线显示项",
      decimals: "花费小数位",
      currency: "货币符号",
      save: "保存",
      saving: "保存中…",
      discard: "放弃修改",
      saved: "设置已保存。",
      saveFailed: "保存失败，请检查配置或服务日志。",
      duplicateKey: "模型键「{key}」重复了。",
      invalidPrice: "模型「{key}」的输入/输出单价必须是非负数字。",
    };

    const en = {
      title: "Reply statistics strip",
      description: "Shows a statistics band under each reply: model, effort, decode speed, duration, tokens, cache hit rate and the cost of that turn.",
      model: "Model",
      effort: "Effort",
      speed: "Speed",
      duration: "Time",
      tokens: "Tokens",
      cache: "Cache",
      cost: "Cost",
      costUnpriced: "No price configured for this model: Plugins → Chat surface enhancements → Configure",
      loading: "Loading settings…",
      unavailable: "This deployment does not expose the settings namespace.",
      readOnly: "This profile does not accept writes.",
      priceUnit: "Prices are USD per 1M tokens. Keys may be provider/model (exact), model (any provider), or * (fallback); empty cache read/write prices fall back to input.",
      colModel: "Model key",
      colInput: "Input",
      colCacheRead: "Cache read",
      colCacheWrite: "Cache write",
      colOutput: "Output",
      modelPlaceholder: "deepseek/deepseek-v4.1-flash",
      unset: "= input",
      empty: "No prices yet, so the strip shows — for cost.",
      addRow: "Add row",
      fillCatalog: "Add models from the current configuration",
      noCatalog: "Cannot read the llm-pi-ai model list.",
      removeRow: "Remove this row",
      summary: "{count} model prices configured",
      summaryEmpty: "No model prices configured yet",
      display: "Strip fields",
      decimals: "Cost decimals",
      currency: "Currency symbol",
      save: "Save",
      saving: "Saving…",
      discard: "Discard",
      saved: "Settings saved.",
      saveFailed: "Save failed. Check the configuration or service logs.",
      duplicateKey: "Model key \"{key}\" is duplicated.",
      invalidPrice: "Model \"{key}\" needs non-negative numeric input and output prices.",
    };

    const styles = `
.dtn{container-type:inline-size;display:flex;flex-wrap:wrap;align-items:center;min-width:0;margin:4px 0 -8px;padding:6px 12px 6px 16px;border:1px solid transparent;border-radius:999px;background:linear-gradient(96deg,#FFE4F2 0%,#F6DFF3 26%,#EFE3FA 52%,#EFE0F1 65%,#F8E5EA 78%,#FEEBDD 100%) padding-box,linear-gradient(96deg,rgba(226,164,204,.35),rgba(199,160,224,.5) 52%,rgba(232,186,150,.35) 100%) border-box;box-shadow:0 1px 2px rgba(170,120,160,.10),inset 0 1px 0 rgba(255,255,255,.7);color:#705978;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(18px + var(--dsh-content-font-delta-secondary,0px));font-variant-numeric:tabular-nums}
.dtn-item{display:inline-flex;align-items:baseline;gap:5px;min-width:0;white-space:nowrap}
.dtn-item + .dtn-item::before{content:"";display:inline-block;flex:none;width:7px;height:7px;margin:0 7px;align-self:center;background:#DC8FBB;-webkit-mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'/%3E</svg>") center/contain no-repeat;mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'/%3E</svg>") center/contain no-repeat}
.dtn-label{color:#705978}
.dtn-value{color:#9C3865;font-weight:600;overflow:hidden;text-overflow:ellipsis}
.dtn-value[data-kind=cache]{color:#226C59}
.dtn-value[data-kind=cost]{color:#70479E}
.dtn-value[data-missing=true]{opacity:.55;font-weight:400}
.dtn-flower{flex:none;align-self:center;width:44px;height:33px;margin:-5px -4px -5px auto;pointer-events:none;filter:drop-shadow(0 1px 1px rgba(180,120,160,.18))}
@container (max-width: 760px){.dtn-flower{display:none}}
body[data-ds-dark-theme] .dtn{background:linear-gradient(96deg,#3D2433 0%,#38273B 26%,#2F2B48 54%,#3A2832 78%,#412B21 100%) padding-box,linear-gradient(96deg,rgba(228,172,208,.30),rgba(180,150,220,.34) 54%,rgba(240,194,160,.26)) border-box;box-shadow:0 1px 2px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.05);color:#C7ABCE}
body[data-ds-dark-theme] .dtn-label{color:#C7ABCE}
body[data-ds-dark-theme] .dtn-value{color:#F2A6C8}
body[data-ds-dark-theme] .dtn-value[data-kind=cache]{color:#74D4B3}
body[data-ds-dark-theme] .dtn-value[data-kind=cost]{color:#C3A7F4}
body[data-ds-dark-theme] .dtn-item + .dtn-item::before{background:#B1658F}
.dtn-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:12px;padding:14px 16px;margin:12px 0}
.dtn-note{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.6;margin:8px 0}
.dtn-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.6;margin:0 0 12px}
.dtn-table{display:flex;flex-direction:column;gap:6px;min-width:0}
.dtn-tr{display:grid;grid-template-columns:minmax(140px,1.6fr) repeat(4,minmax(64px,1fr)) 28px;gap:8px;align-items:center;min-width:0}
.dtn-thead{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5}
.dtn-input,.dtn-number{appearance:none;width:100%;min-width:0;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:5px 8px;font-variant-numeric:tabular-nums}
.dtn-input:focus-visible,.dtn-number:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dtn-input::placeholder,.dtn-number::placeholder{color:var(--dsw-alias-label-dimmed)}
.dtn-remove{appearance:none;font:inherit;font-size:15px;line-height:1;color:var(--dsw-alias-label-tertiary);background:transparent;border:0;border-radius:6px;padding:4px 0;cursor:pointer}
.dtn-remove:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dtn-row-actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 0}
.dtn-switches{display:flex;flex-wrap:wrap;gap:6px 16px;margin:14px 0 0;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dtn-check{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dtn-scalars{display:flex;flex-wrap:wrap;gap:12px 20px;margin:12px 0 0}
.dtn-field{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary)}
.dtn-field .dtn-number{width:72px}
.dtn-footer{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:16px 0 0}
.dtn-message{flex:1;min-width:120px;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dtn-message[data-error="true"]{color:var(--dsw-alias-state-error-primary)}
.dtn-button{appearance:none;font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 12px;cursor:pointer}
.dtn-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dtn-button:disabled{opacity:.5;cursor:default}
.dtn-button-primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-label-on-color)}
`;

    // ---------------------------------------------------------------- 数字格式

    /** Token 数：517 / 12.2K / 1.2M。 */
    function formatTokens(value) {
      if (!Number.isFinite(value) || value <= 0) return "0";
      const scaled = (candidate) => (candidate >= 100
        ? String(Math.round(candidate))
        : String(Math.round(candidate * 10) / 10));
      if (value < 1000) return String(Math.round(value));
      if (value < 1000000) return scaled(value / 1000) + "K";
      return scaled(value / 1000000) + "M";
    }

    /** 时长：840ms / 12.4s / 1m12s / 1h05m。 */
    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return null;
      if (ms < 1000) return String(Math.round(ms)) + "ms";
      const seconds = ms / 1000;
      if (seconds < 60) return String(Math.round(seconds * 10) / 10) + "s";
      const total = Math.round(seconds);
      const minutes = Math.floor(total / 60);
      const rest = total % 60;
      if (minutes < 60) {
        return rest === 0 ? minutes + "m" : minutes + "m" + String(rest).padStart(2, "0") + "s";
      }
      const hours = Math.floor(minutes / 60);
      const restMinutes = minutes % 60;
      return restMinutes === 0
        ? hours + "h"
        : hours + "h" + String(restMinutes).padStart(2, "0") + "m";
    }

    /** 均速：29.5 tok/s。 */
    function formatSpeed(value) {
      if (!Number.isFinite(value) || value <= 0) return null;
      const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
      return rounded + " tok/s";
    }

    /**
     * 缓存命中率：缓存读 token / prompt token。
     * 只要有未命中部分就绝不显示 100%。
     */
    function formatCacheHit(cacheReadTokens, promptTokens) {
      if (!Number.isFinite(cacheReadTokens) || !Number.isFinite(promptTokens) || promptTokens <= 0) {
        return null;
      }
      const missed = promptTokens - cacheReadTokens;
      if (missed <= 0) return "100%";
      const percent = (cacheReadTokens / promptTokens) * 100;
      if (!(percent > 0)) return "0%";
      return String(Math.min(99.9, Math.round(percent * 10) / 10)) + "%";
    }

    /** 花费：按配置的小数位；小于可读下限时用「<」标出。 */
    function formatCost(value, decimals, currency) {
      if (!Number.isFinite(value)) return null;
      const digits = Number.isInteger(decimals) && decimals >= 0 && decimals <= 6 ? decimals : 4;
      const symbol = typeof currency === "string" && currency !== "" ? currency : "$";
      const threshold = Math.pow(10, -digits);
      if (value > 0 && value < threshold) return "<" + symbol + threshold.toFixed(digits);
      return symbol + value.toFixed(digits);
    }

    // ---------------------------------------------------------------- 价格表

    /** 读一个非负有限数，其余一律 null。 */
    function priceNumber(value) {
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    }

    /** token 桶的安全读取：缺省与非正数都按 0 计。 */
    function tokenCount(value) {
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    }

    /**
     * 查单价：`provider/model` → `model` → `*`，取第一条 input 与 output 都配了的。
     * 缓存读写缺省时按 input 价计。
     */
    function priceFor(prices, provider, model) {
      if (prices === null || prices === undefined || typeof prices !== "object") return null;
      const keys = [];
      if (typeof provider === "string" && provider !== "" && typeof model === "string" && model !== "") {
        keys.push(provider + "/" + model);
      }
      if (typeof model === "string" && model !== "") keys.push(model);
      keys.push("*");
      for (const key of keys) {
        if (!Object.hasOwn(prices, key)) continue;
        const entry = prices[key];
        if (entry === null || typeof entry !== "object") continue;
        const input = priceNumber(entry.input);
        const output = priceNumber(entry.output);
        if (input === null || output === null) continue;
        return {
          input,
          output,
          cacheRead: priceNumber(entry.cacheRead) ?? input,
          cacheWrite: priceNumber(entry.cacheWrite) ?? input,
        };
      }
      return null;
    }

    /** 一轮花费（美元）：四桶 token 各乘单价，再除以百万。 */
    function costOf(usage, price) {
      if (usage === null || usage === undefined || price === null || price === undefined) return null;
      const total = tokenCount(usage.uncachedInputTokens) * price.input
        + tokenCount(usage.cacheReadTokens) * price.cacheRead
        + tokenCount(usage.cacheWriteTokens) * price.cacheWrite
        + tokenCount(usage.outputTokens) * price.output;
      return Number.isFinite(total) ? total / 1000000 : null;
    }

    /** 花费构成说明，挂在花费那一项的 title 上（不弹窗也能看到怎么算的）。 */
    function costBreakdown(usage, price, currency) {
      if (usage === null || usage === undefined || price === null || price === undefined) return undefined;
      const symbol = typeof currency === "string" && currency !== "" ? currency : "$";
      const parts = [
        ["input", tokenCount(usage.uncachedInputTokens), price.input],
        ["cacheRead", tokenCount(usage.cacheReadTokens), price.cacheRead],
        ["cacheWrite", tokenCount(usage.cacheWriteTokens), price.cacheWrite],
        ["output", tokenCount(usage.outputTokens), price.output],
      ]
        .filter(([, tokens]) => tokens > 0)
        .map(([name, tokens, unit]) => name + " " + formatTokens(tokens) + " × " + symbol + unit + "/M");
      return parts.length === 0 ? undefined : parts.join("\n");
    }

    // ---------------------------------------------------------------- 会话数据

    /** 从 Location 数据里安全地取一个投影值。 */
    function locationData(holder, key) {
      if (holder === null || holder === undefined) return undefined;
      const store = holder.data;
      if (store === null || store === undefined || typeof store.get !== "function") return undefined;
      return store.get(key);
    }

    /** 四桶 token 之和；带精确 totalTokens 的聚合值优先用它。 */
    function totalTokensOf(usage) {
      if (usage === null || usage === undefined || typeof usage !== "object") return null;
      if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)) return usage.totalTokens;
      const total = tokenCount(usage.uncachedInputTokens)
        + tokenCount(usage.cacheReadTokens)
        + tokenCount(usage.cacheWriteTokens)
        + tokenCount(usage.outputTokens);
      return total > 0 ? total : null;
    }

    /**
     * 汇总这一轮要用的所有事实。缺项一律 null（对应段落不渲染）。
     *
     * 数据来源：
     *   1. `statsEntry`：宿主 `turnStats` 投影（0.3.0-rc.2 起）。它直接折叠原始事件流，
     *      所以重试失败尝试、首步缺缓存桶、适配器默认强度、重载后首 token 时间、
     *      以及没配进价格的模型别名，都能拿到准确值；
     *   2. 兜底：`turn-tail.tokenUsage` + `modelSelection`。投影缺席（旧宿主/热重载未重启）
     *      时模型、Token、缓存与花费仍可显示；均速与默认强度只能等投影恢复——0.4.0-rc.1
     *      起 `assistant-step.finalNode` 不再携带 `timing`，客户端没有实时速度兜底。
     *
     * @param turn - turnTail 槽给的 TurnLocation。
     * @param selection - 归一化后的当前模型选择 {provider, model, reasoningEffort} 或 null。
     * @param statsEntry - `turnStats` 投影里本轮的记录，或 null。
     */
    function readTurn(turn, selection, statsEntry) {
      const tail = locationData(turn, "turn-tail");
      if (tail === null || tail === undefined) return null;
      const stats = statsEntry !== null && statsEntry !== undefined && typeof statsEntry === "object"
        ? statsEntry
        : null;
      const statsUsage = stats !== null && stats.usage !== null && typeof stats.usage === "object"
        ? stats.usage
        : null;
      const tailUsage = tail.tokenUsage === undefined ? null : tail.tokenUsage;
      // 花费按四桶算：投影里的桶最完整（缺省桶已归零），否则沿用 turn-tail。
      const usage = statsUsage ?? tailUsage;

      // 逐轮模型归因：tokenUsage.routes 是本轮每次计费请求的 provider/model。
      // 注意：0.3.0-rc.2 里有一次无归因的重试尝试，整个 routes 就是 undefined；
      // 这时退回投影里从 assistant/message.source 收集到的模型列表。
      const routes = tailUsage !== null && Array.isArray(tailUsage.routes) ? tailUsage.routes : [];
      const routeModels = routes
        .map((route) => (route !== null && route !== undefined && typeof route.model === "string" && route.model !== "" ? route.model : null))
        .filter((value) => value !== null);
      const statsModels = stats !== null && Array.isArray(stats.models)
        ? stats.models.filter((value) => typeof value === "string" && value !== "")
        : [];
      const attributedModels = statsModels.length > 0 ? statsModels : routeModels;
      const lastRoute = routes.length > 0 ? routes[routes.length - 1] : null;
      const routeProvider = lastRoute !== null && lastRoute !== undefined && typeof lastRoute.provider === "string" ? lastRoute.provider : null;
      const routeModel = lastRoute !== null && lastRoute !== undefined && typeof lastRoute.model === "string" ? lastRoute.model : null;

      const selectionModel = selection !== null && typeof selection.model === "string" ? selection.model : null;
      const selectionProvider = selection !== null && typeof selection.provider === "string" ? selection.provider : null;
      // 没有任何计费归因时，至少用当前选择把模型名显示出来（和强度一样是会话级兜底）。
      const models = attributedModels.length > 0
        ? attributedModels
        : (selectionModel !== null ? [selectionModel] : []);

      const totalTokens = statsUsage !== null
        ? totalTokensOf(statsUsage)
        : (tailUsage !== null && Number.isFinite(tailUsage.totalTokens) ? tailUsage.totalTokens : null);
      // 缓存命中：缓存读 / prompt（= 未命中输入 + 缓存读 + 缓存写）。
      // 投影的 usage 把缺失的缓存桶补成 0，所以首步没上报缓存桶也不会让整轮失真。
      const cacheReadTokens = usage !== null && usage !== undefined
        && typeof usage.cacheReadTokens === "number" && Number.isFinite(usage.cacheReadTokens)
        ? usage.cacheReadTokens
        : null;
      let promptTokens = null;
      if (usage !== null && usage !== undefined && typeof usage === "object") {
        if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)
          && typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens)) {
          promptTokens = usage.totalTokens - usage.outputTokens;
        } else {
          promptTokens = tokenCount(usage.uncachedInputTokens) + tokenCount(usage.cacheReadTokens) + tokenCount(usage.cacheWriteTokens);
        }
      }

      const startTime = turn.start !== null && turn.start !== undefined && Number.isFinite(turn.start.time) ? turn.start.time : null;
      const endTime = Number.isFinite(tail.time)
        ? tail.time
        : (turn.end !== null && turn.end !== undefined && Number.isFinite(turn.end.time) ? turn.end.time : null);
      let duration = startTime !== null && endTime !== null ? Math.max(0, endTime - startTime) : null;
      if (duration === null && stats !== null && Number.isFinite(stats.startTime) && Number.isFinite(stats.endTime)) {
        duration = Math.max(0, stats.endTime - stats.startTime);
      }

      // 均速只来自 turnStats 投影：首个 token 时间来自落盘的压缩流，重载后仍可算。
      // 0.4.0-rc.1 起 assistant-step.finalNode 不再带 timing，旧版实时兜底已移除。
      const statsSpeed = stats !== null && Number.isFinite(stats.decodeMs) && stats.decodeMs > 0
        && Number.isFinite(stats.decodeTokens) && stats.decodeTokens > 0
        ? stats.decodeTokens / (stats.decodeMs / 1000)
        : null;
      const statsEffort = stats !== null && typeof stats.effort === "string" && stats.effort !== "" ? stats.effort : null;
      const statsProvider = stats !== null && typeof stats.provider === "string" && stats.provider !== "" ? stats.provider : null;
      const statsPriceModel = stats !== null && typeof stats.model === "string" && stats.model !== "" ? stats.model : null;

      return {
        turn: tail.turn,
        models,
        provider: statsProvider ?? routeProvider ?? selectionProvider,
        priceModel: statsPriceModel ?? routeModel ?? selectionModel,
        effort: statsEffort ?? (selection !== null && typeof selection.reasoningEffort === "string" && selection.reasoningEffort !== ""
          ? selection.reasoningEffort
          : null),
        speed: statsSpeed,
        duration,
        totalTokens,
        cacheHit: cacheReadTokens !== null && promptTokens !== null && promptTokens > 0
          ? { cacheRead: cacheReadTokens, prompt: promptTokens }
          : null,
        usage,
      };
    }

    // ---------------------------------------------------------------- 配置读取

    /** 把快照归一成「显示开关 + 价格表」。 */
    function normalizeSettings(snapshot) {
      const raw = snapshot !== null && snapshot !== undefined && snapshot.status === "ready" && snapshot.value !== null
        && typeof snapshot.value === "object"
        ? snapshot.value
        : {};
      const settings = { prices: raw.prices !== null && typeof raw.prices === "object" ? raw.prices : {} };
      for (const field of SHOW_FIELDS) {
        settings[field] = typeof raw[field] === "boolean" ? raw[field] : DEFAULTS[field];
      }
      settings.costDecimals = Number.isInteger(raw.costDecimals) && raw.costDecimals >= 0 && raw.costDecimals <= 6
        ? raw.costDecimals
        : DEFAULTS.costDecimals;
      settings.currency = typeof raw.currency === "string" && raw.currency !== "" ? raw.currency : DEFAULTS.currency;
      return settings;
    }

    /** 从 `llm-pi-ai` 的配置值里列出当前配了哪些 provider/model。 */
    function readCatalog(snapshot) {
      const raw = snapshot !== null && snapshot !== undefined && snapshot.status === "ready" ? snapshot.value : undefined;
      const providers = raw !== null && raw !== undefined && typeof raw === "object" ? raw.providers : undefined;
      if (providers === null || providers === undefined || typeof providers !== "object") return null;
      const models = [];
      for (const [provider, profile] of Object.entries(providers)) {
        const list = profile !== null && typeof profile === "object" && Array.isArray(profile.models) ? profile.models : [];
        for (const model of list) {
          if (model !== null && typeof model === "object" && typeof model.id === "string" && model.id !== "") {
            models.push({ provider, model: model.id });
          }
        }
      }
      return models;
    }

    /** 订阅一个 ConfigForm 快照（getSnapshot 在变更之间是稳定引用）。 */
    function useScopeSnapshot(scope) {
      const subscribe = React.useCallback(
        (listener) => (scope === null || scope === undefined ? () => {} : scope.subscribe(listener)),
        [scope],
      );
      const read = React.useCallback(
        () => (scope === null || scope === undefined ? null : scope.getSnapshot()),
        [scope],
      );
      return React.useSyncExternalStore(subscribe, read, read);
    }

    // ---------------------------------------------------------------- 汇总线

    /**
     * 条带右端的小花：原版截图里的装饰（主花 + 右上花苞 + 一片叶）。
     * 纯装饰、不参与布局与朗读；颜色写死为渐变的定格色，
     * 不用 SVG 渐变（多行同时渲染时 gradient id 会重复）。
     */
    function flowerSvg() {
      /** 一圈花瓣：每个花瓣绕花心旋转 72°，用椭圆近似原版的褶皱花瓣。 */
      const petals = (rx, ry, cy, fill, stroke, width, extra) => [0, 72, 144, 216, 288].map((deg) => h("ellipse", {
        key: "p" + rx + deg,
        rx,
        ry,
        cy,
        fill,
        stroke,
        strokeWidth: width,
        transform: (extra === undefined ? "" : extra + " ") + "rotate(" + deg + ")",
      }));
      return h("svg", {
        className: "dtn-flower",
        viewBox: "0 0 46 34",
        "aria-hidden": "true",
        focusable: "false",
      },
      h("path", {
        key: "stem",
        d: "M14 30 Q22 28 29 20",
        fill: "none",
        stroke: "#D3A0B8",
        strokeWidth: 1.1,
        strokeLinecap: "round",
      }),
      h("ellipse", {
        key: "leaf",
        rx: 6.4,
        ry: 3.2,
        fill: "#B4DFCB",
        stroke: "#83BE9F",
        strokeWidth: 0.6,
        transform: "translate(12,29) rotate(-32)",
      }),
      h("g", { key: "main", transform: "translate(25,18) rotate(-8)" },
        h("g", null, petals(6.2, 8.6, -7.4, "#FCD5E8", "#E79CC1", 0.6, undefined)),
        h("g", null, petals(3.9, 5.4, -4.6, "#FEE9F3", "#EFAACB", 0.5, undefined)),
        h("circle", { r: 3.1, fill: "#FBE39B", stroke: "#E5BB5A", strokeWidth: 0.6 })),
      h("g", { key: "bud", transform: "translate(39,8) rotate(24)" },
        h("g", null, petals(3.6, 5, -4.4, "#F9C3DD", "#E799BF", 0.55, undefined)),
        h("circle", { r: 1.9, fill: "#FBE39B", stroke: "#E5BB5A", strokeWidth: 0.5 })));
    }

    /**
     * 每条回复下方的一行统计。
     * @param props - turnTail 槽的 owner props（turn）加上注入的 scope 与 locale 的 t。
     */
    function TurnStatsLine(props) {
      const t = props.t;
      const snapshot = useScopeSnapshot(props.scope);
      // 标准 props 一定带 useProjection（槽契约里列的），直接调用，别用三元包住 hook。
      const projection = props.useProjection("modelSelection");
      const turnStats = props.useProjection(TURN_STATS_PROJECTION);
      const selection = projection === null || projection === undefined
        ? null
        : (projection.next ?? projection.lastUsed ?? null);
      const statsEntry = turnStats !== null && turnStats !== undefined && typeof turnStats === "object"
        ? turnStats[String(props.turn.turn)]
        : undefined;
      const settings = normalizeSettings(snapshot);
      const facts = readTurn(props.turn, selection, statsEntry ?? null);
      if (facts === null) return null;

      const items = [];
      const push = (key, label, value, title) => {
        if (value === null || value === undefined || value === "") return;
        items.push({ key, label, value, title });
      };

      if (settings.showModel) {
        const model = facts.models.length > 0 ? facts.models.join(" → ") : null;
        push("model", t("model"), model);
      }
      if (settings.showEffort) push("effort", t("effort"), facts.effort);
      if (settings.showSpeed) push("speed", t("speed"), formatSpeed(facts.speed));
      if (settings.showDuration) push("duration", t("duration"), formatDuration(facts.duration));
      if (settings.showTokens) {
        push("tokens", t("tokens"), facts.totalTokens === null ? null : formatTokens(facts.totalTokens));
      }
      if (settings.showCache && facts.cacheHit !== null) {
        push("cache", t("cache"), formatCacheHit(facts.cacheHit.cacheRead, facts.cacheHit.prompt));
      }
      if (settings.showCost) {
        const price = priceFor(settings.prices, facts.provider, facts.priceModel);
        const cost = costOf(facts.usage, price);
        const text = cost === null
          ? "—"
          : formatCost(cost, settings.costDecimals, settings.currency);
        push("cost", t("cost"), text, cost === null ? t("costUnpriced") : costBreakdown(facts.usage, price, settings.currency));
      }

      if (items.length === 0) return null;
      const children = items.map((item) => h(
        "span",
        { key: "item-" + item.key, className: "dtn-item", title: item.title },
        h("span", { className: "dtn-label" }, item.label),
        h("span", {
          className: "dtn-value",
          "data-kind": item.key === "cache" || item.key === "cost" ? item.key : undefined,
          "data-missing": item.value === "—" ? "true" : undefined,
        }, item.value),
      ));
      children.push(flowerSvg());
      return h("div", { className: "dtn", "data-turn-stats": String(facts.turn) }, children);
    }

    // ---------------------------------------------------------------- 设置卡

    /** 价格表的一行（草稿态，数字用字符串存，便于中间输入）。 */
    function rowsFromPrices(prices) {
      if (prices === null || prices === undefined || typeof prices !== "object") return [];
      return Object.keys(prices).map((key) => {
        const entry = prices[key] !== null && typeof prices[key] === "object" ? prices[key] : {};
        const text = (value) => (typeof value === "number" && Number.isFinite(value) ? String(value) : "");
        return {
          key,
          input: text(entry.input),
          cacheRead: text(entry.cacheRead),
          cacheWrite: text(entry.cacheWrite),
          output: text(entry.output),
        };
      });
    }

    /** 草稿数字 → 单价；空串是 null（未填），非法是 undefined。 */
    function parsePrice(text) {
      const trimmed = String(text ?? "").trim();
      if (trimmed === "") return null;
      const value = Number(trimmed);
      return Number.isFinite(value) && value >= 0 ? value : undefined;
    }

    /**
     * 草稿行 → 价格表。
     * @returns `{ table }` 或 `{ error: "duplicate"|"invalid", key }`。
     */
    function tableFromRows(rows) {
      const table = {};
      const seen = new Set();
      for (const row of rows) {
        const key = String(row.key ?? "").trim();
        if (key === "") continue;
        if (seen.has(key)) return { error: "duplicate", key };
        seen.add(key);
        const input = parsePrice(row.input);
        const output = parsePrice(row.output);
        const cacheRead = parsePrice(row.cacheRead);
        const cacheWrite = parsePrice(row.cacheWrite);
        if (input === null || input === undefined || output === null || output === undefined
          || cacheRead === undefined || cacheWrite === undefined) {
          return { error: "invalid", key };
        }
        const entry = { input, output };
        if (cacheRead !== null) entry.cacheRead = cacheRead;
        if (cacheWrite !== null) entry.cacheWrite = cacheWrite;
        table[key] = entry;
      }
      return { table };
    }

    /** 深比较两个 JSON 值（价格表、开关都是小对象，够用）。 */
    function sameJson(left, right) {
      return JSON.stringify(left) === JSON.stringify(right);
    }

    /** 列表摘要：插件页那一行的一句话。 */
    function SummaryLine(props) {
      const t = props.t;
      const settings = normalizeSettings(useScopeSnapshot(props.scope));
      const count = Object.keys(settings.prices).length;
      return count === 0 ? t("summaryEmpty") : t("summary", { count });
    }

    /** 单个数字输入框。 */
    function numberField(value, placeholder, disabled, onChange) {
      return h("input", {
        className: "dtn-number",
        type: "text",
        inputMode: "decimal",
        value,
        placeholder,
        disabled,
        onChange: (event) => onChange(event.target.value),
      });
    }

    /** 价格表编辑页。 */
    function SettingsPage(props) {
      const t = props.t;
      const scope = props.scope;
      const snapshot = useScopeSnapshot(scope);
      const catalog = readCatalog(useScopeSnapshot(props.catalogScope));
      const baseline = normalizeSettings(snapshot);
      const revision = snapshot === null ? -1 : snapshot.revision;
      const ready = snapshot !== null && snapshot.status === "ready";
      const writable = snapshot === null || snapshot.writable !== false;
      const [draft, setDraft] = React.useState(null);
      const [touched, setTouched] = React.useState(false);
      const [saving, setSaving] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const [failed, setFailed] = React.useState(false);

      React.useEffect(() => {
        if (!ready || touched) return;
        setDraft(null);
      }, [ready, revision, touched]);

      const current = draft ?? { ...baseline, rows: rowsFromPrices(baseline.prices) };
      const rows = current.rows;

      const edit = (patch) => {
        setDraft({ ...current, ...patch });
        setTouched(true);
        setMessage("");
        setFailed(false);
      };
      const editRow = (index, patch) => {
        edit({ rows: rows.map((row, at) => (at === index ? { ...row, ...patch } : row)) });
      };
      const addRow = () => edit({ rows: [...rows, { key: "", input: "", cacheRead: "", cacheWrite: "", output: "" }] });
      const removeRow = (index) => edit({ rows: rows.filter((_, at) => at !== index) });
      const fillCatalog = () => {
        if (catalog === null) return;
        const existing = new Set(rows.map((row) => row.key.trim()));
        const added = catalog
          .map((entry) => entry.provider + "/" + entry.model)
          .filter((key) => !existing.has(key))
          .map((key) => ({ key, input: "", cacheRead: "", cacheWrite: "", output: "" }));
        if (added.length === 0) return;
        edit({ rows: [...rows, ...added] });
      };

      const discard = () => {
        setDraft(null);
        setTouched(false);
        setMessage("");
        setFailed(false);
      };

      const save = async () => {
        if (saving || !ready || scope === null || !writable) return;
        const parsed = tableFromRows(rows);
        if (parsed.table === undefined) {
          setMessage(parsed.error === "duplicate" ? t("duplicateKey", { key: parsed.key }) : t("invalidPrice", { key: parsed.key }));
          setFailed(true);
          return;
        }
        setSaving(true);
        setMessage("");
        setFailed(false);
        try {
          const ops = [];
          if (!sameJson(parsed.table, baseline.prices)) ops.push({ op: "set", path: ["prices"], value: parsed.table });
          for (const field of SHOW_FIELDS) {
            if (current[field] !== baseline[field]) ops.push({ op: "set", path: [field], value: current[field] });
          }
          if (current.costDecimals !== baseline.costDecimals) ops.push({ op: "set", path: ["costDecimals"], value: current.costDecimals });
          if (current.currency !== baseline.currency) ops.push({ op: "set", path: ["currency"], value: current.currency });
          // revision === -1 表示还没拿到过宿主视图，交给服务自己定栅栏。
          const accepted = await scope.mutate(ops, revision === -1 ? undefined : revision);
          if (!accepted) throw new Error("settings write was rejected");
          setDraft(null);
          setTouched(false);
          setMessage(t("saved"));
        } catch {
          setMessage(t("saveFailed"));
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };

      if (snapshot !== null && snapshot.status === "unavailable") {
        return h("p", { className: "dtn-note" }, t("unavailable"));
      }
      if (!ready) return h("p", { className: "dtn-note" }, t("loading"));

      const body = [
        h("p", { key: "hint", className: "dtn-hint" }, t("priceUnit")),
        h("div", { key: "table", className: "dtn-table" },
          h("div", { className: "dtn-tr dtn-thead" },
            h("span", null, t("colModel")),
            h("span", null, t("colInput")),
            h("span", null, t("colCacheRead")),
            h("span", null, t("colCacheWrite")),
            h("span", null, t("colOutput")),
            h("span", null, ""),
          ),
          rows.length === 0
            ? h("p", { className: "dtn-note" }, t("empty"))
            : rows.map((row, index) => h("div", { className: "dtn-tr", key: "row-" + index },
              h("input", {
                className: "dtn-input",
                type: "text",
                value: row.key,
                placeholder: t("modelPlaceholder"),
                disabled: saving,
                onChange: (event) => editRow(index, { key: event.target.value }),
              }),
              numberField(row.input, "0", saving, (value) => editRow(index, { input: value })),
              numberField(row.cacheRead, t("unset"), saving, (value) => editRow(index, { cacheRead: value })),
              numberField(row.cacheWrite, t("unset"), saving, (value) => editRow(index, { cacheWrite: value })),
              numberField(row.output, "0", saving, (value) => editRow(index, { output: value })),
              h("button", {
                type: "button",
                className: "dtn-remove",
                "aria-label": t("removeRow"),
                title: t("removeRow"),
                disabled: saving,
                onClick: () => removeRow(index),
              }, "×"),
            )),
        ),
        h("div", { key: "actions", className: "dtn-row-actions" },
          h("button", { type: "button", className: "dtn-button", disabled: saving, onClick: addRow }, t("addRow")),
          catalog === null || catalog.length === 0
            ? null
            : h("button", { type: "button", className: "dtn-button", disabled: saving, onClick: fillCatalog }, t("fillCatalog")),
        ),
      ];

      const switches = h("div", { key: "switches", className: "dtn-switches" },
        SHOW_FIELDS.map((field) => h("label", { className: "dtn-check", key: field },
          h("input", {
            type: "checkbox",
            checked: current[field] === true,
            disabled: saving,
            onChange: (event) => edit({ [field]: event.target.checked }),
          }),
          t(SHOW_LABELS[field]),
        )),
      );

      const scalars = h("div", { key: "scalars", className: "dtn-scalars" },
        h("span", { className: "dtn-field" },
          h("span", null, t("decimals")),
          h("input", {
            className: "dtn-number",
            type: "number",
            min: 0,
            max: 6,
            step: 1,
            value: current.costDecimals,
            disabled: saving,
            onChange: (event) => {
              const value = Number(event.target.value);
              if (Number.isInteger(value) && value >= 0 && value <= 6) edit({ costDecimals: value });
            },
          }),
        ),
        h("span", { className: "dtn-field" },
          h("span", null, t("currency")),
          h("input", {
            className: "dtn-input",
            type: "text",
            maxLength: 4,
            value: current.currency,
            disabled: saving,
            onChange: (event) => edit({ currency: event.target.value }),
          }),
        ),
      );

      const footer = h("div", { key: "footer", className: "dtn-footer" },
        h("p", { className: "dtn-message", "data-error": failed }, message),
        h("button", { type: "button", className: "dtn-button", disabled: saving || !touched, onClick: discard }, t("discard")),
        h("button", {
          type: "button",
          className: "dtn-button dtn-button-primary",
          disabled: saving || !touched || !writable,
          onClick: save,
        }, t(saving ? "saving" : "save")),
      );

      return h("div", { className: "dtn-card" }, body, switches, scalars,
        writable ? null : h("p", { className: "dtn-note" }, t("readOnly")),
        footer);
    }

    // ---------------------------------------------------------------- 接线

    /** 一次性插入样式表；重复 apply 不重复插。 */
    function installStyles() {
      if (typeof document === "undefined") return;
      if (document.querySelector("style[data-plugin-css=" + JSON.stringify(STYLE_ID) + "]") !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-chat-ui";
      tag.dataset.pluginCss = STYLE_ID;
      tag.textContent = styles;
      document.head.appendChild(tag);
    }

    const inject = ["slots", "locale", "configForms"];

    function apply(ctx) {
      installStyles();
      ctx.effect(() => ctx.locale.register(LOCALE_NAMESPACE, { zh, en }), "dsh-chat-ui: stats dictionaries");
      const forms = ctx.configForms;
      const scope = forms === null || forms === undefined ? null : forms.get(SETTINGS_NAMESPACE);

      // 每条回复下方的一行统计。
      ctx.effect(() => ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
        name: "conversation.chat.turnTail",
        id: TAIL_ID,
        order: 20,
        locale: LOCALE_NAMESPACE,
        inject: () => ({ scope }),
      }, TurnStatsLine)), "dsh-chat-ui: turn tail");
    }

    exports.SETTINGS_NAMESPACE = SETTINGS_NAMESPACE;
    exports.ROW_KEY = ROW_KEY;
    exports.LOCALE_NAMESPACE = LOCALE_NAMESPACE;
    exports.TURN_STATS_PROJECTION = TURN_STATS_PROJECTION;
    exports.SettingsPage = SettingsPage;
    exports.SummaryLine = SummaryLine;
    exports.apply = apply;
    exports.inject = inject;
    /**
     * 只给测试用：价格查询、花费计算与各段格式化是最容易算错的地方。
     */
    exports.__internals = {
      priceFor,
      costOf,
      costBreakdown,
      readTurn,
      normalizeSettings,
      rowsFromPrices,
      tableFromRows,
      formatTokens,
      formatDuration,
      formatSpeed,
      formatCacheHit,
      formatCost,
    };
    return module.exports;
    })();

    // ============================================================ 合并接线
    // 一个包 = 一个模块 = 一个行 id（chat-ui）。三节共用同一个设置命名空间，
    // 设置卡由这里统一注册：一张卡里依次是「对话引用 / 思考块滚动窗口 / 回复统计条」。

    const SETTINGS_NAMESPACE = "chat-ui";
    const ROW_KEY = "dsh-chat-ui#chat-ui";
    const LOCALE_NAMESPACE = "chat-ui.settings";
    const STYLE_ID = "dsh-chat-ui/settings";
    const React = require("react");
    const h = React.createElement;

    const zh = {
      title: "对话区增强",
      description: "选中对话文字引用到输入框；展开的思考块限高并可滚动；每条回复下方显示模型、强度、均速、用时、Token、缓存与花费。",
      summary: "对话引用 · 思考块滚动窗口 · 回复统计条",
    };
    const en = {
      title: "Chat surface enhancements",
      description: "Quote selected conversation text into the composer, cap expanded reasoning in a scrollable window, and show a statistics strip under each reply (model, effort, speed, duration, tokens, cache, cost).",
      summary: "Quote references · thinking scroll window · reply statistics strip",
    };

    const styles = `
.dcu-page{display:flex;flex-direction:column;margin:0;min-width:0}
.dcu-section{padding:16px 0;border-top:1px solid var(--dsw-alias-border-l2);margin:0;min-width:0}
.dcu-section:first-child{border-top:0;padding-top:4px}
.dcu-section:last-child{padding-bottom:4px}
.dcu-section-head{margin:0 0 10px}
.dcu-section-title{margin:0 0 2px;font-size:14px;font-weight:600;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dcu-section-desc{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.dcu-number,.dcu-text{appearance:none;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:5px 8px;box-sizing:border-box}
.dcu-number{width:120px;font-variant-numeric:tabular-nums}
.dcu-text{width:100%;max-width:420px}
.dcu-number:focus-visible,.dcu-text:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dcu-note{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.6;margin:8px 0}
.dcu-section .dtn-card{border:0;background:transparent;border-radius:0;padding:0;margin:0}
.dcu-section .dts-field:first-child{padding-top:0}
`;

    function installStyles() {
      if (typeof document === "undefined" || !document.head) return;
      if (document.querySelector("style[data-plugin-css=" + JSON.stringify(STYLE_ID) + "]") !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-chat-ui";
      tag.dataset.pluginCss = STYLE_ID;
      tag.textContent = styles;
      document.head.appendChild(tag);
    }

    /** 合并后的设置卡：`view: "summary"` 给一行摘要，`view: "page"` 给三节设置。 */
    function ChatUiSettingsCard(props) {
      const t = props.t;
      if (props.view === "summary") return t("summary");
      return h("div", { className: "dcu-page" },
        h(quote.SettingsSection, { scope: props.scope, t: props.tQuote }),
        h(scroll.SettingsSection, { scope: props.scope, t: props.tScroll }),
        h(stats.SettingsPage, { scope: props.scope, catalogScope: props.catalogScope, t: props.tStats }));
    }

    const inject = ["slots", "locale", "configForms", "inputTriggers", "conversation", "sessions"];

    function apply(ctx, config) {
      installStyles();
      quote.apply(ctx, config);
      scroll.apply(ctx, config);
      stats.apply(ctx, config);

      const forms = ctx.configForms;
      const scope = forms === null || forms === undefined ? null : forms.get(SETTINGS_NAMESPACE);
      const catalogScope = forms === null || forms === undefined ? null : forms.get("llm-pi-ai");
      const t = ctx.locale.bind(LOCALE_NAMESPACE);
      ctx.effect(() => ctx.locale.register(LOCALE_NAMESPACE, { zh, en }), "dsh-chat-ui: settings locale");

      const cardProps = () => ({
        scope,
        catalogScope,
        t,
        tQuote: ctx.locale.bind("chat-ui.quote"),
        tScroll: ctx.locale.bind("chat-ui.scroll"),
        tStats: ctx.locale.bind("chat-ui.stats"),
      });
      if (forms === null || forms === undefined || typeof forms.whileServed !== "function") return;

      // 「插件 → 内置插件配置」分组里的卡片入口。
      ctx.effect(() => forms.whileServed([SETTINGS_NAMESPACE], () =>
        ctx.slots.inject("plugins.item", () => ctx.slots.register({
          name: "plugins.item",
          id: SETTINGS_NAMESPACE,
          order: 42,
          label: () => t("title"),
          locale: LOCALE_NAMESPACE,
          inject: cardProps,
        }, ChatUiSettingsCard))), "dsh-chat-ui: settings item");

      // 「插件 → dsh-chat-ui 这一行 → 配置」页面。
      ctx.effect(() => forms.whileServed([SETTINGS_NAMESPACE], () =>
        ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
          name: "plugins.row.config",
          key: ROW_KEY,
          locale: LOCALE_NAMESPACE,
          inject: cardProps,
        }, ChatUiSettingsCard))), "dsh-chat-ui: settings row");
    }

    exports.SETTINGS_NAMESPACE = SETTINGS_NAMESPACE;
    exports.ROW_KEY = ROW_KEY;
    exports.TURN_STATS_PROJECTION = stats.TURN_STATS_PROJECTION;
    exports.apply = apply;
    exports.inject = inject;
    exports.ChatUiSettingsCard = ChatUiSettingsCard;
    exports.__sections = { quote, scroll, stats };
    exports.__test = Object.assign({}, quote.__test, {
      bodyElementOf: scroll.__test.bodyElementOf,
      quote: quote.__test,
      scroll: scroll.__test,
    });
    exports.__internals = stats.__internals;

    return module.exports;
  },
});
