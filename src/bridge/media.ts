import {
  existsSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  statSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, isAbsolute } from 'node:path'
import { call, home } from './host.ts'
import {
  ensure,
  imageMime,
  localPath,
  safePath,
  asData,
  inspectImage,
  MAX_IMAGE,
  MAX_TRANSFER,
  type Draft,
  type Ref,
} from '../core/model.ts'
import { makeZip } from '../core/files.ts'

export type NewAsset = {
  path: string
  name?: string
  role?: 'cover' | 'append' | 'asset'
  caption?: string
  replace?: boolean
}
export function mediaPatch(d: Draft, files: NewAsset[]) {
  ensure(files.length <= 32 && files.length > 0, '需要 1 至 32 张图片。')
  let source = d.source,
    cover = d.cover,
    total = 0
  const assets = [...(d.assets ?? [])],
    attachments = [...(d.attachments ?? [])]
  ensure(files.filter((a) => a.role === 'cover').length <= 1, '仅可设置一张封面。')
  for (const f of files) {
    ensure(isAbsolute(f.path), '请使用图片绝对路径。')
    const file = realpathSync(f.path)
    const name = safePath(f.name ?? basename(file))
    const mime = imageMime(file)
    ensure(
      localPath(name) && mime && mime === imageMime(name) && !/[<>"\n\r?#]/.test(name),
      '请给静态图片使用正确扩展名和相对路径。',
    )
    const meta = statSync(file)
    total += meta.size
    ensure(meta.isFile() && meta.size <= MAX_IMAGE && total <= MAX_TRANSFER, '图片总量超限或不是普通文件。')
    const asset = { path: name, data: asData(readFileSync(file), mime) }
    inspectImage(asset.data)
    const old = assets.findIndex((a) => a.path === name)
    if (old < 0) assets.push(asset)
    else {
      ensure(f.replace === true, '素材已存在 ' + name + '，如需更换请明确传 replace')
      assets[old] = asset
    }
    if (f.role === 'cover') {
      ensure(d.kind === 'article', '帖子没有独立封面。')
      cover = name
    }
    if (f.role === 'append') {
      if (d.format === 'text') {
        if (!attachments.includes(name)) attachments.push(name)
        if (f.caption) source += (source ? '\n\n' : '') + f.caption
        continue
      }
      const title = f.caption
        ?.replace(/[\r\n]/g, ' ')
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
      source +=
        (source.endsWith('\n\n') || !source ? '' : '\n\n') +
        '![](<' +
        name +
        '>' +
        (title ? ' "' + title + '"' : '') +
        ')'
    }
  }
  return { source, cover, assets, attachments }
}
export async function attachFiles({ id, version, files }: Ref & { files: NewAsset[] }) {
  const d: Draft = await call({ method: 'draft.get', params: { id, includeAssets: true } })
  ensure(d.version === version, '稿件版本已变化，请重新读取。')
  return call({ method: 'draft.update', params: { id, version, patch: mediaPatch(d, files) } })
}
export async function portable({ items }: { items: Ref[] }) {
  const docs: Draft[] = []
  let size = 0
  for (const item of items) {
    const d: Draft = await call({ method: 'draft.get', params: { id: item.id, includeAssets: true } })
    ensure(d.version === item.version, '稿件版本已更新，请重读。')
    size += JSON.stringify(d).length
    ensure(size <= MAX_TRANSFER, '导出量超出单批限制。')
    docs.push(d)
  }
  const root = join(home, 'exports')
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
  const st = lstatSync(root)
  ensure(
    st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o077) === 0,
    '导出目录权限不正确。',
  )
  const path = join(root, 'drafts-' + crypto.randomUUID() + '.zip')
  writeFileSync(path, makeZip(docs), { mode: 0o600, flag: 'wx' })
  return { path, count: docs.length }
}
