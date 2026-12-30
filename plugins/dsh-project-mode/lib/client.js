/**
 * dsh-project-mode —— 客户端半：插件页「项目模式」配置页。
 *
 * 形态：手写 __ModuleLoader__ 模块 + 同源 fetch 到宿主 /project-mode/* 路由
 * （与工作区既有插件 clean-route / model-tuning 一致，不引入 typert RPC 层）。
 *
 * 页面：
 *   1. 顶部：说明 + 当前全局默认模式（只读）+ 重新读取；
 *   2. 「项目 → 模式」：列出全部项目（工作区），每行一个模式下拉，改动即保存；
 *   3. 「已删除项目的残留映射」：可清除；
 *   4. 「最近一次自动应用」：时间 / 项目 / 会话 / 模式 / 识别方式 / 结果与失败原因；
 *   5. 「生效范围与边界」：只影响新建会话等说明。
 */

window.__ModuleLoader__.load({
  id: "dsh-project-mode",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    /** 宿主端接口前缀。 */
    const HOST = "/project-mode";
    /** 翻译命名空间。 */
    const NS = "project-mode";
    /** 本插件在插件页里的行键：<包名>#<row id>。 */
    const ROW_KEY = "dsh-project-mode#project-mode";
    /** 「内置插件配置」卡片的 id，必须等于 row id（rowIcons 按 id 取图标）。 */
    const ITEM_ID = "project-mode";
    /** 「内置插件配置」分组里的排序：clean-route 61、model-tuning 62，本插件 63。 */
    const ITEM_ORDER = 63;

    const zh = {
      title: "项目模式",
      summary: "为每个项目指定新建会话默认使用的模式",
      intro: "为每个项目（侧边栏里的工作区）指定一个 Agent 预设。在该项目里新建的会话，会在发出第一条消息前自动切到该模式；未指定的项目跟随全局默认。",
      refresh: "重新读取",
      refreshing: "读取中…",
      retry: "重试",
      loadFailed: "读取配置失败",
      globalDefault: "当前全局默认模式",
      globalDefaultNone: "未设置",
      stateWarningPrefix: "状态文件异常：",
      noAgentPresets: "当前宿主没有可用的模式注册表（agentPresets），无法自动切换模式。",
      noWorkspaceRegistry: "当前宿主没有可用的工作区注册表（workspaceRegistry），无法列出项目。",
      projectsTitle: "项目 → 模式",
      projectsHint: "改动立即保存，对下一个新建会话生效。想恢复默认就选「跟随全局默认」。",
      followGlobal: "跟随全局默认",
      globalDefaultTag: "全局默认",
      unavailableTag: "不可用",
      missingTag: "模式已不存在",
      noProjects: "还没有项目（工作区）。先在侧边栏创建项目，再回来配置。",
      searchPlaceholder: "搜索项目（名称或路径）",
      noMatch: "没有匹配的项目",
      saving: "保存中…",
      saved: "已保存，下一个新建会话生效",
      saveFailed: "保存失败",
      invalidMappingHint: "这个项目映射的模式当前不可用，新会话会回退到全局默认。请改选一个模式，或恢复「跟随全局默认」。",
      orphanTitle: "已删除项目的残留映射",
      orphanHint: "这些项目已经不在侧边栏里，映射不再生效，可以清除。",
      orphanItemPrefix: "已删除的项目",
      clear: "清除",
      orphanCleared: "已清除残留映射",
      lastApplyTitle: "最近一次自动应用",
      lastApplyHint: "只在命中映射的项目里、新建会话时记录一次；恢复、分叉、子代理不参与。",
      lastApplyEmpty: "还没有记录。在已配置的项目里新建一个会话后，这里会显示结果。",
      fieldTime: "时间",
      fieldProject: "项目",
      fieldSession: "会话",
      fieldPreset: "目标模式",
      fieldResolved: "项目识别方式",
      fieldResult: "结果",
      resultOk: "成功",
      resultFailed: "失败",
      resultSkippedExplicit: "已跳过：保留调用方显式指定的模式（不套用项目映射）",
      resolvedByWorkspace: "按会话归属（工作区）",
      resolvedByDirectory: "按项目目录",
      presetStandard: "标准模式",
      presetChat: "聊天模式",
      presetPtc: "PTC 模式",
      presetMinimal: "极简模式",
      presetCordis: "创造模式",
      rulesTitle: "生效范围与边界",
      rule1: "只影响新建会话（在第一条消息发出前切换）；恢复、分叉（seed）、子代理、压缩会话不干预。",
      rule2: "会话内仍可手动切换模式；插件只在创建时出手一次，不会改回。",
      rule3: "Git 工作树（worktree）里新建的会话跟随所属项目。",
      rule4: "映射改动立即生效，但不会追溯已经存在的会话。",
      rule5: "任何失败一律回退到全局默认模式，不会阻断会话创建。",
      stateFileLabel: "状态文件：",
    };

    const en = {
      title: "Project Mode",
      summary: "Pick the default mode for new sessions in each project",
      intro: "Assign an Agent preset to each project (workspace in the sidebar). A new session created in that project switches to the preset before its first message; projects without an assignment follow the global default.",
      refresh: "Reload",
      refreshing: "Loading…",
      retry: "Retry",
      loadFailed: "Failed to load settings",
      globalDefault: "Global default mode",
      globalDefaultNone: "Not set",
      stateWarningPrefix: "State file warning: ",
      noAgentPresets: "This host has no agent preset registry (agentPresets); modes cannot be switched automatically.",
      noWorkspaceRegistry: "This host has no workspace registry (workspaceRegistry); projects cannot be listed.",
      projectsTitle: "Project → Mode",
      projectsHint: "Changes are saved immediately and apply to the next new session. Choose “Follow global default” to clear an assignment.",
      followGlobal: "Follow global default",
      globalDefaultTag: "global default",
      unavailableTag: "unavailable",
      missingTag: "mode no longer exists",
      noProjects: "No projects (workspaces) yet. Create one in the sidebar and come back.",
      searchPlaceholder: "Filter projects (name or path)",
      noMatch: "No matching projects",
      saving: "Saving…",
      saved: "Saved — applies to the next new session",
      saveFailed: "Save failed",
      invalidMappingHint: "The assigned mode is currently unavailable, so new sessions fall back to the global default. Pick another mode or switch back to “Follow global default”.",
      orphanTitle: "Mappings of removed projects",
      orphanHint: "These projects no longer exist in the sidebar; their mappings have no effect and can be cleared.",
      orphanItemPrefix: "Removed project",
      clear: "Clear",
      orphanCleared: "Orphan mapping cleared",
      lastApplyTitle: "Last automatic application",
      lastApplyHint: "Recorded once per new session in a mapped project; resume, forked and subagent sessions are excluded.",
      lastApplyEmpty: "Nothing recorded yet. Create a new session in a configured project and the result will show up here.",
      fieldTime: "Time",
      fieldProject: "Project",
      fieldSession: "Session",
      fieldPreset: "Target mode",
      fieldResolved: "Project matched by",
      fieldResult: "Result",
      resultOk: "Applied",
      resultFailed: "Failed",
      resultSkippedExplicit: "Skipped: kept the explicitly requested mode (project mapping not applied)",
      resolvedByWorkspace: "Session → workspace",
      resolvedByDirectory: "Project directory",
      presetStandard: "Standard mode",
      presetChat: "Chat mode",
      presetPtc: "PTC mode",
      presetMinimal: "Minimal mode",
      presetCordis: "Creator mode",
      rulesTitle: "Scope and boundaries",
      rule1: "New sessions only (switched before the first message); resume, forked (seeded), subagent and compacted sessions are left alone.",
      rule2: "You can still switch the mode manually inside a session; the plugin acts once at creation and never switches back.",
      rule3: "New sessions created in a Git worktree follow the project that owns the worktree.",
      rule4: "Changes apply immediately but are not retroactive to existing sessions.",
      rule5: "Any failure falls back to the global default mode and never blocks session creation.",
      stateFileLabel: "State file: ",
    };

    /** 注入一次样式（DSH 的 CSS 变量保证明暗主题都跟着走）。 */
    const CSS = `
.pm-root{display:flex;flex-direction:column;gap:16px;max-width:820px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.pm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.pm-title{font-size:16px;font-weight:600;margin:0 0 4px}
.pm-intro{color:var(--dsw-alias-label-secondary);margin:0;font-size:12px;line-height:19px}
.pm-badges{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pm-badge{display:inline-flex;align-items:center;font-size:12px;padding:2px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-l1)}
.pm-card{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-l1)}
.pm-row-between{display:flex;align-items:center;justify-content:space-between;gap:8px}
.pm-card-title{font-size:14px;font-weight:600;margin:0}
.pm-hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:18px}
.pm-mono{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px}
.pm-select{font:inherit;font-size:12px;color:inherit;background:var(--dsw-alias-bg-l2);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:6px 8px;width:100%;box-sizing:border-box}
.pm-select:disabled{opacity:.6}
.pm-input{font:inherit;font-size:12px;color:inherit;background:var(--dsw-alias-bg-l2);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:6px 8px;width:100%;box-sizing:border-box}
.pm-button{font:inherit;font-size:12px;cursor:pointer;border-radius:6px;padding:5px 12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l2);color:inherit;white-space:nowrap}
.pm-button:disabled{opacity:.5;cursor:default}
.pm-banners{display:flex;flex-direction:column;gap:8px}
.pm-banner{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;font-size:12px;line-height:18px;padding:8px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1)}
.pm-banner.bad{border-color:var(--dsw-alias-state-error-primary,#d33);color:var(--dsw-alias-state-error-primary,#d33)}
.pm-banner.good{border-color:var(--dsw-alias-state-success-primary,#2a2);color:var(--dsw-alias-state-success-primary,#2a2)}
.pm-banner.warn{border-color:var(--dsw-alias-state-warning-primary,#b7791f);color:var(--dsw-alias-state-warning-primary,#b7791f)}
.pm-list{display:flex;flex-direction:column}
.pm-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,320px);gap:4px 14px;align-items:center;padding:9px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.pm-row:last-child{border-bottom:0}
.pm-project{min-width:0}
.pm-project-name{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pm-project-path{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
.pm-control{min-width:0;display:flex;flex-direction:column;gap:4px}
.pm-rowmsg{font-size:11px;line-height:16px}
.pm-rowmsg.ok{color:var(--dsw-alias-state-success-primary,#2a2)}
.pm-rowmsg.bad{color:var(--dsw-alias-state-error-primary,#d33)}
.pm-kv{display:flex;flex-direction:column;gap:6px}
.pm-kv-row{display:grid;grid-template-columns:minmax(88px,120px) minmax(0,1fr);gap:10px;align-items:baseline;font-size:12px;line-height:18px}
.pm-kv-key{color:var(--dsw-alias-label-tertiary)}
.pm-kv-val{min-width:0;word-break:break-word}
.pm-ok{color:var(--dsw-alias-state-success-primary,#2a2)}
.pm-bad{color:var(--dsw-alias-state-error-primary,#d33)}
.pm-skipped{color:var(--dsw-alias-label-secondary)}
.pm-rules{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.pm-footer{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:0}
@media (max-width:640px){.pm-row{grid-template-columns:minmax(0,1fr)}}
`;

    function installStyles() {
      if (typeof document === "undefined") return;
      if (document.querySelector('style[data-plugin="dsh-project-mode"]') !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-project-mode";
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    /** 同源 fetch；非 2xx 也把宿主 JSON 里的错误文案抛出来。 */
    async function call(path, options) {
      const response = await fetch(HOST + path, {
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        ...options,
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (payload === null) throw new Error("宿主返回了非 JSON 响应（" + response.status + "）");
      if (!response.ok || payload.ok === false) {
        const raw = payload.error;
        const message = typeof raw === "string"
          ? raw
          : raw !== null && typeof raw === "object" && typeof raw.message === "string"
            ? raw.message
            : "请求失败（" + response.status + "）";
        throw new Error(message);
      }
      return payload;
    }

    function Card({ title, hint, children, right }) {
      return h(
        "section",
        { className: "pm-card" },
        title === null || title === undefined
          ? null
          : h(
              "div",
              { className: "pm-row-between" },
              h("h3", { className: "pm-card-title" }, title),
              right ?? null,
            ),
        hint === undefined || hint === null ? null : h("p", { className: "pm-hint" }, hint),
        children,
      );
    }

    function Button({ children, onClick, disabled }) {
      return h("button", { type: "button", className: "pm-button", disabled: disabled === true, onClick }, children);
    }

    /**
     * 内置预设的本地化名称键：与官方「Agent 预设」界面一致。
     * 内置预设的声明里没有 name（registry 的 name 缺省），官方界面按 id 取本地化名，
     * 所以这里也必须按 id 取，否则下拉里只会看到 ptc / standard 这样的 id。
     */
    const BUILTIN_PRESETS = {
      standard: "presetStandard",
      chat: "presetChat",
      ptc: "presetPtc",
      minimal: "presetMinimal",
      cordis: "presetCordis",
    };

    function builtinName(id, t) {
      const key = BUILTIN_PRESETS[id];
      return key !== undefined && typeof t === "function" ? t(key) : null;
    }

    /** 预设显示名：自定义预设用它的 name；内置预设按 id 本地化；都没有就退回 id。 */
    function presetLabel(preset, t) {
      if (preset === null || preset === undefined) return "";
      const id = typeof preset.id === "string" ? preset.id : "";
      const rawName = typeof preset.name === "string" && preset.name.length > 0 ? preset.name : "";
      if (rawName.length > 0 && rawName !== id) return rawName;
      const builtin = builtinName(id, t);
      if (builtin !== null) return builtin;
      return rawName.length > 0 ? rawName : id;
    }

    /** 只知道 id 时（lastApply / 残留映射里存的）→ 显示名。 */
    function presetNameById(id, fallback, t) {
      const builtin = builtinName(id, t);
      if (builtin !== null) return builtin;
      return typeof fallback === "string" && fallback.length > 0 ? fallback : id;
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error);
    }

    /** ISO 时间 → 本地可读时间；解析不了就原样显示。 */
    function formatTime(iso) {
      if (typeof iso !== "string" || iso.length === 0) return "";
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return iso;
      const pad = (value) => String(value).padStart(2, "0");
      return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate())
        + " " + pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
    }

    function kv(key, value) {
      return h(
        "div",
        { className: "pm-kv-row", key },
        h("div", { className: "pm-kv-key" }, key),
        h("div", { className: "pm-kv-val" }, value),
      );
    }

    function ProjectModePanel(props) {
      const t = props.t;
      const [data, setData] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [loading, setLoading] = useState(true);
      const [busy, setBusy] = useState(null);
      const [rowMsg, setRowMsg] = useState({});
      const [notice, setNotice] = useState(null);
      const [query, setQuery] = useState("");
      /** 保存进行中的临时选中值：让下拉立即显示用户所选，保存失败再回到服务端状态。 */
      const [pending, setPending] = useState({});
      const aliveRef = useRef(true);
      const loadSeq = useRef(0);
      const busyRef = useRef(false);
      /** 写操作序号：写开始后，先前发出的读取结果一律丢弃，避免旧状态覆盖刚保存的结果。 */
      const writeSeq = useRef(0);

      const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        const startedWrite = writeSeq.current;
        setLoading(true);
        setLoadError(null);
        try {
          const payload = await call("/state", { method: "GET" });
          if (!aliveRef.current || seq !== loadSeq.current || writeSeq.current !== startedWrite) return;
          setData(payload);
        } catch (error) {
          if (!aliveRef.current || seq !== loadSeq.current || writeSeq.current !== startedWrite) return;
          setLoadError(errorText(error));
        } finally {
          if (aliveRef.current && seq === loadSeq.current) setLoading(false);
        }
      }, []);

      useEffect(() => {
        aliveRef.current = true;
        void load();
        return () => {
          aliveRef.current = false;
        };
      }, [load]);

      const save = useCallback(async (workspaceId, presetId) => {
        if (busyRef.current) return;
        busyRef.current = true;
        writeSeq.current += 1;
        setBusy(workspaceId);
        setPending((prev) => ({ ...prev, [workspaceId]: presetId === null ? "" : presetId }));
        setNotice(null);
        setRowMsg((prev) => {
          if (!Object.prototype.hasOwnProperty.call(prev, workspaceId)) return prev;
          const next = { ...prev };
          delete next[workspaceId];
          return next;
        });
        try {
          const payload = await call("/mapping", {
            method: "PUT",
            body: JSON.stringify({ workspaceId, presetId }),
          });
          if (!aliveRef.current) return;
          setData(payload);
          setRowMsg((prev) => ({ ...prev, [workspaceId]: { kind: "ok", text: t("saved") } }));
          if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
            window.setTimeout(() => {
              if (!aliveRef.current) return;
              setRowMsg((prev) => {
                if (prev[workspaceId] === undefined || prev[workspaceId].kind !== "ok") return prev;
                const next = { ...prev };
                delete next[workspaceId];
                return next;
              });
            }, 2600);
          }
        } catch (error) {
          if (!aliveRef.current) return;
          setRowMsg((prev) => ({ ...prev, [workspaceId]: { kind: "bad", text: t("saveFailed") + "：" + errorText(error) } }));
        } finally {
          busyRef.current = false;
          if (aliveRef.current) {
            setBusy(null);
            setPending((prev) => {
              if (!Object.prototype.hasOwnProperty.call(prev, workspaceId)) return prev;
              const next = { ...prev };
              delete next[workspaceId];
              return next;
            });
          }
        }
      }, [t]);

      const clearOrphan = useCallback(async (workspaceId) => {
        if (busyRef.current) return;
        busyRef.current = true;
        writeSeq.current += 1;
        setBusy(workspaceId);
        setNotice(null);
        try {
          const payload = await call("/mapping", {
            method: "PUT",
            body: JSON.stringify({ workspaceId, presetId: null }),
          });
          if (!aliveRef.current) return;
          setData(payload);
          setNotice({ kind: "ok", text: t("orphanCleared") });
        } catch (error) {
          if (!aliveRef.current) return;
          setNotice({ kind: "bad", text: t("saveFailed") + "：" + errorText(error) });
        } finally {
          busyRef.current = false;
          if (aliveRef.current) setBusy(null);
        }
      }, [t]);

      const presets = Array.isArray(data?.presets) ? data.presets : [];
      const workspaces = Array.isArray(data?.workspaces) ? data.workspaces : [];
      const keyword = query.trim().toLowerCase();
      const visibleWorkspaces = keyword.length === 0
        ? workspaces
        : workspaces.filter((workspace) => (workspace.title + " " + workspace.path).toLowerCase().includes(keyword));
      const mappings = Array.isArray(data?.mappings) ? data.mappings : [];
      const orphaned = Array.isArray(data?.orphaned) ? data.orphaned : [];
      const mappingByWorkspace = new Map(mappings.map((row) => [row.workspaceId, row]));
      const defaultPreset = presets.find((preset) => preset.id === data?.defaultPresetId) ?? null;
      const defaultText = defaultPreset !== null ? presetLabel(defaultPreset, t) : null;
      const last = data?.lastApply ?? null;

      const banners = [];
      if (data !== null && data.warning) {
        banners.push(h("div", { className: "pm-banner warn", key: "state-warning" }, t("stateWarningPrefix") + data.warning));
      }
      if (data !== null && data.services?.agentPresets === false) {
        banners.push(h("div", { className: "pm-banner warn", key: "no-presets" }, t("noAgentPresets")));
      }
      if (data !== null && data.services?.workspaceRegistry === false) {
        banners.push(h("div", { className: "pm-banner warn", key: "no-workspaces" }, t("noWorkspaceRegistry")));
      }
      if (data !== null && data.presetsError) {
        banners.push(h("div", { className: "pm-banner warn", key: "presets-error" }, data.presetsError));
      }
      if (data !== null && data.workspacesError) {
        banners.push(h("div", { className: "pm-banner warn", key: "workspaces-error" }, data.workspacesError));
      }
      if (notice !== null) {
        banners.push(h("div", { className: "pm-banner " + (notice.kind === "ok" ? "good" : "bad"), key: "notice" }, notice.text));
      }
      if (loadError !== null) {
        banners.push(
          h(
            "div",
            { className: "pm-banner bad", key: "load-error" },
            h("span", null, t("loadFailed") + "：" + loadError),
            h(Button, { onClick: () => { void load(); }, disabled: loading || busy !== null }, t("retry")),
          ),
        );
      }

      const selectDisabled = busy !== null;

      const rows = visibleWorkspaces.map((workspace) => {
        const mapping = mappingByWorkspace.get(workspace.id) ?? null;
        const mappedValue = mapping === null ? "" : mapping.presetId;
        const pendingValue = pending[workspace.id];
        const current = pendingValue !== undefined ? pendingValue : mappedValue;
        const missing = current.length > 0 && !presets.some((preset) => preset.id === current);
        const invalid = pendingValue === undefined && mapping !== null && (missing || mapping.valid === false);
        const msg = rowMsg[workspace.id] ?? null;
        return h(
          "div",
          { className: "pm-row", key: workspace.id },
          h(
            "div",
            { className: "pm-project" },
            h("div", { className: "pm-project-name", title: workspace.title }, workspace.title),
            workspace.path ? h("div", { className: "pm-project-path", title: workspace.path }, workspace.path) : null,
          ),
          h(
            "div",
            { className: "pm-control" },
            h(
              "select",
              {
                className: "pm-select",
                "aria-label": workspace.title,
                value: current,
                disabled: selectDisabled,
                onChange: (event) => {
                  const next = event.target.value;
                  void save(workspace.id, next.length === 0 ? null : next);
                },
              },
              h(
                "option",
                { value: "" },
                defaultText !== null ? t("followGlobal") + "（" + defaultText + "）" : t("followGlobal"),
              ),
              missing ? h("option", { value: current, disabled: true }, current + " · " + t("missingTag")) : null,
              presets.map((preset) => h(
                "option",
                { key: preset.id, value: preset.id, disabled: preset.broken !== null },
                presetLabel(preset, t)
                  + (preset.isDefault ? " · " + t("globalDefaultTag") : "")
                  + (preset.broken !== null ? " · " + t("unavailableTag") : ""),
              )),
            ),
            invalid
              ? h("div", { className: "pm-rowmsg bad" }, t("invalidMappingHint"))
              : null,
            msg !== null ? h("div", { className: "pm-rowmsg " + msg.kind }, msg.text) : null,
          ),
        );
      });

      const projectsCard = h(
        Card,
        { title: t("projectsTitle"), hint: t("projectsHint") },
        loading && data === null
          ? h("p", { className: "pm-hint" }, t("refreshing"))
          : null,
        data === null
          ? null
          : workspaces.length === 0
            ? h("p", { className: "pm-hint" }, t("noProjects"))
            : h(
                "div",
                { className: "pm-list" },
                h("input", {
                  className: "pm-input",
                  type: "search",
                  value: query,
                  placeholder: t("searchPlaceholder"),
                  "aria-label": t("searchPlaceholder"),
                  onChange: (event) => setQuery(event.target.value),
                }),
                rows.length === 0 ? h("p", { className: "pm-hint" }, t("noMatch")) : rows,
              ),
      );

      const orphanCard = orphaned.length === 0
        ? null
        : h(
            Card,
            { title: t("orphanTitle"), hint: t("orphanHint") },
            h(
              "div",
              { className: "pm-list" },
              orphaned.map((row) => h(
                "div",
                { className: "pm-row", key: row.workspaceId },
                h(
                  "div",
                  { className: "pm-project" },
                  h("div", { className: "pm-project-name" }, t("orphanItemPrefix")),
                  h("div", { className: "pm-project-path" }, row.workspaceId + " → " + presetNameById(row.presetId, row.presetName, t)),
                ),
                h(
                  "div",
                  { className: "pm-control" },
                  h(
                    Button,
                    { onClick: () => { void clearOrphan(row.workspaceId); }, disabled: busy !== null },
                    busy === row.workspaceId ? t("saving") : t("clear"),
                  ),
                ),
              )),
            ),
          );

      const lastApplyCard = h(
        Card,
        { title: t("lastApplyTitle"), hint: t("lastApplyHint") },
        last === null
          ? h("p", { className: "pm-hint" }, t("lastApplyEmpty"))
          : h(
              "div",
              { className: "pm-kv" },
              kv(t("fieldTime"), formatTime(last.at) || "—"),
              kv(
                t("fieldProject"),
                (last.projectTitle || t("orphanItemPrefix")) + (last.workspaceId ? " · " + last.workspaceId : ""),
              ),
              kv(t("fieldSession"), last.sessionId ? h("span", { className: "pm-mono" }, last.sessionId) : "—"),
              kv(
                t("fieldPreset"),
                last.preset ? presetNameById(last.preset, last.presetName, t) : "—",
              ),
              kv(t("fieldResolved"), last.resolvedBy === "directory" ? t("resolvedByDirectory") : t("resolvedByWorkspace")),
              kv(
                t("fieldResult"),
                last.skipped === "explicit-preset"
                  ? h("span", { className: "pm-skipped" }, t("resultSkippedExplicit"))
                  : last.ok
                    ? h("span", { className: "pm-ok" }, t("resultOk"))
                    : h("span", { className: "pm-bad" }, t("resultFailed") + (last.error ? "：" + last.error : "")),
              ),
            ),
      );

      const rulesCard = h(
        Card,
        { title: t("rulesTitle") },
        h(
          "ul",
          { className: "pm-rules" },
          h("li", null, t("rule1")),
          h("li", null, t("rule2")),
          h("li", null, t("rule3")),
          h("li", null, t("rule4")),
          h("li", null, t("rule5")),
        ),
        h("p", { className: "pm-footer pm-mono" }, t("stateFileLabel") + "~/.dsh/project-mode.json"),
      );

      return h(
        "div",
        { className: "pm-root" },
        h(
          "div",
          { className: "pm-head" },
          h(
            "div",
            null,
            h("h2", { className: "pm-title" }, t("title")),
            h("p", { className: "pm-intro" }, t("intro")),
          ),
          h(Button, { onClick: () => { void load(); }, disabled: loading || busy !== null }, loading ? t("refreshing") : t("refresh")),
        ),
        data === null
          ? null
          : h(
              "div",
              { className: "pm-badges" },
              h(
                "span",
                { className: "pm-badge" },
                t("globalDefault") + "：" + (defaultText ?? t("globalDefaultNone")),
              ),
            ),
        banners.length > 0 ? h("div", { className: "pm-banners" }, banners) : null,
        projectsCard,
        orphanCard,
        lastApplyCard,
        rulesCard,
      );
    }

    /** 插件页的入口卡片：列表里只要一行摘要，详情页才渲染完整面板。 */
    function ProjectModeCard(props) {
      if (props.view === "summary") return props.t("summary");
      return h(ProjectModePanel, { t: props.t });
    }

    const inject = ["slots", "locale"];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "project-mode: dictionaries");
      const t = ctx.locale.bind(NS);
      // 挂在「插件」页里本插件那一行的「配置」入口（key = <包名>#<row id>）。
      ctx.effect(
        () =>
          ctx.slots.inject("plugins.row.config", () =>
            ctx.slots.register(
              {
                name: "plugins.row.config",
                key: ROW_KEY,
                locale: NS,
                inject: () => ({ t }),
              },
              ProjectModeCard,
            ),
          ),
        "project-mode: plugins row config",
      );
      // 同时挂进「插件 → 内置插件配置」分组：点卡片直接进完整配置页。
      // item id 与 row id 相同，插件页的 rowIcons 才能按 id 取到图标。
      ctx.effect(
        () =>
          ctx.slots.inject("plugins.item", () =>
            ctx.slots.register(
              {
                name: "plugins.item",
                id: ITEM_ID,
                order: ITEM_ORDER,
                label: () => t("title"),
                locale: NS,
                inject: () => ({ t }),
              },
              ProjectModeCard,
            ),
          ),
        "project-mode: plugins item config",
      );
    }

    installStyles();
    exports.NS = NS;
    exports.ROW_KEY = ROW_KEY;
    exports.ITEM_ID = ITEM_ID;
    exports.ITEM_ORDER = ITEM_ORDER;
    exports.apply = apply;
    exports.inject = inject;
    /** 只给测试用：不依赖渲染的纯函数与请求封装。 */
    exports.__test = { presetLabel, presetNameById, formatTime, errorText, call };
    return module.exports;
  },
});
