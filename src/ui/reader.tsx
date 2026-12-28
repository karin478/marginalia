import { useOriginal } from './original'
import { ReadingDesk, useDesk } from './desk'
import { Columns2, Users, BookMarked, BookOpenText } from 'lucide-react'
import { Grip, Quoting, Margin, startCard, useQuoting } from './connected'
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react'
import {
  X,
  BookA,
  Network,
  Headphones,
  BookOpenCheck,
  Crop,
  Link2,
  RectangleVertical,
  MoveHorizontal,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Copy,
  ListTree,
  Maximize,
  MessageCircleQuestion,
  Minimize,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  Plus,
  RotateCw,
  ScanText,
  Search,
  Type,
  ZoomIn,
  ZoomOut,
  FileText,
  FileImage,
  Ellipsis,
  Highlighter,
} from 'lucide-react'
import { parseReaderUrl, readerUrl } from '../core/links'
import {
  answerForNote,
  exportReading,
  recognizeRange,
  pdfViewport,
  ownsSpace,
  mergeMarkChanges,
  type MarkChange,
} from './reader-safety'
import {
  writeClipboard,
  api,
  Icon,
  pct,
  Modal,
  Loading,
  useKeys,
  useCommand,
  useLive,
  type Global,
} from './components'
import {
  projectMarks,
  sharedPosition,
  seekEdition,
  editOriginal,
  placeQuote,
  resolvePosition,
} from '../core/work'
import { pageAt, editionLabel } from '../core/editions'
import { typeShortcut } from './floating'
import { Instant } from './instant'
import { Inquiry, type InquiryJob, type CustomSelection } from './inquiry'
import { useJournal, Notebook } from './journal'
import { Listen } from './listen'
import type { Cue, Spot } from '../core/speech'
import { FigureEditor } from './figure'
import { DesktopButton } from './desktop'
import { readingRanges } from './reading-ranges'
import { PdfStream } from './pdf-stream'
import { Stage, type Controls, type SelectionInfo } from './stage'
import { Chat, type AskSignal } from './chat'
import { Appearance, Notes, Navigation, NoteEditor, Palette } from './panels'
import {
  clamp,
  defaultPrefs,
  bookMode,
  errText,
  uid,
  providerName,
  type Prefs,
  type ReadingView,
  type Book,
  type Passage,
  type Point,
  type Turn,
  type Color,
  type Mark,
} from '../core/types'
import { wordContext, wordQuestion } from '../core/vocabulary'
import { noteParts, noteSources } from '../core/annotations'
import { SideDock, useReaderDock, canLeaveNote } from './side-dock'
import { chapterRange } from './volume'
import type { Destination, Volume } from './volume'
import { anchor, relocate, quoteChecks, citedPassage } from '../core/provenance'
import { originalPageLabel, passage, progressOf, linearStep } from '../core/reading'

type Props = {
  book: Book
  volume: Volume
  initial?: Destination
  close: () => void
  returnToGuide?: string
  guide: (point: Point, selection?: Passage) => void
  g: Global
  revision: number
  update: (b: Book) => void
}
const mark = (book: string, r: Passage, kind: Mark['kind'], color: Color = 'gold', body = ''): Mark => ({
  ...r,
  book,
  id: uid(),
  created: 0,
  kind,
  color,
  body,
})
import { localDate } from '../core/activity'
import { useReadingTime } from './use-reading-time'
export function Reader({
  book,
  volume: v,
  initial,
  close,
  guide,
  returnToGuide,
  g,
  revision,
  update,
}: Props) {
  const [dest, target] = useState<Destination>(
    () => initial ?? { ...book.point, section: clamp(book.point.section, 0, v.sections.length - 1) },
  )
  const [point, showPoint] = useState<Point>(book.point)
  const [viewport, measureView] = useState<ReadingView>()
  const [records, showMarks] = useState<Mark[]>([])
  const pendingMarks = useRef<MarkChange[] | undefined>(undefined)
  const [marksFailed, markFailure] = useState(false)
  const [marksAttempt, retryMarks] = useState(0)
  const [nav, side] = useState<'toc' | 'search' | ''>('')
  const dock = useReaderDock(initial?.journal, !!returnToGuide && initial?.end != null)
  const journal = useJournal(book, g)
  const desk = useDesk(book.id, g.toast)
  const { mode: panel, show: right, dragging } = dock
  const [focused, focus] = useState(false)
  const [appearance, style] = useState(false)
  const [prefs, local] = useState<Partial<Prefs>>(book.prefs ?? {})
  const [listening, listen] = useState<{ request?: Spot }>()
  const [spoken, speak] = useState<Cue>()
  const toggleListen = () => listen((current) => (current ? undefined : {}))
  const [selected, select] = useState<SelectionInfo>()
  const latestSelection = useLive(selected)
  const [submenu, expandSelection] = useState<'colors' | 'more'>()
  const selectionToolbar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const toolbar = selectionToolbar.current
    if (!selected || !toolbar) return
    const place = () => {
      const gap = 10
      const left = clamp(selected.x - toolbar.offsetWidth / 2, gap, innerWidth - toolbar.offsetWidth - gap)
      const above = selected.y - toolbar.offsetHeight - gap
      const top = above >= 64 ? above : selected.bottom + gap
      toolbar.classList.toggle('above', above >= 64)
      toolbar.classList.toggle('below', above < 64)
      toolbar.style.left = left + 'px'
      toolbar.style.top = clamp(top, 64, innerHeight - toolbar.offsetHeight - 56) + 'px'
      const menu = toolbar.querySelector<HTMLElement>('.selection-more')
      if (!menu) return
      const box = toolbar.getBoundingClientRect()
      const width = menu.offsetWidth
      const textEdge = stage.current?.range(selected.passage)?.commonAncestorContainer
      const body = textEdge?.parentElement?.closest('.sheet')?.getBoundingClientRect()
      const rightmost = innerWidth - width - gap
      // Dock next to the reading column if possible, otherwise beside the toolbar.
      const right = Math.max(box.right, body?.right ?? 0) + gap
      const x =
        right <= rightmost
          ? right
          : box.right + gap <= rightmost
            ? box.right + gap
            : box.left > width + 2 * gap
              ? box.left - width - gap
              : rightmost
      if (x === rightmost && x < box.right + gap)
        toolbar.style.left = Math.max(gap, x - toolbar.offsetWidth - gap) + 'px'
      menu.style.left = x + 'px'
      menu.style.top = clamp(box.top, 64, innerHeight - menu.offsetHeight - 56) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [selected, submenu])
  useEffect(
    () => expandSelection(undefined),
    [selected?.passage.section, selected?.passage.start, selected?.passage.end],
  )
  const [instant, explain] = useState<SelectionInfo & { custom?: InquiryJob }>()
  const [custom, configure] = useState<CustomSelection>()
  const customize = (n?: Mark) => {
    const info = n
      ? { passage: n, continuations: noteParts(n).slice(1), x: innerWidth * 0.65, y: 70, bottom: 86 }
      : selected
    if (!info) return
    configure({ ...info, view: stage.current?.capture() ?? viewport })
    stage.current?.clear()
  }
  const instantAsk = () => {
    if (!selected) return
    explain(selected)
    stage.current?.clear()
  }
  const [editor, setEditor] = useState<Mark>()
  const edit = (n?: Mark) => {
    if (editor && n?.id === editor.id) return
    if (editor && dock.dual && !canLeaveNote()) return
    setEditor(n)
  }
  const [footnote, readFootnote] = useState<{ note: Passage; source?: Passage; anchor: DOMRect }>()
  const [otherBook, inspect] = useState<Passage>()
  const [signal, ask] = useState<AskSignal>()
  const [stack, backlog] = useState<Destination[]>([])
  const [img, zoom] = useState('')
  const [jumping, jumpDialog] = useState(false)
  const [rotation, rotate] = useState(0)
  const [busy, progress] = useState('')
  const [ocrRevision, refresh] = useState(0)
  const [textRevision, updatedText] = useState(0)
  const editions = g.editions.map((b) => b.id).join('|')
  useEffect(() => {
    if (!v.pdf) return
    const live = v.pdf.live
    const off = live.subscribe(() => updatedText((x) => x + 1))
    void live.load(() => api.pdfPages(book.id, v.sections.length)).catch(() => {})
    return off
  }, [v, book.id, editions])
  const family = g.editions.length ? g.editions : [book]
  const stage = useRef<Controls>(null)
  const original = useOriginal({
    book,
    family,
    v,
    view: viewport,
    selection: selected?.passage,
    stage,
    side: panel,
    show: right,
    focused,
  })
  useEffect(() => {
    let current = true
    markFailure(false)
    const changes: MarkChange[] = []
    pendingMarks.current = changes
    void Promise.all(family.map((b) => api.marks(b.id)))
      .then(async (lists) => {
        if (!current) return
        const all = mergeMarkChanges(lists.flat(), changes)
        pendingMarks.current = undefined
        showMarks(all)
        if (!v.originalPages?.length) return
        const load = new Set<number>()
        for (const m of all) {
          if (m.book === book.id || m.kind === 'bookmark') continue
          const pdf = family.find((b) => b.id === m.book)?.format === 'PDF'
          for (const r of [m, ...(m.related ?? [])]) {
            const page = r.sourcePage ?? (pdf ? r.section + 1 : undefined)
            const marker = page && v.originalPages[page - 1]
            if (marker && marker.start == null) load.add(marker.section)
          }
        }
        for (const i of load) {
          if (!current) return
          await v.load(i).catch(() => {})
        }
        if (current && load.size) updatedText((x) => x + 1)
      })
      .catch(() => {
        if (current) {
          pendingMarks.current = undefined
          markFailure(true)
        }
      })
    return () => {
      current = false
    }
  }, [v, book.id, editions, marksAttempt])
  const { marks, other } = useMemo(
    () => projectMarks(records, book.id, family, v),
    [records, v, book.id, editions, revision, textRevision, ocrRevision],
  )
  const decorations = useMemo(() => marks.flatMap(noteParts), [marks])
  // Keep the passage visible without creating a mark or retaining a live DOM selection.
  useEffect(() => {
    const source = custom ?? instant
    if (!source || !CSS.highlights) return
    const ranges = [source.passage, ...(source.continuations ?? [])].flatMap(
      (p) => stage.current?.range(p) ?? [],
    )
    if (ranges.length) CSS.highlights.set('inquiry-source', new Highlight(...ranges))
    return () => {
      CSS.highlights.delete('inquiry-source')
    }
  }, [custom, instant, viewport, decorations, dest, spoken])
  const [ocrDialog, ocrOptions] = useState(false)
  const stopOCR = useRef(false)
  const [colored, rememberColor] = useState<Color>('gold')
  const section = dest.section
  const current = v.sections[section]
  const timer = useRef(0)
  const saved = useRef(book.point)
  const changed = useRef(false)
  // The PDF viewport is per-book even when typography follows global defaults.
  const localViewport = pdfViewport(prefs)
  const only = Object.keys(prefs).length !== Object.keys(localViewport).length
  const p: Prefs = { ...g.prefs, ...prefs }
  if (prefs.width !== undefined) p.widthPercent = prefs.widthPercent
  const lastBody = linearStep(v.sections, v.sections.length, -1)
  const showPdf = !!v.pdf && !p.pdfText
  const continuous = showPdf && p.continuous
  const Sheet = continuous ? PdfStream : Stage
  const sideRef = useRef(panel)
  const bookmark = marks.find(
    (n) => n.kind === 'bookmark' && n.section === section && (v.pdf || Math.abs(n.start - point.start) < 75),
  )
  const changeBook = async (patch: Partial<Book>) => update(await api.change(book.id, patch))
  const setLocal = (next: Partial<Prefs>) => {
    local(next)
    void changeBook({ prefs: next })
  }
  const change = (delta: Partial<Prefs>) => {
    if (only || 'pdfText' in delta || 'zoom' in delta || 'continuous' in delta || 'fitPage' in delta)
      setLocal({ ...prefs, ...delta })
    else g.pref(delta)
  }
  const latestChange = useLive(change)
  const savePoint = () => {
    window.clearTimeout(timer.current)
    if (!changed.current) return
    changed.current = false
    const raw = saved.current
    const shared = raw.shared ?? sharedPosition(raw, v)
    const pt = raw.stamp ? raw : { ...raw, progress: shared.progress, shared, stamp: Date.now() }
    const original = v.pdf ? undefined : (pt.shared?.page ?? pageAt(v.originalPages, pt.section, pt.start))
    void api.change(book.id, {
      point: pt,
      current: original ? '原 PDF 第 ' + original + ' 页' : (v.sections[pt.section]?.title ?? ''),
    })
  }
  const onPoint = (pt: Point, view: ReadingView) => {
    const shared = sharedPosition(pt, v, mappedPage(view))
    measureView({ ...view, progress: shared.progress })
    saved.current = { ...pt, progress: shared.progress, shared, stamp: Date.now() }
    changed.current = true
    showPoint(saved.current)
    if (continuous && pt.section !== section) target({ ...pt, scrolling: true })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(savePoint, 300)
  }
  useReadingTime(book.id)
  useEffect(() => {
    void api.settings().then((s) => {
      if (s.color) rememberColor(s.color)
    })
    window.addEventListener('pagehide', savePoint)
    return () => {
      savePoint()
      stopOCR.current = true
      window.removeEventListener('pagehide', savePoint)
    }
  }, [book.id])
  const [previewPosition, previewSeek] = useState<number>()
  const seeking = useRef<{ held: boolean; value?: number; delay?: number }>({ held: false })
  const cancelSeek = () => {
    clearTimeout(seeking.current.delay)
    seeking.current = { held: false }
    previewSeek(undefined)
  }
  useEffect(() => () => clearTimeout(seeking.current.delay), [])
  const jump = (d: Destination, remember = true) => {
    if (!v.sections[d.section]) return
    if (seeking.current.value != null) cancelSeek()
    if (!d.listening) dock.reveal()
    const previous = { ...saved.current }
    if (remember) backlog((old) => [...old.slice(-29), previous])
    // Navigation can arrive before the new DOM is measured. Keep a synchronous fallback.
    const fraction = clamp(d.fraction ?? (d.start ?? 0) / Math.max(1, v.sections[d.section].text.length))
    saved.current = {
      section: d.section,
      start: d.start ?? 0,
      fraction,
      progress: v.pdf
        ? (d.section + fraction) / v.sections.length
        : progressOf(v.sections, d.section, fraction),
    }
    changed.current = true
    stage.current?.clear()
    if (!d.listening && innerWidth < 1190) side('')
    target({ ...d })
  }
  const finishSeek = () => {
    const value = seeking.current.value
    cancelSeek()
    if (value != null && Math.abs(value - point.progress) > 0.00005) jump(seekEdition(v, value))
  }
  const listenHere = ({ section, start }: Spot) => {
    stage.current?.clear()
    listen({ request: { section, start } })
  }
  const follow = (cue?: Cue) => {
    speak(cue)
    if (!cue) return
    const view = stage.current?.capture()
    if (
      showPdf &&
      v.sections[cue.section].ocr &&
      ['empty', 'failed'].includes(v.pdf!.live.state(cue.section))
    )
      change({ pdfText: true })
    if (view && view.section === cue.section) {
      if (p.flow === 'page' && !showPdf && view.start < cue.end && cue.start < view.end) return
      if (view.start <= cue.start && cue.end <= view.end) return
    }
    jump({ section: cue.section, start: cue.start, end: cue.end, listening: true }, false)
  }
  // A review link can target the PDF which is already open.
  useEffect(() => {
    if (initial?.scanReview && v.pdf) {
      if (p.pdfText) change({ pdfText: false })
      jump(initial, false)
    }
  }, [initial])
  const jumpPassage = (d: Destination) => {
    const r = d as Passage
    if (r.source && r.source !== book.id) {
      inspect(r)
      return
    }
    if (!r.source && r.edition && r.edition !== book.id) {
      const mapped = placeQuote(r, v)
      if (mapped) return jump(mapped)
      if (!r.text && r.sourcePage && (v.pdf || v.originalPages?.[r.sourcePage - 1]))
        return jump(resolvePosition({ section: r.section, page: r.sourcePage, fraction: 0, progress: 0 }, v))
      return g.follow(r.edition, r, saved.current)
    }
    if (!r.text || !v.known.has(d.section)) return jump(d)
    const placed = relocate(r, v.sections[d.section].text)
    if (!placed) {
      if (showPdf && r.ocr) return jump(r)
      g.toast('原文位置有变化，未找到唯一匹配。已打开所在章节。')
      jump({ section: d.section })
    } else jump(placed)
  }
  const port = useQuoting(
    book,
    family,
    v,
    decorations.filter((r) => r.kind === 'highlight' || (r.kind === 'note' && r.text.trim())),
    jumpPassage,
    () => stage.current?.clear(),
    g.toast,
  )
  const chartOpen = !!journal.pageId && panel !== 'chat' && !!panel
  const back = () => {
    if (!stack.length) return
    jump(stack.at(-1)!, false)
    backlog(stack.slice(0, -1))
  }
  const leave = () => {
    savePoint()
    close()
  }
  const toggle = (which: 'toc' | 'search') => {
    side(nav === which ? '' : which)
    focus(false)
    style(false)
  }
  const togglePanel = (which: 'chat' | 'notes') => {
    if (!right(panel === which ? '' : panel === 'both' ? (which === 'chat' ? 'notes' : 'chat') : which))
      return
    focus(false)
    style(false)
    if (innerWidth < 1190) side('')
  }
  const toggleFocus = () => {
    if (focused) {
      focus(false)
      right(sideRef.current)
      return
    }
    sideRef.current = panel
    if (!right('')) return
    focus(true)
    side('')
    style(false)
    stage.current?.clear()
  }
  const prompt = (what: AskSignal) => {
    ask(what)
    if (panel !== 'both') right(dock.prefs.split ? 'both' : 'chat')
    focus(false)
    stage.current?.clear()
    side('')
  }
  const save = async (n: Mark, clear = true) => {
    try {
      const source = records.find((m) => m.book === n.book && m.id === n.id)
      const tag = <T extends Passage>(r: T) =>
        r.source
          ? r
          : {
              ...r,
              sourcePage:
                r.sourcePage ?? (v.pdf ? r.section + 1 : pageAt(v.originalPages, r.section, r.start)),
            }
      const next =
        n.book !== book.id
          ? source
            ? editOriginal(n, source)
            : { ...n, created: n.created || Date.now() }
          : anchor(
              { ...tag(n), related: n.related?.map(tag), created: n.created || Date.now() },
              v.sections[n.section].text,
            )
      await api.saveMark(next)
      pendingMarks.current?.push({ mark: next })
      if (!journal.data?.body && n.kind !== 'bookmark') journal.open('clips')
      showMarks((old) => mergeMarkChanges(old, [{ mark: next }]))
      if (clear && latestSelection.current === selected) stage.current?.clear()
      setEditor((current) => (current?.book === n.book && current.id === n.id ? undefined : current))
      if (n.kind === 'word') g.toast('已存入生词本')
      return true
    } catch (e) {
      g.toast((n.kind === 'bookmark' ? '书签' : '笔记') + '保存失败，请重试。' + errText(e))
      return false
    }
  }
  const remove = async (n: Mark) => {
    try {
      await api.removeMark(n.book, n.id)
    } catch (e) {
      g.toast('删除失败，请重试。' + errText(e))
      return
    }
    pendingMarks.current?.push({ mark: n, remove: true })
    showMarks((old) => mergeMarkChanges(old, [{ mark: n, remove: true }]))
    setEditor((current) => (current?.book === n.book && current.id === n.id ? undefined : current))
    stage.current?.clear()
  }
  const highlight = (color: Color) => {
    if (!selected) return
    rememberColor(color)
    void api.setting('color', color).catch(() => g.toast('无法记住划线颜色。'))
    const changes: Mark[] = []
    for (const r of [selected.passage, ...(selected.continuations ?? [])]) {
      const existing = marks.find(
        (n) =>
          n.kind !== 'bookmark' &&
          n.kind !== 'answer' &&
          n.kind !== 'word' &&
          n.section === r.section &&
          n.start === r.start &&
          n.end === r.end,
      )
      if (existing && editor?.id === existing.id && !canLeaveNote()) return
      changes.push(existing ? { ...existing, color } : mark(book.id, r, 'highlight', color))
    }
    void Promise.all(changes.map((n) => save(n, false))).then((results) => {
      if (results.every(Boolean) && latestSelection.current === selected) stage.current?.clear()
    })
  }
  const collectWord = () => {
    if (!selected || selected.continuations?.length) return
    const r = selected.passage
    const existing = marks.find(
      (n) =>
        n.kind === 'word' &&
        n.section === r.section &&
        n.start === r.start &&
        n.end === r.end &&
        n.text === r.text,
    )
    edit(existing ?? { ...mark(book.id, r, 'word', 'green'), context: wordContext(r, v.sections[r.section]) })
    stage.current?.clear()
  }
  const writeNote = () => {
    const start = saved.current.section === section ? saved.current.start : 0
    const source = selected?.passage ?? passage(v.sections, section, start, start)
    edit({ ...mark(book.id, source, 'note', colored), related: selected?.continuations })
    stage.current?.clear()
  }
  const toggleBookmark = () => {
    if (bookmark) {
      if (editor?.id === bookmark.id && !canLeaveNote()) return
      void remove(bookmark)
      return
    }
    const start = saved.current.section === section ? saved.current.start : 0
    void save(
      mark(
        book.id,
        passage(v.sections, section, start, Math.min(start + 90, current.text.length)),
        'bookmark',
        'green',
      ),
    )
  }
  const appendAnswer = (t: Turn) => {
    if (!journal.data) {
      g.toast(journal.error ? '本书笔记未能打开，请重新加载。' : '本书笔记正在打开，请稍后重试。')
      return false
    }
    if ((journal.pageId || (dock.dual && editor)) && !canLeaveNote()) return false
    if (panel !== 'both' && !right('notes')) return false
    journal.append(
      '### ' +
        (journal.data?.link ? localDate(new Date()) + ' ' : '') +
        t.question +
        '\n\n' +
        answerForNote(t, book.id) +
        '\n\n— ' +
        providerName[t.provider],
    )
    focus(false)
    return true
  }
  const saveAnswer = (t: Turn) => {
    if (!t.refs.length) return
    const matched = quoteChecks(t.answer, t.refs)
    const first = Number(t.answer.match(/\[(\d+)\]/)?.[1])
    const cited = citedPassage(first, t.refs, matched)
    const anchor =
      (cited && !cited.source ? cited : t.refs.find((x) => !x.source)) ??
      passage(v.sections, section, point.start, Math.min(current.text.length, point.start + 100))
    const body = '**' + t.question + '**\n\n' + t.answer + '\n\n— ' + providerName[t.provider]
    const exists = marks.find((m) => m.kind === 'answer' && m.body === body)
    if (exists) {
      edit(exists)
      return
    }
    const original = t.refs.includes(anchor) ? (anchor.edition ?? t.edition ?? book.id) : book.id
    void save({ ...mark(original, anchor, 'answer', 'blue', body), related: t.refs })
  }
  const exportNotes = async () => {
    if (!journal.data && journal.error) {
      journal.retry()
      return g.toast('本书笔记未能打开，正在重新加载。请稍后再导出。')
    }
    try {
      if (await exportReading(api, book, family, journal.data)) g.toast('笔记和对谈已导出')
    } catch (e) {
      g.toast('未能导出笔记和对谈。' + errText(e))
    }
  }
  const recognize = async (all = false) => {
    if (!v.pdf || busy) return
    ocrOptions(false)
    stopOCR.current = false
    const pdf = v.pdf
    try {
      const { count, failed } = await recognizeRange(
        all ? 0 : section,
        all ? v.sections.length : section + 1,
        all,
        async (i) => {
          progress('本地文字识别 · 第 ' + (i + 1) + ' 页' + (all ? ' / ' + v.sections.length : ''))
          if (!v.known.has(i)) await v.load(i)
          if (stopOCR.current || (all && pdf.live.hasText(i))) return false
          await pdf.recognize(i)
          return true
        },
        () => stopOCR.current,
      )
      const skipped = failed.length
        ? '，第 ' +
          failed.slice(0, 5).join('、') +
          (failed.length > 5 ? ' 等 ' + failed.length : '') +
          ' 页未能识别'
        : ''
      if (stopOCR.current) {
        g.toast('已停止，已识别并保存 ' + count + ' 页' + skipped)
        return
      }
      if (count && !all && stage.current?.point().section === section) {
        refresh((n) => n + 1)
        latestChange.current({ pdfText: true })
      }
      g.toast(count || skipped ? '已识别 ' + count + ' 页' + skipped : '没有需要识别的空白文字层')
    } catch (e) {
      g.toast(errText(e))
    } finally {
      progress('')
    }
  }
  const adjust = (d: number) =>
    showPdf
      ? change({ fitPage: false, zoom: clamp(p.zoom + d * 0.15, 0.5, 3) })
      : change({ size: clamp(p.size + d * 2, 12, 48) })
  useCommand((cmd) => {
    if (document.querySelector('dialog[open]')) return
    const location = parseReaderUrl(cmd)
    if (location?.book === book.id) {
      if (!v.sections[location.section]) g.toast('这本书中没有对应的分节。')
      else jump(location)
      return
    }
    switch (cmd) {
      case 'listen':
        toggleListen()
        break
      case 'search':
        toggle('search')
        break
      case 'contents':
        toggle('toc')
        break
      case 'chat':
        togglePanel('chat')
        break
      case 'notes':
        togglePanel('notes')
        break
      case 'dual':
        right(panel === 'both' ? 'chat' : 'both')
        focus(false)
        break
      case 'sidePlus':
      case 'sideMinus':
      case 'sideReset':
        if (!panel) {
          right(dock.prefs.split ? 'both' : 'chat')
          focus(false)
        }
        dock.zoom(cmd === 'sidePlus' ? 1 : cmd === 'sideMinus' ? -1 : 0)
        break
      case 'writeNote':
        writeNote()
        break
      case 'askSelection':
        prompt(
          selected ? { pins: [selected.passage, ...(selected.continuations ?? [])], scope: 'selection' } : {},
        )
        break
      case 'focus':
        toggleFocus()
        break
      case 'bookmark':
        toggleBookmark()
        break
      case 'plus':
      case 'minus': {
        const delta = cmd === 'plus' ? 1 : -1
        if (instant || custom) g.adjustAnswer(delta)
        else if (dock.active()) dock.zoom(delta)
        else adjust(delta)
        break
      }
    }
  })
  useKeys((e) => {
    if (document.querySelector('dialog[open]') || e.isComposing) return
    const delta = typeShortcut(e)
    if (
      delta &&
      !instant &&
      !custom &&
      dock.active() &&
      !(e.target instanceof Element && e.target.closest('.board-window,.mind-editor'))
    ) {
      e.preventDefault()
      dock.zoom(delta)
      return
    }
    if (e.target instanceof HTMLElement && e.target.isContentEditable) return
    if (
      delta &&
      !instant &&
      !custom &&
      !(e.target instanceof Element && e.target.closest('.board-window,.mind-editor,textarea,input'))
    ) {
      e.preventDefault()
      adjust(delta)
      return
    }
    if (e.key === 'Escape') {
      if (appearance) style(false)
      else if (dock.full) dock.enlarge(false)
      else if (editor && dock.dual) canLeaveNote()
      else if (selected && submenu) expandSelection(undefined)
      else if (selected) stage.current?.clear()
      else if (desk.tab) desk.open(undefined)
      else if (original.pinned) original.close()
      else if (focused) toggleFocus()
      else if (nav) side('')
      else if (panel) right('')
      return
    }
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey
    )
      return
    if (['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp', ' '].includes(e.key)) {
      if (e.key === ' ' && ownsSpace(e.target)) return
      e.preventDefault()
      stage.current?.step(
        e.key === 'ArrowLeft' || e.key === 'PageUp' || e.shiftKey ? -1 : 1,
        e.key === ' ' || e.key === 'PageUp' || e.key === 'PageDown',
      )
    }
    if (e.key === 'Home') jump({ section: 0 })
    if (e.key === 'End') jump({ section: lastBody, fraction: 1 })
  })
  const controls = (
    <>
      <Icon name="听书" aria-pressed={!!listening} className="listen-open" onClick={toggleListen}>
        <Headphones />
        <span>听书</span>
      </Icon>
      <Icon name="排版" aria-pressed={appearance} onClick={() => style(!appearance)}>
        <Type />
      </Icon>
      <Icon name={bookmark ? '取消书签' : '添加书签'} aria-pressed={!!bookmark} onClick={toggleBookmark}>
        {bookmark ? <BookmarkCheck fill="currentColor" className="saved" /> : <Bookmark />}
      </Icon>
      <Icon name={focused ? '退出专注' : '专注阅读'} onClick={toggleFocus}>
        {focused ? <Minimize /> : <Maximize />}
      </Icon>
      <Icon
        name={panel ? '收起侧栏' : '打开对谈'}
        aria-pressed={!!panel}
        onClick={() => {
          if (right(panel ? '' : dock.prefs.split ? 'both' : 'chat')) {
            focus(false)
            style(false)
          }
        }}
      >
        {panel ? <PanelRightClose /> : <PanelRightOpen />}
      </Icon>
    </>
  )
  const scanState = v.pdf?.live.state(section)
  const scan = showPdf && v.known.has(section) && !v.pdf!.live.hasText(section)
  const unavailable = scanState === 'empty' || scanState === 'failed'
  const locating =
    showPdf && !scan && v.pdf!.live.current(section).ocr && (scanState === 'pending' || unavailable)
  const mappedPage = (spot?: ReadingView) => {
    const current = spot?.section ?? section
    if (v.pdf) return current + 1
    const markers = v.originalPages
    if (!markers?.length) return
    const within = (n: number) => !spot || (n >= spot.start && n <= spot.end)
    const arrival = dest.sourcePage && markers[dest.sourcePage - 1]
    if (arrival && arrival.section === current && (arrival.start == null || within(arrival.start)))
      return dest.sourcePage
    const seek =
      dest.section === current && dest.start !== undefined && within(dest.start)
        ? dest.start
        : (spot?.start ?? point.start)
    return pageAt(markers, current, seek)
  }
  const editionPage = v.originalPages?.length ? mappedPage(viewport) : undefined
  const withOriginalPages = (spot?: ReadingView) => {
    if (!spot || !v.originalPages?.length || spot.format !== 'EPUB') return spot
    const first = pageAt(v.originalPages, spot.section, spot.start)
    const last = pageAt(v.originalPages, spot.section, Math.max(spot.start, spot.end - 1))
    if (first && last && last > first) return { ...spot, sourcePage: first, sourcePageEnd: last }
    return { ...spot, sourcePage: mappedPage(spot) }
  }
  const position = withOriginalPages(viewport)
  // Publish from the reading surface, regardless of sidebar state or focus.
  const linkMode = bookMode(g.agent.mode)
  const enabled = g.agent.liveReading !== false
  const lastSent = useRef(0)
  const lastSection = useRef<number>(undefined)
  const lastSelection = useRef<SelectionInfo>(undefined)
  const linkError = useRef(false)
  useEffect(
    () => () => {
      void api.reading(null).catch(() => {})
    },
    [book.id, enabled],
  )
  useEffect(() => {
    if (!enabled) return
    const spot = viewport?.section === section ? viewport : undefined
    const start = spot?.start ?? dest.start ?? 0
    const publish = () => {
      lastSent.current = performance.now()
      lastSection.current = section
      lastSelection.current = selected
      const { selection, ranges } = readingRanges(
        { section, start, end: spot?.end ?? start },
        selected,
        stage.current?.range,
      )
      const first = ranges[0]
      const chapter = v.toc.findLast(
        (t) => t.section < first.section || (t.section === first.section && (t.start ?? 0) <= first.start),
      )?.title
      void api
        .reading({
          book: book.id,
          kind: 'source',
          mode: linkMode,
          selection,
          ranges,
          chapter: chapter?.slice(0, 512),
          progress: spot?.progress,
          sourcePage: position?.section === section ? position.sourcePage : undefined,
        })
        .then(() => {
          linkError.current = false
        })
        .catch(() => {
          if (!linkError.current) g.toast('阅读连接未能更新，请检查本机桌面讨论目录。')
          linkError.current = true
        })
    }
    const delay =
      selected !== lastSelection.current || lastSection.current !== section
        ? 0
        : 140 - (performance.now() - lastSent.current)
    if (delay <= 0) return publish()
    const pending = setTimeout(publish, delay)
    return () => clearTimeout(pending)
  }, [
    enabled,
    book.id,
    section,
    viewport,
    dest,
    selected,
    linkMode,
    revision,
    textRevision,
    ocrRevision,
    book.count,
    book.indexed,
  ])
  const sliderPosition = previewPosition ?? point.progress
  const pendingSection =
    previewPosition == null ? undefined : v.sections[seekEdition(v, previewPosition).section]
  const previewLabel = pendingSection
    ? pendingSection.title + ' · ' + pct(sliderPosition)
    : pct(sliderPosition)
  const pageLabel =
    originalPageLabel(position?.sourcePage ?? editionPage, position?.sourcePageEnd) ||
    section + 1 + ' / ' + v.sections.length + (v.pdf ? ' 页' : ' 节')
  const originalTitle = book.scan ? g.editions.find((b) => b.id === book.scan!.source)?.title : undefined
  return (
    <Quoting.Provider value={port}>
      <div
        className={
          'reader ' +
          (focused ? 'focus ' : '') +
          (dragging ? 'dragging ' : '') +
          (nav && panel ? 'both' + (innerWidth - dock.layout.reserve < 594 ? ' overlap-nav' : '') : '')
        }
      >
        <div className="reader-header row">
          <button className="go-home row" aria-label="返回书架" onClick={leave}>
            <ChevronLeft />
            书架
          </button>
          <div className="divider" />
          <Icon name="打开目录" onClick={() => toggle('toc')} aria-pressed={nav === 'toc'}>
            <ListTree />
          </Icon>
          <Icon name="书内搜索" onClick={() => toggle('search')} aria-pressed={nav === 'search'}>
            <Search />
          </Icon>
          <button
            className="row open-desk"
            aria-label="精读"
            title="对读、人物簿和对照表"
            aria-pressed={!!desk.tab}
            onClick={() => {
              desk.open(desk.tab ? undefined : 'compare')
              style(false)
            }}
          >
            <BookMarked size={16} />
            <span>精读</span>
          </button>
          <button
            type="button"
            className="row open-desk open-guide"
            data-returning={!!returnToGuide || undefined}
            aria-label="Agent 阅读模式"
            title={returnToGuide ? returnToGuide + ' · Agent 版' : 'Agent 阅读模式 · 按章节拆书'}
            onClick={() => {
              savePoint()
              guide(saved.current)
            }}
          >
            <BookOpenText size={16} />
            <span>{returnToGuide || 'Agent 版'}</span>
          </button>
          <Icon
            name="Agent 学习模式"
            onClick={() => {
              savePoint()
              g.learn()
            }}
          >
            <Network />
          </Icon>
          {g.backToChat && (
            <button
              className="cross-back row"
              aria-label="返回原对谈"
              onClick={() => {
                savePoint()
                g.backToChat?.()
              }}
            >
              <ArrowLeft />
              原对谈
            </button>
          )}
          <div className="reader-name ellip" title={book.title}>
            {originalTitle ?? book.title}
          </div>
          <DesktopButton
            book={book}
            g={g}
            sharePosition={g.agent.sharePosition !== false}
            capture={() => {
              const spot = stage.current?.capture() ?? viewport
              if (spot) return { section: spot.section, start: spot.start, end: spot.end }
              const start = point.section === section ? point.start : 0
              return { section, start, end: start }
            }}
          />
          {g.editions.length > 1 && (
            <select
              className="edition-picker"
              title="切换到另一个版本的对应位置"
              aria-label="切换阅读版本"
              value={book.id}
              onChange={(e) => {
                const b = g.editions.find((x) => x.id === e.target.value)
                if (!b || b.id === book.id) return
                const spot = stage.current?.capture() ?? viewport
                const sectionAt = spot?.section ?? section
                savePoint()
                g.switchEdition(
                  b,
                  sharedPosition(
                    {
                      section: sectionAt,
                      start: spot?.start ?? point.start,
                      fraction: point.fraction,
                      progress: spot?.progress ?? point.progress,
                    },
                    v,
                    mappedPage(spot),
                  ),
                )
              }}
            >
              {g.editions.map((b) => (
                <option key={b.id} value={b.id}>
                  {editionLabel(b)}
                </option>
              ))}
            </select>
          )}
          {original.trigger}
          {(v.pdf || book.format === 'EPUB') && (
            <button
              className="scan-open row"
              aria-label={v.pdf ? '转为 EPUB' : book.scan ? '识别稿详情' : '版本与翻译'}
              title={v.pdf ? 'PDF 本机重排、识别或翻译' : '译为中文、双语或查看其他版本'}
              onClick={() => g.scan(book, v.sections.length)}
            >
              <BookOpenCheck />
              <span>{g.editions.length > 1 || book.scan ? '版本' : v.pdf ? '转 EPUB' : '翻译'}</span>
            </button>
          )}
          {v.pdf && (
            <div className="pdf-tools row">
              <Icon
                name={p.pdfText ? '显示原页' : '文字视图'}
                onClick={() => change({ pdfText: !p.pdfText })}
              >
                {p.pdfText ? <FileImage /> : <FileText />}
              </Icon>
              <Icon name="框选本页提问" onClick={() => zoom('pdf')}>
                <Crop />
              </Icon>
              <Icon
                name="识别本页文字"
                onClick={() => void recognize()}
                disabled={!!busy || v.pdf.live.hasBody(section)}
              >
                <ScanText />
              </Icon>
              <Icon name="批量识别" onClick={() => ocrOptions(true)}>
                <ChevronDown />
              </Icon>
            </div>
          )}
          {controls}
        </div>
        <div className="reading-body">
          {nav && (
            <Navigation
              v={v}
              tab={nav}
              setTab={side}
              current={section}
              offset={point.start}
              close={() => side('')}
              jump={jump}
              revision={revision + ocrRevision + textRevision}
              ask={async (items, index) => {
                const selected = items[index]
                jump(selected)
                try {
                  const chapter = await chapterRange(v, items, index)
                  prompt({
                    pins: [],
                    scope: 'chapter',
                    chapter,
                    question: '读「' + selected.title + '」时，最值得留意哪几个问题？请结合原文解释。',
                  })
                } catch (e) {
                  g.toast(errText(e))
                }
              }}
            />
          )}
          <main
            className="leaf"
            onPointerMove={original.move}
            onPointerLeave={original.leave}
            onDragStart={(e) => {
              if (chartOpen && selected && (e.target as Element).closest('.stage'))
                startCard(port, [selected.passage, ...(selected.continuations ?? [])], e)
            }}
            onDragEnd={() => {
              port.carrying.current = null
            }}
          >
            <Sheet
              format={book.format}
              volume={v}
              prefs={p}
              dest={dest}
              marks={decorations}
              spoken={spoken}
              onListen={listening ? listenHere : undefined}
              ref={stage}
              g={g}
              rotation={rotation}
              rev={ocrRevision}
              onPoint={onPoint}
              onJump={jump}
              onMark={(n) => edit(marks.find((m) => m.book === n.book && m.id === n.id))}
              onFootnote={(note, source, anchor) => readFootnote({ note, source, anchor })}
              onSelect={select}
              onImage={zoom}
              onOCR={() => void recognize()}
            />
            {!focused && (
              <Margin
                stage={stage}
                j={journal}
                view={viewport}
                v={v}
                open={(entry) => {
                  if (journal.pageId !== entry.item && journal.pageId && !canLeaveNote()) return
                  if (panel !== 'both' && !right('notes')) return
                  journal.reveal(entry)
                }}
              />
            )}
            <div className="page-notices">
              {marksFailed && !g.message && (
                <div className="toast" role="alert">
                  划线与笔记未能加载
                  <button
                    className="icon"
                    aria-label="重新读取划线与笔记"
                    onClick={() => retryMarks((n) => n + 1)}
                  >
                    重试
                  </button>
                </div>
              )}
              {pendingSection && !g.message && !marksFailed && (
                <div className="toast" role="status">
                  <span className="ellip">{previewLabel}</span>
                </div>
              )}
              {g.message && (
                <div className="toast" role="status">
                  {g.message}
                  <Icon name="知道了" onClick={() => g.toast('')}>
                    <X />
                  </Icon>
                </div>
              )}
              {scan &&
                !busy &&
                (unavailable ? (
                  <button className="scan-tip row" onClick={() => void recognize()}>
                    <ScanText />
                    {scanState === 'empty' ? '未找到文字' : '本页识别失败'} · 重试
                  </button>
                ) : (
                  <span className="scan-tip row scan-auto" role="status">
                    <ScanText />
                    正在本机识别，可先输入问题
                  </span>
                ))}
              {locating &&
                !busy &&
                (unavailable ? (
                  <button
                    className="scan-tip row"
                    onClick={() =>
                      void v
                        .pdf!.live.lines(section, undefined, true)
                        .catch(() => g.toast('本页文字定位失败，仍可使用文字视图。'))
                    }
                  >
                    <ScanText />
                    重试原页选字
                  </button>
                ) : (
                  <span className="scan-tip row scan-auto scan-locating" role="status">
                    <ScanText />
                    正在定位文字，已可提问
                  </span>
                ))}
              {busy && (
                <div className="ocr-status row">
                  <Loading text={busy} />
                  <button
                    onClick={() => {
                      stopOCR.current = true
                    }}
                  >
                    停止
                  </button>
                </div>
              )}
              {stack.length > 0 && (
                <button className="jump-back row" onClick={back}>
                  <ArrowLeft />
                  回到刚才
                </button>
              )}
            </div>
            {listening && (
              <Listen
                book={book.id}
                volume={v}
                request={listening.request}
                here={() => {
                  const view = stage.current?.capture()
                  if (view && (continuous || view.section === section)) return view
                  return { section, start: dest.start ?? 0 }
                }}
                timed={p.flow === 'page' && !showPdf}
                track={(spot) => stage.current?.track?.(spot)}
                follow={follow}
                blocked={(spot) => {
                  if (spot.section !== section) jump({ ...spot, listening: true }, false)
                }}
                close={() => listen(undefined)}
                warn={g.toast}
              />
            )}
            <footer className="page-footer row">
              {showPdf && (
                <div className="pdf-view row" aria-label="PDF 显示选项">
                  <Icon
                    name={p.fitPage ? '适合宽度' : '适合整页'}
                    aria-pressed={!!p.fitPage}
                    onClick={() => change({ fitPage: !p.fitPage, zoom: 1 })}
                  >
                    {p.fitPage ? <MoveHorizontal /> : <RectangleVertical />}
                  </Icon>
                  <Icon name="缩小" onClick={() => adjust(-1)}>
                    <ZoomOut />
                  </Icon>
                  <Icon name="放大" onClick={() => adjust(1)}>
                    <ZoomIn />
                  </Icon>
                  <Icon name="旋转页面" onClick={() => rotate((rotation + 90) % 360)}>
                    <RotateCw />
                  </Icon>
                </div>
              )}
              <Icon name="上一页" onClick={() => stage.current?.step(-1)}>
                <ChevronLeft />
              </Icon>
              <button className="page-num" title="输入页码或分节" onClick={() => jumpDialog(true)}>
                {pageLabel}
              </button>
              <input
                aria-label="阅读位置"
                style={{ '--progress': 100 * sliderPosition + '%' } as React.CSSProperties}
                type="range"
                min={0}
                max={100}
                step={0.01}
                value={Math.round(sliderPosition * 10000) / 100}
                aria-valuetext={previewLabel}
                onPointerDown={(e) => {
                  cancelSeek()
                  seeking.current.held = true
                  e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerUp={finishSeek}
                onPointerCancel={cancelSeek}
                onBlur={finishSeek}
                onChange={(e) => {
                  const fraction = +e.currentTarget.value / 100
                  seeking.current.value = fraction
                  previewSeek(fraction)
                  clearTimeout(seeking.current.delay)
                  if (!seeking.current.held) seeking.current.delay = window.setTimeout(finishSeek, 160)
                }}
              />
              <span>{pct(previewPosition ?? (book.finished ? 1 : point.progress))}</span>
              {section === lastBody && (
                <button
                  className={'finish ' + (book.finished ? 'done' : '')}
                  onClick={() => void changeBook({ finished: !book.finished })}
                >
                  {book.finished ? '已读完' : '标为读完'}
                </button>
              )}
              <Icon name="下一页" onClick={() => stage.current?.step(1)}>
                <ChevronRight />
              </Icon>
            </footer>
          </main>
          {original.pane}
          <SideDock
            dock={dock}
            count={marks.length + other.length}
            notes={
              (panel === 'notes' || panel === 'both') && (
                <>
                  <div style={{ display: dock.dual && editor ? 'none' : 'contents' }}>
                    <Notebook
                      book={book}
                      journal={journal}
                      count={marks.length + other.length}
                      write={writeNote}
                      exportMd={() => void exportNotes()}
                      follow={jumpPassage}
                      g={g}
                      from={dest}
                    >
                      <Notes
                        list={marks}
                        other={other}
                        customize={customize}
                        follow={(m) => g.follow(m.book, m, saved.current)}
                        write={writeNote}
                        jump={jumpPassage}
                        edit={edit}
                        exportNotes={() => void exportNotes()}
                        ask={(n) =>
                          prompt({
                            pins: noteSources(n),
                            scope: 'selection',
                            question: n.kind === 'word' ? wordQuestion(n) : undefined,
                          })
                        }
                      />
                    </Notebook>
                  </div>
                  {dock.dual && editor && (
                    <NoteEditor
                      inline
                      key={editor.id}
                      note={editor}
                      save={save}
                      remove={remove}
                      close={() => setEditor(undefined)}
                    />
                  )}
                </>
              )
            }
          >
            <Chat
              inquiryOpen={!!custom}
              compare={desk.collect}
              initial={initial}
              book={book}
              v={v}
              g={g}
              visible={panel === 'chat' || panel === 'both'}
              signal={signal}
              section={section}
              offset={point.section === section ? point.start : 0}
              edge={() => stage.current?.edge() || point.start}
              view={position?.section === section ? position : undefined}
              capture={() => withOriginalPages(stage.current?.capture())}
              marks={marks}
              locate={jumpPassage}
              save={saveAnswer}
              appendNote={appendAnswer}
              journal={journal.data?.body}
              revision={revision + ocrRevision + textRevision}
              ocr={() => void recognize()}
            />
          </SideDock>
        </div>
        {appearance && (
          <Appearance
            p={p}
            change={change}
            pdf={!!v.pdf}
            reset={() => (only ? setLocal({ ...defaultPrefs }) : g.pref(defaultPrefs))}
            only={only}
            toggle={() => setLocal(only ? localViewport : { ...p })}
            close={() => style(false)}
          />
        )}
        {custom && (
          <Inquiry
            selection={custom}
            v={v}
            book={book}
            g={g}
            close={() => configure(undefined)}
            send={(job) => {
              configure(undefined)
              explain({ ...custom, custom: job })
            }}
          />
        )}
        {desk.tab && (
          <ReadingDesk
            ctrl={desk}
            book={book.id}
            v={v}
            revision={revision + ocrRevision + textRevision}
            view={position?.section === section ? position : undefined}
            agent={g.agent}
            marks={port.marks}
            jump={jumpPassage}
            send={(pins) => prompt({ pins, scope: 'selection' })}
            append={(md) => {
              if (!journal.data) {
                g.toast('本书笔记尚未打开。')
                return false
              }
              if (journal.pageId && !canLeaveNote()) return false
              if (panel !== 'both' && !right('notes')) return false
              journal.append(md, 'quote')
              focus(false)
              return true
            }}
          />
        )}
        {instant && (
          <Instant
            selection={instant}
            custom={instant.custom}
            title={book.title}
            sections={v.sections}
            g={g}
            close={() => explain(undefined)}
            append={appendAnswer}
            follow={(pins, reply) => prompt({ pins, reply, scope: reply ? 'selection' : 'nearby' })}
            locate={jumpPassage}
          />
        )}
        {selected && (
          <div
            className="selection-menu row"
            role="toolbar"
            aria-label="选文操作"
            ref={selectionToolbar}
            onMouseDown={(e) => {
              if (!(e.target as Element).closest('[data-grip]')) e.preventDefault()
            }}
          >
            {chartOpen && <Grip items={[selected.passage, ...(selected.continuations ?? [])]} />}
            <button className={'row mark-now ' + colored} onClick={() => highlight(colored)}>
              <Highlighter />
              划线
            </button>
            <Icon
              name="选择划线颜色"
              aria-expanded={submenu === 'colors'}
              className="palette-toggle"
              onClick={() => expandSelection(submenu === 'colors' ? undefined : 'colors')}
            >
              <ChevronDown />
            </Icon>
            <div className="divider" />
            <button className="row" onClick={writeNote}>
              <PenLine />
              写想法
            </button>
            <button
              className="row ask-now"
              aria-label="问一问"
              aria-describedby="ask-disclosure"
              onClick={instantAsk}
            >
              <MessageCircleQuestion />
              问一问 <small>选文和附近几句 · Claude 优先，失败时用 Codex</small>
            </button>
            <span id="ask-disclosure" role="tooltip">
              发送选文和附近几句给 Claude，失败时改用 Codex。
            </span>
            <Icon name="自定义问一问" className="palette-toggle" onClick={() => customize()}>
              <ChevronDown />
            </Icon>
            <button
              className="row"
              aria-label="选文更多操作"
              aria-expanded={submenu === 'more'}
              onClick={() => expandSelection(submenu === 'more' ? undefined : 'more')}
            >
              <Ellipsis />
              更多
            </button>
            {submenu === 'colors' && (
              <div className="selection-popover">
                <Palette change={highlight} value={colored} />
              </div>
            )}
            {submenu === 'more' && (
              <div className="selection-popover selection-more">
                <Icon
                  name="查看对应讲解"
                  onClick={() => {
                    savePoint()
                    guide(saved.current, selected.passage)
                  }}
                >
                  <BookOpenText />
                </Icon>
                <Icon
                  name="用选文进入 Agent 学习"
                  onClick={() => {
                    savePoint()
                    const url = readerUrl(book.id, selected.passage)
                    g.learn({
                      material: {
                        title: '《' + book.title + '》 · ' + (selected.passage.title || '选文'),
                        text: [selected.passage, ...(selected.continuations ?? [])]
                          .map((p) => p.text)
                          .join('\n\n'),
                        url: url || undefined,
                      },
                    })
                  }}
                >
                  <Network />
                </Icon>
                <Icon
                  name="加入对读"
                  onClick={() => {
                    desk.collect([selected.passage, ...(selected.continuations ?? [])])
                    stage.current?.clear()
                  }}
                >
                  <Columns2 />
                </Icon>
                <Icon
                  name="查人物或概念"
                  onClick={() => {
                    desk.find(selected.passage.text, stage.current?.capture() ?? position)
                    stage.current?.clear()
                  }}
                >
                  <Users />
                </Icon>
                <Icon
                  name="到对谈提问"
                  onClick={() =>
                    prompt({ pins: [selected.passage, ...(selected.continuations ?? [])], scope: 'nearby' })
                  }
                >
                  <MessageCircleQuestion />
                </Icon>
                {!selected.continuations?.length &&
                  selected.passage.text.length <= 100 &&
                  !!selected.passage.text.trim() && (
                    <Icon name="加入生词本" onClick={collectWord}>
                      <BookA />
                    </Icon>
                  )}
                <Icon
                  name="摘录到本书笔记"
                  onClick={() => {
                    if (panel !== 'both' && !right('notes')) return
                    journal.cite([selected.passage, ...(selected.continuations ?? [])])
                    stage.current?.clear()
                  }}
                >
                  <BookOpenCheck />
                </Icon>
                <Icon name="从这里听" onClick={() => listenHere(selected.passage)}>
                  <Headphones />
                </Icon>
                <Icon
                  name="加入对照选文"
                  onClick={() =>
                    prompt({
                      pins: [selected.passage, ...(selected.continuations ?? [])],
                      scope: 'selection',
                      append: true,
                    })
                  }
                >
                  <Plus />
                </Icon>
                <Icon
                  name="复制原文链接"
                  onClick={() => {
                    void writeClipboard(readerUrl(book.id, selected.passage), g, '原文链接已复制')
                    stage.current?.clear()
                  }}
                >
                  <Link2 />
                </Icon>
                <Icon
                  name="复制选文"
                  onClick={() => {
                    document.execCommand('copy')
                    g.toast('已复制')
                    stage.current?.clear()
                  }}
                >
                  <Copy />
                </Icon>
              </div>
            )}
          </div>
        )}
        {footnote && (
          <Modal anchor={footnote.anchor} title="书中注释" close={() => readFootnote(undefined)}>
            <div className="muted">{footnote.note.title}</div>
            <div className="note-card">{footnote.note.text}</div>
            <div className="actions">
              <button className="subtle" onClick={() => readFootnote(undefined)}>
                接着读
              </button>
              <button
                className="outline"
                onClick={() => {
                  readFootnote(undefined)
                  jumpPassage(footnote.note)
                }}
              >
                打开注释原文
              </button>
              <button
                className="primary"
                onClick={() => {
                  const pins = footnote.source ? [footnote.source, footnote.note] : [footnote.note]
                  readFootnote(undefined)
                  prompt({
                    pins,
                    scope: 'selection',
                    question: footnote.source
                      ? '这条注释如何帮助理解正文？请分别标出正文与注释的依据。'
                      : '请解释这条书中注释。',
                  })
                }}
              >
                {footnote.source ? '结合正文提问' : '问这条注释'}
              </button>
            </div>
          </Modal>
        )}
        {otherBook && (
          <Modal title={'《' + otherBook.sourceTitle + '》'} close={() => inspect(undefined)}>
            <p className="muted">{otherBook.title}</p>
            <blockquote className="excerpt green">{otherBook.text}</blockquote>
            <div className="actions">
              <button className="secondary" onClick={() => inspect(undefined)}>
                留在这里
              </button>
              <button
                className="primary"
                onClick={() => {
                  savePoint()
                  inspect(undefined)
                  g.follow(otherBook.source!, otherBook, saved.current)
                }}
              >
                打开原书
              </button>
            </div>
          </Modal>
        )}
        {editor && !dock.dual && (
          <NoteEditor
            key={editor.id}
            note={editor}
            save={save}
            remove={remove}
            close={() => setEditor(undefined)}
          />
        )}
        {img && (
          <FigureEditor
            src={img === 'pdf' ? undefined : img}
            pdf={v.pdf}
            section={section}
            rotation={rotation}
            close={() => zoom('')}
            take={(image, cropped) => {
              const start = v.pdf ? 0 : saved.current.section === section ? saved.current.start : 0
              const pin: Passage = {
                section,
                title: current.title + (cropped ? ' · 局部图片' : ' · 整张图片'),
                start,
                end: start,
                text: '',
                image,
              }
              zoom('')
              prompt({ pins: [pin], scope: 'selection' })
            }}
          />
        )}
        {ocrDialog && (
          <Modal title="批量识别扫描页" close={() => ocrOptions(false)}>
            <p>
              这台 Mac 会逐页识别没有文字层的页面，保存可检索的文字。共 {v.sections.length}{' '}
              页，处理大文件需要一些时间，可以中途停止。
            </p>
            <div className="actions">
              <button
                className="secondary"
                onClick={() => {
                  ocrOptions(false)
                  g.scan(book, v.sections.length)
                }}
              >
                转为 EPUB
              </button>
              <button className="primary" onClick={() => void recognize(true)}>
                开始本地识别
              </button>
            </div>
          </Modal>
        )}
        {jumping && (
          <Modal
            title={v.originalPages?.length ? '跳转到原 PDF 页码' : v.pdf ? '跳转到页面' : '跳转到分节'}
            close={() => jumpDialog(false)}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const n = Number(new FormData(e.currentTarget).get('n'))
                const target = v.originalPages?.[n - 1]
                jump(target ? { ...target, sourcePage: n } : { section: n - 1 })
                jumpDialog(false)
              }}
            >
              <label>
                共 {v.originalPages?.length || v.sections.length}{' '}
                {v.pdf || v.originalPages?.length ? '页' : '节'}
                <input
                  data-focus="1"
                  type="number"
                  required
                  min={1}
                  max={v.originalPages?.length || v.sections.length}
                  name="n"
                  defaultValue={editionPage ?? section + 1}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <div className="actions">
                <button className="primary">前往</button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    </Quoting.Provider>
  )
}
