import { marked } from 'marked'
import { inspectImage, localPath, normalize, safePath, type Asset, type Input } from './model.ts'

// Offsets point at the destination only. Keep the original alt text, escaping,
// angle brackets, caption, surrounding link and whitespace intact.
export type ImageLink = { href: string; alt: string; start: number; end: number; line: number }
export type Photo = Asset & { id?: string; alt?: string }

export function imageLinks(source: string, archive = false): ImageLink[] {
  if (!source.includes('![') || !source.includes('](')) return []
  // Marked has no source offsets. Tag candidate destinations in a temporary
  // copy, then accept only real image tokens. A literal inside a code block
  // or a code span cannot steal a match from an identical image in the text.
  let serial = 0
  let marker = 'dl-image-'
  while (source.includes(marker)) marker = 'dl-image-' + ++serial + '-'
  const starts: { start: number; original?: string }[] = []
  // Rico's archive writer leaves spaces in filenames unescaped. Mark only
  // its ID-suffixed destination as one unit until the ZIP lookup verifies it.
  const opening = archive
    ? /(\]\(\s*<?)((?:\.\.\/)?images\/[^/<>\r\n]{1,160}?-img-\d{10,17}-[a-z0-9]+\.(?:png|jpe?g|webp)(?=[>\s)]))?/gi
    : /(\]\(\s*<?)/g
  const tagged = source.replace(opening, (full, lead, ...args) => {
    const start = args.at(-2) + lead.length
    const original = full.slice(lead.length) || undefined
    const index = starts.push({ start, original }) - 1
    return lead + marker + index + '-'
  })
  const links: ImageLink[] = []
  try {
    marked.walkTokens(marked.lexer(tagged, { gfm: true }), (token) => {
      if (token.type !== 'image' || !token.href.startsWith(marker)) return
      const split = token.href.indexOf('-', marker.length)
      const entry = starts[Number(token.href.slice(marker.length, split))]
      if (!entry) return
      const { start, original } = entry
      const href = original ?? token.href.slice(split + 1)
      if (!href || !source.startsWith(href, start)) return
      links.push({ href, alt: token.text, start, end: start + href.length, line: 0 })
    })
  } catch {
    // The main analyzer reports malformed or excessively nested Markdown.
    // Never apply an incomplete set of offsets to the original text.
    return []
  }
  let line = 1,
    at = 0
  for (const link of links.sort((a, b) => a.start - b.start)) {
    for (; at < link.start; at++) if (source[at] === '\n') line++
    link.line = line
  }
  return links
}

export const imageDestination = (path: string) =>
  path.replace(/[\s()<>\[\]#%?"]/g, (char) =>
    char === '(' ? '%28' : char === ')' ? '%29' : encodeURIComponent(char),
  )

export function replaceImages(source: string, links: ImageLink[], paths: Map<string, string>) {
  let at = 0,
    changed = ''
  for (const { start, end, href } of links) {
    const path = paths.get(href)
    if (!path || start < at || source.slice(start, end) !== href) continue
    changed += source.slice(at, start) + path
    at = end
  }
  return changed + source.slice(at)
}

export function missingLinks(doc: Input) {
  if (doc.format === 'text') return []
  const files = doc.assets ?? []
  return imageLinks(doc.source).filter(({ href }) => {
    if (/^data:/i.test(href)) return false
    const path = safePath(href)
    return (
      !localPath(path) ||
      !files.some((a) => a.path === path || (!path.includes('/') && a.path.endsWith('/' + path)))
    )
  })
}

const leaf = (path: string) => safePath(path).split('/').at(-1)!
const stem = (name: string) =>
  name
    .normalize('NFC')
    .trim()
    .replace(/\.(png|jpe?g|webp)$/i, '')
const photoId = (p: Photo) => p.id || stem(leaf(p.path)).match(/(?:^|-)(img-\d{10,17}-[a-z0-9]+)$/i)?.[1]
export function uniqueLinks(links: ImageLink[]) {
  const unique = new Map<string, ImageLink>()
  for (const link of links) if (!unique.has(link.href)) unique.set(link.href, link)
  return [...unique.values()]
}

// Prefer exact editor IDs. Ambiguous names, conflicting IDs and unmatched
// files stay unbound. File order is not the document's image order.
export function matchPhotos(links: ImageLink[], photos: Photo[], samePaste = false) {
  const targets = uniqueLinks(links)
  const result = new Map<string, Photo>()
  const used = new Set<Photo>()
  const idOf = (link: ImageLink) => link.href.match(/^img:\/\/(.+)$/i)?.[1]
  for (const matches of [
    (l: ImageLink, p: Photo) => !!idOf(l) && idOf(l) === photoId(p),
    (l: ImageLink, p: Photo) => !photoId(p) && leaf(l.href) === leaf(p.path),
    (l: ImageLink, p: Photo) =>
      !photoId(p) && !!l.alt.trim() && [p.alt, leaf(p.path)].some((n) => n && stem(n) === stem(l.alt)),
  ]) {
    const pending = targets.filter((t) => !result.has(t.href))
    const available = photos.filter((p) => !used.has(p))
    for (const t of pending) {
      const options = available.filter((p) => matches(t, p))
      if (options.length !== 1 || pending.filter((l) => matches(l, options[0])).length !== 1) continue
      result.set(t.href, options[0])
      used.add(options[0])
    }
  }
  if (samePaste && targets.length === 1 && photos.length === 1 && !photoId(photos[0]))
    result.set(targets[0].href, photos[0])
  return result
}

export function distinctName(d: Input, name: string, reserved?: Set<string>) {
  const fixed = name.normalize('NFC').replace(/[\[\]()<>"'\\/:?#%\s]/g, '-')
  let path = fixed,
    i = 1
  while (reserved?.has(path) || d.assets?.some((a) => a.path === path)) path = i++ + '-' + fixed
  return path
}

// Only copy selected bytes into this draft. No editor IDs or archive paths
// are needed to reopen it offline or export it to another browser.
export function bindPhotos(doc: Input, links: ImageLink[], photos: Map<string, Photo>) {
  const assets = [...(doc.assets ?? [])]
  const paths = new Map<string, string>()
  // Never let an incoming image name silently fill or shadow another
  // reference in the existing document, even outside the pasted selection.
  const reserved = new Set((doc.attachments ?? []).map(safePath))
  if (doc.cover) reserved.add(safePath(doc.cover))
  for (const { href } of imageLinks(doc.source)) {
    if (photos.has(href)) continue
    const ref = safePath(href)
    if (localPath(ref)) reserved.add(ref)
  }
  for (const { href } of uniqueLinks(links)) {
    const photo = photos.get(href)
    if (!photo) continue
    const { mime } = inspectImage(photo.data)
    let path = assets.find((a) => a.data === photo.data)?.path
    if (!path) {
      const name = stem(leaf(photo.path)).slice(0, 140) || 'image'
      path = distinctName({ ...doc, assets }, name + '.' + mime.split('/')[1], reserved)
      assets.push({ path, data: photo.data })
    }
    paths.set(href, imageDestination(path))
  }
  const source = replaceImages(doc.source, links, paths)
  normalize({ ...doc, source, assets })
  return { source, assets }
}
