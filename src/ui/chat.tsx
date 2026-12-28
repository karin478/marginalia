import { useEffect, useLayoutEffect, useState, useRef, useMemo, useSyncExternalStore } from 'react'
import {
  Reply,
  Clock3,
  Download,
  ArrowUp,
  BookOpenText,
  MapPin,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  History,
  MessagesSquare,
  NotebookPen,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  X,
  Quote,
  Settings2,
  BookMarked,
  Search,
  ScanText,
} from 'lucide-react'
import { sharedThreads, locateTurn, discussionPoint } from '../core/work'
import { pageAt } from '../core/editions'
import { discussionsBySection, questionAnchor, type Discussion } from '../core/discussions'
import type { Prepared } from '../core/requests'
import { conversations, writeClipboard, api, Icon, Modal, date, useLive, type Global } from './components'
import type { Volume } from './volume'
import type {
  Book,
  Chapter,
  Mark,
  BookMode,
  Passage,
  Provider,
  Scope,
  Thread,
  Turn,
  QuotedReply,
  ReadingView,
} from '../core/types'
import { uid, providerName, scopeLabel, modeLabel, modeHelp, bookMode, selectProvider } from '../core/types'
import { noteSources } from '../core/annotations'
import { wordQuestion } from '../core/vocabulary'
import { notePassage } from '../core/notebook'
import { studySelection } from '../core/study'
import { discoveryWindow } from '../core/discovery'
import {
  appendPins,
  pinProblem,
  followPins,
  findEvidence,
  makePrompt,
  matchingHistory,
  contextRole,
  locationLabel,
  viewLabel,
  viewRange,
  materialScope,
} from '../core/reading'
import { StudyWorkbench } from './study'
import { QuestionForms } from './question-forms'
import { Discovery } from './discovery'
import { ConversationExport } from './conversation-export'
import { Answer } from './answer'
import { ModelFields } from './model-fields'
import { requestDefaults, displayModel, levelNames } from '../core/models'
export type AskSignal = {
  reply?: QuotedReply
  pins?: Passage[]
  scope?: Scope
  question?: string
  append?: boolean
  chapter?: Chapter
}
type Props = {
  inquiryOpen?: boolean
  initial?: import('./volume').Destination
  v?: Volume
  book: Pick<Book, 'id' | 'title' | 'indexed' | 'count'>
  visible: boolean
  section: number
  offset: number
  edge: () => number
  capture: () => ReadingView | undefined
  view?: ReadingView
  marks: Mark[]
  g: Global
  compare?: (p: Passage[]) => void
  signal?: AskSignal
  locate: (r: Passage) => void
  save: (t: Turn) => void
  appendNote: (t: Turn) => void
  journal?: string
  revision: number
  ocr: () => void
}
const quick = [
  ['解释这段', '用自己的话解释这段文字，举一个例子，标明例子是否出自原书。'],
  ['翻译', '翻译选中的文字。英文译为中文，中文译为英文，保留关键术语。'],
  ['梳理本章', '梳理本章脉络，按顺序列出关键线索和它们的联系。'],
  ['换个角度', '这段论述有什么隐含前提？请提出一个有力的反例，明确标出推断。'],
  ['全书导读', '从全书抽样材料出发，给我一份简短的导读，列出三个值得带着读的问题。'],
]
function sourceLabel(r: Passage) {
  return (r.sourceTitle ? '《' + r.sourceTitle + '》 · ' : '') + r.title
}
function SectionDiscussions({
  items,
  title,
  take,
  close,
}: {
  items: Discussion[]
  title: string
  take: (item: Discussion) => void
  close: () => void
}) {
  const [query, search] = useState('')
  const q = query.trim().toLowerCase()
  const results = items.filter(
    ({ entry, ref }) =>
      !q || [entry.question, entry.answer, ref.text, ref.note ?? ''].some((s) => s.toLowerCase().includes(q)),
  )
  return (
    <Modal title={title} close={close} wide>
      <div className="search row">
        <Search />
        <input
          data-focus="1"
          placeholder="搜索本节的问题、回答或原文"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <p className="hint">点一条记录，回到当时提问或引用的位置。</p>
      <div className="here-list">
        {!results.length && <div className="muted">这一节没有匹配的对谈。</div>}
        {results.map((item) => {
          const { entry, ref } = item
          return (
            <button key={item.thread + '-' + item.turn} className="here-result" onClick={() => take(item)}>
              <div className="row spread">
                <b>{entry.question}</b>
                <small>
                  {providerName[entry.provider]} · {date(entry.created)}
                </small>
              </div>
              {entry.view && (
                <div className="history-position row">
                  <MapPin />
                  {entry.view.section === ref.section ? '在这里提问' : '引用这里'}
                  <span>提问时 · {viewLabel(entry.view, true)}</span>
                </div>
              )}
              {item.origin === 'passage' && (
                <blockquote>{(ref.text || ref.note || ref.title).slice(0, 170)}</blockquote>
              )}
              <p>{entry.answer.slice(0, 320)}</p>
            </button>
          )
        })}
      </div>
    </Modal>
  )
}
function LibraryPicker({
  book,
  remaining,
  take,
  close,
}: {
  book: Pick<Book, 'id'>
  remaining: number
  take: (p: Passage[]) => void
  close: () => void
}) {
  const [q, search] = useState('')
  const [notebook, useNotes] = useState(false)
  const [results, setResults] = useState<(Passage & { displayTags?: string[] })[]>([])
  const [selected, choose] = useState<Passage[]>([])
  const [waiting, busy] = useState(false)
  const [unavailable, problem] = useState(false)
  const [attempt, retry] = useState(0)
  const code = (r: Passage) => [r.source, r.section, r.start, r.end, r.note].join(':')
  useEffect(() => {
    let active = true
    setResults([])
    problem(false)
    busy(!!q.trim() || notebook)
    if (!q.trim() && !notebook) return
    const find = async () => {
      if (!notebook) return api.excerpts(book.id, q)
      const [books, notes] = await Promise.all([api.list(), api.marks()])
      const titles = new Map(books.filter((b) => !b.archived && b.id !== book.id).map((b) => [b.id, b]))
      const word = q.trim().toLowerCase()
      return notes
        .filter(
          (n) =>
            titles.has(n.book) &&
            n.kind !== 'bookmark' &&
            [n.text, n.title, n.body, ...(n.tags ?? []), titles.get(n.book)?.title ?? '']
              .join(' ')
              .toLowerCase()
              .includes(word),
        )
        .slice(0, 80)
        .map((n) => ({ ...notePassage(n, titles.get(n.book)), displayTags: n.tags }))
    }
    const timer = setTimeout(
      () =>
        void find().then(
          (rows) => {
            if (!active) return
            setResults(rows)
            busy(false)
          },
          () => {
            if (!active) return
            problem(true)
            busy(false)
          },
        ),
      180,
    )
    return () => {
      clearTimeout(timer)
      active = false
    }
  }, [q, notebook, attempt, book.id])
  return (
    <Modal title="引用其他书" close={close} wide>
      <div className="reference-tabs row">
        <button
          aria-pressed={!notebook}
          onClick={() => {
            useNotes(false)
            search('')
          }}
        >
          其他书的正文
        </button>
        <button
          aria-pressed={notebook}
          onClick={() => {
            useNotes(true)
            search('')
          }}
        >
          其他书的笔记
        </button>
      </div>
      <div className="search row">
        <Search />
        <input
          data-focus="1"
          value={q}
          placeholder={notebook ? '搜索其他书的想法或标签' : '搜索其他书的正文'}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <p className="hint">
        {notebook
          ? '加入后会带上所选原文和笔记内容。发送前可预览。'
          : '勾选的原文会和当前选文一起加入输入框。你仍可以移除或预览它们。'}
      </p>
      <div className="cross-results">
        {unavailable && (
          <p role="alert">
            未能读取其他书的{notebook ? '笔记' : '正文'}。{' '}
            <button className="outline" onClick={() => retry((n) => n + 1)}>
              重试检索
            </button>
          </p>
        )}
        {!unavailable && !results.length && (
          <p className="muted">
            {waiting
              ? '正在检索本地书库…'
              : q.trim()
                ? '其他已整理的书里没有找到这个词。'
                : notebook
                  ? '其他书还没有可引用的笔记。'
                  : '输入要比较的概念、人名或原句。'}
          </p>
        )}
        {results.map(({ displayTags, ...r }) => {
          const checked = selected.some((x) => code(x) === code(r))
          return (
            <button
              className="cross-result"
              key={code(r)}
              aria-pressed={checked}
              disabled={selected.length >= remaining && !checked}
              onClick={() => choose(checked ? selected.filter((x) => code(x) !== code(r)) : [...selected, r])}
            >
              <strong>
                {checked ? '✓ ' : ''}
                {sourceLabel(r)}
              </strong>
              <p>{r.text.slice(0, 700)}</p>
              {!!displayTags?.length && (
                <small className="note-labels">{displayTags.map((t) => '#' + t).join('  ')}</small>
              )}
              {r.note && (
                <div className="cross-thought">
                  {r.noteType} · {r.note.slice(0, 800)}
                </div>
              )}
            </button>
          )
        })}
      </div>
      <div className="actions">
        <small>
          已选 {selected.length} / {remaining}
        </small>
        <button className="primary" disabled={!selected.length} onClick={() => take(selected)}>
          加入选文
        </button>
      </div>
    </Modal>
  )
}
function Sources({ refs, locate }: { refs: Passage[]; locate: (r: Passage) => void }) {
  return (
    <details className="sources">
      <summary>
        <BookOpenText />
        查看 {refs.length} 段原文
        <ChevronDown />
      </summary>
      {refs.map((r, i) => (
        <button className="source" key={i} onClick={() => locate(r)}>
          <b>
            [{i + 1}] {sourceLabel(r)}
            {r.ocr ? ' · OCR' : ''}
          </b>
          {r.image && <img src={r.image} alt="发送的书中图片" />}
          <span>
            {r.text}
            {r.note ? ' · ' + r.noteType + ' ' + r.note : ''}
          </span>
        </button>
      ))}
    </details>
  )
}
function matchWarning(t: Turn) {
  if (t.method === 'no-match') return '没有命中问题关键词'
  if (t.method === 'one-match') return t.onlyTerm ? '只命中「' + t.onlyTerm + '」' : '只命中一个检索词'
  return ''
}
function PromptPreview({
  job,
  g,
  close,
  send,
  history,
  find,
  title,
}: {
  job: Prepared & { hold?: boolean }
  g: Global
  close: () => void
  send: (p: Prepared) => void
  history: Turn[]
  find?: () => void
  title: string
}) {
  const [include, choose] = useState(job.turn.refs.map(() => true))
  const [raw, inspect] = useState(!!job.frozen)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0)
  }, [raw])
  const [past, includePast] = useState(true)
  const refs = job.turn.refs.filter((_, i) => include[i])
  const t = job.turn
  const includedHistory = matchingHistory(history, t.scope ?? 'nearby', t.mode ?? 'strict')
  const withHistory =
    !t.web &&
    !t.reply &&
    !job.hold &&
    !job.frozen &&
    includedHistory.length > 0 &&
    !['selection', 'notes', 'read', 'screen'].includes(t.scope ?? '')
  const [saving, isSaving] = useState(false)
  const prompt = job.hold
    ? [
        t.question,
        ...(t.reply ? ['待核对的 ' + providerName[t.reply.provider] + ' 回答 · ' + t.reply.quote] : []),
        ...refs.map(
          (r, i) =>
            '[' +
            (i + 1) +
            '] ' +
            sourceLabel(r) +
            '\n' +
            (r.image ? '附图' : r.text) +
            (r.note ? '\n' + r.noteType + ' · ' + r.note : ''),
        ),
      ].join('\n\n')
    : job.frozen
      ? job.prompt
      : makePrompt({
          title,
          question: t.question,
          view: t.view,
          refs,
          scope: t.scope!,
          history: past ? history : [],
          web: t.web,
          method: t.method,
          reply: t.reply,
          mode: t.mode!,
          instruction: g.agent.instruction,
        })
  return (
    <Modal title={job.hold ? '保存问题和材料' : '将发送给 ' + providerName[t.provider]} close={close} wide>
      <div className="prompt-review" ref={body}>
        {t.web && !job.hold && (
          <div className="review-aside">本次允许联网查证，检索词可能涉及所选材料。不会自动附带对话历史。</div>
        )}
        {!raw && <div className="review-question">{t.question}</div>}
        {job.hold ? (
          <p className="muted">
            存入本机「阅读对谈」，随书库一起备份。保留勾选的材料和主动引用的回答，不会自动发送。
          </p>
        ) : (
          t.laterId && <p className="muted">来自「稍后问」。保存回答后，这个问题会移出待问列表。</p>
        )}
        {matchWarning(t) && (
          <div className="search-caution" role="status">
            <b>{matchWarning(t)}</b>
            <p>
              {t.method === 'no-match'
                ? '下面包含抽样材料，可能漏掉答案。'
                : '其余检索词均未匹配，请先核对材料和问题是否相关。'}
              {find && !job.frozen ? '可以试试书里的原词或换种语言检索。' : ''}
            </p>
            {find && !job.frozen && (
              <button className="outline" onClick={find}>
                <Search />
                改用找原文
              </button>
            )}
          </div>
        )}
        <div className="hint review-info">
          {!raw && (
            <>
              {t.mode === 'free' ? '自由对话 · 不附书稿' : '《' + title + '》'}
              {t.scope ? ' · ' + materialScope({ ...t, refs }) : ''}
            </>
          )}
          {!job.hold && t.view && (
            <div className="position-detail">
              <MapPin size={13} />
              {viewLabel(t.view)}
            </div>
          )}
          {t.method === 'overview' ? '按顺序分散抽样 · ' : t.method === 'ranked' ? '按关键词检索 · ' : ''}
          {t.reply && !job.frozen ? '只附主动引用的回答，不带其他历史对话。 ' : ''}
          {job.rebuilt
            ? '重新整理了原文和上下文，请核对后发送。'
            : job.frozen
              ? '原样发送上次的完整提问，包含当时勾选的材料及可能的历史对话。'
              : ''}
          {!job.hold && (
            <span>
              模型 {displayModel(t.provider, t.model ?? '')}
              {t.effort ? ' · ' + t.effort : ''} ·{' '}
            </span>
          )}
          {refs.length} 段材料 · 共 {prompt.length.toLocaleString()} 个字符
        </div>
        {!raw && (
          <div className="source-options">
            {t.reply && (
              <div className="review-aside">
                <b>待核对的 {providerName[t.reply.provider]} 回答</b>
                {t.reply.quote}
              </div>
            )}
            {!job.hold && !!g.agent.instruction.trim() && (
              <div className="review-aside">
                <b>读者偏好</b>
                {g.agent.instruction.trim()}
              </div>
            )}
            {withHistory && (
              <label className="source-option">
                <input type="checkbox" checked={past} onChange={() => includePast(!past)} />
                <b>最近 {includedHistory.length} 轮对话 · 可在完整发送文本里核对</b>
              </label>
            )}
            {job.turn.refs.map((r, i) => (
              <label className="source-option" key={i}>
                <input
                  type="checkbox"
                  checked={include[i]}
                  onChange={() => choose((arr) => arr.map((x, j) => (i === j ? !x : x)))}
                />
                <div>
                  <b>
                    {include[i] ? '[' + include.slice(0, i + 1).filter(Boolean).length + '] ' : '已排除 · '}
                    {contextRole(job.turn.refs, r) && contextRole(job.turn.refs, r) + ' · '}
                    {!job.hold && ['selection', 'notes', 'read', 'screen'].includes(t.scope ?? '')
                      ? (r.sourceTitle ? '《' + r.sourceTitle + '》 · ' : '') + locationLabel(r)
                      : sourceLabel(r)}
                    {r.ocr ? ' · OCR' : ''}
                    {r.image ? ' · 附图' : ''}
                  </b>
                  {include[i] && (
                    <>
                      {!r.image && r.text && <span>{r.text}</span>}
                      {r.note && (
                        <span className="review-note">
                          {r.noteType || '笔记'} · {r.note}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </label>
            ))}
          </div>
        )}
        {refs
          .filter((r) => r.image)
          .map((r, i) => (
            <figure key={i} className="figure-preview">
              <img src={r.image} alt={sourceLabel(r)} />
              <figcaption>
                {job.hold
                  ? '这张图会保存在本机的待问问题中。'
                  : '只附上这里显示的图。发送后，这张图会和回答一起保存在本机对谈中。'}
              </figcaption>
            </figure>
          ))}
        <pre hidden={!raw} className="preview">
          {prompt}
        </pre>
      </div>
      <div className="actions review-actions">
        {!job.frozen && (
          <button className="subtle" onClick={() => inspect(!raw)}>
            {raw ? '返回材料' : job.hold ? '查看保存内容' : '查看完整发送文本'}
          </button>
        )}
        <button className="secondary" onClick={() => void writeClipboard(prompt, g)}>
          {refs.some((r) => r.image) ? '复制提问文字' : '复制完整提问'}
        </button>
        <button
          className="primary"
          disabled={(!refs.length && t.mode !== 'free') || saving}
          onClick={() => {
            if (job.hold) isSaving(true)
            send({ turn: { ...t, refs }, prompt })
          }}
        >
          {job.hold ? '保存到稍后问' : '确认发送'}
        </button>
      </div>
    </Modal>
  )
}
// Keep unsent questions in this window only. A scope and its sources are
// inseparable: restoring just a question could silently widen the next send.
type Draft = {
  reply?: QuotedReply
  question: string
  scope: Scope
  pins: Passage[]
  chapter?: Chapter
  laterId?: string
}
// Only a request originating in this composer may consume or restore its draft.
// Keep the original pins separate from evidence retrieved to answer the question.
const submitted = new WeakMap<Prepared, Draft>()
const drafts = new Map<string, Draft>()
const draftId = (book: string, thread: string) => book + '/' + thread
export function Chat({
  inquiryOpen,
  compare,
  v,
  initial,
  book,
  visible,
  section,
  offset,
  edge,
  capture,
  view,
  marks,
  g,
  signal,
  locate,
  save,
  journal,
  appendNote,
  revision,
  ocr,
}: Props) {
  const [threads, setThreads] = useState<Thread[]>([])
  const [tid, chooseThread] = useState('')
  const [question, setQ] = useState('')
  const [reply, quoteReply] = useState<QuotedReply>()
  const [pins, setPins] = useState<Passage[]>([])
  const [scope, setScope] = useState<Scope>('nearby')
  const [chapter, range] = useState<Chapter>()
  const [preview, show] = useState<Prepared & { hold?: boolean; draft?: Draft }>()
  const [laterId, attachLater] = useState<string>()
  const [dialog, historyView] = useState(false)
  const [transcript, exportView] = useState(false)
  const [showSection, viewSection] = useState(false)
  const [visit, again] = useState(0)
  const family = v && g.editions.length ? g.editions.map((b) => b.id) : [book.id]
  const familyKey = family.join('|')
  const bySection = useMemo(
    () =>
      discussionsBySection(
        threads,
        v && family.length > 1
          ? (ref, t, owner) => discussionPoint(ref, t, owner, book.id, g.editions, v)
          : undefined,
      ),
    [threads, v, familyKey, book.id, revision],
  )
  const here = bySection.get(section) ?? []
  const place = v?.pdf ? '本页' : '本节'
  const [forms, showForms] = useState(false)
  const [discovery, discover] = useState(false)
  const [picker, pick] = useState(false)
  const [confirm, remove] = useState('')
  const [deleteFailed, reportDelete] = useState('')
  const activeRun = () => family.map((id) => conversations.get(id)).find(Boolean)
  const run = useSyncExternalStore(conversations.subscribe, activeRun)
  const busy = run && !run.error && !run.thread ? run.id : ''
  const threadLocked = !!busy || !!run?.unsaved
  const temporary = busy || run?.unsaved ? run?.turn : undefined
  const [loaded, ready] = useState(false)
  const [historyIssue, reportHistory] = useState(false)
  const [historyAttempt, retryHistory] = useState(0)
  const composer = useLive<Draft>({ question, scope, pins, chapter, reply, laterId })
  const sought = useRef(initial?.turn)
  const retryEntry = useRef(false)
  const [failed, failure] = useState<{ book: string; tid: string; job: Prepared; error: string }>()
  const started = run?.turn.created ?? 0
  const [seconds, elapsed] = useState(0)
  const end = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  const sticky = useRef(true)
  const mounted = useRef(true)
  const thread = threads.find((t) => t.id === tid)
  const turns = thread?.turns ?? []
  const origin = (t: Turn) =>
    t === temporary ? (run?.book ?? book.id) : (t.edition ?? thread?.book ?? book.id)
  const reference = (t: Turn, r: Passage) => locateTurn(r, t, origin(t), g.editions)
  const prefs = g.agent
  const [modelsOpen, showModels] = useState(false)
  const modelButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!modelsOpen || !visible) return
    const dismiss = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        document.querySelector('dialog[open],.instant,.appearance,.dock-type')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      showModels(false)
      modelButton.current?.focus()
    }
    document.addEventListener('keydown', dismiss, true)
    return () => document.removeEventListener('keydown', dismiss, true)
  }, [modelsOpen, visible])
  const free = !v
  const mode = bookMode(prefs.mode)
  const [webMode, setWeb] = useState(false)
  const web = free && webMode
  useLayoutEffect(() => setWeb(false), [book.id, tid, scope, signal, prefs.mode, visible])
  const searchPrefs = selectProvider(prefs, 'claude')
  const recipient = providerName[web ? 'claude' : prefs.provider]
  const modelDetails = [
    (web ? searchPrefs : prefs).model,
    levelNames[requestDefaults(web ? searchPrefs : prefs).effort ?? 'auto'],
  ]
    .filter(Boolean)
    .join(' · ')
  const modelSummary = [recipient, modelDetails].filter(Boolean).join(' · ')
  const composingInWindow = !!inquiryOpen && !busy && !run?.unsaved
  const drafting = !web && visible && loaded && !!question.trim() && !busy
  useEffect(() => {
    if (!drafting) return
    // Only the engine choice crosses IPC while the reader is typing.
    void api.warm({ provider: prefs.provider, ...requestDefaults(prefs) }).catch(() => {})
    return () => {
      void api.warm(null).catch(() => {})
    }
  }, [drafting, prefs.provider, prefs.model, prefs.effort])
  const promptBox = useRef<HTMLDivElement>(null)
  const resume = (id: string) => {
    retryEntry.current = false
    const draft = drafts.get(draftId(book.id, id))
    attachLater(draft?.laterId)
    chooseThread(id)
    setQ(draft?.question ?? '')
    quoteReply(draft?.reply)
    setScope(draft?.scope ?? 'nearby')
    setPins(draft?.pins ?? [])
    range(draft?.chapter)
    return draft
  }
  useLayoutEffect(() => {
    if (!loaded) return
    const edited = question || scope !== 'nearby' || pins.length || chapter || reply || laterId
    if (retryEntry.current && !edited) return
    if (edited) retryEntry.current = false
    const key = draftId(book.id, tid)
    drafts.delete(key)
    if (edited) drafts.set(key, composer.current)
    if (drafts.size > 96) drafts.delete(drafts.keys().next().value!)
    sessionStorage.setItem('thread-' + family[0], tid)
  }, [loaded, question, scope, pins, chapter, reply, laterId, tid, book.id])
  useEffect(() => {
    mounted.current = true
    const recovering = historyAttempt > 0 && loaded
    const missing = new Set<string>()
    let deferredFailed = false,
      stale = false,
      unreadable = false
    void Promise.all([
      Promise.all(
        family.map((id) =>
          api.threads(id).catch(() => {
            unreadable = true
            missing.add(id)
            return []
          }),
        ),
      ).then(sharedThreads),
      (!recovering || retryEntry.current) && initial?.laterId
        ? api.deferred(book.id, initial.laterId).catch(() => {
            deferredFailed = true
            unreadable = true
            return null
          })
        : null,
    ]).then(([list, queued]) => {
      if (stale) return
      reportHistory(unreadable)
      if (recovering) {
        setThreads((prev) => sharedThreads([list, prev.filter((t) => missing.has(t.book))]))
        if (!retryEntry.current || activeRun()) return
      } else setThreads(list)
      // A late initial read or a retry must not replace text the reader has started composing.
      const current = composer.current
      if (
        current.question ||
        current.pins.length ||
        current.reply ||
        current.chapter ||
        current.scope !== 'nearby'
      ) {
        sought.current = undefined
        ready(true)
        return
      }
      const pending = activeRun()
      // Do not open a different thread while the explicitly requested one is unreadable.
      if (
        !pending &&
        (deferredFailed ||
          (initial?.thread &&
            missing.size &&
            !list.some((t) => t.id === initial.thread) &&
            !drafts.has(draftId(book.id, initial.thread))))
      ) {
        retryEntry.current = true
        sought.current = undefined
        // An unavailable entry must never take the independent composer's slot.
        if (!recovering) chooseThread(uid())
        ready(true)
        return
      }
      if (initial?.thread)
        sought.current = list.some((t) => t.id === initial.thread) ? initial.turn : undefined
      const last = pending?.tid ?? initial?.thread ?? sessionStorage.getItem('thread-' + family[0])
      const id =
        pending?.tid ??
        (last !== null &&
        (last === '' || drafts.has(draftId(book.id, last)) || list.some((x) => x.id === last))
          ? last
          : (list[0]?.id ?? ''))
      if (initial?.word && !pending) {
        if (resume('word-' + initial.word.id)) {
          ready(true)
          return
        }
        setQ(wordQuestion(initial.word))
        setPins(noteSources(initial.word))
        setScope('selection')
        ready(true)
        return
      }
      if (queued && !pending) {
        if (resume('saved-' + queued.id)) {
          ready(true)
          return
        }
        setQ(queued.question)
        quoteReply(queued.reply)
        setPins(queued.refs)
        setScope('selection')
        attachLater(queued.id)
        ready(true)
        return
      }
      if (!unreadable && initial?.laterId && !queued) g.toast('这个问题已回答或移除。')
      const draft = resume(id)
      const sent = pending?.book === book.id ? submitted.get(pending.job) : undefined
      if (!draft && sent) {
        setScope(sent.scope)
        setPins(sent.pins)
        range(sent.chapter)
      }
      if (pending && initial?.thread && pending.tid !== initial.thread) {
        sought.current = undefined
        g.toast('有新的回答，可在历史对谈中切换。')
      }
      ready(true)
    })
    return () => {
      stale = true
      mounted.current = false
    }
  }, [book.id, familyKey, historyAttempt])
  useEffect(() => {
    if (!run || !loaded || run.unsaved) return
    if (run.error) {
      const sent = submitted.get(run.job)
      let failedThread = run.tid
      if (run.book !== book.id) {
        // A different edition cannot replay these offsets. Restore the original
        // editor in its own book, without replacing anything composed since.
        if (sent) {
          const previous = drafts.get(draftId(run.book, run.tid))
          if (
            previous &&
            (previous.question ||
              previous.reply ||
              previous.laterId ||
              previous.scope !== sent.scope ||
              previous.chapter !== sent.chapter ||
              previous.pins !== sent.pins)
          )
            failedThread = uid()
          drafts.set(draftId(run.book, failedThread), sent)
        }
      } else if (
        sent &&
        !question &&
        !reply &&
        !laterId &&
        scope === sent.scope &&
        chapter === sent.chapter &&
        (pins === sent.pins || (!pins.length && !sent.pins.length))
      ) {
        setQ(sent.question)
        quoteReply(sent.reply)
        attachLater(sent.laterId)
      } else if (sent) {
        // The editor already holds the next question. Keep both drafts reachable.
        failedThread = uid()
        drafts.set(draftId(run.book, failedThread), sent)
      }
      failure({ book: run.book, tid: failedThread, job: run.job, error: run.error })
    } else if (run.thread) {
      const saved = run.thread
      setThreads((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)])
      chooseThread(saved.id)
    } else return
    conversations.dismiss(run.book, run.id)
  }, [run, loaded])
  useEffect(() => {
    if (!signal || !loaded) return
    if (signal.pins || signal.scope || signal.question) {
      attachLater(undefined)
      if (!signal.append) quoteReply(signal.reply)
    }
    if (signal.pins) {
      const next = signal.append ? appendPins(pins, signal.pins) : signal.pins
      if (!next) {
        g.toast('最多对照 6 段选文。请先移除一些材料。')
        return
      }
      setPins(next)
    }
    if (signal.scope) setScope(signal.scope)
    if (signal.question !== undefined) setQ(signal.question)
    if (signal.chapter || signal.scope) range(signal.chapter)
    failure(undefined)
    requestAnimationFrame(() => text.current?.focus())
  }, [signal, loaded])
  useEffect(() => {
    if (!end.current || !visible) return
    if (sought.current !== undefined && turns.length) {
      const wanted = end.current.querySelectorAll<HTMLElement>('.turn')[sought.current]
      if (wanted) {
        wanted.scrollIntoView({ block: 'start' })
        wanted.classList.add('chosen-turn')
        setTimeout(() => wanted.classList.remove('chosen-turn'), 3000)
      }
      sought.current = undefined
      return
    }
    if (sticky.current) end.current.scrollTop = end.current.scrollHeight
  }, [tid, turns.length, visible, temporary?.answer, failed, visit])
  useEffect(() => {
    if (!busy) return
    elapsed(0)
    const t = setInterval(() => elapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [busy])
  useEffect(() => {
    const el = text.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = Math.min(155, Math.max(42, el.scrollHeight)) + 'px'
    }
  }, [question, visible, composingInWindow])
  const switchProvider = (provider: Provider) => g.setAgent(selectProvider(prefs, provider))
  const warning = !free && pinProblem(pins)
  const prepare = (direct = false): Prepared | undefined => {
    if (warning) {
      g.toast(warning)
      return
    }
    const q = question.trim()
    if (!q) {
      text.current?.focus()
      return
    }
    if (free) {
      const ctx = {
        title: '',
        refs: [],
        question: q,
        history: turns,
        web,
        mode: 'free' as const,
        scope: 'nearby' as const,
      }
      return {
        turn: {
          question: q,
          answer: '',
          refs: [],
          created: Date.now(),
          provider: web ? 'claude' : prefs.provider,
          ...requestDefaults(web ? searchPrefs : prefs),
          mode: 'free',
          web: web || undefined,
        },
        prompt: makePrompt(ctx),
      }
    }
    if (!v) return
    const at = capture() ?? view
    const here = at?.section ?? section
    const shared = prefs.sharePosition === false ? undefined : at
    const boundary = viewRange(at, here, v.sections[here].text)
    if (scope === 'screen' && (!boundary || boundary.to - boundary.from > 12000)) {
      g.toast(!boundary ? '本页正在排版，请稍后重试。' : '本页超过 12,000 个字符，请缩短选文或分段研读。')
      return
    }
    const onDemand =
      direct &&
      scope === 'book' &&
      prefs.provider === 'claude' &&
      !prefs.alwaysPreview &&
      !pins.length &&
      !laterId &&
      !reply &&
      v.sections.some((s) => s.text.trim())
    const { refs, method, onlyTerm } = onDemand
      ? { refs: [], method: undefined, onlyTerm: undefined }
      : findEvidence({
          sections: v.sections,
          section: here,
          view: at,
          offset: scope === 'read' ? (at?.end ?? edge()) : (at?.start ?? offset),
          scope,
          question: q,
          pins,
          notes: marks,
          journal,
          chapter,
        })
    if (!onDemand && !refs.length) {
      g.toast(
        scope === 'notes'
          ? '这本书还没有可用的笔记'
          : scope === 'selection'
            ? '请先选中一段原文'
            : v.pdf
              ? '当前范围没有识别到文字，可以重试或框选图片提问。'
              : '这部分还没有正文，请换个范围。',
      )
      return
    }
    const prompt = makePrompt({
      title: book.title,
      view: shared,
      question: q,
      refs,
      history: turns,
      method,
      reply,
      scope,
      mode,
      instruction: prefs.instruction,
    })
    return {
      turn: {
        question: q,
        view: shared,
        method,
        onlyTerm,
        reply,
        laterId,
        answer: '',
        refs: refs.map((r) =>
          r.source || (r.edition && r.edition !== book.id)
            ? r
            : {
                ...r,
                sourcePage:
                  r.sourcePage ?? (v.pdf ? r.section + 1 : pageAt(v.originalPages, r.section, r.start)),
              },
        ),
        created: Date.now(),
        provider: prefs.provider,
        ...requestDefaults(prefs),
        scope,
        mode,
      },
      prompt,
    }
  }
  // The original Claude session may have received only a directory and a
  // position. Give a fresh process actual evidence, never that session's IDs.
  const rebuildBook = (t: Turn, history: Turn[], owner = origin(t)): Prepared | undefined => {
    if (!v) return
    let at = t.view
    if (at && owner !== book.id) {
      const matched = discussionPoint(questionAnchor(at), t, owner, book.id, g.editions, v)
      const format = g.editions.find((item) => item.id === book.id)?.format
      if (!matched || !format) {
        g.toast('无法在当前版本定位提问处，请回到提问版本再对照。')
        return
      }
      at = {
        section: matched.section,
        start: matched.start,
        end: matched.end,
        format,
        total: v.sections.length,
        progress: at.progress,
        sourcePage: matched.sourcePage,
      }
    }
    const evidence = findEvidence({
      sections: v.sections,
      section: at?.section ?? section,
      offset: at?.start ?? offset,
      scope: 'book',
      question: t.question,
      pins: [],
      view: at,
    })
    if (!evidence.refs.length) {
      g.toast('目前没有可核对的原文。请先完成索引或识别扫描页。')
      return
    }
    return {
      rebuilt: true,
      turn: { ...t, ...evidence, edition: book.id, view: at },
      prompt: makePrompt({
        title: book.title,
        view: at,
        question: t.question,
        history,
        scope: 'book',
        mode: t.mode ?? 'strict',
        instruction: prefs.instruction,
        ...evidence,
      }),
    }
  }
  const send = (
    job?: Prepared,
    provider = job?.turn.web ? 'claude' : prefs.provider,
    confirmed = false,
    draft = job && submitted.get(job),
  ) => {
    if (run?.unsaved) {
      g.toast('请先保存或丢弃上一条回答。')
      return
    }
    if (busy || !job || !loaded) return
    if (
      provider === 'codex' &&
      job.turn.provider === 'claude' &&
      job.turn.scope === 'book' &&
      !job.turn.refs.length
    ) {
      // The failed request was composed here even if its thread began in another edition.
      job = rebuildBook(job.turn, turns, book.id)
      if (!job) return
    }
    if (job.turn.provider !== provider)
      job = {
        ...job,
        frozen: true,
        turn: { ...job.turn, provider, ...requestDefaults(prefs, provider) },
      }
    if (!confirmed && (prefs.alwaysPreview || job.turn.refs.some((r) => r.image || r.source))) {
      show({ ...job, draft })
      return
    }
    show(undefined)
    failure(undefined)
    sticky.current = true
    if (confirmed) job = { ...job, frozen: true }
    if (
      draft &&
      draft.question === question &&
      draft.pins === pins &&
      draft.scope === scope &&
      draft.chapter === chapter &&
      draft.reply === reply &&
      draft.laterId === laterId
    ) {
      submitted.set(job, draft)
      setQ('')
      quoteReply(undefined)
      attachLater(undefined)
      setWeb(false)
    }
    // Frozen comparisons that reuse already supplied evidence retain its edition.
    const owner =
      job.turn.comparison && job.turn.edition && family.includes(job.turn.edition)
        ? job.turn.edition
        : book.id
    conversations.start(owner, thread, job, provider)
    const next = conversations.get(owner)?.tid
    if (next && next !== tid) {
      drafts.delete(draftId(book.id, tid))
      chooseThread(next)
    }
  }
  // Waiting for local text is not a sent question. A page switch, an edited
  // draft or a changed disclosure setting invalidates the original intent.
  const [waiting, waitForText] = useState(false)
  const waitingFor = useRef<symbol | null>(null)
  const stopWaiting = () => {
    waitingFor.current = null
    waitForText(false)
  }
  useLayoutEffect(stopWaiting, [
    web,
    book.id,
    section,
    visible,
    tid,
    question,
    reply,
    scope,
    chapter,
    pins,
    prefs,
    busy,
  ])
  const submit = async (action: 'send' | 'preview' | 'hold') => {
    if (waitingFor.current || busy) return
    if (!free && v?.pdf && !pins.length && scope !== 'notes' && scope !== 'selection' && question.trim()) {
      const here = capture()?.section ?? section
      const needsPage = scope === 'screen' || scope === 'nearby' || (scope === 'chapter' && !chapter)
      if (
        v.pdf.live.loading ||
        (!v.pdf.live.hasText(here) && (needsPage || !v.sections.some((s) => s.text.trim())))
      ) {
        const token = (waitingFor.current = Symbol())
        waitForText(true)
        try {
          if (needsPage) await v.pdf.ensure(here)
          else {
            await v.pdf.live.loading
            if (!v.sections.some((s) => s.text.trim())) await v.pdf.ensure(here)
          }
        } catch {
          if (mounted.current && waitingFor.current === token) {
            stopWaiting()
            g.toast('没有取到本页文字，请重试或框选图片提问。')
          }
          return
        }
        if (!mounted.current || waitingFor.current !== token) return
        stopWaiting()
        if ((capture()?.section ?? section) !== here) return
      }
    }
    const job = prepare(action === 'send')
    if (action === 'send') send(job, undefined, false, composer.current)
    else if (job) show({ ...job, hold: action === 'hold', draft: composer.current })
  }
  const hold = async ({ turn }: Prepared) => {
    await api.defer({
      book: book.id,
      id: turn.laterId ?? uid(),
      created: Date.now(),
      question: turn.question,
      reply: turn.reply,
      refs: turn.refs,
    })
    show(undefined)
    attachLater(undefined)
    quoteReply(undefined)
    setPins([])
    range(undefined)
    setScope('nearby')
    setQ('')
    failure(undefined)
    setWeb(false)
    g.toast('已存入「阅读对谈 → 稍后问」')
  }
  const restorePins = (t: Turn, quote: string) => {
    setPins(followPins(t.refs, quote).map((r) => reference(t, r)))
    setScope(t.refs.length ? 'selection' : t.scope === 'book' ? 'book' : 'nearby')
    range(undefined)
    attachLater(undefined)
    failure(undefined)
  }
  const follow = (t: Turn, button: HTMLButtonElement) => {
    const root = button.closest('.turn')?.querySelector('.answer')
    const selection = window.getSelection()
    const hasSelection = selection && !selection.isCollapsed && !!selection.toString().trim()
    if (hasSelection && (!root?.contains(selection.anchorNode) || !root.contains(selection.focusNode))) {
      g.toast('请在同一条回答里选中要追问的内容。')
      return
    }
    const quote = (hasSelection ? selection.toString() : t.answer).trim()
    if (quote.length > 4000) {
      g.toast('回答较长，请选中想追问的部分，最多 4,000 个字符。')
      return
    }
    selection?.removeAllRanges()
    if (free) {
      if (t.mode !== 'free') {
        g.toast('自由对话不附书中回答，请切回阅读模式再引用。')
        return
      }
      setQ((q) => '「' + quote + '」\n' + q)
      text.current?.focus()
      return
    }
    quoteReply({ provider: t.provider, quote })
    restorePins(t, quote)
    text.current?.focus()
  }
  const pendingDrafts = dialog
    ? [...drafts].reverse().flatMap(([key, draft]) => {
        if (!key.startsWith(book.id + '/')) return []
        const id = key.slice(book.id.length + 1)
        if (
          threads.some((t) => t.id === id) ||
          !(draft.question.trim() || draft.reply || draft.pins.length || draft.laterId)
        )
          return []
        return [{ id, draft }]
      })
    : []
  const newChat = (id?: string) => {
    if (threadLocked) return
    // 从历史对谈返回时沿用独立草稿。只有在独立草稿中再次新建才另存它。
    if (id === undefined && tid === '') {
      const previous = drafts.get(draftId(book.id, ''))
      if (previous) {
        drafts.set(draftId(book.id, uid()), previous)
        drafts.delete(draftId(book.id, ''))
      }
    }
    resume(id ?? '')
    failure(undefined)
    historyView(false)
    sticky.current = true
    text.current?.focus()
  }
  const promptScope = (s: Scope) => {
    setScope(s)
    if (s !== 'chapter') range(undefined)
    if (s === 'notes' || s === 'read' || s === 'screen') {
      setPins([])
      quoteReply(undefined)
    }
  }
  const suggest = (label: string, value: string) => {
    setQ(value)
    if (label === '梳理本章') promptScope('chapter')
    if (label === '全书导读') promptScope('book')
    text.current?.focus()
  }
  const askSelection = scope === 'selection' || !!pins.length
  const noText = !pins.length && v?.pdf && v.known.has(section) && !v.pdf.live.hasText(section)
  const scanState = v?.pdf?.live.state(section)
  const scanning = noText && scanState !== 'empty' && scanState !== 'failed'
  const linked = v?.pdf?.live.isLinked(section)
  const unfinished = !free && book.indexed < book.count && ['book', 'read', 'chapter'].includes(scope)
  return (
    <div className="chat" hidden={!visible}>
      <div className="chat-title row">
        <span className="ellip">{laterId ? '稍后问 · 准备发送' : thread?.title || '新的对谈'}</span>
        {!!here.length && (
          <button
            className="here-button"
            disabled={threadLocked}
            aria-label={place + '对谈 ' + here.length}
            title={'回看' + place + '对谈'}
            onClick={() => viewSection(true)}
          >
            {place} · {here.length}
          </button>
        )}
        {turns.length > 0 && (
          <Icon name="导出本次对谈" disabled={!!busy} onClick={() => exportView(true)}>
            <Download />
          </Icon>
        )}
        <Icon name="历史对谈" disabled={threadLocked} onClick={() => historyView(true)}>
          <History />
        </Icon>
        <Icon name="新建对谈" disabled={threadLocked} onClick={() => newChat()}>
          <Plus />
        </Icon>
      </div>
      <div
        className="turns"
        ref={end}
        onScroll={(e) => {
          const el = e.currentTarget
          sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
        }}
      >
        {!turns.length && !temporary && !failed && (
          <div className="starter">
            <span className="opener">
              <MessagesSquare />
            </span>
            <h3>
              {free
                ? '自由对话'
                : pins.some((r) => r.image)
                  ? '从这张图开始'
                  : askSelection
                    ? '从这段话开始'
                    : noText
                      ? scanning
                        ? '正在识别本页'
                        : '这页没有可用的文字'
                      : '和这本书对谈'}
            </h3>
            <p>
              {free
                ? modeHelp.free
                : pins.some((r) => r.image)
                  ? '可以问图里的词、关系或公式。发送前会再请你确认图片。'
                  : noText
                    ? scanning
                      ? '正在这台 Mac 上提取文字，可以先输入问题。'
                      : '可以重试文字识别，或框选图片提问。'
                    : askSelection
                      ? '选文已放入下方，可以继续添加其他段落。'
                      : linked
                        ? '本页文字来自同书 EPUB，可直接提问。引文会定位到 PDF 原页。'
                        : v?.pdf && v.sections[section].ocr
                          ? '本页由这台 Mac 识别，可直接选字提问。重要引文请核对原图。'
                          : '选中文字问细节，也可以从本章或全书找线索。'}
            </p>
            {free || scanning ? null : noText ? (
              <button className="outline row" onClick={ocr}>
                <ScanText />
                识别本页
              </button>
            ) : (
              <div className="prompts">
                {quick
                  .filter(([x]) =>
                    askSelection ? x !== '全书导读' && x !== '梳理本章' : x !== '翻译' && x !== '换个角度',
                  )
                  .map(([k, t]) => (
                    <button key={k} onClick={() => suggest(k, t)}>
                      {k}
                      <ChevronRight />
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
        {[...turns, ...(temporary ? [temporary] : [])].map((t, i) => (
          <section className="turn" key={t.created + '-' + i}>
            {t.reply && (
              <details className="reply-quote">
                <summary>
                  追问 {providerName[t.reply.provider]} · {t.reply.quote.slice(0, 36)}
                  {t.reply.quote.length > 36 ? '…' : ''}
                </summary>
                <p>{t.reply.quote}</p>
              </details>
            )}
            <div className={t.comparison ? 'compared' : 'question'}>
              {t.comparison ? '同一问题 · 换个模型对照' : t.question}
            </div>
            <div className="provider row">
              <span className={'agent-mark ' + t.provider}>{t.provider === 'codex' ? 'C' : '✳'}</span>
              {providerName[t.provider]}
              {t.web ? ' · 联网查证' : ''}
              {(t.actualModel || t.model || t.effort) && (
                <span
                  className="model-used ellip"
                  title={
                    (t.actualModel || displayModel(t.provider, t.model ?? '')) + ' · ' + (t.effort ?? '')
                  }
                >
                  {t.actualModel || t.model || (t.provider === 'claude' ? 'opus' : '默认')}
                  {t.effort ? ' · ' + t.effort : ''}
                </span>
              )}
              <small>
                {t.continued ? '接续 · ' : ''}
                {materialScope(t)}
                {t.fetched ? ' · 按需取回 ' + t.fetched + ' 段' : ''}
              </small>
            </div>
            {t.view && (
              <button
                className="ask-position ellip"
                aria-label="回到提问时的阅读位置"
                title={viewLabel(t.view)}
                onClick={() => locate(reference(t, questionAnchor(t.view!)))}
              >
                <MapPin size={12} />
                提问时 · {viewLabel(t.view, true)}
              </button>
            )}
            {t.answer ? (
              <Answer turn={t} locate={(r) => locate(reference(t, r))} />
            ) : (
              <div className="thinking">
                {t.mode === 'free'
                  ? '正在回答'
                  : t.fetched
                    ? '已按需取回 ' + t.fetched + ' 段'
                    : '正在读 ' + t.refs.length + ' 段材料'}{' '}
                · {seconds} 秒
              </div>
            )}
            {(matchWarning(t) || t.method === 'overview') && (
              <small className="sampling-label">
                {t.method === 'one-match'
                  ? matchWarning(t) + '，请核对相关性。'
                  : t.method === 'no-match'
                    ? '没有命中问题关键词，回答依据抽样材料。'
                    : '回答依据分散抽样的材料。'}
              </small>
            )}
            {!!t.fetched && <small className="sampling-label">按需读取了 {t.fetched} 段本书原文</small>}
            {!!t.refs.length && <Sources refs={t.refs} locate={(r) => locate(reference(t, r))} />}
            {t !== temporary && (
              <div className="answer-actions row">
                <button
                  className="row follow-answer"
                  aria-label="追问这条回答"
                  title="追问整条回答，或先选中想追问的句子"
                  disabled={!!busy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => follow(t, e.currentTarget)}
                >
                  <Reply />
                  追问
                </button>
                {!!t.refs.length && (
                  <button className="row" onClick={() => save({ ...t, edition: origin(t) })}>
                    <NotebookPen />
                    存为笔记
                  </button>
                )}
                {v && (
                  <Icon name="写入本书笔记" onClick={() => appendNote({ ...t, edition: origin(t) })}>
                    <BookOpenText />
                  </Icon>
                )}
                {t.prompt && !t.web && (free || (t.mode !== 'coach' && t.mode !== 'free')) && (
                  <button
                    className="compare"
                    disabled={threadLocked}
                    onClick={() => {
                      const provider = t.provider === 'codex' ? 'claude' : 'codex'
                      const history = turns.slice(0, i)
                      const missing = !t.refs.length && t.scope === 'book' && t.mode !== 'free'
                      const supplied = missing ? rebuildBook(t, history) : undefined
                      if (missing && !supplied) return
                      const rebuilt =
                        !!supplied || !!t.continued || !!t.fetched || t.prompt!.includes('M 编号指')
                      show({
                        frozen: true,
                        rebuilt,
                        prompt:
                          supplied?.prompt ??
                          (rebuilt
                            ? makePrompt({
                                title: book.title,
                                question: t.question,
                                view: t.view,
                                refs: t.refs,
                                history,
                                scope: t.scope ?? 'nearby',
                                mode: t.mode ?? 'strict',
                                instruction: prefs.instruction,
                                method: t.method,
                              })
                            : t.prompt!),
                        turn: {
                          ...(supplied?.turn ?? t),
                          edition: supplied ? book.id : origin(t),
                          comparison: true,
                          ...requestDefaults(prefs, provider),
                          provider,
                        },
                      })
                    }}
                  >
                    用 {t.provider === 'codex' ? 'Claude' : 'Codex'} 对照
                  </button>
                )}
                <Icon name="复制回答" onClick={() => void writeClipboard(t.answer, g)}>
                  <Copy />
                </Icon>
                <Icon
                  name="再次提问"
                  disabled={!!busy}
                  onClick={() => {
                    setQ(t.question)
                    quoteReply(t.reply)
                    restorePins(t, t.answer)
                    text.current?.focus()
                  }}
                >
                  <RotateCcw />
                </Icon>
              </div>
            )}
          </section>
        ))}
        {run?.unsaved && (
          <div className="recover" role="alert">
            <b>回答已收到，保存失败</b>
            <p>{run.error}。可先复制回答，重试保存不会重新提问。保存或丢弃后可切换对谈。</p>
            <div className="row">
              <button
                className="outline"
                disabled={run.saving}
                onClick={() => void conversations.retrySave(run.book)}
              >
                重试保存
              </button>
              <button
                className="subtle"
                aria-label="复制未保存的回答"
                onClick={() => void writeClipboard(run.turn.answer, g)}
              >
                复制回答
              </button>
              <button
                className="subtle"
                disabled={run.saving}
                onClick={() => {
                  if (window.confirm('丢弃未保存的回答？')) conversations.discard(run.book, run.id)
                }}
              >
                丢弃
              </button>
            </div>
          </div>
        )}
        {failed && (
          <div className="recover">
            <b>{providerName[failed.job.turn.provider]} 暂时无法回答</b>
            <p>{failed.job.turn.question}</p>
            <p>{failed.error}</p>
            {failed.book === book.id && failed.tid !== tid && (
              <button className="outline" onClick={() => newChat(failed.tid)}>
                打开原问题草稿
              </button>
            )}
            {failed.book !== book.id ? (
              <button
                className="outline"
                onClick={() => {
                  const at = failed.job.turn.view
                  const original = g.editions.find((item) => item.id === failed.book)
                  g.follow(
                    failed.book,
                    {
                      section: at?.section ?? original?.point?.section ?? 0,
                      start: at?.start ?? original?.point?.start ?? 0,
                      thread: failed.tid,
                    },
                    { section, start: offset },
                  )
                }}
              >
                返回提问版本
              </button>
            ) : failed.job.turn.web ? (
              <button className="outline" onClick={() => send(failed.job, 'claude')}>
                重试 Claude 联网查证
              </button>
            ) : (
              <button
                className="outline"
                onClick={() => {
                  const provider = failed.job.turn.provider === 'codex' ? 'claude' : 'codex'
                  switchProvider(provider)
                  void send(failed.job, provider)
                }}
              >
                改用 {failed.job.turn.provider === 'codex' ? 'Claude' : 'Codex'} 发送同一问题
              </button>
            )}
          </div>
        )}
      </div>
      {composingInWindow && !waiting && (
        <div className="inquiry-resume" role="status">
          正在浮窗提问{question || pins.length ? ' · 对谈草稿已保留' : ''}
        </div>
      )}
      <div className="compose" ref={promptBox} hidden={composingInWindow && !waiting}>
        {historyIssue && (
          <div className="indexing warn" role="alert">
            部分对谈暂时无法读取。{' '}
            <button className="outline" onClick={() => retryHistory((n) => n + 1)}>
              重试读取对谈
            </button>
          </div>
        )}
        {!free && scope === 'chapter' && chapter && (
          <div className="indexing ellip" title={chapter.title}>
            仅限「{chapter.title}」
          </div>
        )}
        {waiting && (
          <div className="indexing" role="status">
            正在本机获取文字，准备好后继续。切换页码或编辑问题会取消等待。
          </div>
        )}
        {unfinished && (
          <div className="indexing">
            正在索引本书，已处理 {book.indexed} / {book.count}。当前只用已载入的文字。
          </div>
        )}
        {!free && reply && (
          <div className="reply-pin row">
            <Reply />
            <span title={reply.quote} className="ellip">
              追问 {providerName[reply.provider]} · {reply.quote}
            </span>
            <Icon name="移除引用的回答" onClick={() => quoteReply(undefined)}>
              <X />
            </Icon>
          </div>
        )}
        {warning && (
          <div className="indexing warn" role="status">
            {warning}
          </div>
        )}
        {!free && pins.length > 0 && (
          <div className="pins">
            {compare && pins.every((p) => !p.image && p.text.trim()) && (
              <button className="pins-to-desk" aria-label="在精读中对读" onClick={() => compare(pins)}>
                对读这 {pins.length} 段
              </button>
            )}
            {pins.map((r, j) => (
              <div className="pin row" key={j}>
                {r.image ? <img src={r.image} alt="附图" /> : <Quote />}
                <div className="pin-body">
                  <small className="pin-origin" title={sourceLabel(r)}>
                    {r.sourceTitle
                      ? '《' + r.sourceTitle + '》'
                      : r.sourcePage
                        ? '原 PDF 第 ' + r.sourcePage + ' 页'
                        : '第 ' +
                          (r.section + 1) +
                          (v?.pdf && (!r.edition || r.edition === book.id) ? ' 页' : ' 节')}
                    {!r.image && r.title && ' · ' + r.title}
                  </small>
                  <button title={sourceLabel(r) + ' · ' + r.text} className="ellip" onClick={() => locate(r)}>
                    {r.note ? '含笔记 · ' : ''}
                    {r.image ? sourceLabel(r) : (r.text || r.note || '').slice(0, 120)}
                  </button>
                </div>
                <Icon
                  name="移除选文"
                  onClick={() => {
                    setPins(pins.filter((_, k) => k !== j))
                    if (pins.length === 1 && scope === 'selection') setScope('nearby')
                  }}
                >
                  <X />
                </Icon>
              </div>
            ))}
          </div>
        )}
        {web && (
          <div className="search-one-shot">
            仅本次用 Claude 搜索网页，检索词可能涉及所选材料。
            <button onClick={() => setWeb(false)}>关闭</button>
          </div>
        )}
        <div className="row scope-line">
          {v && (
            <>
              <select
                aria-label="提问范围"
                title="提问范围"
                value={scope}
                onChange={(e) => promptScope(e.target.value as Scope)}
              >
                {(Object.keys(scopeLabel) as Scope[]).map((k) => (
                  <option key={k} value={k} disabled={k === 'selection' && !pins.length}>
                    {k === 'selection' && pins.some((r) => r.note)
                      ? '选文和笔记'
                      : k === 'nearby' && !pins.length && innerWidth < 1020
                        ? '当前附近'
                        : k === 'screen' && v.pdf
                          ? '本页正文'
                          : pins.length && k === 'nearby'
                            ? '选文及上下文'
                            : chapter && k === 'chapter'
                              ? '目录选章'
                              : v.pdf && k === 'chapter'
                                ? '本页检索'
                                : scopeLabel[k]}
                  </option>
                ))}
              </select>
              <select
                aria-label="回答方式"
                title={modeHelp[mode]}
                value={mode}
                onChange={(e) => g.setAgent({ ...prefs, mode: bookMode(e.target.value) })}
              >
                {(Object.keys(modeLabel) as BookMode[]).map((m) => (
                  <option key={m} value={m} title={modeHelp[m]}>
                    {modeLabel[m]}
                  </option>
                ))}
              </select>
            </>
          )}
          {!v && (
            <button type="button" className="model-summary" aria-pressed={web} onClick={() => setWeb(!web)}>
              {web ? '本次用 Claude 联网' : '联网查证 · Claude'}
            </button>
          )}
          <button
            type="button"
            className="model-summary row"
            ref={modelButton}
            title={modelSummary}
            aria-label="模型与推理强度"
            aria-expanded={modelsOpen}
            onClick={() => showModels(!modelsOpen)}
          >
            <span className="chat-recipient">{recipient}</span>
            {modelDetails && <span className="ellip chat-model-details">· {modelDetails}</span>}
            <ChevronDown size={12} />
          </button>
          {v && !free && (
            <StudyWorkbench
              book={book}
              v={v}
              question={question}
              agent={prefs}
              revision={revision}
              previewPins={pins.length > 0}
              initial={() =>
                scope === 'screen'
                  ? (viewRange(view, section, v.sections[section].text) ?? {
                      first: section,
                      last: section,
                      from: 0,
                      to: 0,
                      title: '本屏正文',
                    })
                  : pins.length && scope !== 'read' && scope !== 'notes'
                    ? studySelection(v.sections, pins)
                    : scope === 'read'
                      ? { first: 0, last: section, from: 0, to: edge(), title: '读到这里' }
                      : scope === 'chapter' && chapter
                        ? { ...chapter, title: '目录选章' }
                        : { first: section, last: section, from: 0, title: v.pdf ? '本页' : '当前分节' }
              }
              take={(matches, q) => {
                setQ(q)
                quoteReply(undefined)
                setPins(matches)
                setScope('selection')
                range(undefined)
                text.current?.focus()
              }}
            />
          )}
          <Icon
            name="预览发送内容"
            disabled={waiting || !!run?.unsaved}
            onClick={() => void submit('preview')}
          >
            <Eye />
          </Icon>
        </div>
        <div className="engine-line" hidden={!modelsOpen}>
          <select
            aria-label="选择 Agent"
            value={prefs.provider}
            onChange={(e) => switchProvider(e.target.value as Provider)}
          >
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
          </select>
          <ModelFields
            compact
            value={prefs}
            change={(next) => {
              g.setAgent(next)
              if (innerWidth < 1070 && next.model !== prefs.model) showModels(false)
            }}
            custom={g.settings}
          />
        </div>
        <div className="compose-box">
          <textarea
            ref={text}
            value={question}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === '/' && !question && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey) {
                e.preventDefault()
                showForms(true)
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !busy) {
                e.preventDefault()
                void submit('send')
              }
            }}
            placeholder={free ? '自由提问…' : '问这本书…'}
            maxLength={6000}
          />
          <div className="row">
            {free ? (
              <span className="reading-position">不附原文或位置</span>
            ) : (
              <>
                <button
                  className="reading-position row"
                  aria-label="附上当前阅读位置"
                  aria-pressed={prefs.sharePosition !== false}
                  title={
                    (view ? viewLabel(view) : '排版中') +
                    ' · ' +
                    (prefs.sharePosition !== false ? '点击停止附上位置' : '点击附上位置') +
                    '。材料本身仍带出处。'
                  }
                  onClick={() => g.setAgent({ ...prefs, sharePosition: prefs.sharePosition === false })}
                >
                  <MapPin />
                  <span className="ellip">
                    {prefs.sharePosition === false ? '不附位置' : view ? viewLabel(view, true) : '排版中'}
                  </span>
                </button>
                <Icon name="找原文" disabled={!!busy || pins.length >= 6} onClick={() => discover(true)}>
                  <Search />
                </Icon>
                <Icon name="引用其他书" disabled={pins.length >= 6} onClick={() => pick(true)}>
                  <BookMarked />
                </Icon>
                <Icon
                  name="稍后问"
                  disabled={!loaded || !!busy || waiting || !question.trim()}
                  onClick={() => void submit('hold')}
                >
                  <Clock3 />
                </Icon>
              </>
            )}
            <Icon name="问答设置" onClick={g.settings}>
              <Settings2 />
            </Icon>
            {waiting ? (
              <Icon name="取消等待识别" className="send" onClick={stopWaiting}>
                <Square size={13} fill="currentColor" />
              </Icon>
            ) : busy ? (
              <Icon name="停止生成" className="send" onClick={() => void api.stop(busy)}>
                <Square size={13} fill="currentColor" />
              </Icon>
            ) : (
              <Icon
                name="发送"
                className="send"
                disabled={!loaded || !!run?.unsaved || !question.trim()}
                onClick={() => void submit('send')}
              >
                <ArrowUp />
              </Icon>
            )}
          </div>
        </div>
        <div className="privacy row">
          <button
            className="open-forms"
            aria-label="常用问法"
            title="空输入框按 / 查找常用问法"
            onClick={() => showForms(true)}
          >
            常用问法 <kbd>/</kbd>
          </button>
          <span>
            发送给 <b>{recipient}</b>
            {web
              ? ' · 仅本次联网，不带历史'
              : free
                ? ' · 自由对话'
                : prefs.alwaysPreview
                  ? ' · 先预览'
                  : pins.some((r) => r.image || r.source)
                    ? ' · 附图或跨书需确认'
                    : reply || ['selection', 'read', 'notes', 'screen'].includes(scope)
                      ? ' · 不带聊天记录'
                      : prefs.provider === 'claude' && scope === 'book'
                        ? ' · 本书目录按需取文'
                        : prefs.provider === 'claude' && scope === 'nearby'
                          ? ' · 可接续本次对谈'
                          : matchingHistory(turns, scope, mode).length
                            ? ' · 最多附最近 4 轮'
                            : ' · 可先预览原文'}
          </span>
        </div>
      </div>
      {forms && (
        <QuestionForms
          draft={question}
          close={() => showForms(false)}
          take={(q) => {
            setQ(q)
            showForms(false)
            requestAnimationFrame(() => text.current?.focus())
          }}
        />
      )}
      {v && !free && discovery && (
        <Discovery
          title={book.title}
          question={question}
          sections={discoveryWindow(v.sections, scope, section, scope === 'read' ? edge() : 0, chapter, view)}
          clipped={scope === 'read'}
          chapter={scope === 'chapter' || scope === 'screen'}
          limit={6 - pins.length}
          agent={prefs}
          close={() => discover(false)}
          take={(found, q) => {
            setQ(q)
            setPins([...pins, ...found])
            setScope('selection')
            discover(false)
            text.current?.focus()
          }}
        />
      )}
      {v && !free && picker && (
        <LibraryPicker
          book={book}
          remaining={6 - Math.max(1, pins.length)}
          close={() => pick(false)}
          take={(selected) => {
            const here = v.sections[section]
            const local =
              !pins.length && here.text
                ? [
                    {
                      section,
                      title: here.title,
                      start: Math.max(0, offset - 120),
                      end: Math.min(here.text.length, offset + 480),
                      text: here.text.slice(Math.max(0, offset - 120), offset + 480),
                    },
                  ]
                : []
            setPins([...pins, ...local, ...selected])
            setScope('selection')
            pick(false)
            text.current?.focus()
          }}
        />
      )}
      {preview && (
        <PromptPreview
          job={preview}
          title={book.title}
          g={g}
          history={turns}
          find={
            free || scope === 'notes' || pins.length >= 6
              ? undefined
              : () => {
                  show(undefined)
                  discover(true)
                }
          }
          send={(p) => {
            if (preview.hold)
              void hold(p).catch((e) => {
                show(undefined)
                g.toast('未能暂存，问题仍在输入框中。' + String(e))
              })
            else send(p, p.turn.provider, true, preview.draft)
          }}
          close={() => show(undefined)}
        />
      )}
      {v && showSection && (
        <SectionDiscussions
          items={here}
          title={place + '对谈 · ' + v.sections[section].title.slice(0, 48)}
          close={() => viewSection(false)}
          take={(item) => {
            viewSection(false)
            if (threadLocked) return
            const restored = resume(item.thread)
            failure(undefined)
            if (!restored && item.entry.scope === 'selection') {
              setScope('selection')
              const owner = threads.find((t) => t.id === item.thread)?.book ?? book.id
              setPins(item.entry.refs.map((r) => locateTurn(r, item.entry, owner, g.editions)))
            }
            sought.current = item.turn
            again((x) => x + 1)
            locate(item.ref)
          }}
        />
      )}
      {transcript && (
        <ConversationExport
          book={book}
          turns={turns.map((t) => ({ ...t, edition: origin(t) }))}
          toast={g.toast}
          close={() => exportView(false)}
        />
      )}
      {dialog && (
        <Modal title="历史对谈" close={() => historyView(false)}>
          <div className="thread-list">
            {deleteFailed === confirm && confirm && (
              <p role="alert">未能删除对谈。内容仍在，点击「确认删除」可重试。</p>
            )}
            {!pendingDrafts.length && threads.length === 0 && (
              <p className="muted">第一轮回答完成后，对谈会自动保存在这里。</p>
            )}
            {threads.map((t) => (
              <div key={t.id} className="row">
                <button onClick={() => newChat(t.id)}>
                  <b>{t.title}</b>
                  <small>
                    {date(t.created)} · {t.turns.length} 轮
                  </small>
                </button>
                {confirm === t.id ? (
                  <button
                    className="danger"
                    onClick={async () => {
                      try {
                        await api.removeThread(t.book, t.id)
                      } catch {
                        reportDelete(t.id)
                        return
                      }
                      reportDelete('')
                      drafts.delete(draftId(book.id, t.id))
                      setThreads(threads.filter((x) => x.id !== t.id))
                      if (tid === t.id) newChat()
                      remove('')
                    }}
                  >
                    确认删除
                  </button>
                ) : (
                  <Icon
                    name="删除对谈"
                    onClick={() => {
                      reportDelete('')
                      remove(t.id)
                    }}
                  >
                    <Trash2 />
                  </Icon>
                )}
              </div>
            ))}
            {pendingDrafts.map(({ id, draft }) => (
              <div className="row" key={'draft-' + id}>
                <button onClick={() => newChat(id)}>
                  <b>
                    {(draft.question || draft.pins[0]?.text || draft.reply?.quote || '待提问').slice(0, 38)}
                  </b>
                  <small>未发送草稿 · 仅在本窗口保留{draft.laterId ? ' · 稍后问' : ''}</small>
                </button>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}
