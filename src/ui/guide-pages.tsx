import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ListTree,
  MessageCircle,
  PanelLeftClose,
  Plus,
  Search,
  SlidersHorizontal,
  UnfoldVertical,
  X,
} from 'lucide-react'
import {
  selectedGuideChapters,
  type Guide,
  type GuideChapter,
  type GuideState,
  type GuideFocus,
  type GuidePosition,
} from '../core/guide'
import {
  conceptGroup,
  equalRecord,
  guideLeafIndex,
  guideLeaves,
  roundFocus,
  type GuideLeaf,
} from '../core/guide-pages'
import type { GuideSignal } from '../core/guide-connection'
import { chapterName } from '../core/guide-source'
import { relocate } from '../core/provenance'
import { clamp, defaultPrefs, pageWidthPercent, type Passage, type Prefs, type Section } from '../core/types'
import { jumpToPart, pieceTargets, selectedFocus, showGuideSelections } from './guide-selection'

type PagesProps = {
  onContents?: () => void
  onExpand?: (index: number, round?: string) => void
  expanding?: GuideState['expanding']
  additions?: GuideChapter['expansions'][]
  onPriority?: (index: number) => void
  active?: number[]
  stream?: ReactNode
  fastRead?: ReactNode
  lockPlan?: boolean
  onPlan?: () => void
  end?: ReactNode
  progress?: GuideState['progress']
  guide: Guide
  onMark: (focus: GuideFocus) => void
  onAsk: (focus: GuideFocus) => void
  onReading?: (signal: GuideSignal | null) => void
  onPosition: (p: GuidePosition) => void
  onSource: (p: Passage) => void
  onDepth: (index: number) => void
  busy: boolean
  jump?: GuidePosition & { seq: number; key?: string; text?: string }
  compact: boolean
  fontSize: number
  sections: Section[]
  prefs?: Prefs
}

type Tools = Pick<PagesProps, 'onMark' | 'onAsk' | 'onSource' | 'onDepth' | 'sections' | 'busy' | 'jump'> & {
  lockPlan?: boolean
  onExpand?: PagesProps['onExpand']
  expanding?: GuideState['expanding']
  onPlan?: PagesProps['onPlan']
  marked: (focus: GuideFocus) => boolean
  byRound: Map<string, Set<string>>
}

const font: Record<string, string> = {
  serif: 'var(--serif)',
  kai: '"Kaiti SC", STKaiti, Georgia, serif',
  sans: '-apple-system, "PingFang SC", sans-serif',
  mono: 'Menlo, "PingFang SC", monospace',
}

function MarkButton({ focus, label, tools }: { focus: GuideFocus; label: string; tools: Tools }) {
  const saved = tools.marked(focus)
  const name = (saved ? '取消标记' : '标记') + label
  return (
    <button
      className="gp-mark"
      aria-pressed={saved}
      aria-label={name}
      title={name}
      onClick={() => tools.onMark(focus)}
    >
      {saved ? <Check /> : <Plus />}
    </button>
  )
}

function Piece({
  focus,
  label,
  tools,
  children,
  kind,
  tag: Tag = 'div',
}: {
  focus: GuideFocus
  label: string
  tools: Tools
  children: ReactNode
  kind: string
  tag?: 'div' | 'p' | 'h2' | 'h3' | 'h4'
}) {
  return (
    <Tag
      className={'gp-piece ' + kind}
      ref={(el) => {
        if (el) pieceTargets.set(el, focus)
      }}
    >
      {children}
      <MarkButton focus={focus} label={label} tools={tools} />
    </Tag>
  )
}

function Sources({
  refs,
  tools,
  block,
  range,
}: {
  refs: Passage[]
  tools: Tools
  block: string
  range: GuideChapter['source']
}) {
  const [state, toggle] = useState<{ opened: boolean; seq?: number }>({ opened: false })
  const key = 'x:' + block + ':'
  const forced = tools.jump?.key?.startsWith('s:["' + key) && state.seq !== tools.jump.seq
  const opened = state.opened || !!forced
  const source = (p: Passage) => {
    const current = tools.sections[p.section]?.text
    const hit = current && p.text ? relocate(p, current) : null
    if (
      !hit ||
      hit.section < range.first ||
      hit.section > range.last ||
      (hit.section === range.first && hit.start < range.from) ||
      (hit.section === range.last && range.to !== undefined && hit.end > range.to)
    )
      return null
    return hit
  }
  const jump = (p: Passage | null) =>
    p && (
      <button
        className="gp-open"
        title="在原书中打开"
        aria-label="在原书中打开"
        onClick={() => tools.onSource(p)}
      >
        <ArrowUpRight />
      </button>
    )
  if (!refs.length) return null
  return (
    <div className="gp-source">
      <div className="gp-source-toggle">
        <button aria-expanded={opened} onClick={() => toggle({ opened: !opened, seq: tools.jump?.seq })}>
          <BookOpen />
          {opened ? '收起原文' : refs.length > 1 ? refs.length + ' 处原文' : '查看原文'}
          <ChevronDown />
        </button>
        {refs.length === 1 && !opened && jump(source(refs[0]))}
      </div>
      {opened &&
        refs.map((r, i) => {
          const p = source(r)
          const text = tools.sections[r.section]?.text ?? ''
          const before = p ? Math.max(p.section === range.first ? range.from : 0, p.start - 64) : 0
          const end = r.section === range.last ? (range.to ?? text.length) : text.length
          return (
            <div className="gp-excerpt" key={i}>
              <div>
                <span>
                  {r.title || '原书第 ' + (r.section + 1) + ' 节'}
                  {r.ocr && ' · OCR'}
                </span>
                {p ? jump(p) : <small>原文位置已变化</small>}
              </div>
              <blockquote data-guide-excerpt={i}>
                {p && (
                  <span data-guide-text={key + i + ':before'} data-guide-start={before}>
                    {text.slice(before, p.start)}
                  </span>
                )}
                <mark data-guide-text={key + i + ':original'} data-guide-start={p?.start}>
                  {p?.text ?? r.text}
                </mark>
                {p && (
                  <span data-guide-text={key + i + ':after'} data-guide-start={p.end}>
                    {text.slice(p.end, Math.min(end, p.end + 64))}
                  </span>
                )}
              </blockquote>
            </div>
          )
        })}
    </div>
  )
}

function Page({
  page,
  tools,
  more,
  allExpanded,
  end,
}: {
  more: number
  allExpanded: boolean
  page: GuideLeaf
  tools: Tools
  end?: ReactNode
}) {
  const { chapter, round, focus } = page
  const part = (key: string, title: string, text: string, refs = focus.refs): GuideFocus => ({
    ...focus,
    key: focus.key + ':' + key,
    title,
    text,
    refs,
  })
  // A full-round mark keeps the original snapshot even after a separate
  // deepening appends blocks. Questions still use everything in view.
  const before = more ? roundFocus(chapter, { ...round, blocks: round.blocks.slice(0, -more) }) : undefined
  const titleFocus = before && tools.marked(before) && !tools.marked(focus) ? before : focus
  const expanded = tools.expanding?.index === page.chapterIndex
  const working = expanded && (!tools.expanding?.round || tools.expanding.round === round.id)
  const summary = chapter.plan?.summary
  const [overview, setOverview] = useState<{ shown: boolean; seq?: number }>({ shown: false })
  const longSummary = !!summary && summary.length > 200
  const showSummary =
    overview.shown || (!!tools.jump?.key?.includes(focus.key + ':summary') && overview.seq !== tools.jump.seq)
  return (
    <>
      {!page.index && (
        <header className="gp-chapter">
          <div className="gp-heading">
            <h1 data-guide-text={focus.key + ':ch'}>{chapter.source.title}</h1>
            {chapter.partial ? (
              <span className="gp-partial-count">{chapter.rounds!.length} 节可读</span>
            ) : (
              <div className="gp-chapter-tools">
                {tools.onExpand && !allExpanded && (
                  <button
                    className="gp-text-btn"
                    title="深入展开本章"
                    aria-label="深入展开本章"
                    disabled={!!tools.expanding}
                    onClick={() => tools.onExpand?.(page.chapterIndex)}
                  >
                    <UnfoldVertical />
                    {expanded && !tools.expanding?.round ? '正在展开' : '展开本章'}
                  </button>
                )}
                <button
                  className="gp-text-btn"
                  title="调整本章讲解深度"
                  disabled={tools.busy || !!tools.lockPlan || !!tools.expanding}
                  onClick={() => tools.onDepth(page.chapterIndex)}
                >
                  <SlidersHorizontal />
                  调整详略
                </button>
              </div>
            )}
          </div>
          {summary && (
            <Piece
              tag="p"
              kind={'gp-summary' + (longSummary && !showSummary ? ' gp-short-summary' : '')}
              tools={tools}
              label="章总览"
              focus={part('summary', chapter.source.title, summary)}
            >
              <span data-guide-text={focus.key + ':summary'}>{summary}</span>
            </Piece>
          )}
          {longSummary && (
            <button
              className="gp-text-btn gp-open-summary"
              aria-expanded={showSummary}
              onClick={() => setOverview({ shown: !showSummary, seq: tools.jump?.seq })}
            >
              {showSummary ? '收起' : '展开'}章总览 <ChevronDown />
            </button>
          )}
        </header>
      )}
      {page.startsTopic && round.topic && round.topic !== round.title && (
        <div className="gp-topic">
          <span data-guide-text={focus.key + ':topic'}>{round.topic}</span>
        </div>
      )}
      {page.startsTopic && round.topicIntro && (
        <Piece
          tag="p"
          kind="gp-intro"
          tools={tools}
          label="主题总览"
          focus={part('intro', round.topic, round.topicIntro)}
        >
          <span data-guide-text={focus.key + ':intro'}>{round.topicIntro}</span>
        </Piece>
      )}
      <Piece tag="h2" kind="gp-title" tools={tools} label="本节" focus={titleFocus}>
        <span className="gp-number">{String(page.index + 1).padStart(2, '0')}</span>
        <span data-guide-text={focus.key}>{round.title}</span>
      </Piece>
      {round.blocks.map((block, i) => {
        const title = block.title || round.title
        const extra = block.extra ? 'Agent 补充 · ' : ''
        const key = 'b' + i
        return (
          <div key={i} className={'gp-block' + (block.extra ? ' gp-extra' : '')} data-guide-block={i}>
            {more > 0 && i === round.blocks.length - more && (
              <div className="gp-expanded-label">深入展开</div>
            )}
            {block.extra && <div className="gp-supplement">Agent 补充</div>}
            {block.title && (
              <Piece
                tag="h3"
                kind="gp-subhead"
                tools={tools}
                label="小节内容"
                focus={part(key, extra + title, block.text, block.refs)}
              >
                <span data-guide-text={focus.key + ':' + key}>{block.title}</span>
              </Piece>
            )}
            {block.text
              .split(/\n+/)
              .map((t) => t.trim())
              .filter(Boolean)
              .map((text, j) => {
                const item = part(key + ':' + j, extra + title, text, block.refs)
                return (
                  <Piece key={j} tag="p" kind="gp-copy" tools={tools} label="段落" focus={item}>
                    <span data-guide-text={item.key}>{text}</span>
                  </Piece>
                )
              })}
            <Sources refs={block.refs} tools={tools} range={chapter.source} block={focus.key + ':' + key} />
          </div>
        )
      })}
      {!!round.concepts.length && (
        <div className="gp-terms">
          <Piece
            tag="h3"
            kind="gp-term-head"
            label="本节概念"
            tools={tools}
            focus={part(
              'terms',
              round.title + ' · 本节概念',
              round.concepts.map((c) => conceptGroup[c.kind] + '　' + c.name + '　' + c.meaning).join('\n'),
            )}
          >
            本节概念
          </Piece>
          {Object.entries(conceptGroup).map(([kind, group]) => {
            const terms = round.concepts.map((c, i) => ({ c, i })).filter(({ c }) => c.kind === kind)
            return (
              terms.length > 0 && (
                <div className="gp-group" key={kind}>
                  <div className="gp-term-kind">{group}</div>
                  <div>
                    {terms.map(({ c, i }) => {
                      const item = part(
                        'c' + i,
                        c.name,
                        (c.kind === 'extra' ? '【Agent 补充】' : '') + c.name + '　' + c.meaning,
                      )
                      return (
                        <Piece
                          key={i}
                          kind="gp-term"
                          tools={tools}
                          label={'概念「' + c.name + '」'}
                          focus={item}
                        >
                          <button
                            className="gp-word"
                            title={'提问「' + c.name + '」'}
                            onClick={() => tools.onAsk(item)}
                          >
                            <span data-guide-text={item.key + ':term'}>{c.name}</span>
                          </button>
                          <span data-guide-text={item.key}>{c.meaning}</span>
                        </Piece>
                      )
                    })}
                  </div>
                </div>
              )
            )
          })}
        </div>
      )}
      {chapter.skipped && page.index === chapter.rounds!.length - 1 && (
        <Piece
          kind="gp-skipped"
          tools={tools}
          label="略读说明"
          focus={part('skipped', chapter.source.title + ' · 略读说明', chapter.skipped, [])}
        >
          <strong>本章略读</strong>
          <span data-guide-text={focus.key + ':skipped'}>{chapter.skipped}</span>
        </Piece>
      )}
      <div className="gp-finish">
        <button className="gp-text-btn" onClick={() => tools.onAsk(focus)}>
          <MessageCircle />
          问本节
        </button>
        {more > 0 ? (
          <span className="gp-complete">已展开</span>
        ) : (
          tools.onExpand && (
            <button
              className="gp-text-btn"
              aria-label="深入展开本节"
              disabled={!!tools.expanding}
              onClick={() => tools.onExpand?.(page.chapterIndex, round.id)}
            >
              <UnfoldVertical />
              {working ? '正在展开' : '深入展开本节'}
            </button>
          )
        )}
      </div>
      {chapter.partial && page.index === chapter.rounds!.length - 1 && (
        <div className="gp-stream-edge">
          <span>
            {chapter.error
              ? '本章有内容需要重试。'
              : tools.busy
                ? '本章后续小节通过审校后会接在这里。'
                : '本章尚未写完，已审小节和笔记已保留。'}
          </span>
          {tools.onPlan && (
            <button className="gp-text-btn" onClick={() => tools.onPlan?.()}>
              查看进度
            </button>
          )}
        </div>
      )}
      {end}
    </>
  )
}

type ContentsProps = {
  prioritize?: (id: string) => void
  stream?: ReactNode
  activity?: Map<string, string>
  pages: GuideLeaf[]
  chapters: GuideChapter[]
  current: number
  go: (index: number) => void
  close: () => void
}

function Contents({ pages, chapters, current, go, close, activity, prioritize, stream }: ContentsProps) {
  const [query, search] = useState('')
  const [fold, toggle] = useState<Record<string, boolean>>({})
  const index = useRef<HTMLDivElement>(null)
  const chapterId = pages[current]?.focus.chapter
  const q = query.trim().toLowerCase()
  useLayoutEffect(() => {
    toggle((previous) => (previous[chapterId] ? { ...previous, [chapterId]: false } : previous))
  }, [chapterId])
  useLayoutEffect(() => {
    if (q) return
    const el = index.current?.querySelector<HTMLElement>('[aria-current="location"]')
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [current, q])
  let start = 0,
    matched = 0
  return (
    <nav className="gp-toc" aria-label="讲解目录">
      <div className="gp-toc-head">
        <strong>讲解目录</strong>
        <button className="icon" title="收起目录" aria-label="收起目录" onClick={close}>
          <PanelLeftClose />
        </button>
      </div>
      <div className="gp-search search row">
        <Search />
        <input
          placeholder="搜索章节、概念"
          aria-label="搜索章节、概念"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {query && (
          <button aria-label="清空搜索" onClick={() => search('')}>
            <X />
          </button>
        )}
      </div>
      <div className="gp-index" ref={index}>
        {chapters.map((c) => {
          const id = c.source.id,
            active = id === chapterId
          const status = activity?.get(id)
          const base = start,
            count = c.rounds?.length ?? 0
          const promote = !count && !!status && !!prioritize
          start += count
          const matches = !q || c.source.title.toLowerCase().includes(q)
          const found = pages
            .slice(base, start)
            .map((page, j) => ({ page, j }))
            .filter(
              ({ page }) =>
                matches ||
                [page.round.title, page.round.topic, ...page.round.concepts.map((term) => term.name)].some(
                  (v) => v.toLowerCase().includes(q),
                ),
            )
          if (!matches && !found.length) return null
          matched++
          const expanded = !!count && (!!q || !(fold[id] ?? !active))
          return (
            <div key={id} className={'gp-entry' + (active ? ' gp-current' : '')}>
              <div className="gp-ch-link">
                <button
                  disabled={!count || !!q}
                  aria-expanded={expanded}
                  aria-label={(expanded ? '折叠' : '展开') + c.source.title}
                  onClick={() => toggle({ ...fold, [id]: expanded })}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                </button>
                <button
                  disabled={!count && !promote}
                  title={c.source.title}
                  aria-label={promote ? '优先生成 ' + c.source.title : undefined}
                  onClick={() => (promote ? prioritize(id) : go(base + (found[0]?.j ?? 0)))}
                >
                  {c.source.title}
                  {c.partial && count > 0 ? (
                    <small>
                      {count} 节可读 · {status || (c.error ? '待重试' : '未完成')}
                    </small>
                  ) : (
                    !count && (
                      <small>
                        {status || (c.error ? '待重试' : c.plan?.weight === 0 ? '略过' : '未生成')}
                        {promote && <span className="gp-promote">优先生成</span>}
                      </small>
                    )
                  )}
                </button>
              </div>
              {expanded &&
                found.map(({ page, j }, k) => {
                  const r = page.round
                  const term =
                    !matches && ![r.title, r.topic].some((t) => t.toLowerCase().includes(q))
                      ? r.concepts.find((t) => t.name.toLowerCase().includes(q))
                      : undefined
                  return (
                    <div className="gp-index-part" key={r.id}>
                      {r.topic &&
                        r.topic !== r.title &&
                        (!k || r.topic !== found[k - 1].page.round.topic) && (
                          <button className="gp-index-topic" onClick={() => go(base + j)}>
                            {r.topic}
                          </button>
                        )}
                      <button
                        className="gp-index-link"
                        aria-current={base + j === current ? 'location' : undefined}
                        onClick={() => go(base + j)}
                      >
                        <span>{String(j + 1).padStart(2, '0')}</span>
                        <span>
                          {r.title}
                          {term && <small>概念 · {term.name}</small>}
                        </span>
                      </button>
                    </div>
                  )
                })}
            </div>
          )
        })}
        {!matched && <p>没有匹配的章节或概念</p>}
      </div>
      {stream}
    </nav>
  )
}

// IPC may send a whole chapter when just one batch arrived. Repaginating
// earlier chapters changes an outer ordinal, never this round's content.
function sameLeaf(a: GuideLeaf, b: GuideLeaf) {
  if (a.index !== b.index || a.chapterIndex !== b.chapterIndex || a.startsTopic !== b.startsTopic)
    return false
  if (a.chapter === b.chapter && a.round === b.round) return true
  const x = a.chapter,
    y = b.chapter
  if (!equalRecord(x.source, y.source) || !equalRecord(a.round, b.round)) return false
  if (
    !a.index &&
    (x.plan?.summary !== y.plan?.summary ||
      !!x.partial !== !!y.partial ||
      (x.partial && x.rounds?.length !== y.rounds?.length))
  )
    return false
  const tailA = x.rounds?.length === a.index + 1,
    tailB = y.rounds?.length === b.index + 1
  if (tailA !== tailB) return false
  return !tailA || (!!x.partial === !!y.partial && x.skipped === y.skipped && x.error === y.error)
}

// Each round reads only its own marks. Action delegates resolve through the latest
// handlers, so typing in the side pane never changes this comparison.
const StablePage = memo(Page, (a, b) => {
  if (
    a.more !== b.more ||
    a.allExpanded !== b.allExpanded ||
    a.tools.expanding?.index !== b.tools.expanding?.index ||
    a.tools.expanding?.round !== b.tools.expanding?.round ||
    !!a.tools.onExpand !== !!b.tools.onExpand ||
    a.end !== b.end ||
    !sameLeaf(a.page, b.page) ||
    a.tools.sections !== b.tools.sections ||
    a.tools.busy !== b.tools.busy ||
    a.tools.lockPlan !== b.tools.lockPlan ||
    a.tools.jump !== b.tools.jump
  )
    return false
  const key = a.page.focus.key
  const left = a.tools.byRound.get(key),
    right = b.tools.byRound.get(key)
  if (left === right) return true
  if (!left || !right || left.size !== right.size) return false
  for (const value of left) if (!right.has(value)) return false
  return true
})
const Sheet = memo(function Sheet({
  pages,
  tools,
  additions,
  end,
}: {
  pages: GuideLeaf[]
  additions?: PagesProps['additions']
  tools: Tools
  end?: ReactNode
}) {
  return (
    <article className="gp-sheet" data-long={pages.length >= 24 || undefined} aria-label="讲解正文">
      {pages.map((page, number) => (
        <section
          key={page.focus.key}
          className="gp-round"
          data-guide-index={number}
          data-guide-round={page.round.id}
          aria-label={page.round.title}
        >
          <StablePage
            page={page}
            tools={tools}
            more={additions?.[page.chapterIndex]?.[page.round.id]?.length ?? 0}
            allExpanded={
              !page.index &&
              !!additions?.[page.chapterIndex] &&
              !!page.chapter.rounds?.every((r) => !!additions[page.chapterIndex]?.[r.id]?.length)
            }
            end={number === pages.length - 1 ? end : undefined}
          />
        </section>
      ))}
    </article>
  )
})

type Picked = { x: number; y: number; focus: GuideFocus }

function readingSignal(
  box: HTMLElement,
  pages: GuideLeaf[],
  sections: Section[],
  position?: GuidePosition,
  selection?: GuideFocus,
): GuideSignal | null {
  const i = guideLeafIndex(
    pages,
    selection ? { chapter: selection.chapter, round: selection.round, offset: 0 } : position,
  )
  const page = pages[i]
  if (!page) return null
  const { chapter, chapterIndex, round, focus } = page
  const bounds = box.getBoundingClientRect()
  const row = box.firstElementChild?.children[i]
  function visible(parent: Element, selector: string) {
    for (const el of parent.querySelectorAll<HTMLElement>(selector)) {
      const area = el.getBoundingClientRect()
      if (area.bottom > bounds.top && (!bounds.height || area.top < bounds.bottom)) return el
    }
  }
  // Restrict geometry checks to one section. Read the underlying guide,
  // never textContent that could also contain controls or another pane.
  const part =
    !selection && row
      ? visible(row, '.gp-summary, .gp-intro, [data-guide-block], .gp-term, .gp-skipped')
      : undefined
  const body =
    part?.dataset.guideBlock !== undefined ? part : part && row && visible(row, '[data-guide-block]')
  const block = body && round.blocks[Number(body.dataset.guideBlock)]
  const source = selection ?? block ?? focus
  const excerpt = part && pieceTargets.get(part)?.text
  const paragraph = block && block.text.length > 1800 && body ? visible(body, '.gp-copy') : undefined
  const text =
    selection?.text ??
    [
      excerpt,
      block?.extra ? '【Agent 补充】' : '',
      block?.title,
      (paragraph && pieceTargets.get(paragraph)?.text) ?? block?.text ?? (!excerpt && focus.text),
    ]
      .filter(Boolean)
      .join('\n')
  const same = position?.chapter === focus.chapter && position.round === focus.round
  return {
    chapter: focus.chapter,
    chapterTitle: chapter.source.title,
    chapterIndex,
    round: focus.round,
    roundTitle: round.title,
    roundIndex: page.index,
    offset: same ? position.offset : 0,
    file: chapterName(chapter, chapterIndex),
    text: text.slice(0, 1800).toWellFormed(),
    ...(selection && { selection: true }),
    refs: source.refs.slice(0, 4).flatMap((p) => {
      const current = sections[p.section]?.text
      const hit = current ? relocate(p, current) : p
      if (!hit || hit.start >= hit.end) return []
      return [{ section: hit.section, start: hit.start, end: hit.end }]
    }),
  }
}

export function GuidePages(props: PagesProps) {
  const {
    guide,
    sections,
    prefs = defaultPrefs,
    fontSize,
    onMark,
    onAsk,
    onSource,
    onDepth,
    onExpand,
    onPlan,
    expanding,
    onPosition,
    onReading,
    compact,
    busy,
    jump,
  } = props
  const pages = useMemo(() => guideLeaves(guide.chapters), [guide.chapters])
  const shell = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ el: HTMLElement; top: number }>(undefined)
  const pos = useRef<GuidePosition | undefined>(guide.position)
  const [place, setPlace] = useState(guide.position)
  const index = guideLeafIndex(pages, place)
  const [picked, pick] = useState<Picked>()
  const [narrow, resize] = useState(compact)
  const [folded, fold] = useState(false)
  const [drawer, open] = useState(false)
  const visible = narrow ? drawer : !folded
  const ready = guide.chapters.filter((c) => c.rounds && !c.partial).length
  const hasPartial = guide.chapters.some((c) => !!c.partial?.rounds.length)
  const activity = useMemo(() => {
    if (!busy || !props.progress) return
    const map = new Map<string, string>()
    for (const index of props.progress.queued ?? []) {
      const queued = guide.chapters[index]
      if (queued) map.set(queued.source.id, '排队中')
    }
    for (const i of props.active ?? []) {
      const ch = guide.chapters[i]
      if (ch) map.set(ch.source.id, '生成中')
    }
    for (const step of props.progress.steps) {
      const ch = guide.chapters[step.index]
      if (ch) map.set(ch.source.id, step.kind + '中')
    }
    return map
  }, [busy, props.progress, props.active, guide.chapters])
  useLayoutEffect(() => {
    if (compact || !narrow) open(false)
  }, [compact, narrow])
  // Typing in the adjacent chat must not re-render the entire book.
  const actions = useRef({ onMark, onAsk, onSource, onDepth, onExpand, onPlan, onPriority: props.onPriority })
  useLayoutEffect(() => {
    actions.current = { onMark, onAsk, onSource, onDepth, onExpand, onPlan, onPriority: props.onPriority }
  })
  const tools = useMemo<Tools>(() => {
    const marks = new Set<string>()
    const byRound = new Map<string, Set<string>>()
    for (const m of guide.marks) {
      const token = m.key + '\0' + m.text,
        key = m.chapter + ':' + m.round + ':r'
      marks.add(token)
      const group = byRound.get(key) ?? new Set<string>()
      group.add(token)
      byRound.set(key, group)
    }
    return {
      byRound,
      onMark: (f) => actions.current.onMark(f),
      onAsk: (f) => actions.current.onAsk(f),
      onSource: (r) => actions.current.onSource(r),
      onDepth: (i) => actions.current.onDepth(i),
      onExpand: onExpand ? (i, r) => actions.current.onExpand?.(i, r) : undefined,
      expanding,
      onPlan: onPlan ? () => actions.current.onPlan?.() : undefined,
      busy,
      lockPlan: props.lockPlan,
      sections,
      jump,
      marked: (f) => marks.has(f.key + '\0' + f.text),
    }
  }, [guide.marks, busy, sections, jump, props.lockPlan, !!onExpand, expanding, !!onPlan])
  // Jump and selection changes publish immediately. Sample the live scroll
  // position at most once per 160 ms, including during uninterrupted scroll.
  const schedule = useRef<() => void>(undefined)
  useEffect(() => () => onReading?.(null), [onReading])
  useEffect(() => {
    if (!onReading) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const publish = () => {
      timer = undefined
      if (root.current) onReading(readingSignal(root.current, pages, sections, pos.current, picked?.focus))
    }
    publish()
    schedule.current = () => {
      timer ??= setTimeout(publish, 160)
    }
    return () => {
      clearTimeout(timer)
      schedule.current = undefined
    }
  }, [onReading, pages, sections, index, picked])
  const selectPage = (i: number, offset: number) => {
    const page = pages[i]
    if (!page) return
    const p = { chapter: page.focus.chapter, round: page.focus.round, offset }
    const previous = pos.current
    if (p.chapter !== previous?.chapter || p.round !== previous.round) setPlace(p)
    pos.current = p
    if (previous && p.chapter !== previous.chapter && page.chapter.partial)
      actions.current.onPriority?.(page.chapterIndex)
    if (p.chapter !== previous?.chapter || p.round !== previous.round || p.offset !== previous.offset) {
      onPosition(p)
      schedule.current?.()
    }
  }
  const programmatic = useRef<number | undefined>(undefined)
  const restored = useRef<HTMLElement | undefined>(undefined)
  function positionAt(box: HTMLElement, el: HTMLElement, offset: number) {
    // Off-screen chapters may still report their estimated height. Force layout
    // of the one destination before converting the saved fraction into pixels.
    if (restored.current && restored.current !== el) {
      restored.current.style.removeProperty('content-visibility')
      restored.current = undefined
    }
    if (offset > 0 && pages.length >= 24) {
      // Keep at most one round pinned. Clearing it on the same frame can cause
      // Chromium to restore its placeholder before the first intersection.
      restored.current = el
      el.style.contentVisibility = 'visible'
    }
    box.scrollTop = el.offsetTop + el.offsetHeight * offset
  }
  function move(i: number, offset = 0) {
    const box = root.current
    const el = box?.querySelector<HTMLElement>('[data-guide-index="' + i + '"]')
    if (!box || !el) return
    anchor.current = undefined
    positionAt(box, el, offset)
    selectPage(i, offset)
    open(false)
    pick(undefined)
  }
  function prioritize(id: string) {
    const i = guide.chapters.findIndex((c) => c.source.id === id)
    if (i >= 0 && activity?.has(id)) props.onPriority?.(i)
  }
  function resume(p?: GuidePosition) {
    const i = guideLeafIndex(pages, p)
    move(i, p && pages[i]?.focus.round === p.round ? p.offset : 0)
  }
  const revision = pages.map((p) => p.focus.key + ':' + p.focus.text.length).join('|')
  // Keep the first visible paragraph stable when an excerpt opens or the
  // width changes. A passive reflow must not dismiss a selection or the TOC.
  function reflow() {
    const box = root.current
    if (!box) return
    const before = box.scrollTop
    const a = anchor.current
    if (a && box.contains(a.el)) {
      box.scrollTop += a.el.getBoundingClientRect().top - box.getBoundingClientRect().top - a.top
    } else {
      const current = pos.current
      const i = guideLeafIndex(pages, current)
      const el = box.querySelector<HTMLElement>('[data-guide-index="' + i + '"]')
      if (el) positionAt(box, el, current && pages[i]?.focus.round === current.round ? current.offset : 0)
    }
    if (before !== box.scrollTop) programmatic.current = box.scrollTop
    if (box.clientHeight) scroll(true)
  }
  useLayoutEffect(reflow, [revision, fontSize, compact, visible && !narrow])
  useLayoutEffect(() => {
    if (!jump) return
    resume(jump)
    if (jump.key && jump.text) {
      const box = root.current!
      const clear = jumpToPart(box, { key: jump.key, text: jump.text })
      if (clear && box.clientHeight) scroll()
      return clear
    }
  }, [jump?.seq, jump?.key, jump?.text])
  useLayoutEffect(() => {
    const box = shell.current!
    if (typeof ResizeObserver === 'undefined') return
    const viewport = root.current!
    const observer = new ResizeObserver(() => {
      resize(box.clientWidth < 760 || window.innerWidth <= 980)
      reflow()
    })
    observer.observe(box)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    return () => observer.disconnect()
  }, [revision])
  useLayoutEffect(
    () => showGuideSelections(root.current!, guide.marks),
    [pages, guide.marks, guide.marks.length],
  )
  useEffect(() => {
    if (!picked && !drawer) return
    const clear = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.gp-pick')) pick(undefined)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        pick(undefined)
        open(false)
      }
    }
    window.addEventListener('pointerdown', clear)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', clear)
      window.removeEventListener('keydown', key)
    }
  }, [picked, drawer])
  function scroll(passive = false) {
    if (!passive) pick(undefined)
    const el = root.current!,
      list = el.firstElementChild!.children
    if (!list.length) return
    let low = 0,
      high = list.length
    while (low + 1 < high) {
      const m = Math.floor((low + high) / 2)
      if ((list[m] as HTMLElement).offsetTop <= el.scrollTop + 1) low = m
      else high = m
    }
    const page = list[low] as HTMLElement
    if (progress.current) {
      const distance = el.scrollHeight - el.clientHeight
      const fraction = distance > 0 ? clamp(el.scrollTop / distance) : 1
      progress.current.style.width = fraction * 100 + '%'
      progress.current.setAttribute('aria-valuenow', String(Math.round(fraction * 100)))
    }
    const top = el.getBoundingClientRect().top
    // At a section boundary the title sits below a variable top inset (cqh).
    // Pin the section, not the title: resizing must never reveal the previous
    // section and persist it as the current one. In the middle of prose keep
    // the paragraph crossing the top edge stable when earlier blocks grow.
    anchor.current = { el: page, top: page.getBoundingClientRect().top - top }
    if (el.scrollTop > page.offsetTop + 1) {
      for (const part of page.querySelectorAll<HTMLElement>('[data-guide-text]')) {
        const bounds = part.getBoundingClientRect()
        if (!bounds.height) continue
        if (bounds.top > top) break
        if (bounds.bottom > top) {
          anchor.current = { el: part, top: bounds.top - top }
          break
        }
      }
    }
    selectPage(low, clamp((el.scrollTop - page.offsetTop) / Math.max(1, page.offsetHeight)))
  }
  const choose = () => {
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const focus = selectedFocus(root.current!, range, pages, sections)
    if (!focus) return
    const rect = range.getBoundingClientRect()
    const host = shell.current!.getBoundingClientRect()
    const x = clamp((rect.left + rect.right) / 2 - host.left, 94, host.width - 94)
    const y = clamp(
      rect.top - host.top > 50 ? rect.top - host.top - 48 : rect.bottom - host.top + 6,
      4,
      host.height - 50,
    )
    pick({ x, y, focus })
  }
  const usePick = (action: PagesProps['onAsk']) => {
    if (picked) action(picked.focus)
    window.getSelection()?.removeAllRanges()
    pick(undefined)
  }
  const pWidth = pageWidthPercent(prefs)
  const vars = {
    '--gp-size': fontSize + 'px',
    '--gp-face': font[prefs.font] || font.serif,
    '--gp-leading': prefs.leading,
    '--gp-gap': prefs.gap + 'em',
    '--gp-indent': prefs.indent ? '2em' : '0',
    '--gp-align': prefs.justify ? 'justify' : 'start',
    '--gp-width': pWidth ? pWidth + '%' : prefs.width + 'px',
  } as CSSProperties
  return (
    <div
      className={'gp-pages' + (compact ? ' gp-compact' : '') + (narrow ? ' gp-narrow' : '')}
      ref={shell}
      style={vars}
    >
      {narrow && drawer && <button className="gp-shield" aria-label="关闭目录" onClick={() => open(false)} />}
      {visible && (
        <Contents
          pages={pages}
          chapters={selectedGuideChapters(guide)}
          current={index}
          activity={activity}
          go={move}
          stream={props.stream}
          prioritize={props.onPriority ? prioritize : undefined}
          close={() => (narrow ? open(false) : fold(true))}
        />
      )}
      <div className="gp-main">
        <div
          className="gp-paper"
          ref={root}
          tabIndex={0}
          role="region"
          aria-label="连续阅读"
          onScroll={(event) => {
            const passive = programmatic.current === event.currentTarget.scrollTop
            programmatic.current = undefined
            scroll(passive)
            if (passive && picked) choose()
          }}
          onMouseUp={choose}
          onKeyUp={(e) => {
            if (e.shiftKey) choose()
          }}
        >
          <Sheet pages={pages} tools={tools} end={props.end} additions={props.additions} />
          {!pages.length && <p className="empty">章节写好后会在这里显示。</p>}
        </div>
        <div className="gp-foot">
          <button
            className="gp-text-btn"
            aria-expanded={visible}
            onClick={() => {
              if (!visible) props.onContents?.()
              if (narrow) open(!drawer)
              else fold(!folded)
            }}
          >
            <ListTree />
            目录
          </button>
          <div className="gp-turn">
            <button
              className="gp-text-btn"
              disabled={index <= 0}
              onClick={() => move(index - 1)}
              aria-label="上一节"
            >
              <ArrowLeft />
              <span>上一节</span>
            </button>
            <span title="可阅读的小节">
              {index + 1} / {pages.length}
            </span>
            <button
              className="gp-text-btn"
              disabled={index < 0 || index >= pages.length - 1}
              onClick={() => move(index + 1)}
              aria-label="下一节"
            >
              <span>下一节</span>
              <ArrowRight />
            </button>
          </div>
          {!visible && props.fastRead ? (
            props.fastRead
          ) : (
            <span className="gp-running ellip">
              {!hasPartial && ready < guide.chapters.length && (
                <>
                  已写 {ready} / {guide.chapters.length} 章{' · '}
                </>
              )}
              {pages[index]?.round.title}
            </span>
          )}
          <div
            className="gp-line"
            ref={progress}
            role="progressbar"
            aria-label="讲解阅读进度"
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>
      </div>
      {picked && (
        <div
          className="gp-pick"
          style={{ left: picked.x, top: picked.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {picked.focus.text.length > 140000 ? (
            '选文过长，请缩小范围'
          ) : (
            <>
              <button onClick={() => usePick(onMark)}>
                {tools.marked(picked.focus) ? (
                  <>
                    <Check />
                    取消标记选文
                  </>
                ) : (
                  <>
                    <Plus />
                    标记选文
                  </>
                )}
              </button>
              <button onClick={() => usePick(onAsk)}>
                <MessageCircle />
                提问
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
