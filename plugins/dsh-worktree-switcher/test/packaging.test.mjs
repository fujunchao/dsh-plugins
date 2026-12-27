/** 打包与展示元数据自检：清单导出的目标真实存在、图标合规、描述齐全、引擎范围正确。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => readFile(path.join(root, relative), 'utf8')
const exists = async (relative) => {
  try {
    await stat(path.join(root, relative))
    return true
  } catch {
    return false
  }
}

test('package.json：bundle、client、exports、engines 与文件清单一致', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.name, 'dsh-worktree-switcher')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(Array.isArray(pkg.dsh.client.inject) && pkg.dsh.client.inject.length > 0)

  for (const [key, value] of Object.entries(pkg.exports)) {
    if (key === './package.json') continue
    const target = typeof value === 'string' ? value : value.default
    assert.ok(target, `export ${key} has no default target`)
    if (key.includes('*')) {
      assert.equal(await exists(target.replace('*', 'zh')), true, `export ${key} → ${target}`)
    } else {
      assert.equal(await exists(target), true, `export ${key} → ${target}`)
    }
  }
  for (const entry of pkg.files) {
    assert.equal(await exists(entry.replace('/*', '')), true, `files entry missing: ${entry}`)
  }
  assert.equal(pkg.dependencies, undefined, '本插件无第三方运行时依赖')
  const peerNames = Object.keys(pkg.peerDependencies || {})
  assert.equal(peerNames.some((name) => name.startsWith('@deepseek-ai/dsh-client-')), false)
})

test('cordis.patch.yml：插入的行 id 与 name 正确', async () => {
  const patch = await read('cordis.patch.yml')
  assert.match(patch, /- insert:/)
  assert.match(patch, /id:\s*worktree-switcher/)
  assert.match(patch, /name:\s*'dsh-worktree-switcher'/)
})

test('locale/zh.json 与 en.json：标题、描述齐全且不是模板占位', async () => {
  const zh = JSON.parse(await read('locale/zh.json'))
  const en = JSON.parse(await read('locale/en.json'))
  for (const [locale, doc] of [['zh', zh], ['en', en]]) {
    assert.equal(typeof doc.meta.title, 'string', locale)
    assert.equal(typeof doc.meta.description, 'string', locale)
    assert.ok(doc.meta.title.trim().length >= 2, locale)
    assert.ok(doc.meta.description.trim().length >= 12, locale)
    assert.equal(/lorem|todo|placeholder|my plugin/i.test(doc.meta.title + doc.meta.description), false, locale)
  }
  assert.notEqual(zh.meta.title, en.meta.title)
})

test('icon.svg：自包含、36×36、无脚本/外链/文字，体积合规', async () => {
  const icon = await read('icon.svg')
  const info = await stat(path.join(root, 'icon.svg'))
  assert.ok(info.size > 0 && info.size <= 256 * 1024)
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  for (const forbidden of [/<script/i, /<style/i, /<image/i, /<foreignObject/i, /<text/i, /\son[a-z]+\s*=/i, /href=/i, /url\((?!#)/i]) {
    assert.equal(forbidden.test(icon), false, String(forbidden))
  }
  assert.match(icon, /aria-label="Worktree switcher"/)
})

test('README 说明了入口、行为与限制', async () => {
  const readme = await read('README.md')
  for (const needle of ['工作树切换器', 'conversation.hero.options', 'worktree-ui.option', 'git worktree', '已知限制', 'npm test']) {
    assert.ok(readme.includes(needle), `README 缺少：${needle}`)
  }
  assert.equal(readme.includes('forge-panel.worktree'), false, 'README 不应再写旧版遮罩 id')
})
