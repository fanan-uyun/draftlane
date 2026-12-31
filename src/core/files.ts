import { strToU8, unzipSync, zipSync } from 'fflate'
import { imageDestination, imageLinks, replaceImages } from './image-links.ts'
import { frontmatter, analyze } from './analyze.ts'
import {
  asData,
  ensure,
  imageMime,
  MAX_BATCH,
  MAX_IMAGE,
  MAX_SOURCE,
  MAX_TRANSFER,
  localPath,
  normalize,
  onlyInput,
  safePath,
  type Input,
  type Kind,
  type Asset,
} from './model.ts'
export type FileMap = Map<string, Uint8Array>
export const importable = /\.(?:md|markdown|txt|webp|png|jpeg|jpg)$/i
export const base = (name: string) => name.split('/').at(-1)!
const text = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
export function withDataImages(input: Input) {
  if (input.format === 'text' || !input.source.includes('data:image/')) return input
  const assets = [...(input.assets ?? [])]
  const links = imageLinks(input.source)
  const paths = new Map<string, string>()
  for (const { href } of links) {
    const ext = /^data:image\/(png|jpeg|webp);base64,[\w+/]+=*$/i.exec(href)?.[1]
    if (!ext || paths.has(href)) continue
    let path = assets.find((a) => a.data === href)?.path
    if (!path) {
      let n = assets.length + 1
      while (assets.some((a) => a.path === 'embedded-' + n + '.' + ext)) n++
      path = 'embedded-' + n + '.' + ext
      assets.push({ path, data: href })
    }
    paths.set(href, imageDestination(path))
  }
  return { ...input, source: replaceImages(input.source, links, paths), assets }
}
export function fileInput(path: string, source: string, kind?: Kind): Input {
  const meta = frontmatter(source).meta
  const specified = meta.kind || meta.type
  const type =
    kind ??
    (specified === 'post' || specified === 'article'
      ? specified
      : /\.txt$|\.post\.m(?:arkdown|d)$/i.test(path)
        ? 'post'
        : 'article')
  const format =
    meta.format === 'markdown'
      ? 'markdown'
      : /\.txt$/i.test(path) && !meta.kind && !meta.type
        ? 'text'
        : 'markdown'
  return normalize(
    withDataImages({ source: source.replace(/\r\n?/g, '\n').replace(/\n$/, ''), format, kind: type }),
  )
}
function readAsset(files: FileMap, name: string, rel: string): Asset {
  const bytes = files.get(name)
  ensure(bytes && bytes.length <= MAX_IMAGE && imageMime(name), '图片过大或格式不支持 ' + name)
  return { path: rel, data: asData(bytes, imageMime(name)) }
}
// Only accept sibling media explicitly present in this in-memory archive.
// Paths supplied by a document never escape to the filesystem.
function attachArchiveImages(d: Input, folder: string, files: FileMap) {
  if (d.format === 'text' || !d.source.includes('images/')) return
  const links = imageLinks(d.source, true)
  const paths = new Map<string, string>()
  for (const { href } of links) {
    if (paths.has(href)) continue
    const shared = href.startsWith('../images/') && folder.endsWith('documents/')
    if (!shared && !href.startsWith('images/')) continue
    const relative = safePath(shared ? href.slice(3) : href)
    if (!localPath(relative) || !imageMime(relative)) continue
    const key = (shared ? folder.slice(0, -'documents/'.length) : folder) + relative
    if (!files.has(key)) continue
    if (shared && (files.has(folder + relative) || d.assets!.some((a) => a.path === relative))) continue
    if (!d.assets!.some((a) => a.path === relative)) d.assets!.push(readAsset(files, key, relative))
    paths.set(href, imageDestination(relative))
  }
  d.source = replaceImages(d.source, links, paths)
}
function unpack(files: FileMap, archive = false): Input[] {
  const index = files.get('draftlane.json')
  if (index) {
    const manifest = JSON.parse(text(index))
    ensure(
      manifest.version === 1 && Array.isArray(manifest.items) && manifest.items.length <= MAX_BATCH,
      '不支持的稿屿压缩包版本。',
    )
    return manifest.items.map((item: any) => {
      ensure(
        typeof item.file === 'string' &&
          localPath(item.file) &&
          files.has(item.file) &&
          Array.isArray(item.images),
        '压缩包清单不完整',
      )
      const input = {
        ...item.meta,
        source: text(files.get(item.file)!),
        assets: item.images.map((e: any) => {
          ensure(
            typeof e.file === 'string' && localPath(e.file) && typeof e.path === 'string',
            '图片清单异常',
          )
          return readAsset(files, e.file, e.path)
        }),
      }
      return normalize(input)
    })
  }
  const sources = [...files.keys()].filter((p) => /\.(?:md|markdown|txt)$/i.test(p))
  ensure(sources.length <= MAX_BATCH, '文稿太多，请分批导入。')
  return sources.map((path) => {
    const d = fileInput(path, text(files.get(path)!))
    const folder = path.slice(0, path.length - base(path).length)
    if (archive) attachArchiveImages(d, folder, files)
    const r = analyze(d)
    const paths = [...new Set([...r.media, r.cover].filter((p): p is string => !!p && localPath(p)))]
    if (d.kind === 'article' && !frontmatter(d.source).meta.cover) {
      const cover = [...files.keys()].find(
        (p) => p.startsWith(folder) && /^cover\.(?:jpg|jpeg|png|webp)$/i.test(p.slice(folder.length)),
      )
      if (cover && !paths.includes(cover.slice(folder.length))) paths.push(cover.slice(folder.length))
    }
    for (const rel of paths) {
      if (d.assets?.some((a) => a.path === rel)) continue
      const candidates = [...files.keys()].filter(
        (k) => k.startsWith(folder) && base(k) === base(rel) && imageMime(k),
      )
      const match = files.has(folder + rel)
        ? folder + rel
        : candidates.length === 1
          ? candidates[0]
          : undefined
      if (match && imageMime(match)) d.assets!.push(readAsset(files, match, rel))
    }
    return d
  })
}
function readArchive(bytes: Uint8Array) {
  ensure(bytes.length <= MAX_TRANSFER, '压缩包不能超过 44 MiB。')
  const names = new Set<string>()
  let expanded = 0,
    count = 0
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (f.name.endsWith('/') || f.name.startsWith('__MACOSX/')) return false
      ensure(localPath(safePath(f.name)) && localPath(f.name), '不支持跨目录的压缩文件')
      expanded += f.originalSize
      ensure(
        ++count < 512 && expanded <= MAX_TRANSFER && f.originalSize <= MAX_IMAGE + MAX_SOURCE,
        '压缩文件内的文件过大或过多。',
      )
      const name = safePath(f.name)
      ensure(!names.has(name), '压缩包内有重名文件 ' + name)
      names.add(name)
      return importable.test(f.name) || f.name === 'draftlane.json'
    },
  })
  const group = new Map<string, Uint8Array>()
  for (const [p, bytes] of Object.entries(files)) {
    const k = safePath(p)
    ensure(!group.has(k), '压缩包内有重名文件 ' + p)
    group.set(k, bytes)
  }
  return group
}

// Repair uses only the images. Never import or overwrite a document from the ZIP.
export function archivePhotos(bytes: Uint8Array) {
  const files = readArchive(bytes)
  return [...files.keys()]
    .filter((name) => imageMime(name))
    .map((name) => readAsset(files, name, base(name)))
}
export function fromFiles(entries: FileMap) {
  const plain: FileMap = new Map(),
    result: Input[] = []
  let size = 0
  for (const [name, bytes] of entries) {
    size += bytes.length
    ensure(size <= MAX_TRANSFER, '所选文件超过 44 MiB，请分批操作。')
    const path = safePath(name)
    ensure(localPath(path), '文件名或目录不安全')
    if (/\.zip$/i.test(path)) {
      const group = readArchive(bytes)
      result.push(...unpack(group, true))
    } else if (importable.test(path)) {
      ensure(!plain.has(path), '有同名文件，请改为选择整个文件夹。')
      plain.set(path, bytes)
    }
  }
  result.push(...unpack(plain))
  ensure(
    result.length > 0 && result.length <= MAX_BATCH,
    '请选择 1 至 40 个 Markdown、TXT 文稿或稿屿压缩包。',
  )
  ensure(JSON.stringify(result).length <= MAX_TRANSFER, '导入数据过大，请分批操作。')
  return result
}
export function makeZip(inputs: Input[]) {
  ensure(inputs.length > 0 && inputs.length <= MAX_BATCH, '每批导出 1 至 40 份稿件')
  const files: Record<string, Uint8Array> = Object.create(null)
  const items = inputs.map((item, i) => {
    const { source, assets, ...meta } = onlyInput(normalize(item))
    const dir = String(i + 1).padStart(2, '0') + '-' + item.kind + '/'
    const file = dir + (meta.format === 'text' ? 'content.txt' : 'content.md')
    files[file] = strToU8(source)
    const images = (assets ?? []).map((a, n) => {
      const mime = a.data.slice(5, a.data.indexOf(';')),
        ext = mime.split('/')[1]
      ensure(['png', 'jpeg', 'webp'].includes(ext), '遇到不支持的图片，请先检查稿件。')
      const file = dir + 'files/' + (n + 1) + '.' + ext
      files[file] = Uint8Array.from(atob(a.data.slice(a.data.indexOf(',') + 1)), (s) => s.charCodeAt(0))
      return { path: a.path, file }
    })
    return { file, meta, images }
  })
  files['draftlane.json'] = strToU8(JSON.stringify({ version: 1, items }, null, 2))
  const result = zipSync(files, { level: 0 })
  ensure(result.byteLength <= MAX_TRANSFER, '导出的数据过大，请分批操作。')
  return result
}
