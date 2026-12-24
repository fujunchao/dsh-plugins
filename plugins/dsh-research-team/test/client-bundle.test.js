import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const root = new URL('../', import.meta.url)

async function loadClient(sandbox = {}) {
  const source = await readFile(new URL('lib/client.js', root), 'utf8')
  let definition
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value
        },
      },
    },
    console,
    ...sandbox,
  })
  assert.equal(definition?.id, '@dsh-external/dsh-research-team')
  assert.equal(typeof definition.factory, 'function')
  return definition.factory((id) => {
    if (id === 'react' || id === 'react/jsx-runtime') return {}
    throw new Error(`客户端出现未声明的依赖：${id}`)
  })
}

test('package.json 声明内置插件配置入口依赖与版本', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
  assert.equal(pkg.version, '0.4.11')
  assert.equal(pkg.exports['./client'].default, './lib/client.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'))
})

test('客户端 bundle 同时注册 settings.section 与 plugins.item', async () => {
  const document = {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', remove() {} }),
    head: { append() {} },
  }
  const client = await loadClient({ document })
  assert.equal(client.default.name, '@dsh-external/dsh-research-team/client')
  assert.equal(client.default.apply, client.apply)
  assert.ok(client.default.inject.includes('slots'))

  const registrations = []
  const injectedSlots = []
  const ctx = {
    effect(callback) {
      callback()
    },
    slots: {
      inject(name, callback) {
        injectedSlots.push(name)
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  client.apply(ctx)

  assert.deepEqual([...new Set(injectedSlots)].sort(), ['plugins.item', 'settings.section'])
  const section = registrations.find((entry) => entry.options.name === 'settings.section')
  const item = registrations.find((entry) => entry.options.name === 'plugins.item')

  // 旧入口：设置 → 深度研究团队
  assert.ok(section, '旧入口 settings.section 必须保留')
  assert.equal(section.options.id, '@dsh-external/dsh-research-team')
  assert.equal(section.options.order, 63)
  assert.equal(typeof section.component, 'function')

  // 新入口：插件 → 内置插件配置 → 深度研究团队
  assert.ok(item, '应注册 plugins.item 内置插件配置卡片入口')
  assert.equal(item.options.id, '@dsh-external/dsh-research-team')
  assert.equal(item.options.order, 67)
  assert.equal(item.options.label, '深度研究团队')
  assert.equal(typeof item.component, 'function')

  const summary = item.component({ view: 'summary' })
  assert.equal(typeof summary, 'string')
  assert.ok(summary.length > 0)
  assert.match(summary, /主理人/)
})
