import { ensure, MAX_IMAGE, webLink } from '../core/model.ts'

// Explicit, user-initiated downloads only. No site permissions, redirects or ambient auth.
export async function remoteImage(url: string): Promise<File> {
  ensure(webLink(url), '图片链接无效。')
  const u = new URL(url)
  ensure(
    u.protocol === 'https:' &&
      !u.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) &&
      !/\.(?:local|localhost|internal|test|invalid|home|lan)$/i.test(u.hostname),
    '仅支持公开 HTTPS 域名下的图片。',
  )
  let response: Response
  try {
    response = await fetch(u, {
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(16000),
    })
  } catch {
    throw new Error('图片网站拒绝跨域读取或网络超时。请下载文件后用「本地上传」。')
  }
  ensure(response.ok && response.body, '无法获取该图片，请改为选择本地文件。')
  const mime = (response.headers.get('Content-Type') || '').split(';')[0].toLowerCase()
  ensure(/^image\/(png|jpeg|webp)$/.test(mime), '请选择 PNG、JPEG 或 WebP 图片直链。')
  ensure(Number(response.headers.get('Content-Length')) <= MAX_IMAGE, '图片超过 5 MiB。')
  const reader = response.body.getReader(),
    chunks: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      ensure(total <= MAX_IMAGE, '图片超过 5 MiB。')
      chunks.push(new Uint8Array(value))
    }
  } finally {
    await reader.cancel()
  }
  return new File(chunks, 'image-' + Date.now() + '.' + mime.split('/')[1], { type: mime })
}
