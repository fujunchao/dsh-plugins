# Changelog

本文件记录 dsh-session-notify 的版本变更。

## 0.1.7 · 2026-12-30

修复点击通知回跳 DSH 时弹出一个黑色命令行/终端窗口。

### 根因

- 点击 `dsh-session-notify://` 协议时，注册表里的处理器命令是 `powershell.exe ... -WindowStyle Hidden -File notify-click.ps1`。
- `powershell.exe` 是控制台子系统程序；Windows 11 默认终端是 Windows Terminal，ShellExecute 启动它时会先建一个可见的终端窗口，`-WindowStyle Hidden` 在窗口创建后才生效，来不及隐藏（实测点击后约 0.55 秒出现 `WindowsTerminal` 窗口）。

### 修复

- 协议处理器改为 `wscript.exe //B //NoLogo "lib/notify-click.vbs" "%1"`。`wscript.exe` 是 GUI 子系统程序，不创建控制台窗口。
- 新脚本 `lib/notify-click.vbs` 直接完成原 PowerShell 脚本的工作：解析并校验 `session`、写 `~/.dsh/session-notify-pending.json`（UTC 毫秒时间戳）、执行 `explorer.exe dsh://open` 还原并置前 DSH 窗口。移除 `lib/notify-click.ps1`。
- 新增 `test/click-handler.test.mjs`（仅 Windows）用 `cscript.exe` 验证 pending 文件写入、非法会话清理；打包契约断言注册命令走 `wscript.exe` 且不再引用 `.ps1`。

## 0.1.6 · 2026-12-30

适配 DSH 0.4.0-rc.2。

- `engines.dsh` 改为 `^0.4.0-rc.2`。
- 复核 rc.2 变更面，本插件不触达，无源码改动。

## 0.1.5 · 2026-12-29

修复点击 Windows 通知后不会回到 DSH 界面/对应会话。

### 根因

- 旧实现依赖 Web Notification 的 `onclick`：Electron 生成的 toast 没有 `launch` 参数，Windows 11 下点击 toast 正文或通知中心条目不会把点击送回渲染进程的 `Notification` 对象；toast 被点掉，但 `onclick` 不执行，窗口和会话都不动。
- `dsh://open` 本身正常：`explorer.exe dsh://open` 能还原并置前窗口，渲染进程 `POST /dsh-session-notify/raise` 也返回成功。

### 修复

- 宿主半新增带 `launch="dsh-session-notify://click?session=<id>"`、`activationType="protocol"` 的 WinRT toast（`lib/toast.ps1`），点击由注册的 `dsh-session-notify://` 协议处理。
- 协议处理脚本 `lib/notify-click.ps1` 先把目标会话写入 `~/.dsh/session-notify-pending.json`，再执行 `explorer.exe dsh://open` 还原/置前 DSH 窗口。
- 渲染进程在窗口重新聚焦、页面恢复可见以及通知发出后 10 分钟内轮询 `GET /dsh-session-notify/pending`，消费到会话后调用 `uiWorkspace.openSession(sessionId)`。
- 协议注册失败或宿主 toast 失败时回退到原来的 Web Notification 路径；旧客户端仍可使用 `/raise` 与 `/text`。
- 「发一条测试通知」改走同一条宿主 toast 路径，并带当前主视图会话 id；点测试通知会真实回到当前会话。
- 新增宿主纯逻辑测试、客户端 VM 运行时回归测试与打包契约断言。

### 已知边界

- 主路径仅 Windows 桌面版；协议注册写入当前用户 `HKCU\Software\Classes\dsh-session-notify`，停用/卸载插件时清理。
- 显示 toast 与协议处理依赖 Windows 自带的 `powershell.exe`。
- 浏览器通知回退路径的点击回跳仍受 Electron/Windows 的 `onclick` 限制。

## 0.1.4 · 2026-12-27

适配 DSH 0.4.0-rc.1。

### 变更

- `engines.dsh` 改为 `^0.4.0-rc.1`。
- 客户端 `exports.inject` 的关联服务键 `uiSession.sessionStatus` 改为 `uiSession:sessionStatus`
  （rc.1 冒号分隔）；其余 `slots` / `sessions` / `locale` / `configForms` / `uiSession` / `uiWorkspace` /
  `remote` 保留。属性访问仍是 `uiSession.sessionStatus`，源码其余部分无需改动。
- `test/packaging.test.mjs` 同步嵌套服务注入键断言，并断言旧的 `uiSession.sessionStatus` 写法不再出现在 `inject` 中。

## 0.1.0 · 2026-12-09

首个版本。

### 新增

- **Windows 11 原生通知**：会话跑完、代理提问、等待审批、轮次出错四种情况下弹出真 toast，应用名显示为「DeepSeek Harness」。
- **点击直达会话**：点通知先 `uiWorkspace.openSession()` 切到对应会话，再请宿主半把窗口从最小化还原并置前，然后关掉通知。
- **智能抑制**：
  - 用户正看着的那个会话、窗口也在前台时不打扰；
  - 用户自己按的停止（`aborted`）不打扰；
  - 子代理会话不单独通知；
  - 同一会话 10 秒内不重复打扰。
- **频率限制**：60 秒内最多 3 条，超出的合并成「另有 N 个会话在等你」，窗口结束后补发。
- **隐私模式**：只显示「会话需要你」，标题与正文都不含会话内容。
- **设置卡片**：`设置 → 插件 → 会话通知`，7 个开关全部 volatile（改完即时生效，不需重启），底部带「发一条测试通知」当场验证通路。
- **正文净化**：markdown 压成单行纯文本，代码块折叠为 `[代码]`，图片折叠为 `[图片]`，链接只留文字，100 字截断（错误 80 字）。
- **中文优先的双语词条**：中英文文案内置，跟随 DSH 当前语言。

### 技术要点

- 通知走 Chromium 的 Web Notification 通道，**不需要** AUMID / Start Menu 快捷方式 / `ToastActivatorCLSID` 注册。
- 窗口激活走 `explorer.exe dsh://open`（ShellExecute），绕开「直接 spawn exe 会继承 `ELECTRON_RUN_AS_NODE` 导致立刻退出」的问题。
- **toast tag 压到 10 字符**（会话 id 的 FNV-1a base36 哈希）：Windows 的 tag 有长度上限，56 字符起 Chromium 会静默丢弃整条通知（不抛错、不触发 `onshow`）。
- **`requireInteraction: true`**：不带它时 Windows 把 toast 当纯横幅，点击既不解散也不回调；带上它点击才生效。
- 宿主半订阅 `session/event` 缓存 `turn/end.reason` 与最后一条助手消息 —— 浏览器半只看得到 `running` 翻转，分不出「说完话」和「崩了」，而为没打开的会话 retain 历史代价太大。
- 零第三方运行时依赖（宿主半只用 `node:child_process` + `ctx.webServer`，浏览器半不 require 任何 `@deepseek-ai/*` 客户端包）。

### 已知边界

- 进程退出后无法通知（通知由渲染进程发出）。
- 不支持浏览器版 DSH（拿不到窗口控制权）。
- 通知上没有操作按钮，v1 只做「点进来」一个动作。
- 通知会留在屏幕上直到被点掉（`requireInteraction` 的代价，也是点击生效的前提）。
- 不检测 Windows 勿扰模式。
