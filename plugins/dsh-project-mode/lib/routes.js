/**
 * 宿主路由：`/project-mode/*`，同源 fetch 调用（与工作区既有插件一致的做法：
 * 不引入 typert RPC 层）。
 *
 *   GET    /project-mode/state     配置页数据：模式名册、项目列表、映射、孤儿映射、最近一次应用
 *   PUT    /project-mode/mapping   { workspaceId, presetId } 新增/修改；presetId=null 等价删除
 *   DELETE /project-mode/mapping   { workspaceId } 删除映射（该项目恢复跟随全局默认）
 *
 * 所有端点都返回 JSON；失败一律 `{ ok: false, error: { code, message } }`，
 * 让界面能把原因显示成一行字，而不是白屏。
 */
import { setMapping } from './state.js'

/** 路由前缀（客户端半与服务端注册共用）。 */
export const ROUTE_PREFIX = '/project-mode'

/** 写一行 JSON 响应。 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** 读请求体 JSON；空体当作 `{}`。 */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      if (tooLarge) return
      size += chunk.length
      if (size > 1_000_000) {
        // 不立刻 destroy：先把剩余字节丢弃到 end，让调用方还能回一个 413 JSON 信封。
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('请求体过大（上限 1 MB）')
        error.code = 'too-large'
        reject(error)
        return
      }
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 读取模式名册与全局默认。
 * 优先 `remoteExportList()`（带 isDefault），缺席时退回 `list()`。
 */
export async function readPresetRoster(ctx) {
  const presets = ctx.get?.('agentPresets')
  if (presets === undefined || presets === null) {
    return { available: false, presets: [], defaultPresetId: null, error: null }
  }
  let rows = []
  try {
    if (typeof presets.remoteExportList === 'function') {
      const roster = await presets.remoteExportList()
      rows = Array.isArray(roster?.presets) ? roster.presets : []
    } else if (typeof presets.list === 'function') {
      rows = await presets.list()
    }
  } catch (error) {
    return {
      available: true,
      presets: [],
      defaultPresetId: null,
      error: `读取模式名册失败：${errorMessage(error)}`,
    }
  }
  const list = (Array.isArray(rows) ? rows : [])
    .filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id.length > 0)
    .map((row) => ({
      id: row.id,
      name: typeof row.name === 'string' && row.name.length > 0 ? row.name : row.id,
      description: typeof row.description === 'string' ? row.description : '',
      broken: typeof row.broken === 'string' && row.broken.length > 0 ? row.broken : null,
      isDefault: row.isDefault === true,
    }))
  return {
    available: true,
    presets: list,
    defaultPresetId: list.find((row) => row.isDefault)?.id ?? null,
    error: null,
  }
}

/** 读取项目（工作区）列表，附主目录路径供界面显示。 */
export function readWorkspaces(ctx) {
  const registry = ctx.get?.('workspaceRegistry')
  if (registry === undefined || registry === null) {
    return { available: false, workspaces: [], error: null }
  }
  try {
    const rows = typeof registry.list === 'function' ? registry.list() : []
    const workspaces = (Array.isArray(rows) ? rows : [])
      .filter((workspace) => workspace !== null && typeof workspace === 'object' && typeof workspace.id === 'string' && workspace.id.length > 0)
      .map((workspace) => {
        let path = ''
        try {
          const resolved = registry.environments?.mainDirectory?.(workspace.defaultEnvironmentId)
          if (typeof resolved === 'string') path = resolved
        } catch {
          // 环境读不到时路径留空，不影响映射编辑
        }
        return {
          id: workspace.id,
          title: typeof workspace.title === 'string' && workspace.title.length > 0 ? workspace.title : workspace.id,
          path,
        }
      })
    return { available: true, workspaces, error: null }
  } catch (error) {
    return { available: true, workspaces: [], error: `读取项目列表失败：${errorMessage(error)}` }
  }
}

/**
 * 配置页数据。
 * `mappings` 只列仍存在的项目；`orphaned` 列项目已删除的残留映射（仅在项目列表可用时判定）。
 */
export async function buildStatePayload({ ctx, store }) {
  const { state, warning } = store.read()
  const roster = await readPresetRoster(ctx)
  const workspaceInfo = readWorkspaces(ctx)
  const presetById = new Map(roster.presets.map((preset) => [preset.id, preset]))
  const known = new Set(workspaceInfo.workspaces.map((workspace) => workspace.id))
  const mappings = []
  const orphaned = []
  for (const [workspaceId, presetId] of Object.entries(state.mappings ?? {})) {
    const preset = presetById.get(presetId) ?? null
    const row = {
      workspaceId,
      presetId,
      presetName: preset?.name ?? presetId,
      valid: preset !== null && preset.broken === null,
    }
    if (workspaceInfo.available && !known.has(workspaceId)) orphaned.push(row)
    else mappings.push(row)
  }
  return {
    ok: true,
    services: {
      agentPresets: roster.available,
      workspaceRegistry: workspaceInfo.available,
    },
    warning: warning ?? null,
    presets: roster.presets,
    defaultPresetId: roster.defaultPresetId,
    presetsError: roster.error,
    workspaces: workspaceInfo.workspaces,
    workspacesError: workspaceInfo.error,
    mappings,
    orphaned,
    lastApply: state.lastApply,
  }
}

/**
 * 建路由处理函数。
 * @param deps.ctx 宿主 ctx
 * @param deps.store 状态存储
 */
export function createRoutes({ ctx, store }) {
  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const suffix = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname.slice(ROUTE_PREFIX.length) : url.pathname
    try {
      if (suffix === '/state' && req.method === 'GET') {
        sendJson(res, 200, await buildStatePayload({ ctx, store }))
        return
      }

      if (suffix === '/mapping' && (req.method === 'PUT' || req.method === 'DELETE')) {
        let body
        try {
          body = await readJson(req)
        } catch (error) {
          const tooLarge = error !== null && typeof error === 'object' && error.code === 'too-large'
          sendJson(res, tooLarge ? 413 : 400, {
            ok: false,
            error: tooLarge
              ? { code: 'too-large', message: errorMessage(error) }
              : { code: 'invalid-json', message: `请求体不是合法 JSON：${errorMessage(error)}` },
          })
          return
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: { code: 'invalid', message: '请求体必须是 JSON 对象' } })
          return
        }
        const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : ''
        if (workspaceId.length === 0) {
          sendJson(res, 400, { ok: false, error: { code: 'invalid', message: '缺少 workspaceId' } })
          return
        }
        const rawPreset = req.method === 'DELETE' ? null : body.presetId
        if (rawPreset !== undefined && rawPreset !== null && typeof rawPreset !== 'string') {
          sendJson(res, 400, { ok: false, error: { code: 'invalid', message: 'presetId 必须是字符串或 null' } })
          return
        }
        const presetId = typeof rawPreset === 'string' && rawPreset.trim().length > 0 ? rawPreset.trim() : null

        // 只有「设置映射」才要求项目仍存在；删除（含已删除项目的残留映射）不需要。
        if (presetId !== null) {
          const registry = ctx.get?.('workspaceRegistry')
          const workspace = registry !== undefined && registry !== null && typeof registry.get === 'function'
            ? registry.get(workspaceId)
            : undefined
          if (workspace === undefined || workspace === null) {
            sendJson(res, 400, { ok: false, error: { code: 'unknown-workspace', message: '项目不存在（可能已被删除），请刷新后重试' } })
            return
          }
          const roster = await readPresetRoster(ctx)
          if (!roster.available) {
            sendJson(res, 503, { ok: false, error: { code: 'no-presets', message: '当前宿主没有可用的模式注册表，无法设置项目模式' } })
            return
          }
          if (roster.error !== null) {
            sendJson(res, 500, { ok: false, error: { code: 'roster-unavailable', message: roster.error } })
            return
          }
          const target = roster.presets.find((preset) => preset.id === presetId)
          if (target === undefined) {
            sendJson(res, 400, { ok: false, error: { code: 'unknown-preset', message: `模式「${presetId}」不存在，请刷新后重试` } })
            return
          }
          if (target.broken !== null) {
            sendJson(res, 400, { ok: false, error: { code: 'broken-preset', message: `模式「${target.name}」当前加载失败，不能设为项目默认` } })
            return
          }
        }

        store.update((state) => setMapping(state, workspaceId, presetId))
        sendJson(res, 200, await buildStatePayload({ ctx, store }))
        return
      }

      sendJson(res, 404, { ok: false, error: { code: 'not-found', message: `未知接口：${req.method} ${suffix}` } })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: { code: 'internal', message: errorMessage(error) } })
    }
  }
  return { handler }
}
