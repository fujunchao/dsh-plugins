import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Input, Pill, RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  IconArchiveOutlineMedium,
  IconArchiveOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import {
  API_PREFIX,
  type ApiResponse,
  type BatchAction,
  type BatchResult,
  type SessionVaultRow,
  type SessionVaultSnapshot,
  type TrashEntry,
} from './contract.js'

export const name = 'dsh-session-vault/client'
export const inject = ['slots', 'locale', 'sessions', 'workspaces']

const NS = 'dsh-session-vault'
const STYLE_ID = 'dsh-session-vault-style'
/** 左侧栏入口与主面板共用的 id（sidebar.panellist.id === main.key）。 */
const PANEL_ID = 'session-vault'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    [NS]: 'nav' | 'summary'
  }
  /**
   * 插件页「内置插件配置」卡片槽（DSH 0.3.0-rc.2 的 `plugins.item` 契约）。
   * 本插件的 node_modules 没有安装 @deepseek-ai/dsh-client-ui-plugin-manager，
   * 这里只声明本插件用到的 owner 面：`view: 'summary'` 给一行摘要，`view: 'page'` 渲染完整面板。
   */
  interface SlotMap {
    'plugins.item': {
      kind: 'list'
      scope: 'root'
      owner: {
        readonly view: 'summary' | 'page'
        readonly form?: unknown
      }
    }
    /**
     * 左侧栏的全局面板入口（DSH 0.3.0-rc.2 的 `sidebar.panellist` 契约）。
     * 本插件的 node_modules 没有安装 @deepseek-ai/dsh-client-ui-sidebar，
     * 这里只声明本插件用到的 owner 面：图标尺寸与选中态。
     */
    'sidebar.panellist': {
      kind: 'list'
      scope: 'root'
      owner: {
        readonly size: number
        readonly active: boolean
      }
    }
    /**
     * 左侧栏入口对应的主面板（`main` 的 keyed 槽，key 与 sidebar.panellist.id 相同）。
     * 同样缺少 @deepseek-ai/dsh-client-ui-layout 的类型包，这里只声明用到的形状。
     */
    'main': {
      kind: 'keyed'
      scope: 'root'
    }
  }
}

interface ClientContext {
  slots: SlotRegistry
  effect(effect: () => void | (() => void), label?: string): void
  sessions: ISessions
  workspaces: IWorkspaces
  locale: {
    getLocale(): { active: string }
    subscribe(listener: () => void): () => void
    register(namespace: string, dictionaries: Record<'zh' | 'en', Record<string, string>>): () => void
    bind(namespace: string): (key: 'nav' | 'summary') => string
  }
}

interface Injected {
  sessions: ISessions
  workspaces: IWorkspaces
}

type Tab = 'active' | 'archived' | 'trash'

const zh = {
  nav: '会话保险库',
  summary: '归档恢复、无限制回收站、批量操作与永久清除会话记录',
}
const en = {
  nav: 'Session Vault',
  summary: 'Archive and restore sessions, unlimited trash, batch actions, and permanent session-record cleanup',
}

const STYLE = `
.dsv-root { display:flex; flex-direction:column; gap:16px; min-width:0; color:var(--dsw-alias-label-primary,#111827); }
.dsv-hero { position:relative; overflow:hidden; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:18px; padding:20px; border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.16)); border-radius:16px; background:linear-gradient(135deg,rgba(49,91,255,.10),rgba(45,212,191,.07) 58%,transparent); }
.dsv-hero::after { content:""; position:absolute; width:170px; height:170px; right:-66px; top:-78px; border:22px solid rgba(49,91,255,.08); border-radius:50%; pointer-events:none; }
.dsv-kicker { color:var(--dsw-alias-label-secondary,#667085); font-size:11px; font-weight:700; letter-spacing:.13em; text-transform:uppercase; }
.dsv-title { margin:4px 0 5px; font-size:22px; line-height:1.2; font-weight:720; letter-spacing:-.025em; }
.dsv-subtitle { max-width:650px; color:var(--dsw-alias-label-secondary,#667085); font-size:12px; line-height:1.6; }
.dsv-stats { z-index:1; display:flex; align-items:stretch; gap:8px; }
.dsv-stat { min-width:78px; padding:10px 12px; border:1px solid rgba(127,127,127,.13); border-radius:12px; background:var(--dsw-alias-bg-base,rgba(255,255,255,.72)); backdrop-filter:blur(9px); }
.dsv-stat strong { display:block; font-size:20px; line-height:1; font-variant-numeric:tabular-nums; }
.dsv-stat span { display:block; margin-top:6px; color:var(--dsw-alias-label-tertiary,#98a2b3); font-size:11px; }
.dsv-controls { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.dsv-tabs { display:flex; gap:5px; padding:4px; border-radius:12px; background:var(--dsw-alias-bg-sunken,rgba(127,127,127,.08)); }
.dsv-search { flex:1 1 220px; min-width:180px; }
.dsv-selected { color:var(--dsw-alias-label-secondary,#667085); font-size:12px; margin-left:auto; }
.dsv-notice { padding:9px 11px; border-radius:10px; font-size:12px; line-height:1.5; }
.dsv-notice--ok { background:rgba(18,183,106,.10); color:var(--dsw-alias-label-primary,#111827); }
.dsv-notice--bad { background:rgba(240,68,56,.10); color:var(--dsw-alias-label-primary,#111827); }
.dsv-list { display:flex; flex-direction:column; border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.16)); border-radius:14px; overflow:hidden; }
.dsv-row { display:grid; grid-template-columns:30px minmax(0,1fr) auto; gap:10px; align-items:center; min-height:64px; padding:10px 12px; border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.12)); background:var(--dsw-alias-bg-base,transparent); }
.dsv-row:last-child { border-bottom:0; }
.dsv-row:hover { background:var(--dsw-alias-bg-hover,rgba(127,127,127,.055)); }
.dsv-check { width:16px; height:16px; accent-color:#315bff; }
.dsv-row-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight:620; }
.dsv-row-meta { display:flex; gap:7px; flex-wrap:wrap; margin-top:5px; color:var(--dsw-alias-label-tertiary,#98a2b3); font-size:11px; }
.dsv-row-meta code { max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:inherit; }
.dsv-row-side { display:flex; align-items:center; gap:8px; color:var(--dsw-alias-label-tertiary,#98a2b3); font-size:11px; white-space:nowrap; }
.dsv-badge { padding:3px 7px; border-radius:999px; background:rgba(49,91,255,.09); color:#315bff; font-size:10px; font-weight:650; }
.dsv-badge--busy { background:rgba(240,68,56,.10); color:#d92d20; }
.dsv-empty { padding:40px 20px; text-align:center; color:var(--dsw-alias-label-tertiary,#98a2b3); font-size:12px; }
.dsv-footer { position:sticky; bottom:0; z-index:3; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:11px 12px; border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.16)); border-radius:14px; background:var(--dsw-alias-bg-base,rgba(255,255,255,.88)); backdrop-filter:blur(12px); box-shadow:0 6px 22px rgba(16,24,40,.10); }
.dsv-spacer { flex:1; }
.dsv-page { box-sizing:border-box; height:100%; overflow-x:hidden; overflow-y:auto; overscroll-behavior:contain; padding:calc(28px + var(--dsh-frame-top-clearance,0px)) clamp(20px,4vw,48px) 40px; }
.dsv-page-inner { width:100%; min-width:0; max-width:960px; margin:0 auto; }
.dsv-page .dsv-footer { bottom:12px; }
@media (max-width:760px) { .dsv-hero { grid-template-columns:1fr; } .dsv-stats { justify-content:stretch; } .dsv-stat { flex:1; min-width:0; } .dsv-row { grid-template-columns:26px minmax(0,1fr); } .dsv-row-side { grid-column:2; justify-content:flex-start; } }
@media (max-width:760px) { .dsv-page { padding-inline:16px; } }
@media (prefers-reduced-motion:reduce) { .dsv-root * { scroll-behavior:auto!important; transition:none!important; } }
`

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`
}

function formatTime(value: number | undefined): string {
  if (value === undefined) return '—'
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(value)
}

async function api<T>(method: string, init?: RequestInit, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${API_PREFIX}/${method}`, { ...init, signal: controller.signal })
    const body = await response.json() as ApiResponse<T>
    if (!body.ok) throw new Error(body.error.message)
    return body.value
  } finally {
    window.clearTimeout(timer)
  }
}

async function batch(action: BatchAction, sessionIds: string[]): Promise<BatchResult> {
  return api<BatchResult>('batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, sessionIds }),
  }, 60_000)
}

function useSnapshotStore<T>(store: { getSnapshot(): T; subscribe(listener: () => void): () => void }): T {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function SessionVault({ sessions, workspaces }: Injected): ReactElement {
  const sessionState = useSnapshotStore<SessionListState>(sessions.list)
  const workspaceState = useSnapshotStore<WorkspaceSnapshot>(workspaces.list)
  const [snapshot, setSnapshot] = useState<SessionVaultSnapshot | null>(null)
  const [tab, setTab] = useState<Tab>('archived')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmAction, setConfirmAction] = useState<BatchAction | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const busyRef = useRef(false)
  const refreshSeqRef = useRef(0)
  const autoRefreshTimerRef = useRef<number | null>(null)
  const initializedRef = useRef(false)

  const refresh = useCallback(async (options?: { clearNotice?: boolean }) => {
    if (autoRefreshTimerRef.current !== null) {
      window.clearTimeout(autoRefreshTimerRef.current)
      autoRefreshTimerRef.current = null
    }
    const seq = ++refreshSeqRef.current
    setLoading(true)
    try {
      const next = await api<SessionVaultSnapshot>('snapshot')
      if (seq !== refreshSeqRef.current) return
      setSnapshot(next)
      if (options?.clearNotice !== false) setNotice(null)
    } catch (error) {
      if (seq !== refreshSeqRef.current) return
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (seq === refreshSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // 批量操作进行中，后端会逐条广播工作区/会话增量，跳过中间自动刷新以免触发请求风暴与掉帧；
    // 批量结束后由 execute() 统一同步并刷新一次。
    if (busyRef.current) return
    if (!initializedRef.current) {
      initializedRef.current = true
      void refresh({ clearNotice: false })
      return
    }
    if (autoRefreshTimerRef.current !== null) window.clearTimeout(autoRefreshTimerRef.current)
    autoRefreshTimerRef.current = window.setTimeout(() => {
      autoRefreshTimerRef.current = null
      if (!busyRef.current) void refresh({ clearNotice: false })
    }, 120)
    return () => {
      if (autoRefreshTimerRef.current !== null) {
        window.clearTimeout(autoRefreshTimerRef.current)
        autoRefreshTimerRef.current = null
      }
    }
  }, [refresh, sessionState.ids, workspaceState.archivedSessionIds])
  useEffect(() => { setSelected(new Set()) }, [tab])

  const rows = useMemo(() => {
    if (snapshot === null) return [] as Array<SessionVaultRow | TrashEntry>
    const source: Array<SessionVaultRow | TrashEntry> = tab === 'trash'
      ? snapshot.trash
      : snapshot.sessions.filter((row) => tab === 'archived' ? row.archived : !row.archived)
    const keyword = query.trim().toLocaleLowerCase()
    if (keyword === '') return source
    return source.filter((row) => `${row.title} ${row.sessionId} ${row.cwd ?? ''}`.toLocaleLowerCase().includes(keyword))
  }, [query, snapshot, tab])

  const selectableIds = useMemo(() => rows
    .filter((row) => tab === 'trash' || !(row as SessionVaultRow).running)
    .map((row) => row.sessionId), [rows, tab])

  const toggle = (sessionId: string): void => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }

  const toggleAll = (): void => {
    setSelected((previous) => previous.size === selectableIds.length ? new Set() : new Set(selectableIds))
  }

  const execute = async (action: BatchAction): Promise<void> => {
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    try {
      const result = await batch(action, [...selected])
      const text = result.failed.length === 0
        ? `已完成 ${result.succeeded.length} 个会话`
        : `成功 ${result.succeeded.length} 个，失败 ${result.failed.length} 个：${result.failed[0]?.message ?? ''}`
      setNotice({ ok: result.failed.length === 0, text })
      setSelected(new Set())
      // 永久清除或恢复后，向宿主拉取一次权威会话列表，兜底对齐侧边栏（含子代理、冷会话等）。
      if (result.succeeded.length > 0 && (action === 'purge' || action === 'restore')) {
        if (typeof sessions.refresh === 'function') {
          await sessions.refresh().catch(() => {})
        }
      }
      await refresh({ clearNotice: false })
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      busyRef.current = false
      setBusy(false)
      setConfirmAction(null)
      setAcknowledged(false)
    }
  }

  const requestAction = (action: BatchAction): void => {
    if (selected.size === 0) return
    if (action === 'purge') {
      setAcknowledged(false)
      setConfirmAction(action)
    } else {
      void execute(action)
    }
  }

  const isTrash = (row: SessionVaultRow | TrashEntry): row is TrashEntry => 'deletedAt' in row

  return <div className="dsv-root">
    <section className="dsv-hero">
      <div>
        <div className="dsv-kicker">DSH · local session records</div>
        <h2 className="dsv-title">会话保险库</h2>
        <div className="dsv-subtitle">归档用于隐藏，会话回收站用于可恢复删除。永久清除只处理 DSH 会话记录，不触碰工作区源码与产出文件。</div>
      </div>
      <div className="dsv-stats">
        <div className="dsv-stat"><strong>{snapshot?.counts.active ?? '—'}</strong><span>活动</span></div>
        <div className="dsv-stat"><strong>{snapshot?.counts.archived ?? '—'}</strong><span>归档</span></div>
        <div className="dsv-stat"><strong>{snapshot?.counts.trash ?? '—'}</strong><span>回收站</span></div>
      </div>
    </section>

    <div className="dsv-controls">
      <div className="dsv-tabs">
        <Pill active={tab === 'active'} onClick={() => setTab('active')}>活动</Pill>
        <Pill active={tab === 'archived'} onClick={() => setTab('archived')}>归档</Pill>
        <Pill active={tab === 'trash'} onClick={() => setTab('trash')}>回收站</Pill>
      </div>
      <Input className="dsv-search" icon={<IconSearchOutlineRegular />} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、会话 ID 或路径" />
      <Button size="sm" variant="outline" icon={<IconRefreshOutlineRegular />} onClick={() => void refresh()} disabled={loading || busy}>{loading ? '刷新中' : '刷新'}</Button>
    </div>

    {notice !== null && <div className={`dsv-notice ${notice.ok ? 'dsv-notice--ok' : 'dsv-notice--bad'}`}>{notice.text}</div>}

    <div className="dsv-list">
      {rows.length === 0
        ? <div className="dsv-empty">{loading ? '正在读取会话记录…' : '这里暂时没有会话'}</div>
        : rows.map((row) => {
          const trash = isTrash(row)
          const disabled = !trash && row.running
          return <label className="dsv-row" key={row.sessionId}>
            <input className="dsv-check" type="checkbox" checked={selected.has(row.sessionId)} disabled={disabled || busy} onChange={() => toggle(row.sessionId)} />
            <div>
              <div className="dsv-row-title" title={row.title}>{row.title}</div>
              <div className="dsv-row-meta">
                <code title={row.sessionId}>{row.sessionId}</code>
                {row.cwd !== undefined && <span title={row.cwd}>{row.cwd}</span>}
              </div>
            </div>
            <div className="dsv-row-side">
              {!trash && row.running && <span className="dsv-badge dsv-badge--busy">运行中</span>}
              {!trash && row.workspaceTitle !== undefined && <span className="dsv-badge">{row.workspaceTitle}</span>}
              <span>{formatBytes(row.sizeBytes)}</span>
              <span>{formatTime(trash ? row.deletedAt : row.updatedAt)}</span>
            </div>
          </label>
        })}
    </div>

    <div className="dsv-footer">
      <label><input className="dsv-check" type="checkbox" checked={selectableIds.length > 0 && selected.size === selectableIds.length} onChange={toggleAll} /> 全选当前结果</label>
      <span className="dsv-selected">已选 {selected.size} 项</span>
      <span className="dsv-spacer" />
      {tab === 'active' && <>
        <Button size="sm" variant="outline" icon={<IconArchiveOutlineMedium size={16} />} disabled={selected.size === 0 || busy} onClick={() => requestAction('archive')}>归档</Button>
        <Button size="sm" variant="outline" icon={<IconTrashOutlineRegular />} disabled={selected.size === 0 || busy} onClick={() => requestAction('trash')}>移入回收站</Button>
      </>}
      {tab === 'archived' && <>
        <Button size="sm" variant="outline" disabled={selected.size === 0 || busy} onClick={() => requestAction('unarchive')}>移出归档</Button>
        <Button size="sm" variant="outline" icon={<IconTrashOutlineRegular />} disabled={selected.size === 0 || busy} onClick={() => requestAction('trash')}>移入回收站</Button>
      </>}
      {tab === 'trash' && <>
        <Button size="sm" variant="outline" disabled={selected.size === 0 || busy} onClick={() => requestAction('restore')}>恢复</Button>
        <Button size="sm" variant="outline" icon={<IconTrashOutlineRegular />} disabled={selected.size === 0 || busy} onClick={() => requestAction('purge')}>永久清除</Button>
      </>}
    </div>

    <RiskConfirmation
      open={confirmAction === 'purge'}
      title={`永久清除 ${selected.size} 个会话？`}
      description="这些 DSH 会话记录将从回收站中物理删除，且无法恢复。工作区源码与产出文件不会被删除。"
      acknowledgeLabel="我确认只清除已列出的 DSH 会话记录"
      cancelLabel="取消"
      closeLabel="关闭"
      confirmLabel={busy ? '清除中…' : '永久清除'}
      acknowledged={acknowledged}
      disabled={busy}
      onAcknowledgedChange={setAcknowledged}
      onCancel={() => { setConfirmAction(null); setAcknowledged(false) }}
      onConfirm={() => void execute('purge')}
    />
  </div>
}

interface SessionVaultSettingsItemProps extends Injected {
  view?: 'summary' | 'page'
  t: (key: 'nav' | 'summary') => string
}

function SessionVaultSettingsItem({ view, sessions, workspaces, t }: SessionVaultSettingsItemProps): ReactElement | string {
  if (view === 'summary') return t('summary')
  return <SessionVault sessions={sessions} workspaces={workspaces} />
}

/** 左侧栏入口打开的主面板：同一份会话保险库内容，放进带最大宽度和滚动的主区域。 */
function SessionVaultPage({ sessions, workspaces }: Injected): ReactElement {
  return <div className="dsv-page">
    <div className="dsv-page-inner">
      <SessionVault sessions={sessions} workspaces={workspaces} />
    </div>
  </div>
}

/** 左侧栏入口图标；按钮、标签和选中态由 sidebar 的 panel list 负责。 */
function SessionVaultPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactElement {
  return <IconArchiveOutlineRegular size={size} />
}

export function apply(ctx: ClientContext): void {
  const oldStyle = document.getElementById(STYLE_ID)
  oldStyle?.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE
  document.head.append(style)
  ctx.effect(() => () => style.remove(), 'dsh-session-vault: style')

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-session-vault: locale')
  const t = ctx.locale.bind(NS)
  const sessions = ctx.sessions
  const workspaces = ctx.workspaces

  ctx.slots.inject('settings.section', () => {
    const dispose = ctx.slots.register({
      name: 'settings.section',
      id: 'dsh-session-vault',
      order: 62,
      label: () => t('nav'),
      locale: NS,
      inject: () => ({ sessions, workspaces }),
    }, SessionVault)
    return dispose
  })

  // 插件 → 内置插件配置 → 会话保险库（旧入口 settings.section 保留）
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item',
    id: 'dsh-session-vault',
    order: 66,
    label: () => t('nav'),
    locale: NS,
    inject: () => ({ sessions, workspaces, t }),
  }, SessionVaultSettingsItem))

  // 左侧栏「会话保险库」入口 → 主面板（key 与入口 id 相同）。
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    inject: () => ({ sessions, workspaces }),
  }, SessionVaultPage))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 22,
    label: () => t('nav'),
  }, SessionVaultPanelIcon))
}

export default { name, inject, apply }
