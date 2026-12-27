import type { Block, Issue, Layout } from './model.ts'

// Use the same code font and table minimums as panels.css. Layout indicators are
// advisory; the preview also measures scrollWidth on the actual rendered DOM.
let canvas: OffscreenCanvasRenderingContext2D | null | undefined
function width(text: string) {
  if (canvas === undefined) {
    try {
      canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null
    } catch {
      canvas = null
    }
    if (canvas) canvas.font = '13px Menlo, Consolas, monospace'
  }
  const line = text.replaceAll('\t', '    ')
  return canvas
    ? canvas.measureText(line).width
    : ([...(line.match(/[^\x00-\x7f]/g) ?? [])].length + line.length) * 7.82
}
export function checkLayout(blocks: Block[], kind: string): Layout {
  const results: Layout = {
    method: 'estimate',
    phone: { width: 338, scroll: [] },
    desktop: { width: 680, scroll: [] },
  }
  if (kind !== 'article') return results
  for (const block of blocks) {
    let min = 0
    if (block.type === 'code')
      min = 32 + block.text.split('\n').reduce((w, row) => Math.max(w, width(row)), 0)
    if (block.type === 'table') min = 2 + (block.cells?.[0]?.length ?? 0) * 88
    if (!min) continue
    for (const view of [results.phone, results.desktop]) {
      if (min > view.width)
        view.scroll.push({ line: block.line, type: block.type, required: Math.ceil(min) })
    }
  }
  if (canvas) results.method = 'canvas'
  return results
}
export function layoutHints(result: Layout): Issue[] {
  const phone = result.phone.scroll,
    large = result.desktop.scroll
  if (!phone.length && !large.length) return []
  return [
    {
      code: 'layout-scroll',
      severity: 'info',
      line: phone[0]?.line ?? large[0]?.line,
      message:
        '代码或表格在窄屏预计有 ' +
        phone.length +
        ' 处需横向滚动，桌面约 ' +
        large.length +
        ' 处。内容不会截断。',
    },
  ]
}
