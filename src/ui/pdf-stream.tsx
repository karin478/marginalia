import { forwardRef, useEffect, useLayoutEffect, useMemo, useImperativeHandle, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { errText, clamp, type Point, type Passage } from '../core/types'
import { streamLayout, streamPosition, streamWindow, type PageSlot } from '../core/pdf-layout'
import { bookOffset, enableScan, readingRange, scanMap, scanPassage } from './pdf-map'
import type { TextMap } from './text'
import type { PdfVolume } from './pdf'
import type { Destination } from './volume'
import { type StageProps, type Controls, paintPages, listenAt } from './stage'
import { useLive } from './components'

type PageProps = {
  pdf: PdfVolume
  i: number
  slot: PageSlot
  width: number
  height: number
  zoom: number
  rotation: number
  distance: number
  mounted: (n: number, map?: TextMap, ratio?: number) => void
}
function Page({ i, pdf, width, height, zoom, rotation, slot, mounted, distance }: PageProps) {
  const host = useRef<HTMLDivElement>(null)
  const [err, error] = useState('')
  const mount = useLive(mounted)
  useEffect(() => {
    const el = host.current!
    const controller = new AbortController()
    error('')
    const load = async () => {
      const root = await pdf.render(i, width, zoom, rotation, height || undefined, controller.signal)
      if (controller.signal.aborted) return
      el.replaceChildren(root)
      const layer = root.querySelector<HTMLElement>('.textLayer')!
      const ratio = parseFloat(root.style.height) / parseFloat(root.style.width)
      const ready = () =>
        mount.current(
          i,
          scanMap(layer, () => pdf.live.current(i)),
          rotation % 180 ? 1 / ratio : ratio,
        )
      ready()
      enableScan(pdf.live, i, layer, rotation, controller.signal, ready)
    }
    // Give visible pages first use of PDF.js. No task for a distant
    // transient slot is started during a fast scroll or window resize.
    const queued = window.setTimeout(
      () =>
        void load().catch((e) => {
          if (!controller.signal.aborted) error(errText(e))
        }),
      distance * 32,
    )
    return () => {
      window.clearTimeout(queued)
      controller.abort()
      mount.current(i)
      el.replaceChildren()
    }
  }, [i, width, height, zoom, rotation, pdf])
  return (
    <div
      className="pdf-slot"
      data-page={i + 1}
      style={{ top: slot.top, width: slot.width, height: slot.height }}
    >
      <span className="pdf-slot-label">{err || '第 ' + (i + 1) + ' 页'}</span>
      <div ref={host} />
    </div>
  )
}

function textBounds(map: TextMap, rect: DOMRect) {
  let start = Infinity,
    end = 0
  const range = document.createRange()
  for (const r of map.runs) {
    range.selectNodeContents(r.node)
    const box = range.getBoundingClientRect()
    if (box.bottom <= rect.top || box.top >= rect.bottom || box.right <= rect.left || box.left >= rect.right)
      continue
    const a = bookOffset(map, r.start),
      b = bookOffset(map, r.end, true)
    if (a != null) start = Math.min(start, a)
    if (b != null) end = Math.max(end, b)
  }
  return { start: Number.isFinite(start) ? start : 0, end }
}

export const PdfStream = forwardRef<Controls, StageProps>(function PdfStream(props, ref) {
  const { volume: v, prefs: p, rotation, dest, marks, onJump, onSelect, g } = props
  const scroll = useRef<HTMLDivElement>(null)
  const [size, measure] = useState({ width: 0, height: 0 })
  const [top, move] = useState(0)
  const direction = useRef(1)
  const previousTop = useRef(0)
  const settle = useRef(0)
  const [ratios, learn] = useState(new Map<number, number>())
  const [revision, refresh] = useState(0)
  const maps = useRef(new Map<number, TextMap>())
  const position = useRef<Point>({
    section: dest.section,
    start: dest.start ?? 0,
    fraction: dest.fraction ?? 0,
    progress: 0,
  })
  const pending = useRef<Destination | null>(dest)
  const userTarget = useRef<Destination | null>(dest)
  const edge = useRef(0)
  const frame = useRef(0)
  const count = v.sections.length
  const layout = useMemo(
    () => streamLayout(count, size.width, size.height, p.zoom, !!p.fitPage, rotation, ratios),
    [count, size, p.zoom, p.fitPage, rotation, ratios],
  )
  const previous = useRef<PageSlot[]>([])
  const lastTarget = useRef<Destination | null>(null)
  const mounted = (n: number, map?: TextMap, ratio?: number) => {
    if (!map) {
      maps.current.delete(n)
      return
    }
    maps.current.set(n, map)
    if (ratio && Number.isFinite(ratio))
      learn((prev) => {
        if (Math.abs((prev.get(n) ?? 0) - ratio) < 0.0001) return prev
        return new Map(prev).set(n, ratio)
      })
    refresh((x) => x + 1)
  }
  const report = (fast = false) => {
    const el = scroll.current
    if (!el || !size.width) return
    const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 2
    const spot = streamPosition(layout, el.scrollTop, el.clientHeight)
    const section = atEnd ? count - 1 : spot.section
    const offset = clamp((el.scrollTop - layout[section].top) / layout[section].height)
    const map = maps.current.get(section)
    const visible = !fast && map ? textBounds(map, el.getBoundingClientRect()) : { start: 0, end: 0 }
    const original = v.sections[section].text
    const start = fast && position.current.section === section ? position.current.start : visible.start
    const progress = atEnd ? 1 : (section + offset) / count
    const pt = { section, start, fraction: offset, progress }
    edge.current =
      visible.end ||
      Math.floor(
        original.length *
          clamp((el.scrollTop + el.clientHeight - layout[section].top) / layout[section].height),
      )
    position.current = pt
    move(el.scrollTop)
    const view = {
      format: props.format,
      section,
      total: count,
      start,
      end: Math.max(start, edge.current),
      progress,
    }
    props.onPoint(pt, view)
    return view
  }
  const latest = useLive(report)
  const schedule = () => {
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        const now = scroll.current?.scrollTop ?? 0
        const delta = now - previousTop.current
        if (Math.abs(delta) > 6) direction.current = Math.sign(delta)
        previousTop.current = now
        if (Math.abs(delta) > 18) {
          latest.current(true)
          window.clearTimeout(settle.current)
          settle.current = window.setTimeout(() => latest.current(), 90)
        } else latest.current()
      })
  }
  useLayoutEffect(() => {
    const el = scroll.current!
    const check = () =>
      measure((s) =>
        el.clientWidth === s.width && el.clientHeight === s.height
          ? s
          : { width: el.clientWidth, height: el.clientHeight },
      )
    const observer = new ResizeObserver(check)
    observer.observe(el)
    check()
    return () => {
      observer.disconnect()
      window.clearTimeout(settle.current)
      cancelAnimationFrame(frame.current)
      CSS.highlights?.clear()
    }
  }, [])
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el || !size.width) return
    if (lastTarget.current !== dest) {
      if (!dest.scrolling) {
        pending.current = dest
        userTarget.current = dest
      }
      lastTarget.current = dest
    }
    const old = previous.current
    if (old !== layout && !pending.current && old.length) {
      const i = streamPosition(old, el.scrollTop, el.clientHeight).section
      const prior = old[i]
      const offset = el.scrollTop - prior.top
      const delta = offset < 0 ? offset : (offset / prior.height) * layout[i].height
      el.scrollTop = layout[i].top + delta
    }
    previous.current = layout
    const target = pending.current
    if (target) {
      const box = layout[target.section]
      const map = maps.current.get(target.section)
      const range =
        target.end && map
          ? readingRange(map, { ...target, start: target.start ?? 0, end: target.end })
          : undefined
      const rect = range?.getClientRects()[0]
      if (rect)
        el.scrollTop = el.scrollTop + rect.top - el.getBoundingClientRect().top - el.clientHeight * 0.2
      else el.scrollTop = box.top - 20 + box.height * (target.fraction ?? 0)
      if (map?.runs.length || !target.end || ['empty', 'failed'].includes(v.pdf!.live.state(target.section)))
        pending.current = null
    }
    move(el.scrollTop)
    schedule()
  }, [layout, dest, revision])
  useEffect(() => {
    paintPages(maps.current, marks, userTarget.current ?? dest, props.spoken)
    const t = setTimeout(() => {
      CSS.highlights?.delete('target')
      userTarget.current = null
    }, 4300)
    return () => clearTimeout(t)
  }, [marks, dest, revision, props.spoken])
  const step = (delta: number) => {
    const to = position.current.section + delta
    if (to >= 0 && to < count) onJump({ section: to }, false)
    else g.toast(delta > 0 ? '已经是最后一页' : '已经是第一页')
  }
  useImperativeHandle(ref, () => ({
    range: (r) => {
      const map = maps.current.get(r.section)
      return map ? readingRange(map, r) : null
    },
    step,
    point: () => position.current,
    edge: () => edge.current,
    capture: report,
    clear: () => {
      getSelection()?.removeAllRanges()
      onSelect()
    },
  }))
  const select = () => {
    const sel = getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return onSelect()
    const r = sel.getRangeAt(0)
    if (!scroll.current?.contains(r.commonAncestorContainer)) return onSelect()
    const parts: Passage[] = []
    for (const [i, map] of [...maps.current].sort((a, b) => a[0] - b[0])) {
      if (!map.runs.length) continue
      const ancestor = map.runs[0].node.parentElement?.closest('.textLayer')
      if (!ancestor || !r.intersectsNode(ancestor)) continue
      const start = ancestor.contains(r.startContainer) ? map.location(r.startContainer, r.startOffset) : 0
      const end = ancestor.contains(r.endContainer)
        ? map.location(r.endContainer, r.endOffset)
        : map.text.length
      const text = map.text.slice(start, end)
      if (text.trim()) parts.push(scanPassage(map, i, v.sections[i], start, end))
    }
    if (!parts.length) return onSelect()
    if (parts.length > 6) {
      g.toast('每次最多选 6 页。请分开选取。')
      return onSelect()
    }
    const rect = r.getBoundingClientRect()
    onSelect({
      passage: parts[0],
      continuations: parts.slice(1),
      x: rect.left + rect.width / 2,
      y: rect.top,
      bottom: rect.bottom,
    })
  }
  const click = (event: MouseEvent) => {
    if (!getSelection()?.isCollapsed) return
    const target = event.target as HTMLElement
    const link = target.closest<HTMLElement>('[data-pdf-section]')
    if (link) {
      onJump({ section: Number(link.dataset.pdfSection) })
      return
    }
    const section = Number(target.closest<HTMLElement>('[data-page]')?.dataset.page) - 1
    const map = maps.current.get(section)
    if (!map) return
    for (const n of marks) {
      if (n.section !== section || n.kind === 'answer' || n.kind === 'bookmark') continue
      const range = readingRange(map, n)
      if (
        range &&
        Array.from(range.getClientRects()).some(
          (r) =>
            r.left <= event.clientX &&
            r.right >= event.clientX &&
            r.top <= event.clientY &&
            r.bottom >= event.clientY,
        )
      ) {
        props.onMark(n)
        return
      }
    }
    listenAt(map, section, event, props.onListen)
  }
  const pages = size.width ? streamWindow(layout, top, size.height, direction.current) : []
  const last = layout.at(-1)!
  return (
    <div className="stage">
      <div
        className="paper pdf-stream"
        ref={scroll}
        onScroll={schedule}
        onWheel={() => {
          pending.current = null
        }}
        onMouseUp={select}
        onClick={click}
      >
        <div
          className="stream-strip"
          style={{
            height: last.top + last.height + 20,
            minWidth: Math.max(0, ...pages.map((i) => layout[i].width + 24)),
          }}
        >
          {pages.map((i) => (
            <Page
              key={i}
              pdf={v.pdf!}
              i={i}
              slot={layout[i]}
              distance={Math.ceil(
                Math.max(0, layout[i].top - top - size.height, top - layout[i].top - layout[i].height) /
                  Math.max(size.height, layout[i].height),
              )}
              width={size.width}
              height={p.fitPage ? size.height : 0}
              zoom={p.zoom}
              rotation={rotation}
              mounted={mounted}
            />
          ))}
        </div>
      </div>
    </div>
  )
})
