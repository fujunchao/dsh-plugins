/**
 * dsh-worktree-switcher — 浏览器半。
 *
 * 在「新会话」工作区那一行（conversation.hero.options）里，以 priority -1 的
 * 同名 id（0.4.0-rc.1 起内置条目为 worktree-ui.option）遮住内置的「main · 新建工作树」单元，换成
 * 一个可点击的「当前分支 ▾」切换器：
 *   1. 点开菜单即可看到当前仓库的全部工作树、未检出的本地分支与远程分支；
 *   2. 选已有工作树 → 会话切到那个工作树；选未检出的分支 → 在
 *      .agents/worktrees 下为它创建工作树并切过去；
 *   3. 底部还能「返回主工作树」或「新建分支并创建工作树…」。
 * 真正的 Git 操作与目录切换都在 Host 半（lib/index.js），本文件只负责界面与
 * 把结果画出来；样式全部走 --dsw-alias-* 主题令牌，跟随明暗主题。
 */

window.__ModuleLoader__.load({
  id: "dsh-worktree-switcher",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React;

    /** 语言命名空间，与 slot 注册里的 locale 一致。 */
    const NS = "worktree-switcher";
    /** Host 侧 JSON API 地址（同源相对路径）。 */
    const API_URL = "/dsh-worktree-switcher/api";
    /** 本地分支 / 远程分支在无搜索词时最多各渲染多少行。 */
    const LOCAL_LIMIT = 50;
    const REMOTE_LIMIT = 30;

    const zh = {
      "chip.aria": "切换工作树或分支，当前：{branch}",
      "chip.detached": "分离 HEAD",
      "chip.retry": "读取分支失败，点击重试",
      "row.createWorktree": "创建工作树",
      "menu.searchPlaceholder": "搜索工作树或分支…",
      "menu.searchAria": "搜索工作树或分支",
      "group.worktrees": "工作树",
      "group.local": "其他本地分支",
      "group.remote": "远程分支",
      "group.localHint": "未检出 · 点击即创建工作树",
      "group.remoteHint": "点击即创建本地跟踪分支与工作树",
      "tag.current": "当前",
      "tag.main": "主工作树",
      "tag.locked": "已锁定",
      "tag.missing": "目录缺失",
      "action.new": "新建分支并创建工作树…",
      "action.exit": "返回主工作树",
      "more.hidden": "还有 {count} 个未显示，输入关键字可搜索全部",
      "state.loading": "正在读取仓库…",
      "state.empty": "没有匹配的工作树或分支",
      "busy.switching": "正在切换…",
      "busy.preparing": "正在准备分支工作树…",
      "busy.exiting": "正在返回主工作树…",
      "busy.creating": "正在创建分支并检出文件…",
      "dialog.title": "新建分支并创建工作树",
      "dialog.name": "新分支名",
      "dialog.namePlaceholder": "例如 feature/my-task",
      "dialog.base": "起点",
      "dialog.baseHead": "当前 HEAD（{branch}）",
      "dialog.hint": "会在 .agents/worktrees 下创建独立工作树，并让当前会话切换过去；现有工作树里未提交的改动不会受影响。这些工作树不会随会话归档自动删除，不需要时请在终端用 git worktree remove 清理。",
      "dialog.target": "将检出到 .agents/worktrees/{path}",
      "dialog.create": "创建并切换",
      "dialog.creating": "正在创建…",
      "dialog.cancel": "取消",
      "error.INVALID_BRANCH_NAME": "分支名不合法：不能有空格或 ~ ^ : ? * [ ] \\ 等字符，也不能以 - 开头或以 .lock 结尾",
      "error.BRANCH_EXISTS": "同名本地分支已存在，请换一个名字",
      "error.WORKTREE_NOT_FOUND": "该工作树已不在仓库中，请刷新后重试",
      "error.WORKTREE_MISSING": "该工作树的目录不存在，请刷新后重试",
      "error.BRANCH_NOT_FOUND": "该分支已不存在，请刷新后重试",
      "error.BUSY": "当前会话正在运行，请等这一轮结束后再切换",
      "error.NOT_A_GIT_REPO": "当前目录不在 Git 仓库中",
      "error.SESSION_NOT_LOADED": "当前会话尚未就绪，请稍后重试",
      "error.GIT_NOT_FOUND": "找不到 git 命令，请确认 Git 已安装并加入 PATH",
      "error.GIT_FAILED": "Git 操作失败",
      "error.CANCELLED": "操作已取消",
      "error.NO_COMMIT": "仓库还没有可用的提交，无法创建工作树",
      "error.NO_MAIN_WORKTREE": "这个仓库没有可返回的主工作树",
      "error.CWD_UNAVAILABLE": "当前会话的工作目录不可用",
      "error.POOL_EXHAUSTED": "无法在工作树池中分配目录",
      "error.BAD_REQUEST": "请求格式有误",
      "error.UNKNOWN_ACTION": "不支持的操作",
      "error.NETWORK": "无法连接 DSH 宿主，请确认应用仍在运行后重试",
      "error.UNKNOWN": "操作失败",
    };

    const en = {
      "chip.aria": "Switch worktree or branch, currently: {branch}",
      "chip.detached": "Detached HEAD",
      "chip.retry": "Could not read branches — click to retry",
      "row.createWorktree": "Creates worktree",
      "menu.searchPlaceholder": "Search worktrees or branches…",
      "menu.searchAria": "Search worktrees or branches",
      "group.worktrees": "Worktrees",
      "group.local": "Other local branches",
      "group.remote": "Remote branches",
      "group.localHint": "Not checked out · click to create a worktree",
      "group.remoteHint": "Click to create a tracking branch and worktree",
      "tag.current": "Current",
      "tag.main": "Main worktree",
      "tag.locked": "Locked",
      "tag.missing": "Missing",
      "action.new": "New branch with worktree…",
      "action.exit": "Back to main worktree",
      "more.hidden": "{count} more hidden — type to search all",
      "state.loading": "Reading repository…",
      "state.empty": "No matching worktrees or branches",
      "busy.switching": "Switching…",
      "busy.preparing": "Preparing branch worktree…",
      "busy.exiting": "Returning to main worktree…",
      "busy.creating": "Creating branch and checking out files…",
      "dialog.title": "New branch with worktree",
      "dialog.name": "New branch name",
      "dialog.namePlaceholder": "e.g. feature/my-task",
      "dialog.base": "Start from",
      "dialog.baseHead": "Current HEAD ({branch})",
      "dialog.hint": "A separate worktree is created under .agents/worktrees and this session switches to it. Uncommitted changes in existing worktrees stay untouched. These worktrees are not removed automatically when the session is archived; remove them with git worktree remove when no longer needed.",
      "dialog.target": "Will be checked out at .agents/worktrees/{path}",
      "dialog.create": "Create and switch",
      "dialog.creating": "Creating…",
      "dialog.cancel": "Cancel",
      "error.INVALID_BRANCH_NAME": "Invalid branch name: no spaces or ~ ^ : ? * [ ] \\, must not start with - or end with .lock",
      "error.BRANCH_EXISTS": "A local branch with this name already exists",
      "error.WORKTREE_NOT_FOUND": "That worktree is no longer in this repository. Refresh and try again",
      "error.WORKTREE_MISSING": "That worktree directory is missing. Refresh and try again",
      "error.BRANCH_NOT_FOUND": "That branch no longer exists. Refresh and try again",
      "error.BUSY": "This session is busy. Switch again after the current turn finishes",
      "error.NOT_A_GIT_REPO": "The current directory is not inside a Git repository",
      "error.SESSION_NOT_LOADED": "The session is not ready yet. Try again shortly",
      "error.GIT_NOT_FOUND": "git was not found. Make sure Git is installed and on PATH",
      "error.GIT_FAILED": "Git operation failed",
      "error.CANCELLED": "Cancelled",
      "error.NO_COMMIT": "The repository has no commit yet, so no worktree can be created",
      "error.NO_MAIN_WORKTREE": "This repository has no main worktree to return to",
      "error.CWD_UNAVAILABLE": "The session's working directory is unavailable",
      "error.POOL_EXHAUSTED": "Could not allocate a directory in the worktree pool",
      "error.BAD_REQUEST": "Malformed request",
      "error.UNKNOWN_ACTION": "Unsupported operation",
      "error.NETWORK": "Cannot reach the DSH host. Check that the app is still running",
      "error.UNKNOWN": "Operation failed",
    };

    // ------------------------------------------------------------------ 纯函数（便于单测）

    class ApiError extends Error {
      constructor(code, message) {
        super(message || code);
        this.name = "ApiError";
        this.code = code;
      }
    }

    /**
     * 与 Host 侧同口径的「新分支名」预检；通过返回 null，否则返回错误码。
     * 最终仍由 Host 的 git check-ref-format 把关。
     */
    function branchNameProblem(value) {
      if (typeof value !== "string" || value.length === 0) return "INVALID_BRANCH_NAME";
      if (value !== value.trim()) return "INVALID_BRANCH_NAME";
      if (value.length > 200) return "INVALID_BRANCH_NAME";
      if (/[\x00-\x20\x7f~^:?*[\]\\]/.test(value)) return "INVALID_BRANCH_NAME";
      if (value.startsWith("-")) return "INVALID_BRANCH_NAME";
      if (value.startsWith("/") || value.endsWith("/") || value.includes("//")) return "INVALID_BRANCH_NAME";
      if (value.endsWith(".") || value.includes("..") || value.includes("@{")) return "INVALID_BRANCH_NAME";
      if (value === "@" || value === ".") return "INVALID_BRANCH_NAME";
      if (value.split("/").some((part) => part.length === 0 || part.startsWith(".") || part.endsWith(".lock"))) return "INVALID_BRANCH_NAME";
      return null;
    }

    /** 把 Host 状态整理成菜单要画的三组行。 */
    function buildMenuModel(info, query) {
      const emptyModel = { worktrees: [], local: [], remote: [], exit: false, empty: true, hiddenLocal: 0, hiddenRemote: 0 };
      if (info === null || info === undefined || info.current === null || info.current === undefined) return emptyModel;
      const needle = String(query === null || query === undefined ? "" : query).trim().toLowerCase();
      const matches = (...parts) => {
        if (needle === "") return true;
        return parts.some((part) => typeof part === "string" && part.toLowerCase().includes(needle));
      };
      const allWorktrees = (info.worktrees || []).filter((item) => item.bare !== true);
      const sortedWorktrees = [...allWorktrees].sort((a, b) => {
        const mainDelta = Number(b.main === true) - Number(a.main === true);
        if (mainDelta !== 0) return mainDelta;
        return String(a.branch || a.path).localeCompare(String(b.branch || b.path));
      });
      const worktrees = sortedWorktrees
        .filter((item) => matches(item.branch || "", item.path || "", item.poolName || "", item.detached === true ? "detached" : ""))
        .map((item) => ({
          key: "worktree:" + item.path,
          kind: "worktree",
          path: item.path,
          branch: item.branch === undefined ? null : item.branch,
          name: item.branch || (item.detached === true ? "detached @ " + (item.commit || "?") : (item.commit || item.path)),
          commit: item.commit || null,
          poolName: item.poolName || null,
          current: item.current === true,
          main: item.main === true,
          locked: item.locked === true,
          missing: item.exists === false,
          disabled: item.exists === false || item.current === true,
        }));
      const checkedOut = new Set(allWorktrees.map((item) => item.branch).filter((name) => typeof name === "string" && name.length > 0));
      const localNames = new Set((info.branches || []).map((item) => item.name));
      const allLocal = (info.branches || [])
        .filter((item) => !checkedOut.has(item.name))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(a.name).localeCompare(String(b.name)));
      const matchedLocal = allLocal.filter((item) => matches(item.name, item.subject || ""));
      const localLimit = needle === "" ? LOCAL_LIMIT : 100;
      const local = matchedLocal.slice(0, localLimit).map((item) => ({
        key: "local:" + item.name,
        kind: "local",
        name: item.name,
        commit: item.commit || null,
        date: item.date || null,
        subject: item.subject || "",
      }));
      const remoteAll = [];
      for (const group of info.remotes || []) {
        for (const branch of group.branches || []) {
          if (localNames.has(branch.name)) continue;
          remoteAll.push({
            remote: group.name,
            branch: branch.name,
            full: branch.full || group.name + "/" + branch.name,
            commit: branch.commit || null,
            date: branch.date || null,
            subject: branch.subject || "",
          });
        }
      }
      const matchedRemote = remoteAll.filter((item) => matches(item.full, item.branch, item.subject || ""));
      const remoteLimit = needle === "" ? REMOTE_LIMIT : 100;
      const remote = matchedRemote.slice(0, remoteLimit).map((item) => ({
        key: "remote:" + item.full,
        kind: "remote",
        remote: item.remote,
        branch: item.branch,
        full: item.full,
        commit: item.commit || null,
        date: item.date || null,
        subject: item.subject || "",
      }));
      const atMain = allWorktrees.some((item) => item.current === true && item.main === true);
      const exit = allWorktrees.length > 0 && !atMain && allWorktrees.some((item) => item.main === true);
      return {
        worktrees,
        local,
        remote,
        exit,
        empty: worktrees.length === 0 && local.length === 0 && remote.length === 0,
        hiddenLocal: Math.max(0, matchedLocal.length - local.length),
        hiddenRemote: Math.max(0, matchedRemote.length - remote.length),
      };
    }

    /** 计算固定定位菜单相对视口的坐标：优先向下展开，空间不足时翻到上方。 */
    function menuPlacement(anchor, viewport) {
      const margin = 8;
      const gap = 6;
      const preferred = 430;
      const minHeight = 140;
      const width = Math.max(260, Math.min(384, viewport.width - margin * 2));
      const below = viewport.height - anchor.bottom - gap - margin;
      const above = anchor.top - gap - margin;
      let top;
      let maxHeight;
      if (below >= 260 || below >= above) {
        maxHeight = Math.max(minHeight, Math.min(preferred, below));
        top = anchor.bottom + gap;
      } else {
        maxHeight = Math.max(minHeight, Math.min(preferred, above));
        top = Math.max(margin, anchor.top - gap - maxHeight);
      }
      const left = Math.max(margin, Math.min(anchor.right - width, viewport.width - width - margin));
      return {
        top: Math.round(top),
        left: Math.round(left),
        width: Math.round(width),
        maxHeight: Math.round(maxHeight),
      };
    }

    /** 把错误码翻成用户可读的一句话；Git 失败等带上宿主给的原因。 */
    function describeError(t, error) {
      if (error === null || error === undefined) return t("error.UNKNOWN");
      const code = typeof error.code === "string" ? error.code : "UNKNOWN";
      const key = "error." + code;
      if (!(key in zh)) {
        const detail = typeof error.message === "string" && error.message !== "" ? error.message : "";
        return detail === "" ? t("error.UNKNOWN") : t("error.UNKNOWN") + "：" + detail;
      }
      const base = t(key);
      if (code === "GIT_FAILED" || code === "POOL_EXHAUSTED" || code === "INTERNAL") {
        const detail = typeof error.message === "string" ? error.message.trim() : "";
        if (detail !== "" && !base.includes(detail)) return base + "：" + detail;
      }
      return base;
    }

    /** 估算一个名字被放进工作树池后的相对路径（仅用于对话框预览）。 */
    function poolPreviewPath(name) {
      const clean = String(name).trim().replace(/^\/+|\/+$/g, "");
      return clean === "" ? "…" : clean;
    }

    async function api(action, payload, signal) {
      let response;
      try {
        response = await fetch(API_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, ...payload }),
          cache: "no-store",
          signal,
        });
      } catch (error) {
        if (error && error.name === "AbortError") throw new ApiError("CANCELLED", "aborted");
        throw new ApiError("NETWORK", error && error.message ? error.message : "network error");
      }
      if (!response.ok) throw new ApiError("NETWORK", "HTTP " + response.status);
      let data;
      try {
        data = await response.json();
      } catch {
        throw new ApiError("NETWORK", "invalid JSON response");
      }
      if (data === null || typeof data !== "object" || data.ok !== true) {
        const failure = data && data.error ? data.error : {};
        throw new ApiError(typeof failure.code === "string" ? failure.code : "UNKNOWN", typeof failure.message === "string" ? failure.message : "");
      }
      return data.value;
    }

    // ------------------------------------------------------------------ 图标（16px 线性）

    function svg(props, ...children) {
      return h("svg", {
        viewBox: "0 0 16 16", width: 14, height: 14, fill: "none", stroke: "currentColor",
        strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", ...props,
      }, ...children);
    }
    const iconBranch = () => svg({ className: "dws-icon" },
      h("circle", { cx: 4.5, cy: 3.5, r: 1.6 }),
      h("circle", { cx: 4.5, cy: 12.5, r: 1.6 }),
      h("circle", { cx: 11.5, cy: 5.5, r: 1.6 }),
      h("path", { d: "M4.5 5.1v5.8M11.5 7.1c0 2.3-1.9 3.3-4.1 3.5" }),
    );
    const iconWorktree = () => svg({ className: "dws-icon" },
      h("path", { d: "M3 4.2h4.4M3 8h3.2M3 11.8h4.4" }),
      h("path", { d: "M10.6 2.8l2.4 2.4-2.4 2.4M13 5.2H9.6" }),
      h("path", { d: "M10.6 10.8l2.4 2.4-2.4 2.4M13 13.2H9.6" }),
    );
    const iconChevron = () => svg({ className: "dws-chip-chevron", width: 12, height: 12 }, h("path", { d: "M4 6l4 4 4-4" }));
    const iconCheck = () => svg({ width: 12, height: 12, strokeWidth: 1.8 }, h("path", { d: "M3.2 8.4l2.9 2.9 6.7-7.2" }));
    const iconPlus = () => svg({}, h("path", { d: "M8 3.2v9.6M3.2 8h9.6" }));
    const iconBack = () => svg({}, h("path", { d: "M6.2 3.6L2.8 7l3.4 3.4M3 7h6.3a3.6 3.6 0 0 1 3.6 3.6v1.2" }));
    const iconSearch = () => svg({}, h("circle", { cx: 7, cy: 7, r: 4 }), h("path", { d: "M10.1 10.1l3.2 3.2" }));

    // ------------------------------------------------------------------ 样式（只引用主题令牌）

    const STYLES = `
.dws-root { display: inline-flex; flex: none; align-items: center; min-width: 0; }
.dws-chip { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 220px; height: 28px; padding: 0 6px 0 8px; border: none; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-secondary); font-family: inherit; font-size: 13px; font-weight: 500; line-height: 20px; white-space: nowrap; cursor: pointer; }
.dws-chip:hover:not(:disabled), .dws-chip[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.dws-chip:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.dws-chip:disabled { cursor: progress; opacity: .65; }
.dws-chip > svg { flex: none; }
.dws-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dws-chip-chevron { flex: none; color: var(--dsw-alias-label-secondary); transition: transform 120ms ease; }
.dws-chip[aria-expanded="true"] .dws-chip-chevron { transform: rotate(180deg); }
.dws-chip-error { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 76%, var(--dsw-alias-label-primary)); }
.dws-chip-error:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 76%, var(--dsw-alias-label-primary)); }
.dws-menu { position: fixed; z-index: 10000; display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 14px); box-shadow: 0 12px 36px rgba(0, 0, 0, .16), 0 2px 8px rgba(0, 0, 0, .08); font-size: 13px; line-height: 20px; text-align: left; }
.dws-search { flex: none; display: flex; align-items: center; gap: 6px; padding: 10px 12px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.dws-search-input { flex: 1; min-width: 0; height: 26px; padding: 0; border: none; outline: none; background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; line-height: 20px; }
.dws-search-input::placeholder { color: var(--dsw-alias-label-secondary); }
.dws-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 6px 6px; }
.dws-group + .dws-group { margin-top: 2px; }
.dws-group-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 8px 8px 4px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; }
.dws-group-hint { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.dws-row { display: flex; align-items: center; gap: 8px; box-sizing: border-box; width: 100%; min-height: 32px; padding: 5px 8px; border: none; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }
.dws-row:hover:not(:disabled), .dws-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover); }
.dws-row:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: -2px; }
.dws-row:disabled { cursor: default; }
.dws-row[data-missing="true"] { opacity: .6; }
.dws-row[data-missing="true"] .dws-row-name { text-decoration: line-through; }
.dws-row-icon { flex: none; display: inline-flex; color: var(--dsw-alias-label-tertiary); }
.dws-row[data-current="true"] .dws-row-icon { color: var(--dsw-alias-brand-primary); }
.dws-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.dws-row-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dws-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 12.5px; }
.dws-row-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; }
.dws-row-right { flex: none; display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; white-space: nowrap; }
.dws-row-meta { font-variant-numeric: tabular-nums; }
.dws-remote-prefix { color: var(--dsw-alias-label-secondary); }
.dws-tag { display: inline-flex; align-items: center; gap: 2px; flex: none; padding: 0 5px; border-radius: var(--dsw-radius-xs, 4px); background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.dws-tag-current { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); }
.dws-tag-warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 70%, var(--dsw-alias-label-primary)); }
.dws-tag-create { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); }
.dws-empty { padding: 18px 10px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dws-more { padding: 4px 8px 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; }
.dws-error { flex: none; margin: 0 6px 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 74%, var(--dsw-alias-label-primary)); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dws-busy { display: flex; align-items: center; gap: 8px; padding: 6px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dws-footer { flex: none; display: flex; flex-direction: column; gap: 1px; padding: 6px; border-top: 1px solid var(--dsw-alias-border-l1); }
.dws-foot-row { display: flex; align-items: center; gap: 8px; box-sizing: border-box; width: 100%; min-height: 32px; padding: 5px 8px; border: none; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-secondary); font-family: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }
.dws-foot-row:hover:not(:disabled), .dws-foot-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dws-foot-row:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: -2px; }
.dws-foot-row:disabled { cursor: default; opacity: .5; }
.dws-foot-row[data-accent="true"] { color: var(--dsw-alias-brand-primary); }
.dws-foot-row > svg { flex: none; }
.dws-spinner { flex: none; display: inline-block; width: 12px; height: 12px; box-sizing: border-box; border: 1.6px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-brand-primary); border-radius: 50%; animation: dws-spin .8s linear infinite; }
.dws-row-spinner { display: inline-flex; align-items: center; gap: 5px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
@keyframes dws-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dws-spinner { animation-duration: 2.4s; } .dws-chip-chevron { transition: none; } }
.dws-backdrop { position: fixed; inset: 0; z-index: 10020; display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 16px; background: rgba(0, 0, 0, .32); }
.dws-dialog { box-sizing: border-box; width: min(440px, 100%); max-height: calc(100vh - 32px); overflow: auto; padding: 20px; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 14px); box-shadow: 0 18px 48px rgba(0, 0, 0, .22); text-align: left; }
.dws-dialog-title { margin: 0 0 6px; font-size: 15px; font-weight: 600; line-height: 22px; }
.dws-dialog-sub { margin: 0 0 16px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dws-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.dws-field-label { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; line-height: 18px; }
.dws-input, .dws-select { box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm, 8px); outline: none; font-family: inherit; font-size: 13px; line-height: 20px; }
.dws-input { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
.dws-input:focus, .dws-select:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
.dws-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dws-field-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.dws-field-error { margin: 0; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 74%, var(--dsw-alias-label-primary)); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dws-dialog-error { margin: 0 0 2px; }
.dws-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
.dws-btn { height: 32px; padding: 0 14px; border-radius: var(--dsw-radius-sm, 8px); font-family: inherit; font-size: 13px; font-weight: 500; line-height: 20px; cursor: pointer; }
.dws-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.dws-btn:disabled { cursor: default; opacity: .55; }
.dws-btn-secondary { background: transparent; color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l2); }
.dws-btn-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dws-btn-primary { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-on-color, #fff); border: 1px solid transparent; }
.dws-btn-primary:hover:not(:disabled) { filter: brightness(.96); }
`;

    // ------------------------------------------------------------------ 组件

    /**
     * 工作树切换器：收起时是一枚 28px 的「分支名 ▾」胶囊，点开后是带搜索的菜单。
     * 所有 hooks 都在条件返回之前调用，保证会话切换时 hook 顺序稳定。
     */
    function WorktreeSwitcher(props) {
      const { t, sessionId, useDocumentPortal } = props;
      const Portal = useDocumentPortal();

      const [info, setInfo] = useState(null);
      const [phase, setPhase] = useState("loading"); // loading | ready | hidden（非 Git 仓库）| error（读取失败，可点胶囊重试）
      const [loadError, setLoadError] = useState(null);
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState("");
      const [busy, setBusy] = useState(null); // { key, text }
      const [actionError, setActionError] = useState(null);
      const [dialog, setDialog] = useState(null); // { name, base, error, busy }
      const [placement, setPlacement] = useState(null);
      const [reloadTick, setReloadTick] = useState(0);

      const infoRef = useRef(null);
      const aliveRef = useRef(true);
      const busyRef = useRef(false);
      const chipRef = useRef(null);
      const menuRef = useRef(null);

      infoRef.current = info;

      useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);

      // 首次读取 + 每次 reloadTick（窗口聚焦、打开菜单）时静默重读状态。
      useEffect(() => {
        if (typeof sessionId !== "string" || sessionId === "") return undefined;
        let cancelled = false;
        let timer = null;
        let attempt = 0;
        const load = async () => {
          try {
            const value = await api("status", { sessionId });
            if (cancelled) return;
            infoRef.current = value;
            setInfo(value);
            setLoadError(null);
            setPhase("ready");
          } catch (error) {
            if (cancelled) return;
            const code = error && error.code;
            if (code === "NOT_A_GIT_REPO") {
              infoRef.current = null;
              setInfo(null);
              setLoadError(null);
              setPhase("hidden");
              return;
            }
            if ((code === "SESSION_NOT_LOADED" || code === "CWD_UNAVAILABLE") && attempt < 8) {
              attempt += 1;
              timer = setTimeout(() => { void load(); }, 900);
              return;
            }
            // 已有上一次成功状态时保留它；否则显示可点击重试的胶囊，而不是静默消失。
            if (infoRef.current === null) {
              setLoadError(error);
              setPhase("error");
            }
          }
        };
        void load();
        return () => {
          cancelled = true;
          if (timer !== null) clearTimeout(timer);
        };
      }, [sessionId, reloadTick]);

      useEffect(() => {
        const onFocus = () => { setReloadTick((value) => value + 1); };
        window.addEventListener("focus", onFocus);
        return () => { window.removeEventListener("focus", onFocus); };
      }, []);

      // 仓库失效（例如被外部删除）时收起所有浮层。
      useEffect(() => {
        if (info === null) {
          if (open) setOpen(false);
          if (dialog !== null) setDialog(null);
        }
      }, [info, open, dialog]);

      const closeMenu = useCallback((focusChip) => {
        // 切换进行中不允许收起：保留行内与底部的进度反馈，等结果回来再自动关闭。
        if (busyRef.current) return;
        setOpen(false);
        setQuery("");
        setActionError(null);
        setPlacement(null);
        if (focusChip === true) {
          const element = chipRef.current;
          if (element !== null) element.focus();
        }
      }, []);

      const openMenu = useCallback(() => {
        if (busy !== null) return;
        setActionError(null);
        setQuery("");
        setOpen(true);
        // 每次打开都向宿主重读一遍，外部新建/删除的工作树立刻可见。
        setReloadTick((value) => value + 1);
      }, [busy]);

      // 菜单用 fixed 定位挂在应用文档层（Portal）里，避开 hero 滚动容器的裁剪。
      useLayoutEffect(() => {
        if (!open) {
          setPlacement(null);
          return undefined;
        }
        const anchor = chipRef.current;
        if (anchor === null) return undefined;
        const compute = () => {
          setPlacement(menuPlacement(anchor.getBoundingClientRect(), {
            width: window.innerWidth,
            height: window.innerHeight,
          }));
        };
        compute();
        window.addEventListener("resize", compute);
        window.addEventListener("scroll", compute, true);
        return () => {
          window.removeEventListener("resize", compute);
          window.removeEventListener("scroll", compute, true);
        };
      }, [open, info !== null]);

      // 点菜单与胶囊之外的地方收起。
      useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event) => {
          if (busyRef.current) return;
          const target = event.target;
          if (chipRef.current !== null && chipRef.current.contains(target)) return;
          if (menuRef.current !== null && menuRef.current.contains(target)) return;
          closeMenu(false);
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        return () => { document.removeEventListener("pointerdown", onPointerDown, true); };
      }, [open, closeMenu]);

      const runAction = useCallback(async (action, payload, busyKey, busyText) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy({ key: busyKey, text: busyText });
        setActionError(null);
        try {
          const value = await api(action, { sessionId, ...payload });
          if (!aliveRef.current) return;
          busyRef.current = false;
          infoRef.current = value;
          setInfo(value);
          setPhase("ready");
          setBusy(null);
          setOpen(false);
          setQuery("");
          setPlacement(null);
          const element = chipRef.current;
          if (element !== null) element.focus();
        } catch (error) {
          if (!aliveRef.current) return;
          busyRef.current = false;
          setBusy(null);
          setActionError(error);
        }
      }, [sessionId]);

      const activate = useCallback((item) => {
        if (busy !== null || item.disabled === true) return;
        if (item.kind === "worktree") {
          void runAction("switch-worktree", { path: item.path }, item.key, t("busy.switching"));
        } else if (item.kind === "local") {
          void runAction("switch-branch", { name: item.name }, item.key, t("busy.preparing"));
        } else if (item.kind === "remote") {
          void runAction("switch-remote", { remote: item.remote, branch: item.branch }, item.key, t("busy.preparing"));
        }
      }, [busy, runAction, t]);

      const exitToMain = useCallback(() => {
        if (busy !== null) return;
        void runAction("exit", {}, "exit", t("busy.exiting"));
      }, [busy, runAction, t]);

      const openDialog = useCallback(() => {
        if (busy !== null) return;
        setOpen(false);
        setPlacement(null);
        setQuery("");
        setActionError(null);
        setDialog({ name: "", base: "", error: null, busy: false });
      }, [busy]);

      const closeDialog = useCallback(() => {
        if (dialog === null || dialog.busy) return;
        setDialog(null);
        requestAnimationFrame(() => {
          const element = chipRef.current;
          if (element !== null) element.focus();
        });
      }, [dialog]);

      const submitDialog = useCallback((event) => {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (dialog === null || dialog.busy || busyRef.current) return;
        const name = dialog.name.trim();
        if (branchNameProblem(name) !== null) {
          setDialog((current) => (current === null ? null : { ...current, error: { code: "INVALID_BRANCH_NAME", message: "" } }));
          return;
        }
        busyRef.current = true;
        setBusy({ key: "dialog", text: t("busy.creating") });
        setDialog((current) => (current === null ? null : { ...current, busy: true, error: null, name }));
        api("create-branch", { sessionId, name, from: dialog.base === "" ? null : dialog.base }).then((value) => {
          if (!aliveRef.current) return;
          busyRef.current = false;
          infoRef.current = value;
          setInfo(value);
          setPhase("ready");
          setBusy(null);
          setDialog(null);
          const element = chipRef.current;
          if (element !== null) element.focus();
        }).catch((error) => {
          if (!aliveRef.current) return;
          busyRef.current = false;
          setBusy(null);
          setDialog((current) => (current === null ? null : { ...current, busy: false, error }));
        });
      }, [dialog, sessionId, t]);

      const model = useMemo(() => buildMenuModel(info, query), [info, query]);

      const onPortalKeyDown = useCallback((event) => {
        if (event.key !== "Escape") return;
        if (dialog !== null) {
          if (!dialog.busy) {
            event.stopPropagation();
            closeDialog();
          }
          return;
        }
        if (open) {
          event.stopPropagation();
          closeMenu(true);
        }
      }, [dialog, open, closeDialog, closeMenu]);

      /** 菜单内 ↑/↓ 在「搜索框 → 可用行 → 底部操作」之间移动焦点。 */
      const moveFocus = useCallback((event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
        const menu = menuRef.current;
        if (menu === null) return false;
        const items = Array.from(menu.querySelectorAll("input.dws-search-input, button[data-dws-row]:not(:disabled), button.dws-foot-row:not(:disabled)"));
        const current = items.indexOf(document.activeElement);
        if (current < 0) return false;
        event.preventDefault();
        const nextIndex = event.key === "ArrowDown" ? Math.min(items.length - 1, current + 1) : Math.max(0, current - 1);
        const next = items[nextIndex];
        if (next !== undefined && next !== null) next.focus();
        return true;
      }, []);

      const onSearchKeyDown = useCallback((event) => {
        if (moveFocus(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          const candidates = [
            ...model.worktrees.filter((item) => item.disabled !== true),
            ...model.local,
            ...model.remote,
          ];
          if (candidates.length === 1) activate(candidates[0]);
        }
      }, [moveFocus, model, activate]);

      /** 对话框的 Tab 焦点陷阱：在输入框、起点与按钮之间循环。 */
      const onDialogKeyDown = useCallback((event) => {
        if (event.key !== "Tab") return;
        const dialogNode = event.currentTarget;
        const focusables = Array.from(dialogNode.querySelectorAll("input:not(:disabled), select:not(:disabled), button:not(:disabled)"));
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }, []);

      // 对话框里的分支名预检（实时）。
      const dialogName = dialog === null ? "" : dialog.name.trim();
      const dialogProblem = dialog === null || dialogName === "" ? null : branchNameProblem(dialogName);
      const dialogError = dialog === null ? null : dialog.error;
      // 只有「名字本身」的问题标红输入框；BUSY / Git 失败等整体性失败放到底部横幅，不误导成名字写错。
      const nameErrorCode = dialogError !== null && (dialogError.code === "INVALID_BRANCH_NAME" || dialogError.code === "BRANCH_EXISTS" || dialogError.code === "BRANCH_NOT_FOUND")
        ? dialogError.code
        : null;
      const nameError = dialogProblem !== null ? t("error." + dialogProblem) : nameErrorCode !== null ? describeError(t, dialogError) : null;
      const formError = dialogError !== null && nameErrorCode === null ? describeError(t, dialogError) : null;

      // ---- 读取失败（非「不是 Git 仓库」）：给一个可以点的重试胶囊，避免被遮住的内置控件消失后毫无入口。
      if (phase === "error" && infoRef.current === null) {
        const reason = describeError(t, loadError);
        return h("span", { className: "dws-root", "data-worktree-switcher": "" },
          h("button", {
            type: "button",
            className: "dws-chip dws-chip-error",
            "data-dws-retry": "",
            title: reason,
            "aria-label": reason + " — " + t("chip.retry"),
            onClick: () => { setLoadError(null); setPhase("loading"); setReloadTick((value) => value + 1); },
          }, iconBranch(), h("span", { className: "dws-chip-label" }, t("chip.retry")), iconChevron()),
        );
      }

      // ---- 加载中 / 非 Git 仓库：不占位（内置单元同样不显示）。
      if (phase !== "ready" || info === null || info.current === null || info.current === undefined) return null;

      const currentLabel = info.current.branch || (info.current.commit ? "@" + info.current.commit : t("chip.detached"));
      const chipAria = t("chip.aria", { branch: currentLabel });

      const renderTag = (label, extraClass, withCheck) => h("span", { className: "dws-tag" + (extraClass ? " " + extraClass : "") },
        withCheck === true ? iconCheck() : null, label);

      const renderWorktreeRow = (item) => {
        const rowBusy = busy !== null && busy.key === item.key;
        const location = item.poolName !== null ? ".agents/worktrees/" + item.poolName : item.path;
        return h("button", {
          key: item.key,
          type: "button",
          role: "menuitem",
          className: "dws-row",
          "data-dws-row": "",
          "data-kind": "worktree",
          "data-current": item.current ? "true" : undefined,
          "data-missing": item.missing ? "true" : undefined,
          disabled: busy !== null || item.disabled === true,
          title: item.path,
          onClick: () => { activate(item); },
          onKeyDown: moveFocus,
        },
          h("span", { className: "dws-row-icon" }, item.main ? iconWorktree() : iconBranch()),
          h("span", { className: "dws-row-main" },
            h("span", { className: "dws-row-line" },
              h("span", { className: "dws-row-name" }, item.name),
              item.current ? renderTag(t("tag.current"), "dws-tag-current", false) : null,
              item.main && !item.current ? renderTag(t("tag.main"), "", false) : null,
              item.locked ? renderTag(t("tag.locked"), "", false) : null,
              item.missing ? renderTag(t("tag.missing"), "dws-tag-warn", false) : null,
            ),
            h("span", { className: "dws-row-sub" }, location),
          ),
          h("span", { className: "dws-row-right" },
            rowBusy ? h("span", { className: "dws-row-spinner" }, h("span", { className: "dws-spinner" })) : null,
          ),
        );
      };

      const renderBranchRow = (item) => {
        const rowBusy = busy !== null && busy.key === item.key;
        const isRemote = item.kind === "remote";
        const meta = [item.commit, item.date].filter(Boolean).join(" · ");
        let nameNode;
        if (isRemote) {
          const prefix = item.remote + "/";
          const rest = item.branch.startsWith(prefix) ? item.branch.slice(prefix.length) : item.branch;
          nameNode = h("span", { className: "dws-row-name" },
            h("span", { className: "dws-remote-prefix" }, prefix), rest);
        } else {
          nameNode = h("span", { className: "dws-row-name" }, item.name);
        }
        return h("button", {
          key: item.key,
          type: "button",
          role: "menuitem",
          className: "dws-row",
          "data-dws-row": "",
          "data-kind": item.kind,
          disabled: busy !== null,
          title: item.subject || (isRemote ? item.full : item.name),
          onClick: () => { activate(item); },
          onKeyDown: moveFocus,
        },
          h("span", { className: "dws-row-icon" }, iconBranch()),
          h("span", { className: "dws-row-main" },
            h("span", { className: "dws-row-line" }, nameNode),
          ),
          h("span", { className: "dws-row-right" },
            rowBusy
              ? h("span", { className: "dws-row-spinner" }, h("span", { className: "dws-spinner" }))
              : h(React.Fragment, null,
                renderTag(t("row.createWorktree"), "dws-tag-create", false),
                meta !== "" ? h("span", { className: "dws-row-meta" }, meta) : null),
          ),
        );
      };

      const listNodes = [];
      if (model.empty) {
        listNodes.push(h("div", { key: "empty", className: "dws-empty" }, t("state.empty")));
      }
      if (model.worktrees.length > 0) {
        listNodes.push(h("div", { key: "group-worktrees", className: "dws-group", role: "group", "aria-label": t("group.worktrees") },
          h("div", { className: "dws-group-title", role: "presentation" }, h("span", null, t("group.worktrees"))),
          ...model.worktrees.map(renderWorktreeRow),
        ));
      }
      if (model.local.length > 0) {
        listNodes.push(h("div", { key: "group-local", className: "dws-group", role: "group", "aria-label": t("group.local") },
          h("div", { className: "dws-group-title", role: "presentation" },
            h("span", null, t("group.local")),
            h("span", { className: "dws-group-hint" }, t("group.localHint")),
          ),
          ...model.local.map(renderBranchRow),
        ));
      }
      if (model.remote.length > 0) {
        listNodes.push(h("div", { key: "group-remote", className: "dws-group", role: "group", "aria-label": t("group.remote") },
          h("div", { className: "dws-group-title", role: "presentation" },
            h("span", null, t("group.remote")),
            h("span", { className: "dws-group-hint" }, t("group.remoteHint")),
          ),
          ...model.remote.map(renderBranchRow),
        ));
      }
      if (model.hiddenLocal > 0) listNodes.push(h("div", { key: "more-local", className: "dws-more" }, t("more.hidden", { count: model.hiddenLocal })));
      if (model.hiddenRemote > 0) listNodes.push(h("div", { key: "more-remote", className: "dws-more" }, t("more.hidden", { count: model.hiddenRemote })));

      const footerNodes = [];
      if (busy !== null) {
        footerNodes.push(h("div", { key: "busy", className: "dws-busy", role: "status" }, h("span", { className: "dws-spinner" }), h("span", null, busy.text)));
      }
      if (model.exit) {
        footerNodes.push(h("button", {
          key: "exit",
          type: "button",
          className: "dws-foot-row",
          "data-dws-action": "exit",
          disabled: busy !== null,
          onClick: exitToMain,
          onKeyDown: moveFocus,
        }, iconBack(), h("span", null, t("action.exit"))));
      }
      footerNodes.push(h("button", {
        key: "new",
        type: "button",
        className: "dws-foot-row",
        "data-accent": "true",
        "data-dws-action": "new",
        disabled: busy !== null,
        onClick: openDialog,
        onKeyDown: moveFocus,
      }, iconPlus(), h("span", null, t("action.new"))));

      const menu = open && placement !== null
        ? h("div", {
          ref: menuRef,
          className: "dws-menu",
          role: "menu",
          "aria-label": t("menu.searchAria"),
          "data-dws-menu": "",
          style: { top: placement.top + "px", left: placement.left + "px", width: placement.width + "px", maxHeight: placement.maxHeight + "px" },
        },
          h("div", { className: "dws-search" },
            iconSearch(),
            h("input", {
              className: "dws-search-input",
              type: "text",
              role: "searchbox",
              value: query,
              placeholder: t("menu.searchPlaceholder"),
              "aria-label": t("menu.searchAria"),
              autoFocus: true,
              spellCheck: false,
              autoComplete: "off",
              autoCapitalize: "off",
              onChange: (event) => { setQuery(event.target.value); },
              onKeyDown: onSearchKeyDown,
            }),
          ),
          h("div", { className: "dws-list", role: "presentation" }, ...listNodes),
          actionError !== null ? h("div", { className: "dws-error", role: "alert", "data-dws-error": "" }, describeError(t, actionError)) : null,
          h("div", { className: "dws-footer", role: "presentation" }, ...footerNodes),
        )
        : null;

      const dialogNode = dialog === null
        ? null
        : h("div", {
          className: "dws-backdrop",
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !dialog.busy) closeDialog();
          },
        },
          h("div", { className: "dws-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "dws-dialog-title", "data-dws-dialog": "", onKeyDown: onDialogKeyDown },
            h("h2", { id: "dws-dialog-title", className: "dws-dialog-title" }, t("dialog.title")),
            h("p", { className: "dws-dialog-sub" }, t("dialog.hint")),
            h("form", { onSubmit: submitDialog, noValidate: true },
              h("div", { className: "dws-field" },
                h("label", { className: "dws-field-label", htmlFor: "dws-new-branch" }, t("dialog.name")),
                h("input", {
                  id: "dws-new-branch",
                  className: "dws-input",
                  type: "text",
                  value: dialog.name,
                  placeholder: t("dialog.namePlaceholder"),
                  autoFocus: true,
                  autoComplete: "off",
                  autoCapitalize: "off",
                  spellCheck: false,
                  disabled: dialog.busy,
                  "aria-invalid": nameError !== null ? "true" : undefined,
                  "aria-describedby": "dws-new-branch-msg",
                  onChange: (event) => {
                    const nextName = event.target.value;
                    setDialog((current) => (current === null ? null : { ...current, name: nextName, error: null }));
                  },
                }),
                nameError !== null
                  ? h("p", { id: "dws-new-branch-msg", className: "dws-field-error", role: "alert" }, nameError)
                  : dialogName !== ""
                    ? h("p", { id: "dws-new-branch-msg", className: "dws-field-hint" }, t("dialog.target", { path: poolPreviewPath(dialogName) }))
                    : null,
              ),
              h("div", { className: "dws-field" },
                h("label", { className: "dws-field-label", htmlFor: "dws-new-base" }, t("dialog.base")),
                h("select", {
                  id: "dws-new-base",
                  className: "dws-select",
                  value: dialog.base,
                  disabled: dialog.busy,
                  onChange: (event) => {
                    const nextBase = event.target.value;
                    setDialog((current) => (current === null ? null : { ...current, base: nextBase, error: null }));
                  },
                },
                  h("option", { value: "" }, t("dialog.baseHead", { branch: info.current.branch || info.current.commit || "HEAD" })),
                  ...(info.branches || []).filter((branch) => branch.name !== info.current.branch).map((branch) => h("option", { key: branch.name, value: branch.name }, branch.name)),
                ),
              ),
              formError !== null ? h("div", { className: "dws-error dws-dialog-error", role: "alert", "data-dws-error": "" }, formError) : null,
              h("div", { className: "dws-dialog-actions" },
                h("button", {
                  type: "button",
                  className: "dws-btn dws-btn-secondary",
                  disabled: dialog.busy,
                  onClick: closeDialog,
                }, t("dialog.cancel")),
                h("button", {
                  type: "submit",
                  className: "dws-btn dws-btn-primary",
                  disabled: dialog.busy || dialogName === "" || dialogProblem !== null,
                }, dialog.busy ? t("dialog.creating") : t("dialog.create")),
              ),
            ),
          ),
        );

      return h(React.Fragment, null,
        h("span", { className: "dws-root", "data-worktree-switcher": "" },
          h("button", {
            ref: chipRef,
            type: "button",
            className: "dws-chip",
            "data-dws-chip": "",
            "aria-haspopup": "menu",
            "aria-expanded": open,
            "aria-label": chipAria,
            title: chipAria,
            disabled: busy !== null,
            onClick: () => { if (open) closeMenu(true); else openMenu(); },
          },
            iconBranch(),
            h("span", { className: "dws-chip-label" }, currentLabel),
            iconChevron(),
          ),
        ),
        h(Portal, { onKeyDown: onPortalKeyDown }, menu, dialogNode),
      );
    }

    // ------------------------------------------------------------------ 接线

    const inject = ["slots", "locale"];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "worktree-switcher: dictionaries");
      ctx.effect(() => {
        if (typeof document === "undefined") return undefined;
        const tag = document.createElement("style");
        tag.dataset.plugin = "dsh-worktree-switcher";
        tag.dataset.pluginCss = "dsh-worktree-switcher/client";
        tag.textContent = STYLES;
        document.head.appendChild(tag);
        return () => { tag.remove(); };
      }, "worktree-switcher: styles");

      // 以同名 id + 更低 priority 遮住内置的工作树选项（0.4.0-rc.1 起 id 为
      // worktree-ui.option；旧版为 forge-panel.worktree）。列表槽位按「同一 id 最低
      // priority 获胜」渲染（rc.1 dsh-client-ui-slots 仍如此）；本插件卸载或组件崩溃时
      // 自动回落到内置版。
      ctx.effect(() => ctx.slots.inject("conversation.hero.options", () => ctx.slots.register({
        name: "conversation.hero.options",
        id: "worktree-ui.option",
        priority: -1,
        order: 0,
        locale: NS,
      }, WorktreeSwitcher)), "worktree-switcher: hero option");
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.__internals = {
      NS,
      API_URL,
      zh,
      en,
      ApiError,
      branchNameProblem,
      buildMenuModel,
      menuPlacement,
      describeError,
      poolPreviewPath,
    };
    return module.exports;
  },
});
