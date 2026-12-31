import { digest, ensure, inspectImage, MAX_IMAGE, MAX_TRANSFER, ricoId } from '../core/model.ts'
import { uniqueLinks, type ImageLink, type Photo } from '../core/image-links.ts'

const site = 'https://md.ricoui.com/*'
const access = { origins: [site] }
export const canReadRico = () => chrome.permissions.contains(access)
export async function enableRico() {
  ensure(await chrome.permissions.request(access), '未授权 Rico MD。仍可手动选图或使用含图片的 ZIP。')
}
export async function disableRico() {
  await chrome.permissions.remove(access)
  ensure(!(await canReadRico()), '请在浏览器的扩展设置中取消对 md.ricoui.com 的访问。')
}

// Runs only in the isolated world of the top frame of an authorized Rico MD
// page. No page code, storage enumeration, HTTP requests or clipboard access.
// Do not reference module globals here. Chrome serializes this function.
async function readPreview(ids: string[], fingerprint: string, maxImage: number, budget: number) {
  if (location.origin !== 'https://md.ricoui.com' || window.top !== window) return
  const editor = document.querySelector<HTMLTextAreaElement>('textarea.markdown-input')
  if (!editor) return
  const original = editor.value
  if (fingerprint) {
    const normalized = original.replace(/\r\n?/g, '\n').trim()
    const data = new TextEncoder().encode(JSON.stringify(normalized))
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    if (Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') !== fingerprint) return
  }
  const refs = new Set(ids.filter((id) => original.includes('img://' + id)))
  if (!refs.size) return
  const photos: { id: string; data: string }[] = []
  const urls = new Map<string, string>()
  for (const image of document.querySelectorAll<HTMLImageElement>(
    '.preview-container img[data-image-id]',
  )) {
    const id = image.getAttribute('data-image-id') || ''
    if (!refs.has(id)) continue
    const url = image.getAttribute('src') || ''
    // A real object URL in this origin, never an HTTP(S) source or an
    // attacker-controlled redirect. Reject conflicting previews for one ID.
    if (!/^blob:https:\/\/md\.ricoui\.com\/[\da-f-]{36}$/i.test(url)) continue
    urls.set(id, urls.has(id) && urls.get(id) !== url ? '' : url)
  }
  for (const [id, url] of urls) {
    if (!url) continue
    try {
      const response = await fetch(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      })
      if (!response.ok || Number(response.headers.get('content-length')) > maxImage) continue
      const blob = await response.blob()
      if (
        !/^image\/(png|jpeg|webp)$/.test(blob.type) ||
        blob.size > maxImage ||
        (blob.size * 4) / 3 + 40 > budget
      )
        continue
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = reject
        reader.readAsDataURL(blob)
      })
      budget -= data.length
      photos.push({ id, data })
    } catch {
      // Revoked, incomplete and unsupported images stay unresolved.
    }
  }
  if (!editor.isConnected || editor.value !== original) return
  return photos
}

// Automatic paste additionally requires the whole document to match. A
// manual request can repair a locally edited article, after thumbnail review.
export async function ricoPhotos(links: ImageLink[], copied?: string): Promise<Photo[]> {
  const refs = uniqueLinks(links).filter((l) => ricoId(l.href))
  ensure(refs.length && refs.length <= 64, '一次可匹配 1 至 64 张 Rico MD 图片。')
  ensure(await canReadRico(), '请先授权在 md.ricoui.com 上匹配图片。')
  const fingerprint = copied == null ? '' : await digest(copied.replace(/\r\n?/g, '\n').trim())
  const tabs = (await chrome.tabs.query({ url: site })).filter(
    (t) =>
      t.id != null &&
      !t.incognito &&
      !t.discarded &&
      !t.frozen &&
      t.url?.startsWith('https://md.ricoui.com/'),
  )
  tabs.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
  ensure(tabs.length, '请在同一浏览器里打开 Rico MD 原文，等图片显示后再点「补齐图片」。')
  const names = new Map(refs.map((l, i) => [ricoId(l.href)!, l.alt || 'rico-' + (i + 1)]))
  let found = false
  for (const tab of tabs) {
    const frames = await chrome.scripting
      .executeScript({
        target: { tabId: tab.id!, frameIds: [0] },
        world: 'ISOLATED',
        func: readPreview,
        args: [[...names.keys()], fingerprint, MAX_IMAGE, MAX_TRANSFER],
      })
      .catch(() => [])
    const rows = frames[0]?.result
    if (!rows) continue
    found = true
    const photos: Photo[] = []
    for (const { id, data } of rows) {
      if (!names.has(id)) continue
      try {
        const { mime } = inspectImage(data)
        photos.push({ id, data, path: names.get(id) + '.' + mime.split('/')[1] })
      } catch {
        /* a single corrupt preview must not block the remaining images */
      }
    }
    if (photos.length) {
      ensure(await canReadRico(), 'Rico MD 授权已关闭，未补图。')
      return photos
    }
  }
  throw new Error(
    found
      ? '未读到可用的预览图。请等 Rico MD 图片显示后再补图。支持 PNG、JPEG 和 WebP，单张不超过 5 MiB。'
      : '没有匹配的 Rico MD 原文。请保留原文标签页，或点「补齐图片」手动匹配。',
  )
}
