import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { apply, resolveCallerCwd } from "../lib/index.js";
import { makeTree } from "./support/fixture.js";

const rel = (...parts) => path.join(...parts);

/**
 * 造一个只记录注册动作的假 Cordis 上下文。
 * @param {{workingDirectory?: any}} [options] 可注入的 workingDirectory 服务。
 * @returns {any} 假上下文与注册表。
 */
function createPluginContext(options = {}) {
  const tools = new Map();
  const sections = [];
  const ctx = {
    tools: { register: (definition) => tools.set(definition.name, definition) },
    systemPrompt: {
      section: (section) => {
        sections.push(section);
        return () => {};
      },
      getSectionOrder: () => 10,
    },
    get: (name) => (name === "workingDirectory" ? options.workingDirectory : undefined),
  };
  return { ctx, tools, sections };
}

test("apply 注册 find_files 与一段模型指引", () => {
  const { ctx, tools, sections } = createPluginContext();
  apply(ctx, {});
  assert.deepEqual([...tools.keys()], ["find_files"]);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, "tool:fast-search");
  assert.equal(sections[0].order, 11);
  assert.ok(sections[0].text.includes("find_files"), sections[0].text);
  assert.ok(sections[0].text.includes("Get-ChildItem"), sections[0].text);
});

test("工具 schema：对象根且封闭，maxResults 上限来自配置，注册形态正确", () => {
  const { ctx, tools } = createPluginContext();
  apply(ctx, { maxResults: 42, timeoutMs: 15000 });
  const tool = tools.get("find_files");
  assert.equal(tool.parameters.type, "object");
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, []);
  assert.equal(tool.parameters.properties.maxResults.maximum, 42);
  assert.equal(tool.parameters.properties.maxResults.minimum, 1);
  assert.ok(/clamped/i.test(tool.parameters.properties.maxResults.description));
  assert.equal(typeof tool.execute, "function");
  assert.equal(tool.timeoutMs, 20000);
  assert.equal(typeof tool.isConcurrencySafe, "function");
  assert.equal(tool.isConcurrencySafe({}), true);
  assert.deepEqual(tool.output.render(undefined, "x"), [{ type: "text", text: "x" }]);
  assert.ok(tool.description.includes("Get-ChildItem"), tool.description);
  assert.ok(tool.description.includes("modifiedAfter"), tool.description);
  for (const name of ["path", "paths", "include", "exclude", "useDefaultExcludes", "modifiedAfter", "modifiedBefore", "minSize", "maxSize", "pathPattern", "pattern", "literal", "ignoreCase", "maxResults"]) {
    assert.ok(tool.parameters.properties[name] !== undefined, `missing parameter ${name}`);
  }
});

test("端到端：默认路径取会话工作目录，输出含相对路径与过滤条件", async () => {
  const root = makeTree({
    "notes/a.md": { content: "不好用 的体验", mtime: new Date(2026, 11, 28).getTime() },
    "src/c.json": { content: "{\"k\":\"不好用\"}", mtime: new Date(2026, 11, 29).getTime() },
    "old/b.md": { content: "不好用", mtime: new Date(2026, 11, 20).getTime() },
    "node_modules/x/a.md": { content: "不好用", mtime: new Date(2026, 11, 29).getTime() },
  });
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const exec = { agent: { session: { header: { cwd: root } } } };
  const output = await tools.get("find_files").execute(
    { include: ["*.md", "*.json"], modifiedAfter: "2026-12-27" },
    exec,
  );
  assert.ok(output.includes(rel("src", "c.json")), output);
  assert.ok(output.includes(rel("notes", "a.md")), output);
  assert.ok(!output.includes(rel("old", "b.md")), output);
  assert.ok(!output.includes(rel("node_modules", "x", "a.md")), output);
  assert.ok(output.includes("modifiedAfter=2026-12-27"), output);

  const withPattern = await tools.get("find_files").execute(
    { include: ["*.md", "*.json"], modifiedAfter: "2026-12-27", pattern: "不好用" },
    exec,
  );
  assert.ok(withPattern.includes("matching line(s)"), withPattern);
  assert.ok(withPattern.includes("L1: "), withPattern);
});

test("端到端：新过滤参数（minSize/pathPattern/useDefaultExcludes/paths）经注册工具可用", async () => {
  const root = makeTree({
    "src/big.ts": { content: "x".repeat(3000), mtime: new Date(2026, 11, 29).getTime() },
    "src/small.ts": { content: "x", mtime: new Date(2026, 11, 29).getTime() },
    "node_modules/pkg/a.ts": { content: "x".repeat(3000), mtime: new Date(2026, 11, 29).getTime() },
    "docs/c.md": { content: "x".repeat(3000), mtime: new Date(2026, 11, 29).getTime() },
  });
  const other = makeTree({ "extra/d.ts": { content: "x".repeat(3000), mtime: new Date(2026, 11, 29).getTime() } });
  const { ctx, tools } = createPluginContext();
  apply(ctx, {});
  const exec = { agent: { session: { header: { cwd: root } } } };

  const sized = await tools.get("find_files").execute({ include: ["*.ts"], minSize: "1kb", pathPattern: "^src/", useDefaultExcludes: false }, exec);
  assert.ok(sized.includes(rel("src", "big.ts")), sized);
  assert.ok(!sized.includes(rel("src", "small.ts")), sized);
  assert.ok(!sized.includes(rel("node_modules", "pkg", "a.ts")), sized);

  const multi = await tools.get("find_files").execute({ path: ".", paths: [other], include: ["*.ts", "*.md"], modifiedAfter: "2026-12-28" }, exec);
  assert.ok(multi.includes(path.join(other, "extra", "d.ts")), multi);
  assert.ok(multi.includes(rel("docs", "c.md")), multi);
  assert.ok(multi.includes("Search roots: "), multi);

  // 只给 paths 时不额外带上 cwd
  const onlyOther = await tools.get("find_files").execute({ paths: [other], include: ["*.ts"], modifiedAfter: "2026-12-28" }, exec);
  assert.ok(onlyOther.includes("Search root: " + other), onlyOther);
  assert.ok(!onlyOther.includes(rel("src", "big.ts")), onlyOther);
});

test("workingDirectory 服务优先于会话头里的 cwd", async () => {
  const headerRoot = makeTree({ "from-header.md": "x" });
  const serviceRoot = makeTree({ "from-service.md": "x" });
  const { ctx, tools } = createPluginContext({ workingDirectory: { get: () => serviceRoot } });
  apply(ctx, {});
  const exec = { agent: { session: { header: { cwd: headerRoot } } } };
  const output = await tools.get("find_files").execute({}, exec);
  assert.ok(output.includes("from-service.md"), output);
  assert.ok(!output.includes("from-header.md"), output);

  // 服务缺省时退回会话头 cwd
  const { ctx: ctx2, tools: tools2 } = createPluginContext();
  apply(ctx2, {});
  const output2 = await tools2.get("find_files").execute({}, exec);
  assert.ok(output2.includes("from-header.md"), output2);
});

test("resolveCallerCwd 逐级回退", () => {
  assert.equal(resolveCallerCwd({ get: () => undefined }, { agent: { session: { header: { cwd: "D:\\work\\a" } } } }), "D:\\work\\a");
  assert.equal(resolveCallerCwd({ get: () => undefined }, {}), process.cwd());
  assert.equal(
    resolveCallerCwd({ get: () => ({ get: () => "D:\\work\\svc" }) }, { agent: { session: { header: { cwd: "D:\\work\\a" } } } }),
    "D:\\work\\svc",
  );
});
