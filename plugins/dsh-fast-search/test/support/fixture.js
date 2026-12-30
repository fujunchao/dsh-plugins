/**
 * 测试用临时目录树。
 * @param {Record<string, string | {content: string, mtime?: number}>} spec 相对路径 → 内容或 {content, mtime}。
 * @returns {string} 临时根目录绝对路径。
 */
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const BASE_TIME = new Date(2026, 11, 30, 12, 0, 0).getTime();

export function makeTree(spec) {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-fast-search-"));
  for (const [relative, definition] of Object.entries(spec)) {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const content = typeof definition === "string" ? definition : definition.content;
    writeFileSync(absolute, content, "utf8");
    const mtime = typeof definition === "string" ? BASE_TIME : definition.mtime ?? BASE_TIME;
    utimesSync(absolute, new Date(mtime), new Date(mtime));
  }
  return root;
}

/**
 * 本机 DSH 安装里的 rg 路径（找不到返回 null，对应测试跳过 rg 后端用例）。
 * @returns {string | null} rg 路径。
 */
export async function localRgPath() {
  const { normalizeConfig } = await import("../../lib/config.js");
  const { resolveRgPath } = await import("../../lib/rg.js");
  return resolveRgPath(normalizeConfig({}), { allowPath: false });
}
