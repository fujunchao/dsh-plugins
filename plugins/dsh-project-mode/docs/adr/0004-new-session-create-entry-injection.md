# 在新建会话入口注入 `agentPreset`，覆盖空白会话复用路径

## 背景

DSH 0.4.0-rc.2 的「新会话」不是每次都新建 Agent：客户端 `uiWorkspace` 会先在工作区里找第一个符合条件的空白会话，再把它的 `sessionId` 交给 `sessions.create`。Host 收到带 `sessionId` 的请求后：

- 空白会话的 Agent 仍在内存里：走 `reuseLive`，直接调 `agentPresets.select(agent, 请求的 preset ?? 全局默认)`，**不会触发 `agent/created`**；
- 空白会话已持久化、Agent 不在内存：走 `agents.resume`，触发 `agent/created` 时 `source === 'resume'`，并且 `reuseSetup` 把记录切到请求的 preset ?? 全局默认。

旧实现只监听 `agent/created` 且只处理 `source === 'startup'`，所以两条复用路径都收不到项目映射：用户在 cz 项目选了「创造模式」，点「新会话」后空白会话被 Host 切回全局默认 `ptc`。会话日志实测为 `ptc → cordis → ptc → cordis` 反复，正是「点新会话变回 ptc、手动切回创造模式」的循环；`lastApply` 也停留在更早那次新建会话的 `chat`。

## 决策

包装宿主 `sessionController.create`（客户端 `sessions.create` 的唯一入口，`@Remote('create')` 背后调用的就是它）：

1. 请求已带 `agentPreset`（例如「创建插件」「创建预设」入口显式传 `cordis`）：原样放行，调用方优先。
2. 请求缺省 `agentPreset`：
   - 解析项目：`workspaceId` 直接查 `workspaceRegistry.get`；只有 `cwd` 时走 `workspaceRegistry.resolveByPath(cwd)`；
   - 查 `mappings[workspaceId]`；没有映射就不干预；
   - 校验目标 preset 仍在名册且未加载失败（与 `agent/created` 钩子同一套判定）；不通过就记失败、按原请求放行，由 Host 回退全局默认；
   - 通过后把 `{ ...request, agentPreset: 映射值 }` 交给 Host。Host 的 `composeAgent` / `reuseLive` / `reuseSetup` 会以该 preset 组装或切换会话——新建、复用内存空白、复用持久化空白三条路径都覆盖。
3. 保留 `agent/created` 钩子：处理不经过 `sessionController.create` 的会话创建路径（CLI、SDK、其它 Host API），并继续做资格过滤。
4. 调整 `agent/created` 的「显式指定」判断：`header.agentPreset === 映射目标` 时说明是本插件在 `create` 入口注入的（或调用方恰好指定了同一目标），不再记为 `skipped: "explicit-preset"`，继续走校验与 `select`（已是目标模式时 `select` 自身直接返回）。
5. 成功/失败都写 `lastApply`，配置页的「最近一次自动应用」对复用路径同样可见。

注入只发生在「新建会话请求」上，不监听用户手动切换，所以会话里把模式手动改回 `ptc` 不会被改回；用户手动选择任意模式仍然生效。

## 否决的方案

- **只监听 `agent/created`**：复用内存空白会话时根本不触发该事件；复用持久化空白时 `source === 'resume'` 被资格过滤排除。这正是本次 bug。
- **监听 `agent-preset/selected`，发现切到全局默认就改回映射**：无法区分「Host 复用空白时自动切到默认」与「用户在空白会话里手动选择默认模式」。后者会被强制改回，形成来回切换。
- **客户端半去包 `uiWorkspace.startSession` / `openWorkspace` / `connectWorkspace` 传 `{ agentPreset }`**：需要客户端缓存映射并处理异步/竞态；且只覆盖 UI 路径，schedule 等其它新建入口仍会漏。宿主入口一处即可覆盖所有调用方。
- **写 `agent-preset-registry` 的全局默认**：全局只有一份，无法按项目。

## 后果

- 依赖 `sessionController.create(request)` 的请求形状（`workspaceId` / `cwd` / `sessionId` / `agentPreset`）与「缺省 `agentPreset` 用全局默认」的语义；DSH 升级时需复核 `dsh-api-session-controller` 的 `create` 与 `reuseLive` / `reuseSetup`。
- 包装通过 `ctx.inject(['sessionController'], …)` 安装，卸载时恢复原始 `create`；无 `sessionController` 的组合（headless 等）不安装，只保留 `agent/created` 钩子。
- 每次新建会话请求会多一次 `agentPresets.list()` 校验（与旧钩子对新建会话做的事相同）；失败不阻断创建。
- 请求显式带 `agentPreset` 时不做项目映射（与 ADR 0001 的「调用方显式指定优先」一致）。局限仍是：显式请求恰好等于全局默认时，在 `agent/created` 路径无法与「未指定」区分；但经过 `sessionController.create` 的请求在注入前就能看到 `agentPreset === undefined`，不受此局限影响。
- 空白会话在 Host 重启后由 `restoreBlank` 以记录的 preset 重新创建；若记录的是旧版本遗留的默认模式，本次不强行改写（尊重记录值）；修复后新建的空白会话记录的是映射值。
