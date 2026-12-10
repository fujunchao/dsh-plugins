# Changelog

## 0.1.3 (2026-12-10)

修复端点不接受某些 OpenAI Images 原生参数时，「整次生成直接失败」的问题。

- 现象：`generate_image` / `edit_image` 传 `background` 会报「尚不支持原生参数 background」；
  设置卡把 `outputFormat` 设成 `webp` / `jpeg` 时，之后每一次生成都返回 400。
- 根因：`background` 与 `output_format` 是可选参数，但插件把它们无条件发送；兼容端点拒绝时，
  插件把 4xx 原样当失败返回，没有降级路径。
- 修复（`lib/api.js`）：
  - `readResponse()` 保留端点结构化错误里的 `param` / `code` / HTTP 状态码，
    这是判断「哪个参数不能用」的唯一可靠信号；
  - 新增降级重试：4xx 且端点明确指名 `background` / `output_format` / `quality` / `size` 时，
    剥掉该参数重试一次；
  - **`background=transparent` 被拒时保留透明意图**：这类通道能出真透明图（RGBA PNG，
    alpha=0 占 60–88%），只是靠提示词而非参数。干丢会让用户拿到不透明图，
    所以把透明要求改写进提示词后再发；提示词已含透明意图时不重复追加；
  - 每个参数最多剥一次（防乒乓）；**5xx 与超时绝不重试**（可能已在上游出图，重试会重复计费）。
- 修复（`lib/images.js`）：`extensionFor()` 改为**以真实字节为准**。
  旧实现让配置格式压过魔数，端点回退格式时会产出装着 PNG 字节的 `.webp` 文件。
- 修复（`lib/index.js`）：结果 `detail` 如实写明降级了哪个参数、怎么补偿的，不假装参数生效；
  工具参数描述同步说明「能否实现取决于端点」。
- 修复（`lib/client.js`）：设置卡「透明底需要 png 或 webp」这句是误导（透明底取决于端点，
  与格式无关），改为说明端点能力差异。
- 回归测试：`background` 被拒时保留透明意图、提示词已有透明意图不重复追加、
  `opaque` 被拒不动提示词、`outputFormat=webp` 回退且后缀按真实字节、防乒乓、5xx 不重试。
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
