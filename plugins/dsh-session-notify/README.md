# dsh-session-notify

DeepSeekRuntime（DSH）插件：会话跑完、代理向你提问、或这一轮出错时，弹一条 **Windows 11 原生通知**；点它直接回到对应会话，窗口同时被拉到前台。

> 解决的实际问题：DSH 跑长任务时你切去干别的，回来发现代理早就问了你一句、或者已经跑完等了好久。

## 安装

DSH 插件页 → **发现** → **添加索引源** → 粘贴索引地址 `https://fujunchao.github.io/dsh-plugins/index.json`，
然后在卡片里安装 **dsh-session-notify**。本包是 bundle（`package.json` 声明 `dsh.bundle.patch`），
安装时由 DSH 自动插入 `session-notify` 这一行，不需要手改 profile。

**仅支持 Windows 桌面版**：通知由渲染进程的 `window.Notification` 发出，点击后的窗口激活依赖 DSH 自己的 `dsh://` 协议。浏览器版 DSH 拿不到窗口控制权，`/raise` 会返回 `raised: false`。

## 它长什么样

```
┌────────────────────────────────────────────┐
│ DeepSeek Harness                       … ✕ │
│ 回复完成 · cz · 修复圆弧方向                  │
│ 断言没通过是因为 `path.arc` 的方向反了，我已  │
│ 改成 sweep-flag=1，重新跑一遍全部通过。       │
└────────────────────────────────────────────┘
```

- **标题**：`类型 · 项目 · 会话标题`（可关掉项目名）
- **正文**：最后一条回复的纯文本摘要（100 字内），代码块折叠为 `[代码]`
- **点击**：切到该会话 + 把 DSH 窗口还原并置前 + 关掉这条通知

## 什么时候会响

| 触发 | 判据 | 正文 |
| --- | --- | --- |
| 回复完成 | 会话 `running` 由 true 变 false，且 `turn/end.reason.kind === 'completed'` | 最后一条助手消息的纯文本 |
| 代理提问 | `user-questions/request` 事件到达 | 第一个问题的原文；多问时加「（共 N 问）」 |
| 等待审批 | `pendingInteraction.kind === 'approval'` | 「等待你的批准」 |
| 轮次出错 | `turn/end.reason.kind === 'error'` | 错误摘要（80 字内） |

**这些情况不会响**（都是刻意的）：

- 你就看着这个会话、窗口也在前台 —— 没必要提醒你你已经看见的东西；
- 你自己按的「停止」 —— `aborted` 是你干的，不打扰；
- 子代理会话 —— 它的调用方会收到结果，单独弹是噪音；
- 同样的会话 10 秒内已经弹过 —— 避免连续工具调用把通知糊满屏幕。

## 频率限制

默认开启：**60 秒内最多 3 条**。超出的不丢弃，合并成一条「另有 N 个会话在等你」，等窗口结束后补发。点这条汇总只把窗口拉回来，不跳会话（它不知道该跳哪个）。

## 设置

`设置 → 插件 → 会话通知`：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | 开 | 总开关 |
| `onComplete` | 开 | 一轮回复结束时通知 |
| `onQuestion` | 开 | 代理提问 / 需要审批时通知 |
| `onError` | 开 | 轮次报错时通知 |
| `privacyMode` | 关 | 只显示「会话需要你」，正文标题都不含会话内容 |
| `includeProjectName` | 开 | 标题带上项目（工作区）名 |
| `rateLimit` | 开 | 60 秒 3 条的上限 |

卡片底部还有一个 **「发一条测试通知」**，用来当场确认系统权限和通路没问题。

## 工作原理

> 客户端 `exports.inject` 里这个关联服务键写作 `uiSession:sessionStatus`（DSH `0.4.0-rc.1` 起用冒号分隔）；属性访问仍是 `ctx.uiSession.sessionStatus`，监听代码不变。

```
┌─ 浏览器半（lib/client.js，渲染进程） ─────────────────┐
│ 观察 ctx.uiSession.sessionStatus 的 running 翻转      │
│ 观察 ctx.remote 的 user-questions/request            │
│    ↓                                                 │
│ 问宿主半「这一轮为什么结束、最后说了什么」             │
│    ↓                                                 │
│ new Notification(title, { body, tag })   ← 真 toast   │
│    ↓ 用户点击                                         │
│ ctx.uiWorkspace.openSession(id)  →  POST /raise      │
└──────────────────────────────────────────────────────┘
┌─ 宿主半（lib/index.js，Node 子进程） ─────────────────┐
│ 订阅 session/event，缓存每个会话的                    │
│   · 最后一条 assistant/message 的文本                 │
│   · 最近一次 turn/end 的 reason                      │
│ GET  /dsh-session-notify/text?sessionId=…  → 给它     │
│ POST /dsh-session-notify/raise → spawn explorer.exe   │
│                                   dsh://open          │
└──────────────────────────────────────────────────────┘
```

### 为什么点通知需要宿主半帮忙

`window.Notification` 走 Chromium 的 Web Notification 通道，**不需要**任何 AUMID / COM / 快捷方式注册就能在 Win11 上弹真 toast（实测 Win11 26100 + Electron 44.7.0），点击回调也可靠 —— 窗口最小化、页面 `hidden` 时照样触发。

但点击**不会**激活 `BrowserWindow`：渲染进程没有窗口控制权。所以点击后还要请宿主半拉起窗口。宿主半用 `explorer.exe dsh://open` 走 ShellExecute 触发 DSH 自己的 `dsh://` 协议，主进程收到后执行 `restore() → show() → focus()`。

> 直接 `spawn` DSH 的 exe 是不行的：宿主进程带着 `ELECTRON_RUN_AS_NODE=1`，子进程会继承它，被启动的「应用」实际跑成纯 Node 并立刻退出。走 `explorer.exe` 绕开了这个继承。

### 两条踩过的硬约束（都不是文档里能查到的）

**1. `tag` 不能长。** Windows 的 toast tag 有长度上限：实测 48 字符正常，**56 字符起 Chromium 静默丢弃整条通知** —— `new Notification()` 不抛错、不触发 `onerror`，`onshow` 也永远不来，屏幕上什么都没有。会话 id 本身就有 36 字符，`session-notify-<sessionId>` 是 51 字符，正好越界，于是所有真实通知都不弹（这就是本插件开发时卡住的那个 bug）。所以 tag 用会话 id 的 32 位 FNV-1a 哈希：`sn-<base36>`，固定 10 字符。

**2. `requireInteraction: true` 是点击能生效的前提。** 不带它时，toast 被点中后既不解散也不回调 `onclick`（Windows 只把它当纯横幅）；带上它才变成可交互通知。代价是通知会留在屏幕上直到被点掉或关闭 —— 对「跑完了，回来看看」这种提醒是合适的，且已有 60 秒 3 条的限流兜底。

### 为什么要问宿主半「为什么结束」

浏览器半只看得到 `running: true → false`。它分不清「代理把话说完了」和「这一轮崩了」——这两种都该提醒，但标题和正文完全不同。`turn/end.reason.kind` 只存在于会话事件流里，而为一个用户根本没打开的会话去 `retain` 整段历史是很大的浪费（会触发完整历史加载）。所以宿主半在 `session/event` 里顺手缓存，浏览器半一问就有。

## 已知边界

- **进程退出后收不到通知** —— 通知是渲染进程发的，DSH 关了就没有渲染进程了。
- **不支持浏览器版**（`http://127.0.0.1:<port>`）—— 页面拿不到 `dsh://` 的窗口控制权，`/raise` 也会因为不是桌面端而返回 `raised: false`。
- **通知里没有「回复 / 稍后」按钮** —— v1 只做一个动作：点进来。
- **通知会留在屏幕上直到被点掉** —— 这是 `requireInteraction` 的代价，也是点击能生效的前提（见上一节）。
- **不检测勿扰（DND）模式** —— 那需要 FFI 调 `SHQueryUserNotificationState`。系统自己在勿扰时会静音 toast。
- **子代理与后台任务不单独通知**。

## 开发

```powershell
npm test        # 语法检查 + 打包契约测试（零依赖，不需要安装）
```

改 `lib/client.js` 后由 client-hmr 自动热更新；改 `lib/index.js`（宿主半）需要在插件页把插件关一次再开。

文件结构：

```
dsh-session-notify/
├── package.json        # dsh.bundle.patch + dsh.client 声明
├── cordis.patch.yml    # 往 profile 插一行，行配置即 Config 默认值
├── lib/index.js        # 宿主半：/raise /text /health + Config schema
├── lib/client.js       # 浏览器半：观察、通知、点击、设置卡片
├── test/packaging.test.mjs  # 打包契约：patch 行 ↔ Config、locale、图标、tag 长度
├── locale/{zh,en}.json # 插件页的标题与描述
├── icon.svg            # 插件图标
├── CHANGELOG.md
└── docs/DESIGN.md      # 设计文档（含每一条决策与被否掉的方案）
```

## License

MIT
