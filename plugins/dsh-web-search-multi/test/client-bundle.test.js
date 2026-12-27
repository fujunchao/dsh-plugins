import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

test("声明并导出 DSH Web 客户端设置页", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

  assert.match(pkg.version, /^\d+\.\d+\.\d+(-[\w.]+)?$/);
  const changelog = await readFile(new URL("CHANGELOG.md", root), "utf8");
  assert.ok(changelog.includes(`## ${pkg.version} - `), "CHANGELOG.md 应包含当前版本的条目");
  assert.equal(pkg.exports["./client"].default, "./lib/client.js");
  assert.equal(pkg.dsh.client.platform, "web");
  assert.ok(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-settings"));
  // 设置页挂在 settings.section 的同时，还注册了 plugins.item 卡片入口；
  // 该槽位由插件管理页模块声明，所以必须重新注入它。
  assert.ok(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-plugin-manager"));
  assert.ok(!pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-runtime"));
});

test("客户端 bundle 在 settings.section 与 plugins.item 各注册一个入口", async () => {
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

  assert.equal(definition.id, "dsh-web-search-multi");
  const react = { createElement: (type, props) => ({ type, props }) };
  const plugin = definition.factory((id) => {
    assert.equal(id, "react");
    return react;
  });
  // DSH 0.4.0-rc.1 起关联服务键用冒号分隔；属性访问仍是 ctx.remote.credentials（见下方 fake ctx）。
  assert.deepEqual(
    [...plugin.inject],
    ["slots", "locale", "remote", "remote:credentials", "configForms"],
  );
  assert.ok(!plugin.inject.some((key) => key.includes(".")), "inject 里不应再有以点号分隔的关联服务键");

  const registrations = [];
  const scope = {
    getSnapshot: () => ({ status: "loading" }),
    subscribe: () => () => {},
    set: async () => {},
    unset: async () => {},
  };
  const credentials = { describe: async () => ({ ok: true, value: {} }) };
  const ctx = {
    effect(callback) {
      callback();
    },
    locale: {
      bind: () => (key) => key,
      register: () => () => {},
    },
    configForms: {
      get(ns) {
        assert.equal(ns, "web-search-multi");
        return scope;
      },
      whileServed(_names, mount) {
        mount();
        return () => {};
      },
    },
    remote: { credentials },
    slots: {
      inject(name, callback) {
        assert.ok(
          name === "settings.section" || name === "plugins.item",
          `unexpected slot: ${name}`,
        );
        callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };

  plugin.apply(ctx);
  const registered = registrations.find((entry) => entry.options.name === "settings.section");
  const item = registrations.find((entry) => entry.options.name === "plugins.item");
  assert.ok(registered, "应注册 settings.section 独立设置页");
  assert.ok(item, "应注册 plugins.item 内置插件配置卡片");
  assert.equal(registrations.length, 2);

  assert.equal(registered.options.name, "settings.section");
  assert.equal(registered.options.id, "web-search-multi");
  assert.equal(registered.options.order, 64);
  assert.equal(typeof registered.options.label, "function");
  assert.equal(typeof registered.options.inject, "function");
  assert.equal(typeof registered.component, "function");
  assert.equal(registered.options.inject().scope, scope);
  // The credential namespace must come from `remote.credentials`: the
  // connection handle carries no `api` member.
  assert.equal(registered.options.inject().credentials, credentials);

  assert.equal(item.options.name, "plugins.item");
  assert.equal(item.options.id, "web-search-multi");
  assert.equal(item.options.order, 64);
  assert.equal(item.options.locale, "web-search-multi.settings");
  assert.equal(typeof item.options.label, "function");
  assert.equal(item.options.label(), "navTitle");
  assert.equal(typeof item.options.inject, "function");
  assert.equal(typeof item.component, "function");
  assert.equal(item.options.inject().scope, scope);
  assert.equal(item.options.inject().credentials, credentials);
  // summary 视图只渲染一句摘要（不碰 React / scope），点开才进设置页。
  assert.equal(item.component({ view: "summary", t: (key) => key }), "summary");
  // page 视图原样转交 props，渲染的仍是 settings.section 那个设置页组件。
  const page = item.component({ view: "page", t: (key) => key, scope, credentials });
  assert.equal(page.type, registered.component);
  assert.equal(page.props.scope, scope);
  assert.equal(page.props.credentials, credentials);
});
