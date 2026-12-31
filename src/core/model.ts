export type Kind = 'article' | 'post'
export type Asset = { path: string; data: string }
export type Input = {
  kind: Kind
  source: string
  format?: 'text' | 'markdown'
  title?: string
  cover?: string
  quote?: string
  assets?: Asset[]
  tags?: string[]
  attachments?: string[]
}
export type Status =
  | 'local'
  | 'queued'
  | 'sending'
  | 'error'
  | 'uncertain'
  | 'present'
  | 'confirmed'
  | 'partial'
  | 'saved'
  | 'verified'
export const isSynced = (status: Status) =>
  status === 'verified' || status === 'present' || status === 'confirmed'
export type Folder = 'drafts' | 'created'
// Classify the current revision. A later local edit needs attention again;
// any previous X receipt still protects it from being sent twice.
export const folderOf = (status: Status): Folder =>
  isSynced(status) || status === 'saved' || status === 'partial' ? 'created' : 'drafts'
export type Receipt = {
  id: string
  url: string
  account: string
  at: number
  hash: string
  cover?: string
  media?: string[]
  checked?: number
}
export type Note = { at: number; detail: string }
export type Draft = Input & {
  id: string
  version: number
  hash: string
  created: number
  updated: number
  trashed?: number
  status: Status
  history: Note[]
  remote?: Receipt
  message: string
  job?: string
}
export type Issue = { code: string; severity: 'error' | 'warn' | 'info'; message: string; line?: number }
export type Style = 'Bold' | 'Italic' | 'Strikethrough'
export type Run = { text: string; styles?: Style[]; href?: string; underline?: boolean; code?: boolean }
export type Block = {
  type: 'p' | 'h1' | 'h2' | 'quote' | 'ul' | 'ol' | 'code' | 'table' | 'image' | 'hr' | 'tweet' | 'caption'
  text: string
  runs?: Run[]
  line: number
  asset?: string
  imageName?: string
  tweet?: string
  lang?: string
  cells?: string[][]
  index?: number
}
type View = { width: number; scroll: { line: number; type: string; required: number }[] }
export type Layout = { method: 'canvas' | 'estimate'; phone: View; desktop: View }
export type Report = {
  postLimit?: number
  layout: Layout
  kind: Kind
  title: string
  blocks: Block[]
  issues: Issue[]
  media: string[]
  cover?: string
  postText: string
  weight: number
  stats: Record<string, number>
  errors: number
  warnings: number
  ok: boolean
}
export type Summary = Pick<
  Draft,
  | 'id'
  | 'version'
  | 'kind'
  | 'hash'
  | 'created'
  | 'updated'
  | 'trashed'
  | 'status'
  | 'message'
  | 'remote'
  | 'tags'
  | 'job'
> & {
  name: string
  snippet: string
  errors: number
  warnings: number
  images: number
  weight: number
  size: number
}
export type Ref = { id: string; version: number }
export type Account = { handle: string }
export type ResponseMsg = { ok: true; result: any } | { ok: false; error: string }
export type RequestMsg = { method: string; params?: Record<string, any> }
export const MAX_BATCH = 40,
  MAX_SOURCE = 250000,
  MAX_TRANSFER = 44 * 1024 * 1024,
  MAX_IMAGE = 5 * 1024 * 1024
export const HOST = 'app.draftlane.bridge'
export function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}
export function describe(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
export function onlyInput(d: Input): Input {
  return {
    kind: d.kind,
    source: d.source,
    format: d.format,
    title: d.title,
    cover: d.cover,
    quote: d.quote,
    assets: d.assets,
    tags: d.tags,
    attachments: d.attachments,
  }
}
export function ref(d: Ref): Ref {
  return { id: d.id, version: d.version }
}
export function safePath(path: string): string {
  try {
    path = decodeURIComponent(path)
  } catch {
    /* literal percent */
  }
  return path
    .trim()
    .normalize('NFC')
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
}
export const ricoId = (href: string) => /^img:\/\/(img-\d{10,17}-[a-z0-9]{1,16})$/.exec(href)?.[1]
export const editorImage = (path: string) =>
  /^(?:img:\/\/|blob:|file:\/\/|attachment:|app:\/\/|content:\/\/)/i.test(path)
export function localPath(path: string): boolean {
  return (
    !!path &&
    path.length <= 400 &&
    !/[:\u0000-\u001f\u007f]/.test(path) &&
    !path.split('/').some((p) => !p || p === '..' || p === '.')
  )
}
export function validId(id: unknown): id is string {
  return typeof id === 'string' && /^\d{1,22}$/.test(id)
}
export function tweetId(value: string): string | undefined {
  return value
    .trim()
    .match(
      /^https?:\/\/(?:(?:mobile|www|m)\.)?(?:x|twitter)\.com\/(?:[\w]{1,15}|i\/web)\/status(?:es)?\/(\d{1,22})\/?(?:[?#][^\s]*)?$/i,
    )?.[1]
}
export function webLink(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      /^https?:$/.test(url.protocol) && !url.username && !url.password && !/[\u0000-\u001f]/.test(value)
    )
  } catch {
    return false
  }
}
export function normalize(input: Input): Input {
  ensure(input && (input.kind === 'post' || input.kind === 'article'), '稿件类型请使用 article 或 post')
  ensure(
    typeof input.source === 'string' && input.source.length <= MAX_SOURCE,
    '正文需为字符串，最多 25 万个 UTF-16 字符',
  )
  ensure(
    input.format == null || input.format === 'markdown' || input.format === 'text',
    '格式请使用 markdown 或 text',
  )
  const str = (key: 'title' | 'cover' | 'quote', len: number) => {
    const v = input[key]
    if (v == null) return undefined
    ensure(typeof v === 'string' && v.length <= len && !/[\r\n\0]/.test(v), key + ' 字段无效或过长')
    return v.trim()
  }
  const tags = input.tags ?? [],
    assets = input.assets ?? [],
    attachments = input.attachments ?? []
  ensure(
    Array.isArray(attachments) &&
      attachments.length <= 32 &&
      attachments.every((p) => typeof p === 'string' && localPath(safePath(p))),
    '附件列表应为相对路径数组。',
  )
  ensure(
    Array.isArray(tags) && tags.length <= 20 && tags.every((t) => typeof t === 'string' && t.length <= 50),
    '标签格式无效',
  )
  ensure(Array.isArray(assets) && assets.length <= 64, '每份稿件最多可绑定 64 个素材')
  const seen = new Set<string>()
  let len = 0
  const files = assets.map((a) => {
    ensure(a && typeof a.path === 'string' && typeof a.data === 'string', '图片必须提供相对路径和 data URL')
    const path = safePath(a.path)
    ensure(localPath(path), '请使用目录内的相对路径')
    ensure(!seen.has(path), '图片路径重复 ' + path)
    seen.add(path)
    len += a.data.length
    ensure(len <= MAX_TRANSFER, '每份稿件的图片编码总计不能超过 44 MiB')
    return { path, data: a.data }
  })
  return {
    kind: input.kind,
    source: input.source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'),
    format: input.format ?? 'markdown',
    title: str('title', 500) || undefined,
    cover: str('cover', 500),
    quote: str('quote', 512) || undefined,
    assets: files,
    attachments: attachments.map(safePath),
    tags: [...new Set(tags.map((t) => t.trim()).filter(Boolean))],
  }
}
export async function digest(value: unknown): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, '0')).join('')
}
export function asData(bytes: Uint8Array, mime: string) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 24576)
    s += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)))
  return 'data:' + mime + ';base64,' + s
}
export function imageMime(name: string) {
  if (/\.png$/i.test(name)) return 'image/png'
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg'
  if (/\.webp$/i.test(name)) return 'image/webp'
  return ''
}
export function inspectImage(data: string) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(data)
  ensure(match, '仅支持本地 PNG、JPEG、WebP 静态图片')
  const base64 = data.slice(match[0].length)
  const size = (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
  ensure(size <= MAX_IMAGE, '图片超过 5 MiB，请压缩后重新添加')
  ensure(base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64), '图片编码损坏')
  const h = atob(base64.slice(0, 65536)),
    b = (i: number) => h.charCodeAt(i)
  const be = (i: number) => b(i) * 256 + b(i + 1),
    le = (i: number) => b(i) + 256 * b(i + 1) + 65536 * b(i + 2)
  let w = 0,
    height = 0
  if (match[1] === 'image/png' && h.startsWith('\x89PNG\r\n\x1a\n') && h.slice(12, 16) === 'IHDR') {
    w = be(16) * 65536 + be(18)
    height = be(20) * 65536 + be(22)
  }
  if (match[1] === 'image/jpeg' && h.startsWith('\xff\xd8')) {
    for (let i = 2; i + 8 < h.length;) {
      if (b(i) !== 255) break
      if (b(i + 1) === 255) {
        i++
        continue
      }
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(b(i + 1))) {
        height = be(i + 5)
        w = be(i + 7)
        break
      }
      i += 2 + be(i + 2)
    }
  }
  if (match[1] === 'image/webp' && h.startsWith('RIFF') && h.slice(8, 12) === 'WEBP') {
    const fmt = h.slice(12, 16)
    if (fmt === 'VP8X') {
      ensure(!(b(20) & 2), '暂不支持动态 WebP')
      w = le(24) + 1
      height = le(27) + 1
    }
    if (fmt === 'VP8 ') {
      w = le(26) & 16383
      height = le(28) & 16383
    }
    if (fmt === 'VP8L') {
      w = (le(21) & 16383) + 1
      height = ((le(22) >> 6) & 16383) + 1
    }
  }
  ensure(w > 0 && height > 0, '无法识别图片尺寸，请检查文件是否完整')
  ensure(w * height <= 48e6 && Math.max(w, height) <= 16384, '图片尺寸过大，请缩小后使用')
  return { w, height, size, mime: match[1] }
}
export function bytesOf(asset: Asset) {
  const { mime } = inspectImage(asset.data)
  return {
    mime,
    bytes: Uint8Array.from(atob(asset.data.slice(asset.data.indexOf(',') + 1)), (s) => s.charCodeAt(0)),
  }
}
