import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, Link2, Unlink, FileScan, Plus, Minus, X } from 'lucide-react'
import { clamp, errText, type Book, type Passage, type ReadingView } from '../core/types'
import type { Side } from '../core/dock'
import { sourceAnchor, uniqueLine, type SourceAnchor } from '../core/source-page'
import { Icon } from './components'
import type { Volume } from './volume'
import type { Controls } from './stage'
import { enableScan } from './pdf-map'
import { textMap } from './text'
import './original.css'

type Props = {
  v: Volume
  book: Book
  family: Book[]
  view?: ReadingView
  selection?: Passage
  stage: RefObject<Controls | null>
  side: Side
  show: (next: Side) => boolean
  focused: boolean
}
export function useOriginal({ v, book, family, view, selection, stage, side, show, focused }: Props) {
  const pdfs = family.filter((b) => b.format === 'PDF')
  const [override, pick] = useState('')
  const source =
    pdfs.find((b) => b.id === override) || pdfs.find((b) => b.id === book.scan?.source) || pdfs[0]
  const enabled = book.format === 'EPUB' && !!source
  const [prior, pin] = useState<Side>()
  const [peek, flash] = useState(false)
  const [cursor, at] = useState<{ section: number; start: number; end: number; x: number }>()
  const timer = useRef(0),
    held = useRef(false),
    hover = useRef(0)
  const pinned = prior !== undefined && !side
  const visible = enabled && (pinned || peek) && !focused
  const hide = () => {
    pin(undefined)
    flash(false)
    at(undefined)
  }
  const close = () => {
    if (pinned) show(prior!)
    hide()
  }
  const toggle = () => {
    if (pinned) return close()
    if (show('')) {
      pin(side)
      flash(false)
    }
  }
  useEffect(() => {
    if (side || focused || !enabled) hide()
  }, [side, focused, enabled])
  useEffect(() => {
    if (!enabled) return
    const stop = () => {
      window.clearTimeout(timer.current)
      flash(false)
    }
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('blur', stop)
      window.clearTimeout(timer.current)
      window.clearTimeout(hover.current)
    }
  }, [enabled])
  const trigger = enabled && (
    <button
      className="row open-desk original-trigger"
      title="点按固定原页 · 按住临时查看"
      aria-label="对照原页"
      aria-pressed={pinned}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        held.current = false
        if (pinned) return
        e.currentTarget.setPointerCapture(e.pointerId)
        timer.current = window.setTimeout(() => {
          held.current = true
          flash(true)
        }, 225)
      }}
      onLostPointerCapture={() => {
        window.clearTimeout(timer.current)
        flash(false)
      }}
      onPointerUp={() => {
        window.clearTimeout(timer.current)
        flash(false)
      }}
      onClick={(e) => {
        if (!held.current || e.detail === 0) toggle()
        held.current = false
      }}
    >
      <FileScan size={16} />
      <span>原页</span>
    </button>
  )
  const move = (e: React.PointerEvent) => {
    if (!pinned || e.buttons || !view) return
    window.clearTimeout(hover.current)
    const { clientX, clientY } = e
    if (!(e.target as Element).closest('.prose')) return
    hover.current = window.setTimeout(() => {
      const x = stage.current?.offsetAt?.(clientX, clientY)
      if (x != null) at({ section: view.section, start: view.start, end: view.end, x })
    }, 170)
  }
  const leave = () => window.clearTimeout(hover.current)
  const focus =
    view && cursor?.section === view.section && cursor.start === view.start && cursor.end === view.end
      ? cursor.x
      : undefined
  const selected = view && selection?.section === view.section ? selection : undefined
  const location = view ? { ...view, focus: selected?.start ?? focus, until: selected?.end } : undefined
  const pane = visible ? (
    <Original
      key={source.id}
      source={source}
      pdfs={pdfs}
      pick={pick}
      pinned={pinned}
      v={v}
      loc={location}
      mapped={book.scan?.source === source.id}
      close={close}
    />
  ) : null
  return { trigger, pane, pinned, close, move, leave }
}

type Place = ReadingView & { focus?: number; until?: number }
type PaneProps = {
  source: Book
  pdfs: Book[]
  pick: (id: string) => void
  pinned: boolean
  v: Volume
  loc?: Place
  mapped: boolean
  close: () => void
}
function Original({ source, pdfs, pick, pinned, v, loc, mapped, close }: PaneProps) {
  const [original, ready] = useState<Volume>()
  const [error, warn] = useState('')
  const [width, size] = useState<number>()
  const [page, manual] = useState<number>()
  const [scale, zoom] = useState(1)
  const [status, say] = useState('')
  const [bounds, resize] = useState(innerWidth)
  const [offset, shift] = useState(0)
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true,
      release: (() => void) | undefined
    // Isolated PDF.js instance. The reference page never becomes the active
    // reading session and does not change either edition's saved location.
    void import('./pdf')
      .then(async ({ makePdf }) => {
        if (!active) return
        const pdf = await makePdf(source, [])
        if (!active) return pdf.close()
        release = pdf.close
        ready(pdf)
      })
      .catch((e) => {
        if (active) warn(errText(e))
      })
    const onResize = () => resize(innerWidth)
    window.addEventListener('resize', onResize)
    return () => {
      active = false
      release?.()
      window.removeEventListener('resize', onResize)
    }
  }, [source.id])
  const max = Math.max(254, Math.floor(bounds * 0.69)),
    min = Math.min(298, max)
  const w = clamp(width ?? Math.round(bounds * 0.43), min, max)
  const count = original?.sections.length ?? 1
  const pages = mapped && v.originalPages?.length === count ? v.originalPages : undefined
  const target = loc
    ? sourceAnchor(v.sections[loc.section]?.text ?? '', loc, pages, count, loc.focus, loc.until)
    : { page: 1, line: '', exact: false }
  const n = page ?? clamp(target.page + offset, 1, count)
  const link = page === undefined && offset === 0 && target.exact
  const pageLabel = '第 ' + n + ' 页'
  return (
    <aside
      ref={root}
      aria-label="PDF 原页对照"
      className="original-pane"
      data-pinned={pinned}
      style={{ width: w }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    >
      {pinned && (
        <div
          className="original-grab"
          tabIndex={0}
          role="separator"
          aria-label="调整原页宽度"
          aria-orientation="vertical"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={w}
          onDoubleClick={() => size(undefined)}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.stopPropagation()
              e.preventDefault()
              size(clamp(w + (e.key === 'ArrowLeft' ? 28 : -28), min, max))
            }
          }}
          onPointerDown={(e) => {
            if (e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              e.preventDefault()
            }
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId) && root.current)
              size(clamp(root.current.getBoundingClientRect().right - e.clientX, min, max))
          }}
        />
      )}
      <div className="original-bar row">
        <strong title={source.title}>原页</strong>
        {pdfs.length > 1 && (
          <select value={source.id} aria-label="选择原 PDF" onChange={(e) => pick(e.target.value)}>
            {pdfs.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        )}
        <Icon name="上一张原页" disabled={n <= 1} onClick={() => manual(n - 1)}>
          <ChevronLeft />
        </Icon>
        <label title="输入页码后回车">
          <input
            key={n}
            type="number"
            min={1}
            max={count}
            aria-label="跳到 PDF 原页"
            defaultValue={n}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                const value = e.currentTarget.valueAsNumber
                if (Number.isInteger(value)) manual(clamp(value, 1, count))
              }
            }}
          />{' '}
          / {count}
        </label>
        <Icon name="下一张原页" disabled={n >= count} onClick={() => manual(n + 1)}>
          <ChevronRight />
        </Icon>
        <Icon
          name={page !== undefined || offset ? '恢复跟随正文' : '暂停跟随正文'}
          aria-pressed={page === undefined}
          onClick={() => {
            if (page !== undefined || offset) {
              manual(undefined)
              shift(0)
            } else manual(n)
          }}
        >
          {page !== undefined ? <Unlink /> : <Link2 />}
        </Icon>
        <Icon name="缩小原页" disabled={scale <= 0.6} onClick={() => zoom(Math.max(0.6, scale - 0.2))}>
          <Minus />
        </Icon>
        <button title="恢复原页大小" onClick={() => zoom(1)}>
          {Math.round(scale * 100)}%
        </button>
        <Icon name="放大原页" disabled={scale >= 3} onClick={() => zoom(Math.min(3, scale + 0.2))}>
          <Plus />
        </Icon>
        {pinned && (
          <Icon name="关闭原页" onClick={close}>
            <X />
          </Icon>
        )}
      </div>
      {original ? (
        <Page
          pdf={original.pdf!}
          index={n - 1}
          width={w}
          scale={scale}
          target={link ? target : undefined}
          say={say}
        />
      ) : (
        <div className="original-loading">{error || '正在读取原页…'}</div>
      )}
      <div className="original-status row">
        <span role="status">
          {pageLabel} ·{' '}
          {page !== undefined
            ? '已暂停跟随'
            : offset
              ? '跟随偏移 ' + (offset > 0 ? '+' : '') + offset
              : !link
                ? '按进度估算，请手动核对'
                : status || '跟随正文'}
        </span>
        {page !== undefined && (
          <button
            onClick={() => {
              shift(n - target.page)
              manual(undefined)
            }}
          >
            按此偏移跟随
          </button>
        )}
        {page === undefined && !offset && pinned && <small>悬停或选择正文定位</small>}
      </div>
    </aside>
  )
}

function Page({
  pdf,
  index,
  width,
  scale,
  target,
  say,
}: {
  pdf: NonNullable<Volume['pdf']>
  index: number
  width: number
  scale: number
  target?: SourceAnchor
  say: (s: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [error, warn] = useState('')
  const [page, show] = useState<{
    node: HTMLElement
    layer: HTMLElement
    map: ReturnType<typeof textMap>
    index: number
  }>()
  useEffect(() => {
    const el = host.current!
    const ctrl = new AbortController()
    show(undefined)
    say('正在核对…')
    warn('')
    const load = async () => {
      const node = await pdf.render(index, Math.max(240, width + 5), scale, 0, undefined, ctrl.signal)
      if (ctrl.signal.aborted) return
      node.querySelectorAll('.pdf-link').forEach((x) => x.remove())
      el.replaceChildren(node)
      const layer = node.querySelector<HTMLElement>('.textLayer')!
      const ready = () => {
        if (!ctrl.signal.aborted) show({ node, layer, map: textMap(layer), index })
      }
      ready()
      enableScan(pdf.live, index, layer, 0, ctrl.signal, ready)
    }
    const t = window.setTimeout(
      () =>
        void load().catch((e) => {
          if (!ctrl.signal.aborted) {
            say('未载入原页')
            warn(errText(e))
          }
        }),
      55,
    )
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
      el.replaceChildren()
    }
  }, [pdf, index, width, scale])
  const line = target?.line
  useLayoutEffect(() => {
    if (!page || page.index !== index || !page.node.isConnected) return
    const { node, map } = page
    const match = line && uniqueLine(map.text, line)
    const range = match ? map.range(match.start, match.end) : null
    const box = node.getBoundingClientRect()
    const markers: HTMLElement[] = []
    if (range)
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1 || r.height < 1) continue
        const marker = document.createElement('i')
        marker.className = 'line-match'
        Object.assign(marker.style, {
          left: r.left - box.left - 1 + 'px',
          top: r.top - box.top + 'px',
          width: r.width + 2 + 'px',
          height: r.height + 'px',
        })
        node.append(marker)
        markers.push(marker)
      }
    say(markers.length ? '原句已定位' : '仅定位到页')
    if (markers.length)
      markers[0].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    return () => {
      markers.forEach((m) => m.remove())
    }
  }, [page, line, index])
  return (
    <div className="original-page" data-number={index + 1}>
      {error && <p role="status">{error}</p>}
      {!error && !page && <span className="original-wait">正在载入第 {index + 1} 页…</span>}
      <div ref={host} className="original-canvas" />
    </div>
  )
}
