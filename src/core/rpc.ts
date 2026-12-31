import pkg from '../../package.json' with { type: 'json' }
import { Library, checkRefs, reportInfo, checkMedia } from './library.ts'
import { analyze } from './analyze.ts'
import { Queue } from './sync.ts'
import {
  onlyInput,
  ensure,
  describe,
  isSynced,
  type Summary,
  type RequestMsg,
  type ResponseMsg,
} from './model.ts'

export type Connection = {
  phase: 'permission' | 'missing' | 'failed' | 'waiting' | 'ready'
  checked: number
  detail?: string
  via?: 'viewer' | 'fallback' | 'navigation'
  mediaRoute?: 'page' | 'background'
  pageHint?: string
  previous?: string
  waitingSince?: number
}
export type Context = {
  connection?: Connection
  owner: 'agent' | 'workbench'
  account?: string
  longPosts?: boolean
  sessionMode?: boolean
  grantUntil?: number
  agent: boolean
  active: boolean
  error?: string
}
export async function execute(lib: Library, queue: Queue, request: RequestMsg, ctx: Context) {
  ensure(request && typeof request.method === 'string', '无效的调用')
  const p = request.params ?? {}
  const local = ctx.owner === 'workbench'
  if (!local) ensure(ctx.agent && ctx.active, 'Agent 连接已关闭')
  function authorized() {
    ensure(ctx.account, '请先在稿屿侧边栏连接 X 并核对账号。')
    if (!local)
      ensure((ctx.grantUntil ?? 0) > Date.now(), '请先在稿屿侧边栏为当前账号开启 15 分钟 Agent 写入授权。')
    return ctx.account!
  }
  // Keep stored headers account-neutral. Only adapt the returned view.
  function header(h: Summary) {
    if (ctx.longPosts && h.kind === 'post' && h.weight > 280 && h.weight <= 25000)
      return { ...h, warnings: Math.max(0, h.warnings - 1) }
    return h
  }
  function headers<T extends { items: Summary[] }>(result: T) {
    return { ...result, items: result.items.map(header) }
  }
  function imported(result: Awaited<ReturnType<Library['import']>>) {
    if (!ctx.longPosts) return result
    for (const row of result.items) {
      row.draft = header(row.draft)
      const check = row.check
      if (check.issues.some((i) => i.code === 'long-post')) {
        check.issues = check.issues.filter((i) => i.code !== 'long-post')
        check.warnings--
      }
    }
    return result
  }
  switch (request.method) {
    case 'status':
      return {
        version: pkg.version,
        ...ctx,
        canSync: !!(ctx.account && (local || (ctx.grantUntil ?? 0) > Date.now())),
        publishing: false,
      }
    case 'draft.list':
      return headers(await lib.list(p))
    case 'draft.get':
      return lib.read(p.id, p.includeAssets === true)
    case 'draft.create':
    case 'draft.import': {
      const single = request.method === 'draft.create'
      const result = imported(
        await lib.import(single ? [p.input] : p.items, {
          allowDuplicate: p.allowDuplicate === true,
          strict: p.strict === true,
        }),
      )
      return single ? result.items[0] : result
    }
    case 'draft.validate_many': {
      checkRefs(p.items)
      const results = []
      for (const pair of p.items) {
        const d = await lib.load(pair, true),
          r = analyze(d, ctx.longPosts)
        await checkMedia(d, r)
        results.push({ id: d.id, version: d.version, ...reportInfo(r) })
      }
      return { ok: results.every((v) => v.ok), items: results }
    }
    case 'draft.remove_assets': {
      const d = await lib.load({ id: p.id, version: p.version })
      const r = analyze(d),
        used = new Set([...r.media, r.cover])
      ensure(
        Array.isArray(p.paths) &&
          p.paths.length &&
          p.paths.every((n: string) => d.assets?.some((a) => a.path === n) && !used.has(n)),
        '只能移除已存在且未被引用的图片。',
      )
      const assets = d.assets?.filter((a) => !p.paths.includes(a.path))
      return headers(await lib.update([{ id: d.id, version: d.version, patch: { assets } }])).items[0]
    }
    case 'draft.update':
      return headers(await lib.update([{ id: p.id, version: p.version, patch: p.patch }])).items[0]
    case 'draft.update_many':
      return headers(await lib.update(p.items))
    case 'draft.duplicate': {
      const d = await lib.load({ id: p.id, version: p.version })
      ensure(!d.trashed, '请先恢复该稿件')
      return imported(await lib.import([onlyInput(d)], { allowDuplicate: true })).items[0]
    }
    case 'draft.delete':
      return headers(await lib.move(p.items, true))
    case 'draft.restore':
      return headers(await lib.move(p.items, false))
    case 'draft.validate':
      return lib.check({ id: p.id, input: p.input }, ctx.longPosts)
    case 'draft.preview':
      return lib.check({ id: p.id, input: p.input, full: true }, ctx.longPosts)
    case 'sync.plan': {
      ensure(
        ctx.account && ctx.account === String(p.account).replace(/^@/, '').toLowerCase(),
        '请先在稿屿侧边栏连接目标 X 账号。',
      )
      return queue.plan(p.items, p.account, ctx.owner, ctx.longPosts)
    }
    case 'sync.run': {
      const account = authorized()
      ensure(account === String(p.account).replace(/^@/, '').toLowerCase(), '账号已更改，请重做检查。')
      return queue.start(
        {
          token: p.token,
          account,
          ackWarnings: p.ackWarnings === true,
          continueAccepted: local && p.continueAccepted === true,
        },
        ctx.owner,
      )
    }
    case 'local.planRemaining':
      if (local) {
        ensure(ctx.account, '请先连接原批次的 X 账号。')
        return queue.planRemaining(p.id, ctx.account, ctx.longPosts)
      }
      break
    case 'local.planMedia':
      if (local) {
        ensure(
          ctx.account && ctx.connection?.phase === 'ready' && ctx.connection.mediaRoute === 'page',
          '请保留原账号的 X 首页，在连接设置中重新检测后再检查本稿。',
        )
        return queue.planMedia(p.job, p.id, ctx.account, ctx.longPosts)
      }
      break
    case 'sync.jobs':
      return Promise.all(
        (await queue.jobs()).map((j) => queue.forDisplay(j, !!ctx.longPosts && j.account === ctx.account)),
      )
    case 'sync.get': {
      const j = await queue.job(p.id)
      return queue.forDisplay(j, !!ctx.longPosts && j.account === ctx.account)
    }
    case 'sync.cancel':
      return queue.cancel(p.id)
    case 'sync.verify': {
      const d = await lib.get(p.id)
      ensure(!p.job || p.job === d.job, '该记录已被较新的同步取代。')
      if (
        !d.remote &&
        (d.status === 'uncertain' || isSynced(d.status)) &&
        d.job &&
        ctx.account &&
        d.kind === 'post'
      ) {
        return queue.recheck({ id: d.id, version: p.version }, d.job, ctx.account)
      }
      ensure(d.remote?.account && d.remote.account === ctx.account, '请连接草稿对应账号。')
      return queue.verify({ id: p.id, version: p.version })
    }
    case 'local.purge':
      if (local && p.confirmed === true) return lib.purge(p.items)
      break
    case 'local.recoveryText':
      if (local) return queue.recoveryText(p.id, p.job)
      break
    case 'local.resolve':
      if (local && p.confirmed === true) {
        ensure(!ctx.account || ctx.account === p.account, '当前 X 账号与原记录不同，请先切回原账号。')
        return queue.resolve({ id: p.id, version: p.version }, p.job, p.account, p.outcome)
      }
      break
  }
  throw new Error('此操作不可用。只允许本地稿件管理和 X 草稿同步。')
}
export async function wrap(fn: () => Promise<unknown>): Promise<ResponseMsg> {
  try {
    return { ok: true, result: await fn() }
  } catch (e) {
    return { ok: false, error: describe(e).slice(0, 900) }
  }
}
