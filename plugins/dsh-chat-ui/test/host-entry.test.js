/**
 * 宿主半的回归测试：合并后的 Config 与投影接线。
 *
 * 守两件事：
 *   1. 裸导入 @deepseek-ai/schemastery 必须可解析（link: 安装时忘装依赖会在这里红）；
 *   2. Config 合并了三组字段（引用 / 滚动 / 统计），默认值、范围与 volatile 不变；
 *      行配置给的 maxHeightVh: 20 必须压过默认值 40。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

async function importHostEntry() {
  return import('../lib/index.js')
}

test('宿主入口可以 import：裸导入 @deepseek-ai/schemastery 必须可解析', async () => {
  const entry = await importHostEntry()
  assert.equal(entry.name, 'chat-ui')
  assert.equal(entry.SETTINGS_NAMESPACE, 'chat-ui')
  assert.equal(typeof entry.apply, 'function')
  assert.equal(typeof entry.Config, 'function')
  assert.deepEqual([...entry.inject], ['sessionProjections'])
})

test('Config 合并三组字段：默认值与 volatile 符合行配置约定', async () => {
  const { Config } = await importHostEntry()
  const resolved = Config({})
  assert.equal(resolved.maxHeightVh.get(), 40)
  assert.equal(resolved.autoFollow.get(), true)
  assert.equal(resolved.maxChars.get(), 4000)
  assert.equal(resolved.includeOrigin.get(), true)
  assert.equal(resolved.probeUrl.get(), '')
  assert.equal(resolved.showModel.get(), true)
  assert.equal(resolved.showEffort.get(), true)
  assert.equal(resolved.showSpeed.get(), true)
  assert.equal(resolved.showDuration.get(), true)
  assert.equal(resolved.showTokens.get(), true)
  assert.equal(resolved.showCache.get(), true)
  assert.equal(resolved.showCost.get(), true)
  assert.equal(resolved.costDecimals.get(), 4)
  assert.equal(resolved.currency.get(), '$')
  assert.deepEqual(resolved.prices.get()['deepseek-v4.1-flash-sg'], { input: 0.15, cacheRead: 0.003, output: 0.6 })

  for (const key of [
    'maxHeightVh', 'autoFollow', 'maxChars', 'includeOrigin', 'probeUrl',
    'prices', 'showModel', 'showEffort', 'showSpeed', 'showDuration', 'showTokens', 'showCache', 'showCost',
    'costDecimals', 'currency',
  ]) {
    assert.equal(Config.dict[key].meta.volatile, true, `${key} 应当保持 volatile`)
  }
})

test('行配置覆盖：maxHeightVh: 20 生效，其余字段回落到默认值', async () => {
  const { Config } = await importHostEntry()
  const resolved = Config({ maxHeightVh: 20, autoFollow: true })
  assert.equal(resolved.maxHeightVh.get(), 20)
  assert.equal(resolved.autoFollow.get(), true)
  assert.equal(resolved.maxChars.get(), 4000)
  assert.equal(resolved.includeOrigin.get(), true)
  assert.equal(resolved.showCost.get(), true)
  assert.deepEqual(resolved.prices.get()['deepseek-v4.1-flash-sg'], { input: 0.15, cacheRead: 0.003, output: 0.6 })
})
