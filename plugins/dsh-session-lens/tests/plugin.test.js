import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULTS } from "../lib/config.js";
import { apply } from "../lib/index.js";
import { createExec, createFixtureContext, createFixtureStore } from "./support/fixture-store.js";

const header = {
  id: "session-caller",
  cwd: "D:\\work\\cz",
  createdAt: 1_700_000_000_000,
  version: 4,
  isSeeded: false,
};

const other = {
  id: "session-other",
  cwd: "D:\\work\\dh",
  createdAt: 1_700_000_100_000,
  version: 4,
  isSeeded: false,
};

const events = [
  { type: "turn/start", seq: 1, time: 1, data: { turn: 1 } },
  { type: "user/message", seq: 2, time: 2, data: { role: "user", id: "m1", content: [{ type: "text", text: "你好" }] } },
  {
    type: "assistant/message",
    seq: 3,
    time: 3,
    data: { turn: 1, step: 1, message: { role: "assistant", id: "m2", content: [{ type: "text", text: "在" }] } },
  },
];

/**
 * 造一个只记录注册动作的假 Cordis 上下文。
 * @returns {any} 假上下文与注册表。
 */
function createPluginContext() {
  const tools = new Map();
  const sections = [];
  const sessionQuery = createFixtureStore([
    { header, events },
    { header: other, events },
  ]);
  const ctx = {
    sessionQuery,
    tools: { register: (definition) => tools.set(definition.name, definition) },
    systemPrompt: {
      section: (section) => {
        sections.push(section);
        return () => {};
      },
      getSectionOrder: () => 10,
    },
    get: (name) => (name === "workspaceRegistry" ? undefined : undefined),
  };
  return { ctx, tools, sections };
}

test("apply 注册四个工具与一段指引（含与官方工具的分工）", () => {
  const { ctx, tools, sections } = createPluginContext();
  apply(ctx, { redactSecrets: false });
  assert.deepEqual([...tools.keys()].sort(), ["session_find", "session_grep", "session_projects", "session_read"]);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, "tool:session-lens");
  assert.ok(sections[0].text.includes('scope="all"'), sections[0].text);
  assert.ok(sections[0].text.includes("session_search"), sections[0].text);
  assert.ok(sections[0].text.includes("CJK-safe"), sections[0].text);
  assert.equal(tools.get("session_find").timeoutMs, DEFAULTS.searchTimeoutMs);
  assert.equal(DEFAULTS.searchTimeoutMs, 120_000);
});

test("工具描述的第一句就写清作用域边界", () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  assert.ok(tools.get("session_find").description.includes('scope="all"'));
  assert.ok(tools.get("session_projects").description.includes("EVERY project"));
  assert.ok(tools.get("session_read").description.includes("any session") || tools.get("session_read").description.includes("including sessions from other projects"));
});

test("limit 的 schema 注入配置上限，session_grep 另有 offset 翻页参数", () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, { maxGrepResults: 7, maxFindResults: 5 });
  const grepLimit = tools.get("session_grep").parameters.properties.limit;
  assert.equal(grepLimit.minimum, 1);
  assert.equal(grepLimit.maximum, 7);
  assert.ok(/clamped/i.test(grepLimit.description), grepLimit.description);
  assert.equal(tools.get("session_grep").parameters.properties.offset.minimum, 0);
  assert.equal(tools.get("session_find").parameters.properties.limit.maximum, 5);
  assert.equal(tools.get("session_find").parameters.properties.offset, undefined);
});

test("描述如实区分新索引子串与旧 FTS 回退，并写清与官方的分工", () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const find = tools.get("session_find");
  const findDescription = find.description;
  const findQuery = tools.get("session_find").parameters.properties.query.description;
  // 新索引是折叠子串；旧 FTS 回退必须显式否认自己是子串扫描。
  assert.ok(/folded substring/i.test(findQuery), findQuery);
  assert.ok(/not a substring scan/i.test(findQuery), `应显式否认子串扫描：${findQuery}`);
  assert.ok(/fts5/i.test(findQuery), findQuery);
  assert.ok(/session_grep/.test(findQuery), findQuery);
  assert.ok(/official session_search/.test(findDescription), findDescription);
  assert.ok(/scope="all"/.test(findDescription), findDescription);

  const grep = tools.get("session_grep");
  assert.ok(/substring/i.test(grep.description), grep.description);
  assert.ok(/cjk/i.test(grep.description), grep.description);
  assert.ok(/session_search/.test(grep.description), grep.description);
  // 旧说法（官方 session_event_search 也走 FTS5）已不成立，不能留在描述里误导模型。
  assert.ok(!/session_event_search miss/i.test(grep.description), grep.description);
});

test("注册的定义可被工具注册表消费：schema 是对象根且封闭", () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  for (const definition of tools.values()) {
    assert.equal(definition.parameters.type, "object", definition.name);
    assert.equal(definition.parameters.additionalProperties, false, definition.name);
    assert.equal(typeof definition.execute, "function", definition.name);
    assert.deepEqual(definition.output.render(undefined, "x"), [{ type: "text", text: "x" }]);
    // 注册表按 `(args) => boolean` 调用它，必须是函数
    assert.equal(typeof definition.isConcurrencySafe, "function", definition.name);
    assert.equal(typeof definition.isConcurrencySafe({}), "boolean", definition.name);
  }
});

test("端到端：session_find 默认不跨区、scope=all 才跨", async () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const exec = createExec(header);
  const local = await tools.get("session_find").execute({ query: "在" }, exec);
  assert.ok(local.startsWith("命中 ") || local.startsWith("没有命中"), local);
  assert.ok(!local.includes("session-other"), local);
  const global = await tools.get("session_find").execute({ query: "在", scope: "all" }, exec);
  assert.ok(global.includes("session-other"), global);
});

test("端到端：session_read 能读到另一个项目的会话", async () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const output = await tools.get("session_read").execute({ session_id: "session-other", mode: "text" }, createExec(header));
  assert.ok(output.includes('cwd="D:\\work\\dh"'), output);
  assert.ok(output.includes("你好"), output);
});

test("端到端：session_projects 没有注册表时退化成按 cwd 分组", async () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const output = await tools.get("session_projects").execute({}, createExec(header));
  assert.ok(output.includes("未注册目录") || output.includes("注册表为空"), output);
});
