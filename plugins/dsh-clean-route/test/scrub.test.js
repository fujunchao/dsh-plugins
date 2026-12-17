import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRules, compileRules } from "../lib/config.js";
import { scrubAssembly, renderScrubbedSections } from "../lib/scrub.js";

/** 组装一份贴近 0.3.0-rc.2 形态的 assembly（每个 section 都带有限 order）。 */
function makeAssembly() {
  return {
    sections: [
      { name: "harness:identity", order: -1000, text: "身份句" },
      { name: "deployment:persona-prefix", order: 0, text: "旧人设" },
      { name: "captured:body:1", order: 1000, text: "工具规范正文" },
      { name: "harness:source", order: 10000, text: "checkout 段落" },
      { name: "app:web-surface", order: 10100, text: "GUI 段落" },
    ],
    contexts: [
      { name: "harness:source", text: "checkout 提醒" },
      { name: "app:web-surface", text: "GUI 提醒" },
      { name: "memory", text: "记忆块" },
    ],
    variables: {},
  };
}

/** 渲染后真正有文本的 section 名（空文本已被撤回，不参与提示词）。 */
function visibleNames(outcome) {
  return outcome.assembly.sections.filter((section) => section.text.length > 0).map((section) => section.name);
}

function rulesFrom(yaml, options = {}) {
  const { rules } = parseRules(yaml);
  return compileRules(rules, { baseDir: options.baseDir ?? process.cwd(), readFileText: options.readFileText ?? (() => "") });
}

test("不在净化路由上时原样返回，且不重建对象", () => {
  const assembly = makeAssembly();
  const compiled = rulesFrom("routes: [{ provider: google }]");
  const outcome = scrubAssembly(assembly, { modelSelection: { provider: "deepseek", model: "deepseek-v4.1-flash" } }, compiled);
  assert.equal(outcome.applied, false);
  assert.equal(outcome.assembly, assembly);
});

test("默认规则剔三处 section、替换人设、剔两条 context", () => {
  const assembly = makeAssembly();
  const compiled = rulesFrom("routes: [{ provider: google }]");
  const outcome = scrubAssembly(assembly, { modelSelection: { provider: "google", model: "gemini-4-hydrogen" } }, compiled);
  assert.equal(outcome.applied, true);
  assert.deepEqual(outcome.hits.droppedSections, ["harness:identity", "harness:source", "app:web-surface"]);
  assert.deepEqual(outcome.hits.replacedSections, ["deployment:persona-prefix"]);
  assert.deepEqual(outcome.hits.droppedContexts, ["harness:source", "app:web-surface"]);
  // 0.3.0-rc.2 起 drop 用空文本撤回，而不是把 section 从数组里删掉：
  // 「省略」不会撤回已准入的旧指令，空文本才会。
  const names = outcome.assembly.sections.map((section) => section.name);
  assert.deepEqual(names, ["harness:identity", "deployment:persona-prefix", "captured:body:1", "harness:source", "app:web-surface"]);
  for (const name of ["harness:identity", "harness:source", "app:web-surface"]) {
    const section = outcome.assembly.sections.find((entry) => entry.name === name);
    assert.equal(section.text, "", "drop 应清空文本：" + name);
    assert.equal(section.interpolate, false, "drop 应钉成字面量：" + name);
    assert.equal(section.replacement, "", "drop 不应触发默认替换通知：" + name);
  }
  assert.deepEqual(visibleNames(outcome), ["deployment:persona-prefix", "captured:body:1"]);
  assert.deepEqual(outcome.assembly.contexts.map((context) => context.name), ["memory"]);
  const rendered = renderScrubbedSections(outcome.assembly.sections);
  assert.ok(!rendered.includes("身份句"));
  assert.ok(!rendered.includes("checkout 段落"));
  assert.ok(rendered.includes("工具规范正文"));
});

test("模型 glob 只命中声明的模型", () => {
  const compiled = rulesFrom("routes: [{ provider: google, model: 'gemini-*' }]");
  const hit = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "gemini-4-hydrogen" } }, compiled);
  const miss = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "gemma-4" } }, compiled);
  assert.equal(hit.applied, true);
  assert.equal(miss.applied, false);
});

test("textRules 支持字面量与正则，并累计命中次数", () => {
  const compiled = rulesFrom(`
routes: [{ provider: google }]
sections:
  drop: []
  replace: {}
contexts:
  drop: []
textRules:
  - pattern: "旧人设"
    replacement: "新人设"
  - pattern: "工[具]规范"
    replacement: "工具/规范"
    regex: true
`);
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  const rendered = renderScrubbedSections(outcome.assembly.sections);
  assert.ok(rendered.includes("新人设"));
  assert.ok(rendered.includes("工具/规范正文"));
  assert.equal(outcome.hits.textRuleHits.length, 2);
  assert.equal(compiled.textRules[0].count, 1);
  assert.equal(compiled.textRules[1].count, 1);
  // 被 textRules 改过文本的 section 带 replacement:""，避免新 admission 插默认替换通知。
  for (const name of ["deployment:persona-prefix", "captured:body:1"]) {
    const section = outcome.assembly.sections.find((entry) => entry.name === name);
    assert.equal(section.replacement, "", "改写后应抑制替换通知：" + name);
  }
  // 没被改动的 section 不附加 replacement。
  const untouched = outcome.assembly.sections.find((entry) => entry.name === "harness:identity");
  assert.equal(untouched.replacement, undefined);
});
test("替换文本里的 {{ 会被钉成字面量，避免 interpolate 抛错", () => {
  const compiled = rulesFrom(`
routes: [{ provider: google }]
sections:
  drop: []
  replace:
    deployment:persona-prefix: "含 {{model}} 的文本"
`);
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  const persona = outcome.assembly.sections.find((section) => section.name === "deployment:persona-prefix");
  assert.equal(persona.interpolate, false);
  assert.equal(persona.replacement, "", "replace 也应抑制默认替换通知");
});

test("append 追加在末尾且不可被插值", () => {
  const compiled = rulesFrom(`
routes: [{ provider: google }]
sections:
  drop: []
  replace: {}
  append:
    - "第一段追加"
    - name: extra
      text: "第二段追加"
`);
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  const names = outcome.assembly.sections.map((section) => section.name);
  assert.deepEqual(names.slice(-2), ["clean-route:append:0", "extra"]);
  const appended = outcome.assembly.sections.slice(-2);
  assert.equal(appended.at(-1).interpolate, false);
  // 0.3.0-rc.2：AssembledSection.order 必须是有限数字，否则 system/message 提交不了。
  for (const section of outcome.assembly.sections) {
    assert.ok(Number.isFinite(section.order), "每个输出 section 都必须有有限 order：" + section.name);
  }
  assert.ok(appended[0].order > 10100, "append 应排在已有 section 之后");
  assert.ok(appended[1].order > appended[0].order, "append 之间应保持顺序");
  assert.equal(appended[0].replacement, "", "append 不应带替换通知");
});

test("carrier 整份接管：原 section 全部清空（撤回已准入旧指令），只渲染载体与 append", () => {
  const compiled = rulesFrom(`
routes: [{ provider: google }]
carrier: carrier.txt
sections:
  append: ["尾巴"]
`, { baseDir: "/rules", readFileText: (target) => (target.endsWith("carrier.txt") ? "载体提示词" : "") });
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  assert.equal(outcome.hits.carrierApplied, true);
  // 原 section 保留但文本为空：新 admission 里「省略」撤不回已准入的旧指令。
  for (const section of outcome.assembly.sections.slice(0, 5)) {
    assert.equal(section.text, "", "carrier 下原 section 应清空：" + section.name);
    assert.equal(section.interpolate, false);
    assert.equal(section.replacement, "");
  }
  assert.deepEqual(visibleNames(outcome), ["clean-route:carrier", "clean-route:append:0"]);
  assert.ok(renderScrubbedSections(outcome.assembly.sections).startsWith("载体提示词"));
  for (const section of outcome.assembly.sections) {
    assert.ok(Number.isFinite(section.order), "carrier / append 都必须有有限 order：" + section.name);
  }
});

test("退役通知（retire）原样透传，不被 drop 清空", () => {
  const assembly = makeAssembly();
  assembly.sections[0] = { ...assembly.sections[0], retire: true, text: "The earlier instructions from harness:identity no longer apply." };
  const compiled = rulesFrom("routes: [{ provider: google }]");
  const outcome = scrubAssembly(assembly, { modelSelection: { provider: "google", model: "m" } }, compiled);
  const retired = outcome.assembly.sections.find((section) => section.name === "harness:identity");
  assert.equal(retired.retire, true);
  assert.ok(retired.text.length > 0, "退役通知必须保留（清空会让退役无法被记录）");
  assert.ok(!outcome.hits.droppedSections.includes("harness:identity"));
});

test("已准入的旧 section 用空文本撤回（模拟 0.3.0 累计准入语义）", () => {
  // 模拟：上一轮已把 harness:identity 准入；本轮改为 drop，presentation 仍带该名字且 text 为空。
  const committed = new Map([["harness:identity", "You are an AI agent powered by DeepSeek Harness."]]);
  const compiled = rulesFrom("routes: [{ provider: google }]");
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  const entry = outcome.assembly.sections.find((section) => section.name === "harness:identity");
  assert.equal(entry.text, "");
  // admission 的更新判据：committed.text !== section.text → 产生撤回更新。
  assert.notEqual(committed.get("harness:identity"), entry.text);
});

test("section 不存在时替换是空操作，不抛错", () => {
  const compiled = rulesFrom(`
routes: [{ provider: google }]
sections:
  drop: [不存在的 section]
  replace:
    "不存在的 section": "x"
`);
  const outcome = scrubAssembly(makeAssembly(), { modelSelection: { provider: "google", model: "m" } }, compiled);
  assert.equal(outcome.assembly.sections.length, makeAssembly().sections.length);
});
