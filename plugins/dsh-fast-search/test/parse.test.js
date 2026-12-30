import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { normalizeConfig } from "../lib/config.js";
import { parseArgs, parseWhen } from "../lib/parse.js";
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
  assert.equal(byDefault.root, root);
  const nested = parseArgs({ path: "sub" }, config, root, NOW);
  assert.equal(nested.root, path.join(root, "sub"));
  assert.throws(() => parseArgs({ path: "no-such-dir" }, config, root, NOW), /path does not exist/u);
  assert.throws(() => parseArgs({ path: "a.md" }, config, root, NOW), /not a directory/u);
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
