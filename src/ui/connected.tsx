import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type DragEvent,
} from 'react'
import { BookOpenText, GripVertical, Highlighter, MessageSquareText } from 'lucide-react'
import { attachmentNotes, linkedNotes, type RefNote, type Card, sourceFor, cardFor } from '../core/connected'
import { parseReaderUrl } from '../core/links'
import type { Book, Passage, ReadingView } from '../core/types'
import { clamp } from '../core/types'
import { pageAt } from '../core/editions'
import { placeQuote } from '../core/work'
import { useLive } from './components'
import type { Controls } from './stage'
import type { Volume } from './volume'
import type { JournalControl } from './journal'

type Insert = (cards: Card[], drop?: DragEvent) => void
const mime = 'application/x-yebian-quote'
type Port = {
  book: Book
  marks: Passage[]
  family: string[]
  insert: RefObject<Insert | null>
  carrying: RefObject<Card[] | null>
  jump: (r: Passage) => void
  reset: () => void
  warn: (s: string) => void
  make: (r: Passage) => Card
}
export const Quoting = createContext<Port>(null!)
export function useQuoting(
  book: Book,
  family: Book[],
  v: Volume,
  marks: Passage[],
  jump: Port['jump'],
  reset: Port['reset'],
  warn: Port['warn'],
): Port {
  const insert = useRef<Insert | null>(null),
    carrying = useRef<Card[] | null>(null)
  return {
    book,
    family: family.map((x) => x.id),
    marks,
    reset,
    warn,
    insert,
    carrying,
    jump,
    make: (r) =>
      cardFor(book.id, book.title, {
        ...r,
        edition: book.id,
        sourcePage: r.sourcePage ?? (v.pdf ? r.section + 1 : pageAt(v.originalPages, r.section, r.start)),
      }),
  }
}
function valid(port: Port, items: Passage[]) {
  if (items.some((p) => !p.text.trim() || p.image || p.text.length > 60000)) {
    port.warn('请选择较短的文字摘录。')
    return
  }
  return items.map(port.make)
}
export function startCard(port: Port, items: Passage[], e: DragEvent) {
  const cards = valid(port, items)
  if (!cards) return e.preventDefault()
  port.carrying.current = cards
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData(mime, 'quote')
}
function pickup(port: Port, items: Passage[]) {
  return {
    draggable: true,
    'data-grip': 'true',
    onDragStart: (e: DragEvent) => startCard(port, items, e),
    onDragEnd: () => {
      port.carrying.current = null
    },
    onClick: () => {
      const cards = valid(port, items)
      if (cards && port.insert.current) {
        port.insert.current(cards)
        port.reset()
      }
    },
  }
}
export function Grip({ items }: { items: Passage[] }) {
  const port = useContext(Quoting)
  return (
    <button
      className="row quote-grip"
      title="拖到白板或某个导图节点，也可以直接点击"
      aria-label="拖入当前图"
      {...pickup(port, items)}
    >
      <GripVertical size={16} />
      入图
    </button>
  )
}
export function Tray() {
  const port = useContext(Quoting)
  const [visible, toggle] = useState(false)
  if (!port.marks.length) return null
  return (
    <div className="quote-tray">
      <button
        aria-label="从已有划线入图"
        aria-expanded={visible}
        onClick={() => toggle(!visible)}
        title="从已有划线入图"
      >
        <Highlighter size={15} />
      </button>
      {visible && (
        <div>
          <small>拖动或点按，保留出处</small>
          {port.marks.map((r, i) => (
            <button
              key={i}
              className="row"
              {...pickup(port, [r])}
              onClick={() => {
                pickup(port, [r]).onClick()
                toggle(false)
              }}
              onDragEnd={() => {
                port.carrying.current = null
                toggle(false)
              }}
            >
              <GripVertical size={15} />
              <span className="ellip">{r.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
export function useQuoteTarget(apply: Insert) {
  const port = useContext(Quoting)
  const latest = useLive(apply)
  useLayoutEffect(() => {
    port.insert.current = (...a) => latest.current(...a)
    return () => {
      port.insert.current = null
    }
  }, [port.insert])
  const handle = (e: DragEvent) => {
    if (!port.carrying.current || !e.dataTransfer.types.includes(mime)) return
    e.stopPropagation()
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (e.type === 'drop') {
      const cards = port.carrying.current
      port.carrying.current = null
      latest.current(cards, e)
      port.reset()
    }
  }
  const follow = (card: Card | null) => {
    if (!card) return
    const ref = sourceFor(card, port.book.id)
    if (!ref || !port.family.includes(ref.edition ?? port.book.id))
      return port.warn('这个出处指向未关联的版本。')
    port.jump(ref)
  }
  return { target: { onDragOverCapture: handle, onDropCapture: handle }, follow }
}
export function BackToSource({ card, visit, name }: { card: Card; visit: () => void; name: string }) {
  const loc = parseReaderUrl(card.url)
  return (
    <button className="back-source row" title={card.text} aria-label={name} onClick={visit}>
      <BookOpenText size={14} />
      <span className="ellip">
        {card.book} ·{' '}
        {card.page ? '第 ' + card.page + ' 页' : card.title || '第 ' + ((loc?.section ?? 0) + 1) + ' 节'} ·{' '}
        {card.text}
      </span>
    </button>
  )
}

type Pin = { x: number; y: number; entries: RefNote[] }
export function Margin({
  stage,
  j,
  v,
  open,
  view,
}: {
  stage: RefObject<Controls | null>
  j: JournalControl
  v: Volume
  open: (r: RefNote) => void
  view?: ReadingView
}) {
  const port = useContext(Quoting),
    ids = port.family.join('|')
  const links = useMemo(() => linkedNotes(j.data?.body ?? '', port.family), [j.data?.body, ids])
  const diagrams = useMemo(() => attachmentNotes(j.data?.items ?? [], port.family), [j.data?.items, ids])
  const entries = useMemo(() => {
    const list: { ref: Passage; link: RefNote }[] = []
    for (const link of [...links, ...diagrams]) {
      const at = parseReaderUrl(link.url)
      if (!at || at.end <= at.start) continue
      const { book, ...range } = at
      const ref = { ...range, title: '', text: link.quote ?? '', sourcePage: link.page }
      if (book === port.book.id) list.push({ ref, link })
      else if (ref.text) {
        const mapped = placeQuote(ref, v)
        if (mapped) list.push({ ref: mapped, link })
      }
    }
    return list
  }, [links, diagrams, v, view?.section])
  const [pins, set] = useState<Pin[]>([])
  const [active, show] = useState<string>()
  const hideTimer = useRef<number | undefined>(undefined)
  const menu = useRef<HTMLDivElement>(null)
  function reveal(url?: string) {
    window.clearTimeout(hideTimer.current)
    show(url)
  }
  function follow(entry: RefNote) {
    reveal()
    open(entry)
  }
  useLayoutEffect(() => {
    if (!active) return
    if (!menu.current) {
      reveal()
      return
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return
      e.stopPropagation()
      if (menu.current?.contains(document.activeElement))
        menu.current.querySelector('button')?.focus({ preventScroll: true })
      reveal()
    }
    function outside(e: PointerEvent) {
      if (!menu.current?.contains(e.target as Node)) reveal()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [active, pins])
  useLayoutEffect(() => () => window.clearTimeout(hideTimer.current), [])
  useLayoutEffect(() => {
    if (!entries.length) {
      set([])
      return
    }
    const el = document.querySelector<HTMLElement>('.reader .leaf .stage')
    if (!el) return
    let token = 0
    const render = () => {
      token = 0
      const a = el.getBoundingClientRect(),
        placed: Pin[] = []
      if (a.width < 60 || a.height < 60) return set([])
      for (const { ref, link } of entries) {
        const range = stage.current?.range(ref)
        if (!range) continue
        const edge = Array.from(range.getClientRects()).find(
          (r) => r.bottom > a.top + 2 && r.top < a.bottom - 2 && r.left < a.right && r.right > a.left,
        )
        if (!edge) continue
        const y = clamp(Math.round(edge.top + edge.height / 2 - 12), a.top + 2, a.bottom - 28)
        const adjacent = placed.find((p) => Math.abs(p.y - y) < 26)
        if (adjacent) adjacent.entries.push(link)
        else
          placed.push({ x: a.right - 28 - Math.max(el.offsetWidth - el.clientWidth, 11), y, entries: [link] })
      }
      set(placed)
    }
    const schedule = () => {
      if (!token) token = requestAnimationFrame(render)
    }
    const mo = new MutationObserver(schedule),
      ro = new ResizeObserver(schedule)
    mo.observe(el, { childList: true, subtree: true })
    ro.observe(el)
    el.addEventListener('scroll', schedule, true)
    schedule()
    return () => {
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener('scroll', schedule, true)
      cancelAnimationFrame(token)
    }
  }, [entries, view?.start, view?.end, stage])
  return (
    <>
      {pins.map(({ x, y, entries }) => {
        const id = entries[0].url
        const visible = id === active
        return (
          <div
            key={id}
            ref={visible ? menu : undefined}
            className="linked-anchor"
            style={{ left: x, top: y }}
            data-visible={visible || undefined}
            onPointerEnter={() => reveal(id)}
            onPointerLeave={(event) => {
              if (event.currentTarget.contains(document.activeElement)) return
              // A diagonal move from the small pin to the second row can cross open space.
              window.clearTimeout(hideTimer.current)
              hideTimer.current = window.setTimeout(
                () => show((current) => (current === id ? undefined : current)),
                260,
              )
            }}
            onFocus={() => reveal(id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                show((current) => (current === id ? undefined : current))
            }}
          >
            <button
              className="linked-pin"
              aria-label={'关联笔记 ' + entries.length + ' 处'}
              aria-expanded={visible}
              onClick={(event) => {
                if (entries.length === 1) follow(entries[0])
                else {
                  event.currentTarget.focus({ preventScroll: true })
                  reveal(id)
                }
              }}
            >
              <MessageSquareText size={15} />
              {entries.length > 1 && <sup>{entries.length}</sup>}
            </button>
            <div
              className="linked-hint"
              style={{ width: Math.min(290, x - 8), ...(y > innerHeight / 2 ? { bottom: 0 } : { top: 0 }) }}
            >
              <small>本书笔记 · {entries.length} 处引用</small>
              {entries.map((r, k) => (
                <button key={k} onClick={() => follow(r)}>
                  {r.preview}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </>
  )
}
