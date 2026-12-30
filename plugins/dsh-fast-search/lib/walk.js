/**
 * 纯 Node 回退遍历：找不到 ripgrep 时使用（CI、非 DSH 环境、rgPath 配错）。
 *
 * 用 `fs.promises.opendir` 迭代式深度优先，按默认排除清单剪枝（node_modules 等），
 * 所以即使在 78 万文件的仓库里也只走几千个目录。比 ripgrep 慢一个量级，但足够兜底。
 *
 * @module dsh-fast-search/walk
 */

import { opendir } from "node:fs/promises";
import path from "node:path";

import { compileGlob } from "./glob.js";

/**
 * 遍历一个目录树，返回匹配 include/exclude 的文件绝对路径。
 * @param {string} root 搜索根（绝对路径）。
 * @param {{include?: string[], excludes?: string[], deadline?: number, signal?: AbortSignal, maxFiles?: number}} [options] 选项。
 * @returns {Promise<{files: string[], timedOut: boolean, aborted: boolean, truncated: boolean}>} 遍历结果。
 */
export async function walkFiles(root, options = {}) {
  const { include = [], excludes = [], deadline, signal, maxFiles = 200_000 } = options;
  const includeMatchers = include.map((glob) => compileGlob(glob));
  const excludeMatchers = excludes.map((glob) => compileGlob(glob));
  const files = [];
  const stack = [root];
  let timedOut = false;
  let aborted = false;
  let truncated = false;

  while (stack.length > 0) {
    if (signal !== undefined && signal !== null && signal.aborted) {
      aborted = true;
      break;
    }
    if (deadline !== undefined && Date.now() > deadline) {
      timedOut = true;
      break;
    }
    const dir = stack.pop();
    const relDir = path.relative(root, dir).split(path.sep).join("/");
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      continue;
    }
    try {
      for await (const entry of handle) {
        const absolute = path.join(dir, entry.name);
        const relative = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (excludeMatchers.some((matches) => matches(entry.name, relative))) continue;
          stack.push(absolute);
        } else if (entry.isFile()) {
          if (excludeMatchers.some((matches) => matches(entry.name, relative))) continue;
          if (includeMatchers.length > 0 && !includeMatchers.some((matches) => matches(entry.name, relative))) continue;
          files.push(absolute);
          if (files.length >= maxFiles) {
            truncated = true;
            return { files, timedOut, aborted, truncated };
          }
        }
      }
    } catch {
      /* 目录读一半出错（权限/被删）：已读到的条目照常保留 */
    }
  }
  return { files, timedOut, aborted, truncated };
}
