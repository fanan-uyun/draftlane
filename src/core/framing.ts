import { ensure } from './model.ts'
export const WIRE_LIMIT = 56 * 1024 * 1024
export type Frame = { key: string; i: number; n: number; body: string }
const PART = 115000
export function frames(key: string, value: unknown) {
  const raw = JSON.stringify(value)
  ensure(raw.length <= WIRE_LIMIT, '通信包过大，请拆分操作或关闭 includeAssets。')
  const n = Math.ceil(raw.length / PART)
  return Array.from({ length: n }, (_, i) => ({ key, i, n, body: raw.slice(i * PART, (i + 1) * PART) }))
}
export class Reassembler {
  parts = new Map<string, { n: number; chunks: string[] }>()
  read(frame: Frame) {
    const { key, i, n, body } = frame
    ensure(
      typeof key === 'string' &&
        /^[a-f0-9-]{36}$/.test(key) &&
        Number.isInteger(i) &&
        Number.isInteger(n) &&
        i >= 0 &&
        i < n &&
        n <= Math.ceil(WIRE_LIMIT / PART) &&
        typeof body === 'string' &&
        body.length <= PART,
      '通信分片无效',
    )
    if (i === 0) {
      ensure(!this.parts.has(key) && this.parts.size < 12, '同时处理的请求太多')
      this.parts.set(key, { n, chunks: [] })
    }
    const bucket = this.parts.get(key)
    ensure(bucket && bucket.n === n && bucket.chunks.length === i, '缺失通信分片')
    bucket.chunks.push(body)
    if (i !== n - 1) return
    this.parts.delete(key)
    return { key, value: JSON.parse(bucket.chunks.join('')) }
  }
}
