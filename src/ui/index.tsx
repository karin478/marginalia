import { bookMode, isNight, clamp } from '../core/types'
import { useState, useEffect, useRef, useCallback, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { FileUp, X } from 'lucide-react'
import type { AgentConfig, Book, Prefs, Passage } from '../core/types'
import type { Imported } from '../core/bridge'
import { defaultPrefs, defaultAgent, errText } from '../core/types'
import { parseReaderUrl } from '../core/links'
import { Catalog, shouldResumeIndex, type Destination, type Volume } from './volume'
import {
  api,
  conversations,
  useTransient,
  Modal,
  Settings,
  Help,
  useCommand,
  Loading,
  Icon,
  type Global,
} from './components'
import { canLeaveNote } from './side-dock'
import { Shelf, type ShelfMemory } from './shelf'
import { GuideRoom, type GuideReturn } from './guide-room'
import { Reader } from './reader'
import { familyPosition, resolvePosition } from '../core/work'
import { relatedEditions, type EditionPosition } from '../core/editions'
import { useScan } from './scan'
import { parseLearningUrl, type LearningStart } from '../core/learning'
import { learning, learningPrefs, type LearningPrefs } from './learning-state'
import { LearningRoom } from './learning-room'
import './style.css'
import './learning.css'
type Active = { book: Book; volume: Volume; jump?: Destination }
const systemPalette = matchMedia('(prefers-color-scheme: dark)')
function watchPalette(change: () => void) {
  systemPalette.addEventListener('change', change)
  return () => systemPalette.removeEventListener('change', change)
}

function App() {
  const shelf = useRef<ShelfMemory>({ top: 0 })
  const [books, setBooks] = useState<Book[]>([])
  const [ready, setReady] = useState(false)
  const [prefs, setPrefs] = useState(defaultPrefs)
  const [answerSize, setAnswerSize] = useState(15)
  const currentAnswerSize = useRef(15)
  const [agent, agentState] = useState(defaultAgent)
  const [dialog, modal] = useState<'settings' | 'help' | 'errors' | 'leaving' | null>(null)
  const [recentPdf, offer] = useState<Book>()
  const [errors, setErrors] = useState<string[]>([])
  const [drag, dragging] = useState(false)
  const [busy, busyText] = useState('')
  const [active, activate] = useState<Active>()
  const [readingReturn, rememberGuide] = useState<GuideReturn>()
  const [guide, showGuide] = useState<boolean | Passage>(false)
  const [room, enterRoom] = useState<LearningStart>()
  const [appearance, setAppearance] = useState(() => learningPrefs())
  const changeAppearance = (patch: Partial<LearningPrefs>) => {
    const next = { ...appearance, ...patch }
    setAppearance(next)
    void api.setting('learningPrefs', next).catch(() => toast('未能保存学习偏好'))
  }
  const [returnTo, link] = useState<{ book: Book; jump: Destination }>()
  const [revision, refresh] = useState(0)
  const { toast, message } = useTransient()
  const token = useRef(0)
  const leaveAnswer = useRef(false)
  const update = useCallback(
    (b: Book) =>
      setBooks((prev) => {
        if (prev.some((x) => x.id === b.id)) return prev.map((x) => (x.id === b.id ? b : x))
        return [b, ...prev]
      }),
    [],
  )
  const currentBooks = useRef(books)
  currentBooks.current = books
  const [catalog] = useState(
    () =>
      new Catalog(
        update,
        () => refresh((x) => x + 1),
        (id) => currentBooks.current.find((book) => book.id === id),
      ),
  )
  const pref = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p }
    setPrefs(next)
    void api.setting('prefs', next)
  }
  const setAgent = (a: AgentConfig) => {
    agentState(a)
    void api.setting('agent', a)
  }
  const conversion = useScan(
    books,
    (b) => {
      update(b)
      catalog.add([b])
    },
    (b, page) => {
      link(undefined)
      void open(b, page ? { section: page - 1, scanReview: true } : undefined)
    },
  )
  const book = books.find((b) => b.id === active?.book.id) ?? active?.book
  const theme = room ? appearance.theme : (book?.prefs?.theme ?? prefs.theme)
  const systemDark = useSyncExternalStore(watchPalette, () => systemPalette.matches)
  const g: Global = {
    learn(start = {}) {
      if (!canLeaveNote()) return
      token.current++
      busyText('')
      toast('')
      dragging(false)
      if (active) {
        activate({ ...active, jump: undefined })
        void api.list().then(setBooks)
      }
      showGuide(false)
      enterRoom(start)
    },
    answerSize,
    adjustAnswer(delta) {
      const size = delta === 0 ? 15 : clamp(currentAnswerSize.current + delta, 12, 40)
      currentAnswerSize.current = size
      setAnswerSize(size)
      void api.setting('answerSize', size).catch(() => toast('未能保存问答字号'))
    },
    night: isNight(theme) || (theme === 'auto' && systemDark),
    editions: active ? relatedEditions(books, active.book) : [],
    switchEdition: (b, position) => {
      link(undefined)
      void open(b, undefined, position)
    },
    scan: conversion.show,
    prefs,
    pref,
    agent,
    setAgent,
    toast,
    message,
    follow: (id, jump, from) => {
      const other = books.find((x) => x.id === id)
      if (!other || other.archived) {
        toast('原书不在当前书架。可以先到回收站恢复。')
        return
      }
      if (active) link({ book: active.book, jump: from })
      void open(other, jump)
    },
    backToChat: returnTo
      ? () => {
          const source = returnTo
          link(undefined)
          void open(source.book, source.jump)
        }
      : undefined,
    refreshLibrary: async () => {
      await learning.refresh()
      const list = await api.list()
      setBooks(list)
      catalog.add(list.filter(shouldResumeIndex))
      refresh((n) => n + 1)
    },
    onShelf: !active && !room,
    settings: () => modal('settings'),
    help: () => modal('help'),
  }
  const fail = (e: unknown) => {
    setErrors([errText(e)])
    modal('errors')
  }
  useEffect(() => {
    const error = (e: PromiseRejectionEvent) => {
      console.error(e.reason)
      toast(errText(e.reason))
    }
    const unsaved = (e: BeforeUnloadEvent) => {
      if (leaveAnswer.current) {
        leaveAnswer.current = false
        return
      }
      if (!learning.active && !conversations.list().some((x) => x.unsaved || (!x.error && !x.thread))) {
        if (!learning.pending) return
        e.preventDefault()
        void learning.flush().then((ok) => {
          if (ok) window.close()
          else modal('leaving')
        })
        return
      }
      e.preventDefault()
      modal('leaving')
    }
    window.addEventListener('beforeunload', unsaved)
    window.addEventListener('unhandledrejection', error)
    void Promise.all([api.list(), api.settings()])
      .then(([all, s]) => {
        setBooks(all)
        shelf.current.layout = s.layout
        shelf.current.order = s.order
        setPrefs({ ...defaultPrefs, ...s.prefs })
        if (Number.isInteger(s.answerSize)) {
          currentAnswerSize.current = clamp(s.answerSize, 12, 40)
          setAnswerSize(currentAnswerSize.current)
        }
        agentState({ ...defaultAgent, ...s.agent, mode: bookMode(s.agent?.mode) })
        setAppearance(learningPrefs(s.learningPrefs))
        setReady(true)
        catalog.add(all.filter(shouldResumeIndex))
        void api.ready()
      })
      .catch(fail)
    return () => {
      window.removeEventListener('unhandledrejection', error)
      window.removeEventListener('beforeunload', unsaved)
    }
  }, [])
  const open = async (book: Book, jump?: Destination, position?: EditionPosition, asGuide = false) => {
    if (!canLeaveNote()) return
    const t = ++token.current
    busyText('正在打开《' + book.title + '》')
    try {
      let saved = book
      const volume = await catalog.visit(book, async (v) => {
        if (token.current !== t) return false
        if (!jump && !position && relatedEditions(books, book).length > 1)
          position = familyPosition(await api.list(), book)
        if (position) {
          const page = position.page && v.originalPages?.[position.page - 1]
          if (page && page.start == null) await v.load(page.section)
          if (v.pdf && position.quote) {
            await v.pdf.live.load(() => api.pdfPages(book.id, v.sections.length)).catch(() => {})
          }
          jump = resolvePosition(position, v)
        }
        if (jump && !v.sections[jump.section]) throw Error('这本书中没有对应的分节。')
        saved = await api.change(book.id, { opened: Date.now() })
        return token.current === t && canLeaveNote()
      })
      if (!volume || token.current !== t) return
      update(saved)
      if (message.startsWith('已放入书架')) toast('')
      if (jump?.estimated) toast('这个版本未匹配到原句，已按全书进度估算位置。')
      enterRoom(undefined)
      rememberGuide(undefined)
      showGuide(asGuide)
      activate({ book: saved, volume, jump })
      if (!book.count || book.problem || book.indexed < volume.sections.length)
        void catalog.prepare(book).catch((e) => {
          if (token.current === t) fail(e)
        })
    } catch (e) {
      if (token.current === t) fail(e)
    } finally {
      if (token.current === t) busyText('')
    }
  }
  const close = () => {
    if (!canLeaveNote()) return
    token.current++
    link(undefined)
    enterRoom(undefined)
    showGuide(false)
    activate(undefined)
    rememberGuide(undefined)
    catalog.select('')
    busyText('')
    void api.list().then(setBooks)
  }
  const afterImport = useCallback((result: Imported) => {
    if (result.errors.length) {
      setErrors(result.errors)
      modal('errors')
    }
    if (result.books.length) {
      for (const b of result.books) update(b)
      catalog.add(result.books)
      offer(result.books.length === 1 && result.books[0].format === 'PDF' ? result.books[0] : undefined)
      toast('已放入书架 ' + new Set(result.books.map((b) => b.id)).size + ' 本，重复文件已合并')
    }
  }, [])
  const choose = async (files?: File[] | 'folder') => {
    try {
      busyText('正在导入书籍…')
      afterImport(await (files === 'folder' ? api.folder() : files ? api.drop(files) : api.choose()))
    } catch (e) {
      fail(e)
    } finally {
      busyText('')
    }
  }
  useEffect(() => api.onImport(afterImport), [])
  useCommand((cmd) => {
    const study = parseLearningUrl(cmd)
    if (study || cmd === 'learn') {
      if (document.querySelector('dialog[open]')) return
      g.learn(study ?? {})
      return
    }
    const dest = parseReaderUrl(cmd)
    if (dest) {
      if (document.querySelector('dialog[open]')) {
        toast('请先关闭对话框，再打开原文链接。')
        return
      }
      const found = books.find((b) => b.id === dest.book && !b.archived)
      if (!found) {
        toast('书架中没有这本书。请先导入原文件或从回收站恢复。')
        return
      }
      if (room || guide || active?.book.id !== found.id) {
        link(undefined)
        void open(found, dest)
      }
      return
    }
    if (document.querySelector('dialog[open]')) return
    if (cmd === 'import') void choose()
    if (cmd === 'folder') void choose('folder')
    if (cmd === 'shelf') close()
    if (cmd === 'settings' || cmd === 'help') modal(cmd)
  })
  return (
    <div
      className="application"
      data-theme={theme}
      data-learn-accent={room ? appearance.accent : undefined}
      data-night={g.night || undefined}
      onDragOver={(e) => {
        e.preventDefault()
        if (!room && e.dataTransfer.types.includes('Files')) dragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) dragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        if (!room && e.dataTransfer.files.length) void choose([...e.dataTransfer.files])
      }}
    >
      {!ready ? (
        <Loading text="正在整理书架…" />
      ) : room ? (
        <LearningRoom
          start={room}
          books={books}
          g={g}
          prefs={appearance}
          setPrefs={changeAppearance}
          fromBook={!!active}
          leave={() => {
            enterRoom(undefined)
            if (active) void api.list().then(setBooks)
          }}
          original={(url) => {
            const spot = parseReaderUrl(url)
            const item = spot && books.find((b) => b.id === spot.book && !b.archived)
            if (item && spot) void open(item, spot)
            else toast('原书不在当前书架。')
          }}
        />
      ) : active && book && guide ? (
        <GuideRoom
          key={book.id}
          resumeAt={readingReturn?.book === book.id && typeof guide !== 'object' ? readingReturn : undefined}
          target={typeof guide === 'object' ? guide : undefined}
          g={g}
          book={book}
          volume={active.volume}
          close={close}
          original={(jump, place) => {
            rememberGuide(place)
            activate({ ...active, jump: jump ?? active.jump })
            showGuide(false)
          }}
        />
      ) : active && book ? (
        <Reader
          key={book.id}
          book={book}
          volume={active.volume}
          initial={active.jump}
          returnToGuide={
            readingReturn?.book === book.id
              ? readingReturn.side === 'chat'
                ? '返回对谈'
                : readingReturn.side === 'notes'
                  ? '返回笔记'
                  : '返回讲解'
              : undefined
          }
          guide={(point, target) => {
            if (canLeaveNote()) {
              activate({ ...active, jump: point })
              showGuide(target ?? true)
            }
          }}
          close={close}
          g={g}
          revision={revision}
          update={update}
        />
      ) : (
        <Shelf
          key={revision}
          memory={shelf.current}
          books={books}
          guide={(b) => void open(b, undefined, undefined, true)}
          folderImport={() => void choose('folder')}
          organize={async (ids, patch) => {
            const count = await api.organize(ids, patch)
            const selection = new Set(ids)
            setBooks((prev) => prev.map((b) => (selection.has(b.id) ? { ...b, ...patch } : b)))
            toast(
              patch.archived === true
                ? '已将 ' + count + ' 本移到回收站'
                : patch.archived === false
                  ? '已恢复 ' + count + ' 本书'
                  : '已更新 ' + count + ' 本书',
            )
          }}
          g={g}
          open={open}
          update={update}
          choose={() => void choose()}
        />
      )}
      {conversion.view}
      {drag && (
        <div className="drag-shade">
          <FileUp />
          松开，添加到书架
        </div>
      )}
      {busy && (
        <div className="busy">
          <Loading text={busy} />
        </div>
      )}
      {dialog === 'settings' && <Settings g={g} close={() => modal(null)} />}
      {dialog === 'help' && <Help close={() => modal(null)} />}
      {dialog === 'leaving' && (
        <Modal title="还有回答未保存" close={() => modal(null)}>
          <p>退出会中止正在生成的回答。还没保存的内容会丢失，可以先等待完成或重试保存。</p>
          <div className="actions">
            <button
              className="subtle"
              onClick={() => {
                modal(null)
                if (!canLeaveNote()) return
                void learning.interrupt().then(() => {
                  leaveAnswer.current = true
                  window.close()
                })
              }}
            >
              仍要退出
            </button>
            <button className="primary" onClick={() => modal(null)}>
              留在页边
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'errors' && (
        <Modal title="有些内容未能打开" close={() => modal(null)}>
          <div className="error-list">
            {errors.map((e, i) => (
              <p key={i}>{e}</p>
            ))}
          </div>
        </Modal>
      )}
      {message && (!active || room) && (
        <div className="toast" role="status">
          {message}
          {recentPdf && !room && !active && message.startsWith('已放入书架') && (
            <button
              className="import-convert"
              aria-label="转换刚导入的 PDF"
              onClick={() => {
                conversion.show(recentPdf, recentPdf.count)
                offer(undefined)
                toast('')
              }}
            >
              转 EPUB
            </button>
          )}
          <Icon name="知道了" onClick={() => toast('')}>
            <X />
          </Icon>
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
