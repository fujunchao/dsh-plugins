import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

async function loadPlugin() {
  const source = await readFile(new URL("lib/client.js", root), "utf8");
  let definition;
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value;
        },
      },
    },
  });
  assert.equal(definition.id, "dsh-image-gen");
  const plugin = definition.factory((id) => {
    assert.equal(id, "react");
    return {};
  });
  return plugin;
}

test("package.json 声明内置插件配置入口依赖与版本", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  assert.equal(pkg.version, "0.1.9");
  assert.equal(pkg.exports["./client"].default, "./lib/client.js");
  assert.equal(pkg.dsh.client.platform, "web");
  assert.ok(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-settings"));
  assert.ok(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-plugin-manager"));
  const changelog = await readFile(new URL("CHANGELOG.md", root), "utf8");
  assert.ok(changelog.includes("## 0.1.9 (2026-12-30)"));
  assert.ok(changelog.includes("## 0.1.8 (2026-12-27)"));
  assert.ok(changelog.includes("## 0.1.7 (2026-12-24)"));
});

test("客户端 bundle 同时注册 settings.section 与 plugins.item", async () => {
  const plugin = await loadPlugin();
  // DSH 0.4.0-rc.1 起关联服务键用冒号分隔；属性访问仍是 ctx.remote.credentials（见下方 fake ctx）。
  assert.deepEqual(
    [...plugin.inject],
    ["slots", "locale", "remote", "remote:credentials", "configForms"],
  );
  assert.ok(!plugin.inject.some((key) => key.includes(".")), "inject 里不应再有以点号分隔的关联服务键");

  const dictionaries = {};
  const scope = {
    getSnapshot: () => ({ status: "ready", value: {} }),
    subscribe: () => () => {},
    set: async () => true,
    unset: async () => true,
  };
  const credentials = { describe: async () => ({ ok: true, value: {} }) };
  const registrations = [];
  const injectedSlots = [];
  const ctx = {
    effect(callback) {
      callback();
    },
    locale: {
      bind(namespace) {
        return (key) => dictionaries[namespace]?.zh?.[key] ?? key;
      },
      register(namespace, dicts) {
        dictionaries[namespace] = dicts;
        return () => {};
      },
    },
    configForms: {
      get(namespace) {
        assert.equal(namespace, "image-gen");
        return scope;
      },
      whileServed(names, mount) {
        assert.deepEqual([...names], ["image-gen"]);
        mount();
        return () => {};
      },
    },
    remote: { credentials },
    slots: {
      inject(name, callback) {
        injectedSlots.push(name);
        callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };

  plugin.apply(ctx);

  const section = registrations.find((entry) => entry.options.name === "settings.section");
  const item = registrations.find((entry) => entry.options.name === "plugins.item");
  assert.ok(section, "应保留 settings.section 注册");
  assert.ok(item, "应新增 plugins.item 注册");
  assert.deepEqual([...new Set(injectedSlots)].sort(), ["plugins.item", "settings.section"]);

  // 旧入口：设置 → 图片生成
  assert.equal(section.options.id, "image-gen");
  assert.equal(section.options.order, 65);
  assert.equal(typeof section.options.label, "function");
  assert.equal(section.options.label(), "图片生成");
  assert.equal(typeof section.component, "function");
  assert.equal(section.options.inject().scope, scope);
  assert.equal(section.options.inject().credentials, credentials);

  // 新入口：插件 → 内置插件配置 → 图片生成
  assert.equal(item.options.id, "image-gen");
  assert.equal(item.options.order, 65);
  assert.equal(typeof item.options.label, "function");
  assert.equal(item.options.label(), "图片生成");
  assert.equal(item.options.locale, "image-gen.settings");
  assert.equal(typeof item.options.inject, "function");
  const injected = item.options.inject();
  assert.equal(injected.scope, scope);
  assert.equal(injected.credentials, credentials);
  assert.equal(typeof injected.t, "function");
  assert.equal(typeof item.component, "function");

  const dict = dictionaries["image-gen.settings"];
  assert.equal(typeof dict.zh.summary, "string");
  assert.ok(dict.zh.summary.length > 0);
  assert.equal(typeof dict.en.summary, "string");
  assert.ok(dict.en.summary.length > 0);

  const summary = item.component({ view: "summary", scope, credentials, t: injected.t });
  assert.equal(typeof summary, "string");
  assert.equal(summary, dict.zh.summary);
});
