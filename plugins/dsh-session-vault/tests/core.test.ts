import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertUniqueTrashPaths,
  indexSessionArtifacts,
  isLoopbackHost,
  isLoopbackRemoteAddress,
  isPathInside,
  ensureDirectoryAbsent,
  isSessionId,
  normalizeIds,
  purgedTombstonesOf,
  retainedSessionIds,
  selectExpiredTombstones,
  selectOrphanedIds,
  sessionDirectoryFromArtifact,
  shouldDeferSessionDetach,
  upsertPurgedTombstone,
} from '../src/core.js'

describe('会话标识校验', () => {
  it('接受 DSH 常见会话标识', () => {
    expect(isSessionId('session-71c6afdf-8017-40cd-ac72-666201bb4b9e')).toBe(true)
    expect(isSessionId('71c6afdf-8017-40cd-ac72-666201bb4b9e')).toBe(true)
  })

  it('拒绝路径和空值', () => {
    expect(isSessionId('../workspace.json')).toBe(false)
    expect(isSessionId('')).toBe(false)
  })

  it('批量标识去重并丢弃非法项', () => {
    expect(normalizeIds(['session-a', 'session-a', '../x', 7])).toEqual(['session-a'])
  })
})

describe('文件系统围栏', () => {
  it('只允许 sessions 根目录下的子路径', () => {
    expect(isPathInside('/home/u/.dsh/sessions', '/home/u/.dsh/sessions/a/session-x')).toBe(true)
    expect(isPathInside('/home/u/.dsh/sessions', '/home/u/.dsh/workspace.json')).toBe(false)
    expect(isPathInside('/home/u/.dsh/sessions', '/home/u/.dsh/sessions')).toBe(false)
  })

  it('从记录文件安全解析会话目录', () => {
    // 用平台原生分隔符构造输入，保证断言在 Windows 与 POSIX 开发环境下都成立。
    const root = join(tmpdir(), 'dsh-sessions-root')
    expect(sessionDirectoryFromArtifact(root, join(root, 'p', 'session-a', 'session.v4.jsonl.zstd')))
      .toBe(join(root, 'p', 'session-a'))
    expect(() => sessionDirectoryFromArtifact(root, join(tmpdir(), 'outside', 'session.jsonl'))).toThrow()
  })
})

describe('本机请求识别', () => {
  it('接受 IPv4、IPv6 和 IPv4 映射地址', () => {
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('127.0.0.42')).toBe(true)
    expect(isLoopbackRemoteAddress('::1')).toBe(true)
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true)
  })

  it('拒绝非回环地址和伪造的远端 localhost', () => {
    expect(isLoopbackHost('192.168.1.20')).toBe(false)
    expect(isLoopbackRemoteAddress('192.168.1.20')).toBe(false)
    expect(isLoopbackRemoteAddress('localhost')).toBe(false)
    expect(isLoopbackRemoteAddress(undefined)).toBe(false)
  })
})

describe('回收站状态', () => {
  it('拒绝重复标识或路径', () => {
    expect(() => assertUniqueTrashPaths([
      { sessionId: 'session-a', trashPath: '/trash/a' },
      { sessionId: 'session-a', trashPath: '/trash/b' },
    ])).toThrow('重复会话')
  })
})

describe('孤儿状态对账', () => {
  it('只挑出现存会话之外的标识', () => {
    const known = new Set(['session-a', 'session-b'])
    expect(selectOrphanedIds(['session-a', 'session-x', 'session-b', 'session-y'], known))
      .toEqual(['session-x', 'session-y'])
  })

  it('全部标识都有对应会话时不产生清理项', () => {
    const known = new Set(['session-a', 'session-b'])
    expect(selectOrphanedIds(['session-a', 'session-b'], known)).toEqual([])
  })

  it('空的会话集合会让全部标识成为孤儿——因此调用方必须保证列举成功', () => {
    // 记录该边界语义：本函数不区分「确实没有会话」与「列举失败」，
    // 后者必须由调用方在传入前抛出，绝不能退化成空集合传进来。
    expect(selectOrphanedIds(['session-a'], new Set())).toEqual(['session-a'])
  })
})

describe('回收站会话不得被当作孤儿', () => {
  it('把回收站中的会话并入保留集合', () => {
    const retained = retainedSessionIds(['session-a'], ['session-t'])
    expect([...retained].sort()).toEqual(['session-a', 'session-t'])
  })

  it('移入回收站的会话不会被判为孤儿', () => {
    // 回归防护：会话移入回收站后已不在 sessions 目录，若不并入保留集合，
    // 对账会清掉用于遮蔽它的归档标记，导致它重新出现在侧边栏。
    const existing = ['session-a']
    const trashed = ['session-t']
    const known = retainedSessionIds(existing, trashed)
    expect(selectOrphanedIds(['session-a', 'session-t'], known)).toEqual([])
  })

  it('既不存在也不在回收站的标识仍会被清理', () => {
    const known = retainedSessionIds(['session-a'], ['session-t'])
    expect(selectOrphanedIds(['session-a', 'session-t', 'session-x'], known)).toEqual(['session-x'])
  })
})


describe('ensureDirectoryAbsent 原位守卫', () => {
  const leftovers: string[] = []

  afterEach(async () => {
    await Promise.all(leftovers.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})))
  })

  it('目录不存在时立即通过', async () => {
    const path = join(tmpdir(), 'dsv-absent-guard', 'no-such-session')
    await expect(ensureDirectoryAbsent(path, { attempts: 2, intervalMs: 5 })).resolves.toBeUndefined()
  })

  it('已存在的目录会被清除并确认消失', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsv-guard-'))
    leftovers.push(root)
    const dir = join(root, 'session-stale')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'x')
    await expect(ensureDirectoryAbsent(dir, { attempts: 3, intervalMs: 10 })).resolves.toBeUndefined()
    expect(existsSync(dir)).toBe(false)
  })

  it('宽限后被重建一次的目录仍会被清掉', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsv-guard-late-'))
    leftovers.push(root)
    const dir = join(root, 'session-late')
    await mkdir(dir, { recursive: true })
    // 首轮清除完成后 ~1 个间隔再重建一次（模拟迟到的 flush），守卫应继续观察到并清除。
    setTimeout(() => { void mkdir(dir, { recursive: true }).catch(() => {}) }, 40)
    await expect(ensureDirectoryAbsent(dir, { attempts: 5, intervalMs: 30 })).resolves.toBeUndefined()
    expect(existsSync(dir)).toBe(false)
  })

  it('持续被重建时抛 artifact-resurrected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsv-guard-ghost-'))
    leftovers.push(root)
    const dir = join(root, 'session-ghost')
    await mkdir(dir, { recursive: true })
    // 持续写入器：删掉就立刻重建，重建本身串行等待，所以目录「不存在」的窗口只有一次
    // 异步 mkdir 的耗时（毫秒级），永远撑不满守卫 30ms 的复查窗口。
    // 这里刻意不用固定间隔的 setInterval：在 Windows 上它与守卫的 rm 抢同一目录时偶发
    // 打空（EPERM/ENOENT 被 catch 吞掉），守卫便会在两次复查之间看到目录真的不存在，
    // 于是同一份代码在负载高时红、低时绿。
    let stopped = false
    const keepSpawning = (async () => {
      while (!stopped) {
        await mkdir(dir, { recursive: true }).catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
    })()
    try {
      await expect(ensureDirectoryAbsent(dir, { attempts: 3, intervalMs: 30 })).rejects.toMatchObject({ code: 'artifact-resurrected' })
    } finally {
      stopped = true
      await keepSpawning
    }
  })
})

describe('清除墓碑', () => {
  it('容忍旧版本状态（无 purged 字段）与畸形数据', () => {
    // v0.1.7 的域全局只有 entries；升级后首次读取必须得到空墓碑而不是报错。
    expect(purgedTombstonesOf({ entries: [] })).toEqual([])
    expect(purgedTombstonesOf(null)).toEqual([])
    expect(purgedTombstonesOf({ purged: 'x' })).toEqual([])
    expect(purgedTombstonesOf({ purged: [{ sessionId: 'a' }, null, 3] })).toEqual([])
  })

  it('读出合法墓碑', () => {
    const value = { entries: [], purged: [{ sessionId: 'session-a', originalPath: '/s/p/session-a', purgedAt: 1 }] }
    expect(purgedTombstonesOf(value)).toEqual([{ sessionId: 'session-a', originalPath: '/s/p/session-a', purgedAt: 1 }])
  })

  it('同一会话只保留最新墓碑', () => {
    const purged = upsertPurgedTombstone(
      [{ sessionId: 'session-a', originalPath: '/s/p/session-a', purgedAt: 1 }],
      { sessionId: 'session-a', originalPath: '/s/p/session-a', purgedAt: 2 },
    )
    expect(purged).toEqual([{ sessionId: 'session-a', originalPath: '/s/p/session-a', purgedAt: 2 }])
  })

  it('原位复活的墓碑不过期、观察期未满的不过期', () => {
    const now = 10_000_000
    const retainMs = 604_800_000
    const purged = [
      { sessionId: 'session-gone', originalPath: '/s/p/gone', purgedAt: now - retainMs - 1 },
      { sessionId: 'session-back', originalPath: '/s/p/back', purgedAt: now - retainMs - 1 },
      { sessionId: 'session-new', originalPath: '/s/p/new', purgedAt: now },
    ]
    // session-back 虽已过保留期但原位仍有复活副本，必须继续观察。
    const expired = selectExpiredTombstones(purged, new Set(['session-back']), now, retainMs)
    expect(expired).toEqual(['session-gone'])
  })
})

describe('SessionStore live entry 的 detach 延迟判定', () => {
  it('0.2.x 的 announcing 或 appending 期间必须延迟', () => {
    expect(shouldDeferSessionDetach({ announcing: true })).toBe(true)
    expect(shouldDeferSessionDetach({ appending: true })).toBe(true)
  })

  it('0.3.0 的 announcement === dispatching 期间必须延迟', () => {
    expect(shouldDeferSessionDetach({ announcement: 'dispatching' })).toBe(true)
    // 旧字段不存在（undefined）时不得误判为发布中。
    expect(shouldDeferSessionDetach({ announcement: 'complete' })).toBe(false)
    expect(shouldDeferSessionDetach({ announcement: 'pending' })).toBe(false)
    expect(shouldDeferSessionDetach({ announcement: 'failed' })).toBe(false)
  })

  it('空闲 entry 立即 detach', () => {
    expect(shouldDeferSessionDetach({})).toBe(false)
    expect(shouldDeferSessionDetach({ announcing: false, appending: false })).toBe(false)
  })
})

describe('indexSessionArtifacts 单遍索引扫描', () => {
  const leftovers: string[] = []

  afterEach(async () => {
    await Promise.all(leftovers.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})))
  })

  it('一次遍历收集多个工作目录下的会话记录并忽略锁文件与非法目录', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsv-index-'))
    leftovers.push(root)
    const s1 = join(root, 'proj-a', 'session-a1')
    const s2 = join(root, 'proj-b', 'session-b2')
    const invalid = join(root, 'proj-b', 'not-a-session')
    await mkdir(s1, { recursive: true })
    await mkdir(s2, { recursive: true })
    await mkdir(invalid, { recursive: true })
    await writeFile(join(s1, 'session.v4.jsonl.lock'), '')
    await writeFile(join(s1, 'session.v4.jsonl.zstd'), 'data')
    await writeFile(join(s2, 'session.v4.jsonl'), 'data')
    await writeFile(join(invalid, 'session.v4.jsonl'), 'data')

    const index = indexSessionArtifacts(root)
    expect(index.get('session-a1')).toBe(join(s1, 'session.v4.jsonl.zstd'))
    expect(index.get('session-b2')).toBe(join(s2, 'session.v4.jsonl'))
    expect(index.has('not-a-session')).toBe(false)
  })
})
