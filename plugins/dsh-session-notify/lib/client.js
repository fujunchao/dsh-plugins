/**
 * dsh-session-notify · 浏览器半
 *
 * 主战场。职责：
 *   1. 观察会话状态，判断「从干活变成等你」；
 *   2. 请宿主半弹带协议 launch 的 Windows 11 原生通知；
 *   3. 点击由协议脚本记录会话并拉起窗口，渲染进程消费后切会话；
 *   4. 提供「设置 → 插件」里的配置卡片。
 *
 * 关键事实（本机实测，DSH 0.4.0-rc.1 / Electron 44.11.5 / Win11）：
 *   - window.Notification 能弹 toast，但真实点击（正文或通知中心）不会可靠
 *     触发 onclick；点击也无法激活窗口；
 *   - 因此主路径改由宿主半用 toast XML 的 launch 属性走自定义协议，
 *     点击时写待跳转会话 + 拉起 DSH；window.Notification 只作回退。
 *
 * 纪律（dsh-doc/practices.md）：
 *   - 不 require 任何 @deepseek-ai/* 客户端包；
 *   - 工厂内无副作用，一切资源在 apply 里用 ctx.effect 注册并清理；
 *   - 不往 document.body 追加常驻 DOM（设置卡片走 slot）；
 *   - 样式用 --dsw-alias-* token，类名 dsn- 前缀。
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-notify',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    const h = React.createElement;

    /** 设置命名空间 = profile patch 里这一行的 id。 */
    const NS = 'session-notify';
    const LOCALE_NS = 'session-notify.settings';
    const STYLE_ID = 'dsh-session-notify/client';
    const RAISE_URL = '/dsh-session-notify/raise';
    const TEXT_URL = '/dsh-session-notify/text';
    const TOAST_URL = '/dsh-session-notify/toast';
    const PENDING_URL = '/dsh-session-notify/pending';
    /** 一条通知发出后等待点击结果的轮询间隔与最长时间。 */
    const PENDING_POLL_MS = 1_500;
    const PENDING_WATCH_MS = 10 * 60_000;

    /** 限流：滑动窗口与上限。 */
    const WINDOW_MS = 60_000;
    const WINDOW_LIMIT = 3;
    /** 同会话在这个间隔内不重复打扰（tag 替换只更新内容，不重新弹横幅）。 */
    const SAME_SESSION_QUIET_MS = 10_000;
    /** 正文截断长度。 */
    const BODY_LIMIT = 100;
    const ERROR_LIMIT = 80;

    const DEFAULTS = {
      enabled: true,
      onComplete: true,
      onQuestion: true,
      onError: true,
      privacyMode: false,
      rateLimit: true,
      includeProjectName: true,
    };

    const zh = {
      title: '会话通知',
      description: '会话跑完、代理提问或出错时弹出 Windows 11 通知，点击直接回到对应会话。',
      unavailable: '当前部署没有提供此配置命名空间。',
      sectionTriggers: '什么时候通知',
      sectionContent: '通知内容',
      sectionLimit: '频率',
      enabled: '启用通知',
      enabledHint: '总开关。关闭后不再弹出任何系统通知。',
      onComplete: '一轮回复结束',
      onCompleteHint: '代理把话说完、轮到你了的时候提醒。',
      onQuestion: '代理提问 / 需要审批',
      onQuestionHint: '代理调用 ask_user_question 或等你批准操作时提醒。',
      onError: '轮次出错',
      onErrorHint: '这一轮报错、被中断时提醒。',
      privacyMode: '隐私模式',
      privacyModeHint: '通知里不出现任何会话内容，只显示「会话需要你」。',
      includeProjectName: '标题带项目名',
      includeProjectNameHint: '形如「cz · 修复圆弧方向」，多项目并行时便于分辨。',
      rateLimit: '限制频率',
      rateLimitHint: '60 秒内最多 3 条，超出的合并成一条「另有 N 个会话在等你」。',
      save: '保存',
      saving: '保存中…',
      discard: '放弃修改',
      saved: '设置已保存。',
      saveFailed: '保存失败，请检查配置或服务日志。',
      unsupported: '当前环境不支持系统通知。',
      denied: '系统通知权限被拒绝，请在 Windows 设置里允许「DeepSeek Harness」。',
      preview: '发一条测试通知',
      previewSent: '已发送，留意屏幕右下角',
      previewTitle: 'DSH 通知测试',
      previewBody: '看到这条说明通知已经通了。点一下试试能不能回到会话。',
      notifComplete: '回复完成',
      notifQuestion: '需要你回答',
      notifApproval: '等待你的批准',
      notifError: '这一轮出错了',
      notifSummary: '另有 {count} 个会话在等你',
      notifNeedYou: '会话需要你',
      notifNewSession: '新会话',
      notifQuestionCount: '（共 {count} 问）',
    };

    const en = {
      title: 'Session notifications',
      description: 'A Windows 11 notification when a session finishes, asks you a question, or fails. Click it to jump back to that session.',
      unavailable: 'This deployment does not expose the settings namespace.',
      sectionTriggers: 'When to notify',
      sectionContent: 'Content',
      sectionLimit: 'Frequency',
      enabled: 'Enable notifications',
      enabledHint: 'Master switch. Turning it off stops every system notification.',
      onComplete: 'A reply finishes',
      onCompleteHint: 'Remind me when the agent is done and it is my turn again.',
      onQuestion: 'Agent asks / needs approval',
      onQuestionHint: 'Remind me when the agent asks a question or waits for approval.',
      onError: 'A turn fails',
      onErrorHint: 'Remind me when a turn errors or is interrupted.',
      privacyMode: 'Privacy mode',
      privacyModeHint: 'Show no session content at all — only "Session needs you".',
      includeProjectName: 'Include project name',
      includeProjectNameHint: 'Like "cz · Fix arc direction", so parallel projects stay distinguishable.',
      rateLimit: 'Limit the rate',
      rateLimitHint: 'At most 3 per minute; the rest merge into one "N more sessions waiting".',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard',
      saved: 'Settings saved.',
      saveFailed: 'Save failed. Check the configuration or service logs.',
      unsupported: 'This environment does not support system notifications.',
      denied: 'Notification permission is denied. Allow "DeepSeek Harness" in Windows settings.',
      preview: 'Send a test notification',
      previewSent: 'Sent — check the bottom-right corner',
      previewTitle: 'DSH notification test',
      previewBody: 'If you can see this, notifications work. Try clicking it.',
      notifComplete: 'Reply finished',
      notifQuestion: 'Needs your answer',
      notifApproval: 'Waiting for your approval',
      notifError: 'This turn failed',
      notifSummary: '{count} more sessions are waiting',
      notifNeedYou: 'Session needs you',
      notifNewSession: 'New session',
      notifQuestionCount: ' ({count} questions)',
    };

    // ---------------------------------------------------------------- 文本工具

    /**
     * 把 markdown 正文压成一行纯文本。
     * 代码块整体替换为 [代码]，避免把一大段源码塞进通知。
     * @param {string} input - 原始文本。
     * @param {number} limit - 截断长度。
     * @returns {string} 可直接进通知的文本。
     */
    function plainText(input, limit) {
      if (typeof input !== 'string' || input === '') return '';
      let text = input;
      text = text.replace(/```[\s\S]*?```/g, ' [代码] ');
      text = text.replace(/`([^`]*)`/g, '$1');
      text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' [图片] ');
      text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
      text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
      text = text.replace(/^\s{0,3}>\s?/gm, '');
      text = text.replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+/gm, '');
      text = text.replace(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ');
      text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
      text = text.replace(/(\*|_)(.*?)\1/g, '$2');
      text = text.replace(/~~(.*?)~~/g, '$1');
      text = text.replace(/\|/g, ' ');
      text = text.replace(/\s+/g, ' ').trim();
      if (text === '') return '';
      if (text.length <= limit) return text;
      return `${text.slice(0, limit)}…`;
    }

    /**
     * 取工作区目录名作为项目名。
     * @param {string | undefined} cwd - 会话工作目录。
     * @returns {string} 项目名；无法判断时为空串。
     */
    function projectNameOf(cwd) {
      if (typeof cwd !== 'string' || cwd === '') return '';
      const parts = cwd.split(/[\\/]+/).filter((part) => part !== '');
      return parts.length === 0 ? '' : parts[parts.length - 1];
    }

    /**
     * 通知的去重键。
     *
     * 为什么不直接写 `session-notify-<sessionId>`：Windows 的 toast tag 有长度上限。
     * 实测（Electron 44.7.0 / Win11 26100）：tag 48 字符能正常弹出，56 字符起
     * Chromium 会**静默丢弃整条通知** —— `new Notification()` 不抛错、不触发
     * `onerror`，`onshow` 也永远不来，屏幕上什么都没有。会话 id 本身就有 36 字符，
     * 拼进前缀必然越界（51 字符），于是所有真实通知都不弹。这里把会话 id 压成
     * 32 位 FNV-1a 的 base36，固定 10 字符。
     * @param {string} sessionId - 会话标识。
     * @returns {string} 短 tag，如 `sn-1x2y3z4`。
     */
    function tagOf(sessionId) {
      let hash = 0x811c9dc5;
      for (let index = 0; index < sessionId.length; index += 1) {
        hash ^= sessionId.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      return `sn-${hash.toString(36)}`;
    }

    // ------------------------------------------------------------ 通知管理器

    /**
     * 通知的发送、限流与点击处理。状态全在内存，插件重载即重置。
     */
    class Notifier {
      /**
       * @param {object} deps - 运行期依赖。
       * @param {() => object} deps.config - 读当前配置。
       * @param {(key: string, params?: object) => string} deps.t - 翻译。
       * @param {(sessionId: string) => void} deps.openSession - 跳转到会话。
       * @param {() => void} deps.raiseWindow - 请宿主半拉窗口。
       * @param {(sessionId: string) => 'ok' | 'archived' | 'gone'} deps.sessionState - 会话可打开性。
       * @param {(payload: object) => Promise<boolean>} [deps.showToast] - 请宿主半显示带协议回调的系统 toast。
       * @param {() => void} [deps.onHostToastShown] - 宿主半 toast 已显示，开始观察点击结果。
       */
      constructor(deps) {
        this.deps = deps;
        /** @type {Map<string, Notification>} 存活的通知，按 tag 索引。 */
        this.live = new Map();
        /** @type {number[]} 已发送通知的时间戳（滑动窗口）。 */
        this.sentAt = [];
        /** @type {Map<string, number>} 每个会话最近一次通知的时刻。 */
        this.lastBySession = new Map();
        /** 被限流挡下的会话，等窗口结束时汇总。 */
        this.deferred = new Set();
        /** @type {ReturnType<typeof setTimeout> | undefined} 汇总补发的定时器。 */
        this.summaryTimer = undefined;
        this.disposed = false;
        /** 同 tag 的最新一次宿主 toast 尝试序号，避免旧的失败回退覆盖新通知。 */
        this.sequence = 0;
        this.latestAttempt = new Map();
      }

      /** 当前环境能否发通知。 */
      static supported() {
        return typeof Notification !== 'undefined' && Notification.permission === 'granted';
      }

      /**
       * 发送或替换一条通知。
       * @param {string} tag - 去重键；同 tag 替换旧通知。
       * @param {string} title - 标题。
       * @param {string} body - 正文。
       * @param {() => void} [onClick] - 浏览器通知的点击行为（宿主 toast 走协议，不使用它）。
       * @param {string} [sessionId] - 点击后要回到的会话；空串表示只拉窗口。
       * @returns {boolean} 是否真的发出了。
       */
      show(tag, title, body, onClick, sessionId = '') {
        if (this.disposed) return false;

        if (this.deps.showToast !== undefined) {
          const attempt = ++this.sequence;
          this.latestAttempt.set(tag, attempt);
          let pending;
          try {
            pending = this.deps.showToast({ tag, title, body, sessionId });
          } catch {
            pending = undefined;
          }
          if (pending !== undefined) {
            Promise.resolve(pending).then((shown) => {
              if (this.disposed) return;
              if (shown) {
                this.deps.onHostToastShown?.();
                return;
              }
              if (this.latestAttempt.get(tag) === attempt) this.showBrowser(tag, title, body, onClick);
            }).catch(() => {
              if (!this.disposed && this.latestAttempt.get(tag) === attempt) this.showBrowser(tag, title, body, onClick);
            });
            return true;
          }
        }
        return this.showBrowser(tag, title, body, onClick);
      }

      /**
       * 退回浏览器 Web Notification（宿主 toast 不可用或失败时）。
       * @param {string} tag - 去重键。
       * @param {string} title - 标题。
       * @param {string} body - 正文。
       * @param {() => void} [onClick] - 点击行为。
       * @returns {boolean} 是否真的发出了。
       */
      showBrowser(tag, title, body, onClick) {
        if (this.disposed) return false;
        if (!Notifier.supported()) return false;
        const previous = this.live.get(tag);
        if (previous !== undefined) {
          previous.onclick = null;
          previous.onclose = null;
          try {
            previous.close();
          } catch {
            /* 已关闭 */
          }
          this.live.delete(tag);
        }
        let notification;
        try {
          // 回退路径保留 requireInteraction：它在旧环境里能让 toast 变成可交互通知。
          // 当前环境真正可靠的点击回跳走宿主半的协议 toast，不依赖这个回调。
          notification = new Notification(title, { body, tag, requireInteraction: true });
        } catch (error) {
          console.warn('[dsh-session-notify] 创建通知失败：', error);
          return false;
        }
        this.live.set(tag, notification);
        notification.onerror = () => {
          console.warn('[dsh-session-notify] 通知未能显示');
        };
        notification.onclick = () => {
          if (this.live.get(tag) === notification) this.live.delete(tag);
          try {
            notification.close();
          } catch {
            /* 已关闭 */
          }
          onClick?.();
        };
        notification.onclose = () => {
          if (this.live.get(tag) === notification) this.live.delete(tag);
        };
        return true;
      }

      /**
       * 按限流策略决定是否立刻发。
       * @param {string} sessionId - 会话标识。
       * @param {() => void} send - 真正发送的动作。
       */
      dispatch(sessionId, send) {
        const config = this.deps.config();
        if (config.enabled !== true) return;

        const now = Date.now();
        const last = this.lastBySession.get(sessionId);
        if (last !== undefined && now - last < SAME_SESSION_QUIET_MS) return;

        if (config.rateLimit !== true) {
          this.lastBySession.set(sessionId, now);
          send();
          return;
        }

        this.sentAt = this.sentAt.filter((at) => now - at < WINDOW_MS);
        if (this.sentAt.length >= WINDOW_LIMIT) {
          this.deferred.add(sessionId);
          this.scheduleSummary();
          return;
        }
        this.sentAt.push(now);
        this.lastBySession.set(sessionId, now);
        send();
      }

      /** 窗口结束前补发一条汇总，保证被挡下的会话不会静默消失。 */
      scheduleSummary() {
        if (this.summaryTimer !== undefined) return;
        const now = Date.now();
        const oldest = this.sentAt.length === 0 ? now : this.sentAt[0];
        const delay = Math.max(1_000, oldest + WINDOW_MS - now + 50);
        this.summaryTimer = setTimeout(() => {
          this.summaryTimer = undefined;
          const count = this.deferred.size;
          this.deferred.clear();
          if (count === 0 || this.disposed) return;
          const text = this.deps.t('notifSummary', { count });
          this.show('sn-summary', 'DSH', text, () => {
            // 汇总不知道你想看哪个，只把窗口拉回来。
            this.deps.raiseWindow();
          }, '');
        }, delay);
      }

      /** 撤掉全部通知并停止定时器。 */
      dispose() {
        this.disposed = true;
        if (this.summaryTimer !== undefined) {
          clearTimeout(this.summaryTimer);
          this.summaryTimer = undefined;
        }
        for (const notification of this.live.values()) {
          notification.onclick = null;
          notification.onclose = null;
          try {
            notification.close();
          } catch {
            /* 已关闭 */
          }
        }
        this.live.clear();
        this.latestAttempt.clear();
      }
    }

    // ---------------------------------------------------------------- 样式

    const STYLE = `
.dsn-form{display:block}
.dsn-status{color:var(--dsw-alias-label-tertiary);margin:12px 0;font-size:12px;line-height:1.5}
.dsn-section{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;padding:6px 0 2px}
.dsn-field{display:flex;align-items:flex-start;gap:12px;padding:12px 0}
.dsn-field+.dsn-field{border-top:1px solid var(--dsw-alias-border-l2)}
.dsn-field-text{display:flex;min-width:0;flex:1;flex-direction:column;gap:4px}
.dsn-label{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:550;line-height:1.4}
.dsn-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5}
.dsn-switch{appearance:none;flex:none;position:relative;width:38px;height:22px;margin-top:2px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-sunken);cursor:pointer;transition:background .16s,border-color .16s}
.dsn-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .16s,background .16s}
.dsn-switch[aria-checked=true]{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary)}
.dsn-switch[aria-checked=true]::after{transform:translateX(16px);background:var(--dsw-alias-bg-layer-1)}
.dsn-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsn-switch:disabled{opacity:.5;cursor:default}
.dsn-footer{display:block;padding:14px 0 2px;border-top:1px solid var(--dsw-alias-border-l2);margin-top:8px}
.dsn-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsn-button{appearance:none;font:inherit;font-size:12px;font-weight:600;cursor:pointer;border-radius:8px;padding:7px 14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);transition:background .16s,border-color .16s;white-space:nowrap}
.dsn-button:hover:not(:disabled){background:var(--dsw-alias-bg-hover)}
.dsn-button[data-variant=primary]{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1)}
.dsn-button:disabled{opacity:.45;cursor:default}
.dsn-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsn-note{display:block;margin-top:10px;font-size:12px;line-height:1.5}
.dsn-note[data-tone=ok]{color:var(--dsw-alias-label-tertiary)}
.dsn-note[data-tone=bad]{color:#d92d20}
`;

    // ------------------------------------------------------------ 设置卡片

    /**
     * 设置卡片。手写控件（不 require primitives），开关用 role="switch" + aria-checked。
     *
     * 插槽 owner 会问两种视图：
     *   - `summary`：列表页那一行，owner 自己渲染标题，这里只给一句描述（纯文本）；
     *   - `page`：详情页，owner 已渲染标题与描述，这里只给表单体。
     * @param {object} props - 插槽注入的属性：view、scope 与 t。
     * @returns {import('react').ReactElement | string} 卡片。
     */
    function NotifySettingsCard(props) {
      const { view = 'page', scope, t, previewToast } = props;
      const snapshot = React.useSyncExternalStore(
        (onChange) => scope.subscribe(onChange),
        () => scope.getSnapshot(),
      );
      const [draft, setDraft] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState(null);

      if (view === 'summary') return t('description');

      const served = snapshot !== undefined && snapshot !== null && snapshot.status === 'ready';
      const values = { ...DEFAULTS, ...(served ? (snapshot.value ?? {}) : {}) };
      const shown = draft ?? values;
      const dirty = draft !== null && Object.keys(draft).some((key) => draft[key] !== values[key]);

      /**
       * 切换一个字段（只改本地草稿，点保存才生效）。
       * @param {string} key - 字段名。
       * @param {boolean} next - 新值。
       */
      const toggle = (key, next) => {
        setNote(null);
        setDraft({ ...(draft ?? values), [key]: next });
      };

      /** 提交草稿。 */
      const save = async () => {
        if (draft === null) return;
        setBusy(true);
        setNote(null);
        try {
          for (const key of Object.keys(draft)) {
            if (draft[key] === values[key]) continue;
            const ok = await scope.set(key, draft[key]);
            if (!ok) throw new Error(`set ${key} rejected`);
          }
          setDraft(null);
          setNote({ tone: 'ok', text: t('saved') });
        } catch (error) {
          console.warn('[dsh-session-notify] 保存设置失败：', error);
          setNote({ tone: 'bad', text: t('saveFailed') });
        } finally {
          setBusy(false);
        }
      };

      /** 发一条测试通知，验证权限与通路。 */
      const preview = () => {
        const shown = typeof previewToast === 'function' ? previewToast() : false;
        setNote(shown
          ? { tone: 'ok', text: t('previewSent') }
          : { tone: 'bad', text: t('unsupported') });
      };

      /**
       * 一个开关行。
       * @param {{ field: string, label: string, hint: string }} row - 行描述。
       * @returns {import('react').ReactElement} 行。
       */
      const row = ({ field, label, hint }) => h(
        'div',
        { className: 'dsn-field', key: field },
        h('div', { className: 'dsn-field-text' },
          h('span', { className: 'dsn-label' }, label),
          h('span', { className: 'dsn-hint' }, hint),
        ),
        h('button', {
          type: 'button',
          className: 'dsn-switch',
          role: 'switch',
          'aria-checked': shown[field] === true,
          'aria-label': label,
          disabled: !served || busy,
          onClick: () => toggle(field, shown[field] !== true),
        }),
      );

      return h(
        'div',
        { className: 'dsn-form' },
        served ? null : h('div', { className: 'dsn-status' }, t('unavailable')),

        h('div', { className: 'dsn-section' }, t('sectionTriggers')),
        row({ field: 'enabled', label: t('enabled'), hint: t('enabledHint') }),
        row({ field: 'onComplete', label: t('onComplete'), hint: t('onCompleteHint') }),
        row({ field: 'onQuestion', label: t('onQuestion'), hint: t('onQuestionHint') }),
        row({ field: 'onError', label: t('onError'), hint: t('onErrorHint') }),

        h('div', { className: 'dsn-section' }, t('sectionContent')),
        row({ field: 'privacyMode', label: t('privacyMode'), hint: t('privacyModeHint') }),
        row({ field: 'includeProjectName', label: t('includeProjectName'), hint: t('includeProjectNameHint') }),

        h('div', { className: 'dsn-section' }, t('sectionLimit')),
        row({ field: 'rateLimit', label: t('rateLimit'), hint: t('rateLimitHint') }),

        h('div', { className: 'dsn-footer' },
          h('div', { className: 'dsn-actions' },
            h('button', {
              type: 'button',
              className: 'dsn-button',
              'data-variant': 'primary',
              disabled: !dirty || busy || !served,
              onClick: save,
            }, busy ? t('saving') : t('save')),
            h('button', {
              type: 'button',
              className: 'dsn-button',
              disabled: !dirty || busy,
              onClick: () => { setDraft(null); setNote(null); },
            }, t('discard')),
            h('button', {
              type: 'button',
              className: 'dsn-button',
              onClick: preview,
            }, t('preview')),
          ),
          note === null ? null : h('span', { className: 'dsn-note', 'data-tone': note.tone }, note.text),
        ),
      );
    }

    // ---------------------------------------------------------------- 插件体

    /** 硬依赖只有 slots；其余服务用 ctx.get 可选获取。 */
    // These are the services this client reads directly. uiSession:sessionStatus is a nested
    // Cordis service (colon-separated associated key since DSH 0.4.0-rc.1): reading it without its
    // own inject entry throws at apply() time. Property access stays dotted: uiSession.sessionStatus.
    exports.inject = [
      'slots', 'sessions', 'locale', 'configForms',
      'uiSession', 'uiSession:sessionStatus', 'uiWorkspace', 'remote',
    ];

    /**
     * @param {any} ctx - 客户端 Cordis 上下文。
     */
    exports.apply = function apply(ctx) {
      // ---- 样式：随插件生命周期插入/移除 ----
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.owner = STYLE_ID;
        style.textContent = STYLE;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'session-notify: styles');

      // ---- 本地化 ----
      const locale = ctx.get('locale');
      /**
       * 翻译；locale 服务缺席时退回 key 本身。
       * @param {string} key - 词条。
       * @param {object} [params] - 插值参数。
       * @returns {string} 文本。
       */
      const t = (key, params) => {
        if (locale === undefined) return key;
        try {
          const translate = locale.bind(LOCALE_NS);
          return params === undefined ? translate(key) : translate(key, params);
        } catch {
          return key;
        }
      };
      if (locale !== undefined) {
        ctx.effect(() => locale.register(LOCALE_NS, { zh, en }), 'session-notify: locale');
      }

      // ---- 配置：configForms 按命名空间取 ----
      const configForms = ctx.configForms;
      const scope = configForms === undefined ? undefined : configForms.get(NS);
      /**
       * 读当前生效配置（草稿未保存时不生效）。
       * @returns {object} 配置。
       */
      const readConfig = () => {
        if (scope === undefined) return { ...DEFAULTS };
        const snapshot = scope.getSnapshot();
        if (snapshot === undefined || snapshot === null) return { ...DEFAULTS };
        return { ...DEFAULTS, ...(snapshot.value ?? {}) };
      };

      // ---- 宿主半：拉窗口、取正文 ----
      /** 请宿主半把 DSH 窗口还原并置前。 */
      const raiseWindow = () => {
        fetch(RAISE_URL, { method: 'POST' }).catch((error) => {
          console.warn('[dsh-session-notify] 拉起窗口请求失败：', error);
        });
      };

      /**
       * 取会话的收尾信息：最后一条助手消息的纯文本，以及最近一次轮次结果。
       *
       * 为什么问宿主半：浏览器半只看得到 `running` 翻转，看不到「为什么结束」
       * （completed / aborted / error / max-tokens），而且为一个没打开的会话
       * retain 历史会触发整段加载。宿主半在 session/event 里顺手缓存，一问就有。
       * @param {string} sessionId - 会话标识。
       * @returns {Promise<{ text: string, outcome: string, detail: string }>} 收尾信息；失败全空。
       */
      const fetchSettlement = async (sessionId) => {
        const empty = { text: '', outcome: '', detail: '' };
        try {
          const response = await fetch(`${TEXT_URL}?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' });
          const body = await response.json();
          if (body?.ok !== true) return empty;
          return {
            text: typeof body.text === 'string' ? body.text : '',
            outcome: typeof body.outcome === 'string' ? body.outcome : '',
            detail: typeof body.detail === 'string' ? body.detail : '',
          };
        } catch {
          return empty;
        }
      };

      // ---- 会话服务 ----
      const uiWorkspace = ctx.get('uiWorkspace');
      const sessions = ctx.get('sessions');
      const uiSession = ctx.get('uiSession');

      /**
       * 会话是否仍可打开。
       * @param {string} sessionId - 会话标识。
       * @returns {'ok' | 'gone'} 可打开性。
       */
      const sessionState = (sessionId) => {
        if (sessions === undefined) return 'ok';
        const list = sessions.list.getSnapshot();
        if (list === undefined || list.phase !== 'ready') return 'ok';
        return list.byId[sessionId] === undefined ? 'gone' : 'ok';
      };

      /**
       * 当前主视图的会话。设置页里的测试通知用它验证「点完回到当前会话」。
       * @returns {string} 会话标识；没有主视图时为空串。
       */
      const currentSessionId = () => {
        if (sessions === undefined) return '';
        const list = sessions.list.getSnapshot();
        if (list === undefined || list.phase !== 'ready' || !Array.isArray(list.ids)) return '';
        for (const id of list.ids) {
          if ((list.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id;
        }
        return '';
      };

      /**
       * 请宿主半显示带协议回调的系统 toast。失败时由 Notifier 退回浏览器通知。
       * @param {object} payload - toast 内容与会话。
       * @returns {Promise<boolean>} 是否成功显示。
       */
      const showToast = async (payload) => {
        try {
          const response = await fetch(TOAST_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!response.ok) return false;
          const body = await response.json().catch(() => null);
          return body?.ok === true;
        } catch {
          return false;
        }
      };

      /** 由下面的待跳转观察器赋值；Notifier 里延迟调用。 */
      let startPendingWatch = () => {};

      const notifier = new Notifier({
        config: readConfig,
        t,
        raiseWindow,
        sessionState,
        showToast,
        onHostToastShown: () => startPendingWatch(),
        openSession: (sessionId) => {
          if (uiWorkspace === undefined) return;
          try {
            uiWorkspace.openSession(sessionId);
          } catch (error) {
            console.warn('[dsh-session-notify] 打开会话失败：', error);
          }
        },
      });
      ctx.effect(() => () => notifier.dispose(), 'session-notify: notifier');

      let pendingTimer;
      let pendingDeadline = 0;
      let pendingBusy = false;

      /** 停止轮询；不影响已经发出的通知。 */
      const stopPendingWatch = () => {
        if (pendingTimer !== undefined) {
          clearInterval(pendingTimer);
          pendingTimer = undefined;
        }
      };

      /**
       * 取一次宿主半记录的待跳转会话并消费它。点击 toast 后由协议脚本写入，
       * 窗口重新聚焦或轮询时到达这里。
       */
      const consumePending = async () => {
        if (pendingBusy) return;
        if (typeof document !== 'undefined' && document.hidden === true) return;
        pendingBusy = true;
        try {
          const response = await fetch(PENDING_URL, { cache: 'no-store' });
          if (!response.ok) return;
          const body = await response.json();
          const sessionId = body?.sessionId;
          if (typeof sessionId === 'string' && sessionId !== '' && sessionState(sessionId) === 'ok') {
            notifier.deps.openSession(sessionId);
          }
        } catch {
          /* 宿主半暂时不可达；下次轮询或聚焦再试 */
        } finally {
          pendingBusy = false;
        }
      };

      startPendingWatch = () => {
        pendingDeadline = Date.now() + PENDING_WATCH_MS;
        if (pendingTimer !== undefined) return;
        pendingTimer = setInterval(() => {
          if (Date.now() > pendingDeadline) {
            stopPendingWatch();
            return;
          }
          void consumePending();
        }, PENDING_POLL_MS);
      };

      ctx.effect(() => {
        const onFocus = () => { void consumePending(); };
        const onVisibility = () => {
          if (document.hidden !== true) void consumePending();
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          window.removeEventListener('focus', onFocus);
          document.removeEventListener('visibilitychange', onVisibility);
          stopPendingWatch();
        };
      }, 'session-notify: pending click');

      /** 发一条测试通知；点击后回到当前会话并拉回窗口。 */
      const previewToast = () => {
        const sessionId = currentSessionId();
        return notifier.show('sn-preview', t('previewTitle'), t('previewBody'), () => {
          if (sessionId !== '' && sessionState(sessionId) === 'ok') notifier.deps.openSession(sessionId);
          raiseWindow();
        }, sessionId);
      };

      /**
       * 读会话的标题与工作目录。
       * @param {string} sessionId - 会话标识。
       * @returns {{ session: string, project: string }} 展示片段。
       */
      const describeSession = (sessionId) => {
        let row;
        if (sessions !== undefined) {
          row = sessions.list.getSnapshot().byId[sessionId];
        }
        const title = typeof row?.displayTitle === 'string' && row.displayTitle !== ''
          ? row.displayTitle
          : t('notifNewSession');
        return { session: title, project: projectNameOf(row?.cwd) };
      };

      /**
       * 组装通知标题。
       * @param {string} sessionId - 会话标识。
       * @param {string} kindLabel - 类型文案。
       * @returns {string} 标题。
       */
      const titleOf = (sessionId, kindLabel) => {
        const config = readConfig();
        if (config.privacyMode === true) return 'DSH';
        const { session, project } = describeSession(sessionId);
        const head = config.includeProjectName === true && project !== '' ? `${project} · ${session}` : session;
        return `${kindLabel} · ${head}`;
      };

      /**
       * 弹一条通知。
       * @param {string} sessionId - 会话标识。
       * @param {'complete' | 'question' | 'approval' | 'error'} kind - 类型。
       * @param {string} [detail] - 已算好的正文（提问时是问题原文、报错时是错误行）。
       */
      const notify = (sessionId, kind, detail) => {
        const config = readConfig();
        if (config.enabled !== true) return;
        if (kind === 'complete' && config.onComplete !== true) return;
        if ((kind === 'question' || kind === 'approval') && config.onQuestion !== true) return;
        if (kind === 'error' && config.onError !== true) return;

        const label = kind === 'complete' ? t('notifComplete')
          : kind === 'question' ? t('notifQuestion')
            : kind === 'approval' ? t('notifApproval')
              : t('notifError');
        const tag = tagOf(sessionId);

        /**
         * 真正发送（正文已定）。
         * @param {string} body - 正文。
         */
        const send = (body) => {
          notifier.dispatch(sessionId, () => {
            notifier.show(tag, titleOf(sessionId, label), body, () => {
              if (sessionState(sessionId) === 'ok') notifier.deps.openSession(sessionId);
              raiseWindow();
            }, sessionId);
          });
        };

        if (config.privacyMode === true) {
          send(t('notifNeedYou'));
          return;
        }
        if (typeof detail === 'string' && detail !== '') {
          send(detail);
          return;
        }
        send(label);
      };

      /**
       * 一轮结束时按「为什么结束」分流：报错就发报错，正常收尾就发完成。
       *
       * 这一步必须问宿主半拿 turn/end 的 reason —— 只看 running 由 true 变 false
       * 分不出「说完话了」和「崩了」。主动中断（aborted）是用户自己按的，不打扰。
       * @param {string} sessionId - 会话标识。
       */
      const notifySettlement = (sessionId) => {
        if (readConfig().enabled !== true) return;
        void fetchSettlement(sessionId).then(({ text, outcome, detail }) => {
          if (outcome === 'error') {
            notify(sessionId, 'error', plainText(detail, ERROR_LIMIT) || plainText(text, BODY_LIMIT));
            return;
          }
          // 用户自己取消、或会话被归档/结束：都不是「轮到你」，不要打扰。
          if (outcome === 'aborted' || outcome === 'forked' || outcome === 'interrupted') return;
          notify(sessionId, 'complete', plainText(text, BODY_LIMIT));
        });
      };

      // ---- 状态观察 ----
      /**
       * 上一次观察到的状态，用于识别翻转。
       * @type {Map<string, { running: boolean | undefined, pending: string | undefined }>}
       */
      const previous = new Map();

      /**
       * 取一条会话在列表里的行。
       * @param {string} sessionId - 会话标识。
       * @returns {any} 行；未知时为 undefined。
       */
      const rowOf = (sessionId) => {
        if (sessions === undefined) return undefined;
        const list = sessions.list.getSnapshot();
        return list.phase === 'ready' ? list.byId[sessionId] : undefined;
      };

      /**
       * 这个会话是不是你此刻正看着的那个。
       * `retainedBy.mainView` 与 uiSession 的 isMain 判据一致。
       * @param {string} sessionId - 会话标识。
       * @returns {boolean} 是否为主视图。
       */
      const isCurrentView = (sessionId) => {
        const row = rowOf(sessionId);
        return (row?.retainedBy?.mainView ?? 0) > 0;
      };

      /**
       * 用户此刻能不能直接看到这个会话：窗口在前台，且它就是主视图。
       * @param {string} sessionId - 会话标识。
       * @returns {boolean} 是否需要抑制通知。
       */
      const isVisibleNow = (sessionId) => {
        const focused = typeof document.hasFocus === 'function' && document.hasFocus();
        return focused && document.hidden !== true && isCurrentView(sessionId);
      };

      /**
       * 子代理会话不单独通知。
       * @param {string} sessionId - 会话标识。
       * @returns {boolean} 是否应跳过。
       */
      const isSubagentRow = (sessionId) => rowOf(sessionId)?.origin === 'subagent';

      ctx.effect(() => {
        const offs = [];

        /**
         * 记下一条会话的当前状态并返回它。
         * @param {string} sessionId - 会话标识。
         * @returns {{ running: boolean | undefined, pending: string | undefined }} 状态。
         */
        const stateOf = (sessionId) => {
          let status;
          if (uiSession !== undefined) {
            status = uiSession.sessionStatus.getSnapshot().get(sessionId);
          }
          const pendingKind = status?.pendingInteraction?.kind;
          return {
            running: status?.running ?? rowOf(sessionId)?.running,
            pending: typeof pendingKind === 'string' ? pendingKind : undefined,
          };
        };

        // 1) 会话 UI 状态：running 翻转 → 这一轮结束；pendingInteraction 出现 → 提问/审批。
        if (uiSession !== undefined) {
          const unsubscribe = uiSession.sessionStatus.subscribe(() => {
            const snapshot = uiSession.sessionStatus.getSnapshot();
            for (const sessionId of snapshot.keys()) {
              const after = stateOf(sessionId);
              const before = previous.get(sessionId);
              previous.set(sessionId, after);
              if (before === undefined) continue;
              if (isSubagentRow(sessionId)) continue;

              // 提问 / 审批：从「无」变成「有」。
              if (after.pending !== undefined && before.pending !== after.pending && !isVisibleNow(sessionId)) {
                // 提问的正文由 remote 事件补；这里只负责审批（没有正文可取）。
                if (after.pending !== 'question') notify(sessionId, 'approval');
              }

              // 一轮结束：running 由 true 变 false。
              if (before.running === true && after.running === false && !isVisibleNow(sessionId)) {
                notifySettlement(sessionId);
              }
            }
          });
          offs.push(() => unsubscribe?.());
        }

        // 2) 先把列表里的会话登记进基线，免得第一帧快照被当成「刚刚变化」。
        if (sessions !== undefined) {
          const seed = () => {
            const snapshot = sessions.list.getSnapshot();
            if (snapshot.phase !== 'ready') return;
            for (const sessionId of snapshot.ids) {
              if (previous.has(sessionId)) continue;
              previous.set(sessionId, { running: snapshot.byId[sessionId]?.running, pending: undefined });
            }
          };
          seed();
          const unsubscribe = sessions.list.subscribe(seed);
          offs.push(() => unsubscribe?.());
        }

        // 3) 代理提问：拿问题原文作为正文。
        const remote = ctx.get('remote');
        if (remote?.$on !== undefined) {
          const off = remote.$on('user-questions/request', function (request, next) {
            try {
              // 与 ui-user-questions 同款：waterfall 回调的 this 就是这个 Agent 的作用域 Context。
              const sessionId = sessions?.scopeOf?.(this);
              const first = Array.isArray(request?.questions) ? request.questions[0] : undefined;
              if (typeof sessionId === 'string' && first !== undefined && typeof first.question === 'string') {
                const count = request.questions.length;
                const body = count > 1
                  ? `${plainText(first.question, BODY_LIMIT)}${t('notifQuestionCount', { count })}`
                  : plainText(first.question, BODY_LIMIT);
                notify(sessionId, 'question', body);
              }
            } catch (error) {
              console.warn('[dsh-session-notify] 处理提问事件失败：', error);
            }
            return next();
          });
          offs.push(() => off?.());
        }

        return () => {
          for (const off of offs) {
            try {
              off();
            } catch {
              /* 已释放 */
            }
          }
        };
      }, 'session-notify: watchers');

      // ---- 设置卡片 ----
      if (scope !== undefined && configForms !== undefined) {
        ctx.effect(() => configForms.whileServed([NS], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item',
          id: NS,
          order: 60,
          label: () => t('title'),
          locale: LOCALE_NS,
          inject: () => ({ scope, t, previewToast }),
        }, NotifySettingsCard))), 'session-notify: settings card');
      }
    };

    return module.exports;
  },
});
