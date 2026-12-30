# Changelog

## 0.1.9 (2026-12-30)

适配 DSH 0.4.0-rc.2。

- `engines.dsh` 由 `^0.4.0-rc.1` 改为 `^0.4.0-rc.2`；本地 DSH 依赖（`dsh-tools` / `dsh-credentials` /
  `dsh-launch-environment`）升级到 `0.4.0-rc.2`，`@deepseek-ai/schemastery` 保持 `~3.21.0`，重新生成 lockfile。
- 复核 rc.2 变更面（turn-tail 分支可用性、布局/CSS 变量、POSIX 新文本文件权限），本插件不触达，无源码改动。

## 0.1.8 (2026-12-27)

适配 DSH 0.4.0-rc.1。

- `engines.dsh` 由 `^0.3.0-rc.5` 改为 `^0.4.0-rc.1`；本地 DSH 依赖（`dsh-tools` / `dsh-credentials` /
  `dsh-launch-environment`）升级到 `0.4.0-rc.1`，`@deepseek-ai/schemastery` 对齐 rc.1 的 `~3.21.0`，重新生成 lockfile。
- 工作区根解析改用 rc.1 语义：`Workspace.path` 已移除，改取 `sessionIds` 命中工作区的
  `ctx.workspaceRegistry.environments.mainDirectory(ws.defaultEnvironmentId)`；没有命中时取最后一个工作区的
  `mainDirectory`；仍无（或环境查询失败）时回退 `agent.session.header.cwd` / `process.cwd()`。
- 客户端插件 `inject` 的关联服务键 `remote.credentials` 改为 `remote:credentials`（rc.1 冒号分隔）；
  属性访问 `ctx.remote.credentials` 不变。
- 测试：注册表 fixture 改为 rc.1 的 `defaultEnvironmentId` + `environments.mainDirectory` 形状并新增 3 条回归测试；
  `test/client-bundle.test.js` 同步 inject 断言与版本号。

## 0.1.7 (2026-12-24)

适配 DSH 0.3.0-rc.5。

- `engines.dsh` 由 `^0.3.0-rc.4` 改为 `^0.3.0-rc.5`。
- 本地 DSH 依赖升级到 `0.3.0-rc.5`（`dsh-tools` / `dsh-credentials` / `dsh-launch-environment`），
  `@deepseek-ai/schemastery` 保持 `~3.20.0`，重新生成 lockfile。
- 本次仅刷新兼容声明与依赖，无源码改动。

## 0.1.6 (2026-12-18)

适配 DSH 0.3.0-rc.4。

- `engines.dsh` 由 `^0.3.0-rc.3` 改为 `^0.3.0-rc.4`。
- 本地 DSH 依赖升级到 `0.3.0-rc.4`（`dsh-tools` / `dsh-credentials` / `dsh-launch-environment`），
  `@deepseek-ai/schemastery` 保持 `~3.20.0`，重新生成 lockfile。
- 本次仅刷新兼容声明与依赖，无源码改动。

## 0.1.5 (2026-12-15)

插件页「内置插件配置」新增「图片生成」卡片入口。

- `lib/client.js` 新增 `plugins.item` 注册（id `image-gen`、order 65），点卡片直接进入现有
  `ImageGenSettingsPage`；`view === "summary"` 时返回一句摘要（zh/en 字典新增 `summary` 键）。
- 保留原有 `settings.section`（设置 → 图片生成）入口，不删不改。
- `package.json` 的 `dsh.client.inject` 加入 `@deepseek-ai/dsh-client-ui-plugin-manager`。
- 新增 `test/client-bundle.test.js`（vm 加载 `lib/client.js` + fake ctx），覆盖 `settings.section`
  与 `plugins.item` 两个注册及 summary 视图。

## 0.1.4 (2026-12-15)

适配 DSH 0.3.0-rc.2。

- `engines.dsh` 由 `>=0.2.2-rc.3 <0.3.0-0` 改为 `^0.3.0-rc.2`，0.3.0 预发布不再被拒绝。
- 本地 DSH 依赖升级到 `0.3.0-rc.2`（`dsh-tools` / `dsh-credentials` / `dsh-launch-environment`），
  `@deepseek-ai/schemastery` 对齐到 `~3.20.0`，重新生成 lockfile。
- 工作区根解析修正：优先选 `sessionIds` 包含当前 session id 的 workspace（此前直接取
  `workspaceRegistry.list()` 的最后一个）；cwd 回退改用 0.3.0-rc.2 的 `agent.session.header.cwd`
  （`Session` 上已没有 `session.cwd`）。新增两条回归测试（共 32 条）。

## 0.1.3 (2026-12-10)

修复端点不支持某些 OpenAI Images 原生参数时，「整次生成直接失败」的问题。

- 现象：`generate_image` / `edit_image` 传 `background` 稳定报错（自建网关回
  「尚不支持原生参数 background」）；设置卡把 `outputFormat` 设成 `webp`/`jpeg` 时，
  之后每一次生成都 400。
- 根因：`background` 与 `output_format` 是「锦上添花」的可选参数，但插件把它们当必需字段
  无条件发送；兼容端点拒绝时，插件把 4xx 原样当失败返回，没有降级路径。
- 修复（`lib/api.js`）：
  - `readResponse()` 保留端点结构化错误里的 `param` / `code` / HTTP 状态码，
    这是判断"哪个参数不能用"的唯一可靠信号；
  - 新增 `droppableParamOf()` + 重试循环：4xx 且端点明确指名 `background` /
    `output_format` / `quality` / `size` 时，剥掉该参数重试一次；
  - **`background=transparent` 被拒时保留透明意图**：实测该通道能出真透明图
    （RGBA PNG，alpha=0 占 60–88%），只是靠提示词而非参数。干丢会让用户拿到
    一张不透明图，所以把透明要求改写进提示词后再发；提示词已含透明意图时不重复追加；
  - 每个参数最多剥一次（防乒乓），**5xx 与超时绝不重试**（可能已在上游出图，重试会重复计费）。
- 修复（`lib/images.js`）：`extensionFor()` 改为**以真实字节为准**。
  旧实现让配置格式压过魔数，端点回退格式时会产出装着 PNG 字节的 `.webp` 文件。
- 修复（`lib/index.js`）：结果 `detail` 如实写明降级了哪个参数、实际产出是什么，
  不假装参数生效；工具参数描述同步说明"能否实现取决于端点"。
- 修复（`lib/client.js`）：设置卡「透明底需要 png 或 webp」这句是误导（透明底取决于端点，
  与格式无关），改为说明端点能力差异。
- 回归测试（`test/index.test.js` +6、`test/images.test.js` 重写 1）：
  - `background=transparent` 被拒 → 剥参数且把透明要求写进提示词 → 出图成功；
  - 提示词里已有透明意图 → 不重复追加；
  - `background=opaque` 被拒 → 只丢参数、不动提示词；
  - `outputFormat=webp` 被拒 → 回退 PNG 且文件后缀 `.png`（不是 `.webp`）；
  - 同一参数不被重复剥（防乒乓）；5xx 一次就停（防重复计费）。
  关掉降级逻辑时其中 3 条会变红（已反向验证）。

## 0.1.2 (2026-12-05)

修复 `edit_image` 一律失败、`generate_image` 实际未按配置模型出图的问题。

- 根因：`run()` 组装请求时漏掉了 `model` 字段（只用了 `eff.model` 报结果，从未写进 request）。
  `generate_image` 走 JSON，`JSON.stringify` 把 `undefined` 静默丢掉，端点落回默认模型，
  所以「看起来能用」；`edit_image` 走 multipart，`FormData.append` 把 `undefined` 变成字符串
  `"undefined"` 发给端点，于是稳定报 `unsupported image model, supported models: ...`。
- 修复：请求体显式带 `model: eff.model`；`buildBody()` 统一校验 model 非空，空值直接返回
  `INVALID_INPUT` 的中文指引，不再把 `"undefined"` 发给端点；设置卡的「测试生成」也补上 model。
- 回归测试：`generate_image` / `edit_image` / `POST /api/test` 三条链路都断言请求里的 `model`
  与配置一致；另有一条空 model 用例。新增用例在修复前会失败（`index.test.js` 3 条红）。

## 0.1.0 (2026-10-15)

初始版本。

- `generate_image` / `edit_image` 两个模型工具（OpenAI Images 兼容端点，端点/模型可自定义，默认 gpt-image-2.5）。
- 设置卡（Web UI「图片生成」）：端点、模型、凭据、默认尺寸/质量/格式/张数/超时/输出目录；API key 走 DSH 凭据服务（回退链 IMAGE_GEN_API_KEY → OPENAI_API_KEY）。
- loopback 测试 API：`GET /dsh-image-gen/api/check`（配置体检）、`POST /dsh-image-gen/api/test`（真实生成一张 low 质量测试图）。
- 中断语义：预中断/请求中断返回结构化错误（ok=false）而非抛异常；输出 schema 全键集一致。
