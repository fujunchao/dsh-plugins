/**
 * 定位并调用 DSH 自带的 ripgrep。
 *
 * DSH 桌面版把 `@vscode/ripgrep` 解包在 `<安装目录>/resources/app.asar.unpacked/dsh/node_modules/
 * @vscode/ripgrep-<platform>-<arch>/bin/rg[.exe]`。插件不导入任何 `@deepseek-ai/*` 包
 * （link 安装后裸导入会解析失败），所以这里按运行中的进程/环境变量推导安装目录，
 * 逐个候选路径检查存在性；都找不到时返回 null，由引擎退回纯 Node 遍历。
 *
 * @module dsh-fast-search/rg
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** 当前平台的 ripgrep 包名（@vscode/ripgrep 的按平台分包命名）。 */
function ripgrepPackageName() {
  return `ripgrep-${process.platform}-${process.arch}`;
}

/**
 * 列出可能的 rg 可执行文件绝对路径（按可信度排序）。
 * @param {{env?: Record<string, string | undefined>, execPath?: string, resourcesPath?: string, platform?: string}} [options] 测试可注入。
 * @returns {string[]} 候选路径。
 */
export function rgCandidates(options = {}) {
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  const platform = options.platform ?? process.platform;
  const exeName = platform === "win32" ? "rg.exe" : "rg";
  const pkg = ripgrepPackageName();

  const resourceDirs = [];
  if (typeof resourcesPath === "string" && resourcesPath !== "") resourceDirs.push(resourcesPath);
  if (typeof env.DSH_NODE_EXECUTABLE === "string" && env.DSH_NODE_EXECUTABLE !== "") {
    resourceDirs.push(path.join(path.dirname(env.DSH_NODE_EXECUTABLE), "resources"));
  }
  if (typeof execPath === "string" && execPath !== "") {
    resourceDirs.push(path.join(path.dirname(execPath), "resources"));
    resourceDirs.push(path.join(path.dirname(execPath), "..", "resources"));
  }

  const candidates = [];
  for (const resources of resourceDirs) {
    candidates.push(path.join(resources, "app.asar.unpacked", "dsh", "node_modules", "@vscode", pkg, "bin", exeName));
    candidates.push(path.join(resources, "app.asar.unpacked", "node_modules", "@vscode", pkg, "bin", exeName));
    candidates.push(path.join(resources, "dsh", "node_modules", "@vscode", pkg, "bin", exeName));
  }
  return [...new Set(candidates)];
}

/**
 * 在 PATH 里找 rg（最后的兜底：非 DSH 环境、用户自己装了 ripgrep 时可用）。
 * @param {Record<string, string | undefined>} [env] 环境变量。
 * @param {string} [platform] 平台。
 * @returns {string | null} 找到的路径。
 */
function rgOnPath(env = process.env, platform = process.platform) {
  const pathValue = env.PATH ?? env.Path ?? "";
  if (pathValue === "") return null;
  const exeNames = platform === "win32" ? ["rg.exe", "rg.cmd", "rg.bat"] : ["rg"];
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir.trim() === "") continue;
    for (const name of exeNames) {
      const candidate = path.join(dir.replace(/^"|"$/g, ""), name);
      try {
        if (existsSync(candidate)) return candidate;
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

/**
 * 解析本次检索要用的 ripgrep 路径。
 * @param {typeof import("./config.js").DEFAULTS} config 归一化配置。
 * @param {object} [options] 测试可注入（同 rgCandidates 的选项，外加 allowPath）。
 * @returns {string | null} rg 绝对路径；null 表示退回纯 Node 遍历。
 */
export function resolveRgPath(config, options = {}) {
  if (typeof config.rgPath === "string" && config.rgPath !== "") {
    return existsSync(config.rgPath) ? config.rgPath : null;
  }
  for (const candidate of rgCandidates(options)) {
    if (existsSync(candidate)) return candidate;
  }
  if (options.allowPath !== false) return rgOnPath(options.env, options.platform);
  return null;
}

/**
 * 运行一次 ripgrep 并逐行消费 stdout。
 *
 * 与 `ctx.subprocess` 无关：插件用 node:child_process 直接起进程（和 dsh-cad /
 * dsh-session-notify 等自研插件同一做法），这样不依赖宿主注入的服务，测试也能直接跑。
 *
 * @param {string} exe rg 可执行文件路径。
 * @param {string[]} argv 传给 rg 的参数（不含可执行文件本身）。
 * @param {{cwd?: string, timeoutMs?: number, signal?: AbortSignal, maxLines?: number, onLine?: (line: string) => boolean | void, maxBytes?: number}} [options] 运行选项。
 * @returns {Promise<{lines: string[], code: number | null, signal: NodeJS.Signals | null, timedOut: boolean, aborted: boolean, stopped: boolean, stderr: string, error?: string}>} 运行结果。
 */
export function runRg(exe, argv, options = {}) {
  const { cwd, timeoutMs = 30_000, signal, maxLines = Infinity, onLine, maxBytes = 64 * 1024 * 1024 } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, argv, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ lines: [], code: null, signal: null, timedOut: false, aborted: false, stopped: false, stderr: "", error: String(error?.message ?? error) });
      return;
    }

    const lines = [];
    let pending = "";
    let stderr = "";
    let bytes = 0;
    let timedOut = false;
    let aborted = false;
    let stopped = false;
    let settled = false;
    let timer;
    let hardKill;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal !== undefined && signal !== null) signal.removeEventListener("abort", onAbort);
    };
    const finish = (code, sig, error) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ lines, code, signal: sig, timedOut, aborted, stopped, stderr, ...(error === undefined ? {} : { error }) });
    };
    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      // 给 rg 一点收尾时间；仍不退就强杀，保证工具调用不会被孤儿进程拖住。
      hardKill = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, 500);
      hardKill.unref?.();
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };

    timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, Math.max(1, timeoutMs));
    if (signal !== undefined && signal !== null) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    const consume = (line) => {
      if (line.length === 0) return true;
      if (onLine !== undefined) {
        return onLine(line) !== false;
      }
      lines.push(line);
      return lines.length < maxLines;
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (stopped || timedOut || aborted) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        stopped = true;
        kill();
        return;
      }
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        pending = pending.slice(newline + 1);
        if (!consume(line)) {
          stopped = true;
          kill();
          pending = "";
          return;
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 8192) stderr += chunk;
    });
    child.on("error", (error) => finish(null, null, String(error?.message ?? error)));
    child.on("close", (code, sig) => {
      clearTimeout(hardKill);
      if (!stopped && !timedOut && !aborted && pending.trim() !== "") {
        if (!consume(pending.replace(/\r$/, ""))) stopped = true;
      }
      finish(code, sig);
    });
  });
}
