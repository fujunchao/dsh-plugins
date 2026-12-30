import test from "node:test";
import path from "node:path";
import assert from "node:assert/strict";

import { normalizeConfig } from "../lib/config.js";
import { searchFiles } from "../lib/engine.js";
import { formatResult } from "../lib/format.js";
import { parseArgs } from "../lib/parse.js";
import { localRgPath, makeTree } from "./support/fixture.js";

const NOW = new Date(2026, 11, 30, 20, 0, 0).getTime();
const rel = (...parts) => path.join(...parts);
const t = (day, hour = 10) => new Date(2026, 11, day, hour, 0, 0).getTime();

const TREE = {
  "notes/a.md": { content: "第一行\n不好用 的体验\n第三行", mtime: t(28) },
  "notes/b.md": { content: "no complaint here", mtime: t(20) },
  "node_modules/pkg/README.md": { content: "不好用", mtime: t(29) },
  "src/c.json": { content: "{\"k\":\"不好用\"}", mtime: t(29, 11) },
  "src/d.txt": { content: "bad", mtime: t(30) },
  "src/e.js": { content: "不好用", mtime: t(30) },
};

/**
 * 跑一次检索（可指定后端）。
 * @param {object} args 工具参数。
 * @param {{rgPath: string | null}} backend 后端选择。
 * @returns {Promise<object>} 结果。
 */
async function run(args, backend = { rgPath: null }) {
  const config = normalizeConfig({});
  const input = parseArgs(args, config, TREE_ROOT, NOW);
  return searchFiles(input, config, { rgPath: backend.rgPath, allowPath: false, now: NOW });
}

const TREE_ROOT = makeTree(TREE);

test("无 pattern：include + modifiedAfter 过滤，按 mtime 倒序，默认排除 node_modules", async () => {
  const result = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" });
  assert.equal(result.backend, "node");
  assert.deepEqual(result.files.map((file) => file.rel), [rel("src", "d.txt"), rel("src", "c.json"), rel("notes", "a.md")]);
  assert.equal(result.eligible, 3);
  assert.equal(result.truncated, false);
  assert.equal(result.timedOut, false);
  const text = formatResult(result);
  assert.ok(text.includes("Search root: " + TREE_ROOT), text);
  assert.ok(text.includes("modifiedAfter=2026-12-27"), text);
  assert.ok(text.includes("node walker"), text);
});

test("modifiedBefore 生效；exclude 追加排除", async () => {
  const before = await run({ include: ["*.md"], modifiedAfter: "2026-12-25", modifiedBefore: "2026-12-29" });
  assert.deepEqual(before.files.map((file) => file.rel), [rel("notes", "a.md")]);
  const excluded = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", exclude: ["src"] });
  assert.deepEqual(excluded.files.map((file) => file.rel), [rel("notes", "a.md")]);
});

test("maxResults 截断并注明；无命中时给提示", async () => {
  const capped = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", maxResults: 1 });
  assert.equal(capped.files.length, 1);
  assert.equal(capped.truncated, true);
  assert.ok(formatResult(capped).includes("Showing 1 of 3 matching files"), formatResult(capped));

  const empty = await run({ include: ["*.md"], modifiedAfter: "2026-12-29" });
  assert.equal(empty.files.length, 0);
  const text = formatResult(empty);
  assert.ok(text.includes("No matching files."), text);
  assert.ok(text.includes("Relax include/modifiedAfter"), text);
});

test("pattern：只搜时间过滤后的文件，命中行带行号，按 mtime 倒序分组", async () => {
  const result = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用" });
  assert.deepEqual(result.matches.map((match) => [match.rel, match.line]), [
    [rel("src", "c.json"), 1],
    [rel("notes", "a.md"), 2],
  ]);
  assert.equal(result.matchedFileCount, 2);
  const text = formatResult(result);
  assert.ok(text.includes("2 matching line(s) in 2 file(s)"), text);
  assert.ok(text.includes("  L2: 不好用 的体验"), text);
});

test("pattern：literal 与 ignoreCase", async () => {
  const literal = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用", literal: true });
  assert.equal(literal.matches.length, 2);
  const insensitive = await run({ include: ["*.txt"], pattern: "BAD", literal: true, ignoreCase: true });
  assert.deepEqual(insensitive.matches.map((match) => match.rel), [rel("src", "d.txt")]);
  const sensitive = await run({ include: ["*.txt"], pattern: "BAD", literal: true });
  assert.equal(sensitive.matches.length, 0);
  assert.ok(formatResult(sensitive).includes("No matching lines."));
});

test("pattern：命中数到 maxResults 即停并标截断", async () => {
  const result = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用", maxResults: 1 });
  assert.equal(result.matches.length, 1);
  assert.equal(result.truncated, true);
  assert.ok(formatResult(result).includes("Showing the first 1 matching lines"), formatResult(result));
});

test("formatResult：超时/中止/候选上限都写进脚注", () => {
  const result = {
    root: "D:\\work\\proj",
    include: [],
    exclude: ["node_modules"],
    modifiedAfterText: undefined,
    modifiedBeforeText: undefined,
    pattern: undefined,
    literal: false,
    ignoreCase: false,
    maxResults: 100,
    timeoutMs: 20_000,
    backend: "rg",
    candidates: 5,
    eligible: 0,
    files: [],
    matches: [],
    matchedFileCount: 0,
    truncated: false,
    timedOut: true,
    aborted: false,
    candidateCapHit: true,
    elapsedMs: 20_000,
  };
  const text = formatResult(result);
  assert.ok(text.includes("Stopped at the 20s time budget"), text);
  assert.ok(text.includes("Candidate enumeration hit the file cap"), text);
});

test("rg 后端（本机有 DSH 自带 rg 时）：结果与 Node 回退一致", async (t) => {
  const rgPath = await localRgPath();
  if (rgPath === null) {
    t.skip("本机没有可用的 DSH 自带 ripgrep（CI 环境走 Node 回退即可）");
    return;
  }
  const nodeResult = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用" });
  const rgResult = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用" }, { rgPath });
  assert.equal(rgResult.backend, "rg");
  assert.deepEqual(rgResult.matches.map((match) => [match.rel, match.line]), nodeResult.matches.map((match) => [match.rel, match.line]));
  assert.equal(rgResult.eligible, nodeResult.eligible);
  assert.equal(rgResult.candidates, nodeResult.candidates);

  const files = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" }, { rgPath });
  assert.deepEqual(files.files.map((file) => file.rel), [rel("src", "d.txt"), rel("src", "c.json"), rel("notes", "a.md")]);
  const literal = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用", literal: true }, { rgPath });
  assert.equal(literal.matches.length, 2);
});
