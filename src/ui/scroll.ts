import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { postParts } from '../core/analyze.ts'
import type { Report } from '../core/model.ts'

type Point = { line: number; top: number }
type Axis = keyof Point

// Fractional source lines provide a shared position even when the other pane is hidden.
function map(points: Point[], value: number, from: Axis, to: Axis) {
  let lo = 0,
    hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (hi + lo) >> 1
    if (points[mid][from] <= value) lo = mid
    else hi = mid
  }
  const a = points[lo],
    b = points[hi]
  const t = Math.min(1, Math.max(0, (value - a[from]) / (b[from] - a[from])))
  return a[to] + (b[to] - a[to]) * t
}

// A textarea exposes only its total height. Measure wrapped line starts once
// per layout in a hidden copy, without touching the caret or selection.
export function editorTops(input: HTMLTextAreaElement, lines: number[]) {
  const css = getComputedStyle(input)
  const mirror = document.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    visibility: 'hidden',
    boxSizing: 'border-box',
    width: input.clientWidth + 'px',
    padding: css.padding,
    font: css.font,
    lineHeight: css.lineHeight,
    letterSpacing: css.letterSpacing,
    tabSize: css.tabSize,
    whiteSpace: css.whiteSpace,
    overflowWrap: css.overflowWrap,
    wordBreak: css.wordBreak,
  })
  const text = input.value
  mirror.textContent = text + '\u200b'
  document.body.append(mirror)
  try {
    const range = document.createRange()
    let line = 1,
      offset = 0
    return lines.map((target) => {
      while (line < target) {
        offset = text.indexOf('\n', offset) + 1
        line++
      }
      range.setStart(mirror.firstChild!, offset)
      range.collapse(true)
      return range.getBoundingClientRect().top
    })
  } finally {
    mirror.remove()
  }
}

function previewTops(paper: HTMLElement, report: Report, indices: number[]) {
  const viewport = paper.parentElement!
  const origin = viewport.getBoundingClientRect().top - viewport.scrollTop
  const article = paper.querySelector('.article')
  if (article) {
    // One root per ArticleBlock, preceded by the optional cover and title.
    const start = article.children.length - report.blocks.length
    return indices.map((i) => article.children[start + i].getBoundingClientRect().top - origin)
  }
  const text = paper.querySelector('.postText')?.firstChild
  if (!text) return []
  const parts = postParts(report.blocks)
  // Counting backwards accounts for both prepended titles and trimmed leading newlines.
  let offset = report.postText.length
  const starts: number[] = []
  for (let i = parts.length - 1; i >= 0; i--) {
    offset -= parts[i].length
    starts[i] = Math.max(0, offset + Math.max(0, parts[i].search(/[^\n]/)))
  }
  const range = document.createRange()
  return indices.map((i) => {
    range.setStart(text, starts[i])
    range.collapse(true)
    return range.getBoundingClientRect().top - origin
  })
}

const preference = 'sync-scroll'
export function useScrollSync(
  input: RefObject<HTMLTextAreaElement | null>,
  wrap: RefObject<HTMLDivElement | null>,
  report: Report,
  original: boolean,
  narrow: boolean,
) {
  const [linked, setLinked] = useState(() => localStorage.getItem(preference) !== 'off')
  const position = useRef<number | null>(null)
  useEffect(() => {
    const update = (e: StorageEvent) => {
      if (e.key === preference) setLinked(e.newValue !== 'off')
    }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [])
  useLayoutEffect(() => {
    const editor = input.current,
      paper = wrap.current,
      preview = paper?.parentElement
    if (!linked || !editor || !preview || !paper) {
      position.current = null
      return
    }
    const panes = [editor, preview]
    const cache = new Map<HTMLElement, Point[]>()
    const expected = new Map<HTMLElement, number>()
    const end = editor.value.split('\n').length + 1
    const indices: number[] = [],
      lines: number[] = []
    report.blocks.forEach((b, i) => {
      if (b.line >= end || b.line <= (lines.at(-1) ?? 0)) return
      if (report.kind === 'post' && !original && b.type === 'image') return
      lines.push(b.line)
      indices.push(i)
    })
    function track(pane: HTMLElement) {
      const cached = cache.get(pane)
      if (cached) return cached
      const points: Point[] = [{ line: 0, top: 0 }]
      const max = pane.scrollHeight - pane.clientHeight
      const tops = pane === editor ? editorTops(editor!, lines) : previewTops(paper!, report, indices)
      // Use the same screen Y in both panes, including the editor toolbar offset.
      // Ease towards the edges so the first and last blocks remain reachable.
      const visible = panes.filter((el) => el.clientHeight).map((el) => el.getBoundingClientRect())
      const start = Math.max(...visible.map((r) => r.top))
      const bottom = Math.min(...visible.map((r) => r.bottom))
      const focus = start + (bottom - start) * 0.38 - pane.getBoundingClientRect().top
      const height = pane.scrollHeight,
        viewport = pane.clientHeight
      const edge = Math.max(0.8, viewport / height)
      tops.forEach((y, i) => {
        const top = y - Math.max(viewport - (height - y) * edge, Math.min(focus, y * edge))
        if (top > points.at(-1)!.top && top < max) points.push({ line: lines[i], top })
      })
      points.push({ line: end, top: max })
      cache.set(pane, points)
      return points
    }
    let frame = 0
    const scrollable = (el: HTMLElement) => el.clientHeight && el.scrollHeight > el.clientHeight
    function align(source?: HTMLElement) {
      if (!source && frame) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        if (source && scrollable(source))
          position.current =
            source.scrollTop === 0 ? 0 : map(track(source), source.scrollTop, 'top', 'line')
        if (position.current === null) return
        for (const pane of panes) {
          if (pane === source || !scrollable(pane)) continue
          const top = position.current === 0 ? 0 : map(track(pane), position.current, 'line', 'top')
          if (Math.abs(pane.scrollTop - top) < 0.5) continue
          pane.scrollTop = top
          expected.set(pane, pane.scrollTop)
        }
      })
    }
    function onScroll(e: Event) {
      const pane = e.currentTarget as HTMLElement
      if (!scrollable(pane) || expected.get(pane) === pane.scrollTop) return
      expected.delete(pane)
      align(pane)
    }
    for (const pane of panes) pane.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(() => {
      cache.clear()
      align()
    })
    for (const el of [...panes, paper]) observer.observe(el)
    const source = panes.find(scrollable)
    if (source === preview && position.current !== null) align()
    else if (source) align(source)
    else if (panes.some((pane) => pane.clientHeight)) position.current = null
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      for (const pane of panes) pane.removeEventListener('scroll', onScroll)
    }
  }, [linked, report, original, narrow, input, wrap])
  return [
    linked,
    () => {
      localStorage.setItem(preference, linked ? 'off' : 'on')
      setLinked(!linked)
    },
  ] as const
}
