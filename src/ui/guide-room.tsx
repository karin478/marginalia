import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpenText,
  ChevronLeft,
  FolderOpen,
  MessageCircle,
  AArrowDown,
  NotebookPen,
  Pause,
  Play,
  AArrowUp,
  PanelsTopLeft,
  X,
} from 'lucide-react'
import type {
  GuideState,
  GuideCommand,
  GuideSource,
  GuideFocus,
  GuidePosition,
  GuideTurn,
} from '../core/guide'
import { readableGuide, selectedGuideChapters, type Guide } from '../core/guide'
import { streamInfo, StreamMeter, canPrioritize, writingBatches } from './guide-stream'
import { nextGuideChapter } from '../core/guide-scope'
import { guideChapters } from '../core/guide-source'
import { sameGuideChapters, guideLeaves, guideLeafIndex, guideForSource } from '../core/guide-pages'
import { relocate } from '../core/provenance'
import type { GuideSignal } from '../core/guide-connection'
import { bookMode, errText, clamp, type Book, type Passage } from '../core/types'
import { api, Icon, Loading, Modal, useCommand, type Global } from './components'
import { chapterRange, type Volume, type Destination } from './volume'
import {
  GuidePlanPage,
  GuideModel,
  GuideRunning,
  choiceFor,
  qty,
  type GuideConfig,
  type PlanDraft,
  engineName,
  modelReady,
} from './guide-plan'
import { useReadingTime } from './use-reading-time'
import { GuidePages } from './guide-pages'
import { GuideSide, origin, type SidePlace } from './guide-side'
import './guide-room.css'
import './guide-pages.css'
import './guide-planner.css'

function mergeSnapshot(before: GuideState | undefined, after: GuideState): GuideState {
  const prior = before?.guide,
    next = after.guide
  if (!prior || !next || prior.book !== next.book) return after
  const chapters = sameGuideChapters(prior.chapters, next.chapters)
  return { ...after, guide: { ...next, chapters } }
}
function firstReadable(g: Guide): GuidePosition | undefined {
  const c = g.chapters.find((ch) => ch.partial?.rounds.length)
  const first = c?.partial?.rounds[0]
  if (c && first) return { chapter: c.source.id, round: first.id, offset: 0 }
}

export type GuideReturn = {
  book: string
  side?: 'chat' | 'notes'
  chat?: Chat
  place?: SidePlace
  position?: GuidePosition
}
type Props = {
  resumeAt?: GuideReturn
  book: Book
  target?: Passage
  volume: Volume
  original: (dest?: Destination, state?: GuideReturn) => void
  close: () => void
  g: Global
}
type Chat = { focus: GuideFocus; parent?: string }
// Unsent text stays in this window. A draft can never cross to another book, selection or conversation.
const drafts = new Map<string, string>()
const draftKey = (book: string, c: Chat) =>
  JSON.stringify([book, c.parent ?? c.focus.key, c.focus.text.slice(0, 100), c.focus.text.length])
export function GuideRoom({ book, target, volume, original, close, g, resumeAt }: Props) {
  const [state, refresh] = useState<GuideState>()
  const [sources, prepared] = useState<GuideSource[]>()
  const [config, configure] = useState<GuideConfig>({ cli: g.agent })
  const [suggestion, suggest] = useState<string>()
  const [choosing, choose] = useState(false)
  const [extending, extend] = useState(false)
  useEffect(() => {
    if (!config.useDeepSeek || config.deep) return
    let current = true
    void api
      .guideDeepSeek()
      .then((deep) => {
        if (current) configure((c) => ({ ...c, deep }))
      })
      .catch(() => {
        if (current)
          configure((c) => ({ ...c, deep: { ready: false, model: '', message: '无法读取翻译模型配置。' } }))
      })
    return () => {
      current = false
    }
  }, [config])
  const [issue, fail] = useState('')
  const [retry, reload] = useState(0)
  const planDraft = useRef<PlanDraft>(undefined)
  const [planner, plan] = useState(false)
  const openWhenReady = useRef(false)
  const [extendTarget, deepen] = useState<GuideState['expanding']>()
  const [startingExpansion, launch] = useState<GuideState['expanding']>()
  const [pending, start] = useState(false)
  const [side, panel] = useState<'notes' | 'chat' | undefined>(resumeAt?.side)
  const [chat, talk] = useState<Chat | undefined>(resumeAt?.chat)
  const [draft, compose] = useState(() =>
    resumeAt?.chat ? (drafts.get(draftKey(book.id, resumeAt.chat)) ?? '') : '',
  )
  const [returned, arrive] = useState(resumeAt?.place)
  const awaited = useRef<string>(undefined)
  const editDraft = (text: string) => {
    if (!chat) return
    const key = draftKey(book.id, chat)
    if (text) drafts.set(key, text)
    else drafts.delete(key)
    compose(text)
  }
  const [sending, send] = useState(false)
  const [depth, tune] = useState<number>()
  const [budget, amount] = useState('')
  const [jump, move] = useState<GuidePosition & { seq: number; key?: string; text?: string }>()
  const pref = { ...g.prefs, ...book.prefs }
  const [size, zoom] = useState(pref.size)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pos = useRef<GuidePosition>(undefined)
  const seq = useRef(0)
  const live = useRef<Pick<GuideState, 'stage' | 'active' | 'progress'>>(undefined)
  const bookId = book.id
  const mode = bookMode(g.agent.mode)
  const publishReading = useCallback(
    (signal: GuideSignal | null) => {
      void api.reading?.(signal && { book: bookId, kind: 'guide', mode, guide: signal }).catch(() => {})
    },
    [bookId, mode],
  )
  const saved = state?.guide
  // Only the derived reading view includes reviewed prefixes and expansions.
  // Never send that view to the planner, which must distinguish a partial from a complete chapter.
  const readable = useMemo(() => (saved ? readableGuide(saved).chapters : undefined), [saved?.chapters])
  const guide = useMemo(
    () => (saved && readable ? { ...saved, chapters: readable } : undefined),
    [saved, readable],
  )
  const stream = useMemo(
    () => streamInfo(saved?.chapters ?? [], saved?.selection),
    [saved?.chapters, saved?.selection],
  )
  const additions = useMemo(() => saved?.chapters.map((c) => c.expansions), [saved?.chapters])
  const expandChapter = extendTarget && saved?.chapters[extendTarget.index]
  const expandItems = (expandChapter?.rounds ?? expandChapter?.partial?.rounds ?? []).filter(
    (r) =>
      (!extendTarget?.round || r.id === extendTarget.round) && !expandChapter?.expansions?.[r.id]?.length,
  )
  const expanding = state?.expanding ?? startingExpansion
  const ready = guide?.chapters.filter((c) => c.rounds).length ?? 0
  const reading = !!ready && !planner
  useReadingTime(reading ? bookId : undefined)
  useEffect(() => {
    // Short single-batch chapters keep the existing "read completed chapters" choice.
    // For a long first chapter the first continuous reviewed prefix opens immediately.
    if (!openWhenReady.current || !planner || !guide || !ready || stream.first < 0) return
    const part = guide.chapters[stream.first].partial
    if (!part || part.done >= part.total) return
    openWhenReady.current = false
    pos.current ??= firstReadable(guide)
    plan(false)
  }, [guide, ready, planner, stream.first])
  const notesCount = (guide?.marks.length ?? 0) + (guide?.turns.length ?? 0)
  const selected = depth == null ? undefined : guide?.chapters[depth]
  const readState = useCallback(async () => {
    const order = ++seq.current
    const snapshot = live.current
    const s = await api.guide(bookId, { type: 'get' })
    // A batch may have finished while the full book and notes were in transit.
    if (order === seq.current) {
      const current = s.stage && snapshot !== live.current ? { ...s, ...live.current } : s
      refresh((prev) => mergeSnapshot(prev, current))
    }
    return s
  }, [bookId])
  useEffect(() => {
    let stale = false
    const dispose = api.onGuide((id) => {
      if (id === bookId) void readState().catch((e) => fail(errText(e)))
    })
    const disposeProgress = api.onGuideProgress(({ book, ...activity }) => {
      if (stale || book !== bookId) return
      live.current = activity
      refresh((prev) => (prev ? { ...prev, ...activity } : prev))
    })
    void readState()
      .then((s) => {
        if (stale) return
        if (s.guide) {
          const saved = s.guide.choice
          const concurrency = s.guide.concurrency ?? 0
          configure((a) =>
            saved.provider === 'deepseek'
              ? { cli: a.cli, useDeepSeek: true, concurrency }
              : { cli: { ...a.cli, ...saved }, concurrency },
          )
          pos.current = resumeAt?.position ?? s.guide.position ?? firstReadable(s.guide)
          if (target && s.guide.chapters.some((c) => c.rounds || c.partial?.rounds.length)) {
            const match = guideForSource(
              readableGuide(s.guide).chapters,
              target,
              volume.sections[target.section]?.text ?? '',
            )
            if (match) {
              pos.current = match
              move({ ...match, seq: Date.now() })
              if (!match.key) g.toast('这句话没有直接引用，已打开本章讲解。')
            } else g.toast('这段原文还没有对应的讲解。')
          }
        }
      })
      .catch((e) => {
        if (!stale) fail(errText(e))
      })
    return () => {
      stale = true
      dispose()
      disposeProgress()
      live.current = undefined
    }
  }, [bookId, readState, retry])
  useEffect(() => {
    const waiting = state?.asking
    if (waiting) {
      awaited.current = waiting.id
      talk({ focus: origin(waiting.focus), parent: waiting.parent })
      compose(waiting.question)
    } else if (awaited.current) {
      const completed = guide?.turns.find((t) => t.id === awaited.current)
      if (completed) {
        drafts.delete(draftKey(bookId, { focus: completed, parent: completed.parent }))
        talk({ focus: origin(completed), parent: completed.id })
        compose('')
      }
      awaited.current = undefined
    }
  }, [state?.asking, guide?.turns, bookId])
  const indexed = book.count > 0 && book.indexed >= book.count
  useEffect(() => {
    let stale = false
    if (!indexed || !state || guide?.overview) return
    void (async () => {
      const entries = await api.content(bookId)
      if (stale) return
      if (entries.length !== volume.sections.length || entries.some((e, i) => e.section !== i))
        throw Error('原文索引不完整，请核对本书。')
      const normalized: Volume = { ...volume, sections: entries }
      const parts = await guideChapters(normalized, chapterRange)
      if (!stale) prepared(parts)
    })().catch((e) => {
      if (!stale) fail(errText(e))
    })
    return () => {
      stale = true
    }
  }, [indexed, bookId, volume, retry, !!state, !!guide?.overview])
  const flush = useCallback(() => {
    if (timer.current && pos.current) {
      clearTimeout(timer.current)
      timer.current = undefined
      void api.guidePosition(bookId, pos.current).catch((e) => fail(errText(e)))
    }
  }, [bookId])
  const record = useCallback(
    (p: GuidePosition) => {
      pos.current = p
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, 450)
    },
    [flush],
  )
  useEffect(() => {
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [flush])
  const run = async (cmd: GuideCommand) => {
    const generating = cmd.type === 'analyze' || cmd.type === 'write' || cmd.type === 'rewrite'
    fail('')
    if (generating) start(true)
    if (cmd.type === 'analyze') suggest(undefined)
    if (cmd.type === 'expand') launch({ index: cmd.index, round: cmd.round })
    if (cmd.type === 'write') {
      openWhenReady.current = !reading && !ready
      plan(!reading && !ready)
      extend(false)
    }
    try {
      const answer = await api.guide(book.id, cmd)
      if (cmd.type === 'prioritize') {
        g.toast('已优先安排「' + (guide?.chapters[cmd.index]?.source.title || '本章') + '」')
        return
      }
      if (cmd.type === 'expand') g.toast('已将深入讲解接到原小节后')
      if (cmd.type === 'settings') {
        refresh((prev) =>
          prev?.guide && answer.guide
            ? {
                ...prev,
                guide: { ...prev.guide, choice: answer.guide.choice, concurrency: answer.guide.concurrency },
              }
            : answer,
        )
        g.toast('已保存本书模型设置')
        return
      }
      if (cmd.type === 'analyze') {
        choose(false)
        extend(!!ready && !answer.guide?.preparing)
      }
      if (cmd.type === 'ask') {
        seq.current++
        // The reply includes a fresh job snapshot. A final get that was still
        // in flight is now obsolete, including its activity and file warnings.
        refresh((prev) => mergeSnapshot(prev, answer))
        const latest = answer.guide?.turns.findLast(
          (t) =>
            t.parent === cmd.parent &&
            t.question === cmd.question.trim() &&
            t.key === cmd.focus.key &&
            !guide?.turns.some((old) => old.id === t.id),
        )
        if (latest) {
          drafts.delete(draftKey(bookId, cmd))
          talk({ focus: origin(latest), parent: latest.id })
          compose('')
        }
        return
      }
      if (
        cmd.type === 'write' &&
        openWhenReady.current &&
        answer.guide?.chapters.some((c) => c.rounds || c.partial?.rounds.length) &&
        !answer.message
      )
        plan(false)
      if (cmd.type === 'savePlan' && !answer.fileError) g.toast('已保存拆书方案，稍后可继续生成')
      if (cmd.type === 'sync' && !answer.fileError) g.toast('本书资料已同步')
      await readState()
    } catch (e) {
      fail(errText(e))
    } finally {
      if (cmd.type === 'expand') launch(undefined)
      if (cmd.type === 'write') openWhenReady.current = false
      if (generating) start(false)
    }
  }
  // Overlay in-flight writes by identity. Concurrent marks never overwrite another
  // chapter's state or a question that finished while the command was in transit.
  const marking = useRef(new Set<string>())
  const mark = useCallback(
    (focus: GuideFocus) => {
      const key = focus.key + '\0' + focus.text
      if (marking.current.has(key)) return
      marking.current.add(key)
      fail('')
      const same = (m: GuideFocus) => m.key === focus.key && m.text === focus.text
      const replace = (saved?: { created: number } & GuideFocus, optimistic = false) =>
        refresh((prev) => {
          if (!prev?.guide) return prev
          const current = prev.guide.marks
          const existing = current.find(same)
          const record = optimistic ? (existing ? undefined : { ...focus, created: Date.now() }) : saved
          if (existing === record || existing?.created === record?.created) return prev
          const marks = current.filter((m) => !same(m))
          if (record) marks.push(record)
          return { ...prev, guide: { ...prev.guide, marks } }
        })
      replace(undefined, true)
      void api
        .guide(bookId, { type: 'mark', focus })
        .then((answer) => {
          if (!answer.guide) throw Error('暂时无法保存这条标记。')
          replace(answer.guide.marks.find(same))
          if (answer.fileError) refresh((prev) => (prev ? { ...prev, fileError: answer.fileError } : prev))
        })
        .catch((e) => {
          fail(errText(e))
          void readState().catch((err) => fail(errText(err)))
        })
        .finally(() => marking.current.delete(key))
    },
    [bookId, readState],
  )
  const closePanel = () => {
    panel(undefined)
    const name = side === 'notes' ? '阅读笔记' : '提问'
    document.querySelector<HTMLButtonElement>('.guide-header [aria-label="' + name + '"]')?.focus()
  }
  useEffect(() => {
    if (!side) return
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.key !== 'Escape' || document.querySelector('dialog[open]'))
        return
      if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
      e.preventDefault()
      closePanel()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [side])
  const source = useCallback(
    (r: Passage, place?: SidePlace) => {
      const p = relocate(r, volume.sections[r.section]?.text ?? '')
      if (!p) {
        fail('原文位置已经变化，请按章节核对。')
        return
      }
      flush()
      original(
        { section: p.section, start: p.start, end: p.end },
        { book: bookId, side, chat, place, position: pos.current },
      )
    },
    [volume, flush, original, bookId, side, chat],
  )
  const adjust = (index: number) => {
    const chapter = guide?.chapters[index]
    if (!chapter) return
    amount(String(chapter.plan?.budget || Math.max(1, Math.round(chapter.source.chars / 5))))
    tune(index)
  }
  const ask = (focus: GuideFocus, parent?: string) => {
    if (sending || state?.asking) {
      panel('chat')
      return
    }
    const next = { focus: origin(focus), parent }
    talk(next)
    compose(drafts.get(draftKey(bookId, next)) ?? '')
    panel('chat')
  }
  const askCurrent = (resumeLast = false) => {
    if (!guide) return
    const pages = guideLeaves(guide.chapters)
    const current = pages[guideLeafIndex(pages, pos.current ?? guide.position)]
    if (!current) return
    if (resumeLast) {
      const matches = (f: GuideFocus) =>
        f.chapter === current.focus.chapter && f.round === current.focus.round
      if (chat && matches(chat.focus)) {
        panel('chat')
        return
      }
      const last = guide.turns.findLast(matches)
      if (last && !drafts.has(draftKey(book.id, { focus: current.focus }))) return ask(origin(last), last.id)
    }
    ask(current.focus)
  }
  const toggleChat = () => (side === 'chat' ? panel(undefined) : askCurrent(true))
  useCommand((cmd) => {
    if (!reading || document.querySelector('dialog[open]')) return
    if (cmd === 'plus' || cmd === 'minus') zoom((v) => clamp(v + (cmd === 'plus' ? 1 : -1), 12, 48))
    if (cmd === 'chat') toggleChat()
    if (cmd === 'notes') panel(side === 'notes' ? undefined : 'notes')
    if (cmd === 'contents')
      document.querySelector<HTMLButtonElement>('.gp-foot button[aria-expanded]')?.click()
    if (cmd === 'askSelection')
      document.querySelector<HTMLButtonElement>('.gp-pick button:last-child')?.click()
  })
  const go = (f: GuideFocus) => {
    const target = guide?.chapters.find((c) => c.source.id === f.chapter)?.rounds
    if (!target?.length) {
      fail('本章还没有生成。')
      return
    }
    move({ chapter: f.chapter, round: f.round, offset: 0, seq: Date.now(), key: f.key, text: f.text })
    if (window.innerWidth <= 980) panel(undefined)
  }
  const resume = (t: GuideTurn) => ask(origin(t), t.id)
  const post = () => {
    if (!chat || sending || state?.asking || !draft.trim()) return
    if (!modelReady(config)) {
      fail(config.deep?.message || '正在读取翻译模型，请稍后重试或从拆书方案切换模型。')
      return
    }
    send(true)
    void run({ type: 'ask', ...chat, question: draft, choice: choiceFor(config) }).finally(() => send(false))
  }
  const busy = !!(pending || state?.stage)
  const working = writingBatches(state)
  const resumeCount =
    saved && stream.saved && saved.overview && !saved.preparing
      ? selectedGuideChapters(saved).filter((c) => !c.rounds && c.plan?.weight && c.plan.budget).length
      : 0
  const canResume = modelReady(config, saved?.choice)
  const resumeHint = canResume
    ? engineName(config) + ' · 继续 ' + resumeCount + ' 章会使用模型额度'
    : config.deep
      ? '请在拆书方案中核对翻译模型'
      : '正在读取翻译模型…'
  const resumeWriting = () => {
    if (!resumeCount || !saved?.overview || busy || expanding || !canResume) return
    const selected = new Set(selectedGuideChapters(saved))
    const weights = saved.chapters.map((c) => (selected.has(c) ? (c.plan?.weight ?? 0) : 0))
    const total = saved.chapters.reduce(
      (sum, c, i) => sum + (c.rounds || !weights[i] ? 0 : (c.plan?.budget ?? 0)),
      0,
    )
    void run({
      type: 'write',
      weights,
      total,
      style: saved.overview.style,
      choice: saved.choice,
      concurrency: config.concurrency ?? 0,
    })
  }
  const prioritize = (index: number) => {
    if (state && canPrioritize(state, index)) void run({ type: 'prioritize', index })
  }
  const openChapter = (index?: number) => {
    openWhenReady.current = false
    const chapter = index === undefined ? undefined : guide?.chapters[index]
    const first = chapter?.rounds?.[0]
    if (index !== undefined && chapter && first) {
      const p = { chapter: chapter.source.id, round: first.id, offset: 0 }
      record(p)
      move({ ...p, seq: Date.now() })
      // Existing readers schedule a priority on a chapter change in GuidePages.
      if (!reading) prioritize(index)
    }
    plan(false)
  }
  const firstPartial = stream.first >= 0 ? saved?.chapters[stream.first] : undefined
  const fastRead = firstPartial && (
    <button
      className="gp-text-btn gp-fast-read"
      aria-label={'从' + firstPartial.source.title + '开始阅读'}
      title={'从' + firstPartial.source.title + '开始阅读'}
      onClick={() => openChapter(stream.first)}
    >
      {qty(stream.rounds)} 节可读 <ArrowRight />
    </button>
  )
  const notice = issue || state?.fileError || (!state?.stage && state?.message)
  const [hidden, hide] = useState('')
  useEffect(() => {
    hide('')
  }, [notice])
  const showPlan = useCallback(
    (add = false, chapter?: string) => {
      openWhenReady.current = false
      suggest(chapter)
      choose(add)
      extend(false)
      flush()
      move(undefined)
      panel(undefined)
      plan(true)
    },
    [flush],
  )
  const next = reading && guide && !stream.saved && !expanding ? nextGuideChapter(guide.chapters) : undefined
  const addNext = !!next && guide?.selection && !guide.selection.includes(next.source.id)
  const runAtEnd = useRef(run)
  runAtEnd.current = run
  const end = useMemo(() => {
    if (!next || !guide) return
    const index = guide.chapters.indexOf(next)
    const active = state?.active.includes(index)
    const queued = state?.progress?.queued?.includes(index)
    const saved = guide.choice
    const choice = choiceFor(config)
    const ready =
      !!guide.overview &&
      !guide.preparing &&
      !addNext &&
      !!next.plan?.weight &&
      !planDraft.current &&
      modelReady(config) &&
      saved.provider === choice.provider &&
      saved.model === choice.model &&
      saved.effort === choice.effort
    const selected = new Set(guide.selection ?? guide.chapters.map((c) => c.source.id))
    const weights = guide.chapters.map((c) => (selected.has(c.source.id) ? (c.plan?.weight ?? 0) : 0))
    const total = guide.chapters.reduce(
      (n, c, i) => n + (c.rounds || !weights[i] ? 0 : (c.plan?.budget ?? 0)),
      0,
    )
    const budget = ready && total > 0 && total <= 10_000_000 ? (next.plan?.budget ?? 0) : 0
    const write = () => {
      if (!guide.overview || !budget || busy) return
      void runAtEnd.current({
        type: 'write',
        only: next.source.id,
        depth: next.plan?.depth ?? 20,
        style: guide.overview.style,
        choice,
        total,
        weights,
        concurrency: config.concurrency ?? 0,
      })
    }
    return (
      <div className={'gp-continue' + (budget && !busy ? ' gp-confirmed' : '')}>
        {!!budget && !busy && (
          <small id="gp-next-cost">
            下一章 · {engineName(config)} · 约 {qty(budget)} 字 · 写作和审校会使用模型额度
          </small>
        )}
        <div>
          {(!budget || busy) && <small>{addNext ? '接着读' : '下一章'}</small>}
          <strong>{next.source.title}</strong>
          {busy && (
            <small>
              {active
                ? '正在生成，完成后可接着读'
                : queued
                  ? '已排队，完成后可接着读'
                  : '当前任务结束后可继续'}
            </small>
          )}
        </div>
        {!busy && (
          <div className="gp-continue-actions">
            {!!budget && (
              <button className="primary" aria-describedby="gp-next-cost" onClick={write}>
                生成下一章
              </button>
            )}
            <button
              className={budget ? 'guide-link' : 'secondary'}
              onClick={() => (addNext ? showPlan(true, next.source.id) : showPlan())}
            >
              {!budget && <BookOpenText />}
              {addNext ? '添加这一章' : '查看拆书方案'}
            </button>
          </div>
        )}
      </div>
    )
  }, [next, guide, addNext, busy, state?.active, state?.progress, config, showPlan])
  return (
    <div className="guide-room">
      <div className="guide-header row">
        <button
          className="go-home row"
          onClick={() => {
            flush()
            close()
          }}
        >
          <ChevronLeft />
          书架
        </button>
        <div className="guide-switch row">
          <button
            onClick={() => {
              flush()
              original()
            }}
          >
            原书
          </button>
          <button aria-pressed="true" onClick={() => openChapter()}>
            Agent 版
          </button>
        </div>
        <div className="ellip guide-title">{book.title}</div>
        {reading && (
          <>
            {busy || expanding ? (
              <button
                className="guide-link guide-live row"
                aria-label={busy ? '暂停生成' : '暂停展开'}
                title={busy ? (expanding ? '暂停生成与展开' : '暂停生成') : '暂停展开'}
                onClick={() => void run({ type: 'pause' })}
              >
                <Pause />
                <span className="guide-pause-label">{busy ? '暂停' : '暂停展开'}</span>
                <GuideRunning progress={state?.progress} />
              </button>
            ) : resumeCount ? (
              <button
                className="guide-link row guide-resume"
                title={resumeHint}
                aria-label="继续生成"
                disabled={!canResume || !!expanding}
                onClick={resumeWriting}
              >
                <Play /> 继续生成
              </button>
            ) : null}
            {!busy &&
              !stream.saved &&
              !expanding &&
              guide &&
              guide.selection &&
              guide.selection.length < guide.chapters.length && (
                <button
                  className="guide-link row guide-add"
                  aria-label="添加章节"
                  title="添加章节"
                  onClick={() => showPlan(true)}
                >
                  <BookOpenText />
                  <span>添加章节</span>
                </button>
              )}
            <button
              className="guide-link row"
              title="拆书方案"
              aria-label="拆书方案"
              onClick={() => showPlan()}
            >
              <PanelsTopLeft />
              <span>拆书方案</span>
            </button>
            <div className="guide-font row">
              <Icon name="缩小字号" onClick={() => zoom(clamp(size - 1, 12, 48))}>
                <AArrowDown />
              </Icon>
              <Icon name="放大字号" onClick={() => zoom(clamp(size + 1, 12, 48))}>
                <AArrowUp />
              </Icon>
            </div>
          </>
        )}
        {guide && (
          <Icon
            name="在访达中查看本书资料"
            onClick={() => void api.revealGuide(book.id).catch((e) => fail(errText(e)))}
          >
            <FolderOpen />
          </Icon>
        )}
        {reading && (
          <>
            <button
              className="guide-link row"
              aria-label="阅读笔记"
              aria-pressed={side === 'notes'}
              onClick={() => panel(side === 'notes' ? undefined : 'notes')}
            >
              <NotebookPen />
              笔记
              <span
                className="guide-note-count"
                aria-hidden={!notesCount}
                style={{ visibility: notesCount ? undefined : 'hidden' }}
              >
                {notesCount}
              </span>
            </button>
            <button
              className="guide-link row"
              aria-label="提问"
              aria-pressed={side === 'chat'}
              onClick={toggleChat}
            >
              <MessageCircle />
              提问
            </button>
          </>
        )}
        {!reading && !!ready && !busy && (
          <button className="secondary" onClick={() => openChapter()}>
            <BookOpenText />
            继续阅读
          </button>
        )}
      </div>
      {!!state && !!(sources || guide?.overview) && !!notice && notice !== hidden && (
        <div className="guide-warning row" role="status">
          <span>{notice}</span>
          {state?.fileError && <button onClick={() => void run({ type: 'sync' })}>重新同步</button>}
          <Icon
            name="关闭提示"
            onClick={() => {
              hide(notice)
              fail('')
            }}
          >
            <X />
          </Icon>
        </div>
      )}
      {!state || (!sources && !guide?.overview) ? (
        <div className="guide-center">
          {issue || book.problem ? (
            <>
              <p>{issue || book.problem}</p>
              <button
                className="outline"
                onClick={() => {
                  fail('')
                  reload((n) => n + 1)
                }}
              >
                重试
              </button>
            </>
          ) : (
            <Loading text={indexed ? '正在整理章节…' : '正在索引原书…'} />
          )}
        </div>
      ) : reading && guide ? (
        <div className="guide-body">
          <GuidePages
            guide={{ ...guide, position: pos.current ?? guide.position ?? firstReadable(guide) }}
            busy={busy}
            lockPlan={stream.saved}
            active={state.active}
            additions={additions}
            expanding={expanding}
            onExpand={
              (!busy || working) && !saved?.preparing ? (index, round) => deepen({ index, round }) : undefined
            }
            onPriority={working ? prioritize : undefined}
            onPlan={() => showPlan()}
            fastRead={fastRead}
            stream={
              (stream.saved || working) && (
                <div className="gp-stream-status">
                  <div className="row spread">
                    <strong>{working ? '后台生成中' : '生成未完成'}</strong>
                    <button className="gp-text-btn" onClick={() => showPlan()}>
                      查看进度
                    </button>
                  </div>
                  <StreamMeter
                    info={stream}
                    progress={working ? state.progress : undefined}
                    action={fastRead}
                  />
                  {!busy && !!resumeCount && <small>{resumeHint}</small>}
                </div>
              )
            }
            jump={jump}
            prefs={pref}
            compact={!!side}
            progress={state.progress}
            onContents={() => {
              if (window.innerWidth <= 980) panel(undefined)
            }}
            end={end}
            fontSize={size}
            sections={volume.sections}
            onReading={g.agent.liveReading === false ? undefined : publishReading}
            onPosition={record}
            onMark={mark}
            onAsk={ask}
            onSource={source}
            onDepth={adjust}
          />
          {side && (
            <button className="guide-side-shade" aria-label="返回讲解" onClick={closePanel} tabIndex={-1} />
          )}
          {side && (
            <GuideSide
              initial={returned}
              restored={() => arrive(undefined)}
              notify={g.toast}
              engine={engineName(config)}
              g={guide}
              notes={side === 'notes'}
              close={closePanel}
              focus={chat?.focus ?? guideLeaves(guide.chapters)[0].focus}
              parent={chat?.parent}
              draft={draft}
              setDraft={editDraft}
              resume={resume}
              send={post}
              stop={() => void run({ type: 'stopAnswer' })}
              pending={sending || !!state.asking}
              reset={() => askCurrent()}
              mark={mark}
              go={go}
              source={source}
              chat={ask}
            />
          )}
        </div>
      ) : (
        <GuidePlanPage
          draft={planDraft}
          key={guide?.preparing ? 'preparing' : guide?.overview ? 'plan' : 'initial'}
          choosing={choosing}
          suggestion={suggestion}
          choose={choose}
          extending={extending}
          title={book.title}
          author={book.author}
          sources={sources ?? []}
          state={expanding && !state.expanding ? { ...state, expanding } : state}
          config={config}
          configure={configure}
          send={(cmd) => void run(cmd)}
          pending={pending}
          read={openChapter}
          adjust={adjust}
        />
      )}
      {extendTarget && expandChapter && (
        <Modal title={'深入展开' + (extendTarget.round ? '本节' : '本章')} close={() => deepen(undefined)}>
          <div className="guide-expand">
            <h3>{expandChapter.source.title}</h3>
            <p>
              {extendTarget.round
                ? expandItems[0]?.title
                : '待展开 ' + expandItems.length + ' 节，已展开的小节将跳过。'}
            </p>
            <p>新讲解会附在对应小节后，原讲解、标记与问答都会保留。</p>
            <p className="muted">{engineName(config)} 将收到相关原文和讲解，写作与审校会使用模型额度。</p>
            {!modelReady(config) && <p className="warn">{config.deep?.message || '正在读取模型设置。'}</p>}
          </div>
          <div className="actions">
            <button className="subtle" onClick={() => deepen(undefined)}>
              取消
            </button>
            <button
              className="primary"
              disabled={!modelReady(config) || !!expanding || !expandItems.length || (busy && !working)}
              onClick={() => {
                const { index, round } = extendTarget
                deepen(undefined)
                void run({ type: 'expand', index, ...(round ? { round } : {}), choice: choiceFor(config) })
              }}
            >
              确认展开
            </button>
          </div>
        </Modal>
      )}
      {selected && depth !== undefined && (
        <Modal title="调整本章详略" close={() => tune(undefined)}>
          <div className="guide-depth">
            <h3>{selected.source.title}</h3>
            <p className="muted">
              原文 {qty(selected.source.chars)} 字　当前目标 {qty(selected.plan?.budget ?? 0)} 字 ·
              重新发送本章及方案
            </p>
            <label>
              本章目标字数
              <input
                type="number"
                min={1}
                max={10000000}
                value={budget}
                onChange={(e) => amount(e.target.value)}
              />
            </label>
            <div className="row guide-ratios">
              {[10, 20, 35, 50].map((p) => (
                <button
                  key={p}
                  aria-pressed={Number(budget) === Math.max(1, Math.round((selected.source.chars * p) / 100))}
                  onClick={() => amount(String(Math.max(1, Math.round((selected.source.chars * p) / 100))))}
                >
                  {p}%
                </button>
              ))}
            </div>
            <GuideModel agent={config} set={configure} />
          </div>
          <div className="guide-depth-footer">
            <p>审校通过后替换讲解，保留标记和问答。</p>
            <div className="actions">
              <button className="subtle" onClick={() => tune(undefined)}>
                取消
              </button>
              <button
                className="primary"
                disabled={
                  busy ||
                  !modelReady(config) ||
                  !Number.isInteger(+budget) ||
                  +budget <= 0 ||
                  +budget > 10000000
                }
                onClick={() => {
                  tune(undefined)
                  void run({
                    type: 'rewrite',
                    index: depth,
                    budget: +budget,
                    choice: choiceFor(config),
                    concurrency: config.concurrency ?? 0,
                  })
                }}
              >
                重写本章
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
