# dsh-project-mode

项目模式：给 DeepSeekRuntime（DSH）的每个项目（侧边栏里的工作区）指定一个新建会话默认使用的 Agent 预设（标准模式 / 聊天模式 / PTC 模式 / 极简模式 / 创造模式，以及你自己安装的预设）。未配置的项目跟随全局默认模式。

## 做什么

- 在**插件页 → 项目模式 → 配置**里，每个项目一行，选一个模式，改动立即保存。
- 在已配置的项目里**新建**会话时，插件在第一条消息发出前把该会话切到项目指定的模式。
- 没配置映射的项目、以及任何失败情况（模式不存在、模式加载失败、宿主不支持……），都**回退到 DSH 全局默认模式**，绝不阻断会话创建。
- 会话里仍可手动切换模式；插件只在创建时出手一次，不会改回。

## 不做什么

- 不写全局默认模式（`agent-preset-registry` 的 `selectedDefault` / `default`），项目之间互不影响。
- 不干预恢复（resume）、分叉（seeded）、子代理、压缩（compact）会话。
- 不按目录路径建规则：项目键是侧边栏的「项目」= 工作区（Workspace）。项目重命名不影响映射；在 Git 工作树（worktree）里新建的会话跟随所属项目（新会话先在工作区主目录创建，之后才切到工作树，所以切换发生在模式选定之后）。
- 不负责权限模式、模型或思考档位（那是 `dsh-model-tuning` 的事）。

## 安装

在 DSH 插件页 → **发现** → **添加索引源**，填入插件集索引，搜索 `dsh-project-mode` → 安装：

```text
https://fujunchao.github.io/dsh-plugins/index.json
```

或在本机用插件管理器把工作目录 `link:` 安装。装好后**重启一次 DSH** 让宿主半生效；客户端半随后在插件页出现。

## 配置页

入口：**插件 → 项目模式 → 配置**（同时出现在「插件 → 内置插件配置」的卡片里）。

- **当前全局默认模式**：只读显示 DSH 现在的默认模式，供对照。
- **项目 → 模式**：列出全部项目（标题 + 目录路径）。每行一个下拉：`跟随全局默认（当前默认模式）` 或某个具体模式。**改动即保存**，行内显示「已保存，下一个新建会话生效」或失败原因。
- **已删除项目的残留映射**：项目已不在侧边栏时的残留映射，可一键清除。
- **最近一次自动应用**：时间 / 项目 / 会话 / 目标模式 / 项目识别方式 / 结果与失败原因。只在命中映射的项目里、新建会话时记录一次。
- **生效范围与边界**：页面底部列出上面这些约束。

模式下拉里的名称与官方「Agent 预设」界面一致：内置预设按 id 本地化（`standard` → 标准模式，`chat` → 聊天模式，`ptc` → PTC 模式，`minimal` → 极简模式，`cordis` → 创造模式），自定义预设用它的 `name`。

## 状态与写入

- 插件状态：`~/.dsh/project-mode.json`（原子写，0600；损坏时告警并按空配置处理）。

  ```json
  {
    "version": 1,
    "mappings": { "<workspaceId>": "<presetId>" },
    "lastApply": {
      "at": "2026-12-30T03:35:31.905Z",
      "sessionId": "session-…",
      "workspaceId": "…",
      "projectTitle": "cz",
      "preset": "chat",
      "presetName": "chat",
      "resolvedBy": "directory",
      "ok": true,
      "error": null
    }
  }
  ```

- 不导出 `Config`：配置只有一份真源（状态文件），避免 loader 配置与插件状态两套真源；改映射不需要重载插件。
- 映射改动立即生效，但不会追溯已经存在的会话。

## 机制

1. 监听宿主的 `agent/created` 事件（serial 且被 await，发生在会话创建 resolve 前、第一条消息前）。
2. 只处理真正新建的根会话：`source === 'startup'`、非子代理、非 seeded。
3. 解析项目：
   - 优先 `workspaceRegistry.resolveBySession(session.id)`；
   - 否则用会话目录（`workingDirectory.get(session)`，退回 `session.header.cwd`）→ `workspaceRegistry.resolveByPath(cwd)` 匹配项目主目录。
   - 实测新会话在 `agent/created` 时尚未挂到工作区（session controller 在 `agents.createSession` 返回后才 `attachSession`），所以正常新建走的是「按项目目录」；`resolveBySession` 覆盖工作区已归属的场景（例如复用空白会话）。
4. 查 `mappings[workspaceId]`；没有就什么也不做（跟随全局默认）。
5. 校验目标模式仍在名册且没有激活失败；不通过就记失败原因并回退。
6. 调 `agentPresets.select(agent, presetId)`：与原生「首轮前在界面切换模式」同一条 API，重挂载预设并追加 `agent-preset/selected` 事件。
7. 任何异常都被捕获并降级，`agent/created` 监听器绝不向宿主抛错（listener 抛错会让会话创建失败）。

## 测试

```powershell
node --test
```

零依赖单测覆盖：状态读写/损坏降级/原子写；资格过滤矩阵（startup / resume / seeded / subagent / clear / compact）；项目解析（按会话 / 按目录 / 无匹配 / 目录不存在）；映射命中与未命中；模式不存在 / 加载失败；`select` 抛错；监听器永不 reject；路由的读取、保存、校验、孤儿映射、服务缺席、损坏状态文件；客户端注册、中英文字典、请求封装与预设显示名。

## 文档

- [docs/plan.md](docs/plan.md)：实施方案与真机验收记录
- [docs/adr/0001-project-mode-via-agent-created-and-preset-select.md](docs/adr/0001-project-mode-via-agent-created-and-preset-select.md)
- [docs/adr/0002-project-key-is-workspace-id.md](docs/adr/0002-project-key-is-workspace-id.md)
- [docs/adr/0003-ui-on-plugin-row-config-slot.md](docs/adr/0003-ui-on-plugin-row-config-slot.md)
