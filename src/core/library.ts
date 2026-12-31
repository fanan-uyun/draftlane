import { openDB, type IDBPDatabase, type DBSchema } from 'idb'
import { analyze } from './analyze.ts'
import { buildPayload, type DraftListFormat } from './wire.ts'
import {
  type Input,
  type Draft,
  type Folder,
  folderOf,
  isSynced,
  type Summary,
  type Report,
  type Ref,
  type Status,
  type Receipt,
  normalize,
  onlyInput,
  ensure,
  digest,
  MAX_BATCH,
  MAX_TRANSFER,
  bytesOf,
} from './model.ts'

export type Restriction = 226 | 344
export const isRestriction = (value: unknown): value is Restriction => value === 226 || value === 344
// Old jobs retained the code in a fixed diagnostic, not the response shape.
// This is for display only. It never clears a pending receipt.
export function pastRestriction(notes: { detail: string }[]): Restriction | undefined {
  for (const { detail } of notes) {
    if (detail === '等待写入 X 草稿') break
    const match = /^X 返回(?:协议错误 (226|344)。|错误 (226|344) 和部分结果)/.exec(detail)
    if (match) return Number(match[1] ?? match[2]) as Restriction
  }
}
export type Job = {
  id: string
  created: number
  done?: number
  account: string
  cancelled?: boolean
  remaining?: number
  items: {
    id: string
    name: string
    status: Status
    detail: string
    syncHash?: string
    skipped?: boolean
    sourceHash?: string
    blockedCode?: Restriction
    mediaRoute?: 'page' | 'background'
    listFormat?: DraftListFormat
    lastCheck?: { state: 'missing' | 'multiple' | 'unknown'; checkedCount?: number; at: number }
    // Computed for display. Historical jobs retain their original outcome.
    canReviewMedia?: boolean
    laterSaved?: 'confirmed' | 'verified'
    sentMedia?: string[]
    kind?: Input['kind']
    steps?: { at: number; detail: string; status: Status }[]
    warnings?: string[]
    remote?: Receipt
  }[]
}
type DB = {
  drafts: { key: string; value: Draft }
  headers: { key: string; value: Summary }
  jobs: { key: string; value: Job }
  receipts: { key: string; value: { draft: string; at: number; remote?: Receipt } }
}
interface Schema extends DBSchema, DB {}
// Earlier jobs recorded only the sequence of steps. Absence of a receipt
// alone is never evidence that a request wasn't sent.
export function wasSkipped(row: Job['items'][number]) {
  return (
    row.status === 'local' &&
    !row.remote &&
    !!row.syncHash &&
    (row.skipped === true ||
      (!!row.steps?.length &&
        row.steps[0].status === 'queued' &&
        row.steps.at(-1)?.status === 'local' &&
        row.steps.every((s) => s.status === 'queued' || s.status === 'local')))
  )
}
const deniedDuringUpload = (detail: string, previous?: string) =>
  !!previous?.startsWith('正在上传图片 ') &&
  (detail.startsWith('X 拒绝访问 (403)') || detail.startsWith('X 拒绝图片上传（403）'))

// Editor-only hint. A submission must still match the actual job and fingerprint.
export function draftMediaDenied(d: Draft) {
  return (
    d.status === 'error' &&
    !!d.job &&
    !d.remote &&
    d.history[0]?.detail === d.message &&
    deniedDuringUpload(d.message, d.history[1]?.detail)
  )
}
// Older jobs have only the HTTP status and the immediately preceding step.
// Never mistake a 403 during creation, cover setting or readback for an upload failure.
export function mediaDenied(row: Job['items'][number]) {
  return (
    row.status === 'error' &&
    !row.remote &&
    !!row.steps?.length &&
    row.steps.at(-1)?.status === 'error' &&
    row.steps.at(-1)!.detail === row.detail &&
    row.steps.at(-2)?.status === 'queued' &&
    !row.steps.some((step) => step.status === 'sending') &&
    deniedDuringUpload(row.detail, row.steps.at(-2)?.detail)
  )
}
export type Conn = IDBPDatabase<Schema>
export async function openLibrary(name = 'draftlane-1') {
  return openDB<Schema>(name, 1, {
    upgrade(db) {
      for (const s of ['drafts', 'headers', 'jobs'] as const) db.createObjectStore(s, { keyPath: 'id' })
      db.createObjectStore('receipts')
    },
  })
}
export function note(d: Draft, detail: string, status?: Status) {
  if (status) d.status = status
  d.message = detail
  d.history = [{ at: Date.now(), detail }, ...d.history].slice(0, 40)
  d.updated = Date.now()
}
export function summary(d: Draft, r: Report = analyze(d)): Summary {
  const { id, version, kind, created, updated, trashed, status, hash, message, tags, remote, job } = d
  const snippet = (r.postText || r.blocks.find((b) => b.type === 'p')?.text || d.source)
    .replace(/\s+/g, ' ')
    .slice(0, 150)
  return {
    id,
    version,
    kind,
    created,
    updated,
    trashed,
    status,
    hash,
    message,
    tags,
    remote,
    job,
    name: r.title || snippet.slice(0, 60) || (kind === 'article' ? '未命名文章' : '未命名帖子'),
    snippet,
    errors: r.errors,
    warnings: r.warnings,
    images: r.media.length,
    weight: r.weight,
    size: d.source.length,
  }
}
export function checkRefs(items: Ref[]) {
  ensure(
    Array.isArray(items) && items.length > 0 && items.length <= MAX_BATCH,
    '每批请选择 1 至 ' + MAX_BATCH + ' 份稿件',
  )
  ensure(
    items.every((r) => typeof r?.id === 'string' && Number.isSafeInteger(r?.version)),
    '需要每份稿件的 id 和 version',
  )
  ensure(new Set(items.map((r) => r.id)).size === items.length, '不能重复指定稿件')
}
export async function checkMedia(d: Input, r: Report) {
  if (!r.ok) return
  // Chrome also decodes actual bytes. Node preflight checks file headers, sizes and paths.
  if (typeof createImageBitmap === 'function') {
    for (const path of new Set([...r.media, ...(r.cover ? [r.cover] : [])])) {
      const a = d.assets?.find((a) => a.path === path)
      ensure(a, '缺少图片 ' + path)
      const { bytes, mime } = bytesOf(a)
      try {
        const image = await createImageBitmap(new Blob([bytes], { type: mime }))
        image.close()
      } catch {
        r.issues.push({ code: 'image-decode', severity: 'error', message: '图片无法解码 ' + path })
        r.errors++
        r.ok = false
      }
    }
  }
  if (r.ok)
    buildPayload(
      r,
      r.media.map((_, i) => String(i + 1)),
    )
}
async function fingerprint(d: Input, r: Report) {
  const assets = [...new Set([...r.media, ...(r.cover ? [r.cover] : [])])].map((path) =>
    d.assets?.find((a) => a.path === path),
  )
  // Ignore display-only tags and unused files when detecting duplicate imports.
  return digest([d.kind, d.format, d.source, d.title, d.cover, d.quote, d.attachments, assets])
}
export async function syncHash(d: Draft, r: Report) {
  const paths = [...r.media, r.cover].filter(Boolean)
  const media = paths.map((path) => d.assets?.find((a) => a.path === path)?.data)
  return digest([
    d.kind,
    buildPayload(
      r,
      r.media.map((_, i) => String(i + 1)),
    ),
    media,
    !!r.cover,
  ])
}
export function reportInfo(r: Report) {
  const { title, kind, ok, errors, warnings, weight, media, cover, stats, issues } = r
  return {
    title,
    kind,
    ok,
    errors,
    warnings,
    weight,
    media,
    cover,
    stats,
    issues,
    layout: r.layout,
    blockCount: r.blocks.length,
  }
}
export class Library {
  db: Conn
  changed: () => void
  tail = Promise.resolve()
  constructor(db: Conn, onChange = () => {}) {
    this.db = db
    this.changed = onChange
  }
  write<T>(op: () => Promise<T>): Promise<T> {
    const next = this.tail.then(op)
    this.tail = next.then(
      () => {},
      () => {},
    )
    return next
  }
  async get(id: string) {
    ensure(typeof id === 'string' && id, '需要本地稿件编号')
    const d = await this.db.get('drafts', id)
    ensure(d, '没有找到这份本地稿件')
    return d
  }
  // Use prior saves as a reminder preference only, never as proof of X permissions.
  async hasLongPostHistory(account: string) {
    const headers = await this.db.getAll('headers')
    for (const h of headers) {
      if (h.kind !== 'post' || h.weight <= 280 || h.trashed || !isSynced(h.status) || !h.job) continue
      const j = await this.db.get('jobs', h.job)
      if (j?.account === account && j.items.some((row) => row.id === h.id && isSynced(row.status)))
        return true
    }
    return false
  }
  async list(
    p: {
      kind?: string
      q?: string
      status?: string
      folder?: Folder
      focusId?: string
      trashed?: boolean
      limit?: number
      offset?: number
    } = {},
  ) {
    const q = (p.q ?? '').toLocaleLowerCase().trim()
    ensure(p.folder == null || p.folder === 'drafts' || p.folder === 'created', '无效的草稿目录')
    const headers = await this.db.getAll('headers')
    const counts = { drafts: 0, created: 0 }
    for (const h of headers) if (!h.trashed) counts[folderOf(h.status)]++
    const found = headers
      .filter(
        (h) =>
          !!h.trashed === !!p.trashed &&
          (!p.folder || p.folder === folderOf(h.status)) &&
          (!p.kind || p.kind === h.kind) &&
          (!p.status || p.status === h.status) &&
          (!q || [h.name, h.snippet, ...(h.tags ?? [])].join('\n').toLocaleLowerCase().includes(q)),
      )
      .sort((a, b) => b.updated - a.updated)
    const start = Math.max(0, p.offset ?? 0)
    const focus = p.focusId
      ? headers.find((h) => h.id === p.focusId && !!h.trashed === !!p.trashed)
      : undefined
    return {
      total: found.length,
      items: found.slice(start, start + Math.min(p.limit ?? 200, 2000)),
      counts,
      focus,
    }
  }
  async load(r: Ref, allowBusy = false) {
    const d = await this.get(r.id)
    ensure(d.version === r.version, '版本已变化，请重新读取再操作。当前版本 ' + d.version)
    if (!allowBusy) ensure(!['queued', 'sending'].includes(d.status), '这份稿件正在同步，请稍后操作。')
    return d
  }
  async save(ds: Draft[], headers?: Summary[]) {
    const hs = headers ?? ds.map((d) => summary(d))
    const tx = this.db.transaction(['drafts', 'headers'], 'readwrite')
    await Promise.all([
      ...ds.map((d) => tx.objectStore('drafts').put(d)),
      ...hs.map((h) => tx.objectStore('headers').put(h)),
      tx.done,
    ])
    this.changed()
    return hs
  }
  import(items: Input[], options: { allowDuplicate?: boolean; strict?: boolean } = {}) {
    return this.write(async () => {
      ensure(
        Array.isArray(items) && items.length >= 1 && items.length <= MAX_BATCH,
        '每批支持 1 至 ' + MAX_BATCH + ' 份稿件',
      )
      ensure(JSON.stringify(items).length <= MAX_TRANSFER, '导入内容过大，请按每批 44 MiB 编码数据拆分')
      const existing = new Map(
        (await this.db.getAll('headers')).filter((h) => !h.trashed).map((h) => [h.hash, h]),
      )
      const rows = []
      const docs: Draft[] = [],
        headers: Summary[] = []
      for (const item of items) {
        const input = normalize(item),
          r = analyze(input)
        await checkMedia(input, r)
        ensure(
          !options.strict || r.ok,
          '严格导入已取消，未写入任何稿件。' +
            (r.issues.find((i) => i.severity === 'error')?.message ?? ''),
        )
        const hash = await fingerprint(input, r),
          match = existing.get(hash)
        if (match && !options.allowDuplicate) {
          rows.push({ duplicate: true, draft: match, check: reportInfo(r) })
          continue
        }
        const d: Draft = {
          ...input,
          id: crypto.randomUUID(),
          hash,
          version: 1,
          created: Date.now(),
          updated: Date.now(),
          status: 'local',
          history: [],
          message: '',
        }
        note(d, r.ok ? '已存入本地草稿库' : '已存本地，修复错误后可同步')
        const h = summary(d, r)
        existing.set(hash, h)
        docs.push(d)
        headers.push(h)
        rows.push({ duplicate: false, draft: h, check: reportInfo(r) })
      }
      if (docs.length) await this.save(docs, headers)
      return { added: docs.length, skipped: rows.length - docs.length, items: rows }
    })
  }
  update(items: Array<Ref & { patch: Partial<Input> }>) {
    return this.write(async () => {
      checkRefs(items)
      ensure(JSON.stringify(items).length <= MAX_TRANSFER, '批量修改数据过大')
      const docs: Draft[] = [],
        headers: Summary[] = []
      for (const item of items) {
        const d = await this.load(item)
        ensure(!d.trashed, '请先恢复稿件')
        ensure(d.status !== 'uncertain', '上次建稿结果未知，请先在稿屿侧边栏核实。')
        ensure(
          item.patch &&
            typeof item.patch === 'object' &&
            Object.keys(item.patch).length > 0 &&
            Object.keys(item.patch).every((k) => k in onlyInput(d) && Object.hasOwn(onlyInput(d), k)),
          '只允许更新稿件内容、类型、素材和标签。',
        )
        const input = normalize({ ...onlyInput(d), ...item.patch }),
          r = analyze(input)
        await checkMedia(input, r)
        const hash = await fingerprint(input, r)
        const changed = d.hash !== hash
        ensure(!(d.remote && input.kind !== d.kind), '已有 X 记录的稿件请先创建副本再切换类型。')
        Object.assign(d, input, { hash, version: d.version + 1 })
        if (changed)
          note(d, d.remote ? '本地已修改，原 X 草稿保持不变。新版本需另存。' : '已保存修改', 'local')
        docs.push(d)
        headers.push(summary(d, r))
      }
      return { items: await this.save(docs, headers) }
    })
  }
  move(items: Ref[], trash: boolean) {
    return this.write(async () => {
      checkRefs(items)
      const docs = []
      for (const r of items) {
        const d = await this.load(r)
        ensure(!!d.trashed !== trash, '稿件状态已变化，请刷新后再试。')
        d.trashed = trash ? Date.now() : undefined
        d.version++
        d.updated = Date.now()
        docs.push(d)
      }
      return { items: await this.save(docs) }
    })
  }
  purge(items: Ref[]) {
    return this.write(async () => {
      checkRefs(items)
      for (const r of items) {
        const d = await this.load(r)
        ensure(d.trashed && d.status !== 'uncertain', '只能移除回收站内没有待核实结果的草稿。')
      }
      const tx = this.db.transaction(['drafts', 'headers'], 'readwrite')
      for (const { id } of items) {
        void tx.objectStore('drafts').delete(id)
        void tx.objectStore('headers').delete(id)
      }
      await tx.done
      this.changed()
      return { removed: items.length }
    })
  }
  async read(id: string, includeAssets = false) {
    const d = await this.get(id)
    if (includeAssets) return d
    return { ...d, assets: d.assets?.map((a) => ({ path: a.path, encodedSize: a.data.length })) }
  }
  async check(p: { id?: string; input?: Input; full?: boolean }, longPosts = false) {
    const input = p.id ? await this.get(p.id) : normalize(p.input!)
    const r = analyze(input, longPosts)
    await checkMedia(input, r)
    return p.full ? r : reportInfo(r)
  }
}
