import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { normalizeConfig } from "../lib/config.js";
import { parseArgs, parseSize, parseWhen } from "../lib/parse.js";
import { makeTree } from "./support/fixture.js";

const NOW = new Date(2026, 11, 30, 20, 0, 0).getTime();

test("parseWhen：相对时间按当前时刻往前推", () => {
  assert.equal(parseWhen("-20m", "modifiedAfter", NOW), NOW - 20 * 60_000);
  assert.equal(parseWhen("-2h", "modifiedAfter", NOW), NOW - 2 * 3_600_000);
  assert.equal(parseWhen("-7d", "modifiedAfter", NOW), NOW - 7 * 86_400_000);
  assert.equal(parseWhen("-30s", "modifiedAfter", NOW), NOW - 30_000);
  assert.equal(parseWhen("-2w", "modifiedAfter", NOW), NOW - 14 * 86_400_000);
});

test("parseWhen：纯日期按本地时间当天 0 点", () => {
  assert.equal(parseWhen("2026-12-27", "modifiedAfter", NOW), new Date(2026, 11, 27, 0, 0, 0).getTime());
});

test("parseWhen：完整 ISO 时间交给 Date.parse；now 原样返回", () => {
  assert.equal(parseWhen("2026-12-27T10:00:00+08:00", "modifiedAfter", NOW), Date.parse("2026-12-27T10:00:00+08:00"));
  assert.equal(parseWhen("now", "modifiedBefore", NOW), NOW);
});

test("parseWhen：非法时间给出可读报错", () => {
  assert.throws(() => parseWhen("yesterday", "modifiedAfter", NOW), /modifiedAfter is not a valid time/u);
  assert.throws(() => parseWhen("2026-02-31", "modifiedAfter", NOW), /not a valid date/u);
  assert.throws(() => parseWhen("", "modifiedAfter", NOW), /non-empty string/u);
});

test("parseArgs：path 相对会话工作目录解析，缺省即工作目录", () => {
  const root = makeTree({ "a.md": "x", "sub/b.md": "y" });
  const config = normalizeConfig({});
  const byDefault = parseArgs({}, config, root, NOW);
  assert.deepEqual(byDefault.roots, [root]);
  const nested = parseArgs({ path: "sub" }, config, root, NOW);
  assert.deepEqual(nested.roots, [path.join(root, "sub")]);
  assert.throws(() => parseArgs({ path: "no-such-dir" }, config, root, NOW), /path does not exist/u);
  assert.throws(() => parseArgs({ path: "a.md" }, config, root, NOW), /not a directory/u);
});

test("parseArgs：paths 可单独给出，也可与 path 合并去重；两者都不给才用工作目录", () => {
  const root = makeTree({ "a.md": "x", "sub/b.md": "y", "sub2/c.md": "z" });
  const combined = parseArgs({ path: ".", paths: ["sub", "sub2", "sub"] }, normalizeConfig({}), root, NOW);
  assert.deepEqual(combined.roots, [root, path.join(root, "sub"), path.join(root, "sub2")]);
  // 只给 paths：不再自动把 cwd 也算进去（否则会多搜一个根、重叠时重复）
  const onlyPaths = parseArgs({ paths: "sub" }, normalizeConfig({}), root, NOW);
  assert.deepEqual(onlyPaths.roots, [path.join(root, "sub")]);
  const both = parseArgs({ path: "sub2", paths: ["sub"] }, normalizeConfig({}), root, NOW);
  assert.deepEqual(both.roots, [path.join(root, "sub2"), path.join(root, "sub")]);
  // 空数组等于没给
  assert.deepEqual(parseArgs({ paths: [] }, normalizeConfig({}), root, NOW).roots, [root]);
  assert.throws(() => parseArgs({ paths: ["no-such"] }, normalizeConfig({}), root, NOW), /path does not exist/u);
});

test("parseSize：支持 kb/mb/gb 与纯数字，非法输入报错", () => {
  assert.equal(parseSize(1024, "minSize"), 1024);
  assert.equal(parseSize("500kb", "minSize"), 500 * 1024);
  assert.equal(parseSize("10 MB", "minSize"), 10 * 1024 ** 2);
  assert.equal(parseSize("1g", "minSize"), 1024 ** 3);
  assert.equal(parseSize("2048", "minSize"), 2048);
  assert.throws(() => parseSize("10 parsecs", "minSize"), /must be a size like/u);
  assert.throws(() => parseSize(-1, "minSize"), /must be a size like/u);
});

test("parseArgs：minSize / maxSize 解析与大小顺序校验", () => {
  const root = makeTree({ "a.md": "x" });
  const input = parseArgs({ minSize: "1kb", maxSize: "10mb" }, normalizeConfig({}), root, NOW);
  assert.equal(input.minSize, 1024);
  assert.equal(input.maxSize, 10 * 1024 ** 2);
  assert.equal(input.minSizeText, "1kb");
  assert.throws(
    () => parseArgs({ minSize: "10mb", maxSize: "1kb" }, normalizeConfig({}), root, NOW),
    /minSize is larger than maxSize/u,
  );
});

test("parseArgs：pathPattern 校验正则；useDefaultExcludes 缺省 true", () => {
  const root = makeTree({ "a.md": "x" });
  const config = normalizeConfig({});
  assert.equal(parseArgs({}, config, root, NOW).useDefaultExcludes, true);
  assert.equal(parseArgs({ useDefaultExcludes: false }, config, root, NOW).useDefaultExcludes, false);
  assert.equal(parseArgs({ pathPattern: "^src/" }, config, root, NOW).pathPattern, "^src/");
  assert.throws(() => parseArgs({ pathPattern: "(" }, config, root, NOW), /pathPattern is not a valid regular expression/u);
  assert.throws(() => parseArgs({ pathPattern: "" }, config, root, NOW), /pathPattern must be a non-empty string/u);
});

test("parseArgs：maxResults 越界钳制到 [1, 配置上限]，不报错", () => {
  const root = makeTree({ "a.md": "x" });
  const config = normalizeConfig({ maxResults: 30 });
  assert.equal(parseArgs({ maxResults: 999 }, config, root, NOW).maxResults, 30);
  assert.equal(parseArgs({ maxResults: 0 }, config, root, NOW).maxResults, 1);
  assert.equal(parseArgs({ maxResults: 7 }, config, root, NOW).maxResults, 7);
  assert.equal(parseArgs({}, config, root, NOW).maxResults, 30);
  assert.equal(parseArgs({ maxResults: "7" }, config, root, NOW).maxResults, 30);
});

test("parseArgs：modifiedAfter 晚于 modifiedBefore 直接报错", () => {
  const root = makeTree({ "a.md": "x" });
  assert.throws(
    () => parseArgs({ modifiedAfter: "2026-12-30", modifiedBefore: "2026-12-27" }, normalizeConfig({}), root, NOW),
    /later than modifiedBefore/u,
  );
});

test("parseArgs：非法正则报错并提示 literal=true", () => {
  const root = makeTree({ "a.md": "x" });
  assert.throws(
    () => parseArgs({ pattern: "(" }, normalizeConfig({}), root, NOW),
    /not a valid regular expression[\s\S]*literal=true/u,
  );
  // literal 模式不校验正则
  assert.equal(parseArgs({ pattern: "(", literal: true }, normalizeConfig({}), root, NOW).pattern, "(");
});

test("parseArgs：include/exclude 接受字符串或数组，反斜杠规整为正斜杠", () => {
  const root = makeTree({ "a.md": "x" });
  const input = parseArgs({ include: "*.md", exclude: ["src\\gen"] }, normalizeConfig({}), root, NOW);
  assert.deepEqual(input.include, ["*.md"]);
  assert.deepEqual(input.exclude, ["src/gen"]);
  assert.throws(() => parseArgs({ include: [""] }, normalizeConfig({}), root, NOW), /non-empty glob/u);
  assert.throws(() => parseArgs({ exclude: 3 }, normalizeConfig({}), root, NOW), /array of glob strings/u);
});
