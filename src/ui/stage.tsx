import React, { useEffect, useLayoutEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react'
import { ChevronDown, ScanText } from 'lucide-react'
import type { Cue, Spot } from '../core/speech'
import type { Volume, Destination } from './volume'
import { textMap, type TextMap, noteTarget, elementPassage } from './text'
import {
  clamp,
  pageWidthPercent,
  errText,
  type Mark,
  type Point,
  type ReadingView,
  type Prefs,
  type Passage,
} from '../core/types'
import { bookOffset, enableScan, readingRange, scanMap, scanPassage } from './pdf-map'
import { passage, progressOf, linearStep } from '../core/reading'
import { Loading, type Global, useLive } from './components'
import { stepInPage, stillAt, type Placement } from './reader-safety'

export type SelectionInfo = {
  passage: Passage
  continuations?: Passage[]
  x: number
  y: number
  bottom: number
}
export type Controls = {
  offsetAt?: (x: number, y: number) => number | undefined
  range: (ref: Passage) => Range | null
  step: (n: number, withinPdf?: boolean) => void
  track?: (spot: Spot) => boolean
  point: () => Point
  edge: () => number
  capture: () => ReadingView | undefined
  clear: () => void
}
export type StageProps = {
  volume: Volume
  dest: Destination
  prefs: Prefs
  rotation: number
  rev: number
  marks: Mark[]
  spoken?: Cue
  onListen?: (spot: Spot) => void
  g: Global
  format: ReadingView['format']
  onPoint: (p: Point, view: ReadingView) => void
  onJump: (to: Destination, remember?: boolean) => void
  onFootnote: (note: Passage, source: Passage | undefined, anchor: DOMRect) => void
  onSelect: (x?: SelectionInfo) => void
  onMark: (m: Mark) => void
  onImage: (s: string) => void
  onOCR: () => void
}
const fonts: Record<string, string> = {
  serif: 'Georgia, "Songti SC", "STSong", serif',
  sans: '-apple-system, "PingFang SC", sans-serif',
  kai: '"Kaiti SC", STKaiti, Georgia, serif',
  mono: 'Menlo, "PingFang SC", monospace',
}
export function listenAt(
  map: TextMap,
  section: number,
  e: React.MouseEvent,
  onListen: StageProps['onListen'],
) {
  if (!onListen || e.button !== 0 || e.detail !== 1) return
  const pos = document.caretPositionFromPoint(e.clientX, e.clientY)
  if (!pos || !map.runs.some((run) => run.node === pos.offsetNode)) return
  const start = map.location(pos.offsetNode, pos.offset)
  const nearby = map.range(Math.max(0, start - 1), Math.min(start + 1, map.text.length))
  if (
    nearby &&
    Array.from(nearby.getClientRects()).some(
      (b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom,
    )
  )
    onListen({ section, start: bookOffset(map, start) ?? start })
}
function paint(map: TextMap, marks: Mark[], section: number, dest: Destination, spoken?: Cue) {
  paintPages(new Map([[section, map]]), marks, dest, spoken)
}
export function paintPages(maps: Map<number, TextMap>, marks: Mark[], dest: Destination, spoken?: Cue) {
  const map = maps.get(dest.section)
  if (!CSS.highlights) return
  CSS.highlights.clear()
  const group: Record<string, Range[]> = {}
  for (const m of marks) {
    const map = maps.get(m.section)
    if (!map || m.end <= m.start || m.kind === 'bookmark' || m.kind === 'answer') continue
    const range = readingRange(map, m)
    if (range) (group[m.color] ??= []).push(range)
  }
  for (const [color, ranges] of Object.entries(group)) CSS.highlights.set(color, new Highlight(...ranges))
  if (spoken) {
    const spokenMap = maps.get(spoken.section)
    const range = spokenMap && readingRange(spokenMap, { start: spoken.start, end: spoken.end })
    if (range) CSS.highlights.set('speech', new Highlight(range))
  }
  if (!dest.resume && !dest.listening && map && dest.end && dest.end > (dest.start ?? 0)) {
    const range = readingRange(map, { ...dest, start: dest.start ?? 0, end: dest.end })
    if (range) CSS.highlights.set('target', new Highlight(range))
  }
}
import { diagrams } from './diagrams'
export const Stage = forwardRef<Controls, StageProps>(function Stage(props, ref) {
  const { volume: v, prefs: p, dest, onJump, onSelect, marks, g } = props
  const nextSection = linearStep(v.sections, dest.section, 1)
  const i = dest.section,
    pdf = !!v.pdf && !p.pdfText,
    columns = p.flow === 'page' && !pdf
  const scroll = useRef<HTMLDivElement>(null),
    slot = useRef<HTMLDivElement>(null)
  const current = useRef<TextMap | null>(null)
  const latest = useLive(props)
  const [height, measureHeight] = useState(0)
  const [width, measure] = useState(0)
  const [ready, rendered] = useState(0)
  const [error, fail] = useState('')
  const [pending, busy] = useState(false)
  const [fraction, ratio] = useState(0)
  const [sheet, paginate] = useState([1, 1])
  const point = useRef<Point>({
    section: i,
    start: dest.start ?? 0,
    fraction: dest.fraction ?? 0,
    progress: 0,
  })
  const loaded = useRef(-1),
    edge = useRef(0)
  const anchorPoint = useRef<number | null>(null)
  const placement = useRef<Placement | undefined>(undefined)
  const placedDest = useRef<Destination | undefined>(undefined)
  const layout = useRef({ w: 0, h: 0 })
  const restoring = useRef(false)
  const still = useRef(0)
  const frame = useRef(0)
  const size = () => {
    const el = scroll.current!,
      body = slot.current!
    const step = body.getBoundingClientRect().width + 48
    return { el, body, step, total: columns ? Math.max(1, Math.round((body.scrollWidth + 48) / step)) : 1 }
  }
  const visibleOffset = (bottom = false) => {
    const map = current.current,
      box = scroll.current
    if (!map || !box || !map.runs.length) return 0
    const rect = box.getBoundingClientRect()
    const body = slot.current!.getBoundingClientRect()
    const bounds = columns ? body : rect
    const onPage = (r: DOMRect) =>
      columns
        ? r.right > bounds.left + 0.5 && r.left < bounds.right - 0.5
        : r.bottom > bounds.top + 3 && r.top < bounds.bottom - 3
    const nodes = map.runs
    const r = document.createRange()
    let initial = bottom ? nodes.length - 1 : 0
    // In normal reflow, text runs are ordered on the scroll axis. PDF and tables may not be.
    if (!pdf && nodes.length > 48 && !map.tables) {
      let a = 0,
        b = nodes.length
      while (a < b) {
        const mid = (a + b) >>> 1
        r.selectNodeContents(nodes[mid].node)
        const box = r.getBoundingClientRect()
        const before = bottom
          ? columns
            ? box.left < bounds.right - 0.5
            : box.top < bounds.bottom - 3
          : columns
            ? box.right <= bounds.left + 0.5
            : box.bottom <= bounds.top + 3
        if (before) a = mid + 1
        else b = mid
      }
      initial = bottom ? a - 1 : a
    }
    for (let j = initial; j >= 0 && j < nodes.length; j += bottom ? -1 : 1) {
      const run = nodes[j]
      r.selectNodeContents(run.node)
      if (!Array.from(r.getClientRects()).some(onPage)) continue
      let lo = 0,
        hi = run.node.length - 1
      while (lo < hi) {
        const mid = bottom ? Math.ceil((lo + hi) / 2) : Math.floor((lo + hi) / 2)
        r.setStart(run.node, mid)
        r.setEnd(run.node, mid + 1)
        const pos = r.getBoundingClientRect()
        const outside = bottom
          ? columns
            ? pos.left >= bounds.right
            : pos.top >= bounds.bottom - 3
          : columns
            ? pos.right <= bounds.left
            : pos.bottom <= bounds.top + 3
        if (bottom ? !outside : outside) lo = mid + (bottom ? 0 : 1)
        else hi = mid - (bottom ? 1 : 0)
      }
      const raw = run.start + lo + (bottom ? 1 : 0)
      const book = bookOffset(map, raw, bottom)
      if (book != null) return book
    }
    return Math.floor(fraction * map.text.length)
  }
  const report = () => {
    if (!scroll.current || !current.current || loaded.current !== i || restoring.current) return
    const { el, body, step, total } = size()
    const page = columns ? Math.round(body.scrollLeft / step) : 0
    const max = el.scrollHeight - el.clientHeight
    const f = columns ? page / Math.max(1, total - 1) : max > 2 ? clamp(el.scrollTop / max) : 0
    const top = f < 0.00001 ? 0 : visibleOffset()
    let start = top
    if (anchorPoint.current !== null) {
      const k = anchorPoint.current
      const r = readingRange(current.current, { start: k, end: k + 1 })?.getClientRects()[0]
      const bounds = (columns ? body : el).getBoundingClientRect()
      if (
        r &&
        r.right > bounds.left &&
        r.left < bounds.right &&
        r.bottom > bounds.top &&
        r.top < bounds.bottom
      )
        start = k
      else anchorPoint.current = null
    }
    edge.current = visibleOffset(true)
    const progress = v.pdf ? (i + f) / v.sections.length : progressOf(v.sections, i, f)
    const next = { section: i, fraction: f, start, progress }
    point.current = next
    ratio(f)
    paginate([page + 1, total])
    const view: ReadingView = {
      format: props.format,
      section: i,
      total: v.sections.length,
      start: top,
      end: Math.max(top, edge.current),
      progress,
      ...(columns && !v.pdf ? { page: page + 1, pages: total } : {}),
    }
    latest.current.onPoint(next, view)
    return view
  }
  const schedule = () => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      report()
    })
  }
  const place = (d: Destination) => {
    const map = current.current
    if (!map || !scroll.current || loaded.current !== i) return
    restoring.current = true
    const { el, body, step, total } = size()
    let loc: DOMRect | undefined
    if (d.anchor) {
      const node = Array.from(body.querySelectorAll<HTMLElement>('[data-anchor]')).find(
        (x) => x.dataset.anchor === d.anchor,
      )
      loc = node?.getBoundingClientRect()
    }
    if (!loc && d.start !== undefined && (d.start > 0 || d.end)) {
      const r = readingRange(map, { ...d, start: d.start, end: Math.max(d.start + 1, d.end ?? 0) })
      loc = r?.getClientRects()[0]
    }
    if (columns) {
      let n = Math.round((d.fraction ?? 0) * (total - 1))
      if (loc) n = Math.floor((loc.left - body.getBoundingClientRect().left + body.scrollLeft + 1) / step)
      body.scrollLeft = step * clamp(n, 0, total - 1)
      el.scrollTop = 0
    } else {
      body.scrollLeft = 0
      const max = el.scrollHeight - el.clientHeight
      el.scrollTop = loc
        ? loc.top - el.getBoundingClientRect().top + el.scrollTop - (d.end ? el.clientHeight * 0.23 : 12)
        : max * (d.fraction ?? 0)
    }
    anchorPoint.current = d.start ?? null
    placedDest.current = latest.current.dest
    placement.current = { target: d, top: el.scrollTop, left: el.scrollLeft }
    paint(map, latest.current.marks, i, latest.current.dest, latest.current.spoken)
    restoring.current = false
    report()
  }
  const step = (dir: number, withinPdf = false) => {
    if (pending || !scroll.current) return
    anchorPoint.current = null
    const { el, body, step: span, total } = size()
    if (!pdf && columns) {
      const n = Math.round(body.scrollLeft / span) + dir
      if (n >= 0 && n < total) {
        body.scrollLeft = n * span
        return report()
      }
    } else if (pdf ? withinPdf : v.sections[i].text.trim()) {
      if (stepInPage(el, dir)) return report()
    }
    const to = linearStep(v.sections, i, dir)
    if (to >= 0 && to < v.sections.length)
      onJump({ section: to, fraction: dir < 0 && (!pdf || withinPdf) ? 1 : 0 }, false)
    else g.toast(dir < 0 ? '已经是开头了' : '本书到这里读完了')
  }
  useImperativeHandle(ref, () => ({
    offsetAt: (x, y) => {
      const map = current.current
      const caret = document.caretPositionFromPoint(x, y)
      if (!map || !caret || caret.offsetNode.nodeType !== 3 || !slot.current?.contains(caret.offsetNode))
        return
      const ix = map.location(caret.offsetNode, caret.offset)
      const r = map.range(Math.max(0, ix - 1), ix + 1)
      if (
        !r ||
        !Array.from(r.getClientRects()).some(
          (b) => x >= b.left - 2 && x < b.right + 2 && y >= b.top && y <= b.bottom,
        )
      )
        return
      return ix
    },
    range: (r) => (current.current && loaded.current === r.section ? readingRange(current.current, r) : null),
    step,
    track(spot) {
      if (!columns || spot.section !== i) return true
      const map = current.current,
        body = slot.current
      if (!map || !body || loaded.current !== i || restoring.current) return false
      const glyph = map.range(spot.start, spot.start + 1)?.getClientRects()[0]
      if (!glyph) return true
      const bounds = body.getBoundingClientRect()
      if (glyph.right <= bounds.left || glyph.left >= bounds.right) {
        place({ section: i, start: spot.start, listening: true })
      } else {
        // Keep the current word through a reflow, even when playback is paused.
        // Avoid committing a reading position on every word.
        anchorPoint.current = spot.start
        point.current = { ...point.current, start: spot.start }
      }
      return true
    },
    point: () => point.current,
    edge: () => edge.current,
    capture: report,
    clear() {
      getSelection()?.removeAllRanges()
      onSelect()
    },
  }))
  const latestPlace = useLive(place)
  const latestStep = useLive(step)
  // OCR status and other pages may change frequently. Only the displayed text affects this layout.
  const pageText = v.pdf && !pdf ? v.sections[i].text : undefined
  useLayoutEffect(() => {
    const el = scroll.current!
    measure(el.clientWidth)
    measureHeight(el.clientHeight)
    const observer = new ResizeObserver(() => {
      if (!scroll.current) return
      const w = el.clientWidth,
        h = el.clientHeight
      if (layout.current.w === w && layout.current.h === h) return
      layout.current = { w, h }
      measure(w)
      measureHeight(h)
      if (loaded.current !== -1) latestPlace.current(point.current)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame.current)
      CSS.highlights?.clear()
    }
  }, [])
  useEffect(() => {
    let stale = false
    const controller = new AbortController()
    if (!width) return
    // Consecutive resizes can cancel a render while the previous position is still valid.
    const saved = point.current.section === i && placedDest.current === dest ? point.current : dest
    loaded.current = -1
    busy(true)
    fail('')
    current.current = null
    const container = slot.current!
    const render = async () => {
      const root = pdf
        ? await v.pdf!.render(
            i,
            width,
            p.zoom,
            props.rotation,
            p.fitPage ? height : undefined,
            controller.signal,
          )
        : await v.load(i, true)
      if (stale) return
      if (!pdf) root.className = 'prose'
      container.replaceChildren(root)
      const layer = pdf ? root.querySelector<HTMLElement>('.textLayer') : null
      current.current = layer ? scanMap(layer, () => v.sections[i]) : textMap(root)
      if (layer)
        enableScan(v.pdf!.live, i, layer, props.rotation, controller.signal, () => {
          if (stale) return
          current.current = scanMap(layer, () => v.sections[i])
          rendered((n) => n + 1)
          const target = latest.current.dest
          if (target.end && target.section === i && stillAt(placement.current, target, scroll.current))
            latestPlace.current(target)
          else schedule()
        })
      loaded.current = i
      rendered((n) => n + 1)
      busy(false)
      const request = latest.current.dest
      const initial = request === dest ? saved : request
      latestPlace.current(initial)
      const top = scroll.current!.scrollTop
      const left = container.scrollLeft
      const start = point.current.start
      if (!pdf && root.querySelector('code.language-mermaid')) await diagrams(root, controller.signal)
      if (stale) return
      const images = Array.from(root.querySelectorAll('img'))
      if (images.length)
        await Promise.race([
          Promise.allSettled(images.map((img) => img.decode())),
          new Promise((r) => setTimeout(r, 650)),
        ])
      if (stale) return
      requestAnimationFrame(() => {
        // A later search jump, scroll or page turn takes precedence over late assets.
        if (
          !stale &&
          latest.current.dest === request &&
          point.current.start === start &&
          scroll.current?.scrollTop === top &&
          container.scrollLeft === left
        )
          latestPlace.current(initial)
      })
    }
    void render().catch((e) => {
      if (!stale) {
        busy(false)
        fail(errText(e))
        container.replaceChildren()
      }
    })
    return () => {
      stale = true
      controller.abort()
      // Aborting discards the bitmap. Keep the page box for scroll stability,
      // but remove its links and selection targets until the new size is ready.
      if (pdf) container.querySelector('.pdf-page')?.replaceChildren()
    }
  }, [
    v,
    i,
    pdf,
    pdf ? width : !!width,
    pdf && p.fitPage ? height : 0,
    p.zoom,
    props.rotation,
    props.rev,
    pageText,
  ])
  useLayoutEffect(() => {
    if (loaded.current === i) place(dest)
  }, [dest])
  useLayoutEffect(() => {
    if (loaded.current === i) place(point.current)
  }, [p.size, p.leading, p.font, p.width, p.widthPercent, p.flow, p.gap, p.indent, p.justify])
  useEffect(() => {
    if (loaded.current === i && current.current) paint(current.current, marks, i, dest, props.spoken)
    const t = setTimeout(() => CSS.highlights?.delete('target'), 4300)
    return () => clearTimeout(t)
  }, [marks, dest, ready, props.spoken])
  useEffect(() => {
    const el = scroll.current!
    let distance = 0,
      last = 0
    const wheel = (ev: WheelEvent) => {
      if (ev.ctrlKey) return
      const t = performance.now()
      const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY
      if (!delta) return
      if (columns) ev.preventDefault()
      if (t - last > 150) distance = 0
      last = t
      if (t < still.current) {
        still.current = t + 100
        return
      }
      if (
        !columns &&
        ((delta < 0 && el.scrollTop > 0) ||
          (delta > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 2))
      ) {
        still.current = t + 155
        return
      }
      if (!columns && Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return
      distance += delta
      if (Math.abs(distance) >= (columns ? 45 : 92)) {
        latestStep.current(Math.sign(distance), true)
        distance = 0
        still.current = t + 340
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [columns])
  const selection = () => {
    const sel = getSelection(),
      map = current.current
    if (!map || !sel || !sel.rangeCount || sel.isCollapsed) return onSelect()
    const r = sel.getRangeAt(0)
    if (!slot.current?.contains(r.commonAncestorContainer)) return onSelect()
    const [start, end] = map.offsets(r)
    if (!map.text.slice(start, end).trim()) return onSelect()
    const rect = r.getBoundingClientRect()
    onSelect({
      passage: pdf
        ? scanPassage(map, i, v.sections[i], start, end)
        : { ...passage(v.sections, i, start, end), text: map.text.slice(start, end) },
      x: rect.left + rect.width / 2,
      y: rect.top,
      bottom: rect.bottom,
    })
  }
  const click = async (e: React.MouseEvent) => {
    const node = e.target as HTMLElement
    const pdfLink = node.closest<HTMLElement>('[data-pdf-section]')
    if (pdfLink) {
      onJump({ section: Number(pdfLink.dataset.pdfSection) })
      return
    }
    if (node.closest('button') || !getSelection()?.isCollapsed) return
    if (node instanceof HTMLImageElement && node.src) {
      props.onImage(node.src)
      return
    }
    const link = node.closest<HTMLElement>('[data-jump]')
    const href = link?.dataset.jump
    if (href) {
      e.preventDefault()
      const target = await v.resolve(href, i)
      if (target?.anchor && link?.dataset.noteRef && current.current) {
        const p = link.closest('p,li,dd,blockquote,figcaption')
        const context = p && elementPassage(current.current, p, i, v.sections[i].title)
        try {
          const page = target.section === i ? slot.current! : await v.load(target.section)
          const note = noteTarget(page, target.anchor, target.section, v.sections[target.section].title)
          if (note) {
            props.onFootnote(note, context ?? undefined, link.getBoundingClientRect())
            return
          }
        } catch {}
      }
      if (target) onJump(target)
      else g.toast('未找到书内链接的位置')
      return
    }
    const map = current.current
    if (map)
      for (const m of marks.filter((m) => m.section === i && m.end > m.start)) {
        if (m.kind === 'bookmark' || m.kind === 'answer') continue
        const r = readingRange(map, m)
        if (
          r &&
          Array.from(r.getClientRects()).some(
            (b) => b.left <= e.clientX && b.right >= e.clientX && b.top <= e.clientY && b.bottom >= e.clientY,
          )
        ) {
          props.onMark(m)
          return
        }
      }
    if (map) listenAt(map, i, e, props.onListen)
  }
  const percent = pageWidthPercent(p)
  const vars = {
    '--reading-font': fonts[p.font],
    '--size': p.size + 'px',
    '--leading': p.leading,
    '--width': percent ? percent + '%' : p.width + 'px',
    '--gap': p.gap + 'em',
    '--indent': p.indent ? '2em' : '0',
    '--align': p.justify ? 'justify' : 'start',
  } as React.CSSProperties
  return (
    <div className="stage" style={vars}>
      <div
        ref={scroll}
        className={'paper ' + (pdf ? 'fixed' : columns ? 'turning' : 'scrolling')}
        onScroll={schedule}
        onMouseUp={selection}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).matches('[data-jump]')) {
            e.preventDefault()
            ;(e.target as HTMLElement).click()
          }
        }}
        onKeyUp={(e) => {
          if (e.shiftKey) selection()
        }}
        onClick={click}
      >
        <div className="sheet" ref={slot} onScroll={schedule} />
        {error ? (
          <div className="page-error">
            <p>这一页暂时无法显示</p>
            <small>{error}</small>
          </div>
        ) : !pending && ready > 0 && !pdf && !v.sections[i].text.trim() && v.pdf ? (
          <div className="page-error">
            <p>这页没有可提取的文字</p>
            <button className="secondary row" onClick={props.onOCR}>
              <ScanText />
              识别本页文字
            </button>
          </div>
        ) : null}
        {!columns && !pdf && nextSection >= 0 && !pending && (
          <button className="chapter-next row" onClick={() => onJump({ section: nextSection }, false)}>
            下一节 · {v.sections[nextSection].title}
            <ChevronDown />
          </button>
        )}
      </div>
      {pending && <Loading text="正在排版…" />}
      {columns && sheet[1] > 1 && (
        <div className="column-count">
          {sheet[0]} / {sheet[1]}
        </div>
      )}
    </div>
  )
})
