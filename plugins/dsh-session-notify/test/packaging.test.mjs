// Packaging contract for the bundle: the row this package inserts must stay inside the Config schema
// that lib/index.js declares, every display asset the market card reads must keep its shape, and the
// two Windows constraints that were learned the hard way must not be undone by a refactor.
// Zero dependencies on purpose — it runs before `pnpm install` in a fresh checkout.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const packageDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(packageDirectory, relative), 'utf8')
const manifest = JSON.parse(read('package.json'))
const hostSource = read('lib/index.js')
const clientSource = read('lib/client.js')
const patchText = read('cordis.patch.yml')

/**
 * Strict reader for the one-row patch this bundle ships. Deliberately narrow: if the file is
 * reformatted beyond this shape the test fails loudly instead of silently skipping the checks.
 */
function readRows(text) {
  const rows = []
  let row
  let inConfig = false
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trimEnd()
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const start = /^ *-[ ]+id:[ ]*(\S+)$/u.exec(line)
    if (start !== null) {
      row = { id: start[1], name: undefined, config: {} }
      rows.push(row)
      inConfig = false
      continue
    }
    if (row === undefined) continue
    const name = /^ {6}name:[ ]*'?([^']*?)'?$/u.exec(line)
    if (name !== null) {
      row.name = name[1]
      inConfig = false
      continue
    }
    if (/^ {6}config:[ ]*$/u.test(line)) {
      inConfig = true
      continue
    }
    if (inConfig) {
      const entry = /^ {8}([A-Za-z_][\w]*):[ ]*(.+)$/u.exec(line)
      assert.notEqual(entry, null, `unparsed config line in cordis.patch.yml: ${JSON.stringify(line)}`)
      row.config[entry[1]] = entry[2].trim()
    }
  }
  return rows
}

const rows = readRows(patchText)

test('the patch inserts exactly one row and names this package', () => {
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'session-notify')
  assert.equal(rows[0].name, manifest.name)
})

test('every row config value is a boolean the Config schema declares', () => {
  const declared = new Set([...hostSource.matchAll(/^ {2}([A-Za-z_][\w]*): z\./gmu)].map((match) => match[1]))
  assert.ok(declared.size > 0, 'Config schema fields must be parseable from lib/index.js')
  for (const [key, value] of Object.entries(rows[0].config)) {
    assert.ok(declared.has(key), `${key} is not in the Config schema`)
    assert.match(value, /^(?:true|false)$/u, `${key} must be a boolean literal`)
    const field = new RegExp(`^ {2}${key}: (.+)$`, 'mu').exec(hostSource)?.[1] ?? ''
    assert.match(field, /z\.boolean\(\)/u, `${key} must be declared as z.boolean()`)
  }
  assert.equal(Object.keys(rows[0].config).length, declared.size, 'the row must set every schema field')
})

test('the manifest declares the bundle patch and everything a market card reads', () => {
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh?.market?.category, 'ui')
  assert.ok(typeof manifest.dsh?.market?.order === 'number')
  assert.ok(typeof manifest.engines?.dsh === 'string')
  for (const required of ['lib', 'locale', 'icon.svg', 'cordis.patch.yml']) {
    assert.ok(manifest.files?.includes(required), `files must list ${required}`)
  }
  assert.ok(manifest.exports?.['./locale/*.json'] !== undefined)
  assert.ok(manifest.exports?.['./icon'] !== undefined)
})

test('locale/en.json and locale/zh.json carry a title and a description within the card limits', () => {
  for (const language of ['en', 'zh']) {
    const meta = JSON.parse(read(`locale/${language}.json`)).meta
    assert.ok(meta?.title?.trim() !== '', `${language} title is required`)
    assert.ok(meta?.description?.trim() !== '', `${language} description is required`)
    assert.ok(meta.title.length <= 60, `${language} title is longer than 60 characters`)
    assert.ok(meta.description.length <= 140, `${language} description is longer than 140 characters`)
  }
})

test('icon.svg is a self-contained 32x32 drawing', () => {
  const icon = read('icon.svg')
  assert.ok(fs.statSync(path.join(packageDirectory, 'icon.svg')).size < 256 * 1024)
  assert.match(icon, /viewBox="0 0 32 32"/u)
  assert.match(icon, /width="32"/u)
  assert.match(icon, /height="32"/u)
  assert.doesNotMatch(icon, /<script|<style|<image|foreignObject|onload=/u)
})

// Windows drops a toast whose tag is too long, without any error: the notification is created,
// `onshow` never fires and nothing appears. Session ids are 36 characters, so the tag has to be a
// short hash — 10 characters at most (`sn-` plus a base36 uint32).
test('notification tags are short hashes, never the raw session id', () => {
  assert.match(clientSource, /return `sn-\$\{hash\.toString\(36\)\}`/u, 'tagOf must hash the session id')
  assert.doesNotMatch(clientSource, /session-notify-\$\{sessionId\}/u, 'the tag must not embed the raw session id')
  assert.ok('sn-'.length + Math.ceil(Math.log(2 ** 32) / Math.log(36)) <= 48, 'the longest tag stays under the Windows limit')
})

// 宿主 toast 不可用时退回浏览器通知；这条回退仍要保留 requireInteraction 的旧约束。
test('browser notification fallback stays interactive', () => {
  assert.match(clientSource, /new Notification\(title, \{ body, tag, requireInteraction: true \}\)/u)
})

// Windows 下 Web Notification 的 onclick 收不到真实点击。主路径必须由宿主半生成带 launch 的
// toast，点击后通过协议写待跳转会话并拉起窗口，渲染进程再消费它切会话。
test('host toast carries a protocol launch and the click handoff is wired end to end', () => {
  const hostToastScript = read('lib/toast.ps1')
  const clickScript = read('lib/notify-click.vbs')
  assert.match(hostToastScript, /activationType="protocol"/u)
  assert.match(hostToastScript, /launch="\$launch"/u)
  assert.match(hostToastScript, /ToastNotificationManager/u)
  assert.match(clickScript, /session-notify-pending\.json/u)
  assert.match(clickScript, /explorer\.exe/u)
  assert.match(clickScript, /dsh:\/\/open/u)
  // 协议处理器必须由 GUI 子系统的 wscript.exe 运行；用 powershell.exe 时 Windows 11 会先
  // 弹出一个可见的 Windows Terminal 窗口（-WindowStyle Hidden 来不及生效）。
  assert.match(hostSource, /wscript\.exe \/\/B \/\/NoLogo/u)
  assert.match(hostSource, /notify-click\.vbs/u)
  assert.doesNotMatch(hostSource, /notify-click\.ps1/u)
  assert.equal(fs.existsSync(path.join(packageDirectory, 'lib', 'notify-click.ps1')), false)
  assert.match(hostSource, /registerClickProtocol/u)
  assert.match(hostSource, /route === '\/toast'/u)
  assert.match(hostSource, /route === '\/pending'/u)
  assert.match(hostSource, /toastLaunchUri/u)
})

test('renderer prefers the host toast and consumes the pending click result', () => {
  assert.match(clientSource, /TOAST_URL = '\/dsh-session-notify\/toast'/u)
  assert.match(clientSource, /PENDING_URL = '\/dsh-session-notify\/pending'/u)
  assert.match(clientSource, /const showToast = async/u)
  assert.match(clientSource, /onHostToastShown/u)
  assert.match(clientSource, /window\.addEventListener\('focus'/u)
  assert.match(clientSource, /document\.addEventListener\('visibilitychange'/u)
  assert.match(clientSource, /previewToast/u)
})

test('the client waits for configForms before registering its settings card', () => {
  assert.match(clientSource, /exports\.inject\s*=\s*\[[^\]]*'configForms'/u)
})

test('the client injects every nested session service it reads', () => {
  assert.match(clientSource, /exports\.inject\s*=\s*\[[^\]]*'uiSession'/u)
  // DSH 0.4.0-rc.1 起关联服务键用冒号分隔（uiSession:sessionStatus）；属性访问仍是 uiSession.sessionStatus。
  assert.match(clientSource, /exports\.inject\s*=\s*\[[^\]]*'uiSession:sessionStatus'/u)
  assert.doesNotMatch(clientSource, /exports\.inject\s*=\s*\[[^\]]*'uiSession\.sessionStatus'/u)
  assert.match(clientSource, /exports\.inject\s*=\s*\[[^\]]*'uiWorkspace'/u)
})
