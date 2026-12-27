import pkg from '../../package.json' with { type: 'json' }
import { Library, checkRefs, reportInfo, checkMedia } from './library.ts'
import { analyze } from './analyze.ts'
import { Queue } from './sync.ts'
import { onlyInput, ensure, describe, type RequestMsg, type ResponseMsg } from './model.ts'

export type Connection = {
  phase: 'permission' | 'missing' | 'failed' | 'ready'
  checked: number
  detail?: string
  pageHint?: string
}
export type Context = {
  connection?: Connection
  owner: 'agent' | 'workbench'
  account?: string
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
  switch (request.method) {
    case 'status':
      return {
        version: pkg.version,
        ...ctx,
        canSync: !!(ctx.account && (local || (ctx.grantUntil ?? 0) > Date.now())),
        publishing: false,
      }
    case 'draft.list':
      return lib.list(p)
    case 'draft.get':
      return lib.read(p.id, p.includeAssets === true)
    case 'draft.create':
      return (
        await lib.import([p.input], {
          allowDuplicate: p.allowDuplicate === true,
          strict: p.strict === true,
        })
      ).items[0]
    case 'draft.import':
      return lib.import(p.items, { allowDuplicate: p.allowDuplicate === true, strict: p.strict === true })
    case 'draft.validate_many': {
      checkRefs(p.items)
      const results = []
      for (const pair of p.items) {
        const d = await lib.load(pair, true),
          r = analyze(d)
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
      return (await lib.update([{ id: d.id, version: d.version, patch: { assets } }])).items[0]
    }
    case 'draft.update':
      return (await lib.update([{ id: p.id, version: p.version, patch: p.patch }])).items[0]
    case 'draft.update_many':
      return lib.update(p.items)
    case 'draft.duplicate': {
      const d = await lib.load({ id: p.id, version: p.version })
      ensure(!d.trashed, '请先恢复该稿件')
      return (await lib.import([onlyInput(d)], { allowDuplicate: true })).items[0]
    }
    case 'draft.delete':
      return lib.move(p.items, true)
    case 'draft.restore':
      return lib.move(p.items, false)
    case 'draft.validate':
      return lib.check({ id: p.id, input: p.input })
    case 'draft.preview':
      return lib.check({ id: p.id, input: p.input, full: true })
    case 'sync.plan': {
      ensure(
        ctx.account && ctx.account === String(p.account).replace(/^@/, '').toLowerCase(),
        '请先在稿屿侧边栏连接目标 X 账号。',
      )
      return queue.plan(p.items, p.account, ctx.owner)
    }
    case 'sync.run': {
      const account = authorized()
      ensure(account === String(p.account).replace(/^@/, '').toLowerCase(), '账号已更改，请重做检查。')
      return queue.start({ token: p.token, account, ackWarnings: p.ackWarnings === true }, ctx.owner)
    }
    case 'sync.jobs':
      return queue.jobs()
    case 'sync.get':
      return queue.job(p.id)
    case 'sync.cancel':
      return queue.cancel(p.id)
    case 'sync.verify': {
      const d = await lib.get(p.id)
      ensure(!p.job || p.job === d.job, '该记录已被较新的同步取代。')
      if (d.status === 'uncertain' && d.job && ctx.account && d.kind === 'post') {
        ensure(d.version === p.version, '版本已变化')
        return queue.recheck(d.id, d.job, ctx.account)
      }
      ensure(d.remote?.account && d.remote.account === ctx.account, '请连接草稿对应账号。')
      return queue.verify({ id: p.id, version: p.version })
    }
    case 'local.purge':
      if (local && p.confirmed === true) return lib.purge(p.items)
      break
    case 'local.resolve':
      if (local) return queue.resolve({ id: p.id, version: p.version }, p.confirmed)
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
