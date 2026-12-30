import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  STATE_VERSION,
  createStore,
  emptyState,
  getMapping,
  normalizeLastApply,
  normalizeMappings,
  normalizeState,
  readState,
  setMapping,
  stateFilePath,
  writeState,
} from '../lib/state.js'

function tempFile(name = 'project-mode.json') {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-project-mode-'))
  return { dir, file: join(dir, name) }
}

test('空状态：无映射、无应用记录、版本为 1', () => {
  assert.deepEqual(emptyState(), { version: STATE_VERSION, mappings: {}, lastApply: null })
})

test('normalizeMappings 丢弃空键、空值与非法类型', () => {
  assert.deepEqual(
    normalizeMappings({
      ws1: 'liangshen',
      ' ws2 ': ' ptc ',
      ws3: '',
      '': 'ptc',
      ws4: null,
      ws5: { preset: 'ptc' },
      ws6: 42,
    }),
    { ws1: 'liangshen', ws2: 'ptc' },
  )
  assert.deepEqual(normalizeMappings(null), {})
  assert.deepEqual(normalizeMappings([]), {})
  assert.deepEqual(normalizeMappings('ws1'), {})
})

test('normalizeLastApply 收敛字段并把缺省值补齐', () => {
  assert.equal(normalizeLastApply(null), null)
  assert.equal(normalizeLastApply([]), null)
  assert.deepEqual(
    normalizeLastApply({ at: '2026-12-30T00:00:00.000Z', ok: true, resolvedBy: 'directory' }),
    {
      at: '2026-12-30T00:00:00.000Z',
      sessionId: '',
      workspaceId: '',
      projectTitle: '',
      preset: '',
      presetName: '',
      resolvedBy: 'directory',
      skipped: null,
      ok: true,
      error: null,
    },
  )
  const odd = normalizeLastApply({ resolvedBy: 'workspace' })
  assert.equal(odd.resolvedBy, 'workspace')
  assert.equal(odd.skipped, null)
  assert.equal(odd.ok, false)
  assert.equal(odd.error, null)
  assert.equal(normalizeLastApply({ skipped: 'explicit-preset' }).skipped, 'explicit-preset')
  assert.equal(normalizeLastApply({ skipped: 'other' }).skipped, null)
})

test('normalizeState 对任意垃圾输入都给出合法状态', () => {
  assert.deepEqual(normalizeState(null), emptyState())
  assert.deepEqual(normalizeState('nope'), emptyState())
  assert.deepEqual(normalizeState({ mappings: 'x', lastApply: 5 }), emptyState())
  const state = normalizeState({ version: 99, mappings: { ws1: 'ptc' }, lastApply: { at: 't' } })
  assert.equal(state.version, STATE_VERSION)
  assert.deepEqual(state.mappings, { ws1: 'ptc' })
  assert.equal(state.lastApply.at, 't')
})

test('writeState / readState 往返，并把明文写出的状态读回来（0600）', () => {
  const { dir, file } = tempFile()
  try {
    const written = writeState({ mappings: { ws1: 'liangshen' }, lastApply: { at: 't', ok: true, preset: 'liangshen' } }, file)
    assert.equal(written.version, STATE_VERSION)
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(onDisk.mappings, { ws1: 'liangshen' })
    assert.equal(onDisk.lastApply.ok, true)
    // 权限 0600（Windows 上 Node 的 mode 映射可能不严格，只在这两个平台断言）
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    const back = readState(file)
    assert.equal(back.warning, null)
    assert.deepEqual(back.state.mappings, { ws1: 'liangshen' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readState：文件不存在 = 空状态且无告警', () => {
  const { dir, file } = tempFile()
  try {
    const result = readState(file)
    assert.deepEqual(result.state, emptyState())
    assert.equal(result.warning, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readState：文件损坏 = 空状态 + 一条告警，不抛错', () => {
  const { dir, file } = tempFile()
  try {
    writeFileSync(file, '{ not json', 'utf8')
    const result = readState(file)
    assert.deepEqual(result.state, emptyState())
    assert.match(result.warning, /状态文件读取失败/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readState：合法 JSON 但顶层不是对象（[] / "x" / null）→ 空状态 + 结构异常告警', () => {
  for (const raw of ['[]', '"x"', 'null', '42']) {
    const { dir, file } = tempFile()
    try {
      writeFileSync(file, raw, 'utf8')
      const result = readState(file)
      assert.deepEqual(result.state, emptyState())
      assert.match(result.warning, /状态文件结构异常/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('getMapping / setMapping：写入、覆盖、清除，且不修改原对象', () => {
  const base = emptyState()
  const set = setMapping(base, 'ws1', 'liangshen')
  assert.equal(getMapping(set, 'ws1'), 'liangshen')
  assert.equal(getMapping(base, 'ws1'), null, '原 state 不应被修改')
  assert.equal(getMapping(set, 'missing'), null)
  assert.equal(getMapping(null, 'ws1'), null)

  const replaced = setMapping(set, 'ws1', 'ptc')
  assert.equal(getMapping(replaced, 'ws1'), 'ptc')

  const cleared = setMapping(replaced, 'ws1', null)
  assert.equal(getMapping(cleared, 'ws1'), null)
  assert.deepEqual(cleared.mappings, {})

  const clearedByEmpty = setMapping(replaced, 'ws1', '')
  assert.equal(getMapping(clearedByEmpty, 'ws1'), null)

  assert.equal(setMapping(base, '', 'ptc'), base, '空 workspaceId 不应改动状态')
  assert.equal(setMapping(base, '   ', 'ptc'), base)
})

test('createStore：read 缓存、update 落盘、reportApply 更新 lastApply', () => {
  const { dir, file } = tempFile()
  try {
    const store = createStore(file)
    assert.deepEqual(store.read().state, emptyState())
    const next = store.update((state) => setMapping(state, 'ws1', 'ptc'))
    assert.equal(next.mappings.ws1, 'ptc')
    assert.equal(store.read().state.mappings.ws1, 'ptc')

    store.reportApply({ at: 't', sessionId: 's1', workspaceId: 'ws1', projectTitle: 'P', preset: 'ptc', presetName: 'PTC 模式', resolvedBy: 'workspace', ok: true, error: null })
    assert.equal(store.read().state.lastApply.sessionId, 's1')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).mappings.ws1, 'ptc')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createStore.reportApply 在状态写不进去时静默（不打断会话创建）', () => {
  const { dir } = tempFile()
  try {
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x', 'utf8')
    const store = createStore(join(blocker, 'nested', 'state.json'))
    assert.doesNotThrow(() => store.reportApply({ ok: false, error: 'x' }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stateFilePath 支持环境变量覆盖', () => {
  const previous = process.env.DSH_PROJECT_MODE_STATE
  try {
    process.env.DSH_PROJECT_MODE_STATE = 'D:\\work\\custom-state.json'
    assert.equal(stateFilePath(), 'D:\\work\\custom-state.json')
    delete process.env.DSH_PROJECT_MODE_STATE
    assert.match(stateFilePath(), /project-mode\.json$/)
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_MODE_STATE
    else process.env.DSH_PROJECT_MODE_STATE = previous
  }
})
