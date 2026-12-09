/**
 * 宿主半边「装没装依赖」的回归测试。
 *
 * 它守的不是语法，而是**解析**：lib/index.js 顶层就 `import z from "@deepseek-ai/schemastery"`，
 * 所以只要包目录里没装 node_modules，这条 import 在宿主加载插件的那一刻就会抛
 * ERR_MODULE_NOT_FOUND，整个 entry 激活失败（表现为启动日志里
 * 「1 entry did not activate ... failed to import」）。
 *
 * 为什么必须单独守：`node --check`（package.json 的 check 脚本）只做语法检查，
 * 不解析裸导入，依赖缺失时它照样绿。而包是以 `link:`（目录联接）装进 profile 的，
 * pnpm 不会替被链接的目录安装它自己的依赖——所以「忘了在插件目录跑 pnpm install」
 * 是一个很容易踩、且只有真正启动 DSH 才暴露的坑。
 *
 * 用法：pnpm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";

/** 按宿主的方式加载包入口：同一个文件、同一套 Node ESM 解析规则。 */
async function importHostEntry() {
  return import("../lib/index.js");
}

test("宿主入口可以 import：裸导入 @deepseek-ai/schemastery 必须可解析", async () => {
  const entry = await importHostEntry();
  assert.equal(entry.name, "thinking-scroll");
  assert.equal(entry.SETTINGS_NAMESPACE, "thinking-scroll");
  assert.equal(typeof entry.apply, "function");
  assert.equal(typeof entry.Config, "function");
});

test("Config 是 schemastery schema，两个字段的默认值与限高范围符合行配置约定", async () => {
  const { Config } = await importHostEntry();
  const resolved = Config({});
  assert.equal(resolved.maxHeightVh.get(), 40);
  assert.equal(resolved.autoFollow.get(), true);

  // volatile 决定设置卡改完即时生效；volatile 丢失会让用户以为「改了没反应」。
  for (const key of ["maxHeightVh", "autoFollow"]) {
    const descriptor = Config.dict[key];
    assert.equal(descriptor.meta.volatile, true, `${key} 应当保持 volatile`);
  }
});
