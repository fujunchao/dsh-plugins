# Changelog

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
