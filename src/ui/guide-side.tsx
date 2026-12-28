import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  BookmarkCheck,
  ChevronRight,
  Download,
  MessagesSquare,
  Search,
  Square,
  X,
} from 'lucide-react'
import type { Guide, GuideFocus, GuideTurn } from '../core/guide'
import { errText, type Passage } from '../core/types'
import { guideNotes, guideThread } from '../core/guide-context'
import { Answer } from './answer'
import { api, Icon } from './components'
import { guideEvidence, guideNotesView, type NoteFilter, type NoteThread } from './guide-notes'
import './guide-notes.css'

export function origin(f: GuideFocus): GuideFocus {
  const { chapter, round, key, title, text, refs } = f
  return { chapter, round, key, title, text, refs }
}
export type SidePlace = {
  filter: string
  kind: NoteFilter
  top: number
  evidence: Set<string>
  replies: Set<string>
  expanded: Set<string>
  choices: Set<string>
}
type Props = {
  initial?: SidePlace
  restored?: () => void
  g: Guide
  engine: string
  notify: (msg: string) => void
  notes: boolean
  close: () => void
  focus: GuideFocus
  parent?: string
  draft: string
  setDraft: (s: string) => void
  resume: (f: GuideTurn) => void
  send: () => void
  stop: () => void
  pending: boolean
  reset: () => void
  mark: (f: GuideFocus) => void
  go: (f: GuideFocus) => void
  source: (p: Passage, place?: SidePlace) => void
  chat: (f: GuideFocus) => void
}
type SourceProps = { t: GuideTurn; source: Props['source']; initial?: SidePlace }

function Sources({ t, source, initial }: SourceProps) {
  const saved = useRef(initial).current
  const [open, show] = useState(() => saved?.evidence.has(t.id) ?? false)
  const disclosure = (part: string) => {
    const key = JSON.stringify([t.id, part])
    return { 'data-place': key, open: saved?.evidence.has(key) ?? false }
  }
  const evidence = useMemo(() => (open ? guideEvidence(t) : undefined), [open, t])
  const links = (items: ReturnType<typeof guideEvidence>['cited']) =>
    items.map(({ passage, n }) => (
      <button key={n} onClick={() => source(passage)}>
        <b>
          [{n}] {passage.title} <ArrowUpRight />
        </b>
        {passage.text}
      </button>
    ))
  return (
    <details
      className="guide-evidence"
      data-turn={t.id}
      data-place={t.id}
      open={open}
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary>原文引用与检索材料</summary>
      {evidence && (
        <>
          {evidence.cited.length ? (
            <>
              <strong>回答引用 · {evidence.cited.length} 处原文</strong>
              {links(evidence.cited)}
            </>
          ) : (
            <p>这条回答没有标注可定位的原文编号。</p>
          )}
          {!!evidence.retrieved.length && (
            <details {...disclosure('retrieved')}>
              <summary>
                {evidence.cited.length ? '其余检索材料' : '检索材料'} · {evidence.retrieved.length} 处
              </summary>
              {links(evidence.retrieved)}
            </details>
          )}
          <details {...disclosure('explanation')}>
            <summary>当时的讲解</summary>
            <p>{t.text}</p>
          </details>
          <details {...disclosure('context')}>
            <summary>完整提问材料</summary>
            <p>{t.context}</p>
          </details>
        </>
      )}
    </details>
  )
}

type NoteTurn = NoteThread['turns'][number]
const turnName = ({ depth, branch }: NoteTurn) =>
  !depth ? '首问' : branch ? '分支 ' + branch : '追问 ' + depth

function NoteAnswer({
  item,
  source,
  choose,
  initial,
}: {
  initial?: SidePlace
  item: NoteTurn
  source: Props['source']
  choose: (id: string) => void
}) {
  const { turn, depth, matched, answerMatch } = item
  const [open, toggle] = useState(!depth || (initial ? initial.replies.has(turn.id) : matched))
  const [expanded, expand] = useState(initial ? initial.expanded.has(turn.id) : answerMatch)
  const long = turn.answer.length > 150 || turn.answer.split('\n').length > 5
  return (
    <div className={depth ? 'gn-follow' : 'gn-root'} data-note-turn={turn.id}>
      {depth ? (
        <button
          className="gn-follow-question"
          aria-expanded={open}
          onClick={() => {
            if (!open) choose(turn.id)
            toggle(!open)
          }}
        >
          <span>
            <ChevronRight />
            {turnName(item)}
          </span>
          <b>{turn.question}</b>
        </button>
      ) : (
        <h4>{turn.question}</h4>
      )}
      {open && (
        <>
          <div className={long && !expanded ? 'gn-short' : undefined} onFocusCapture={() => expand(true)}>
            <Answer turn={turn} locate={source} saved />
          </div>
          {long && (
            <button
              className="guide-link gn-expand"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? '收起回答' : '展开完整回答'}
            </button>
          )}
          <Sources t={turn} source={source} initial={initial} />
        </>
      )}
    </div>
  )
}

function Thread({
  thread,
  source,
  resume,
  initial,
}: Pick<Props, 'source' | 'resume' | 'initial'> & { thread: NoteThread }) {
  const { target, turns, canResume } = thread
  const [chosen, choose] = useState(
    () => turns.find((t) => initial?.choices.has(t.turn.id))?.turn.id ?? target.id,
  )
  const current = turns.find((t) => t.turn.id === chosen)?.turn ?? target
  return (
    <>
      {turns.map((item) => (
        <NoteAnswer
          key={item.turn.id + ':' + item.matched + ':' + item.answerMatch}
          item={item}
          initial={initial}
          source={source}
          choose={choose}
        />
      ))}
      {canResume ? (
        <div className="gn-resume row">
          {turns.length > 1 && <span className="muted">从</span>}
          {turns.length > 1 && (
            <select
              aria-label="继续位置"
              title={'接着问 · ' + current.question}
              value={current.id}
              onChange={(e) => choose(e.target.value)}
            >
              {turns.map((item) => (
                <option key={item.turn.id} value={item.turn.id}>
                  {turnName(item)} · {item.turn.question.slice(0, 60)}
                </option>
              ))}
            </select>
          )}
          <button className="guide-link row" onClick={() => resume(current)}>
            <MessagesSquare />
            继续这条对谈
          </button>
        </div>
      ) : (
        <small className="muted">早期对谈记录不完整，已保留现有问答。</small>
      )}
    </>
  )
}

const categories = { all: '全部', marks: '标记', threads: '问答' } as const
export function GuideSide({
  g,
  engine,
  notify,
  notes,
  close,
  focus,
  parent,
  draft,
  setDraft,
  resume,
  send,
  stop,
  pending,
  reset,
  mark,
  go,
  initial,
  restored,
  source: openSource,
  chat,
}: Props) {
  const chain = !notes && parent && g.turns.some((t) => t.id === parent) ? guideThread(g, parent) : []
  const [filter, search] = useState(initial?.filter ?? '')
  const box = useRef<HTMLTextAreaElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  const [kind, select] = useState<NoteFilter>(initial?.kind ?? 'all')
  const view = useMemo(() => (notes ? guideNotesView(g, kind, filter) : null), [g, kind, filter, notes])
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const source = (p: Passage) => {
    const root = list.current
    if (!root) return openSource(p)
    const turns = (type: string) =>
      new Set(
        Array.from(
          root.querySelectorAll(type + '[aria-expanded=true]'),
          (el) => el.closest<HTMLElement>('[data-note-turn]')?.dataset.noteTurn || '',
        ),
      )
    openSource(p, {
      filter,
      kind,
      top: root.scrollTop,
      evidence: new Set(
        Array.from(
          root.querySelectorAll<HTMLDetailsElement>('details[data-place][open]'),
          (el) => el.dataset.place || '',
        ),
      ),
      replies: turns('.gn-follow-question'),
      expanded: turns('.gn-expand'),
      choices: new Set(
        Array.from(root.querySelectorAll<HTMLSelectElement>('.gn-resume select'), (el) => el.value),
      ),
    })
  }
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [filter, kind])
  useEffect(() => {
    if (notes) return
    tail.current?.scrollIntoView?.({ block: 'end' })
    if (!pending) box.current?.focus()
  }, [notes, focus.key, parent, pending])
  useEffect(() => {
    const box = list.current
    if (!box || !initial) return
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (box.isConnected) {
          box.scrollTop = initial.top
          restored?.()
        }
      }),
    )
    return () => cancelAnimationFrame(frame)
  }, [initial])
  const chapter = g.chapters.find((c) => c.source.id === focus.chapter)
  return (
    <aside className="guide-side" aria-label={notes ? '笔记侧栏' : '对谈侧栏'}>
      <header className="row spread">
        <h2>{notes ? '阅读笔记' : '对谈'}</h2>
        <div className="row">
          {notes ? (
            <Icon
              name="导出阅读笔记"
              disabled={!g.turns.length && !g.marks.length}
              onClick={() =>
                void api
                  .exportMd(g.title + ' · Agent 版', guideNotes(g))
                  .then((saved) => {
                    if (saved) notify('已导出阅读笔记')
                  })
                  .catch((e) => notify('导出失败。' + errText(e)))
              }
            >
              <Download />
            </Icon>
          ) : (
            <button
              className="guide-link"
              aria-label="另问当前小节"
              title="在当前小节开始新问题，已发问答保留在笔记中"
              disabled={pending}
              onClick={reset}
            >
              新问本节
            </button>
          )}
          <Icon name="关闭侧栏" onClick={close}>
            <X />
          </Icon>
        </div>
      </header>
      {view ? (
        <>
          <div className="guide-note-filter">
            <div className="gn-categories" role="group" aria-label="笔记类型">
              {(Object.keys(categories) as NoteFilter[]).map((id) => (
                <button
                  key={id}
                  aria-label={categories[id]}
                  aria-pressed={kind === id}
                  onClick={() => select(id)}
                >
                  {id === 'marks'
                    ? g.marks.length + ' 条标记'
                    : id === 'threads'
                      ? view.threads + ' 组对谈，' + g.turns.length + ' 条问答'
                      : '全部'}
                </button>
              ))}
            </div>
            <div className="gn-search row">
              <Search />
              <input
                aria-label="搜索阅读笔记"
                ref={input}
                placeholder="搜索章节、标记或问答"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              {!!filter && (
                <Icon
                  name="清除搜索"
                  onClick={() => {
                    search('')
                    input.current?.focus()
                  }}
                >
                  <X />
                </Icon>
              )}
            </div>
          </div>
          <div className="guide-side-scroll guide-notes" ref={list}>
            {!view.groups.length && (
              <div role="status" className="gn-empty">
                <strong>
                  {filter.trim()
                    ? '没有匹配的笔记'
                    : kind === 'marks'
                      ? '还没有标记'
                      : kind === 'threads'
                        ? '还没有问答'
                        : '还没有阅读笔记'}
                </strong>
                {filter.trim() ? (
                  <p>
                    {kind === 'all'
                      ? '试试简短的关键词，或清除搜索。'
                      : '试试在全部笔记中查找，或换个关键词。'}
                  </p>
                ) : (
                  <>
                    {kind !== 'threads' && (
                      <p>
                        <BookmarkCheck />
                        标记讲解段落或选中的文字，就能在这里回看。
                      </p>
                    )}
                    {kind !== 'marks' && (
                      <p>
                        <MessagesSquare />
                        向小节提问，回答和后续追问会一起保存在这里。
                      </p>
                    )}
                    {kind !== 'marks' && (
                      <button className="secondary" onClick={reset} disabled={pending}>
                        问本节
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {view.groups.map(({ chapter, rows }) => (
              <section key={chapter.id}>
                <h3>{chapter.title}</h3>
                {rows.map((row) => {
                  const t = row.entry
                  return (
                    <article
                      key={row.kind === 'thread' ? 'q:' + row.entry.id : 'm:' + t.key + ':' + t.created}
                    >
                      <button
                        className="guide-link row gn-location"
                        onClick={() => go(t)}
                        title={'回到讲解 · ' + t.title}
                      >
                        {row.kind === 'thread' ? <MessagesSquare /> : <BookmarkCheck />}
                        <span className="ellip">{t.title}</span>
                        <ChevronRight />
                      </button>
                      {row.kind === 'thread' ? (
                        <Thread
                          key={JSON.stringify([filter, row.target.id])}
                          initial={initial}
                          thread={row}
                          source={source}
                          resume={resume}
                        />
                      ) : (
                        <>
                          <p className="guide-quote">{t.text}</p>
                          <div className="row spread gn-mark-actions">
                            <button className="guide-link" onClick={() => chat(origin(t))}>
                              就此提问
                            </button>
                            <button className="guide-link row" onClick={() => mark(origin(t))}>
                              <BookmarkCheck />
                              取消标记
                            </button>
                          </div>
                        </>
                      )}
                    </article>
                  )
                })}
              </section>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="guide-question-origin">
            <button className="guide-link ellip" onClick={() => go(focus)}>
              {chapter?.source.title}
            </button>
            <h3>{focus.title}</h3>
            <details>
              <summary>正在讨论的文字</summary>
              <p className="guide-quote">{focus.text}</p>
            </details>
          </div>
          <div className="guide-side-scroll" ref={list}>
            {!chain.length && !pending && (
              <p className="muted">直接问就好。页边会从这里出发，按需查找原文与相关章节。</p>
            )}
            {chain.map((t) => (
              <article key={t.id}>
                <div className="guide-q">{t.question}</div>
                <Answer turn={t} locate={source} />
                <Sources t={t} source={source} initial={initial} />
              </article>
            ))}
            {pending && (
              <>
                <div className="guide-q">{draft}</div>
                <p className="muted">正在对照原文…</p>
              </>
            )}
            <div ref={tail} />
          </div>
          <div className="guide-ask-box">
            <textarea
              aria-label="向本节提问"
              ref={box}
              value={pending ? '' : draft}
              maxLength={6000}
              disabled={pending}
              placeholder={pending ? '' : parent ? '接着问…' : '问点什么…'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (!pending && draft.trim()) send()
                }
              }}
            />
            <div className="row spread">
              <small>{engine} · 问答自动记入本书笔记</small>
              {pending ? (
                <Icon name="停止回答" onClick={stop}>
                  <Square />
                </Icon>
              ) : (
                <Icon name="发送提问" disabled={!draft.trim()} onClick={send}>
                  <ArrowUp />
                </Icon>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  )
}
