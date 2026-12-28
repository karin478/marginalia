import { AnswerSize, useFloating } from './floating'
import { useEffect, useState, useRef } from 'react'
import { ArrowUp, X, Trash2 } from 'lucide-react'
import { pageAt } from '../core/editions'
import { pageSpan } from '../core/work'
import { viewRange, inquiryRole } from '../core/reading'
import {
  bookMode,
  chapterPromptLimit,
  errText,
  type Book,
  type ReadingView,
  type Chapter,
} from '../core/types'
import {
  type InquiryContext,
  type Lens,
  lensNames,
  type Plan,
  type Preset,
  type Span,
  scopeNames,
  examplePlan,
  chapterIndex,
  inquiryContext,
  prepareInquiry,
  readPresets,
} from '../core/inquiry'
import { chapterRange, originalOutline, reflowOutline, type Volume } from './volume'
import { api, Icon, type Global } from './components'
import type { SelectionInfo } from './stage'

export type CustomSelection = SelectionInfo & { view?: ReadingView }
export type InquiryJob = ReturnType<typeof prepareInquiry>
async function material(
  volume: Volume,
  books: Book[],
  selection: CustomSelection,
  plan: Plan,
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  const v = volume
  const r = selection.passage
  const pins = [r, ...(selection.continuations ?? [])]
  const sections = v.sections
  let page: Span | undefined, chapter: Chapter | undefined
  const ensure = async (i: number) => {
    signal.throwIfAborted()
    if (v.pdf) {
      if (!sections[i].text.trim()) await v.pdf.ensure(i)
    } else if (
      !v.known.has(i) ||
      (i === r.section && v.originalPages?.some((p) => p.section === i && p.start == null))
    )
      await v.load(i)
  }
  if (plan.scope !== 'only') await ensure(r.section)
  if (plan.scope === 'page') {
    const number = v.pdf ? r.section + 1 : pageAt(v.originalPages, r.section, r.start)
    if (number) page = pageSpan(v, number)
    else {
      const view = viewRange(selection.view, r.section, sections[r.section].text)
      if (view) page = { section: r.section, from: view.from, to: view.to }
    }
  } else if (plan.scope === 'chapter' || plan.scope === 'section') {
    let items = v.toc
    const parent = books.find(
      (b) => b.format === 'PDF' && books.some((child) => child.id === v.id && child.scan?.source === b.id),
    )
    if (!v.pdf && v.originalPages?.length && parent) {
      const original = await reflowOutline(v, parent).catch(() => [])
      if (original.length)
        items = original.map((t) => {
          const marker = v.originalPages!.find((a) => a.section === t.section && a.anchor === t.anchor)
          return { ...t, start: marker?.start ?? t.start }
        })
    }
    if (v.pdf && !items.length) {
      for (const b of books.filter((b) => b.format === 'EPUB' && b.scan?.source === v.id)) {
        signal.throwIfAborted()
        items = await originalOutline(v, b)
        if (items.length) break
      }
    }
    if (items.some((t) => t.section === r.section && t.anchor && t.start == null))
      await v.load(r.section, true)
    for (const t of items)
      if (t.anchor && t.start == null && v.originalPages) {
        const marker = v.originalPages.find((a) => a.section === t.section && a.anchor === t.anchor)
        if (marker?.start != null) t.start = marker.start
      }
    const i =
      plan.scope === 'chapter'
        ? chapterIndex(items, r.section, r.start)
        : items.findLastIndex(
            (t) => t.section < r.section || (t.section === r.section && (t.start ?? 0) <= r.start),
          )
    if (i >= 0) chapter = await chapterRange(v, items, i)
    else if (!v.pdf)
      chapter = { first: r.section, last: r.section, from: 0, title: sections[r.section].title }
    if (chapter) {
      let length = 0,
        blanks = 0
      const count = chapter.last - chapter.first + 1
      for (let i = chapter.first; i <= chapter.last; i++) {
        if ((i - chapter.first) % 4 === 0) progress('本机读取章节 ' + (i - chapter.first + 1) + ' / ' + count)
        await ensure(i)
        const text = sections[i].text.slice(
          i === chapter.first ? chapter.from : 0,
          i === chapter.last ? chapter.to : undefined,
        )
        if (!text.trim()) blanks++
        length += text.length
        if (length > chapterPromptLimit) throw Error('本章过长，无法完整发送。请选择更小的范围。')
      }
      if (v.pdf)
        chapter = {
          ...chapter,
          title: chapter.title + ' · 第 ' + (chapter.first + 1) + '–' + (chapter.last + 1) + ' 页',
        }
      if (blanks) chapter = { ...chapter, title: chapter.title + ' · ' + blanks + ' 处无文字' }
    }
  } else if (plan.scope === 'nearby') {
    // Resolve adjacent text only when the requested paragraph count crosses a boundary.
    for (const dir of [-1, 1]) {
      const pin = dir < 0 ? r : pins.at(-1)!
      await ensure(pin.section)
      let existing =
        dir < 0 ? sections[pin.section].text.slice(0, pin.start) : sections[pin.section].text.slice(pin.end)
      let need = plan.paragraphs - existing.split(/\r?\n/).filter((s) => s.trim()).length + 1
      for (let distance = 1; distance <= 3 && need > 0; distance++) {
        const k = pin.section + dir * distance
        if (!sections[k] || sections[k].auxiliary) break
        await ensure(k)
        const lines = sections[k].text.split(/\r?\n/).filter((s) => s.trim()).length
        if (!lines) break
        need -= lines
      }
    }
  }
  signal.throwIfAborted()
  const context = inquiryContext({ sections, pins, plan, page, chapter })
  if (plan.scope === 'page' && !v.pdf && !v.originalPages?.length) context.label = '本页 · 当前画面'
  return context
}
type Props = {
  v: Volume
  g: Global
  selection: CustomSelection
  book: Book
  close: () => void
  send: (job: InquiryJob) => void
}
// Unsaved prompts stay in this reader window, scoped to a book and a template.
// Never store a selection with the draft.
type PromptMemory = { chosen?: string; drafts: Map<string, Plan> }
const prompts = new Map<string, PromptMemory>()
export function Inquiry({ v, g, book, selection, close, send }: Props) {
  const [attempt, retry] = useState(0)
  const [readable, loaded] = useState(false)
  const [memory] = useState<PromptMemory>(() => prompts.get(book.id) ?? { drafts: new Map() })
  const { drafts } = memory
  const remember = (name: string) => {
    memory.chosen = name
    prompts.delete(book.id)
    prompts.set(book.id, memory)
    if (prompts.size > 24) prompts.delete(prompts.keys().next().value!)
  }
  const [presets, list] = useState<Preset[]>([])
  const [chosen, pick] = useState(examplePlan.name)
  const [plan, change] = useState<Plan>(examplePlan)
  const lens = plan.lens ?? bookMode(g.agent.mode)
  const [ready, load] = useState(false)
  const [naming, rename] = useState(false)
  const [name, type] = useState('')
  const [error, warn] = useState('')
  const [info, describe] = useState('')
  const [context, set] = useState<InquiryContext>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const floating = useFloating('compose', selection, 492, 550)
  const key = 'inquiry.' + (g.editions[0]?.id ?? book.id)
  useEffect(() => {
    let active = true
    void api
      .settings()
      .then((s) => {
        if (!active) return
        const saved = readPresets(s.inquiryPresets)
        list(saved)
        const preferred = memory.chosen ?? (typeof s[key] === 'string' ? s[key] : examplePlan.name)
        const selected = saved.find((x) => x.name === preferred)
        const draft = drafts.get(preferred)
        if (!attempt && draft) {
          pick(preferred === examplePlan.name || selected ? preferred : '')
          change(draft)
        } else if (!attempt && selected) {
          pick(selected.name)
          change(selected)
        } else if (!attempt && preferred === '') {
          pick('')
          change({ ...examplePlan, diagram: false, instruction: '' })
        }
        loaded(true)
        warn('')
        load(true)
      })
      .catch(() => {
        if (!active) return
        const draft = drafts.get(memory.chosen ?? examplePlan.name)
        if (!attempt && draft) {
          pick(memory.chosen ?? examplePlan.name)
          change(draft)
        }
        load(true)
      })
    return () => {
      active = false
    }
  }, [key, attempt])
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.stopPropagation()
        e.preventDefault()
        if (naming) {
          rename(false)
          editor.current?.focus()
        } else close()
      }
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [close, naming])
  useEffect(() => {
    if (!ready) return
    const task = new AbortController()
    set(undefined)
    describe('正在读取…')
    void material(v, g.editions, selection, plan, task.signal, (s) => {
      if (!task.signal.aborted) describe(s)
    })
      .then((next) => {
        if (!task.signal.aborted) {
          describe('')
          set(next)
        }
      })
      .catch((e) => {
        if (!task.signal.aborted) describe(errText(e))
      })
    return () => task.abort()
  }, [ready, v, selection, plan.scope, plan.paragraphs])
  const original = chosen === examplePlan.name ? examplePlan : presets.find((p) => p.name === chosen)
  const update = (delta: Partial<Plan>) => {
    const next = { ...plan, ...delta }
    change(next)
    remember(chosen)
    if (
      original &&
      (['scope', 'paragraphs', 'diagram', 'instruction', 'lens'] as const).every(
        (k) => original[k] === next[k],
      )
    )
      drafts.delete(chosen)
    else drafts.set(chosen, next)
    warn('')
  }
  const choose = (value: string) => {
    const draft = drafts.get(value)
    remember(value)
    const selected =
      draft ??
      presets.find((p) => p.name === value) ??
      (value === examplePlan.name ? examplePlan : { ...examplePlan, diagram: false, instruction: '' })
    change(selected)
    pick(value)
    rename(false)
    warn('')
    if (!value) requestAnimationFrame(() => editor.current?.focus())
  }
  const save = async () => {
    if (!readable) return
    const label = name.trim()
    if (!label || label === examplePlan.name || !plan.instruction.trim())
      return warn('请填写提示词和新的模板名称。')
    if (presets.some((p) => p.name === label) && label !== chosen) return warn('模板名已使用，请换一个名字。')
    if (presets.length >= 60 && !presets.some((p) => p.name === label))
      return warn('已保存 60 个模板。请先移除不用的模板。')
    const next = readPresets([{ ...plan, name: label }, ...presets.filter((p) => p.name !== label)])
    try {
      await api.setting('inquiryPresets', next)
      await api.setting(key, label)
      drafts.delete(chosen)
      remember(label)
      list(next)
      pick(label)
      rename(false)
      warn('')
    } catch (e) {
      warn(errText(e))
    }
  }
  const remove = async () => {
    if (!readable || !window.confirm('移除模板「' + chosen + '」？')) return
    const next = presets.filter((p) => p.name !== chosen)
    try {
      await api.setting('inquiryPresets', next)
      drafts.delete(chosen)
      list(next)
      choose(examplePlan.name)
    } catch (e) {
      warn(errText(e))
    }
  }
  const submit = () => {
    if (!context || !plan.instruction.trim() || naming) return
    try {
      const job = prepareInquiry(book.title, { ...plan, lens }, context)
      if (readable && chosen) void api.setting(key, chosen).catch(() => {})
      drafts.delete(chosen)
      remember(chosen)
      send(job)
    } catch (e) {
      warn(errText(e))
    }
  }
  return (
    <section
      {...floating.frame}
      className="instant inquiry"
      aria-label="自定义划线查询"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && e.metaKey && !e.nativeEvent.isComposing) submit()
      }}
    >
      {floating.handles}
      <header className="row" {...floating.head}>
        {floating.grip}
        <strong className="ellip" title={selection.passage.text}>
          “{selection.passage.text}”
        </strong>
        <AnswerSize g={g} />
        {floating.enlarge}
        <Icon name="关闭自定义查询" onClick={close}>
          <X />
        </Icon>
      </header>
      <div className="inquiry-body" style={{ '--ask-text': g.answerSize + 'px' } as React.CSSProperties}>
        <div className="row">
          <select
            aria-label="选择提示词模板"
            value={chosen}
            onChange={(e) => choose(e.target.value)}
            disabled={!readable}
          >
            <option value="">新提示词</option>
            {[examplePlan, ...presets].map((p) => (
              <option value={p.name} key={p.name}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            disabled={!readable}
            onClick={() => {
              type('')
              rename(true)
            }}
          >
            另存为模板
          </button>
          {presets.some((p) => p.name === chosen) && (
            <>
              <button
                onClick={() => {
                  type(chosen)
                  rename(true)
                }}
              >
                更新
              </button>
              <Icon name="移除模板" onClick={() => void remove()}>
                <Trash2 />
              </Icon>
            </>
          )}
        </div>
        {readable && chosen && drafts.has(chosen) && !naming && (
          <div className="row muted">
            提示词或范围已修改
            <button
              onClick={() => {
                drafts.delete(chosen)
                choose(chosen)
              }}
            >
              还原模板
            </button>
          </div>
        )}
        {ready && !readable && (
          <div role="alert">
            模板暂时无法读取，仍可提问。
            <button className="outline" onClick={() => retry((n) => n + 1)}>
              重新读取模板
            </button>
          </div>
        )}
        {naming && (
          <div className="row inquiry-name">
            <input
              autoFocus
              maxLength={48}
              aria-label="模板名称"
              placeholder="给模板起个名字"
              value={name}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save()
              }}
            />
            <button onClick={() => void save()}>保存模板</button>
            <button onClick={() => rename(false)}>取消</button>
          </div>
        )}
        <textarea
          ref={editor}
          aria-label="自定义提示词"
          placeholder="想怎么读这段话？选文会自动附上。"
          value={plan.instruction}
          maxLength={6000}
          disabled={!ready}
          onChange={(e) => update({ instruction: e.target.value })}
        />
        <div className="inquiry-options row" role="group" aria-label="选择上下文">
          {Object.entries(scopeNames).map(([key, name]) => (
            <button
              key={key}
              aria-pressed={plan.scope === key}
              onClick={() => update({ scope: key as Plan['scope'] })}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="row inquiry-options" role="group" aria-label="回答依据">
          {(Object.keys(lensNames) as Lens[]).map((l) => (
            <button key={l} aria-pressed={lens === l} onClick={() => update({ lens: l })}>
              {lensNames[l]}
            </button>
          ))}
        </div>
        <small className="lens-info">
          {lens === 'strict'
            ? '只依据所选的本书原文，缺少证据时明确指出。'
            : '可结合常识和推断，按你的提示词展开，不搜索网页。'}
        </small>
        <div className="row inquiry-switch">
          {plan.scope === 'nearby' && (
            <label>
              前后各{' '}
              <select
                aria-label="前后各几段"
                value={plan.paragraphs}
                onChange={(e) => update({ paragraphs: Number(e.target.value) })}
              >
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>{' '}
              段
            </label>
          )}
          <label>
            <input
              type="checkbox"
              checked={plan.diagram}
              onChange={(e) => update({ diagram: e.target.checked })}
            />
            画 Mermaid 图
          </label>
        </div>
        <details>
          <summary>
            {context
              ? context.label +
                ' · ' +
                context.refs.reduce((n, r) => n + r.text.length, 0).toLocaleString() +
                ' 字 · 查看材料'
              : info || '读取中…'}
          </summary>
          {context?.refs.map((r, i) => (
            <div key={i}>
              <small>
                {inquiryRole(context.refs, i, context.count)} · {r.title}
              </small>
              <p>{r.text}</p>
            </div>
          ))}
        </details>
        {context && context.refs.reduce((n, r) => n + r.text.length, 0) > 20000 && (
          <small>范围较长，可能消耗较多额度。可切换到本节或本页。</small>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="row">
        <small>Claude 优先，失败时用 Codex</small>
        <button
          className="primary row"
          aria-label="提交自定义问题"
          title="发送 ⌘ Enter"
          disabled={!context || !plan.instruction.trim() || naming}
          onClick={submit}
        >
          提问 <ArrowUp size={15} />
        </button>
      </footer>
    </section>
  )
}
