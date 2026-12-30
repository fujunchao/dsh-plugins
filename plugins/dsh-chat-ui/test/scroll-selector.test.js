/**
 * dsh-chat-ui 思考块滚动一节的选择器回归测试（原 dsh-thinking-scroll）。
 *
 * 用与 Web 外壳相同的 window.__ModuleLoader__ 入口加载真正的 lib/client.js，
 * 再用一棵按 0.3.0-rc.2 的 ReasoningRow 结构搭出来的最小 DOM 验证 bodyElementOf：
 *   root[data-variant="think"][data-expanded]
 *     > div (DisclosureRow root)
 *       > div (header)
 *       > div.thinkBody (css-module class 以 _thinkBody 结尾)
 *
 * 同时守两件事：class 兜底优先；class 缺失时结构选择器仍能命中。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SOURCE = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");

function loadClient() {
  let registration = null;
  const windowStub = {
    __ModuleLoader__: {
      load(entry) {
        registration = entry;
      },
    },
  };
  new Function("window", SOURCE)(windowStub);
  assert.ok(registration, "bundle must register a factory on window.__ModuleLoader__");
  assert.equal(registration.id, "dsh-chat-ui");
  const exports = registration.factory((name) => {
    // 模块体只保存 React / react-dom 引用，加载期不调用任何 hook。
    if (name === "react") return {};
    if (name === "react-dom") return { createPortal: (child) => child };
    throw new Error(`unexpected require("${name}")`);
  });
  assert.equal(typeof exports.apply, "function");
  assert.deepEqual(exports.inject, ["slots", "locale", "configForms", "inputTriggers", "conversation", "sessions"]);
  assert.equal(typeof exports.__test?.bodyElementOf, "function");
  return exports.__test;
}

/** 最小元素：只有 tag / className / children，以及本测试需要的两个选择器。 */
function element(tag, className = "", children = []) {
  const node = { tag, className, children, parent: null };
  for (const child of children) child.parent = node;
  node.querySelector = (selector) => queryOne(node, selector);
  return node;
}

function hasClassEnding(node, suffix) {
  return node.className.split(/\s+/).some((name) => name.endsWith(suffix));
}

function findSemantic(node, suffix) {
  if (hasClassEnding(node, suffix)) return node;
  for (const child of node.children) {
    const found = findSemantic(child, suffix);
    if (found !== null) return found;
  }
  return null;
}

function queryOne(scope, selector) {
  if (selector === '[class$="_thinkBody"]') return findSemantic(scope, "_thinkBody");
  if (selector === ":scope > div > div:last-child") {
    for (const child of scope.children) {
      if (child.tag !== "div" || child.children.length === 0) continue;
      const last = child.children[child.children.length - 1];
      if (last.tag === "div") return last;
    }
    return null;
  }
  throw new Error(`unexpected selector: ${selector}`);
}

/** 0.3.0-rc.2 的 ReasoningRow 展开结构（class 用构建产物的真实后缀）。 */
function targetThinkDom() {
  const body = element("div", "VJlF5q_thinkBody");
  const header = element("div", "VJlF5q_header");
  const disclosure = element("div", "VJlF5q_root", [header, body]);
  const root = element("div", "VJlF5q_root", [disclosure]);
  root.attrs = { "data-variant": "think", "data-expanded": "" };
  return { root, disclosure, body };
}

const { bodyElementOf } = loadClient();

test("bodyElementOf 优先使用 _thinkBody class 兜底", () => {
  const semantic = { name: "semantic" };
  const structural = { name: "structural" };
  const seen = [];
  const block = {
    querySelector(selector) {
      seen.push(selector);
      return selector === '[class$="_thinkBody"]' ? semantic : structural;
    },
  };
  assert.equal(bodyElementOf(block), semantic);
  assert.deepEqual(seen, ['[class$="_thinkBody"]'], "命中 class 后不应再走结构选择器");
});

test("class 缺失时 bodyElementOf 回落到 DisclosureRow 结构选择器", () => {
  const structural = { name: "structural" };
  const seen = [];
  const block = {
    querySelector(selector) {
      seen.push(selector);
      return selector === '[class$="_thinkBody"]' ? null : structural;
    },
  };
  assert.equal(bodyElementOf(block), structural);
  assert.deepEqual(seen, ['[class$="_thinkBody"]', ":scope > div > div:last-child"]);
});

test("0.3.0-rc.2 的 ReasoningRow 展开结构上两种选择器都能找到 thinkBody", () => {
  const { root, body } = targetThinkDom();
  assert.equal(bodyElementOf(root), body);
  assert.equal(root.querySelector('[class$="_thinkBody"]'), body);
  assert.equal(root.querySelector(":scope > div > div:last-child"), body);

  // 将来 class 改名（但结构不变）时，结构兜底仍要能找到正文。
  body.className = "renamedBody";
  assert.equal(bodyElementOf(root), body);
});

test("manifest 声明 0.4.0-rc.2 兼容线", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.engines.dsh, "^0.4.0-rc.2");
});
