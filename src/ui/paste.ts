import TurndownService from 'turndown'
import { archivePhotos, withDataImages } from '../core/files.ts'
import { bindPhotos, matchPhotos, missingLinks, distinctName, type Photo } from '../core/image-links.ts'
import {
  ensure,
  imageMime,
  inspectImage,
  MAX_TRANSFER,
  normalize,
  webLink,
  type Input,
} from '../core/model.ts'
import { fileAsset } from './common.tsx'

type Clip = { text: string; photos: Photo[]; files: File[] }
const imageData = /^data:image\/(png|jpeg|webp);base64,/i

// Read the event while the browser still exposes it. No clipboard permission,
// page access, requests to remote images or activation of pasted HTML.
export function capturePaste(data: DataTransfer, markdown: boolean, imagesOnly = false): Clip | undefined {
  const files = [...data.files].filter((f) => f.type.startsWith('image/') || imageMime(f.name))
  const md = markdown ? data.getData('text/markdown') : ''
  const plain = md || data.getData('text/plain')
  const html = markdown ? data.getData('text/html') : ''
  const photos: Photo[] = []
  let text = plain.replace(/\r\n?/g, '\n')
  if (/<img\b/i.test(html)) {
    ensure(html.length <= MAX_TRANSFER + 2 * 1024 * 1024, '图文太大，请分段粘贴或选择含图片的 ZIP。')
    // template.content lives in an inert document. Never mount it in the editor.
    const template = document.createElement('template')
    template.innerHTML = html
    const root = template.content
    root
      .querySelectorAll('script,style,iframe,object,embed,noscript,svg,template,[hidden],link,meta')
      .forEach((n) => n.remove())
    const keepMarkdown = !!md || /!\[/.test(plain) || (!!plain.trim() && !root.textContent?.trim())
    const images = [...root.querySelectorAll('img')]
    for (const [i, el] of images.entries()) {
      const src = el.getAttribute('src')?.trim() || ''
      const alt = el.getAttribute('alt') || ''
      const id = el.getAttribute('data-image-id')?.match(/^[\w.-]{1,160}$/)?.[0]
      const ext = src.match(imageData)?.[1].toLowerCase()
      if (ext) {
        const key = id || (!keepMarkdown && !imagesOnly ? 'paste-' + i : undefined)
        const photo: Photo = {
          path: 'pasted-' + (i + 1) + '.' + ext,
          alt,
          id: key,
          data: src.replace(imageData, 'data:image/' + ext + ';base64,'),
        }
        if (!photos.some((p) => p.id === key && p.data === photo.data)) photos.push(photo)
        el.setAttribute('src', 'img://' + key)
      } else if (id || (!webLink(src) && !/^(img:\/\/|blob:|file:\/\/)/i.test(src))) {
        // Keep the missing slot visible. Don't turn a private URL into a local filename.
        el.setAttribute('src', 'img://' + (id || 'missing-' + i))
      }
    }
    // A rich-text editor may put a plain fallback without images on the
    // clipboard. Markdown, when supplied, always wins over that rendition.
    if (images.length && !keepMarkdown && !imagesOnly && (photos.length || !files.length)) {
      const converter = new TurndownService({
        headingStyle: 'atx',
        codeBlockStyle: 'fenced',
        bulletListMarker: '-',
      })
      converter.addRule('strike', { filter: ['del', 's'], replacement: (content) => '~~' + content + '~~' })
      converter.addRule('blockPhoto', {
        filter: 'img',
        replacement: (_, el) => {
          const alt = (el.getAttribute('alt') || '').replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
          const title = (el.getAttribute('title') || '').replace(/[\r\n]/g, ' ').replace(/["\\]/g, '\\$&')
          const src = (el.getAttribute('src') || '').replace(/[\s<>]/g, encodeURIComponent)
          const image = '![' + alt + '](<' + src + '>' + (title ? ' "' + title + '"' : '') + ')'
          return el.closest('a') ? image : '\n\n' + image + '\n\n'
        },
      })
      for (const link of root.querySelectorAll('a'))
        if (!webLink(link.getAttribute('href') || '')) link.removeAttribute('href')
      text = converter.turndown(root) || text
    }
  }
  // Some browsers also expose a rendered PNG of an HTML image as a File.
  // Prefer the embedded bytes and avoid adding the same image twice.
  if (photos.length) files.length = 0
  if (
    !imagesOnly &&
    !files.length &&
    !photos.length &&
    !md &&
    !(markdown && text.includes('img://img-')) &&
    text === plain.replace(/\r\n?/g, '\n') &&
    !/data:image\//i.test(text)
  )
    return undefined
  return { text, photos, files }
}

export async function loadPhotos(files: File[]) {
  const photos: Photo[] = []
  let total = 0
  for (const f of files) {
    total += f.size
    ensure(total <= MAX_TRANSFER, '选择的文件超过 44 MiB，请分批补图。')
    if (/\.zip$/i.test(f.name)) {
      ensure(files.length === 1, '每次请选择一个含图片的 ZIP。')
      photos.push(...archivePhotos(new Uint8Array(await f.arrayBuffer())))
    } else {
      photos.push(await fileAsset(f))
    }
  }
  return photos
}

export function mergePaste(doc: Input, from: number, to: number, text: string, photos: Photo[]) {
  const left = doc.source.slice(0, from)
  const right = doc.source.slice(to)
  const inserted = { ...doc, source: left + text + right }
  const updated = withDataImages(inserted)
  const assets = [...(updated.assets ?? [])]
  let source = updated.source
  let attachments = doc.attachments
  if (photos.length && doc.format !== 'text' && text.includes('![')) {
    const links = missingLinks(updated).filter(
      (l) => l.start >= from && l.end <= source.length - right.length,
    )
    const matched = matchPhotos(links, photos, true)
    const bound = bindPhotos(updated, links, matched)
    return { patch: bound, position: bound.source.length - right.length, matched: matched.size }
  }
  if (photos.length) {
    const names = photos.map((photo) => {
      inspectImage(photo.data)
      const path = distinctName({ ...doc, assets }, photo.path)
      assets.push({ path, data: photo.data })
      return path
    })
    if (doc.format === 'text') attachments = [...(attachments ?? []), ...names]
    else {
      const prefix = left + text
      source =
        prefix +
        (prefix ? '\n\n' : '') +
        names.map((n) => '![](<' + n + '>)').join('\n\n') +
        (right ? '\n\n' : '') +
        right
    }
  }
  const patch = { source, assets, attachments }
  normalize({ ...doc, ...patch })
  return { patch, position: source.length - right.length, matched: photos.length }
}
