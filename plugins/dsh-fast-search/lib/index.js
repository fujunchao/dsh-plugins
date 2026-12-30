/**
 * dsh-fast-search — 快速文件检索（模型工具）。
 *
 * 注册一个工具 `find_files`：按 glob、修改时间与可选内容模式在大型目录树里找文件。
 * 后端优先用 DSH 自带的 ripgrep（`@vscode/ripgrep` 的 rg），找不到时退回纯 Node 遍历。
 * 另外挂一段系统提示词，告诉模型大目录搜索优先用它而不是 pwsh 的递归 PowerShell。
 *
 * 本包只依赖 node: 内置模块：宿主插件经 link 装进 profile 后，裸导入
 * `@deepseek-ai/*` 会因 realpath 解析落到工作区而失败，所以参数 schema 手写成标准
 * JSON Schema，配置也手写校验（同 `dsh-session-lens` 的做法）。
 *
 * @module dsh-fast-search
 */

import { normalizeConfig } from "./config.js";
import { searchFiles } from "./engine.js";
import { formatResult } from "./format.js";
import { parseArgs } from "./parse.js";
import { PROMPT_TEXT } from "./prompt.js";
import { toolsFor } from "./tools.js";

export const name = "fast-search";

/** 硬依赖：工具注册表与提示词注册表。工作目录服务走可选读取（ctx.get）。 */
export const inject = ["tools", "systemPrompt"];

const TEXT_OUTPUT = {
  schema: { type: "string" },
  render: (_args, value) => [{ type: "text", text: value }],
};

/**
 * 取调用方会话的工作目录：优先 workingDirectory 服务的权威值，其次会话头的 cwd，
 * 最后退回进程 cwd（非会话环境 / 单测）。
 * @param {any} ctx 插件上下文。
 * @param {any} exec 工具执行上下文。
 * @returns {string} 绝对目录。
 */
export function resolveCallerCwd(ctx, exec) {
  const session = exec?.agent?.session;
  try {
    const service = typeof ctx.get === "function" ? ctx.get("workingDirectory") : undefined;
    if (service !== undefined && service !== null && session !== undefined && session !== null) {
      const directory = service.get(session);
      if (typeof directory === "string" && directory !== "") return directory;
    }
  } catch {
    /* 服务不可用或会话未就绪：走下面的回退 */
  }
  const headerCwd = session?.header?.cwd;
  if (typeof headerCwd === "string" && headerCwd !== "") return headerCwd;
  return process.cwd();
}

/**
 * 执行一次 find_files 调用：解析参数 → 检索 → 渲染文本。
 * @param {any} ctx 插件上下文。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @param {unknown} rawArgs 模型参数。
 * @param {any} exec 工具执行上下文。
 * @param {object} [options] 测试可注入（now / rgPath / allowPath）。
 * @returns {Promise<string>} 给模型看的文本。
 */
export async function runFindFiles(ctx, config, rawArgs, exec, options = {}) {
  const cwd = resolveCallerCwd(ctx, exec);
  const input = parseArgs(rawArgs, config, cwd, options.now);
  const result = await searchFiles(input, config, {
    signal: exec?.signal,
    rgPath: options.rgPath,
    allowPath: options.allowPath,
  });
  return formatResult(result);
}

/**
 * 挂载 find_files 工具与一段模型指引。
 * @param {any} ctx 插件上下文。
 * @param {unknown} rawConfig profile patch 里这一行的 config（可缺省）。
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);

  let order = 1000;
  try {
    const base = ctx.systemPrompt.getSectionOrder?.("TOOL_GLOB");
    if (typeof base === "number" && Number.isFinite(base)) order = base + 1;
  } catch {
    /* 未知的段落名：用一个靠后的固定顺序，至少保证指引在场 */
  }
  ctx.systemPrompt.section({
    name: "tool:fast-search",
    order,
    text: PROMPT_TEXT,
  });

  const [spec] = toolsFor(config);
  ctx.tools.register({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: TEXT_OUTPUT,
    // 内部预算 timeoutMs 到点会先返回部分结果；外层多留 5 秒收尾，避免被协作式超时直接打断。
    timeoutMs: config.timeoutMs + 5_000,
    isConcurrencySafe: () => spec.isConcurrencySafe === true,
    execute: (args, exec) => runFindFiles(ctx, config, args, exec),
  });
}
