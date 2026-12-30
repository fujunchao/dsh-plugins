import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULTS } from "../lib/config.js";
import { buildGrepFilters, executeGrep, snippetOf, GREP_SCOPES } from "../lib/grep.js";
import { LensError } from "../lib/errors.js";
import { createExec, createFixtureContext, createFixtureStore } from "./support/fixture-store.js";

const config = { ...DEFAULTS };

/** 一个自带中文事件的小语料；不依赖本机日志，任何机器都能跑。 */
const makeSessions = () => [
  {
    header: { id: "alpha", version: 4, createdAt: 3000, cwd: "D:\\ws", isSeeded: false },
    events: [
      {
        type: "user/message",
        seq: 1,
        time: 3001,
        data: { role: "user", content: [{ type: "text", text: "客户反馈报价单里的单价不对" }] },
      },
      {
        type: "assistant/message",
        seq: 2,
        time: 3002,
        data: { message: { role: "assistant", content: [{ type: "text", text: "我去核对单价与数量" }] } },
      },
      {
        type: "tool/result",
        seq: 3,
        time: 3003,
        data: { message: { content: [{ type: "text", text: "unrelated english payload" }] } },
      },
    ],
  },
  {
    header: { id: "beta", version: 4, createdAt: 2000, cwd: "D:\\ws", isSeeded: false },
    events: [
      {
        type: "assistant/message",
        seq: 1,
        time: 2001,
        data: { message: { role: "assistant", content: [{ type: "text", text: "另一个会话只提到客户" }] } },
      },
    ],
  },
  {
    header: { id: "other", version: 4, createdAt: 1000, cwd: "D:\\elsewhere", isSeeded: false },
    events: [
      {
        type: "assistant/message",
        seq: 1,
        time: 1001,
        data: { message: { role: "assistant", content: [{ type: "text", text: "别的项目里的客户" }] } },
      },
    ],
  },
];

const ctx = createFixtureContext(createFixtureStore(makeSessions()));
const asAlpha = createExec({ id: "alpha", cwd: "D:\\ws" });

test("GREP_SCOPES 覆盖三种范围", () => {
  assert.deepEqual([...GREP_SCOPES], ["session", "workspace", "all"]);
});

test("buildGrepFilters：text 必带，type/surface 按需追加", () => {
  assert.deepEqual(buildGrepFilters("客户", {}), [{ kind: "text", text: "客户" }]);
  const both = buildGrepFilters("客户", { type: ["tool/result"], surface: ["current"] });
  assert.deepEqual(both, [
    { kind: "text", text: "客户" },
    { kind: "type", values: ["tool/result"] },
    { kind: "surface", values: ["current"] },
  ]);
  // 非法 surface / 空 type 被丢弃，不抛错
  assert.deepEqual(buildGrepFilters("x", { type: [], surface: ["bogus"] }), [{ kind: "text", text: "x" }]);
});

test("snippetOf：中文两字词也能截出上下文", () => {
  const snippet = snippetOf("前面很多字然后单价出现在这里后面还有很多字", "单价");
  assert.ok(snippet.includes("单价"), snippet);
});

test("snippetOf：找不到时退化为前缀摘要而不是空", () => {
  const snippet = snippetOf("完全无关的一长串文本", "不存在");
  assert.ok(snippet.length > 0, snippet);
});

test("单会话字面检索命中中文两字词（FTS 做不到的那个用例）", async () => {
  const output = await executeGrep(ctx, config, { query: "单价" }, asAlpha);
  assert.ok(output.includes("命中"), output);
  assert.ok(output.includes("单价"), output);
  assert.ok(!output.includes("没有命中"), output);
});

test("单会话检索默认只看调用方自己，不会串到别的会话", async () => {
  const output = await executeGrep(ctx, config, { query: "另一个会话" }, asAlpha);
  assert.ok(output.includes("没有命中"), output);
});

test("session_id 可以指向别的会话", async () => {
  const output = await executeGrep(ctx, config, { query: "另一个会话", session_id: "beta" }, asAlpha);
  assert.ok(output.includes("beta"), output);
  assert.ok(output.includes("另一个会话"), output);
});

test("type 过滤生效", async () => {
  const onlyTool = await executeGrep(ctx, config, { query: "单价", type: ["tool/result"] }, asAlpha);
  assert.ok(onlyTool.includes("没有命中"), onlyTool);
  const onlyUser = await executeGrep(ctx, config, { query: "单价", type: ["user/message"] }, asAlpha);
  assert.ok(onlyUser.includes("单价"), onlyUser);
});

test("scope=workspace 跨会话扫描并按最近排序", async () => {
  const output = await executeGrep(ctx, config, { query: "客户", scope: "workspace" }, asAlpha);
  assert.ok(output.includes("工作区"), output);
  assert.ok(output.includes("alpha"), output);
  assert.ok(output.includes("beta"), output);
  // 别的 cwd 不该出现
  assert.ok(!output.includes("other"), output);
});

test("scope=all 才跨项目", async () => {
  const output = await executeGrep(ctx, config, { query: "别的项目", scope: "workspace" }, asAlpha);
  assert.ok(output.includes("没有命中"), output);
  const across = await executeGrep(ctx, config, { query: "别的项目", scope: "all" }, asAlpha);
  assert.ok(across.includes("全部项目"), across);
  assert.ok(across.includes("other"), across);
});

test("没有 cwd 的调用方在 workspace 范围下拿到解释", async () => {
  const noCwd = createExec({ id: "alpha", cwd: undefined });
  const output = await executeGrep(ctx, config, { query: "客户", scope: "workspace" }, noCwd);
  assert.ok(output.includes('scope: "all"'), output);
});

test("空 query 被拒", async () => {
  await assert.rejects(
    executeGrep(ctx, config, { query: "   " }, asAlpha),
    (error) => error instanceof LensError && error.code === "SESSION_LENS_BAD_ARGS",
  );
});

test("limit 越界按边界钳制并在结果里注明，不整次失败", async () => {
  const output = await executeGrep(ctx, config, { query: "客户", limit: 999 }, asAlpha);
  assert.ok(output.includes("字面命中"), output);
  assert.ok(output.includes("limit 999"), output);
  assert.ok(output.includes("已按 10 处理"), output);
  // 下界同理：0 按 1 处理
  const low = await executeGrep(ctx, config, { query: "客户", limit: 0 }, asAlpha);
  assert.ok(low.includes("已按 1 处理"), low);
  // 非数字仍然报错
  await assert.rejects(
    executeGrep(ctx, config, { query: "客户", limit: "many" }, asAlpha),
    (error) => error instanceof LensError && error.code === "SESSION_LENS_BAD_ARGS",
  );
});

test("扫描预算不足时如实报告未覆盖面", async () => {
  const capped = { ...config, maxGrepScanSessions: 1 };
  const output = await executeGrep(ctx, capped, { query: "客户", scope: "workspace" }, asAlpha);
  assert.ok(output.includes("扫描第 1–1 个 / 共 2 个会话"), output);
  assert.ok(output.includes("未扫"), output);
  assert.ok(output.includes("offset: 1"), output);
});

test("offset 能接着往更早的会话翻页", async () => {
  const capped = { ...config, maxGrepScanSessions: 1 };
  const first = await executeGrep(ctx, capped, { query: "客户", scope: "workspace" }, asAlpha);
  assert.ok(first.includes("alpha"), first);
  assert.ok(!first.includes("beta"), first);
  const second = await executeGrep(ctx, capped, { query: "客户", scope: "workspace", offset: 1 }, asAlpha);
  assert.ok(second.includes("扫描第 2–2 个 / 共 2 个会话"), second);
  assert.ok(second.includes("beta"), second);
  assert.ok(!second.includes("alpha"), second);
  assert.ok(!second.includes("未扫"), second);
  // offset 越过全部会话时给出可执行的解释
  const beyond = await executeGrep(ctx, capped, { query: "客户", scope: "workspace", offset: 99 }, asAlpha);
  assert.ok(beyond.includes("已越过全部 2 个会话"), beyond);
  assert.ok(beyond.includes("把 offset 调小"), beyond);
});

test("跨会话展示数达上限时提示指向配置而不是继续调大 limit", async () => {
  const many = Array.from({ length: 12 }, (_, index) => ({
    header: { id: `s${index}`, version: 4, createdAt: 5000 - index, cwd: "D:\\ws", isSeeded: false },
    events: [
      {
        type: "assistant/message",
        seq: 1,
        time: 5001,
        data: { message: { role: "assistant", content: [{ type: "text", text: "客户重复出现" }] } },
      },
    ],
  }));
  const manyCtx = createFixtureContext(createFixtureStore(many));
  const output = await executeGrep(
    manyCtx,
    config,
    { query: "客户", scope: "workspace", limit: 999 },
    createExec({ id: "s0", cwd: "D:\\ws" }),
  );
  assert.ok(output.includes("已达单次展示上限 10"), output);
  assert.ok(output.includes("maxGrepResults"), output);
  assert.ok(output.includes("limit 999"), output);
});

test("敏感内容默认打码", async () => {
  const withSecret = [
    {
      header: { id: "secret", version: 4, createdAt: 1, cwd: "D:\\ws", isSeeded: false },
      events: [
        {
          type: "assistant/message",
          seq: 1,
          time: 1,
          data: {
            message: {
              role: "assistant",
              content: [{ type: "text", text: "客户给的 token 是 sk-abcdef1234567890abcdef" }],
            },
          },
        },
      ],
    },
  ];
  const secretCtx = createFixtureContext(createFixtureStore(withSecret));
  const masked = await executeGrep(secretCtx, config, { query: "客户" }, createExec({ id: "secret", cwd: "D:\\ws" }));
  assert.ok(!masked.includes("sk-abcdef1234567890abcdef"), masked);
  const raw = await executeGrep(
    secretCtx,
    config,
    { query: "客户", include_secrets: true },
    createExec({ id: "secret", cwd: "D:\\ws" }),
  );
  assert.ok(raw.includes("sk-abcdef1234567890abcdef"), raw);
});

test("读取失败的会话被计数而不是拖垮整次检索", async () => {
  const store = createFixtureStore(makeSessions());
  const broken = {
    ...store,
    async filterEvents(sessionId, filters) {
      if (sessionId === "beta") throw new Error("stored log is corrupt");
      return store.filterEvents(sessionId, filters);
    },
  };
  const brokenCtx = createFixtureContext(broken);
  const output = await executeGrep(brokenCtx, config, { query: "客户", scope: "workspace" }, asAlpha);
  assert.ok(output.includes("alpha"), output);
  assert.ok(output.includes("读取失败"), output);
});
