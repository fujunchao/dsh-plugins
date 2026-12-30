// 0.3.0-rc.2 兼容性回归：AgentRegistry.roots()/parentAgent 已删、Conversation 需要
// conversation 子要素、Session 标题改走 sessionTitle 服务、plain Config 不能再带
// 无 meta 的 toJSON（settings 的 volatileForm 会崩）。
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createMemorySessions } from "../lib/memory-sessions.js";

const scope = async (cwd) => ({
  workspace: cwd,
  project: cwd.split("/").at(-1),
  projects: ["*", cwd.split("/").at(-1)],
  projectRoots: { [cwd.split("/").at(-1)]: cwd },
});

function agent(id, origin) {
  const session = {
    id,
    cwd: "/fake/" + id,
    deriveMessages() { return [{ role: "user", content: [{ type: "text", text: this.transcript ?? "已决定采用方案A" }] }]; },
    requestHeader() { return { config: { provider: "fake", model: "fake" } }; },
  };
  if (origin !== undefined) session.header = { origin };
  return { session };
}

function makeSessions(getService) {
  const calls = [];
  const store = {
    sectionText: async () => "索引",
    revision: () => 0,
    changesSince: () => ({ entries: [], revision: 0, complete: true }),
    list: async () => ({ ok: true, value: { entries: [] } }),
  };
  const sessions = createMemorySessions({
    store: () => store,
    resolveScope: scope,
    now: () => 1_000_000,
    getService: (name) => {
      if (name === "llm") {
        return { stream: async function* (input) { calls.push(input); yield { type: "text-delta", text: "[]" }; } };
      }
      return getService(name);
    },
  });
  return { sessions, calls };
}

test("0.3.0: subagents.rootOf 判定子代理，不自动整理也不调用 llm.stream", async () => {
  const root = agent("root");
  const managed = agent("child-managed", "subagent");
  const unmanaged = agent("child-unmanaged", "subagent");
  const { sessions, calls } = makeSessions((name) => (name === "subagents" ? {
    rootOf: (candidate) => {
      if (candidate === managed) return root; // 托管子代理：rootOf 返回树根，而不是自身
      if (candidate === unmanaged) throw Object.assign(new Error("not managed"), { code: "UNAUTHORIZED" });
      return candidate;
    },
  } : undefined));
  try {
    for (const current of [root, managed, unmanaged]) current.session.transcript = "已决定采用方案A。".repeat(800);
    await sessions.stop(root); await sessions.idle("root");
    assert.equal(calls.length, 1, "根 Agent 的自动整理照常");
    await sessions.stop(managed); await sessions.idle("child-managed");
    await sessions.stop(unmanaged); await sessions.idle("child-unmanaged");
    assert.equal(calls.length, 1, "subagent 不应触发自动整理（不调用 llm.stream）");
  } finally { sessions.dispose(); }
});

test("0.3.0: 没有 subagents 服务时按 session.header.origin 回落", async () => {
  const root = agent("root");
  const child = agent("child", "subagent");
  const { sessions, calls } = makeSessions(() => undefined);
  try {
    for (const current of [root, child]) current.session.transcript = "已决定采用方案A。".repeat(800);
    await sessions.stop(child); await sessions.idle("child");
    assert.equal(calls.length, 0, "origin=subagent 不触发自动整理");
    await sessions.stop(root); await sessions.idle("root");
    assert.equal(calls.length, 1, "没有 origin 的普通 Agent 仍可自动整理");
  } finally { sessions.dispose(); }
});

test("0.3.0: blockedSessions 标题优先读 sessionTitle.get(session)，再回落旧字段", async () => {
  const projected = agent("projected");
  const legacy = agent("legacy");
  legacy.session.header = { title: "旧字段标题" };
  let title = "来自标题投影";
  const { sessions } = makeSessions((name) => (name === "sessionTitle"
    ? { get: (session) => (session.id === "projected" ? { title } : undefined) }
    : undefined));
  try {
    await sessions.start(projected);
    await sessions.start(legacy);
    sessions.setSessionRecording("projected", false);
    sessions.setSessionRecording("legacy", false);
    const byId = Object.fromEntries(sessions.blockedSessions().map((row) => [row.sessionId, row.title]));
    assert.equal(byId.projected, "来自标题投影");
    assert.equal(byId.legacy, "旧字段标题");
    title = "更新后的标题";
    assert.equal(sessions.blockedSessions().find((row) => row.sessionId === "projected").title, "更新后的标题");
  } finally { sessions.dispose(); }
});

test("0.3.0: 渲染内嵌会话时 retain 带 conversation 子要素", () => {
  const source = fs.readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
  assert.match(
    source,
    /sessions\.retain\(sessionId,\s*\{\s*source:\s*"sidebarView",\s*facets:\s*\{\s*conversation:\s*true\s*\}\s*\}\)/,
    "retain 必须保留 conversation 子要素，否则内嵌会话读到空/陈旧快照",
  );
});

test("0.4.0-rc.2: package.json 声明 ^0.4.0-rc.2 且版本不低于 0.2.5", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.engines.dsh, "^0.4.0-rc.2");
  // 不锁死补丁号：每次发版都要改一次测试只会让人把它当噪声（2026-12-30 发 0.2.6 时改）。
  const [major, minor, patch] = String(manifest.version).split(".").map(Number);
  assert.ok(major > 0 || minor > 2 || (minor === 2 && patch >= 5), `版本应不低于 0.2.5，实际 ${manifest.version}`);
});
