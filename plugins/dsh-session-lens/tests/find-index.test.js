import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULTS } from "../lib/config.js";
import { executeFind } from "../lib/find.js";
import { LensError } from "../lib/errors.js";
import { createExec, createFixtureContext, createFixtureStore } from "./support/fixture-store.js";

const caller = { id: "session-me", cwd: "D:\\work\\cz", createdAt: 1_000, version: 4 };
const other = { id: "session-other", cwd: "D:\\work\\dh", createdAt: 2_000, version: 4 };
const events = [
  { type: "turn/start", seq: 1, time: 1, data: { turn: 1 } },
  { type: "user/message", seq: 2, time: 2, data: { role: "user", id: "m1", content: [{ type: "text", text: "跨项目检索 客户" }] } },
  { type: "step/start", seq: 3, time: 3, data: { turn: 1, step: 1 } },
  {
    type: "assistant/message",
    seq: 4,
    time: 4,
    data: { turn: 1, step: 1, message: { role: "assistant", id: "m2", content: [{ type: "text", text: "在" }] } },
  },
];

const store = createFixtureStore([
  { header: caller, events },
  { header: other, events },
]);
const config = { ...DEFAULTS };
const exec = createExec(caller);

/**
 * 造一个带 `ctx.get("sessionSearch")` 的假上下文。
 * @param {any} search 新索引服务假实现。
 * @param {any} [queryStore] 旧 sessionQuery 服务假实现（默认用合成 store）。
 * @returns {any} 假上下文。
 */
function contextWithIndex(search, queryStore = store) {
  const ctx = createFixtureContext(queryStore);
  const baseGet = ctx.get;
  ctx.get = (name) => (name === "sessionSearch" ? search : baseGet(name));
  return ctx;
}

/**
 * 造一个记录请求的新索引假实现。
 * @param {{items?: any[], hasMore?: boolean, complete?: boolean, enabled?: boolean, throwOnSearch?: Error}} [options] 选项。
 * @returns {{service: any, calls: {query: any, options: any}[]}} 服务与请求记录。
 */
function fakeIndex(options = {}) {
  const calls = [];
  const service = {
    capabilities: () => ({
      enabled: options.enabled !== false,
      indexedFields: ["title", "prompt", "response", "thinking", "tool-call"],
      maxLimit: 100,
    }),
    async search(query, searchOptions) {
      calls.push({ query, options: searchOptions });
      if (options.throwOnSearch !== undefined) throw options.throwOnSearch;
      return {
        items: options.items ?? [
          {
            sessionId: "session-other",
            title: "跨项目会话",
            cwd: "D:\\work\\dh",
            createdAt: 2_000,
            match: { field: "prompt", seq: 4, time: 4, snippet: "跨项目检索 客户", highlights: [] },
          },
        ],
        hasMore: options.hasMore === true,
        complete: options.complete !== false,
      };
    },
  };
  return { service, calls };
}

test("session_find 优先使用新索引：scope=all 传 global，默认排除调用方与子会话", async () => {
  const { service, calls } = fakeIndex();
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all", limit: 5 }, exec);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].query.scope, { kind: "global" });
  assert.deepEqual(calls[0].query.excludeSessionIds, ["session-me"]);
  assert.deepEqual(calls[0].query.origins, [null, "side", "rewind"]);
  assert.equal(calls[0].query.limit, 5);
  assert.ok(output.includes("引擎：会话搜索索引"), output);
  assert.ok(output.includes("跨项目会话"), output);
  assert.ok(output.includes("session-other"), output);
  assert.ok(output.includes("s1"), output);
  assert.ok(output.includes("scope=all"), output);
});

test("默认作用域传 workspace paths；include_subagents=true 时不传 origins", async () => {
  const { service, calls } = fakeIndex();
  await executeFind(contextWithIndex(service), config, { query: "客户", include_subagents: true }, exec);
  assert.deepEqual(calls[0].query.scope, { kind: "workspace", paths: ["D:\\work\\cz"] });
  assert.equal(calls[0].query.origins, undefined);
  assert.equal(calls[0].query.limit, DEFAULTS.maxFindResults);
});

test("新索引返回的调用方自己的命中也会被过滤", async () => {
  const { service } = fakeIndex({
    items: [
      {
        sessionId: "session-me",
        title: "调用方自己",
        cwd: "D:\\work\\cz",
        createdAt: 1_000,
        match: { field: "prompt", seq: 4, time: 4, snippet: "客户", highlights: [] },
      },
      {
        sessionId: "session-other",
        title: "跨项目会话",
        cwd: "D:\\work\\dh",
        createdAt: 2_000,
        match: { field: "prompt", seq: 4, time: 4, snippet: "客户", highlights: [] },
      },
    ],
  });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.ok(!output.includes("session-me"), output);
  assert.ok(output.includes("session-other"), output);
});

test("新索引不可用（capabilities.enabled=false）时回退旧 FTS5，并注明引擎", async () => {
  const { service, calls } = fakeIndex({ enabled: false });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.equal(calls.length, 0);
  assert.ok(output.includes("引擎：旧 FTS5"), output);
  assert.ok(output.includes("session-other"), output);
});

test("新索引抛错时回退旧 FTS5，而不是整次失败", async () => {
  const { service, calls } = fakeIndex({ throwOnSearch: new Error("index rebuilding") });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.equal(calls.length, 1);
  assert.ok(output.includes("引擎：旧 FTS5"), output);
  assert.ok(output.includes("session-other"), output);
});

test("新索引 hasMore 与 complete=false 都会写进结果", async () => {
  const { service } = fakeIndex({ hasMore: true, complete: false });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.ok(output.includes("还有更多命中未展示"), output);
  assert.ok(output.includes("只覆盖了部分历史"), output);
});

test("新索引零命中且覆盖不完整时，零命中提示也说明可能漏掉", async () => {
  const { service } = fakeIndex({ items: [], complete: false });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.ok(output.startsWith("没有命中"), output);
  assert.ok(output.includes("只覆盖了部分历史"), output);
});

test("标题匹配（match.seq=null）不崩溃，步号显示 ?", async () => {
  const { service } = fakeIndex({
    items: [
      {
        sessionId: "session-other",
        title: "标题命中",
        cwd: "D:\\work\\dh",
        createdAt: 2_000,
        match: { field: "title", seq: null, time: 2_000, snippet: "客户", highlights: [] },
      },
    ],
  });
  const output = await executeFind(contextWithIndex(service), config, { query: "客户", scope: "all" }, exec);
  assert.ok(output.includes("标题命中"), output);
  assert.ok(output.includes(" · ? · "), output);
});

test("新索引与旧 FTS 都失败时给出组合错误与降级提示", async () => {
  const failingStore = createFixtureStore([{ header: caller, events }], { failSearch: true });
  const { service } = fakeIndex({ throwOnSearch: new Error("index rebuild failed") });
  await assert.rejects(
    executeFind(contextWithIndex(service, failingStore), config, { query: "客户" }, exec),
    (error) =>
      error instanceof LensError &&
      error.code === "SESSION_QUERY_SEARCH_DISABLED" &&
      error.message.includes("index rebuild failed") &&
      error.message.includes("session_grep") &&
      error.message.includes("session_search"),
  );
});
