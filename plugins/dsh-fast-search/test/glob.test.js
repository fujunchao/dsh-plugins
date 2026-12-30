import test from "node:test";
import assert from "node:assert/strict";

import { compileGlob, globToRegExp, normalizeGlob } from "../lib/glob.js";

test("不含 / 的 glob 按 basename 匹配（任意层级）", () => {
  const match = compileGlob("*.md");
  assert.equal(match("a.md", "a.md"), true);
  assert.equal(match("a.md", "deep/nested/a.md"), true);
  assert.equal(match("a.js", "deep/a.js"), false);
});

test("含 / 的 glob 按相对路径锚定", () => {
  const match = compileGlob("src/*.md");
  assert.equal(match("a.md", "src/a.md"), true);
  assert.equal(match("a.md", "src/nested/a.md"), false);
  assert.equal(match("a.md", "other/src/a.md"), false);
});

test("** 跨层级；{a,b} 并列；? 单字符", () => {
  assert.equal(globToRegExp("**/*.md").test("a.md"), true);
  assert.equal(globToRegExp("**/*.md").test("x/y/a.md"), true);
  assert.equal(globToRegExp("src/**/*.test.js").test("src/a.test.js"), true);
  assert.equal(globToRegExp("src/**/*.test.js").test("src/x/y/a.test.js"), true);
  const brace = compileGlob("*.{md,txt}");
  assert.equal(brace("a.md", "a.md"), true);
  assert.equal(brace("a.txt", "a.txt"), true);
  assert.equal(brace("a.js", "a.js"), false);
  const single = compileGlob("a?.md");
  assert.equal(single("ab.md", "ab.md"), true);
  assert.equal(single("abc.md", "abc.md"), false);
});

test("normalizeGlob 把反斜杠换成正斜杠并去掉 ./ 前缀", () => {
  assert.equal(normalizeGlob(".\\src\\gen"), "src/gen");
  assert.equal(normalizeGlob("./src/gen"), "src/gen");
  assert.equal(normalizeGlob("*.md"), "*.md");
});
