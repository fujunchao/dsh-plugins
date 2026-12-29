import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  consumePendingSession,
  normalizeToastPayload,
  PENDING_TTL_MS,
  toastLaunchUri,
} from '../lib/notify-core.js'

test('toast payloads are trimmed and bounded, and invalid tags are rejected', () => {
  assert.deepEqual(
    normalizeToastPayload({ title: '  标题  ', body: '  正文  ', tag: 'sn-abc', sessionId: 'session-1' }),
    { title: '标题', body: '正文', tag: 'sn-abc', sessionId: 'session-1' },
  )
  assert.equal(normalizeToastPayload({ title: '', body: '正文', tag: 'sn-abc' }), undefined)
  assert.equal(normalizeToastPayload({ title: '标题', body: '正文', tag: 'bad tag' }), undefined)
  assert.equal(normalizeToastPayload(null), undefined)
  const long = normalizeToastPayload({ title: 'x'.repeat(500), body: 'y'.repeat(2000), tag: 'sn-abc' })
  assert.equal(long.title.length, 300)
  assert.equal(long.body.length, 1000)
  assert.equal(long.sessionId, '')
})

test('click protocol URI carries the session id and omits it for window-only toasts', () => {
  assert.equal(toastLaunchUri(''), 'dsh-session-notify://click')
  assert.equal(
    toastLaunchUri('session-f618fd0a-7f9d-4e86-984c-ebc7781aab0a'),
    'dsh-session-notify://click?session=session-f618fd0a-7f9d-4e86-984c-ebc7781aab0a',
  )
  assert.match(toastLaunchUri('a b/c'), /session=a%20b%2Fc$/u)
})

test('pending session is consumed once and only while fresh', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-notify-test-'))
  try {
    const file = path.join(directory, 'pending.json')
    fs.writeFileSync(file, JSON.stringify({ sessionId: 'session-1', at: Date.now() }), 'utf8')
    assert.deepEqual(consumePendingSession(file), { sessionId: 'session-1' })
    assert.equal(fs.existsSync(file), false, 'a consumed pending record must be removed')
    assert.deepEqual(consumePendingSession(file), { sessionId: null })

    fs.writeFileSync(file, JSON.stringify({ sessionId: 'session-old', at: Date.now() - PENDING_TTL_MS - 1 }), 'utf8')
    assert.deepEqual(consumePendingSession(file), { sessionId: null })
    assert.equal(fs.existsSync(file), false, 'an expired pending record must also be removed')

    fs.writeFileSync(file, '{not json', 'utf8')
    assert.deepEqual(consumePendingSession(file), { sessionId: null })

    fs.writeFileSync(file, JSON.stringify({ sessionId: 'bad id!', at: Date.now() }), 'utf8')
    assert.deepEqual(consumePendingSession(file), { sessionId: null })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
