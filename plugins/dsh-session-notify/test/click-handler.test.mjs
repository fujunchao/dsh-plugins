// 协议处理脚本的行为回归（仅 Windows）：点 toast 后由 wscript.exe 运行 notify-click.vbs，
// 它必须把会话 id 与 UTC 毫秒时间戳写进 pending 文件，并在没有合法会话时清掉残留。
// 这里用 cscript.exe 同步执行同一份 VBS，并通过环境变量关闭 explorer 激活，避免测试干扰桌面。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'notify-click.vbs')

function runHandler(home, uri) {
  return spawnSync('cscript.exe', ['//NoLogo', '//B', script, uri], {
    env: { ...process.env, USERPROFILE: home, DSH_SESSION_NOTIFY_TEST_NO_OPEN: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  })
}

test('click handler writes the pending session and clears it for invalid input', { skip: process.platform !== 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-notify-'))
  const pending = path.join(home, '.dsh', 'session-notify-pending.json')
  try {
    const created = runHandler(home, 'dsh-session-notify://click?session=session%3Aabc-123')
    assert.equal(created.status, 0, created.stderr)
    const parsed = JSON.parse(fs.readFileSync(pending, 'utf8'))
    assert.equal(parsed.sessionId, 'session:abc-123')
    assert.ok(Number.isFinite(parsed.at))
    assert.ok(Math.abs(Date.now() - parsed.at) < 60_000, 'at must be a current UTC millisecond timestamp')

    // 注入尝试（引号）不合法：不能写进 pending，且要清掉上一条。
    const injected = runHandler(home, 'dsh-session-notify://click?session=abc%22def')
    assert.equal(injected.status, 0, injected.stderr)
    assert.equal(fs.existsSync(pending), false)

    // 没有 session 的汇总/预览通知：只拉起窗口，不留下待跳转会话。
    assert.equal(runHandler(home, 'dsh-session-notify://click').status, 0)
    assert.equal(fs.existsSync(pending), false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
