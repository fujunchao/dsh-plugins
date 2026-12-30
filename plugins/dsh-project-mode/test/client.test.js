import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "lib", "client.js"), "utf8");
const patch = readFileSync(join(root, "cordis.patch.yml"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** 够用的 React 空壳：client.js 顶层只取 createElement 与几个 hook。 */
function reactStub() {
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    Fragment: "Fragment",
  };
}

let cachedClient = null;

async function loadClient() {
  if (cachedClient !== null) return cachedClient;
  const entries = [];
  const previousWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(entry) { entries.push(entry); } } };
  try {
    await import(pathToFileURL(join(root, "lib", "client.js")).href);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  assert.equal(entries.length, 1);
  const entry = entries[0];
  const exportsObject = entry.factory((name) => {
    if (name === "react") return reactStub();
    throw new Error(`客户端半不该 require(${name})`);
  });
  cachedClient = { entry, exportsObject };
  return cachedClient;
}

test("行键等于 <包名>#<row id>，与 cordis.patch.yml 的 row id 一致", () => {
  const rowId = /- id:\s*(\S+)/.exec(patch)?.[1];
  assert.equal(rowId, "project-mode");
  assert.equal(pkg.name, "dsh-project-mode");
  assert.ok(client.includes('"dsh-project-mode#project-mode"'));
  assert.ok(client.includes("const ITEM_ID = \"project-mode\""));
  assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(pkg.dsh.market.category, "workflow");
});

test("客户端只声明插件页所需的模块依赖", () => {
  assert.equal(pkg.dsh.client.platform, "web");
  assert.deepEqual(pkg.dsh.client.inject, [
    "@deepseek-ai/dsh-client-locale",
    "@deepseek-ai/dsh-client-ui-plugin-manager",
  ]);
});

test("apply 动态注册：plugins.row.config 与 plugins.item 都挂到 ProjectModeCard，且 id/order/label/locale 正确", async () => {
  const { entry, exportsObject } = await loadClient();
  assert.equal(entry.id, "dsh-project-mode");
  assert.equal(exportsObject.NS, "project-mode");
  assert.equal(exportsObject.ROW_KEY, "dsh-project-mode#project-mode");
  assert.equal(exportsObject.ITEM_ID, "project-mode");
  assert.equal(exportsObject.ITEM_ORDER, 63);

  const translate = (key) => key;
  const injections = [];
  const registrations = [];
  const bindNamespaces = [];
  let registeredDictionaries = null;
  const ctx = {
    locale: {
      register(namespace, dictionaries) {
        registeredDictionaries = { namespace, dictionaries };
        return () => {};
      },
      bind(namespace) {
        bindNamespaces.push(namespace);
        return translate;
      },
    },
    slots: {
      inject(slotName, factory) {
        injections.push(slotName);
        return factory();
      },
      register(registration, component) {
        registrations.push({ registration, component });
        return () => {};
      },
    },
    effect(fn) {
      fn();
      return () => {};
    },
  };
  exportsObject.apply(ctx);

  assert.deepEqual(injections, ["plugins.row.config", "plugins.item"], "两个槽位都要注册");
  assert.equal(registrations.length, 2);
  assert.deepEqual(bindNamespaces, ["project-mode"]);

  const row = registrations.find((item) => item.registration.name === "plugins.row.config");
  assert.ok(row !== undefined);
  assert.equal(row.registration.key, "dsh-project-mode#project-mode");
  assert.equal(row.registration.locale, "project-mode");
  assert.equal(typeof row.component, "function");

  const item = registrations.find((entry) => entry.registration.name === "plugins.item");
  assert.ok(item !== undefined);
  assert.equal(item.registration.id, "project-mode", "item id 必须等于 row id");
  assert.equal(item.registration.order, 63);
  assert.equal(item.registration.locale, "project-mode");
  assert.equal(item.registration.label(), "title");
  assert.equal(item.registration.inject().t, translate);
  assert.equal(typeof item.component, "function");
  assert.equal(item.component, row.component, "两个入口复用同一个 ProjectModeCard");

  // 摘要视图只返回一行文案；页面视图渲染完整面板。
  assert.equal(item.component({ view: "summary", t: translate }), "summary");
  const page = item.component({ view: "page", t: translate });
  assert.equal(typeof page.type, "function");
  assert.equal(page.type.name, "ProjectModePanel");

  // 中英文字典键集合必须一致；界面里出现的每个 t("...") 键都必须在字典里。
  assert.equal(registeredDictionaries.namespace, "project-mode");
  const { zh, en } = registeredDictionaries.dictionaries;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), "中英文字典键集合应一致");
  const used = new Set([...client.matchAll(/\bt\("([^"]+)"\)/g)].map((match) => match[1]));
  for (const key of used) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh 字典缺少键：${key}`);
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en 字典缺少键：${key}`);
  }
  // 不允许出现空文案。
  for (const [key, value] of Object.entries(zh)) assert.ok(typeof value === "string" && value.length > 0, `zh.${key} 为空`);
  for (const [key, value] of Object.entries(en)) assert.ok(typeof value === "string" && value.length > 0, `en.${key} 为空`);
});

test("客户端调用宿主路由：state 读取 + mapping 保存（PUT），并把宿主错误文案原样抛出", async () => {
  const { exportsObject } = await loadClient();
  const calls = [];
  const responses = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift();
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      async json() {
        return next.body;
      },
    };
  };
  try {
    const { call, presetLabel, presetNameById, formatTime } = exportsObject.__test;
    const t = (key) => key;

    responses.push({ status: 200, body: { ok: true, presets: [], workspaces: [], mappings: [] } });
    const state = await call("/state", { method: "GET" });
    assert.deepEqual(state, { ok: true, presets: [], workspaces: [], mappings: [] });
    assert.equal(calls[0].url, "/project-mode/state");
    assert.equal(calls[0].options.credentials, "same-origin");

    responses.push({ status: 400, body: { ok: false, error: { code: "unknown-preset", message: "模式「ghost」不存在，请刷新后重试" } } });
    await assert.rejects(
      () => call("/mapping", { method: "PUT", body: JSON.stringify({ workspaceId: "ws-1", presetId: "ghost" }) }),
      (error) => error instanceof Error && error.message === "模式「ghost」不存在，请刷新后重试",
    );
    assert.equal(calls[1].url, "/project-mode/mapping");
    assert.equal(calls[1].options.method, "PUT");

    // 非 JSON 响应与字符串错误信封也能给出可读文案。
    responses.push({ status: 502, body: null });
    await assert.rejects(() => call("/state", { method: "GET" }), /非 JSON 响应/);

    assert.equal(presetLabel({ id: "liangshen", name: "梁神模式" }, t), "梁神模式");
    assert.equal(presetLabel({ id: "ptc", name: "ptc" }, t), "presetPtc", "内置预设按 id 取本地化名");
    assert.equal(presetLabel({ id: "standard" }, t), "presetStandard");
    assert.equal(presetLabel({ id: "custom-only" }, t), "custom-only");
    assert.equal(presetLabel(null, t), "");
    assert.equal(presetNameById("ptc", "ptc", t), "presetPtc");
    assert.equal(presetNameById("ghost", "ghost", t), "ghost");
    assert.equal(presetNameById("ghost", "", t), "ghost");
    assert.match(formatTime("2026-12-30T03:04:05.000Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.equal(formatTime("not-a-date"), "not-a-date");
    assert.equal(formatTime(""), "");
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test("样式只用自包含 CSS，不加载外部资源", () => {
  assert.ok(client.includes("dsh-project-mode"));
  assert.ok(!client.includes("http://") && !client.includes("https://"), "客户端不应引用外部 URL");
  assert.ok(!client.includes("@import"), "不应 @import 外部样式");
});
