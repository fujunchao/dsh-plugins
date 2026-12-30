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
 * 在指定根下跑一次检索（可指定后端）。
 * @param {string} root 搜索根。
 * @param {object} args 工具参数。
 * @param {{rgPath: string | null}} backend 后端选择。
 * @returns {Promise<object>} 结果。
 */
async function runIn(root, args, backend = { rgPath: null }) {
  const config = normalizeConfig({});
  const input = parseArgs(args, config, root, NOW);
  return searchFiles(input, config, { rgPath: backend.rgPath, allowPath: false, now: NOW });
}

const TREE_ROOT = makeTree(TREE);
const run = (args, backend) => runIn(TREE_ROOT, args, backend);

test("无 pattern：include + modifiedAfter 过滤，按 mtime 倒序，默认排除 node_modules", async () => {
  const result = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" });
  assert.equal(result.backend, "node");
  assert.deepEqual(result.files.map((file) => file.path), [rel("src", "d.txt"), rel("src", "c.json"), rel("notes", "a.md")]);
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
  assert.deepEqual(before.files.map((file) => file.path), [rel("notes", "a.md")]);
  const excluded = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", exclude: ["src"] });
  assert.deepEqual(excluded.files.map((file) => file.path), [rel("notes", "a.md")]);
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
  assert.deepEqual(result.matches.map((match) => [match.path, match.line]), [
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
  assert.deepEqual(insensitive.matches.map((match) => match.path), [rel("src", "d.txt")]);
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

test("minSize / maxSize 按字节过滤（支持 kb/mb 写法）", async () => {
  const root = makeTree({
    "small.txt": "x".repeat(100),
    "mid.txt": "x".repeat(2000),
    "big.txt": "x".repeat(50_000),
  });
  const min = await runIn(root, { include: ["*.txt"], minSize: "1kb" });
  assert.deepEqual(min.files.map((file) => file.path).sort(), ["big.txt", "mid.txt"]);
  const max = await runIn(root, { include: ["*.txt"], maxSize: "10kb" });
  assert.deepEqual(max.files.map((file) => file.path).sort(), ["mid.txt", "small.txt"]);
  const both = await runIn(root, { include: ["*.txt"], minSize: "1kb", maxSize: "10kb" });
  assert.deepEqual(both.files.map((file) => file.path), ["mid.txt"]);
  const text = formatResult(both);
  assert.ok(text.includes("minSize=1kb"), text);
  assert.ok(text.includes("maxSize=10kb"), text);
});

test("pathPattern 按 / 分隔的相对路径做正则匹配，ignoreCase 同时作用于它", async () => {
  const matched = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pathPattern: "^src/.*\\.(json|txt)$" });
  assert.deepEqual(matched.files.map((file) => file.path), [rel("src", "d.txt"), rel("src", "c.json")]);
  const insensitive = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pathPattern: "^SRC/" , ignoreCase: true });
  assert.deepEqual(insensitive.files.map((file) => file.path), [rel("src", "d.txt"), rel("src", "c.json")]);
  const withContent = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pathPattern: "^src/", pattern: "不好用" });
  assert.deepEqual(withContent.matches.map((match) => match.path), [rel("src", "c.json")]);
  assert.ok(formatResult(withContent).includes("pathPattern=^src/"), formatResult(withContent));
});

test("useDefaultExcludes=false 时可搜进 node_modules；显式 exclude 仍生效", async () => {
  const included = await run({ include: ["*.md"], modifiedAfter: "2026-12-27", useDefaultExcludes: false });
  assert.deepEqual(included.files.map((file) => file.path), [rel("node_modules", "pkg", "README.md"), rel("notes", "a.md")]);
  const explicit = await run({ include: ["*.md"], modifiedAfter: "2026-12-27", useDefaultExcludes: false, exclude: ["node_modules"] });
  assert.deepEqual(explicit.files.map((file) => file.path), [rel("notes", "a.md")]);
});

test("paths：多个搜索根合并、展示绝对路径", async () => {
  const other = makeTree({ "other/x.md": { content: "不好用", mtime: t(29, 12) } });
  const result = await runIn(TREE_ROOT, { path: ".", paths: [other], include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" });
  assert.deepEqual(result.roots, [TREE_ROOT, other]);
  const shown = result.files.map((file) => file.path);
  assert.ok(shown.includes(path.join(other, "other", "x.md")), JSON.stringify(shown));
  assert.ok(shown.includes(path.join(TREE_ROOT, "notes", "a.md")), JSON.stringify(shown));
  assert.ok(shown.every((item) => path.isAbsolute(item)), JSON.stringify(shown));
  const text = formatResult(result);
  assert.ok(text.includes("Search roots: "), text);

  const withPattern = await runIn(TREE_ROOT, { path: ".", paths: [other], include: ["*.md"], modifiedAfter: "2026-12-27", pattern: "不好用" });
  assert.deepEqual(withPattern.matches.map((match) => match.path), [path.join(other, "other", "x.md"), path.join(TREE_ROOT, "notes", "a.md")]);

  // 只给 paths：只搜给出的根，不额外带上 cwd；单根时按相对路径展示
  const only = await runIn(TREE_ROOT, { paths: [other], include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" });
  assert.deepEqual(only.roots, [other]);
  assert.deepEqual(only.files.map((file) => file.path), [rel("other", "x.md")]);
});

test("重叠的搜索根按绝对路径去重，同一文件只出现一次", async () => {
  const parent = makeTree({ "notes/a.md": { content: "不好用", mtime: t(28) }, "notes/b.md": { content: "不好用", mtime: t(27) } });
  const child = path.join(parent, "notes");
  const result = await runIn(parent, { path: ".", paths: [child, parent], include: ["*.md"], pattern: "不好用" });
  assert.equal(result.roots.length, 2);
  const shown = result.matches.map((match) => match.path);
  assert.equal(new Set(shown).size, shown.length, JSON.stringify(shown));
  assert.equal(shown.length, 2, JSON.stringify(shown));
  assert.equal(result.eligible, 2);
});

test("formatResult：超时/中止/候选上限都写进脚注", () => {
  const result = {
    roots: ["D:\\work\\proj"],
    include: [],
    exclude: ["node_modules"],
    modifiedAfterText: undefined,
    modifiedBeforeText: undefined,
    pathPattern: undefined,
    minSizeText: undefined,
    maxSizeText: undefined,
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

test("formatResult：截断脚注里的 max 是配置上限，不是本次传入值", () => {
  const result = {
    roots: ["D:\\work\\proj"],
    include: [],
    exclude: [],
    pathPattern: undefined,
    minSizeText: undefined,
    maxSizeText: undefined,
    pattern: undefined,
    literal: false,
    ignoreCase: false,
    maxResults: 6,
    maxResultsLimit: 100,
    timeoutMs: 20_000,
    backend: "rg",
    candidates: 20,
    eligible: 17,
    files: [{ path: "a.md", mtimeMs: 0, size: 1 }],
    matches: [],
    matchedFileCount: 0,
    truncated: true,
    timedOut: false,
    aborted: false,
    candidateCapHit: false,
    elapsedMs: 10,
  };
  const text = formatResult(result);
  assert.ok(text.includes("Showing 1 of 17 matching files"), text);
  assert.ok(text.includes("(max 100)"), text);
  assert.ok(!text.includes("(max 6)"), text);
});

test("rg 后端（本机有 DSH 自带 rg 时）：结果与 Node 回退一致（含新过滤与多根）", async (tc) => {
  const rgPath = await localRgPath();
  if (rgPath === null) {
    tc.skip("本机没有可用的 DSH 自带 ripgrep（CI 环境走 Node 回退即可）");
    return;
  }
  const nodeResult = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用" });
  const rgResult = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用" }, { rgPath });
  assert.equal(rgResult.backend, "rg");
  assert.deepEqual(rgResult.matches.map((match) => [match.path, match.line]), nodeResult.matches.map((match) => [match.path, match.line]));
  assert.equal(rgResult.eligible, nodeResult.eligible);
  assert.equal(rgResult.candidates, nodeResult.candidates);

  const files = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" }, { rgPath });
  assert.deepEqual(files.files.map((file) => file.path), [rel("src", "d.txt"), rel("src", "c.json"), rel("notes", "a.md")]);
  const literal = await run({ include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pattern: "不好用", literal: true }, { rgPath });
  assert.equal(literal.matches.length, 2);

  const filterArgs = { include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27", pathPattern: "^src/", minSize: "10b" };
  const nodeFiltered = await run(filterArgs);
  const rgFiltered = await run(filterArgs, { rgPath });
  assert.deepEqual(rgFiltered.files.map((file) => file.path), nodeFiltered.files.map((file) => file.path));

  const other = makeTree({ "other/x.md": { content: "不好用", mtime: t(29, 12) } });
  const multiArgs = { path: ".", paths: [other], include: ["*.md", "*.json", "*.txt"], modifiedAfter: "2026-12-27" };
  const nodeMulti = await runIn(TREE_ROOT, multiArgs);
  const rgMulti = await runIn(TREE_ROOT, multiArgs, { rgPath });
  assert.deepEqual(rgMulti.files.map((file) => file.path), nodeMulti.files.map((file) => file.path));

  // 重叠根去重：rg 与 Node 两种后端一致
  const overlapArgs = { path: ".", paths: [path.join(TREE_ROOT, "notes"), TREE_ROOT], include: ["*.md"], modifiedAfter: "2026-12-27" };
  const nodeOverlap = await runIn(TREE_ROOT, overlapArgs);
  const rgOverlap = await runIn(TREE_ROOT, overlapArgs, { rgPath });
  assert.deepEqual(rgOverlap.files.map((file) => file.path), nodeOverlap.files.map((file) => file.path));
  assert.equal(new Set(nodeOverlap.files.map((file) => file.path)).size, nodeOverlap.files.length);
});
