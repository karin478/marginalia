import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import {
  BookA,
  BookOpenText,
  ArrowRight,
  ListChecks,
  FolderInput,
  Check,
  LibraryBig,
  BookOpen,
  Heart,
  CheckCheck,
  NotebookPen,
  ChartNoAxesColumn,
  Trash2,
  Folder,
  Settings2,
  CircleHelp,
  Search,
  Plus,
  LayoutGrid,
  List,
  Ellipsis,
  ArchiveRestore,
  PenLine,
  BookOpenCheck,
  ChevronRight,
  FilePlus2,
  X,
  ArrowDownWideNarrow,
  Bookmark,
  MessagesSquare,
  Network,
} from 'lucide-react'
import type { LaterSummary, Book, Day, Dialogue, Mark, ShelfChanges, ShelfHit } from '../core/types'
import { noteText } from '../core/annotations'
import { Vocabulary } from './words'
import type { JournalSummary } from '../core/journal'
import { editionLabel, editionParent } from '../core/editions'
import { notebookMd } from '../core/notebook'
import { TagChips } from './panels'
import { Chat } from './chat'
import { useReaderDock } from './side-dock'
import { independent, providerName, errText } from '../core/types'
import {
  conversations,
  learning,
  api,
  Logo,
  Cover,
  Icon,
  Empty,
  Modal,
  date,
  pct,
  useKeys,
  useCommand,
  type Global,
} from './components'
import { shouldResumeIndex, type Destination } from './volume'
import { editionCards, indexStatus } from './shelf-state'
type Props = {
  memory: ShelfMemory
  books: Book[]
  guide: (book: Book) => void
  folderImport: () => void
  organize: (ids: string[], patch: ShelfChanges) => Promise<void>
  open: (book: Book, dest?: Destination) => void
  choose: () => void
  update: (book: Book) => void
  g: Global
}
const tabs = [
  ['all', '我的书架', LibraryBig],
  ['active', '正在读', BookOpen],
  ['favorite', '我的收藏', Heart],
  ['finished', '已读完', BookOpenCheck],
  ['dialogs', '阅读对谈', MessagesSquare],
  ['notes', '全部笔记', NotebookPen],
  ['words', '生词本', BookA],
  ['stats', '阅读统计', ChartNoAxesColumn],
] as const
type Tab = 'trash' | (typeof tabs)[number][0] | 'folder'
import { ShelfGeneration } from './shelf-generation'
import { Stats } from './stats'
export type ShelfMemory = {
  tab?: Tab
  folder?: string
  q?: string
  tag?: string
  format?: string
  layout?: 'grid' | 'list'
  order?: string
  top: number
  dialogueLimit?: number
  anchor?: { key: string; top: number }
}

export function Shelf({ memory, books, open, guide, choose, update, g, folderImport, organize }: Props) {
  const [guided, available] = useState(() => new Set<string>())
  const [selected, select] = useState<string[] | null>(null)
  const [confirm, ask] = useState<'group' | 'archive' | ''>('')
  const [collection, enter] = useState('')
  const [applying, apply] = useState(false)
  const many = selected !== null
  const bulk = async (patch: ShelfChanges) => {
    if (!selected?.length || applying) return
    apply(true)
    try {
      await organize(selected, patch)
      select(null)
      ask('')
      enter('')
    } finally {
      apply(false)
    }
  }
  const [pickGuide, showGuide] = useState(false)
  const [pickBook, showBooks] = useState(false)
  const [bookQuery, refineBook] = useState('')
  const [tab, setTab] = useState<Tab>(memory.tab ?? 'all')
  const [folder, group] = useState(memory.folder ?? '')
  const [q, setQuery] = useState(memory.q ?? '')
  const [savedQuestions, listQuestions] = useState<LaterSummary[]>([])
  const [discard, confirmDiscard] = useState('')
  const [room, enterRoom] = useState<{ thread: string; turn?: number }>()
  const [talks, discuss] = useState<Dialogue[]>([])
  const [more, nextPage] = useState(false)
  const [dialogueLimit, setDialogueLimit] = useState(memory.dialogueLimit ?? 40)
  const [loadingTalks, waitingForTalks] = useState(false)
  const jobs = useSyncExternalStore(conversations.subscribe, conversations.version)
  const learningBadge = useSyncExternalStore(learning.subscribe, () =>
    learning.unread ? learning.unread + ' 未读' : learning.active ? '回答中' : '',
  )
  const [found, results] = useState<{ query: string; hits: ShelfHit[] }>({ query: '', hits: [] })
  const [journals, loadJournals] = useState<JournalSummary[]>([])
  const [layout, view] = useState<'grid' | 'list'>(memory.layout ?? 'grid')
  const [order, sort] = useState(memory.order ?? 'recent')
  const [menu, menuAt] = useState<{ book: Book; x: number; y: number }>()
  const [editing, edit] = useState<Book>()
  const [pairing, pair] = useState<Book>()
  const [chosen, chooseEdition] = useState('')
  const [issue, report] = useState('')
  const [pairBusy, progress] = useState(false)
  const [tag, pickTag] = useState(memory.tag ?? '')
  const [marks, markList] = useState<Mark[]>([])
  const [days, dayList] = useState<Day[]>([])
  const [format, filter] = useState(memory.format ?? '')
  const search = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLElement>(null)
  const returning = useRef(memory.top)
  const query = (value: string) => {
    returning.current = 0
    memory.top = 0
    memory.anchor = undefined
    memory.dialogueLimit = 40
    setDialogueLimit(40)
    content.current?.scrollTo(0, 0)
    setQuery(value)
  }
  useLayoutEffect(() => {
    Object.assign(memory, { tab, folder, q, layout, order, format, tag })
  }, [memory, tab, folder, q, layout, order, format, tag])
  // A full-text query is rerun against the current index. Restore the viewport
  // as soon as the list is tall enough, never after the user scrolls by hand.
  useLayoutEffect(() => {
    if (room) {
      returning.current = memory.top
      return
    }
    const box = content.current
    const anchor = memory.anchor
    if (!box || (!returning.current && !anchor)) return
    const list = box.querySelector('.shelf-inner')
    if (!list) return
    const stop = () => {
      returning.current = 0
      memory.top = box.scrollTop
      if (anchor === memory.anchor) memory.anchor = undefined
      watch.disconnect()
    }
    const restore = () => {
      if (anchor && anchor === memory.anchor) {
        const item = Array.from(list.querySelectorAll<HTMLElement>('[data-result]')).find(
          (el) => el.dataset.result === anchor.key,
        )
        if (item) {
          box.scrollTop += item.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.top
          memory.top = box.scrollTop
        } else if (returning.current) {
          box.scrollTop = returning.current
        }
        // Keep watching for later batches inserted above the chosen entry.
        return
      }
      if (!returning.current) return
      box.scrollTop = returning.current
      if (Math.abs(box.scrollTop - returning.current) < 2) stop()
    }
    const watch = new ResizeObserver(restore)
    watch.observe(list)
    const timer = setTimeout(() => {
      restore()
      stop()
    }, 2500)
    box.addEventListener('wheel', stop, { passive: true })
    box.addEventListener('pointerdown', stop)
    box.addEventListener('keydown', stop)
    restore()
    return () => {
      clearTimeout(timer)
      watch.disconnect()
      box.removeEventListener('wheel', stop)
      box.removeEventListener('pointerdown', stop)
      box.removeEventListener('keydown', stop)
    }
  }, [room, talks, found, journals, marks, savedQuestions])
  const live = books.filter((b) => !b.archived)
  const groups = [...new Set(live.map((b) => b.collection).filter(Boolean))].sort()
  const cleaned = q.trim().toLocaleLowerCase()
  const highlights = (s: string) => {
    const at = cleaned ? s.toLocaleLowerCase().indexOf(cleaned) : -1
    if (at < 0) return s
    return (
      <>
        {s.slice(0, at)}
        <mark>{s.slice(at, at + cleaned.length)}</mark>
        {s.slice(at + cleaned.length)}
      </>
    )
  }
  const {
    lookup,
    grouped,
    reading,
    agent,
    family,
    finished,
    progress: progressFor,
  } = useMemo(() => editionCards(books), [books])
  const startGuide = () => {
    refineBook('')
    showGuide(true)
  }
  const matches = pickGuide
    ? live
        .filter((b) =>
          (b.title + ' ' + b.author).toLocaleLowerCase().includes(bookQuery.trim().toLocaleLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(guided.has(b.id)) - Number(guided.has(a.id)) ||
            b.opened - a.opened ||
            b.created - a.created,
        )
    : []
  const pickOne = (b: Book) => {
    showGuide(false)
    guide(b)
  }
  const hits = found.query === cleaned ? found.hits.filter((x) => lookup.has(x.book)) : []
  const indexing = live.some((b) => b.indexed < b.count && shouldResumeIndex(b))
  const searchable = live.map((b) => b.id).join(',')
  const inJournal = journals.flatMap((j) => {
    const b = lookup.get(j.book) ?? live.find((x) => editionParent(x) === j.book)
    if (!b || (tag && !cleaned)) return []
    const at = j.body.toLocaleLowerCase().indexOf(cleaned)
    if (cleaned && at < 0 && !b.title.toLocaleLowerCase().includes(cleaned)) return []
    const start = Math.max(0, at - 52)
    return [
      {
        b,
        j,
        preview:
          (start ? '…' : '') +
          j.body
            .slice(start, start + 188)
            .replace(/^#{1,6}\s+/gm, '')
            .replace(/\x60{3}(?:mermaid)?/g, ''),
      },
    ]
  })
  const journalResults = () =>
    inJournal.map(({ b, j, preview }) => (
      <button
        className="journal-hit library-hit"
        data-result={'journal-' + j.book}
        key={j.book}
        onClick={() => open(b, { ...b.point, journal: true })}
      >
        <span>
          {highlights(b.title)} · 本书笔记{j.hasDrawing ? ' · 含白板' : ''} · {date(j.modified)}
        </span>
        <p>{highlights(preview || '打开白板')}</p>
      </button>
    ))
  const allMarks = marks.filter((m) => live.some((b) => b.id === m.book))
  const words = allMarks.filter((m) => m.kind === 'word')
  const later = savedQuestions.filter(
    (x) =>
      live.some((b) => b.id === x.book) &&
      (!cleaned ||
        [x.question, x.title, live.find((b) => b.id === x.book)?.title ?? '']
          .join(' ')
          .toLowerCase()
          .includes(cleaned)),
  )
  const pending = conversations
    .list()
    .filter(
      (x) =>
        !x.thread &&
        (x.book === independent || live.some((b) => b.id === x.book)) &&
        (!cleaned || x.turn.question.toLowerCase().includes(cleaned)),
    )
  const tags = [...new Set(allMarks.flatMap((n) => n.tags ?? []))]
  const topic = allMarks.filter((n) => !tag || n.tags?.includes(tag))
  const exportTopic = async () => {
    const long = inJournal
      .filter((x) => x.j.body.trim())
      .map(({ b, j }) => '## ' + b.title + ' · 本书笔记\n\n' + j.body)
    if (await api.exportMd(tag || '全部笔记', [notebookMd(live, topic, tag), ...long].join('\n\n')))
      g.toast('已导出 ' + (topic.length + long.length) + ' 条笔记')
  }
  const filteredNotes = allMarks.filter(
    (m) =>
      !cleaned ||
      [m.title, noteText(m), m.context?.text ?? '', m.body, ...(m.tags ?? [])].some((s) =>
        s.toLowerCase().includes(cleaned),
      ),
  )
  useEffect(() => {
    void api
      .guideBooks()
      .then((ids) => available(new Set(ids)))
      .catch((e) => g.toast(errText(e)))
    void api.marks().then(markList)
    void api.journals().then(loadJournals)
    void api.days().then(dayList)
  }, [])
  useEffect(() => {
    if (!cleaned) return
    let current = true
    let timer: number
    const refresh = async () => {
      try {
        const list = await api.search(cleaned)
        if (current) results({ query: cleaned, hits: list })
      } catch (e) {
        if (current) g.toast(errText(e))
      }
      if (current && indexing) timer = window.setTimeout(refresh, 1200)
    }
    timer = window.setTimeout(refresh, 180)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [cleaned, searchable, indexing])
  useEffect(() => {
    discuss([])
    nextPage(false)
  }, [tab, cleaned])
  useEffect(() => {
    let current = true
    void api.later().then((list) => {
      if (current) listQuestions(list)
    })
    if (room || (tab !== 'dialogs' && !cleaned)) return
    // Keep the current list visible during background updates. A database
    // page is capped at 100 rows; restore as many pages as were opened.
    waitingForTalks(true)
    const refresh = async () => {
      try {
        const list: Dialogue[] = []
        while (current && list.length <= dialogueLimit) {
          const limit = Math.min(100, dialogueLimit + 1 - list.length)
          const page = await api.dialogues(cleaned, limit, list.length)
          list.push(...page)
          if (page.length < limit) break
        }
        if (current) {
          discuss(list.slice(0, dialogueLimit))
          nextPage(list.length > dialogueLimit)
        }
      } catch (e) {
        if (current) g.toast(errText(e))
      } finally {
        if (current) waitingForTalks(false)
      }
    }
    const t = setTimeout(() => void refresh(), cleaned ? 185 : 0)
    return () => {
      current = false
      clearTimeout(t)
    }
  }, [
    tab,
    cleaned,
    searchable,
    room,
    dialogueLimit,
    jobs
      ? conversations
          .list()
          .map((x) => x.id + String(!!x.thread || !!x.error))
          .join()
      : null,
  ])
  useCommand((cmd) => {
    if (cmd === 'search') search.current?.focus()
  })
  useKeys((e) => {
    if (room) return
    if (e.key === 'Escape') {
      if (menu) menuAt(undefined)
      else if (!document.querySelector('dialog')) {
        if (many) {
          select(null)
          return
        }
        query('')
        search.current?.blur()
      }
    }
  })
  const navigate = (target: Tab, f = '') => {
    setTab(target)
    select(null)
    query('')
    group(f)
    pickTag('')
    filter('')
    menuAt(undefined)
    content.current?.scrollTo(0, 0)
  }
  const change = async (b: Book, p: Partial<Book>) => {
    menuAt(undefined)
    update(await api.change(b.id, p))
  }
  const favorite = (b: Book) => change(b, { favorite: !b.favorite })
  const manage = (book: Book, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    menuAt({
      book,
      x: Math.min(innerWidth - 199, Math.max(12, e.clientX || r.left)),
      y: Math.min(innerHeight - 347, Math.max(15, e.clientY || r.top)),
    })
  }
  const isReading = (b: Book) => !!b.opened && !b.finished
  const current = live.filter(isReading).sort((a, b) => b.opened - a.opened)[0]
  const original = current ? lookup.get(editionParent(current) ?? '') : undefined
  const caption = cleaned
    ? '搜索结果'
    : tab === 'folder'
      ? folder
      : tab === 'trash'
        ? '回收站'
        : tabs.find((t) => t[0] === tab)?.[1]
  const match = (b: Book) =>
    [b.title, b.author, b.collection, b.format].some((s) => s.toLowerCase().includes(cleaned))
  const pool = cleaned
    ? live.filter(match)
    : tab === 'trash'
      ? books.filter((b) => b.archived)
      : live.filter((b) =>
          tab === 'active'
            ? isReading(b)
            : tab === 'favorite'
              ? b.favorite
              : tab === 'finished'
                ? b.finished
                : tab === 'folder'
                  ? b.collection === folder
                  : true,
        )
  const grouping = tab === 'all' && !cleaned && !format && !many
  const visiting = (b: Book) => (grouping ? reading(b) : b)
  const forGuide = (b: Book) => (grouping ? agent(b, guided) : b)
  const isFinished = (b: Book) => (grouping ? finished(b) : b.finished)
  const setFinished = async (b: Book) => {
    const entries = grouping ? family(b) : [b]
    if (entries.length < 2) return change(b, { finished: !b.finished })
    menuAt(undefined)
    await organize(
      entries.map((item) => item.id),
      { finished: !isFinished(b) },
    )
  }
  const items = pool
    .filter((b) => !grouping || grouped.has(b.id))
    .filter((b) => !format || format === b.format)
    .sort((a, b) =>
      order === 'name'
        ? a.title.localeCompare(b.title, 'zh')
        : order === 'author'
          ? a.author.localeCompare(b.author, 'zh')
          : order === 'progress'
            ? (isFinished(b) ? 1 : progressFor(b)) - (isFinished(a) ? 1 : progressFor(a))
            : order === 'added'
              ? b.created - a.created
              : visiting(b).opened - visiting(a).opened || b.created - a.created,
    )
  const picked = new Set(selected ?? [])
  const checked = items.length > 0 && items.every((b) => picked.has(b.id))
  const inTrash = tab === 'trash' && !cleaned
  const m = menu?.book
  const options = (from: Book) =>
    live.filter((b) =>
      from.format === 'PDF'
        ? b.format === 'EPUB' && !b.scan && (!b.editionOf || b.editionOf === from.id)
        : b.format === 'PDF' && (!from.editionOf || from.editionOf === b.id),
    )
  const other = lookup.get(chosen)
  const pdf = pairing?.format === 'PDF' ? pairing : other
  const epub = pairing?.format === 'EPUB' ? pairing : other
  const joined = !!pdf && epub?.editionOf === pdf.id
  const applyPair = async () => {
    if (!epub || !pdf || pairBusy) return
    progress(true)
    try {
      const saved = await api.pair(pdf.id, epub.id, !joined)
      update(saved)
      pair(undefined)
      g.toast(joined ? '已解除关联，保留各版本的原有资料。' : '已关联同书版本，可以切换阅读了。')
    } catch (e) {
      report(errText(e))
    } finally {
      progress(false)
    }
  }
  const talkResults = () => (
    <div className="dialogue-list">
      {later.length > 0 && (
        <>
          <h2 className="subhead">
            稍后问 <span>{later.length}</span>
          </h2>
          {later.map((item) => {
            const book = live.find((b) => b.id === item.book)!
            const waiting = conversations.get(item.book)
            const inProgress = waiting && !waiting.error && !waiting.thread
            return (
              <div className="later-row row" key={item.book + item.id}>
                <button
                  className="later-open"
                  disabled={!!inProgress}
                  onClick={() => open(book, { section: item.section, start: item.start, laterId: item.id })}
                >
                  <strong>{highlights(item.question)}</strong>
                  <small>
                    {book.title} · {item.title} · {item.count} 段材料 · {date(item.created)}
                    {inProgress ? ' · 本书正在回答' : ''}
                  </small>
                </button>
                {discard === item.id ? (
                  <>
                    <button className="subtle" onClick={() => confirmDiscard('')}>
                      取消
                    </button>
                    <button
                      className="danger"
                      onClick={async () => {
                        await api.removeLater(item.book, item.id)
                        listQuestions((curr) => curr.filter((x) => x.book !== item.book || x.id !== item.id))
                        confirmDiscard('')
                      }}
                    >
                      确认移除
                    </button>
                  </>
                ) : (
                  <Icon name="移除待问问题" onClick={() => confirmDiscard(item.id)} disabled={!!inProgress}>
                    <Trash2 />
                  </Icon>
                )}
              </div>
            )
          })}
          {(!!pending.length || !!talks.length) && <h2 className="subhead">对谈记录</h2>}
        </>
      )}
      {pending.map((x) => (
        <button
          className="dialogue-row library-hit"
          key={x.id}
          data-result={'pending-' + x.id}
          onClick={() =>
            x.book === independent ? enterRoom({ thread: x.tid }) : open(live.find((b) => b.id === x.book)!)
          }
        >
          <span>
            {x.book === independent ? '自由对话' : live.find((b) => b.id === x.book)?.title} ·{' '}
            {providerName[x.turn.provider]} · {x.unsaved ? '待保存' : x.error ? '未完成' : '回答中'}
          </span>
          <strong>{x.turn.question}</strong>
          <p>{x.error || x.turn.answer || '可以先读其他书，稍后回到这里。'}</p>
        </button>
      ))}
      {talks.map((t) => {
        const b = live.find((b) => b.id === t.book)
        return (
          (b || t.book === independent) && (
            <button
              key={t.book + '-' + t.id + '-' + t.turn}
              data-result={'talk-' + t.book + '-' + t.id + '-' + t.turn}
              className="dialogue-row library-hit"
              onClick={() =>
                b
                  ? open(b, { ...b.point, thread: t.id, turn: t.turn })
                  : enterRoom({ thread: t.id, turn: t.turn })
              }
            >
              <span className="row">
                {b?.title ?? '自由对话'} · {providerName[t.provider]}
                <small>{date(t.created)}</small>
              </span>
              <strong>{highlights(t.question)}</strong>
              <p>{highlights(t.answer)}</p>
            </button>
          )
        )
      })}
      {more && (
        <button
          className="outline more-talks"
          disabled={loadingTalks}
          onClick={() => {
            memory.dialogueLimit = dialogueLimit + 40
            setDialogueLimit(memory.dialogueLimit)
          }}
        >
          更多对谈
        </button>
      )}
    </div>
  )
  const noteResults = (list: Mark[]) => (
    <div className="note-results">
      {list.map((n) => {
        const b = live.find((x) => x.id === n.book)!
        return (
          <button
            key={n.id}
            data-result={'note-' + n.id}
            onClick={() => open(b, n)}
            className={'library-note ' + n.color}
          >
            <span className="row">
              {n.kind === 'bookmark' ? <Bookmark /> : <NotebookPen />}
              {b.title} · {n.title}
              <small>{date(n.created)}</small>
            </span>
            {n.text && <blockquote>{highlights(noteText(n).slice(0, 250))}</blockquote>}
            {n.body && <p>{highlights(n.body.slice(0, 350))}</p>}
            {n.tags?.length ? (
              <small className="note-labels">{n.tags.map((t) => '#' + t).join('  ')}</small>
            ) : null}
          </button>
        )
      })}
    </div>
  )
  if (room) return <IndependentChat room={room} g={g} close={() => enterRoom(undefined)} />
  return (
    <div className="shelf">
      {pickGuide && (
        <Modal title="Agent 阅读" close={() => showGuide(false)}>
          <div className="guide-chooser">
            <p>选一本书，从一章开始。打开目录后可调整范围和模型。</p>
            <div className="search row">
              <Search size={16} />
              <input
                type="search"
                data-focus
                aria-label="选择试读书籍"
                placeholder="查找书名或作者"
                value={bookQuery}
                onChange={(e) => refineBook(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length === 1) {
                    e.preventDefault()
                    pickOne(matches[0])
                  }
                }}
              />
            </div>
            <div className="new-talk-books">
              {matches.map((b) => (
                <button key={b.id} className="row" onClick={() => pickOne(b)}>
                  <Cover book={b} />
                  <span className="chooser-label">
                    <b className="ellip">{b.title}</b>
                    <span className="ellip">{[b.author, b.format].filter(Boolean).join(' · ')}</span>
                  </span>
                  <small>{guided.has(b.id) ? '打开 Agent 版' : '选择章节'}</small>
                  <ChevronRight size={14} />
                </button>
              ))}
            </div>
            {!live.length && (
              <button
                className="outline"
                onClick={() => {
                  showGuide(false)
                  choose()
                }}
              >
                导入书籍
              </button>
            )}
          </div>
        </Modal>
      )}
      <aside className="rail">
        <div className="brand row">
          <Logo />
          页边
        </div>
        <nav>
          {tabs.map(([id, title, Glyph]) => (
            <button
              key={id}
              aria-label={title}
              className={'row nav-item ' + (tab === id && !cleaned ? 'chosen' : '')}
              onClick={() => navigate(id)}
            >
              <Glyph />
              {title}
              {id === 'dialogs' && pending.length + savedQuestions.length > 0 && (
                <small>{pending.length + savedQuestions.length}</small>
              )}
              {id === 'words' && !!words.length && <small>{words.length}</small>}
              {id === 'all' && <small>{grouped.size}</small>}
              {id === 'active' && live.some(isReading) && <small>{live.filter(isReading).length}</small>}
            </button>
          ))}
          <button className="row nav-item guide-entry" aria-label="Agent 阅读" onClick={startGuide}>
            <BookOpenText /> Agent 阅读
            {guided.size > 0 && <small>{live.filter((b) => guided.has(b.id)).length}</small>}
          </button>
          <ShelfGeneration books={live} api={api} open={guide} />
          <button
            className="row nav-item learning-entry"
            aria-label="Agent 学习模式"
            onClick={() => g.learn()}
          >
            <Network />
            Agent 学习模式{learningBadge && <i title={learningBadge} aria-label={learningBadge} />}
          </button>
        </nav>
        {!!groups.length && (
          <div className="folders">
            <h4>分组</h4>
            {groups.map((name) => (
              <button
                key={name}
                aria-label={name}
                className={
                  'row nav-item ' + (!cleaned && tab === 'folder' && folder === name ? 'chosen' : '')
                }
                onClick={() => navigate('folder', name)}
              >
                <Folder />
                <span className="ellip">{name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="rail-bottom">
          <button
            aria-label="回收站"
            className={'row nav-item ' + (!cleaned && tab === 'trash' ? 'chosen' : '')}
            onClick={() => navigate('trash')}
          >
            <Trash2 />
            回收站
          </button>
          <div className="row">
            <button className="row nav-item" aria-label="阅读设置" onClick={g.settings}>
              <Settings2 />
              阅读设置
            </button>
            <Icon name="帮助" onClick={g.help}>
              <CircleHelp />
            </Icon>
          </div>
        </div>
      </aside>
      <main
        className="shelf-main"
        ref={content}
        onClickCapture={(e) => {
          const box = e.currentTarget
          const item = (e.target as Element).closest<HTMLElement>('[data-result]')
          memory.top = box.scrollTop
          memory.anchor = item?.dataset.result
            ? {
                key: item.dataset.result,
                top: item.getBoundingClientRect().top - box.getBoundingClientRect().top,
              }
            : undefined
        }}
        onScroll={(e) => {
          if (!returning.current) memory.top = e.currentTarget.scrollTop
        }}
      >
        <header className="shelf-tools row">
          <div className="search row">
            <Search />
            <input
              placeholder="搜书名、作者、正文或笔记"
              value={q}
              ref={search}
              onChange={(e) => {
                query(e.target.value)
                select(null)
                filter('')
              }}
            />
            {q ? (
              <Icon name="清空搜索" onClick={() => query('')}>
                <X />
              </Icon>
            ) : (
              <kbd>⌘ F</kbd>
            )}
          </div>
          <Icon name="导入文件夹" onClick={folderImport}>
            <FolderInput />
          </Icon>
          <button className="primary row" aria-label="导入书籍" onClick={choose}>
            <Plus />
            导入书籍
          </button>
        </header>
        <section className="shelf-inner">
          <div className="row spread shelf-title">
            <h1>{caption}</h1>
            {tab === 'dialogs' && !cleaned && (
              <button
                className="outline row"
                onClick={() => {
                  refineBook('')
                  showBooks(true)
                }}
              >
                <Plus size={15} />
                新对谈
              </button>
            )}
            {pickBook && (
              <Modal title="开始新对谈" close={() => showBooks(false)}>
                <button
                  className="row free-option"
                  aria-label="不带书，直接对谈"
                  onClick={() => {
                    showBooks(false)
                    enterRoom({ thread: '' })
                  }}
                >
                  <MessagesSquare size={18} />
                  不带书，直接对谈
                  <ChevronRight size={15} />
                </button>
                {!!live.length && (
                  <>
                    <p className="muted">或选择一本书，提问和回答会留在书里。</p>
                    <div className="search row">
                      <Search size={16} />
                      <input
                        data-focus
                        placeholder="选择一本书，可搜索书名或作者"
                        value={bookQuery}
                        onChange={(e) => refineBook(e.target.value)}
                      />
                    </div>
                  </>
                )}
                <div className="new-talk-books">
                  {live
                    .filter((b) =>
                      (b.title + b.author).toLowerCase().includes(bookQuery.trim().toLowerCase()),
                    )
                    .map((b) => (
                      <button
                        className="row"
                        key={b.id}
                        aria-label={'在《' + b.title + '》中提问'}
                        disabled={!!conversations.get(b.id)}
                        onClick={() => {
                          showBooks(false)
                          open(b, { ...b.point, thread: '' })
                        }}
                      >
                        <BookOpen size={16} />
                        <span className="ellip">{b.title}</span>
                        <small>{conversations.get(b.id) ? '回答中' : b.format}</small>
                      </button>
                    ))}
                </div>
              </Modal>
            )}
            {tab === 'notes' && !cleaned && !!(topic.length || inJournal.length) && (
              <button className="outline" onClick={() => void exportTopic()}>
                导出当前笔记
              </button>
            )}
            {!['stats', 'notes', 'dialogs', 'words'].includes(tab) && !cleaned && (
              <div className="row toolbar">
                {!!items.length && (
                  <button
                    aria-label={many ? '退出管理' : '批量管理'}
                    className="manage-many row"
                    onClick={() => select(many ? null : [])}
                  >
                    <ListChecks />
                    {many ? '完成' : '管理'}
                  </button>
                )}
                {new Set(pool.map((b) => b.format)).size > 1 && (
                  <select
                    aria-label="筛选格式"
                    value={format}
                    onChange={(e) => {
                      filter(e.target.value)
                      if (many) select([])
                    }}
                  >
                    <option value="">全部格式</option>
                    {[...new Set(pool.map((b) => b.format))].map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                )}
                <label className="sort row">
                  <ArrowDownWideNarrow />
                  <select
                    aria-label="排序"
                    value={order}
                    onChange={(e) => {
                      sort(e.target.value)
                      void api.setting('order', e.target.value)
                    }}
                  >
                    <option value="recent">最近阅读</option>
                    <option value="added">最近导入</option>
                    <option value="name">书名</option>
                    <option value="author">作者</option>
                    <option value="progress">进度</option>
                  </select>
                </label>
                <div className="segment row">
                  {(['grid', 'list'] as const).map((k) => (
                    <Icon
                      key={k}
                      name={k === 'grid' ? '封面视图' : '列表视图'}
                      aria-pressed={layout === k}
                      onClick={() => {
                        view(k)
                        void api.setting('layout', k)
                      }}
                    >
                      {k === 'grid' ? <LayoutGrid /> : <List />}
                    </Icon>
                  ))}
                </div>
              </div>
            )}
          </div>
          {many && (
            <div className="many-bar row">
              <button className="subtle" onClick={() => select(checked ? [] : items.map((b) => b.id))}>
                {checked ? '取消全选' : '全选当前'}
              </button>
              <span>已选 {selected.length} 本</span>
              {inTrash ? (
                <button
                  className="outline"
                  disabled={!selected.length || applying}
                  onClick={() => void bulk({ archived: false })}
                >
                  批量恢复
                </button>
              ) : (
                <>
                  <button disabled={!selected.length} onClick={() => ask('group')}>
                    移动分组
                  </button>
                  <button
                    disabled={!selected.length}
                    onClick={() =>
                      void bulk({ favorite: !items.filter((b) => picked.has(b.id)).every((b) => b.favorite) })
                    }
                  >
                    {selected.length && items.filter((b) => picked.has(b.id)).every((b) => b.favorite)
                      ? '取消收藏'
                      : '收藏'}
                  </button>
                  <button
                    disabled={!selected.length}
                    onClick={() =>
                      void bulk({ finished: !items.filter((b) => picked.has(b.id)).every((b) => b.finished) })
                    }
                  >
                    {selected.length && items.filter((b) => picked.has(b.id)).every((b) => b.finished)
                      ? '改为未读完'
                      : '标为读完'}
                  </button>
                  <button
                    disabled={!selected.length}
                    className="danger"
                    aria-label="批量回收"
                    onClick={() => ask('archive')}
                  >
                    移到回收站
                  </button>
                </>
              )}
            </div>
          )}
          {tab === 'all' && !many && !cleaned && !format && !current && !!live.length && (
            <section className="shelf-trial" aria-label="试读一本书">
              <img src="./folio.webp" alt="" draggable={false} />
              <h2>从一章开始</h2>
              <p>读 Agent 讲解，随时回到原文。标记和问答会留在笔记里。</p>
              <button onClick={startGuide} className="row">
                选择试读书籍 <ArrowRight size={15} />
              </button>
            </section>
          )}
          {tab === 'all' && !many && !cleaned && current && (
            <div className="resume row">
              <Cover book={current} />
              <div className="resume-info">
                <small>上次读到</small>
                <h2>{original?.title ?? current.title}</h2>
                <p>
                  {current.scan && editionLabel(current).replace(/^EPUB · /, '') + ' · '}
                  {current.current || current.author}
                </p>
                <div className="row">
                  <progress value={progressFor(current)} max="1" /> {pct(progressFor(current))}
                </div>
              </div>
              <img src="./folio.webp" className="resume-art" draggable={false} alt="" />
              <div className="resume-actions">
                <button className="row resume-btn" onClick={() => open(current)}>
                  继续阅读
                  <ChevronRight />
                </button>
                <button
                  className="row resume-agent"
                  aria-label={
                    (guided.has(forGuide(current).id) ? '续读' : '试读') + '《' + current.title + '》'
                  }
                  onClick={() => guide(forGuide(current))}
                >
                  <BookOpenText size={15} />
                  {guided.has(forGuide(current).id) ? 'Agent 版' : '试读一章'}
                </button>
              </div>
            </div>
          )}
          {tab === 'all' && !many && !cleaned && current && (
            <h2 className="subhead">
              全部书籍 <span>{grouped.size}</span>
            </h2>
          )}
          {tab === 'words' && !cleaned ? (
            <Vocabulary
              words={words}
              books={live}
              open={open}
              g={g}
              update={(m, drop) =>
                markList((curr) =>
                  curr.flatMap((old) => (old.id === m.id && old.book === m.book ? (drop ? [] : [m]) : [old])),
                )
              }
            />
          ) : tab === 'stats' && !cleaned ? (
            <Stats books={live} days={days} marks={allMarks} open={open} />
          ) : tab === 'dialogs' && !cleaned ? (
            pending.length || later.length || talks.length ? (
              talkResults()
            ) : (
              <Empty
                title="在书里开始第一次提问"
                description="书里的问答和自由对话都会收在这里，也可以搜索历史对谈。"
                icon={<MessagesSquare />}
              />
            )
          ) : tab === 'notes' && !cleaned ? (
            allMarks.length || inJournal.length ? (
              <>
                <TagChips tags={tags} selected={tag} choose={pickTag} />
                {journalResults()}
                {noteResults(topic)}
              </>
            ) : (
              <Empty
                title="还没有划线或想法"
                description="在书里打开「笔记」就能自由书写，也可以选中一句话写想法。"
                icon={<NotebookPen />}
              />
            )
          ) : (
            <>
              {tab === 'trash' && !cleaned && (
                <p className="muted">移到这里的书会保留进度、笔记和对谈。原文件不会改动。</p>
              )}
              {cleaned && (
                <div className="search-tally row" aria-live="polite">
                  <span>书籍 {items.length}</span>
                  <span>正文 {found.query === cleaned ? hits.length : '…'}</span>
                  <span>笔记 {filteredNotes.length + inJournal.length}</span>
                  <span>对谈 {talks.length + pending.length + later.length}</span>
                </div>
              )}
              <div className={'shelf-books ' + layout}>
                {items.map((b) => (
                  <article
                    className="book"
                    key={b.id}
                    onContextMenu={(e) => {
                      if (!many) manage(b, e)
                    }}
                  >
                    <button
                      className="book-link"
                      aria-pressed={many ? picked.has(b.id) : undefined}
                      aria-label={(many ? '选择 ' : b.archived ? '恢复 ' : '阅读 ') + b.title}
                      onClick={() =>
                        many
                          ? select(
                              picked.has(b.id) ? selected.filter((id) => id !== b.id) : [...selected, b.id],
                            )
                          : b.archived
                            ? change(b, { archived: false })
                            : open(visiting(b))
                      }
                    >
                      <div className="cover-slot">
                        <Cover book={b} />
                        {many && <i className="book-pick">{picked.has(b.id) && <Check />}</i>}
                        {(isFinished(b) || progressFor(b) > 0) && (
                          <progress value={isFinished(b) ? 1 : progressFor(b)} max={1} />
                        )}
                      </div>
                      <div className="book-info">
                        <strong title={b.title}>
                          {b.favorite && <Heart className="favorite-mark" fill="currentColor" />}
                          {highlights(b.title)}
                        </strong>
                        <span className="ellip">{highlights(b.author || '作者未注明')}</span>
                      </div>
                      <div
                        className={'book-meta ' + (b.problem ? 'problem' : '')}
                        title={b.problem || undefined}
                      >
                        <small>{b.format}</small>
                        <span>
                          {b.problem
                            ? indexStatus(b.problem) +
                              (b.indexed < b.count ? ' · ' + pct(b.indexed / b.count) : '')
                            : b.count && b.indexed < b.count
                              ? '索引 ' + pct(b.indexed / b.count)
                              : !b.count
                                ? '正在整理…'
                                : isFinished(b)
                                  ? '已读完'
                                  : visiting(b).opened
                                    ? '已读 ' + pct(progressFor(b))
                                    : b.sample
                                      ? '试读'
                                      : '未读'}
                        </span>
                      </div>
                    </button>
                    {!many && !b.archived && guided.has(forGuide(b).id) && (
                      <button
                        className="row shelf-guide"
                        aria-label={'打开《' + b.title + '》的 Agent 版'}
                        onClick={() => guide(forGuide(b))}
                      >
                        <BookOpen size={14} />
                        Agent 版
                      </button>
                    )}
                    {grouping && (grouped.get(b.id)?.length ?? 0) > 1 && (
                      <select
                        className="shelf-editions"
                        aria-label={'切换《' + b.title + '》的版本'}
                        value=""
                        onChange={(e) => {
                          const version = lookup.get(e.target.value)
                          if (version) open(version)
                        }}
                      >
                        <option value="" disabled>
                          {grouped.get(b.id)!.length} 个版本
                        </option>
                        {grouped.get(b.id)!.map((x) => (
                          <option key={x.id} value={x.id}>
                            {editionLabel(x)}
                          </option>
                        ))}
                      </select>
                    )}
                    {many ? null : b.archived ? (
                      <button
                        aria-label={'还原 ' + b.title}
                        className="restore-book row"
                        onClick={() => change(b, { archived: false })}
                      >
                        <ArchiveRestore size={15} />
                        恢复
                      </button>
                    ) : (
                      <Icon name={'管理 ' + b.title} className="manage" onClick={(e) => manage(b, e)}>
                        <Ellipsis />
                      </Icon>
                    )}
                  </article>
                ))}
                {!many && !cleaned && tab === 'all' && layout === 'grid' && (
                  <button className="drop-tile" aria-label="选择文件" onClick={choose}>
                    <FilePlus2 />
                    <b>拖放书籍到这里</b>
                    <small>
                      EPUB · PDF
                      <br />
                      MOBI · AZW3
                    </small>
                  </button>
                )}
              </div>
              {cleaned && !!(talks.length || pending.length || later.length) && (
                <>
                  <h2 className="subhead">阅读对谈</h2>
                  {talkResults()}
                </>
              )}
              {cleaned && !!hits.length && (
                <>
                  <h2 className="subhead">正文</h2>
                  {hits.map((x) => (
                    <button
                      className="library-hit"
                      key={x.book + '-' + x.section + '-' + x.start}
                      data-result={'body-' + x.book + '-' + x.section + '-' + x.start}
                      onClick={() => {
                        const b = live.find((b) => b.id === x.book)
                        if (b) open(b, x)
                      }}
                    >
                      <span>
                        {live.find((b) => b.id === x.book)?.title} · {x.title}
                      </span>
                      <p>{highlights(x.preview ?? x.text)}</p>
                    </button>
                  ))}
                </>
              )}
              {cleaned && !!(filteredNotes.length || inJournal.length) && (
                <>
                  <h2 className="subhead">笔记</h2>
                  {journalResults()}
                  {noteResults(filteredNotes)}
                </>
              )}
              {!items.length &&
                (!cleaned
                  ? tab !== 'all'
                  : found.query === cleaned &&
                    !hits.length &&
                    !inJournal.length &&
                    !filteredNotes.length &&
                    !talks.length &&
                    !pending.length &&
                    !later.length) && (
                  <Empty
                    title={cleaned ? '没有找到匹配内容' : tab === 'trash' ? '回收站是空的' : '这里还没有书'}
                    description={
                      cleaned
                        ? '试试更短的词。正在整理的书会在索引完成后出现。'
                        : tab === 'favorite'
                          ? '从书封旁的菜单收藏一本书。'
                          : undefined
                    }
                  />
                )}
            </>
          )}
        </section>
      </main>
      {menu && m && (
        <>
          <div className="backdrop" onMouseDown={() => menuAt(undefined)} />
          <div className="dropdown" style={{ left: menu.x, top: menu.y }}>
            {!m.archived && (
              <button
                onClick={() => {
                  menuAt(undefined)
                  guide(forGuide(m))
                }}
              >
                <BookOpen />
                Agent 阅读模式
              </button>
            )}
            <button onClick={() => favorite(m)}>
              <Heart />
              {m.favorite ? '取消收藏' : '收藏'}
            </button>
            <button onClick={() => void setFinished(m)}>
              <CheckCheck />
              {isFinished(m) ? '标为未读完' : '标为读完'}
              {grouping && family(m).length > 1 ? ' · 全部版本' : ''}
            </button>
            <button
              onClick={() => {
                edit(m)
                menuAt(undefined)
              }}
            >
              <PenLine />
              编辑书籍
            </button>
            {['EPUB', 'PDF'].includes(m.format) && (
              <button
                onClick={() => {
                  menuAt(undefined)
                  g.scan(m, m.count)
                }}
              >
                <BookOpen />
                {m.format === 'PDF' ? '转 EPUB 或翻译' : '版本与翻译'}
              </button>
            )}
            {['EPUB', 'PDF'].includes(m.format) && !m.scan && options(m).length > 0 && (
              <button
                onClick={() => {
                  pair(m)
                  menuAt(undefined)
                  report('')
                  chooseEdition(m.editionOf ?? '')
                }}
              >
                <BookOpen />
                关联阅读版本
              </button>
            )}
            <hr />
            <button className="danger" onClick={() => change(m, { archived: true })}>
              <Trash2 />
              移到回收站
            </button>
          </div>
        </>
      )}
      {confirm === 'archive' && (
        <Modal title={'移到回收站 · ' + selected?.length + ' 本'} close={() => ask('')}>
          <p>书架会暂时隐藏这些书。原文件、进度和笔记都保留，可以在回收站批量恢复。</p>
          <div className="actions">
            <button className="secondary" onClick={() => ask('')}>
              取消
            </button>
            <button className="primary" disabled={applying} onClick={() => void bulk({ archived: true })}>
              确认移入回收站
            </button>
          </div>
        </Modal>
      )}
      {confirm === 'group' && (
        <Modal title="移动分组" close={() => ask('')}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void bulk({ collection: collection.trim() })
            }}
          >
            <input
              data-focus="1"
              placeholder="选择或新建分组"
              value={collection}
              onChange={(e) => enter(e.target.value)}
              maxLength={100}
              list="bulk-groups"
            />
            <datalist id="bulk-groups">
              {groups.map((name) => (
                <option value={name} key={name} />
              ))}
            </datalist>
            <p className="hint">留空即可移出当前分组。</p>
            <div className="actions">
              <button disabled={applying} className="primary">
                应用到 {selected?.length} 本书
              </button>
            </div>
          </form>
        </Modal>
      )}
      {pairing && (
        <Modal
          title="关联阅读版本"
          close={() => {
            if (!pairBusy) pair(undefined)
          }}
        >
          <div className="pair-dialog">
            <p>
              《{pairing.title}》 · {pairing.format}
            </p>
            <label>
              选择同一本书的 {pairing.format === 'PDF' ? 'EPUB' : 'PDF'}
              <select
                aria-label="选择同书版本"
                value={chosen}
                onChange={(e) => {
                  chooseEdition(e.target.value)
                  report('')
                }}
              >
                <option value="" disabled>
                  请选择书架里的版本
                </option>
                {options(pairing).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                    {b.author ? ' · ' + b.author : ''}
                    {b.editionOf || pairing.editionOf ? '（已关联）' : ''}
                  </option>
                ))}
              </select>
            </label>
            {joined ? (
              <p>解除后各自显示原有记录。关联期间的总笔记留在 PDF，对谈留在发起对谈的版本。</p>
            ) : (
              <>
                <p>两个版本共用阅读进度、划线、对谈和总笔记。已有 EPUB 笔记会附在 PDF 笔记后，原稿保留。</p>
                <p className="muted">
                  分别导入的版本按原句定位。找不到原句会按进度估算，无法定位的划线仍可回原版查看。
                </p>
              </>
            )}
            {issue && <p role="alert">{issue}</p>}
            <div className="actions">
              <button disabled={pairBusy} onClick={() => pair(undefined)}>
                取消
              </button>
              <button className="primary" disabled={pairBusy || !other} onClick={() => void applyPair()}>
                {joined ? '解除关联' : '确认关联'}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {editing && (
        <Modal title="编辑书籍" close={() => edit(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void change(editing, {
                title: editing.title,
                author: editing.author,
                collection: editing.collection,
                custom: true,
              })
              edit(undefined)
            }}
          >
            <label>
              书名
              <input
                data-focus="1"
                required
                value={editing.title}
                onChange={(e) => edit({ ...editing, title: e.target.value })}
              />
            </label>
            <label>
              作者
              <input value={editing.author} onChange={(e) => edit({ ...editing, author: e.target.value })} />
            </label>
            <label>
              分组
              <input
                placeholder="输入或选择分组"
                list="groups"
                value={editing.collection}
                onChange={(e) => edit({ ...editing, collection: e.target.value })}
              />
              <datalist id="groups">
                {groups.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </label>
            <div className="actions">
              <button className="primary" disabled={!editing.title.trim()}>
                保存更改
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

function IndependentChat({
  g,
  room,
  close,
}: {
  g: Global
  room: { thread: string; turn?: number }
  close: () => void
}) {
  const { prefs, patch } = useReaderDock()
  const resize = (delta: number) => patch({ chatSize: Math.min(36, Math.max(12, prefs.chatSize + delta)) })
  return (
    <main
      className="free-room"
      style={
        {
          '--read-size': prefs.chatSize + 'px',
          '--read-leading': prefs.chatLeading,
          '--read-face': prefs.chatFont === 'serif' ? 'var(--serif)' : 'var(--sans,system-ui)',
        } as React.CSSProperties
      }
    >
      <header className="row">
        <button className="row" aria-label="返回对谈列表" onClick={close}>
          <ChevronRight size={16} style={{ transform: 'rotate(180deg)' }} />
          阅读对谈
        </button>
        <strong>自由对话</strong>
        <div className="row">
          <button aria-label="减小对谈字号" onClick={() => resize(-1)}>
            −
          </button>
          <button aria-label="重置对谈字号" onClick={() => patch({ chatSize: 16 })}>
            {prefs.chatSize} px
          </button>
          <button aria-label="增大对谈字号" onClick={() => resize(1)}>
            ＋
          </button>
        </div>
      </header>
      <Chat
        initial={{ ...room, section: 0 }}
        book={{ id: independent, title: '自由对话', count: 0, indexed: 0 }}
        visible
        section={0}
        offset={0}
        marks={[]}
        revision={0}
        g={{
          ...g,
          agent: { ...g.agent, mode: 'free' },
          setAgent: (a) => g.setAgent({ ...a, mode: g.agent.mode }),
        }}
        edge={() => 0}
        capture={() => undefined}
        locate={() => {}}
        ocr={() => {}}
        save={() => {}}
        appendNote={() => {}}
      />
    </main>
  )
}
