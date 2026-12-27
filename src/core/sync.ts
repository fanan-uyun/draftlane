import {
  type Asset,
  type Draft,
  type Kind,
  type Ref,
  type Status,
  describe,
  ensure,
  validId,
} from './model.ts'
import { type Job, Library, checkMedia, checkRefs, note, reportInfo, summary, syncHash } from './library.ts'
import { analyze } from './analyze.ts'
import { buildPayload, receiptURL, type Payload, type PostPayload, type Match } from './wire.ts'

// The only actions the web adapter can perform. No generic request, tweet or publish endpoint.
export interface Site {
  account(): Promise<string>
  upload(handle: string, asset: Asset): Promise<string>
  create(handle: string, body: Payload): Promise<string>
  cover(handle: string, id: string, media: string): Promise<void>
  lookup?(handle: string, body: PostPayload): Promise<Match>
  verify(handle: string, id: string, body: Payload, cover?: string): Promise<string>
}
export class Declined extends Error {}
export function accountName(account: string) {
  ensure(typeof account === 'string' && /^@?[A-Za-z0-9_]{1,15}$/.test(account), '请先连接并核对 X 账号')
  return account.replace(/^@/, '').toLowerCase()
}
type Row = Ref & {
  name: string
  kind: Kind
  hash: string
  reason: string
  check: ReturnType<typeof reportInfo>
}
export type Plan = {
  token: string
  expires: number
  account: string
  ready: boolean
  warnings: number
  rows: Row[]
  owner: string
}
type Action = { token: string; account: string; ackWarnings?: boolean }
export class Queue {
  lib: Library
  site: Site
  plans = new Map<string, Plan>()
  running?: Promise<void>
  onProgress?: (j: Job) => void
  stop = new Set<string>()
  constructor(lib: Library, site: Site) {
    this.lib = lib
    this.site = site
  }
  async jobs() {
    return (await this.lib.db.getAll('jobs')).sort((a, b) => b.created - a.created).slice(0, 50)
  }
  async job(id: string) {
    const j = await this.lib.db.get('jobs', id)
    ensure(j, '找不到该批次')
    return j
  }
  async cancel(id: string) {
    const j = await this.job(id)
    if (!j.done) this.stop.add(id)
    return {
      id,
      done: !!j.done,
      message: j.done ? '该批次已结束' : '已请求取消后续项目，正在写入的稿件会完成当前操作。',
    }
  }
  async recover() {
    for (const j of await this.lib.db.getAll('jobs')) {
      if (j.done) continue
      for (const row of j.items) {
        if (!['queued', 'sending'].includes(row.status)) continue
        const d = await this.lib.db.get('drafts', row.id)
        if (!d || d.job !== j.id) continue
        const status = d.remote ? 'partial' : d.status === 'queued' ? 'local' : 'uncertain'
        const reason = d.remote
          ? '中途断开，已记录 X 编号，请回读。'
          : status === 'local'
            ? '本次尚未发送，可重新检查。'
            : '连接中断，不能确定是否建稿。请核对 X 草稿箱，禁止直接重发。'
        await this.record(d, j, status, reason)
      }
      j.done = Date.now()
      await this.lib.db.put('jobs', j)
      this.onProgress?.(j)
    }
  }
  async plan(items: Ref[], account: string, owner: string): Promise<Plan> {
    checkRefs(items)
    const handle = accountName(account),
      rows: Row[] = [],
      seen = new Set<string>()
    for (const pair of items) {
      const d = await this.lib.load(pair),
        r = analyze(d)
      await checkMedia(d, r)
      const hash = r.ok ? await syncHash(d, r) : ''
      let reason = ''
      if (d.trashed) reason = '请先恢复本地稿件。'
      else if (d.status === 'uncertain') reason = '上次结果未知，请先核实。'
      else if (d.status === 'present') reason = '此稿已同步，请勿重发。'
      else if (d.remote)
        reason =
          d.status === 'local'
            ? '原稿已有 X 记录，请将修改版另存为副本。'
            : '已有 X 草稿，请直接回读或打开。'
      else if (!r.ok) reason = '请处理检查错误。'
      else if (seen.has(hash)) reason = '同一批次有内容相同的草稿。'
      else if (await this.lib.db.get('receipts', handle + ':' + hash))
        reason = '此账号已有相同内容的发送记录，请核对 X 草稿箱。'
      seen.add(hash)
      rows.push({
        id: d.id,
        version: d.version,
        kind: d.kind,
        name: summary(d, r).name,
        hash,
        reason,
        check: reportInfo(r),
      })
    }
    const token = crypto.randomUUID()
    const plan = {
      token,
      account: handle,
      ready: rows.every((i) => !i.reason),
      rows,
      owner,
      expires: Date.now() + 5 * 60000,
      warnings: rows.reduce((sum, i) => sum + i.check.warnings, 0),
    }
    for (const [id, p] of this.plans) if (p.expires < Date.now()) this.plans.delete(id)
    if (this.plans.size >= 40) this.plans.delete(this.plans.keys().next().value!)
    if (plan.ready) this.plans.set(token, structuredClone(plan))
    return plan
  }
  async start(p: Action, owner: string) {
    const plan = this.plans.get(p.token)
    ensure(
      plan && plan.owner === owner && plan.expires >= Date.now(),
      '检查已过期或批次已提交，请重新检查。',
    )
    ensure(plan.account === accountName(p.account), 'X 账号与检查时不同')
    ensure(!plan.warnings || p.ackWarnings === true, '需明确确认本批次的预检警告')
    this.plans.delete(p.token)
    ensure(!this.running, '已有批次正在同步。')
    const current = accountName(await this.site.account())
    ensure(plan.account === current, 'X 当前登录账号已切换，请重新连接。')
    return this.lib.write(async () => {
      ensure(!this.running, '已有批次正在同步。')
      ensure(plan.expires >= Date.now(), '检查已过期，请重新检查。')
      const j: Job = { id: crypto.randomUUID(), created: Date.now(), account: plan.account, items: [] }
      const ds: Draft[] = []
      for (const r of plan.rows) {
        const d = await this.lib.load(r)
        ensure(
          !d.trashed &&
            !d.remote &&
            d.status !== 'uncertain' &&
            !(await this.lib.db.get('receipts', current + ':' + r.hash)),
          '稿件已同步、状态有变或需人工核实。',
        )
        note(d, '等待写入 X 草稿', 'queued')
        d.job = j.id
        ds.push(d)
        j.items.push({
          id: d.id,
          name: r.name,
          kind: d.kind,
          detail: d.message,
          status: d.status,
          warnings: r.check.issues
            .filter((i) => i.severity === 'warn')
            .map((i) => i.message)
            .slice(0, 20),
          steps: [{ at: Date.now(), detail: '已核对 @' + current + ' 和稿件格式', status: 'queued' }],
        })
      }
      const tx = this.lib.db.transaction(['jobs', 'headers', 'drafts'], 'readwrite')
      void tx.objectStore('jobs').put(j)
      for (const d of ds) {
        void tx.objectStore('drafts').put(d)
        void tx.objectStore('headers').put(summary(d))
      }
      await tx.done
      this.lib.changed()
      this.onProgress?.(j)
      const result = structuredClone(j)
      this.running = this.work(j, plan)
        .catch(async () => {
          await this.recover()
        })
        .finally(() => {
          this.running = undefined
          this.stop.delete(j.id)
        })
      return result
    })
  }
  async record(d: Draft, j: Job, status: Status, detail: string, ledger?: string) {
    note(d, detail, status)
    const row = j.items.find((i) => i.id === d.id)!
    Object.assign(row, { status, detail, remote: d.remote })
    row.steps?.push({ at: Date.now(), detail, status })
    const h = summary(d)
    const tx = this.lib.db.transaction(['jobs', 'headers', 'drafts', 'receipts'], 'readwrite')
    void tx.objectStore('jobs').put(j)
    void tx.objectStore('drafts').put(d)
    void tx.objectStore('headers').put(h)
    if (ledger)
      void tx.objectStore('receipts').put({ draft: d.id, at: Date.now(), remote: d.remote }, ledger)
    await tx.done
    this.lib.changed()
    this.onProgress?.(j)
  }
  async work(j: Job, plan: Plan) {
    let halted = ''
    for (const row of plan.rows) {
      const d = await this.lib.get(row.id)
      if (this.stop.has(j.id) || halted) {
        j.cancelled = true
        await this.record(d, j, 'local', halted || '已取消，未提交本稿。')
        continue
      }
      const ledger = j.account + ':' + row.hash
      let attempted = false
      let sent: PostPayload | undefined
      try {
        const r = analyze(d)
        ensure(
          row.version === d.version && d.job === j.id && r.ok && (await syncHash(d, r)) === row.hash,
          '同步内容与检查结果不匹配',
        )
        const handle = j.account,
          ids = new Map<string, string>()
        const paths = [...new Set([...r.media, ...(r.cover ? [r.cover] : [])])]
        for (const path of paths) {
          if (this.stop.has(j.id)) break
          await this.record(
            d,
            j,
            'queued',
            '正在上传图片 ' + (ids.size + 1) + ' / ' + paths.length + ' · ' + path.split('/').at(-1),
          )
          const media = await this.site.upload(
            handle,
            d.assets!.find((a) => a.path === path)!,
          )
          ensure(validId(media), '图片上传未返回有效编号')
          ids.set(path, media)
        }
        if (this.stop.has(j.id)) {
          j.cancelled = true
          await this.record(d, j, 'local', '已取消，未创建草稿。')
          continue
        }
        const media = r.media.map((a) => ids.get(a)!),
          cover = r.cover ? ids.get(r.cover) : undefined
        const body = buildPayload(r, media)
        if ('post_tweet_request' in body) {
          sent = body
          j.items.find((i) => i.id === d.id)!.sentMedia = media
        }
        // Sending is durable BEFORE invoking create. A worker restart must not replay it.
        await this.record(d, j, 'sending', '正在创建 X 草稿', ledger)
        attempted = true
        const id = await this.site.create(handle, body)
        ensure(validId(id), '未获得可靠的草稿编号。')
        d.remote = {
          account: handle,
          id,
          at: Date.now(),
          url: receiptURL(d.kind, id),
          hash: row.hash,
          cover,
          media,
        }
        await this.record(d, j, 'sending', cover ? '已建稿，正在设置封面' : '已建稿，正在回读', ledger)
        if (cover) {
          await this.site.cover(handle, id, cover)
          await this.record(d, j, 'sending', '封面已设置，正在回读')
        }
        const why = await this.site.verify(handle, id, body, cover)
        if (!why) d.remote.checked = Date.now()
        else halted = '上一份稿件未通过回读，已停止后续写入。'
        await this.record(d, j, why ? 'saved' : 'verified', why || '已按编号回读，正文和结构匹配。', ledger)
      } catch (e) {
        const detail = describe(e).slice(0, 240)
        if (d.remote) {
          await this.record(d, j, 'partial', '已建稿，后续步骤未完成。' + detail, ledger)
        } else if (attempted && !(e instanceof Declined)) {
          if (sent && this.site.lookup) {
            await this.record(d, j, 'sending', '未收到可识别编号，正在只读核对 X 草稿箱', ledger)
            const result = await this.reconcile(d, j, ledger, sent, detail)
            if (result) continue
          } else await this.record(d, j, 'uncertain', '未收到建稿确认。' + detail, ledger)
        } else {
          if (attempted) await this.lib.db.delete('receipts', ledger)
          await this.record(d, j, 'error', detail)
        }
        halted = '上一个项目发生异常，已停止后续写入。'
      }
    }
    j.done = Date.now()
    await this.lib.db.put('jobs', j)
    this.lib.changed()
    this.onProgress?.(j)
  }
  private async reconcile(d: Draft, j: Job, ledger: string, body: PostPayload, reason = '') {
    let found: Match
    try {
      found = await this.site.lookup!(j.account, body)
    } catch (e) {
      found = { state: 'unknown', detail: describe(e).slice(0, 180) }
    }
    if (found.state !== 'found') {
      await this.record(d, j, 'uncertain', reason + ' ' + found.detail, ledger)
      return false
    }
    const byId = validId(found.id)
    if (byId) {
      const id = found.id!
      d.remote = {
        account: j.account,
        id,
        at: j.created,
        checked: Date.now(),
        url: receiptURL('post', id),
        hash: ledger.slice(j.account.length + 1),
        media: body.post_tweet_request.media_ids,
      }
    }
    const evidence =
      found.source === 'page' ? 'X 未发送帖子页面显示完整同文。' : '已在 X 草稿列表核对正文和附件。'
    await this.record(
      d,
      j,
      byId ? 'verified' : 'present',
      evidence + (byId ? '已补回草稿编号。' : '已确认内容存在，未取得编号。'),
      ledger,
    )
    return true
  }
  recheck(id: string, jobId: string, account: string) {
    return this.lib.write(async () => {
      const d = await this.lib.get(id)
      ensure(
        !d.trashed && d.job === jobId && d.status === 'uncertain' && !d.remote && d.kind === 'post',
        '只可核对当前待确认的帖子。',
      )
      const j = await this.job(jobId)
      ensure(j.done && account === j.account && this.site.lookup, '请先连接这条帖子对应的 X 账号。')
      const row = j.items.find((i) => i.id === d.id)
      ensure(row?.status === 'uncertain', '这条记录已处理。')
      const r = analyze(d),
        media = row.sentMedia ?? []
      ensure(r.ok && media.length === r.media.length, '旧记录未保留上传的图片编号，无法自动校验附件。')
      const ledger = j.account + ':' + (await syncHash(d, r))
      const entry = await this.lib.db.get('receipts', ledger)
      ensure(entry?.draft === d.id && !entry.remote, '原稿或回执已经变化，已停止核对。')
      await this.reconcile(d, j, ledger, buildPayload(r, media) as PostPayload)
      return summary(d)
    })
  }
  verify(pair: Ref) {
    return this.lib.write(async () => {
      const d = await this.lib.load(pair),
        remote = d.remote
      ensure(remote && !d.trashed, '没有可回读的草稿编号')
      const r = analyze(d)
      ensure(
        r.ok && (await syncHash(d, r)) === remote.hash,
        '本地稿件已修改，不能把当前内容视作历史版本进行校验。',
      )
      const msg = await this.site.verify(
        remote.account,
        remote.id,
        buildPayload(r, remote.media ?? []),
        remote.cover,
      )
      remote.checked = msg ? undefined : Date.now()
      const detail = msg || '已重新回读，正文和结构匹配。'
      if (d.job) {
        const j = await this.job(d.job)
        ensure(j.done, '请等待本批次完成。')
        await this.record(d, j, msg ? 'saved' : 'verified', detail, remote.account + ':' + remote.hash)
        return summary(d)
      }
      note(d, detail, msg ? 'saved' : 'verified')
      return (await this.lib.save([d]))[0]
    })
  }
  // Only the extension UI, never an agent, can resolve an uncertain creation.
  resolve(pair: Ref, confirmed: boolean) {
    return this.lib.write(async () => {
      const d = await this.lib.load(pair)
      ensure(
        confirmed === true && d.status === 'uncertain' && d.job && !d.remote,
        '仅可解锁已核对未保存的草稿。',
      )
      const j = await this.job(d.job)
      const key = j.account + ':' + (await syncHash(d, analyze(d)))
      const entry = await this.lib.db.get('receipts', key)
      if (entry) {
        ensure(entry.draft === d.id && !entry.remote, '已有成功记录，不能重发。')
        await this.lib.db.delete('receipts', key)
      }
      d.version++
      note(d, '已手动确认 X 无此草稿，可以重新检查。', 'local')
      return (await this.lib.save([d]))[0]
    })
  }
}
