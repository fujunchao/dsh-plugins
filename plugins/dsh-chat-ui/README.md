# dsh-chat-ui

DeepSeekRuntime（DSH）对话区增强：把原先三个界面小插件合成一个包、一个设置卡。

- **对话引用**：选中对话里的任意一段文字 → 插入输入框成为引用胶囊，发送时自动展开原文（原 `dsh-quote-ref`）。
- **思考块滚动窗口**：展开后的思考正文限高并可滚动，流式输出时自动跟随最新内容（原 `dsh-thinking-scroll`）。
- **回复统计条**：每条回复下方一条满宽统计带 —— 模型、强度、均速、用时、总 Token、缓存命中率、花费（原 `dsh-turn-stats`）。

三项共用同一个设置页：**插件 → 内置插件配置 → 对话区增强**，或 **插件 → dsh-chat-ui → 配置**。

## 对话引用

选中对话正文里的文字，浮条出现后点「引用」：输入框里只留一枚短引用胶囊，发送时原文会以引用块附在消息里。最多 4000 字符（可调），头部可带「第 N 轮 · 用户/助手」来源后缀。

## 思考块滚动窗口

- **展开限高** `maxHeightVh`：20–80（视口百分比），默认 40。
- **流式时自动跟随** `autoFollow`：默认开启；手动上滚即暂停，滚回底部恢复。

纯浏览器侧改造：CSS 限高命中契约属性 `[data-variant="think"][data-expanded]`（结构选择器 + `[class$="_thinkBody"]` 兜底），不改 React 行为。

## 回复统计条

```
模型 deepseek-v4.1-flash ♥ 强度 max ♥ 均速 29.5 tok/s ♥ 用时 1m12s ♥ 总 Token 64.3K ♥ 缓存 93.8% ♥ 花费 $0.0041
```

一条满宽的淡粉→藕荷→暖橙渐变胶囊，段与段之间是小爱心，右端一朵小花；深色主题自动换成压暗的同色系渐变，窄窗口下花朵收起、整条按需换行。点击、弹窗、图表一律没有 —— 要看细账把鼠标停在「花费」上，那里有本轮的 `输入 × 单价 + 缓存读 × 单价 + 缓存写 × 单价 + 输出 × 单价` 四项拆解。

### 数据从哪来

全部来自本地会话日志与配置，不额外发请求：

| 字段 | 来源 |
| --- | --- |
| 模型 | 本轮每次 `assistant/message` 的 `message.source` 归因（一轮里换过模型会显示 `A → B`）；投影缺席时退回 `tokenUsage.routes` 或当前会话选择 |
| 强度 | 本轮最后一个 `request/header` 的生效 `config.reasoningEffort`（含适配器默认值，例如 DeepSeek 的 `max`） |
| 均速 | 每条 `assistant/message` 自带的压缩 `stream` 里首 token 时间戳 → 完成时间，累加后除以输出 token；页面重载后依然可算 |
| 用时 | `turn/start` → `turn/end` 的墙钟时间 |
| 总 Token | 本轮精确账单（`uncachedInput + cacheRead + cacheWrite + output`） |
| 缓存 | 缓存读 token / prompt token（prompt = 未命中输入 + 缓存读 + 缓存写）；缺省的桶按 0 计，只要有未命中就绝不显示 100% |
| 花费 | 四桶 token × 价格表单价 ÷ 1,000,000 |

价格表里查不到当前模型时，花费显示 `—`，不会瞎猜。统计的宿主半注册 `turnStats` 会话投影，从完整原始事件流按轮折叠（重试、缺桶、适配器默认强度、页面重载后都能还原）；均速只认该投影。

## 配置

所有字段都在同一个 Config 里（全部 `.volatile()`，设置卡改完即时生效）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `maxChars` | `4000` | 一条引用最多送给模型多少字符（200–40000） |
| `includeOrigin` | `true` | 引用块头部是否带来源后缀 |
| `probeUrl` | `""` | 仅诊断用：设置后浏览器半在加载时发一个 GET 探针 |
| `maxHeightVh` | `40` | 展开后思考正文的限高（20–80，视口百分比） |
| `autoFollow` | `true` | 流式输出时自动钉底跟随 |
| `prices` | 预置价目表 | 模型键 → `{ input, cacheRead, cacheWrite, output }`（美元 / 每百万 token）；键可写 `provider/model`、`model` 或 `*` |
| `showModel` … `showCost` | `true` | 统计条各段显示开关 |
| `costDecimals` | `4` | 花费小数位（0–6） |
| `currency` | `"$"` | 货币符号 |

也可以在 profile 的 `cordis.patch.yml` 里覆盖（`config` 整体替换）：

```yaml
- id: chat-ui
  name: dsh-chat-ui
  config:
    maxHeightVh: 20
    autoFollow: true
    maxChars: 4000
    includeOrigin: true
```

## 安装

在 DSH 插件页 → 发现 → 添加索引源 → 安装；或本地开发时用 `link:` 装进 profile。

## 从旧插件迁移

本包取代 `dsh-quote-ref`、`dsh-thinking-scroll`、`dsh-turn-stats`：安装后停用/卸载这三个旧包即可（DSH 里同一功能不要同时装两份，否则会重复注入样式与监听）。旧包的行 id 覆盖块（`quote-ref` / `thinking-scroll` / `turn-stats`）不再生效，请按上节改写到 `chat-ui` 行。

## 开发

```powershell
npm install        # 宿主半依赖 @deepseek-ai/schemastery，仅 link: 安装时需要
npm test           # 语法检查 + node --test
```

- `lib/index.js`：宿主半。合并后的 Config + `turnStats` 会话投影。
- `lib/client.js`：浏览器半。单模块单 factory，内部三节各占一个 IIFE：`quote` / `scroll` / `stats`；三个 `apply` 由顶层统一接线，设置卡在文件末尾统一注册。
- `test/`：三节各自的回归测试 + 合并接线测试。

## 许可

MIT，见 [LICENSE](LICENSE)。
