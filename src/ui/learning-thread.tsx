import { createPortal } from 'react-dom'
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  History,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CirclePause,
  CircleAlert,
  Copy,
  CornerDownRight,
  Eye,
  FileText,
  GitBranch,
  Globe,
  Link2,
  MessagesSquare,
  Network,
  NotebookPen,
  PenLine,
  Plus,
  Quote,
  RotateCcw,
  Sparkles,
  Square,
  Columns2 as ColumnsIcon,
  X,
} from 'lucide-react'
import {
  branchInput,
  byID,
  forkMaterial,
  history,
  lastOrigin,
  rememberBranch,
  requestFor,
  type Origin,
  type StudyTurn,
  type Topic,
  type Material,
} from '../core/learning'
import { related } from '../core/learning-graph'
import { displayModel, levelNames, requestDefaults } from '../core/models'
import { clamp, errText, providerName } from '../core/types'
import { Icon, Modal, writeClipboard } from './components'
import { Answer } from './answer'
import { FocusPane, ProgressButton, interruption } from './learning-map'
import { learning, nextTopic, pending, studyDefaults, type StudyControls } from './learning-state'
import { ConceptLinks } from './learning-next'
import { answerSelection, guardQuestionPaste, questionLimit, refillQuestion } from './learning-editing'

type Props = { c: StudyControls }
const Rich = memo(function Rich({ answer, web }: { answer: string; web?: boolean }) {
  return <Answer saved turn={{ answer, refs: [], web }} locate={() => {}} />
})
type Picked = { quote: string; offset: number; x: number; y: number }
function readPick(scope: HTMLElement): Picked | undefined {
  const root = scope.querySelector('.answer') ?? scope
  const selected = answerSelection(root, getSelection())
  if (!selected) return
  const { range, quote, offset } = selected
  const rect = range.getBoundingClientRect()
  return {
    quote,
    offset,
    x: clamp((rect.left + rect.right) / 2, 80, innerWidth - 80),
    y: clamp(rect.top > 108 ? rect.top - 44 : rect.bottom + 8, 60, innerHeight - 48),
  }
}
// One listener per learning room, regardless of the number of visible answers.
// The pointer may be released outside the answer where the range started.
const pickers = new WeakMap<Element, () => void>()
export function useStudySelection() {
  useEffect(() => {
    let dragging = false
    let previous: Element | undefined
    const down = () => {
      dragging = true
    }
    const choose = () => {
      if (dragging) return
      const sel = getSelection()
      const anchor = sel?.anchorNode
      const start = anchor instanceof Element ? anchor : anchor?.parentElement
      const current = sel && !sel.isCollapsed ? (start?.closest('.learn-pickable') ?? undefined) : undefined
      if (previous && previous !== current) pickers.get(previous)?.()
      previous = current
      if (current) pickers.get(current)?.()
    }
    const release = () => {
      dragging = false
      choose()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    document.addEventListener('selectionchange', choose)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      document.removeEventListener('selectionchange', choose)
    }
  }, [])
}
function Selection({
  children,
  branch,
  highlight,
}: {
  children: ReactNode
  branch?: (q: string, i: number) => void
  highlight?: Origin
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pick, set] = useState<Picked>()
  useEffect(() => {
    if (!pick) return
    const clear = () => set(undefined)
    const reposition = () => {
      if (!ref.current) return
      const next = readPick(ref.current)
      if (!next || next.quote !== pick.quote) clear()
      else if (next.x !== pick.x || next.y !== pick.y) set(next)
    }
    const out = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.learn-selection')) clear()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear()
    }
    window.addEventListener('pointerdown', out)
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', out)
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('keydown', escape)
    }
  }, [pick])
  useLayoutEffect(() => {
    if (!highlight?.quote || !ref.current || !CSS.highlights) return
    const root = ref.current.querySelector('.answer') ?? ref.current
    const text = root.textContent ?? ''
    const quote = highlight.quote
    const start =
      highlight.offset != null && text.startsWith(quote, highlight.offset)
        ? highlight.offset
        : text.indexOf(quote)
    if (start < 0) return
    const end = start + quote.length
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const range = new Range()
    let offset = 0
    while (walker.nextNode()) {
      const t = walker.currentNode
      const next = offset + (t.textContent ?? '').length
      if (start >= offset && start < next) range.setStart(t, start - offset)
      if (end <= next) {
        range.setEnd(t, end - offset)
        break
      }
      offset = next
    }
    const marks = CSS.highlights.get('learning-origin') ?? new Highlight()
    marks.add(range)
    CSS.highlights.set('learning-origin', marks)
    const frame = requestAnimationFrame(() => {
      const box = range.getBoundingClientRect()
      const pane = root.closest('.learn-paper')
      if (pane && box.height > 0)
        pane.scrollTop += box.top - pane.getBoundingClientRect().top - pane.clientHeight * 0.35
    })
    return () => {
      marks.delete(range)
      if (!marks.size) CSS.highlights.delete('learning-origin')
      cancelAnimationFrame(frame)
    }
  }, [highlight])
  const enabled = !!branch
  const choose = () => {
    if (ref.current && enabled) set(readPick(ref.current))
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    pickers.set(el, () => set(readPick(el)))
    return () => {
      pickers.delete(el)
    }
  }, [enabled])
  return (
    <div
      className={branch ? 'learn-pickable' : undefined}
      ref={ref}
      onMouseUp={choose}
      onKeyUp={(e) => {
        if (e.key.startsWith('Arrow')) choose()
      }}
    >
      {children}
      {pick &&
        branch &&
        createPortal(
          <button
            className="learn-selection row"
            style={{ left: pick.x, top: pick.y }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              branch(pick.quote, pick.offset)
              getSelection()?.removeAllRanges()
              set(undefined)
            }}
          >
            <GitBranch />
            从选文分支
          </button>,
          ref.current!.closest('.learn-room')!,
        )}
    </div>
  )
}
function pickFrom(c: StudyControls, n: Topic, origin: Origin) {
  return (quote: string, offset: number) => {
    if (quote.length > 16000) {
      c.g.toast('选文超过 16,000 字，请缩短范围。')
      return
    }
    c.arm(n, { ...origin, quote, offset })
  }
}
function Children({ c, list }: { c: StudyControls; list: Topic[] }) {
  const [show, set] = useState(false)
  if (!list.length) return null
  return (
    <>
      <button className="learn-btn" aria-expanded={show} onClick={() => set(!show)}>
        {show ? <ChevronDown /> : <ChevronRight />}
        {list.length} 个分支
      </button>
      {show && (
        <div className="learn-children">
          {list.map((t) => (
            <button key={t.id} title={t.name} className="learn-btn" onClick={() => c.go(t)}>
              {t.done ? <Check /> : <CornerDownRight />}
              <span className="ellip">{t.name}</span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}
function Exchange({
  c,
  t,
  parent,
  reference = false,
  highlight,
}: {
  c: StudyControls
  t: StudyTurn
  parent: Topic
  reference?: boolean
  highlight?: Origin
}) {
  const { s, g } = c
  const origin = { at: t.id, snapshot: true }
  const issue = interruption(t)
  const settings = requestDefaults(g.agent)
  const retryable =
    issue &&
    !reference &&
    c.n === parent &&
    !parent.done &&
    parent.turns.at(-1) === t &&
    !g.agent.alwaysPreview &&
    t.trimmed === false &&
    !t.web &&
    !c.web &&
    !c.fork &&
    !c.anchored &&
    t.material === parent.material &&
    t.provider === g.agent.provider &&
    t.model === settings.model &&
    t.effort === settings.effort
  const retry = () => {
    // Use a detached buffer. The user may already be composing a different
    // question with its own references, and a retry must not consume it.
    const buffer = { draft: t.question, refs: [...t.refs], origin: t.focus ?? {} }
    try {
      if (requestFor(s, parent, t.question, undefined, buffer.refs, t.focus).trimmed)
        return g.toast('上下文需要节选，请点「重新编辑」核对后发送。')
      void learning
        .send(s, parent, t.question, { provider: t.provider, ...settings, web: false }, buffer, t.focus)
        .catch((e) => g.toast(errText(e)))
    } catch (e) {
      g.toast(errText(e))
    }
  }
  const eligible = !parent.done && t.state === 'done' && s.nodes.includes(parent)
  const branches = !reference ? s.nodes.filter((k) => k.parent === parent.id && k.origin?.at === t.id) : []
  const record = () => {
    const heading = t.question.split(/\r?\n/u, 1)[0]
    const text =
      (parent.insight ? parent.insight + '\n\n' : '') +
      '## ' +
      heading +
      '\n\n' +
      (heading === t.question ? '' : t.question + '\n\n') +
      (t.focus?.quote ? '> ' + t.focus.quote.replaceAll('\n', '\n> ') + '\n\n' : '') +
      '**' +
      providerName[t.provider] +
      ' 回答摘录**\n\n' +
      t.answer
    if (text.length > 2000000) {
      g.toast('笔记已超过 200 万字。')
      return
    }
    parent.insight = text
    c.save()
    c.dialog('notes')
  }
  return (
    <article className="learn-exchange" data-turn={t.id}>
      {t.focus?.quote && (
        <blockquote className="learn-cut" aria-label="本轮选文">
          {t.focus.quote}
        </blockquote>
      )}
      <div className="learn-question">{t.question}</div>
      {!!t.refs.length && (
        <div className="learn-sources row">
          {t.refs.map((r, i) => {
            const s = learning.spaces.find((s) => s.id === r.space)
            const n = s && byID(s, r.node)
            return (
              <button
                className="learn-btn"
                key={i}
                title={r.name}
                disabled={!s || !n}
                onClick={() => s && n && c.open(s, n)}
              >
                <Quote />
                <span className="ellip">{r.name}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className="row learn-agent">
        <i>
          <Sparkles />
        </i>
        <b>{providerName[t.provider]}</b>
        <small className="ellip">{t.actualModel || t.model}</small>
        {t.web && <Globe />}
        {t.trimmed && <small>已节选</small>}
        {t.state === 'pending' && <small role="status">正在回答…</small>}
      </div>
      {t.answer && (
        <Selection branch={eligible ? pickFrom(c, parent, origin) : undefined} highlight={highlight}>
          <Rich answer={t.answer} web={t.web} />
        </Selection>
      )}
      {issue === '生成失败' ? (
        <div className="learn-outcome learn-trouble" role="alert">
          <CircleAlert />
          <div>
            <strong>生成失败</strong>
            {t.error}
          </div>
        </div>
      ) : (
        issue && (
          <div className="learn-outcome learn-paused" role="status">
            <CirclePause />
            {t.error}
          </div>
        )
      )}
      <div className="learn-exchange-tools">
        {eligible && (
          <button className="learn-btn" onClick={() => c.arm(parent, origin)}>
            <GitBranch />
            {reference ? '从原回答分支' : '从这里分支'}
          </button>
        )}
        {retryable && (
          <button className="learn-btn" title={'再次发送给 ' + providerName[t.provider]} onClick={retry}>
            <RotateCcw />
            {issue === '已停止' ? '重新生成' : '重试'}
          </button>
        )}
        {t.state === 'error' && !reference && !parent.done && (
          <button
            className="learn-btn"
            onClick={() => {
              const anchored = t.focus && branchInput(parent, t.focus)
              const buffer = anchored ?? parent
              if (!refillQuestion(buffer, t, (message) => window.confirm(message))) return
              if (anchored) {
                rememberBranch(parent, anchored)
                c.arm(parent, anchored.origin, true)
              } else c.disarm()
              c.useWeb(!!t.web && g.agent.provider === 'claude')
              if (t.web && g.agent.provider !== 'claude')
                g.toast('原问题使用了 Claude 联网查证。当前模型未开启联网，请在模型设置中核对。')
              c.save()
              document.querySelector<HTMLTextAreaElement>('.learn-compose textarea')?.focus()
            }}
          >
            <PenLine />
            重新编辑
          </button>
        )}
        {t.state !== 'pending' && !!t.answer && (
          <Icon name="复制回答" onClick={() => void writeClipboard(t.answer, g)}>
            <Copy />
          </Icon>
        )}
        {t.state === 'done' && !reference && (
          <Icon name="摘入笔记" onClick={record}>
            <NotebookPen />
          </Icon>
        )}
        {t.state === 'pending' && (reference || c.fork) && (
          <button className="learn-btn" onClick={() => learning.cancel(t)}>
            <Square />
            停止这条回答
          </button>
        )}
        <Children c={c} list={branches} />
      </div>
    </article>
  )
}

function Relations({ c }: Props) {
  const links = related(learning.spaces, c.s, c.n)
  if (!links.length) return null
  return (
    <div className="learn-related row">
      {links.map((l) => (
        <button
          className="learn-btn"
          key={l.id}
          aria-label={'跳转到 ' + l.node.name}
          title={l.label + ' · ' + l.space.nodes[0].name}
          onClick={() => c.open(l.space, l.node)}
        >
          <Link2 />
          {l.label}
          <span className="ellip">{l.node.name}</span>
          <ArrowUpRight />
        </button>
      ))}
    </div>
  )
}
function Subject({ c }: Props) {
  const { n, s } = c
  const parent = n.parent ? byID(s, n.parent) : undefined
  return (
    <>
      <div className="learn-subject row">
        <button className="row" aria-label="重命名问题" title="重命名问题" onClick={() => c.dialog('rename')}>
          <h1 title={n.name}>{n.name}</h1>
          <PenLine />
        </button>
        <div className="row">
          <Icon name="关联问题" onClick={() => c.dialog('links')}>
            <Link2 />
          </Icon>
          <button
            className="learn-btn learn-check"
            aria-label={n.done ? '重新打开' : '标为弄懂'}
            title={n.done ? '重新打开' : '标为弄懂'}
            disabled={!!pending(n)}
            aria-pressed={n.done}
            onClick={() => c.toggleDone(n)}
          >
            {n.done ? <RotateCcw /> : <CircleCheck />}
            <span>{n.done ? '重新打开' : '标为弄懂'}</span>
          </button>
        </div>
      </div>
      {n.origin?.quote && (
        <button className="learn-quote" title="在左侧查看分叉位置" onClick={() => c.compare()}>
          <span>
            <Quote />
            {n.origin.source ? '材料选文' : parent?.name}
          </span>
          <p>{n.origin.quote}</p>
        </button>
      )}
      <Relations c={c} />
      <ConceptLinks c={c} />
      <div className="learn-exchange-tools">
        <Children c={c} list={s.nodes.filter((k) => k.parent === n.id && !k.origin?.at)} />
      </div>
    </>
  )
}
function Compose({ c }: Props) {
  const { s, n, input, fork, g } = c
  const box = useRef<HTMLTextAreaElement>(null)
  const live = pending(n)
  const stopping = live && !fork
  const next = nextTopic(s, n)
  const attached = fork ? forkMaterial(n, fork) : n.material
  const material = s.materials.find((t) => t.id === attached)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const resize = () => {
      el.style.height = '1px'
      const limit = Math.max(70, innerHeight * 0.19) / (el.currentCSSZoom || 1)
      el.style.height = Math.min(el.scrollHeight + 3, limit) + 'px'
    }
    resize()
    let width = el.parentElement!.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.parentElement && width !== el.parentElement.clientWidth) {
        width = el.parentElement.clientWidth
        resize()
      }
    })
    observer.observe(el.parentElement!)
    return () => observer.disconnect()
  }, [input.draft, n.done, fork, c.prefs, c.single])
  if (n.done)
    return (
      <div className="learn-rest row">
        <Check />
        <span>{next ? '已弄懂，记录会保留。' : '所有问题都已弄懂。'}</span>
        {next ? (
          <button className="learn-btn" title={next.name} onClick={() => c.go(next)}>
            下一个问题 <ChevronRight />
          </button>
        ) : (
          <>
            <button className="learn-btn" onClick={() => c.dialog('notes')}>
              查看笔记
            </button>
            {c.concepts.map && (
              <button className="learn-btn" onClick={() => c.dialog('concepts')}>
                下一步学什么 <ChevronRight />
              </button>
            )}
          </>
        )}
      </div>
    )
  const at = fork?.at ? n.turns.findIndex((t) => t.id === fork.at) + 1 : 0
  return (
    <div className="learn-compose">
      <div className={'learn-input' + (fork ? ' armed' : '')}>
        {!fork && c.anchored && (
          <div className="row learn-fork-line">
            <PenLine />
            <span className="ellip" title={c.focus?.quote}>
              {c.focus ? '本轮选文 · “' + c.focus.quote + '”' : '将这份分支草稿发到当前对谈'}
            </span>
            {c.focus && (
              <Icon name="移除本轮选文" onClick={c.omitFocus}>
                <X />
              </Icon>
            )}
            <button type="button" className="learn-btn" onClick={c.disarm}>
              收起草稿
            </button>
          </div>
        )}
        {fork && (
          <div className="row learn-fork-line">
            <GitBranch />
            <span className="ellip">
              {fork.source ? '从材料' : at ? '从第 ' + at + ' 条回答' : '从「' + n.name + '」'}分支
              {fork.quote ? ' · “' + fork.quote + '”' : ' · 首问'}
            </span>
            <button
              className="learn-btn"
              disabled={!input.draft.trim()}
              aria-label="先建分支，不发送"
              title="只在图上放一个待探索的问题，不发送给模型"
              onClick={c.park}
            >
              存为待探索
            </button>
            <Icon name="取消新分支" onClick={c.disarm}>
              <X />
            </Icon>
          </div>
        )}
        {(material || input.refs.length > 0 || c.web) && (
          <div className="learn-attachments row">
            {material && (
              <button
                className="learn-btn"
                title={material.title}
                onClick={() => c.dialog(fork?.snapshot || fork?.source ? 'context' : 'material')}
              >
                <FileText />
                <b>{n.parent && byID(s, n.parent)?.material === attached ? '继承材料' : '材料'}</b>
                <span className="ellip">
                  {c.approvedExcerpt ? '已核对节选 · ' : ''}
                  {material.title}
                </span>
              </button>
            )}
            {input.refs.map((r, i) => (
              <div className="learn-pill row" key={r.space + r.node}>
                <b>引用对谈</b>
                <button title={r.name} className="ellip" onClick={() => c.dialog('refs')}>
                  {r.name}
                </button>
                <Icon
                  name={'移除引用 ' + r.name}
                  onClick={() => {
                    input.refs.splice(i, 1)
                    c.saveInput()
                  }}
                >
                  <X />
                </Icon>
              </div>
            ))}
            {c.web && (
              <button className="learn-btn" onClick={() => c.useWeb(false)}>
                <Globe />
                本轮联网
                <X />
              </button>
            )}
          </div>
        )}
        <textarea
          aria-label="输入问题"
          ref={box}
          value={input.draft}
          maxLength={questionLimit}
          onPaste={(e) => guardQuestionPaste(e, (message) => g.toast(message))}
          rows={2}
          onChange={(e) => {
            input.draft = e.target.value
            c.saveInput(true)
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault()
              if (!stopping) c.send()
            }
          }}
          placeholder={
            fork
              ? '输入新分支的第一个问题…'
              : n.turns.length
                ? '继续问「' + Array.from(n.name).slice(0, 22).join('') + '」…'
                : '在「' + Array.from(n.name).slice(0, 22).join('') + '」中提问…'
          }
        />
        <div className="row learn-controls">
          <button
            className="learn-btn"
            aria-label="继续对谈"
            aria-pressed={!fork}
            onClick={() => {
              c.mode(false)
              box.current?.focus()
            }}
          >
            <MessagesSquare />
            <span>继续对谈</span>
          </button>
          <button
            className="learn-btn"
            aria-label="新开分支"
            aria-pressed={!!fork}
            onClick={() => {
              c.mode(true)
              box.current?.focus()
            }}
          >
            <GitBranch />
            <span>新开分支</span>
          </button>
          {c.prefs.stacked && !c.single && (
            <button className="learn-btn" aria-label="模型设置" onClick={() => c.dialog('model')}>
              <Sparkles />
              {providerName[g.agent.provider]}
              <ChevronDown />
            </button>
          )}
          <Icon name="引用对谈" onClick={() => c.dialog('refs')}>
            <Quote />
          </Icon>
          {!fork && !c.anchored && !!n.forkDrafts?.length && (
            <button
              type="button"
              className="learn-btn learn-draft-link"
              title="继续写此前暂存的分支首问"
              aria-label="分支草稿"
              onClick={() => c.dialog('drafts')}
            >
              <PenLine />
              <span>分支草稿</span>
              {n.forkDrafts.length}
            </button>
          )}
          <span style={{ flex: 1 }} />
          {stopping ? (
            <Icon name="停止生成" className="learn-submit" onClick={() => learning.cancel(live)}>
              <Square />
            </Icon>
          ) : (
            <Icon
              className="learn-submit"
              name={fork ? '发送并创建分支' : '发送问题'}
              disabled={!input.draft.trim()}
              onClick={() => c.send()}
            >
              <ArrowUp />
            </Icon>
          )}
        </div>
      </div>
      <div className="learn-meta row">
        <button
          className="learn-btn"
          aria-label="模型设置"
          title="模型和推理强度"
          onClick={() => c.dialog('model')}
        >
          <Sparkles />
          <span className="ellip">
            {providerName[g.agent.provider]}
            {g.agent.model ? ' · ' + g.agent.model : ''}
          </span>
          <ChevronDown />
        </button>
        <span style={{ flex: 1 }} />
        <span>{fork ? '↵ 发送并创建' : '↵ 发送'}　⇧ ↵ 换行</span>
      </div>
    </div>
  )
}

// Use unzoomed pane width for both text and diagrams. Optional text reflow
// keeps the reading column within the pane without shrinking the diagram.
function StudyPage({ c, children }: Props & { children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null)
  const width = c.prefs.width
  useLayoutEffect(() => {
    const paper = page.current!
    const host = paper.parentElement!
    const measure = () => {
      const available = host.clientWidth
      // Wide pages open at a readable line length. The slider can still
      // expand that column smoothly to the whole pane.
      const standard = studyDefaults.width
      const normal = Math.min((available * standard) / 100, 760)
      const requested =
        width <= standard
          ? (normal * width) / standard
          : normal + ((available - normal) * (width - standard)) / (100 - standard)
      const basis = Math.min(available - 24, Math.max(146, requested))
      paper.style.setProperty('--study-basis', Math.max(1, basis) + 'px')
      paper.style.setProperty('--study-height', host.clientHeight + 'px')
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [width])
  return (
    <div ref={page} className="learn-reading" data-proportional={c.prefs.proportional || undefined}>
      {children}
    </div>
  )
}
function Ancestors({
  c,
  entries,
  compare = false,
}: Props & {
  entries: ReturnType<typeof history>
  compare?: boolean
}) {
  if (!entries.length) return null
  return (
    <div className="learn-ancestors" aria-label="上级对谈记录">
      {entries.map(({ node, origin, turns }, i) => (
        <section key={node.id} className="learn-ancestor">
          <div className="row learn-ancestor-name">
            <GitBranch />
            <button className="ellip" title={'进入对谈 · ' + node.name} onClick={() => c.go(node)}>
              {node.name}
            </button>
            <span>{turns.length} 轮</span>
            <Icon name={'进入上级对谈 ' + node.name} onClick={() => c.go(node)}>
              <ArrowUpRight />
            </Icon>
          </div>
          {turns.map((t) => (
            <Exchange
              key={t.id}
              c={c}
              t={t}
              parent={node}
              reference
              highlight={
                (!compare || i === entries.length - 1) && origin?.at === t.id && !origin.source
                  ? origin
                  : undefined
              }
            />
          ))}
          {!turns.length && <p className="hint">分支创建时还没有完整回答。</p>}
          {origin?.quote && i < entries.length - 1 && (
            <blockquote className="learn-cut">{origin.quote}</blockquote>
          )}
        </section>
      ))}
    </div>
  )
}
export function Thread({ c, back }: Props & { back?: () => void }) {
  const { n, s } = c
  const path = history(s, n)
  const parents = path.slice(0, -1)
  const inherited = parents.reduce((count, item) => count + item.turns.length, 0)
  const [readingBack, lookBack] = useState(false)
  const inHistory = useRef(false)
  const localPosition = useRef(0)
  // Diagrams can make a saved offset unreachable until a later layout.
  // Ignore only the browser's own clamp, not a reader scrolling away.
  const clampedTop = useRef<number>(undefined)
  const restoreTop = (el: HTMLElement, desired: number) => {
    el.scrollTop = desired
    clampedTop.current = el.scrollTop + 1 < desired ? el.scrollTop : undefined
  }
  const geometry = useRef({ start: 0, height: 0 })
  const pane = useRef<HTMLDivElement>(null)
  const remember = useRef<(offset: number) => void>(() => {})
  const follow = useRef(true)
  const [below, setBelow] = useState(false)
  const [unseen, setUnseen] = useState(false)
  const last = n.turns.at(-1)
  const previous = useRef(last?.state)
  const count = useRef(n.turns.length)
  // Older versions saved positions within the current topic. Keep them independent
  // of the height of inherited messages (especially diagrams that load later).
  const start = () => pane.current?.querySelector('.learn-ancestors')?.getBoundingClientRect().height ?? 0
  const jump = (up: boolean) => {
    const el = pane.current
    if (!el) return
    restoreTop(el, up ? 0 : start() + localPosition.current)
    follow.current =
      !up && clampedTop.current === undefined && el.scrollHeight - el.clientHeight - el.scrollTop < 70
    inHistory.current = up
    lookBack(up)
  }
  const bottom = () => {
    const el = pane.current
    clampedTop.current = undefined
    if (el) el.scrollTop = el.scrollHeight
    follow.current = true
    setBelow(false)
    setUnseen(false)
  }
  useLayoutEffect(() => {
    const el = pane.current!
    // Keep scrolling off the space's save queue. A later content edit also
    // carries the last settled position into the next portable backup.
    const key = 'learning.position:' + s.id + ':' + n.id
    let position = n.position ?? 0
    try {
      const local = Number(localStorage.getItem(key) ?? -1)
      if (Number.isSafeInteger(local) && local >= 0) position = local
    } catch {}
    localPosition.current = position
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      n.position = position
      try {
        localStorage.setItem(key, String(position))
      } catch {}
    }
    remember.current = (offset) => {
      if (offset === position) return
      localPosition.current = position = offset
      clearTimeout(timer)
      timer = setTimeout(flush, 240)
    }
    window.addEventListener('pagehide', flush)
    const locate = () => ({ start: start(), height: el.clientHeight })
    geometry.current = locate()
    restoreTop(el, geometry.current.start + position)
    follow.current = clampedTop.current === undefined && el.scrollHeight - el.scrollTop - el.clientHeight < 70
    const observer = new ResizeObserver(() => {
      const was = geometry.current
      const now = (geometry.current = locate())
      if (follow.current && pending(n)) bottom()
      else if (
        !inHistory.current &&
        (clampedTop.current !== undefined ||
          was.start !== now.start ||
          (now.start && was.height !== now.height))
      ) {
        restoreTop(el, now.start + position)
      }
    })
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    const trail = el.querySelector('.learn-ancestors')
    if (trail) observer.observe(trail)
    return () => {
      observer.disconnect()
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [s.id, n.id])
  useLayoutEffect(() => {
    // A terminal event can arrive without a final text delta. Keep the error
    // and edit action in view unless the reader scrolled back into history.
    const finished = previous.current === 'pending' && last?.state !== 'pending'
    if (n.turns.length > count.current || (follow.current && (finished || last?.state === 'pending')))
      bottom()
    else if (finished) setUnseen(true)
    previous.current = last?.state
    count.current = n.turns.length
  }, [n.turns.length, last?.answer, last?.state])
  return (
    <section className="learn-thread">
      <div className="learn-bar">
        {back && (
          <Icon name="返回上个问题" onClick={back}>
            <ArrowLeft />
          </Icon>
        )}
        <div
          className="learn-path row"
          ref={(el) => {
            if (el) el.scrollLeft = el.scrollWidth
          }}
        >
          {path.map(({ node: t }, i) => (
            <span className="row" key={t.id}>
              {i > 0 && <ChevronRight />}
              <button
                title={t.name}
                className="ellip"
                aria-current={t === n ? 'true' : undefined}
                onClick={() => c.go(t)}
              >
                {t.name}
              </button>
            </span>
          ))}
        </div>
        {parents.length > 0 && (
          <button
            className="learn-btn learn-rewind"
            aria-label={readingBack ? '回到当前问题' : '查看上级记录'}
            title={readingBack ? '回到当前问题' : parents.length + ' 级上级对谈，合计 ' + inherited + ' 轮'}
            onClick={() => jump(!readingBack)}
          >
            {readingBack ? <ArrowDown /> : <History />}
            <span>{readingBack ? '当前问题' : '上级记录'}</span>
            {!readingBack && <small>{inherited}</small>}
          </button>
        )}
        {!c.source &&
          (n.material || n.origin ? (
            <button
              className="learn-btn"
              aria-label="查看原文"
              title="在左侧查看材料或上级对谈，可划词提问"
              onClick={() => c.showSource(true)}
            >
              <BookOpen />
              <span>原文</span>
            </button>
          ) : (
            <button
              className="learn-btn"
              aria-label="对照其他对谈"
              title="在左侧打开另一条对谈"
              onClick={() => c.dialog('compare')}
            >
              <BookOpen />
              <span>对照</span>
            </button>
          ))}
        <button
          className="learn-btn"
          aria-label="上下文"
          title="查看将发送的上下文"
          onClick={() => c.dialog('context')}
        >
          <Eye />
          <span>上下文</span>
        </button>
        {below && !unseen && (
          <Icon name="最新回答" className="learn-bottom" onClick={bottom}>
            <ArrowDown />
          </Icon>
        )}
        <FocusPane c={c} side="right" />
      </div>
      <div
        className="learn-transcript"
        ref={pane}
        onScroll={(e) => {
          const el = e.currentTarget
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight
          if (clampedTop.current !== undefined) {
            if (Math.abs(el.scrollTop - clampedTop.current) < 1 || gap < 1) return
            clampedTop.current = undefined
          }
          follow.current = gap < 70
          if (gap < 4) setUnseen(false)
          setBelow(gap > 230)
          const offset = start()
          if (geometry.current.start !== offset || geometry.current.height !== el.clientHeight) return
          inHistory.current = el.scrollTop + 12 < Math.min(offset, el.scrollHeight - el.clientHeight)
          lookBack(inHistory.current)
          if (!inHistory.current) remember.current(Math.max(0, Math.round(el.scrollTop - offset)))
        }}
      >
        <StudyPage c={c}>
          <Ancestors c={c} entries={parents} />
          <div className="learn-local">
            {parents.length > 0 && (
              <div className="learn-boundary row">
                <GitBranch />
                当前分支
              </div>
            )}
            <Subject c={c} />
            {!n.turns.length && (
              <div className="learn-invite">
                {n.done ? (
                  <>
                    <CircleCheck />
                    已弄懂
                  </>
                ) : n.draft.trim() ? (
                  <>
                    <PenLine />
                    <h3 role="status">首问尚未发送</h3>
                    {c.anchored ? '原来的首问已保留。' : '可以继续编辑，或先去看其他问题。'}
                  </>
                ) : n.material ? (
                  <>
                    <FileText />
                    <h3>材料已就绪</h3>
                  </>
                ) : (
                  <>
                    <MessagesSquare />
                    在这里问第一个问题。
                  </>
                )}
              </div>
            )}
            {n.turns.map((t) => (
              <Exchange key={t.id} t={t} c={c} parent={n} />
            ))}
          </div>
        </StudyPage>
      </div>
      {unseen && (
        <button className="learn-update" onClick={bottom}>
          <ArrowDown />
          {interruption(last) ?? '回答完成'} · 查看
        </button>
      )}
      <Compose c={c} />
    </section>
  )
}

function Document({ c, m, highlight }: Props & { m: Material; highlight?: Origin }) {
  return (
    <>
      <div className="row spread learn-doc-title">
        <h2>{m.title}</h2>
        {m.url && (
          <button className="learn-btn" onClick={() => c.original(m.url!)}>
            回到原书 <ArrowUpRight />
          </button>
        )}
      </div>
      <Selection
        branch={!c.n.done ? pickFrom(c, c.n, { ...lastOrigin(c.n), source: m.id }) : undefined}
        highlight={highlight}
      >
        <Rich answer={m.text} />
      </Selection>
    </>
  )
}
export function Opposite({ c }: Props) {
  const { s, n } = c
  const parent = n.parent ? byID(s, n.parent) : undefined
  const options = [...new Set([n.origin?.source, n.material])].flatMap((id) =>
    s.materials.filter((m) => m.id === id),
  )
  const [paper, choose] = useState(n.origin?.source || (!parent ? options[0]?.id : undefined))
  const doc = options.find((m) => m.id === paper) ?? (!parent ? options[0] : undefined)
  const anchored = parent && n.origin?.at ? parent.turns.findIndex((t) => t.id === n.origin?.at) : -1
  const nodes = c.opposite
  const subject = nodes?.node ?? parent
  const parents = !nodes && parent ? history(s, n).slice(0, -1) : []
  const material = !nodes && doc
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!scroll.current || material || !parent || nodes) return
    const block = scroll.current.querySelector<HTMLElement>('[data-turn="' + n.origin?.at + '"]')
    if (block && (anchored > 0 || parents.length > 1)) block.scrollIntoView({ block: 'start' })
  }, [n.id, material, nodes])
  return (
    <div className="learn-source">
      <div className="learn-bar">
        <button className="learn-btn" onClick={() => c.showSource(false)}>
          <Network />
          返回导图
        </button>
        {parent && (
          <button
            className="learn-btn"
            aria-pressed={!nodes && !doc}
            onClick={() => {
              c.compare()
              choose(undefined)
            }}
          >
            <BookOpen />
            上级对谈
          </button>
        )}
        {options.length === 0 && (
          <button className="learn-btn" onClick={() => c.dialog('material')}>
            <FileText />
            原始材料
          </button>
        )}
        {options.map((m, i) => (
          <button
            key={m.id}
            title={m.title}
            className="learn-btn"
            aria-pressed={material === m}
            onClick={() => {
              c.compare()
              choose(m.id)
            }}
          >
            <FileText />
            {i === 0 && n.origin?.source ? '原选文' : '材料'}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        <button className="learn-btn" onClick={() => c.dialog('compare')}>
          <ColumnsIcon />
          {nodes ? '换一条' : '对读其他问题'}
        </button>
        <FocusPane c={c} side="left" />
      </div>
      <div ref={scroll} className="learn-paper" key={material ? material.id : subject?.id}>
        <StudyPage c={c}>
          {material ? (
            <Document
              c={c}
              m={material}
              highlight={n.origin?.source === material.id ? n.origin : undefined}
            />
          ) : (
            subject && (
              <>
                {nodes ? (
                  <>
                    <div className="row spread learn-doc-title">
                      <h2>{subject.name}</h2>
                      <button className="learn-btn" onClick={() => c.open(nodes.space, subject)}>
                        进入对谈 <ArrowUpRight />
                      </button>
                    </div>
                    {subject.turns.map((t) => (
                      <Exchange key={t.id} c={c} t={t} parent={subject} reference />
                    ))}
                    {!subject.turns.length && <p className="hint">这条对谈还没有回答。</p>}
                  </>
                ) : (
                  <Ancestors c={c} entries={parents} compare />
                )}
                {!nodes && parent && (
                  <div className="learn-siblings">
                    <h3>这条对谈下的问题</h3>
                    {s.nodes
                      .filter((t) => t.parent === parent.id)
                      .map((t) => (
                        <div key={t.id} className="row" data-active={t === n || undefined}>
                          <ProgressButton node={t} c={c} />
                          <button
                            className="row"
                            aria-label={'对读中切换到 ' + t.name}
                            onClick={() => c.go(t)}
                          >
                            <span className="ellip">{t.name}</span>
                          </button>
                          {!t.done && (
                            <Icon name={'在 ' + t.name + ' 下新开分支'} onClick={() => c.arm(t)}>
                              <Plus />
                            </Icon>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </>
            )
          )}
        </StudyPage>
      </div>
    </div>
  )
}

export function RequestSummary({
  g,
  length,
  question,
  target,
  web,
  material,
  trimmed,
  refs = 0,
}: {
  g: StudyControls['g']
  length?: number
  question: string
  target: string
  web: boolean
  material?: string
  trimmed?: boolean
  refs?: number
}) {
  const { provider } = g.agent
  const { model, effort } = requestDefaults(g.agent)
  return (
    <div className="learn-request">
      <div className="row">
        <strong>本轮问题</strong>
        <span>
          {target}
          {length !== undefined ? ' · 共 ' + length.toLocaleString() + ' 字符' : ''}
        </span>
      </div>
      <p>{question.trim() || '尚未填写问题'}</p>
      <div>
        发送给 {providerName[provider]} ·{' '}
        {model || provider === 'claude' ? displayModel(provider, model) : '默认模型'} · 推理强度{' '}
        {levelNames[effort]} · {provider === 'claude' && web ? '允许联网搜索' : '未开启联网搜索'}
      </div>
      <div className="learn-included">
        {material ? '材料「' + material + '」' : '未附材料'} · 主动引用 {refs} 条
        {trimmed && <strong> · 已节选，请核对下方原文</strong>}
      </div>
    </div>
  )
}

export function ContextPreview({ c, confirm }: Props & { confirm: boolean }) {
  const { s, n, input, fork, g } = c
  let info
  let error = ''
  try {
    info = requestFor(s, n, input.draft.trim(), fork, input.refs, c.focus)
  } catch (e) {
    error = errText(e)
  }
  return (
    <Modal title={confirm ? '确认发送' : '本轮上下文'} close={() => c.dialog()} wide>
      <div className="learn-context">
        <RequestSummary
          g={g}
          web={c.web}
          question={input.draft}
          length={info?.prompt.length}
          target={fork ? '发送后新开分支' : '继续当前对谈'}
          material={info?.material?.title}
          refs={input.refs.length}
          trimmed={info?.trimmed}
        />
        <div className="learn-crumbs row">
          {history(s, n, fork).map(({ node, turns }) => (
            <span className="learn-pill" title={node.name} key={node.id}>
              {node.name} · {turns.length} 轮
            </span>
          ))}
        </div>
        <p className="muted">上级对谈只取到分叉点，其他问题只在引用后加入。</p>
        {error && <p className="learn-trouble">{error}</p>}
        {info && (
          <pre className="learn-raw" aria-label="发送原文">
            {info.prompt}
          </pre>
        )}
        <div className="actions">
          {info && (
            <button className="subtle" onClick={() => void writeClipboard(info.prompt, g)}>
              复制全文
            </button>
          )}
          <button data-focus className={confirm ? 'subtle' : 'primary'} onClick={() => c.dialog()}>
            返回编辑
          </button>
          {confirm && (
            <button className="primary" disabled={!info || !input.draft.trim()} onClick={() => c.send(true)}>
              {fork ? '确认发送并创建' : '确认发送'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
