import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "lib", "client.js"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("客户端同时挂在插件页的行配置入口与「内置插件配置」卡片位，而不是设置页 tab", () => {
  assert.ok(client.includes('name: "plugins.row.config"'), "应保留 plugins.row.config");
  assert.ok(client.includes('key: ROW_KEY') || client.includes("dsh-clean-route#clean-route"));
  assert.ok(!client.includes('"settings.plugins.tab"'), "设置页 tab 应已移除");
  assert.ok(client.includes('name: "plugins.item"'), "应额外注册 plugins.item（内置插件配置卡片）");
  assert.ok(client.includes('id: "clean-route"'), "item id 必须等于 row id（rowIcons 按 id 取图标）");
  assert.ok(client.includes("order: 61"), "item order 应为 61");
});

test("行键等于 <包名>#<row id>，与 cordis.patch.yml 的 row id 一致", () => {
  const patch = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "cordis.patch.yml"), "utf8");
  const rowId = /- id:\s*(\S+)/.exec(patch)?.[1];
  assert.equal(rowId, "clean-route");
  assert.equal(pkg.name, "dsh-clean-route");
  assert.ok(client.includes(pkg.name + "#" + rowId));
});

test("卡片同时支持 summary 与 page 两种视图", () => {
  assert.ok(client.includes('props.view === "summary"'), "应处理摘要视图");
  assert.ok(client.includes("CleanRoutePanel"), "page 视图应渲染完整面板");
});

test("客户端只声明插件页所需的模块依赖", () => {
  assert.deepEqual(pkg.dsh.client.inject, [
    "@deepseek-ai/dsh-client-locale",
    "@deepseek-ai/dsh-client-ui-plugin-manager",
    "@deepseek-ai/dsh-api-remotes",
  ]);
  assert.equal(pkg.dsh.client.platform, "web");
});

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

test("apply 动态注册：row.config 保留，plugins.item 的 id/order/label/locale/inject 正确且复用 CleanRouteCard", async () => {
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
  assert.equal(entry.id, "dsh-clean-route");

  const exportsObject = entry.factory((name) => {
    if (name === "react") return reactStub();
    throw new Error(`客户端半不该 require(${name})`);
  });

  const translate = (key) => key;
  const injections = [];
  const registrations = [];
  const bindNamespaces = [];
  const ctx = {
    locale: {
      register() { return () => {}; },
      bind(namespace) { bindNamespaces.push(namespace); return translate; },
    },
    slots: {
      inject(slotName, factory) { injections.push(slotName); return factory(); },
      register(registration, component) { registrations.push({ registration, component }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
  };
  exportsObject.apply(ctx);

  assert.deepEqual(injections, ["plugins.row.config", "plugins.item"], "两个槽位都要注册");
  assert.equal(registrations.length, 2);
  assert.deepEqual(bindNamespaces, ["clean-route"]);

  const row = registrations.find((item) => item.registration.name === "plugins.row.config");
  assert.ok(row !== undefined, "应保留 plugins.row.config 注册");
  assert.equal(row.registration.key, "dsh-clean-route#clean-route");
  assert.equal(row.registration.locale, "clean-route");
  assert.equal(typeof row.component, "function");

  const item = registrations.find((entry) => entry.registration.name === "plugins.item");
  assert.ok(item !== undefined, "应额外注册 plugins.item");
  assert.equal(item.registration.id, "clean-route", "item id 必须等于 row id");
  assert.equal(item.registration.order, 61);
  assert.equal(item.registration.locale, "clean-route");
  assert.equal(item.registration.label(), "title", "label 走 t(\"title\")");
  assert.equal(item.registration.inject().t, translate, "inject 要把 t 传给卡片");
  assert.equal(typeof item.component, "function");
  assert.equal(item.component, row.component, "两个入口复用同一个 CleanRouteCard");

  // 同一个卡片在卡片位上的两种视图：summary 返回摘要文案，page 渲染完整面板组件。
  assert.equal(item.component({ view: "summary", t: translate }), "summary");
  const page = item.component({ view: "page", t: translate });
  assert.equal(typeof page.type, "function");
  assert.equal(page.type.name, "CleanRoutePanel");
});
