# dsh-session-notify 设计方案（v1）

> 状态：已实施并验收。本文档是实施前的契约；实施中推翻的两条假设见第 13 节。
> 依据：三路只读侦察 + 本机探针实测（Electron 44.7.0 / Windows 11 26100 / DSH 0.2.2-rc.5）。

## 1. 一句话

会话「从干活变成等你」时，在 Windows 11 弹一条原生通知；点它，DSH 窗口还原置前并跳到那个会话。

## 2. 已实测的地基事实

| 事实 | 证据 |
|---|---|
| DSH 桌面 = Electron 44.7.0，渲染进程是普通页面（`sandbox:true` + `contextIsolation:true`） | `lib/main.js` `createWindow`；UA 实测 `Electron/44.7.0` |
| 渲染进程能用 `window.Notification`，`permission` 默认 `granted`，无弹窗 | 探针日志 `fire:start permission=granted` |
| 能弹出真 Windows toast，通知源显示「DeepSeek Harness」 | 截图（toast + 通知中心） |
| 点击回调可靠触发，**包括窗口最小化 / 页面 hidden 时** | 探针 `notification:click`（`hidden:true` 也触发） |
| 点击**不会**把窗口带到前台 | 点后 `IsIconic=true`, `GetForegroundWindow()≠hwnd` |
| 同 tag 再发即替换，不同 tag 并列 | 通知中心截图 |
| `explorer.exe dsh://open` 能把最小化窗口还原并置前 | 实测 `iconic=False`, `foreground=True` |
| `window.Notification` 走 Chromium Web Notification 通道，**不依赖**坏掉的 ToastActivatorCLSID / AUMID 注册 | Electron `platform_notification_service.cc` 源码 + 实测弹出 |
| DSH 没有会话 URL 路由；跳会话只能调服务 | `dsh-app://app/` 固定地址；bundle 里 `pushState`/`hash` 零命中 |
| 宿主插件跑在 `ELECTRON_RUN_AS_NODE` 的纯 Node 子进程，拿不到 `electron.Notification` | `lib/main.js:11784-11802` |

**结论：客户端半做通知与跳转，宿主半只负责「把窗口拉前台」。**

## 3. 架构

```
┌─ 渲染进程（client 插件，主战场）────────────────────┐
│ 观察 ctx.sessions.list + ctx.uiSession.sessionStatus │
│   ↓ 判定「轮到你了」                                 │
│ window.Notification(title, {body, tag})              │
│   ↓ click                                            │
│ ctx.uiWorkspace.openSession(sessionId)  ← 先切会话    │
│ fetch('/dsh-session-notify/raise')      ← 再拉窗口    │
│ notification.close()                                 │
└──────────────────────────────────────────────────────┘
                    │ HTTP（同源、loopback）
┌─ 宿主进程（host 插件，只做一件事）──────────────────┐
│ POST /dsh-session-notify/raise                       │
│   → spawn('explorer.exe', ['dsh://open'])            │
└──────────────────────────────────────────────────────┘
```

为什么不让宿主半发通知：宿主半拿不到 Electron `Notification`；自建 WinRT toast 要写 AUMID + 开始菜单快捷方式 + COM activator，而本机那套注册是坏的（CLSID 指向已删除路径），插件不该接管系统级注册表契约。

为什么不让客户端半直接拉窗口：渲染进程没有窗口控制权；`window.focus()` 在 Electron 里不激活 BrowserWindow。

## 4. 触发时机（决策表）

数据源全部是现成的，不自己重算：

| 事件 | 来源 | 判定 |
|---|---|---|
| 一轮跑完、轮到用户 | `ctx.uiSession.sessionStatus` 的 `completionUnread` 从 false → true | 弹「完成」 |
| 代理提问 | 同上，`pendingInteraction.kind === 'question'` | 弹「提问」，正文优先用问题原文 |
| 需要审批 | 同上，`pendingInteraction.kind === 'approval'` | 弹「待审批」 |
| 轮次报错 | `ctx.sessions.list.byId[id].lastAgentError` 变化 / `running` 由 true→false 且该轮 `turn/end.reason.kind === 'error'` | 弹「出错」 |
| 子代理 / 后台 job 结束 | — | **不弹** |

**不弹的条件**（任一成立即跳过）：
1. 该会话是当前主视图（`retainedBy.mainView > 0`）——你正看着它。
2. 窗口在前台且文档可见（`document.hasFocus() && !document.hidden`）**且**是当前会话。
3. 非桌面壳（`window.dshDesktop?.protocolVersion` 不存在）——浏览器版不弹。
4. 该会话是子代理（`origin === 'subagent'`）或 blank 会话。
5. 插件总开关关闭 / 对应触发项关闭。

## 5. 通知内容

**标题**：`<项目名> · <会话名>`
- 项目名 = `cwd` 的 basename；会话名 = `displayTitle`；缺标题时用「新会话」。
- 隐私模式开启时：标题固定「DSH」，正文固定「会话需要你」。

**正文**（按优先级）：
1. 提问 → 第一问原文 + 多个问题时追加 `（共 N 问）`
2. 报错 → 错误首行（截断 80 字）
3. 完成 → 最后一条助手消息纯文本

**文本清洗**：剥 markdown 标记（`**`/`_`/`` ` ``/`#`/`>`/列表符/链接语法），代码块整体替换为 `[代码]`，换行折叠为空格，连续空白压成一个，截断 100 字加 `…`。

**tag**：`session-<sessionId>` —— 同会话新通知替换旧的，不同会话并列。汇总用固定 tag `summary`。

## 6. 限流与聚合

- 60 秒滑动窗口，最多 3 条。
- 超出部分不逐条弹，累积计数；窗口结束时若计数 > 0，补一条「另有 N 个会话在等你」，tag = `summary`，点击只拉窗口、不跳会话。
- 同会话在 10 秒内重复触发只更新不重弹（tag 替换天然实现）。

## 7. 点击行为

1. `ctx.uiWorkspace.openSession(sessionId)`（先切会话，避免看到旧会话闪一下）。
2. `POST /dsh-session-notify/raise` → 宿主 spawn `explorer.exe dsh://open`。
3. `notification.close()`（从通知中心撤掉）。
4. 会话已归档 / 已删除：跳过 1，仍做 2，并在页面内弹 `workspace.toast` 说明「该会话已归档，无法打开」。

## 8. 设置面

一张 `plugins.item` 卡片（与 `dsh-thinking-scroll` 同款），字段（全部 `volatile`，改完立即生效）：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | true | 总开关 |
| `onComplete` | boolean | true | 一轮跑完时通知 |
| `onQuestion` | boolean | true | 代理提问 / 待审批时通知 |
| `onError` | boolean | true | 轮次报错时通知 |
| `privacyMode` | boolean | false | 只显示「会话需要你」，不含内容 |
| `rateLimit` | boolean | true | 60 秒内最多 3 条 + 汇总 |
| `includeProjectName` | boolean | true | 标题带项目名 |

## 9. 文件结构

```
dsh-session-notify/
├─ package.json          # dsh.bundle.patch + dsh.client(platform:web, inject)
├─ cordis.patch.yml      # insert 一行：id: session-notify
├─ lib/index.js          # 宿主半：注册 /dsh-session-notify/raise，spawn explorer.exe
├─ lib/client.js         # 浏览器半：观察状态、弹通知、处理点击、设置卡片
├─ test/packaging.test.mjs  # 打包契约：patch 行 ↔ Config、locale、图标、tag 长度
├─ locale/
│  ├─ zh.json            # meta.title / meta.description + 设置文案
│  └─ en.json
├─ icon.svg
├─ README.md
└─ docs/DESIGN.md        # 本文件
```

## 10. 关键实现要点

- **不 require 任何 `@deepseek-ai/*` Client 包**（`practices.md` 明令禁止），设置卡片手写 DOM/React，样式用 `--dsw-alias-*` token，类名加 `dsn-` 前缀。
- **关联服务键用冒号**：`exports.inject` 写 `uiSession:sessionStatus`（DSH 0.4.0-rc.1 起）；属性访问仍是 `uiSession.sessionStatus`。
- **客户端半不 import 模块**：写成 `window.__ModuleLoader__.load({id, factory})` 形式，`require('react')` 由浏览器模块表提供。
- **所有监听用 `ctx.effect()` 注册并返回清理**。
- **不往 `document.body` 追加常驻 DOM**：设置卡片走 slot；只有通知逻辑不需要 DOM。
- **宿主半依赖 `node:child_process` + `ctx.webServer.register`**，无第三方依赖，因此插件目录**不需要 `pnpm install`**（避开「link 插件缺 node_modules 静默不加载」的老坑）。

## 11. 验收清单

1. 本会话跑一轮 → 最小化 DSH → 看到通知
2. 点通知 → 窗口还原置前 + 切到本会话
3. 另开会话跑一轮（不切过去）→ 通知标题是该会话名
4. 点它 → 切到那个会话
5. 快速跑完 4 个会话 → 第 4 个被合并成「另有 N 个会话在等你」
6. 触发一次 `ask_user_question` → 正文是问题原文
7. 打开隐私模式 → 标题只剩「DSH」、正文「会话需要你」

## 12. 明确不做（v1）

- 进程退出后仍能通知（需要常驻辅助进程或开机自启）。
- 通知上的按钮（「稍后提醒」「标记完成」）。
- 勿扰 / 专注助手检测（`SHQueryUserNotificationState` 要 FFI）。
- 子代理 / 后台 job 单独通知。
- 浏览器版（`http://127.0.0.1:49272`）通知。
- 发布到插件市场。

## 13. 实施中推翻的两条假设（实测更正）

设计阶段只验证了「能弹一条 toast」，没验证「弹的是不是**这一条**」和「点了有没有反应」。真机跑真实会话时暴露了两条硬约束：

### 13.1 tag 过长 → Chromium 静默丢弃整条通知

| tag 长度 | 结果 |
|---|---|
| 8 / 16 / 17 / 20 / 32 / 40 / 48 | 正常弹出，`onshow` 触发 |
| 56 / 60 / 62 / 63 / 64 | `new Notification()` 不抛错、无 `onerror`、`onshow` 永不触发，屏幕上什么都没有 |

原设计的 tag 是 `session-<sessionId>`（会话 id 36 字符 + 前缀 = 51 字符），**每条真实通知都被丢弃**，而探针测的短 tag 通知一直是好的 —— 这就是「手工测试通过、真跑不响」的根因。

修正：tag 改成会话 id 的 32 位 FNV-1a 哈希的 base36（`sn-1x2y3z4`，固定 10 字符）。汇总通知用 `sn-summary`，测试通知用 `sn-preview`。

### 13.2 不带 `requireInteraction` 的 toast 点不动

| 选项 | 点击 toast 主体 |
|---|---|
| `requireInteraction: true` | `onclick` 触发 → 跳会话 + 拉窗口（`/raise` 计数 +1） |
| 缺省（不写） | 既不解散、也不回调，toast 原样留在屏幕上 |

即：Windows 把缺省 toast 当纯横幅，只有「可交互通知」才把点击送回渲染进程。因此 v1 一律带 `requireInteraction: true`；代价是通知会留在屏幕上直到被点掉，由 60 秒 3 条的限流兜底。

### 13.3 验证方式（可复现）

在 `client.js` 里临时挂一段 `setTimeout` 自检，按不同 tag 长度 / 选项依次 `new Notification()` 并记录 `onshow` / `onerror`；宿主半开一个 `/trace` 路由回收结果。结论确定后整段自检与 `/trace`、`/stats` 路由一并删除（未进 v1 代码）。

## 14. 2026-12-29 点击回跳修复（v0.1.5）

### 14.1 复现与根因

在 DSH 0.4.0-rc.1 / Electron 44.11.5 / Windows 11 上，弹出一条带 `requireInteraction: true` 的 Web Notification，用真实鼠标点击 toast 正文：

- toast 会被 Windows 正常点掉（说明点击命中了）；
- 渲染进程的 `onclick` 不触发，宿主半 `/raise` 计数不变；
- 若 DSH 最小化，点击后仍是最小化；通知中心里的条目同样不触发 `onclick`；
- 单独验证：`explorer.exe dsh://open` 能还原并置前窗口；渲染进程 `POST /raise` 返回 `200 {"ok":true,"raised":true}`。所以问题不在 `dsh://` 协议或宿主拉起。

根因是 v1 依赖的 **Web Notification `onclick` 回调**：Electron 生成的默认 toast XML 没有 `launch` 参数。Windows 11 真实点击 toast 正文时，激活走系统/COM 路径（通知中心更是已知不回传 `onclick`），没有可匹配的 tag/参数落到渲染进程的 `Notification` 对象上。旧验证脚本点击的是 toast 底部的「关闭」按钮（旧 Electron 会把该按钮误判为 `click`），因此误以为正文点击也可用。

### 14.2 修复方案

1. 宿主半注册当前用户协议 `dsh-session-notify://`（`HKCU\Software\Classes\dsh-session-notify`），指向 `lib/notify-click.ps1`；停用时只在命令仍指向本插件脚本时移除。
2. 宿主半新增 `POST /dsh-session-notify/toast`：用 `lib/toast.ps1`（PowerShell + WinRT）生成 toast XML，根节点带 `launch="dsh-session-notify://click?session=<id>"` 与 `activationType="protocol"`、`scenario="reminder"`。保留短 tag 与「关闭」按钮。
3. 用户点击后，`notify-click.ps1` 把会话 id 与时间戳写入 `~/.dsh/session-notify-pending.json`，再执行 `explorer.exe dsh://open` 还原/置前 DSH 窗口。
4. 客户端在窗口 `focus` / `visibilitychange` 时以及通知发出后 10 分钟内每 1.5 秒轮询 `GET /dsh-session-notify/pending`；宿主半读取并删除文件（2 分钟过期），客户端校验会话仍在列表后调用 `uiWorkspace.openSession(sessionId)`。
5. 协议注册失败或宿主 toast 失败时，客户端退回原来的 Web Notification 路径；渲染进程仍保留 `/raise` 与 `/text` 路由兼容旧客户端。
6. 「发一条测试通知」也改走同一条宿主 toast 路径，并带上当前主视图的会话 id，所以点测试通知会真实回到当前会话。

### 14.3 回归验证

- `npm test`：新增宿主核心纯函数测试与客户端 VM 运行时测试——完成的轮次走 `/toast`、不重复创建 Web Notification、聚焦后消费 `/pending` 并调用 `openSession`；宿主 toast 不可用时回退浏览器通知，且点击仍回跳。
- 真机端到端：设置页「发一条测试通知」→ 检查 toast XML 的 `launch` 含当前会话 id → 真实点击 toast 正文 → 协议脚本写入 pending → DSH 窗口置前 → 渲染进程消费 pending 并把主视图切回目标会话（从插件设置页回到对话）。另用协议 URI 手动指定另一个会话，确认主视图切到该会话。
- 点击通知中心条目的路径由系统 `launch` 协议激活统一处理；弹窗正文点击已实测。

## 15. 2026-12-30 点击回跳不再弹出黑色终端窗口（v0.1.7）

### 15.1 复现与根因

0.1.5 的点击协议注册为 `powershell.exe ... -WindowStyle Hidden -File notify-click.ps1`。用户点击 toast 回跳 DSH 时，屏幕上会冒出一个黑色终端窗口。

本机探针（Windows 11 26100 / 默认终端 = Windows Terminal）：触发 `dsh-session-notify://click?...` 后，在 +553ms 出现新的可见顶层窗口 `WindowsTerminal|CASCADIA_HOSTING_WINDOW_CLASS|Terminal`，+761ms 出现 `powershell|PseudoConsoleWindow`。新窗口与 DSH 无关，是协议处理器进程的终端宿主。

原因是 `powershell.exe`（以及 `cmd.exe`）属于 **控制台子系统** 程序；通过 ShellExecute 启动时，Windows 先按当前默认终端（Windows Terminal）创建可见终端窗口，`-WindowStyle Hidden` 是 PowerShell 启动后才执行的，无法阻止窗口出现。`wscript.exe` 是 **GUI 子系统** 程序（PE subsystem = 2），不会创建控制台窗口。

### 15.2 修复方案

1. 协议命令改为 `wscript.exe //B //NoLogo "<插件目录>\lib\notify-click.vbs" "%1"`。
2. 新增 `lib/notify-click.vbs`，用 VBScript 直接复刻原 `notify-click.ps1` 的职责：解析并校验 `session`（`^[A-Za-z0-9._:-]{1,128}$`，URL 解码）、写 `~/.dsh/session-notify-pending.json`（UTC 毫秒时间戳，与 `consumePendingSession` 的 TTL 对齐）、执行 `explorer.exe dsh://open` 还原并置前 DSH 窗口。删除 `lib/notify-click.ps1`。
3. 保留 PowerShell 只用于 `toast.ps1` 显示 toast（由 Node 以 `windowsHide` 启动，不产生窗口）。

### 15.3 方案取舍

| 方案 | 结论 |
|---|---|
| `powershell.exe -WindowStyle Hidden`（原方案） | 否：终端窗口先于 PowerShell 出现，实测可见。 |
| `conhost.exe --headless powershell.exe ...` | 可用（实测无窗口），但 `--headless` 是未公开开关，不采用。 |
| `wscript.exe` 薄包装 PowerShell | 可用（实测无窗口），但多一层进程、点击回跳慢约 0.5 秒。 |
| `wscript.exe` 直接运行 VBS（采用） | VBS 自身完成写 pending + 拉起 DSH，无窗口、无额外进程、点击立即生效。 |
| 编译一个 WinExe 启动器 | 最不依赖脚本宿主，但要往仓库/发布物加二进制或构建链，过重。 |

### 15.4 回归验证

- `test/click-handler.test.mjs`（仅 Windows）：用 `cscript.exe` 执行 `notify-click.vbs`，断言合法 URI 写出正确的 `sessionId` 与当前 UTC 毫秒 `at`；带引号的注入 URI 被拒并清理 pending；无 `session` 的汇总通知不留下 pending。测试通过 `DSH_SESSION_NOTIFY_TEST_NO_OPEN=1` 关闭 explorer 激活，避免干扰桌面。
- `test/packaging.test.mjs`：断言宿主半注册命令使用 `wscript.exe //B //NoLogo` + `notify-click.vbs`，不再引用 `notify-click.ps1`。
- 真机探针：把本机注册表命令切到新 VBS 后触发协议 URI，4 秒内无任何新的可见顶层窗口（WindowsTerminal / conhost / powershell 均无），pending 内容正确，前台切回 DSH。
