import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  API_KEY_FALLBACK_REF,
  TEST_API_PREFIX,
  apply,
  createTestApiHandler,
  inject,
  name,
} from "../lib/index.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const view = (value) => ({ get: () => value });

function makeConfig(overrides = {}) {
  return {
    baseURL: view(overrides.baseURL ?? "https://gw.example/v1"),
    model: view(overrides.model ?? "gpt-image-2.5"),
    apiKey: view(overrides.apiKey),
    apiKeyEnv: view(overrides.apiKeyEnv ?? "IMAGE_GEN_API_KEY"),
    size: view(overrides.size ?? "auto"),
    quality: view(overrides.quality ?? "medium"),
    outputFormat: view(overrides.outputFormat ?? "png"),
    outputDir: view(overrides.outputDir ?? "images"),
    n: view(overrides.n ?? 1),
    timeoutSeconds: view(overrides.timeoutSeconds ?? 300),
  };
}

/**
 * rc.1 工作区注册表替身：Workspace 只带 defaultEnvironmentId/sessionIds（`path` 已移除），
 * 主目录经 `environments.mainDirectory(environmentId)` 读取。
 * `workspaces` 条目用 `{ mainDirectory, sessionIds }` 描述，未给 defaultEnvironmentId 时自动分配 `env-<n>`。
 */
function makeRegistry({ workspaces, workspaceRoot }) {
  const mainDirectories = new Map();
  let list;
  if (workspaces !== undefined) {
    list = workspaces.map((workspace, index) => {
      const defaultEnvironmentId = workspace.defaultEnvironmentId ?? `env-${index + 1}`;
      if (workspace.mainDirectory !== undefined) mainDirectories.set(defaultEnvironmentId, workspace.mainDirectory);
      return { defaultEnvironmentId, sessionIds: workspace.sessionIds ?? [] };
    });
  } else {
    mainDirectories.set("env-root", workspaceRoot);
    list = [{ defaultEnvironmentId: "env-root", sessionIds: [] }];
  }
  return {
    list: () => list,
    environments: {
      mainDirectory: (environmentId) => {
        if (!mainDirectories.has(environmentId)) throw new Error(`unknown environment: ${environmentId}`);
        return mainDirectories.get(environmentId);
      },
    },
  };
}

function makeCtx({ credentials, workspaceRoot, workspaces, registry } = {}) {
  const registered = [];
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    effect: (fn) => {
      fn();
      return () => {};
    },
    inject: () => {},
    on: () => {},
    get: (serviceName) => (serviceName === "credentials" ? credentials : undefined),
    logger: { info() {} },
  };
  if (registry !== undefined) ctx.workspaceRegistry = registry;
  else if (workspaces !== undefined || workspaceRoot !== undefined) ctx.workspaceRegistry = makeRegistry({ workspaces, workspaceRoot });
  ctx.registered = registered;
  return ctx;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("module shape: cordis plugin contract", () => {
  assert.equal(name, "dsh-image-gen");
  assert.deepEqual(inject, ["tools"]);
});

test("apply registers generate_image and edit_image with consistent output schema", () => {
  const ctx = makeCtx();
  apply(ctx, makeConfig());
  assert.equal(ctx.registered.length, 2);
  const names = ctx.registered.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["edit_image", "generate_image"]);
  for (const tool of ctx.registered) {
    // defineTool 把作者面的属性级 required:true 编译成 JSON-Schema 的 required 数组。
    const schema = tool.output.schema;
    assert.equal(schema.type, "object");
    assert.equal(schema.additionalProperties, true);
    const keys = Object.keys(schema.properties);
    assert.deepEqual(schema.required.slice().sort(), keys.slice().sort(), "every output key must be required");
    const text = tool.output.render({}, { ok: true, paths: ["a.png"], model: "m", size: "1024x1024", quality: "low" });
    assert.equal(text[0].type, "text");
  }
  const generate = ctx.registered.find((entry) => entry.name === "generate_image");
  assert.deepEqual(generate.parameters.required, ["prompt"]);
  const edit = ctx.registered.find((entry) => entry.name === "edit_image");
  assert.deepEqual(edit.parameters.required, ["imagePaths", "prompt"]);
  assert.equal(edit.parameters.properties.imagePaths.items.type, "string");
});

test("generate_image without any key returns guidance mentioning both refs", async () => {
  const ctx = makeCtx();
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");
  const result = await tool.execute({ prompt: "a cat" }, { signal: undefined });
  assert.equal(result.ok, false);
  assert.match(result.error, /IMAGE_GEN_API_KEY/);
  assert.match(result.error, new RegExp(API_KEY_FALLBACK_REF));
  assert.deepEqual(result.paths, []);
});

test("generate_image happy path writes files under the workspace output dir", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const requested = JSON.parse(init.body).n ?? 1;
    return jsonResponse({
      data: Array.from({ length: requested }, () => ({ b64_json: PNG_1X1.toString("base64") })),
      usage: { total_tokens: 42 },
    });
  };
  try {
    const result = await tool.execute(
      { prompt: "城市夜景 skyline", n: 2, size: "1024x1024", quality: "low" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(result.paths.length, 2);
    for (const file of result.paths) {
      assert.ok(existsSync(file), `${file} should exist`);
      assert.ok(path.isAbsolute(file));
    }
    assert.match(path.basename(result.paths[0]), /^城市夜景-skyline-\d{8}-\d{6}-1\.png$/);
    assert.match(result.usage, /42/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-gw");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.size, "1024x1024");
    assert.equal(body.quality, "low");
    assert.equal(body.n, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workspace root prefers the workspace whose sessionIds contains the calling session", async () => {
  const own = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-own-"));
  const other = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-other-"));
  const last = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-last-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaces: [
      { mainDirectory: other, sessionIds: ["another-session"] },
      { mainDirectory: own, sessionIds: ["session-1"] },
      { mainDirectory: last, sessionIds: ["yet-another-session"] },
    ],
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: other } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.dirname(result.paths[0]), path.join(own, "images"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workspace root reads the main directory of the matched workspace's default environment", async () => {
  const own = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-own-"));
  const last = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-last-"));
  const requested = [];
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    registry: {
      list: () => [
        { defaultEnvironmentId: "env-own", sessionIds: ["session-1"] },
        { defaultEnvironmentId: "env-last", sessionIds: ["another-session"] },
      ],
      environments: {
        mainDirectory: (environmentId) => {
          requested.push(environmentId);
          if (environmentId === "env-own") return own;
          if (environmentId === "env-last") return last;
          throw new Error(`unknown environment: ${environmentId}`);
        },
      },
    },
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: last } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.dirname(result.paths[0]), path.join(own, "images"));
    assert.deepEqual(requested, ["env-own"], "只查询命中工作区自己的默认环境");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workspace root falls back to the last workspace's main directory when no workspace owns the session", async () => {
  const other = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-other-"));
  const last = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-last-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaces: [
      { mainDirectory: other, sessionIds: ["another-session"] },
      { mainDirectory: last, sessionIds: ["yet-another-session"] },
    ],
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: other } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.dirname(result.paths[0]), path.join(last, "images"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workspace root falls back to the session header cwd when workspace environments cannot be resolved", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-cwd-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    registry: {
      list: () => [{ defaultEnvironmentId: "env-missing", sessionIds: ["session-1"] }],
      environments: {
        mainDirectory: () => {
          throw new Error("environment unknown");
        },
      },
    },
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.dirname(result.paths[0]), path.join(cwd, "images"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("workspace root falls back to the session header cwd when no workspace registry exists", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-cwd-"));
  const ctx = makeCtx({ credentials: { resolve: async () => ({ value: "sk-gw" }) } });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.dirname(result.paths[0]), path.join(cwd, "images"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("edit_image resolves relative inputs and rejects missing files", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  writeFileSync(path.join(workspace, "input.png"), PNG_1X1);
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "edit_image");

  const missing = await tool.execute(
    { imagePaths: ["nope.png"], prompt: "repaint" },
    { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
  );
  assert.equal(missing.ok, false);
  assert.match(missing.error, /nope\.png/);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  try {
    const result = await tool.execute(
      { imagePaths: ["input.png"], prompt: "repaint" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.ok(existsSync(result.paths[0]));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("generate_image and edit_image each send the configured model", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  writeFileSync(path.join(workspace, "input.png"), PNG_1X1);
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  // 事故回归：model 只存在于 Config/eff 里，从未写进 request，于是
  // /images/generations 的 JSON 丢字段、/images/edits 的 multipart 发 "undefined"。
  apply(ctx, makeConfig({ model: "gpt-image-2.6" }));
  const generate = ctx.registered.find((entry) => entry.name === "generate_image");
  const edit = ctx.registered.find((entry) => entry.name === "edit_image");

  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (init.body instanceof FormData) {
      seen.push({ url: String(url), model: init.body.get("model") });
    } else {
      seen.push({ url: String(url), model: JSON.parse(init.body).model });
    }
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const generated = await generate.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(generated.ok, true, generated.error);
    const edited = await edit.execute(
      { imagePaths: ["input.png"], prompt: "repaint" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(edited.ok, true, edited.error);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(seen.length, 2);
  assert.equal(seen[0].url, "https://gw.example/v1/images/generations");
  assert.equal(seen[0].model, "gpt-image-2.6");
  assert.equal(seen[1].url, "https://gw.example/v1/images/edits");
  assert.equal(seen[1].model, "gpt-image-2.6");
});

test("background rejected by the endpoint keeps the transparency intent via the prompt", async () => {
  // 事故回归：chatgpt2api 的网页 Image 2.6 通道对 background 参数回
  // 400 unsupported_parameter。但该通道**确实能出真透明图**（实测 RGBA PNG，
  // alpha=0 占 88%），只是靠提示词而非参数。所以降级不能干丢——那样用户只传
  // background=transparent 就会拿到一张不透明图，能力白白丢掉。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if ("background" in body) {
      return jsonResponse({
        error: { message: "网页 Image 2.6 尚不支持原生参数 background", param: "background", code: "unsupported_parameter" },
      }, 400);
    }
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const result = await tool.execute(
      { prompt: "一只橘猫", background: "transparent" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(result.paths.length, 1);
    assert.ok(existsSync(result.paths[0]));
    // 必须说清「参数被拒，但透明要求已改写进提示词」，而不是谎称按不透明出图。
    assert.match(result.detail, /background/);
    assert.match(result.detail, /提示词/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 第一次带 background 被拒 → 第二次剥掉参数且提示词补上透明意图。
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].background, "transparent");
  assert.equal(bodies[1].background, undefined);
  assert.match(bodies[1].prompt, /透明背景/);
  assert.match(bodies[1].prompt, /一只橘猫/, "原提示词必须保留");
});

test("an existing transparency intent in the prompt is not duplicated", async () => {
  // 用户自己已经写了「透明背景」就别再堆一遍，重复指令会带偏模型。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if ("background" in body) {
      return jsonResponse({
        error: { message: "unsupported", param: "background", code: "unsupported_parameter" },
      }, 400);
    }
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const prompt = "一只橘猫，透明背景，只保留主体";
    const result = await tool.execute(
      { prompt, background: "transparent" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].prompt, "一只橘猫，透明背景，只保留主体", "已有透明意图时提示词不该被改动");
});

test("background=opaque rejected by the endpoint does not touch the prompt", async () => {
  // 只有 transparent 需要改写提示词；opaque 被拒时干丢即可。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if ("background" in body) {
      return jsonResponse({
        error: { message: "unsupported", param: "background", code: "unsupported_parameter" },
      }, 400);
    }
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const result = await tool.execute(
      { prompt: "一只橘猫", background: "opaque" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(bodies[1].prompt, "一只橘猫");
});

test("output_format rejected by the endpoint falls back and names the file by real bytes", async () => {
  // 同一个洞的第二面：设置卡选了 webp，端点拒 → 自动省略并出 PNG，
  // 文件必须叫 .png（内容是什么就叫什么），绝不能是 .webp。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig({ outputFormat: "webp" }));
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if ("output_format" in body) {
      return jsonResponse({
        error: { message: "网页 Image 2.6 只输出 PNG", param: "output_format", code: "unsupported_parameter" },
      }, 400);
    }
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const result = await tool.execute(
      { prompt: "a cat" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(path.extname(result.paths[0]), ".png", "文件后缀必须跟随真实字节");
    assert.match(result.detail, /output_format/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(bodies.length, 2);
});

test("each droppable parameter is dropped at most once, so a hard failure still fails", async () => {
  // 防乒乓：端点对剥掉参数后的请求仍报错时，必须放弃而不是无限重试。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({
      error: { message: "still unsupported", param: "background", code: "unsupported_parameter" },
    }, 400);
  };
  try {
    const result = await tool.execute(
      { prompt: "a cat", background: "transparent" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /still unsupported/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  // 原始 1 次 + 剥掉 background 后重试 1 次 = 2 次，到此为止。
  assert.equal(calls, 2);
});

test("a 5xx error is never retried with dropped params", async () => {
  // 5xx 可能已经在上游出过图，重试会重复扣费——绝不当成「参数不支持」处理。
  const workspace = mkdtempSync(path.join(tmpdir(), "dsh-image-gen-ws-"));
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
    workspaceRoot: workspace,
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({
      error: { message: "upstream exploded", param: "background", code: "unsupported_parameter" },
    }, 500);
  };
  try {
    const result = await tool.execute(
      { prompt: "a cat", background: "transparent" },
      { signal: new AbortController().signal, agent: { session: { id: "session-1", header: { cwd: workspace } } } },
    );
    assert.equal(result.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 1, "5xx 必须一次就停");
});

test("pre-aborted signal short-circuits with an interrupted error", async () => {
  const ctx = makeCtx({
    credentials: { resolve: async () => ({ value: "sk-gw" }) },
  });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");
  const result = await tool.execute({ prompt: "a cat" }, { signal: AbortSignal.abort() });
  assert.equal(result.ok, false);
  assert.match(result.error, /中断/);
});

test("invalid size returns INVALID_INPUT text, not a thrown error", async () => {
  const ctx = makeCtx({ credentials: { resolve: async () => ({ value: "sk-gw" }) } });
  apply(ctx, makeConfig());
  const tool = ctx.registered.find((entry) => entry.name === "generate_image");
  const result = await tool.execute({ prompt: "a cat", size: "wide" }, { signal: new AbortController().signal });
  assert.equal(result.ok, false);
  assert.match(result.error, /size/);
});

test("POST /test sends the configured model to the endpoint", async () => {
  const handler = createTestApiHandler(
    () => plainOptions,
    async () => ({ apiKey: "sk-secret-value", source: "OPENAI_API_KEY" }),
  );
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return jsonResponse({ data: [{ b64_json: PNG_1X1.toString("base64") }] });
  };
  try {
    const res = mockRes();
    await handler(
      { method: "POST", url: `${TEST_API_PREFIX}/test`, socket: { remoteAddress: "127.0.0.1" } },
      res,
    );
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, true, payload.error);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(sent.url, "https://gw.example/v1/images/generations");
  assert.equal(sent.body.model, "gpt-image-2.5");
});

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: "",
    writeHead(status, headers) {
      this.status = status;
      Object.assign(this.headers, headers);
    },
    end(body) {
      this.body = body;
    },
  };
}

const plainOptions = {
  baseURL: "https://gw.example/v1",
  model: "gpt-image-2.5",
  apiKey: undefined,
  apiKeyEnv: "IMAGE_GEN_API_KEY",
  size: "auto",
  quality: "medium",
  outputFormat: "png",
  outputDir: "images",
  n: 1,
  timeoutSeconds: 300,
};

test("GET /check reports config without leaking the key value", async () => {
  const handler = createTestApiHandler(
    () => plainOptions,
    async () => ({ apiKey: "sk-secret-value", source: "OPENAI_API_KEY" }),
  );
  const res = mockRes();
  await handler(
    { method: "GET", url: `${TEST_API_PREFIX}/check`, socket: { remoteAddress: "127.0.0.1" } },
    res,
  );
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.value.apiKeyConfigured, true);
  assert.equal(payload.value.apiKeySource, "OPENAI_API_KEY");
  assert.equal(payload.value.endpointHost, "gw.example");
  assert.ok(!res.body.includes("sk-secret-value"));
});

test("GET /check refuses non-loopback and unknown routes", async () => {
  const handler = createTestApiHandler(() => plainOptions, async () => ({ apiKey: undefined, source: undefined }));
  const far = mockRes();
  await handler({ method: "GET", url: `${TEST_API_PREFIX}/check`, socket: { remoteAddress: "10.0.0.5" } }, far);
  assert.equal(far.status, 403);

  const unknown = mockRes();
  await handler({ method: "GET", url: `${TEST_API_PREFIX}/other`, socket: { remoteAddress: "127.0.0.1" } }, unknown);
  assert.equal(unknown.status, 404);
});

test("POST /test without a key reports a friendly error", async () => {
  const handler = createTestApiHandler(() => plainOptions, async () => ({ apiKey: undefined, source: undefined }));
  const res = mockRes();
  await handler(
    { method: "POST", url: `${TEST_API_PREFIX}/test`, socket: { remoteAddress: "::1" } },
    res,
  );
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.match(payload.error, /未配置/);
});
