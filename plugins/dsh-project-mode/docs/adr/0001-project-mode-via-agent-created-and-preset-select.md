# 按项目选模式走 `agent/created` + `agentPresets.select`，不写全局默认

## 背景

需求是「对指定项目使用特定模式」：某个项目里**新建**的会话自动使用指定 Agent 预设，其他项目与已有会话不受影响。

`agent-preset-registry` 的全局默认（`selectedDefault` / `default`）只有一份，写它等于改所有项目。原生界面支持在会话首轮前切换模式，但那是手动的，不会按项目记忆。

## 决策

监听 `agent/created`，在新建根会话时解析项目、查映射、调用 `agentPresets.select(agent, presetId)`。

- `agent/created` 是 serial 且被 await 的事件，发生在会话创建 resolve 前、AgentLoop 处理排队输入前（`dsh-model-tuning` 的 ADR 0002 已验证同一时机可用于新会话默认）。
- `agentPresets.select(agent, id)` 在「没有运行中的轮次、且尚未在已记录预设下开过轮次」时可用：recompose Agent 并追加 `agent-preset/selected` 事件；与原生「首轮前在界面切换模式」同一条路径。会话 header 的 `agentPreset` 只是创建时初值，日志里的 `agent-preset/selected` 才是恢复后的权威值。
- 只处理 `source === 'startup'`、`header.origin !== 'subagent'`、`header.isSeeded !== true`（与 `dsh-model-tuning` 的 `isEligibleForDefaults` 同口径）。恢复、分叉、子代理、压缩会话不干预。
- **调用方显式指定的模式优先于项目映射**：官方「创建插件」入口（`startSession(..., { agentPreset: 'cordis', ... })`）与「创建预设」入口都以 `agentPreset: 'cordis'` 创建会话，header 的 `agentPreset` 是「请求的预设 ?? 全局默认」。因此当 `header.agentPreset` 有值且不等于 `agentPresets.defaultId` 时，视为显式请求：不调用 `select`，只记一条 `skipped: "explicit-preset"` 的 `lastApply`。只有 `header.agentPreset === undefined` 或等于全局默认时才套用项目映射。

## 否决的方案

- **写 `agent-preset-registry` 的 `default` / `selectedDefault`**：全局只有一份，无法按项目；改它还会影响其他项目。
- **在会话里注入提示词「请用某模式」**：模式决定工具集与提示词前缀，注入文字改变不了 Agent 的构成，是假实现。
- **只在 UI 引导用户手动切**：等于没做插件。

## 后果

- 监听器必须**永不抛错**：`agent/created` 的 listener 抛错会让会话创建失败。所有失败（无 `agentPresets` 服务、读取名册失败、模式不存在、模式激活失败、`select` 抛 `agent-preset/locked` 或其它异常）都捕获、记入 `lastApply`、回退到全局默认模式。
- `select` 失败时目标预设可能已经/尚未重挂载，但会话仍能以全局默认模式创建成功；`lastApply.ok=false` 与 `error` 让原因在配置页可见。
- 新会话在 `agent/created` 时尚未归属工作区（session controller 在 `agents.createSession` 返回后才 `attachSession`），所以项目解析要带「会话目录 → 项目主目录」的兜底；实测新建会话走的就是这条兜底路径（`resolvedBy: "directory"`）。
- 与 `dsh-model-tuning` 同场：两者都监听 `agent/created`。模型选择、思考档位、团队模式都是会话日志投影，`select` 只重绑预设作用域、不写这些投影，互不覆盖（真机验收见 docs/plan.md）。
- 不写全局配置，不改变 DSH 原生默认；插件停用后行为立即回到原生语义。
- 局限：显式请求恰好等于全局默认时无法与「未指定」区分（header 只存最终值），此时项目映射会照常套用；这是宿主 header 信息所限，不是可配置项。
