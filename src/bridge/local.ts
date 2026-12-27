import { readFileSync, realpathSync, statSync, existsSync } from 'node:fs'
import { basename, dirname, resolve, relative, isAbsolute } from 'node:path'
import { analyze, frontmatter } from '../core/analyze.ts'
import { fileInput, fromFiles } from '../core/files.ts'
import {
  ensure,
  localPath,
  asData,
  imageMime,
  MAX_BATCH,
  MAX_IMAGE,
  MAX_TRANSFER,
  type Input,
  type Kind,
} from '../core/model.ts'
export function fileItems(paths: { path: string; kind?: Kind }[]) {
  ensure(paths.length > 0 && paths.length <= MAX_BATCH, '需要指定 1 至 40 个文件。')
  const result: Input[] = []
  let size = 0
  function read(path: string, limit: number) {
    const st = statSync(path)
    size += st.size
    ensure(st.isFile() && st.size <= limit && size <= MAX_TRANSFER, '文件过大或所选内容不是普通文件。')
    return readFileSync(path)
  }
  for (const item of paths) {
    const file = realpathSync(item.path),
      root = dirname(file)
    ensure(/\.(?:md|markdown|txt|zip)$/i.test(file), '只可导入 md、markdown、txt 或 zip')
    const bytes = read(file, MAX_TRANSFER)
    if (/\.zip$/i.test(file)) {
      result.push(...fromFiles(new Map([[basename(file), new Uint8Array(bytes)]])))
      continue
    }
    const input = fileInput(
      basename(file),
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      item.kind,
    )
    const r = analyze(input)
    const names = new Set(r.media)
    if (r.cover) names.add(r.cover)
    if (input.kind === 'article' && !frontmatter(input.source).meta.cover) {
      const auto = ['cover.png', 'cover.jpg', 'cover.jpeg', 'cover.webp'].find((n) =>
        existsSync(resolve(root, n)),
      )
      if (auto) names.add(auto)
    }
    for (const name of names) {
      if (!localPath(name) || !imageMime(name) || input.assets?.some((a) => a.path === name)) continue
      const path = resolve(root, name)
      if (!existsSync(path)) continue
      const real = realpathSync(path),
        rel = relative(root, real)
      ensure(!isAbsolute(rel) && localPath(rel) && imageMime(rel), '图片链接已超出文稿目录。')
      input.assets!.push({ path: name, data: asData(read(real, MAX_IMAGE), imageMime(name)) })
    }
    result.push(input)
  }
  ensure(
    result.length <= MAX_BATCH && JSON.stringify(result).length <= MAX_TRANSFER,
    '导入过大，请分批操作。',
  )
  return result
}
