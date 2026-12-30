# dsh-fast-search

快速文件检索，**给模型用的一个工具**：`find_files`。按 glob、修改时间与可选的内容模式，在大型目录树里秒级找文件——补上内置 `grep` / `glob` 缺的那一块（它们没有修改时间过滤），也替代 `pwsh` 里那种 `Get-ChildItem -Recurse | Where-Object | Select-String` 的全量扫描。

## 为什么需要它

DSH 内置的 `grep` / `glob` 走 ripgrep，本身很快；但参数只有 `pattern / path / include`（`grep`）和 `pattern / path`（`glob`），**没有"最近改过的文件"这种过滤**。模型遇到「找 12-27 之后改过的文档里提到某关键词的」这类需求，只能退回 PowerShell：

```powershell
Get-ChildItem <repo> -Recurse -File -Include *.md,*.json,*.txt |
  Where-Object { $_.LastWriteTime -ge (Get-Date '2026-12-27') } |
  Select-String -Pattern '...' -List
```

问题在于 PowerShell 会先把整棵树**枚举完**再过滤：实测一个 78 万文件（99.9% 在 `node_modules`）的仓库，光递归列目录就要 36 秒，列文件 5 分钟都跑不完，而同样的检索用 DSH 自带的 ripgrep 只要 **0.8 秒**。再加上 `pwsh` 的超时预算是分钟级、超时后还会转后台继续跑，一次"慢查询"能卡住整轮对话十分钟。

`find_files` 把这些做进一个工具里：

| 能力 | 说明 |
|---|---|
| **glob** | `include` / `exclude`（不含 `/` 按 basename 任意层级匹配；含 `/` 锚定搜索根） |
| **修改时间** | `modifiedAfter` / `modifiedBefore`：ISO 日期时间（`2026-12-27`、`2026-12-27T10:00:00+08:00`）或相对时间（`-20m`、`-2h`、`-7d`、`-2w`）；纯日期按本地时间当天 0 点 |
| **大小** | `minSize` / `maxSize`：`"500kb"`、`"10mb"`、`"1gb"`（1024 进制；纯数字按字节） |
| **路径正则** | `pathPattern`：对"相对搜索根、`/` 分隔"的路径做正则（如 `^src/.*\.ts$`、`\.test\.js$`） |
| **多根** | `paths` 一次给多个目录（或 `path` + `paths`）；只给 `paths` 时就只搜这些目录，两者都不给才用会话工作目录；重叠的根按绝对路径去重；多根时展示绝对路径 |
| **内容模式** | `pattern`（默认正则；`literal: true` 按字面；`ignoreCase: true` 同时作用于 `pattern` 与 `pathPattern`），命中行带行号 |
| **默认排除** | `node_modules`、`.git`、`.svn`、`.hg`、`.bzr`、`.jj`、`.sl`、`dist`、`build`、`out`、`coverage`、`.next`、`.nuxt`、`target`、`.venv`、`__pycache__`、`.cache`；单次调用可用 `useDefaultExcludes: false` 关掉（只保留显式 `exclude`） |
| **有界** | `maxResults`（默认 100，上限由配置决定，越界钳制不报错）；整次检索有 `timeoutMs` 预算（默认 20 秒），到点返回已得的部分结果并注明，不挂死 |
| **快** | 优先用 DSH 自带的 ripgrep（`@vscode/ripgrep` 的 `rg`）枚举与内容匹配；找不到时退回纯 Node 遍历（功能相同，慢一些） |

## 工具

### `find_files`

| 参数 | 类型 | 说明 |
|---|---|---|
| `path` | string | 要搜的目录；缺省为会话工作目录，相对路径按工作目录解析 |
| `paths` | string[] | 一次给多个搜索目录（与 `path` 合并去重；只给 `paths` 时只搜这些目录，两者都不给才用会话工作目录）。多根时结果展示绝对路径；重叠的根不会重复列出同一文件 |
| `include` | string[] | 要包含的 glob，如 `["*.md", "*.json"]`；省略 = 所有文件 |
| `exclude` | string[] | 额外排除的 glob（在默认清单之外追加） |
| `useDefaultExcludes` | boolean | 是否应用默认排除清单（默认 `true`）；设 `false` 可搜进 `node_modules`/`dist` 等目录，此时只有显式 `exclude` 生效 |
| `modifiedAfter` | string | 只要此时间及之后修改的文件 |
| `modifiedBefore` | string | 只要此时间及之前修改的文件 |
| `minSize` / `maxSize` | string | 文件大小下限 / 上限：`"500kb"`、`"10mb"`、`"1gb"`（1024 进制；纯数字按字节） |
| `pathPattern` | string | 对相对搜索根、`/` 分隔的路径做正则（如 `^src/.*\.ts$`） |
| `pattern` | string | 可选；对时间/大小/路径过滤后的文件做内容匹配 |
| `literal` | boolean | `pattern` 按字面处理（默认 `false`） |
| `ignoreCase` | boolean | `pattern` 与 `pathPattern` 忽略大小写（默认 `false`） |
| `maxResults` | integer | 最多返回多少个文件（无 `pattern`）或命中行（有 `pattern`）；越界钳制 |

输出固定为：搜索根与生效的过滤条件 → 统计（命中数 / 扫描的候选文件数 / 耗时 / 用的哪个后端）→ 结果正文（`修改时间  相对路径`，有 `pattern` 时按文件分组并带 `L行号:`）→ 按需的截断 / 超时 / 中止脚注。结果按修改时间倒序（最新在前）。

### 两个典型例子

**找最近改过的文档里的关键词**（等价于上面那段 PowerShell）：

```json
{
  "include": ["*.md", "*.json", "*.txt"],
  "modifiedAfter": "2026-12-27",
  "pattern": "不好用|难用|抱怨|体验问题",
  "maxResults": 20
}
```

**找最近 20 分钟写过的日志**：

```json
{
  "path": "/path/to/.dsh",
  "include": ["*.log", "*.jsonl"],
  "modifiedAfter": "-20m",
  "maxResults": 15
}
```

（`path` 写绝对路径，或省略走会话工作目录。）

**按大小 + 路径正则找文件**（`src/` 下 7 天内改过、大于 1 MB 的 `.ts`）：

```json
{
  "include": ["*.ts"],
  "pathPattern": "^src/",
  "minSize": "1mb",
  "modifiedAfter": "-7d"
}
```

**搜进默认排除的目录**（比如某个依赖包的 README）：

```json
{
  "include": ["README.md"],
  "useDefaultExcludes": false,
  "exclude": ["dist"],
  "pathPattern": "node_modules/dsh-.*/README\\.md$"
}
```

**一次搜多个目录**（结果按修改时间合并、展示绝对路径）：

```json
{
  "paths": ["/path/to/.dsh", "/path/to/logs"],
  "include": ["*.log", "*.jsonl"],
  "modifiedAfter": "-20m"
}
```

## 安装

在 DSH 插件页 → **发现** → **添加索引源**，填入插件集索引，搜索 `dsh-fast-search` → 安装：

```text
https://fujunchao.github.io/dsh-plugins/index.json
```

或在本机用插件管理器把工作目录 `link:` 安装。装好后 `find_files` 工具和一段模型指引即热加载生效；若模型看不到新工具，重启一次 DSH 即可。

## 配置

profile 的 `cordis.patch.yml` 里这一行可覆盖：

```yaml
- id: fast-search
  name: 'dsh-fast-search'
  config:
    maxResults: 100      # 一次最多返回多少个文件 / 命中行（1–500）
    timeoutMs: 20000     # 单次检索的时间预算，毫秒（1000–120000）
    # defaultExcludes: [node_modules, .git, dist, build, ...]   # 整体替换默认排除清单
    # rgPath: ''         # 显式指定 rg 可执行文件；留空 = 自动找 DSH 自带的
```

## 边界与注意

- **只读**：不写、不删、不改任何文件。
- **不是全文索引**：每次调用都现扫；靠的是 ripgrep + 默认排除 + 时间/大小/路径过滤，所以"最近改过的文件"这类查询才快。全仓无过滤的模糊内容搜索仍然可能跑满时间预算，此时会返回部分结果并提示收窄条件。
- **不做全盘索引**：整盘/跨盘找文件不在能力范围内（没有接 Everything 之类的索引），范围一大就会撞 20 秒预算并返回部分结果。
- **`include` / `exclude` 只作用于文件名或相对路径**；路径正则是 `pathPattern`；内容匹配是 `pattern`。三者是 AND 关系。
- **`useDefaultExcludes: false` 会让范围显著变大**（例如 78 万文件的仓库），建议同时给 `include` / `pathPattern` / 时间 / 大小把范围收窄。
- **符号链接不跟随**（ripgrep 默认；Node 回退同样只走真实目录），避免环。
- **二进制文件跳过**（ripgrep 默认；Node 回退按 NUL 字节判断），`maxContentFileBytes` 默认 5 MB，超过的文件不参与内容匹配。
- **时区**：纯日期按本地时区当天 0 点；要精确到时刻或跨时区，写完整 ISO 时间。

## 许可

MIT，见 [LICENSE](LICENSE)。
