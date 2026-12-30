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

```
┌─ 浏览器半（lib/client.js，渲染进程） ─────────────────┐
│ 观察 ctx.uiSession.sessionStatus 的 running 翻转      │
│ 观察 ctx.remote 的 user-questions/request            │
│    ↓                                                 │
│ 问宿主半「这一轮为什么结束、最后说了什么」             │
│    ↓                                                 │
│ POST /dsh-session-notify/toast                        │
│   { tag, title, body, sessionId }                     │
│    ↓ 窗口重新聚焦 / 轮询 GET /pending                 │
│ ctx.uiWorkspace.openSession(sessionId)                │
└──────────────────────────────────────────────────────┘
┌─ 宿主半（lib/index.js，Node 子进程） ─────────────────┐
│ 注册 dsh-session-notify:// 点击协议                   │
│ 用 lib/toast.ps1 发带 launch 参数的 WinRT toast       │
│ GET  /pending → 读并删除待跳转会话                    │
└──────────────────────────────────────────────────────┘
         ↓ 用户点击 toast（弹窗或通知中心都走协议）
┌─ 协议处理（lib/notify-click.vbs，wscript 无窗口） ─────┐
│ 写 ~/.dsh/session-notify-pending.json                 │
│ explorer.exe dsh://open → 还原并置前 DSH 窗口          │
└──────────────────────────────────────────────────────┘
```

> 客户端 `exports.inject` 里这个关联服务键写作 `uiSession:sessionStatus`（DSH `0.4.0-rc.1` 起用冒号分隔）；属性访问仍是 `ctx.uiSession.sessionStatus`，监听代码不变。

### 为什么点通知需要宿主半帮忙

`window.Notification` 能弹真 toast，但在当前 DSH 桌面环境（Electron 44.11.5 / Win11）里，真实点击 toast 正文或通知中心里的条目**不会**把 `onclick` 送回渲染进程；toast 也没有携带 `launch` 参数，系统激活时没有可用于回跳的入口。旧实现依赖 `onclick` 先切会话再 `POST /raise`，于是用户点完通知，窗口和会话都不动。

现在的做法：宿主半用 WinRT 生成 toast XML，给根节点带上 `launch="dsh-session-notify://click?session=<id>"` 和 `activationType="protocol"`。用户点击后，Windows 用 GUI 子系统的 `wscript.exe` 运行注册的 `notify-click.vbs`；脚本先把目标会话写进 `~/.dsh/session-notify-pending.json`，再用 `explorer.exe dsh://open` 触发 DSH 自己的协议把窗口还原置前。渲染进程在窗口重新聚焦时（以及通知发出后 10 分钟内的定时轮询中）读取并消费待跳转会话，调用 `uiWorkspace.openSession(sessionId)`。

> 直接 `spawn` DSH 的 exe 是不行的：宿主进程带着 `ELECTRON_RUN_AS_NODE=1`，子进程会继承它，被启动的「应用」实际跑成纯 Node 并立刻退出。走 `explorer.exe` 绕开了这个继承。

> 点击协议注册在 `HKCU\Software\Classes\dsh-session-notify`，只写当前用户，不需要管理员权限；插件卸载/停用时会移除自己的注册。显示 toast 依赖 Windows 自带的 `powershell.exe`，点击协议依赖 Windows 自带的 `wscript.exe`（Windows Script Host），不需要额外安装依赖。

### 几条踩过的硬约束（都不是文档里能查到的）

**1. `tag` 不能长。** Windows 的 toast tag 有长度上限：实测 48 字符正常，**56 字符起 Chromium 静默丢弃整条通知** —— `new Notification()` 不抛错、不触发 `onerror`，`onshow` 也永远不来，屏幕上什么都没有。会话 id 本身就有 36 字符，`session-notify-<sessionId>` 是 51 字符，正好越界，于是所有真实通知都不弹（这就是本插件开发时卡住的那个 bug）。所以 tag 用会话 id 的 32 位 FNV-1a 哈希：`sn-<base36>`，固定 10 字符。

**2. `requireInteraction: true` 只在浏览器通知回退路径里保留。** 主路径的宿主 toast 显式使用 `scenario="reminder"`，效果同样是留在屏幕上直到被点掉。真正的点击回跳不依赖 Web Notification 的 `onclick`。

**3. 默认 Web Notification 的正文点击不会可靠回传 `onclick`。** Electron/Windows 下，点击 toast 正文或通知中心条目时，没有 `launch` 参数的 toast 激活不到渲染进程里的 `Notification` 对象；必须由宿主半生成带 `launch` 的自定义 toast，点击才有一个稳定的协议入口。

**4. 协议处理器不能用控制台子系统程序。** 把 `powershell.exe` 或 `cmd.exe` 直接写进协议注册表，Windows 11 会先由默认终端（Windows Terminal）为它建一个可见的黑色终端窗口；加 `-WindowStyle Hidden` 也来不及，因为在脚本启动前窗口已经出现。协议入口必须是 GUI 子系统的无窗口宿主 —— 这里用 `wscript.exe` 运行 VBS。

### 为什么要问宿主半「为什么结束」

浏览器半只看得到 `running: true → false`。它分不清「代理把话说完了」和「这一轮崩了」——这两种都该提醒，但标题和正文完全不同。`turn/end.reason.kind` 只存在于会话事件流里，而为一个用户根本没打开的会话去 `retain` 整段历史是很大的浪费（会触发完整历史加载）。所以宿主半在 `session/event` 里顺手缓存，浏览器半一问就有。

## 已知边界

- **进程退出后收不到通知** —— 通知是渲染进程发的，DSH 关了就没有渲染进程了。
- **不支持浏览器版**（`http://127.0.0.1:<port>`）—— 页面拿不到 `dsh://` 的窗口控制权，`/raise` 也会因为不是桌面端而返回 `raised: false`。
- **仅 Windows 桌面版**：主路径依赖 Windows toast 与 `HKCU` 协议注册；协议注册失败时会退回 Web Notification，但回退路径的点击回跳能力受 Electron 限制。
- **通知里没有「回复 / 稍后」按钮** —— v1 只做一个动作：点进来。
- **通知会留在屏幕上直到被点掉** —— 这是 `requireInteraction` 的代价，也是点击能生效的前提（见上一节）。
- **点击回跳依赖 Windows Script Host** —— 协议处理器由 `wscript.exe` 运行；系统策略禁用 WSH 时点击不会回跳（toast 本身仍可弹出）。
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
├── lib/index.js        # 宿主半：/toast /pending /raise /text /health + Config schema
├── lib/client.js       # 浏览器半：观察、通知、点击、设置卡片
├── lib/toast.ps1       # PowerShell + WinRT 发带 launch 的 toast
├── lib/notify-click.vbs # wscript 无窗口协议处理器：写 pending + 拉起 DSH
├── test/packaging.test.mjs  # 打包契约：patch 行 ↔ Config、locale、图标、tag 长度
├── test/click-handler.test.mjs # 协议处理器行为回归（仅 Windows）
├── locale/{zh,en}.json # 插件页的标题与描述
├── icon.svg            # 插件图标
├── CHANGELOG.md
└── docs/DESIGN.md      # 设计文档（含每一条决策与被否掉的方案）
```

## License

MIT
