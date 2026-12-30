# dsh-fast-search 设计说明

## 问题

2026-12-30 两个会话里出现了两次"搜索很慢/超时"：

- 一次 `pwsh` 跑 `Get-ChildItem <repo> -Recurse -File -Include *.md,*.json,*.txt | Where-Object { ... } | Select-String ...`，19:35:21 发起，到 19:45:33 才被 `job_kill`（10 分 12 秒）；中途撞上 `pwsh-sandbox.timeoutMs: 600000`（10 分钟）被转成后台任务继续跑。
- 一次扫 `AppData\Roaming` + `AppData\Local` + `~/.dsh` 递归找 `*.log` / `*.jsonl`，约 9 分钟没结果，用户手动中止。

实测（同机）：

| 操作 | 耗时 |
|---|---|
| `cmd /c dir /s /b` 枚举一个 782,384 文件的仓库 | 88.4 秒 |
| PowerShell 只递归列该仓库的目录（36,840 个） | 35.8 秒 |
| PowerShell 列 `*.md,*.json,*.txt`（含 node_modules） | 5 分钟未完成 |
| DSH 自带 `rg.exe` 对同一仓库做内容检索（排除 node_modules） | 0.84 秒 |
| `rg --files` 列出候选（排除 node_modules） | 0.09 秒 / 1,797 个文件 |
| `rg --files` 扫 AppData 三目录找 `*.log,*.jsonl` | 8.5 秒 / 11,383 个候选 |

根因不在某个"搜索插件"慢，而是：

1. **工具选择**：模型用 `pwsh` 写了 PowerShell 递归扫描；`-Include` 要全量枚举完才过滤，99.9% 的枚举量在 `node_modules`。
2. **能力缺口**：内置 `grep` / `glob` 走 ripgrep、本身很快，但参数里**没有修改时间过滤**（`grep`: pattern/path/include；`glob`: pattern/path），"最近改过的文件"只能退回 PowerShell。
3. **放大器**：`pwsh` 的超时预算配到了 10 分钟，且 `promoteOnTimeout` 默认 true，超时后命令转后台继续跑。

## 方案

新增独立工具插件 `dsh-fast-search`，注册一个模型工具 `find_files`，并挂一段系统提示词指引。

### 为什么是独立插件

- 现有自研插件里没有"本地文件搜索"的归属者：`dsh-session-lens` 是**会话历史**检索（数据源是 session log），`dsh-web-search-multi` 是**联网**搜索。并进任何一个都会让那个插件的名字、描述、市场定位变味，且两者都已发布，为一个小功能重新发版风险更大。
- 内置 `grep` / `glob` 所在包 `@deepseek-ai/dsh-tool-fs-search` 是 DSH 自带，不能直接改；注册新工具与它互补最干净。
- 独立开关、独立测试、影响面小。

### 工具与参数

见 README 的 `find_files` 表。要点：

- `modifiedAfter` / `modifiedBefore` 支持 ISO 与相对时间；纯日期按本地时间当天 0 点（对齐 `Get-Date '2026-12-27'` 的语义）。
- `maxResults` 的 `maximum` 由配置注入 schema，越界钳制不报错（2026-12-30 `session_grep limit=30` 报错的教训）。
- 非法正则直接报错并提示 `literal=true`；`modifiedAfter` 晚于 `modifiedBefore` 报错。

### 引擎顺序

1. **枚举候选**：`rg --no-config --files --no-ignore --hidden --no-messages -g <include...> -g !<exclude...> -- <root>`；找不到 ripgrep 时用 `fs.promises.opendir` 迭代式遍历（同样的 include/exclude 语义，纯 Node glob 匹配器）。
2. **按 mtime 过滤**：对候选逐个 `stat`（并发 48），过滤 `modifiedAfter` / `modifiedBefore`，按 mtime 倒序。
3. **内容匹配**（仅当有 `pattern`）：只对过滤后的文件列表跑 `rg --json -j1 -e <pattern> -- <files...>`，按 150 个文件 / 12k 字符分块；命中行数到 `maxResults` 即停。`-j1` 是为了保证"最新文件先命中、命中即停"的确定性——多线程下 rg 的命中顺序是随机的（实测同参数多次运行顺序不同）。没有 ripgrep 时用 Node 逐行正则（跳过二进制与超过 `maxContentFileBytes` 的文件）。
4. **渲染**：固定版式；截断 / 超时 / 中止 / 候选上限都写脚注。

### 时间预算

- 内部预算 `timeoutMs`（默认 20 秒）：到点 `kill()` 正在跑的 rg、返回已得的部分结果，脚注写明"Stopped at the Ns time budget; results are partial"。
- 工具注册的 `timeoutMs = config.timeoutMs + 5000`：给内部收尾留余量，避免被宿主的协作式超时先打断。
- 同时尊重 `exec.signal`（用户中止 / 轮次取消）：`abort` 事件直接 kill 子进程，返回部分结果并标 `aborted`。
- 候选枚举硬上限 200,000 个文件（`MAX_CANDIDATES`），触发时脚注提示收窄条件。

### 后端选择

- 优先：DSH 自带的 `@vscode/ripgrep`。插件不导入 `@deepseek-ai/*` 包（link 安装后裸导入会解析失败），按 `process.resourcesPath` → `DSH_NODE_EXECUTABLE` → `process.execPath` 推导安装目录，检查
  `<resources>/app.asar.unpacked/dsh/node_modules/@vscode/ripgrep-<platform>-<arch>/bin/rg[.exe]` 等候选路径；也查 `PATH`。
- 回退：纯 Node 遍历 + 正则。功能一致，AppData 级别的目录会慢一个量级（27 秒 vs 8.5 秒），有超时兜底。CI（无 DSH 安装）跑的就是这条路径，保证测试可移植。
- `config.rgPath` 可显式覆盖；配了但文件不存在 → 直接退回 Node。

### 输出示例

```text
Search root: /path/to/repo  [include=*.md, *.json; modifiedAfter=2026-12-27; exclude=node_modules, .git, ...]
3 matching line(s) in 2 file(s) for pattern "不好用" (regex); scanned 1,802 candidate file(s) in 0.41s via ripgrep

2026-12-29 11:00  src\c.json
  L1: {"k":"不好用"}
2026-12-28 10:00  notes\a.md
  L2: 不好用 的体验
```

### 被否决的替代方案

- **改 `pwsh-sandbox.timeoutMs` 或关 `promoteOnTimeout`**：治标不治本，且影响合法长命令；只适合当临时止血，不替代能力补齐。
- **只用系统提示词约束"别用 pwsh 递归"**：模型仍没有 mtime 过滤工具，遇到"最近改过的文件"还是会退回 PowerShell。
- **只做纯 Node 实现**：可移植但慢一个量级（AppData 27 秒 vs rg 8.5 秒）；只做 rg 实现则 CI 无法测试、没有 DSH 的环境不可用。所以做成 rg 主路径 + Node 回退。
- **并入 `dsh-session-lens` / `dsh-web-search-multi`**：数据域不同（本地文件 vs 会话历史 vs 联网），会让原插件的定位失真。
- **用 `tools/pre-execute` 拦 pwsh 的递归扫描**：作为二期硬保险可考虑，先不做，避免误伤合法命令。

## 0.2.0 补齐的缺口（2026-12-30）

0.1.0 上线后评估"完整度"时列出的四个小缺口，用户确认先补这些、暂不接 Everything：

1. **`minSize` / `maxSize`**：`stat` 时顺手就能比，不需要额外 I/O；支持 `"500kb"`、`"10mb"`、`"1gb"`（1024 进制，纯数字按字节）。`minSize > maxSize` 直接报错。
2. **`pathPattern`**：对"相对搜索根、`/` 分隔"的路径做正则；在 `stat` 之前过滤（不白 stat 被排除的文件）。`ignoreCase` 同时作用于 `pattern` 与 `pathPattern`。实现上不依赖 ripgrep（rg 的 `-g` 只能 glob），在 Node 侧统一过滤，所以 rg 后端与 Node 回退行为一致。
3. **`useDefaultExcludes`**（默认 `true`）：设 `false` 时不再套用 `config.defaultExcludes`，只保留显式 `exclude`。这样单次调用就能搜进 `node_modules`/`dist`，不用改配置。
4. **`paths`**：一次调用可给多个搜索根。语义：只给 `paths` 时只搜这些目录；`path` + `paths` 时两者都搜；两者都不给才回落到会话工作目录。结果按 mtime 合并排序，多根时展示绝对路径（相对路径在多个根之间会有歧义），单根时保持原来的相对路径；多个根互相重叠（父目录 + 子目录）时按绝对路径去重，同一文件只出现一次。

另外两处实测发现并修掉的小问题（子代理真机调用时观察到）：截断脚注里的 `(max N)` 原先打印的是**本次传入的 maxResults**（如 6），看起来像配置上限只有 6——改为打印配置上限 `maxResultsLimit`（默认 100）；`paths` 单独使用时不再自动带上 cwd（否则模型传两个目录会莫名多搜一个根，重叠时还会重复）。

配套：工具描述与系统提示词同步更新；新增单测覆盖大小过滤、路径正则、默认排除开关、多根、重叠去重、`parseSize`、`paths` 语义、schema 新参数、rg 后端新过滤一致性、截断脚注上限等。

**Everything 未接入**：本机 Everything 1.4.1.1032 在跑（4 个 NTFS 卷、IPC 开、HTTP 关、无 es.exe）。它擅长全盘按名称/路径/大小/修改时间秒查，但不索引内容；评估结论是"值得接，但定位为补全"。用户决定先用几天 `find_files` 看效果，暂不接——所以本版本仍无全盘索引，整盘范围会撞 20 秒预算返回部分结果。
