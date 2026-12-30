# dsh-project-mode「项目模式」实施方案与验收记录

- 版本：0.1.1
- 日期：2026-12-30
- 状态：0.1.0 已发布；0.1.1 修复「新会话复用空白会话时回到全局默认 ptc」并已真机验收、待发布
- 结论：新开独立插件 `dsh-project-mode`，不并入现有插件；「模式」= Agent 预设（标准模式 / 聊天模式 / PTC 模式 / 极简模式 / 创造模式，以及自定义预设）。

## 1. 目标与边界

**做什么**：为侧边栏的每个「项目」（工作区 / Workspace）指定一个默认 Agent 预设。在该项目里**新建**的会话，在第一条消息发出前自动切到该预设；未配置的项目跟随 DSH 全局默认模式（设置 → 通用 → 默认模式）。

**不做什么**：

- 不写全局默认（`agent-preset-registry` 的 `selectedDefault` / `default`），不与其他项目互相影响。
- 不锁定会话：创建后用户仍可在会话里手动切换模式；插件只在创建时出手一次。
- 不干预恢复（resume）、分叉（seeded）、子代理（subagent）、压缩（compact）会话。
- 不按目录路径建规则：项目键 = 工作区 id（侧边栏「项目」实体）；worktree 里开的会话跟随所属项目。
- 非目标：权限模式、模型 / 思考档位（属于 `dsh-model-tuning`）。

## 2. 机制依据（已核对 0.4.0-rc.2 宿主源码/运行时）

| 事实 | 出处 |
|---|---|
| `agent/created` 是 serial 且被 await 的事件：在 creation resolve 前、AgentLoop 处理排队输入前触发；**listener 抛错会让会话创建失败** | 宿主 Event 契约（`cordis_inspect`） |
| `agentPresets.select(agent, id)`：在没有运行中的轮次、且尚未在已记录预设下开过轮次时可用 → recompose Agent 并追加 `agent-preset/selected` 事件；否则抛 `agent-preset/locked` | `dsh-agent-preset-registry/src/index.ts:411-440` |
| 会话 header 的 `agentPreset` 只是创建时初值；日志里的 `agent-preset/selected` 才是恢复后的权威值 | `session.ts` 投影定义、README「Preset selection」 |
| 原生「全局默认模式」= `agentPresetRegistry.defaultId`（`selectedDefault ?? default`），一份全局值，无按项目记忆 | `index.ts:97-98` |
| 新会话在 `agent/created` 时尚未 `attachSession` 到工作区（session controller 在 `agents.createSession` 返回后才挂） | `dsh-api-session-controller` 的 `create`；真机 `lastApply.resolvedBy: "directory"` |
| 项目归属：`workspaceRegistry.resolveBySession(sessionId)`；目录→项目：`resolveByPath(cwd)`；项目主目录：`environments.mainDirectory(...)` | 宿主 Service 契约 |
| 会话目录（首轮前）：`workingDirectory.get(session)`（= header.cwd，无变更事件时） | `dsh-working-directory/src/index.ts:178-180` |

**关键判断**：在 `agent/created` 里调 `select()` 与原生「首轮前在界面切换模式」走的是同一条 API、同一条路径；`select` 失败一律捕获并降级为「跟随全局默认」，绝不把异常抛给宿主。

## 3. 宿主半（`lib/`）

- `index.js`：`name='project-mode'`、`inject=['webServer']`；`agentPresets` / `workspaceRegistry` / `workingDirectory` 全部 `ctx.get(...)` 可选探测，缺席时降级并告警。不导出 `Config`，唯一真源是状态文件。
- `state.js`：`~/.dsh/project-mode.json`（原子写、0600、损坏告警并按空状态处理）。`mappings: { workspaceId → presetId }` + `lastApply`。
- `hooks.js`：监听 `agent/created`：
  1. 资格过滤：`source === 'startup'`、非子代理、非 seeded；
  2. 解析项目：`resolveBySession` → 否则 `cwd → resolveByPath`；
  3. 查映射；无 → 不干预；
  4. 显式指定的模式优先：`header.agentPreset` 有值且不等于全局默认（`agentPresets.defaultId`）时保留它、不套用映射，记 `skipped: "explicit-preset"`（覆盖「创建插件」「创建预设」等官方入口）；
  5. 校验预设仍在名册且未 broken；否则记失败并回退；
  6. `agentPresets.select(agent, presetId)`；捕获所有异常；
  7. 记录 `lastApply`（成功/失败、原因、`resolvedBy`、`skipped`）；
  8. 任何路径都不向宿主抛错。
- `routes.js`：`/project-mode/state`（读取）、`/project-mode/mapping`（PUT 保存 / DELETE 删除）；校验工作区存在、预设存在且未 broken；删除（含孤儿映射）不要求工作区存在。

## 4. 客户端半（`lib/client.js`）

- 注册 `plugins.row.config`（key `dsh-project-mode#project-mode`）与 `plugins.item`（id `project-mode`，order 63）。
- 页面：说明 + 当前全局默认模式（只读）+ 重新读取；「项目 → 模式」表（全部项目，每行下拉，改动即保存，行内反馈）；失效映射提示；已删除项目的残留映射可清除；最近一次自动应用（时间/项目/会话/目标模式/识别方式/结果与失败原因）；生效范围与边界；状态文件路径。
- 内置预设按官方「Agent 预设」界面的本地化名称显示（standard→标准模式、chat→聊天模式、ptc→PTC 模式、minimal→极简模式、cordis→创造模式），自定义预设用其 `name`。
- 样式只用 DSH 主题变量与自包含 CSS。

## 5. 测试

`node --test`：55 条，全绿（state 12 / hooks 21 / routes 17 / client 5）。

覆盖：状态读写/损坏降级/结构异常/原子写；资格过滤矩阵（startup / resume / seeded / subagent / clear / compact）；项目解析（按会话 / 按目录 / header.cwd 优先 / 部署默认目录不误用 / 无匹配 / 目录不存在 / 服务缺席）；映射命中与未命中；显式指定的模式被保留；预设不存在 / 加载失败；`select` 抛 locked / 任意异常；监听器永不 reject；路由的读取、保存、类型校验（presetId 必须是字符串或 null、请求体必须是对象）、超大请求体 413、删除、孤儿映射、损坏状态文件、服务缺席；客户端注册、中英文键一致、`t()` 键齐全、请求封装、预设显示名。

独立复核（只读 subagent）发现 1 个中等问题与 8 个低项，均已修复：显式请求的预设被映射覆盖（中）；非字符串 presetId 被当成删除、null 请求体 500、超大请求体连接被重置、刷新与保存竞态、保存期间下拉闪回、状态文件顶层结构异常无告警、文档计数与英文描述超长（低）。另把项目解析改为 `header.cwd` 优先，避免 `workingDirectory.get()` 在无 cwd 会话上返回部署默认目录造成误匹配。

## 6. 真机验收（2026-12-30，desktop profile，DSH 0.4.0-rc.2）

| # | 验收项 | 结果 |
|---|---|---|
| 1 | 插件加载 | `plugin_manager list_plugins`：`include:project-mode`，`enabled: true`，`fiberPhase: active`（热加载，无需重启） |
| 2 | 配置页渲染 | 插件页 → 项目模式 → 配置：列出 43 个项目，每行下拉「跟随全局默认（PTC 模式）」，顶部显示「当前全局默认模式：PTC 模式」 |
| 3 | 映射 cz → 聊天模式 | 下拉选择后行内「已保存，下一个新建会话生效」；`~/.dsh/project-mode.json` 写入 `mappings[0f97eee7-…] = "chat"` |
| 4 | 新建会话自动切模式 | 在 cz 点「新会话」：模式按钮直接显示「聊天模式」（未发任何消息）；`lastApply` 记录 `ok: true`、`preset: "chat"`、`projectTitle: "cz"`、`resolvedBy: "directory"` |
| 5 | 未映射项目跟随全局默认 | 在新会话页把工作区切到 lx（未映射）：模式按钮显示「PTC 模式」；`lastApply` 未被改写（仍是 cz 那条） |
| 6 | 手动切换不被改回 | 在已映射的 cz 新会话里把模式手动切到「标准模式」：切换成功，插件未回改；`lastApply` 保持创建时的记录 |
| 7 | 映射改动立即生效、不追溯 | 把 cz 映射改回「跟随全局默认」后保存成功；已存在的会话保持其自身模式 |
| 8 | 诊断信息可见 | 配置页「最近一次自动应用」显示：时间 2026-12-30 11:35:31 / 项目 cz / 会话 session-aaf81166… / 目标模式 聊天模式 / 识别方式 按项目目录 / 结果 成功 |

**未单独真机验证、由单测或时序保证的项**：

- 失败回退（模式不存在 / 模式加载失败 / `select` 抛错 / 服务缺席）——单测覆盖；真机中 `select` 成功路径已验证。
- worktree 跟随所属项目——由创建时序保证：新会话先在工作区主目录创建（此时已选模式），之后切换工作树只是移动会话目录；未单独做 worktree 真机用例。
- 与 `dsh-model-tuning` 同场——两者分别写会话的预设事件与模型/档位/团队投影，互不覆盖；真机新会话的模型栏仍显示 model-tuning 默认的 DeepSeek-V4.1-Flash · High。
- 重启恢复——`agent-preset/selected` 是日志事件，恢复会话以它为准；空会话未发首条消息时若重启，重开会重新触发 `agent/created` 再次套用。

## 7. 风险与后续

1. 若未来出现「直接在 worktree 目录创建、之后再挂工作区」的会话流程，按目录匹配会落空，需要补 worktree → 仓库的映射（当前宿主流程不是这样）。
2. 空会话（未发首条消息）在 `agent/created` 写入的 `agent-preset/selected` 依赖会话日志 checkpoint 落盘；重启后重开该空白会话会重新套用映射。
3. 映射预设被删除/激活失败时，配置页会标红并在下次新建会话时回退全局默认（`lastApply.ok=false` 带原因）。
4. 两个工作区共享同一主目录时：按工作区 id 区分不歧义；只有 `resolveBySession` 未命中且退到目录匹配时，取 `resolveByPath` 返回的第一个工作区。

## 8. 0.1.1 修复：新会话复用空白会话时落回 ptc

### 现象与根因

用户把 cz 项目映射到「创造模式（cordis）」，点「新会话」后模式按钮仍显示全局默认「PTC 模式（ptc）」，手动切回创造模式后再次点「新会话」又变回 ptc；`lastApply` 停留在更早一次新建会话的 `chat`。

根因是 DSH 0.4.0-rc.2 的「新会话」会复用工作区里已有的空白会话（`uiWorkspace` 先找到空白会话，再带它的 `sessionId` 调 `sessions.create`），而旧插件只在 `agent/created` 且 `source === 'startup'` 时出手：

- 复用仍在内存里的空白 Agent：Host 走 `reuseLive`，直接 `agentPresets.select(agent, 请求的 preset ?? 全局默认)`，**不触发 `agent/created`**；
- 复用已持久化的空白会话：Host 走 `agents.resume`，`agent/created` 的 `source` 是 `resume`，被资格过滤排除，且 `reuseSetup` 把记录切到全局默认。

两条路径都会把空白会话切回 `ptc`，项目映射完全没机会生效。会话 `session-aaf81166-8b60-43cf-bfe3-8b4a696e427e` 的日志实测：`agent-preset/selected` 依次为 `chat`（首次新建时插件套用）→ `standard`（手动切换）→ `ptc`（点新会话复用）→ `cordis`（手动切回）→ `ptc`（再点新会话）→ `cordis` …，与用户描述完全一致；`lastApply` 只在首次 `agent/created` 时写过，之后的复用不再触发。

### 修复

在宿主 `sessionController.create` 入口（客户端 `sessions.create` 的唯一入口）包装一层：请求缺省 `agentPreset` 时解析项目（`workspaceId` 或 `cwd → resolveByPath`）、查映射、校验目标模式仍在名册且未加载失败，然后把映射值作为显式 `agentPreset` 交给 Host。Host 的 `composeAgent` / `reuseLive` / `reuseSetup` 会以它组装或切换会话，新建、复用内存空白、复用持久化空白三条路径都覆盖；请求已显式带 `agentPreset` 时原样放行（调用方优先）。原 `agent/created` 钩子保留，兜底不经过 `sessionController.create` 的创建路径；`header.agentPreset === 映射目标` 时不再误记为 `skipped: "explicit-preset"`。详见 [ADR 0004](adr/0004-new-session-create-entry-injection.md)。

### 验证

- 单测：`node --test` 63 条全绿（新增 8 条新建会话入口用例：复用空白会话切到映射模式、新建会话不记为显式跳过、调用方显式优先、未映射跟随默认、模式不存在/加载失败回退并记录、cwd-only 按目录解析、卸载恢复原始 `create`）。
- 真机（desktop profile，DSH 0.4.0-rc.2）：重载插件后，把 cz 的空白会话手动切到 `ptc`（模拟复用前的状态），再以 `{ workspaceId: cz, sessionId: 空白会话 }` 调宿主 `sessionController.create`（与客户端「新会话」复用时发出的请求一致）：返回 `agentPreset: "cordis"`，会话记录与当前装配均为 `cordis`；`~/.dsh/project-mode.json` 的 `lastApply` 更新为 `preset: "cordis"`、`ok: true`、`resolvedBy: "workspace"`。随后把该会话手动切回 `ptc`，状态保持 `ptc`（插件不会把手动切换改回）。
