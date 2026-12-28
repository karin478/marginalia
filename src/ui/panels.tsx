import React, { useEffect, useRef, useState } from 'react'
import {
  BookA,
  Bookmark,
  Check,
  Download,
  Highlighter,
  MessageCircleQuestion,
  Minus,
  NotebookPen,
  Plus,
  Search,
  Underline,
  X,
  ArrowUpDown,
} from 'lucide-react'
import type { Color, Mark, Prefs } from '../core/types'
import { clamp, pageWidthPercent } from '../core/types'
import { noteParts, noteText } from '../core/annotations'
import { tagList } from '../core/notebook'
import { pageAt } from '../core/editions'
import { findText } from '../core/reading'
import { date, Icon, Modal, Themes, Empty } from './components'
import type { Volume, Destination, Toc } from './volume'
import { Answer } from './answer'

export function Navigation({
  v,
  current,
  offset,
  jump,
  ask,
  tab,
  setTab,
  close,
  revision,
}: {
  v: Volume
  current: number
  offset: number
  jump: (d: Destination) => void
  ask: (toc: Toc[], i: number) => void
  tab: string
  setTab: (x: 'toc' | 'search') => void
  close: () => void
  revision: number
}) {
  const [q, query] = useState('')
  const [all, toggle] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const indexed = v.known.size
  useEffect(() => {
    if (tab === 'search') input.current?.focus()
    else selected.current?.scrollIntoView({ block: 'center' })
  }, [tab, all])
  const hits = React.useMemo(() => findText(v.sections, q), [v, q, revision, current])
  const toc: Toc[] =
    !all && v.toc.length ? v.toc : v.sections.map((s, i) => ({ section: i, title: s.title, depth: 0 }))
  const active = toc.findLastIndex(
    (t) => t.section < current || (t.section === current && (t.start ?? 0) <= offset),
  )
  return (
    <aside className="nav-pane">
      <div className="tabs row">
        <button aria-pressed={tab === 'toc'} onClick={() => setTab('toc')}>
          目录
        </button>
        <button aria-pressed={tab === 'search'} onClick={() => setTab('search')}>
          搜索
        </button>
        <Icon name="收起目录" onClick={close}>
          <X />
        </Icon>
      </div>
      {tab === 'toc' ? (
        <>
          {!!v.toc.length && (
            <button className="switch-toc" onClick={() => toggle(!all)}>
              {all ? '按目录浏览' : '显示全部' + (v.pdf ? '页面' : '分节') + ' · ' + v.sections.length}
            </button>
          )}
          <div className="toc-list">
            {toc.map((t, i) => (
              <div
                key={i}
                className={'toc-item row ' + (i === active ? 'current' : '')}
                style={{ paddingLeft: Math.min(3, t.depth) * 13 + 8 }}
              >
                <button ref={i === active ? selected : undefined} onClick={() => jump(t)} title={t.title}>
                  {t.title}
                </button>
                <Icon name={'问这一章 ' + t.title} onClick={() => ask(toc, i)}>
                  <MessageCircleQuestion />
                </Icon>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="search row">
            <Search />
            <input
              ref={input}
              placeholder="搜索本书"
              value={q}
              onChange={(e) => query(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && hits[0]) jump(hits[0])
              }}
            />
            {q && (
              <Icon name="清空" onClick={() => query('')}>
                <X />
              </Icon>
            )}
          </div>
          <small>
            {q ? '找到 ' + hits.length + (hits.length === 300 ? '+' : '') + ' 处' : '输入人名、概念或短句'}
            {indexed < v.sections.length ? ' · 索引中' : ''}
          </small>
          <div className="toc-list">
            {hits.map((h, n) => {
              const text = v.sections[h.section].text
              const pdfPage = pageAt(v.originalPages, h.section, h.start)
              const hitLabel = pdfPage
                ? '原 PDF 第 ' + pdfPage + ' 页'
                : v.originalPages?.length && /^第\s*\d+\s*页$/.test(h.title)
                  ? '第 ' + (h.section + 1) + ' 节'
                  : h.title
              return (
                <button key={n} className="hit" onClick={() => jump(h)}>
                  <span>{hitLabel}</span>
                  <p>
                    {text.slice(Math.max(0, h.start - 29), h.start)}
                    <mark>{h.text}</mark>
                    {text.slice(h.end, h.end + 47)}
                  </p>
                </button>
              )
            })}
          </div>
        </>
      )}
    </aside>
  )
}
export const colors: Record<Color, string> = {
  gold: '金黄',
  green: '青绿',
  blue: '湖蓝',
  rose: '蔷薇',
  line: '下划线',
}
export function Palette({ change, value }: { change: (k: Color) => void; value?: Color }) {
  return (
    <div className="palette row">
      {(Object.keys(colors) as Color[]).map((k) => (
        <Icon
          key={k}
          name={colors[k]}
          className={'dot ' + k}
          aria-pressed={value === k}
          onClick={() => change(k)}
        >
          {k === 'line' ? <Underline /> : k === value ? <Check /> : null}
        </Icon>
      ))}
    </div>
  )
}
function InlineNote({
  title,
  children,
  close,
}: {
  title: string
  children: React.ReactNode
  close: () => void
}) {
  return (
    <section className="inline-note" aria-label={'侧栏' + title}>
      <header className="row">
        <strong>{title}</strong>
        <Icon name="关闭笔记编辑" onClick={close}>
          <X />
        </Icon>
      </header>
      {children}
    </section>
  )
}
export function NoteEditor({
  inline = false,
  note,
  save,
  remove,
  close,
}: {
  inline?: boolean
  note: Mark
  save: (m: Mark) => void
  remove: (m: Mark) => void
  close: () => void
}) {
  const isWord = note.kind === 'word'
  const [body, write] = useState(note.body)
  const [tags, label] = useState((note.tags ?? []).join('，'))
  const [color, choose] = useState(note.color)
  const [deleting, confirm] = useState(false)
  const [leaving, warn] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const dirty = body !== note.body || tags !== (note.tags ?? []).join('，') || color !== note.color
  const dismiss = () => {
    if (!dirty) close()
    else warn(true)
  }
  useEffect(() => {
    if (!dirty) return
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
      warn(true)
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])
  const Frame = inline ? InlineNote : Modal
  useEffect(() => {
    if (inline) field.current?.focus()
  }, [inline])
  useEffect(() => {
    if (!inline) return
    const guard = (e: Event) => {
      if (dirty) e.preventDefault()
      dismiss()
    }
    window.addEventListener('reader-leave-note', guard)
    return () => window.removeEventListener('reader-leave-note', guard)
  })
  useEffect(() => {
    if (inline && leaving)
      field.current?.closest('.inline-note')?.querySelector('.actions')?.scrollIntoView({ block: 'nearest' })
  }, [inline, leaving])
  const blank = !note.text && !body.trim() && note.kind !== 'bookmark'
  const submit = () =>
    !blank &&
    save({
      ...note,
      body,
      tags: tagList(tags),
      color,
      kind:
        isWord || note.kind === 'answer' || note.kind === 'bookmark'
          ? note.kind
          : body.trim()
            ? 'note'
            : 'highlight',
    })
  return (
    <Frame
      title={
        isWord
          ? note.created
            ? '编辑生词'
            : '收录生词'
          : note.kind === 'answer'
            ? '保存的回答'
            : note.kind === 'bookmark'
              ? '编辑书签'
              : '写想法'
      }
      close={dismiss}
    >
      <div className="chapter-label">{note.title}</div>
      {note.text ? (
        <blockquote className={'excerpt ' + color}>
          {noteParts(note).map((p, i) => (
            <div key={i}>
              {i > 0 && <small className="chapter-label">{p.title} · </small>}
              {p.text}
            </div>
          ))}
        </blockquote>
      ) : (
        <p className="muted">笔记会记在当前阅读位置。</p>
      )}
      {isWord && note.context && note.context.text !== note.text && (
        <p className="word-sentence">{note.context.text}</p>
      )}
      {note.kind !== 'bookmark' && note.text && <Palette value={color} change={choose} />}
      <textarea
        ref={field}
        data-focus="1"
        value={body}
        rows={6}
        onChange={(e) => write(e.target.value)}
        placeholder={isWord ? '写下词义或用法…' : '写下你的想法…'}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) submit()
        }}
      />
      <label className="note-tags">
        标签
        <input
          placeholder="用逗号分隔标签"
          value={tags}
          maxLength={410}
          onChange={(e) => label(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
          }}
        />
      </label>
      {leaving && dirty && (
        <p className="hint" role="status">
          这条笔记有尚未保存的修改。
        </p>
      )}
      <div className="actions">
        {leaving && dirty ? (
          <>
            <button className="danger" onClick={close}>
              放弃修改
            </button>
            <button
              className="outline"
              onClick={() => {
                warn(false)
                field.current?.focus()
              }}
            >
              继续编辑
            </button>
          </>
        ) : (
          note.created > 0 && (
            <button className="danger" onClick={() => (deleting ? remove(note) : confirm(true))}>
              {deleting ? '确认删除' : '删除'}
            </button>
          )
        )}
        <button className="primary" disabled={blank} onClick={submit}>
          {isWord ? '保存生词' : '保存笔记'}
        </button>
      </div>
    </Frame>
  )
}
export function TagChips({
  tags,
  selected,
  choose,
}: {
  tags: string[]
  selected: string
  choose: (tag: string) => void
}) {
  if (!tags.length) return null
  return (
    <div className="note-chips row">
      {tags.map((t) => (
        <button
          aria-label={'标签 ' + t}
          aria-pressed={selected === t}
          key={t}
          onClick={() => choose(t === selected ? '' : t)}
        >
          #{t}
        </button>
      ))}
    </div>
  )
}
type NotesProps = {
  customize?: (m: Mark) => void
  other?: Mark[]
  follow?: (mark: Mark) => void
  hidden?: boolean
  list: Mark[]
  write: () => void
  jump: (d: Destination) => void
  edit: (n: Mark) => void
  exportNotes: () => void
  ask: (n: Mark) => void
}
export function Notes({
  hidden,
  list,
  write,
  jump,
  edit,
  exportNotes,
  ask,
  other = [],
  follow,
  customize,
}: NotesProps) {
  const [filter, set] = useState('all')
  const [tag, pickTag] = useState('')
  const tags = [...new Set(list.flatMap((n) => n.tags ?? []))]
  useEffect(() => {
    if (tag && !tags.includes(tag)) pickTag('')
  }, [list])
  const [q, search] = useState('')
  const [chronological, order] = useState(false)
  const sorted = list
    .filter(
      (n) =>
        (!tag || n.tags?.includes(tag)) &&
        (filter === 'all' || (filter === 'writing' ? n.body.trim() : n.kind === filter)) &&
        [noteText(n), n.context?.text, n.body, n.title, ...(n.tags ?? [])]
          .join(' ')
          .toLowerCase()
          .includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => (chronological ? b.created - a.created : a.section - b.section || a.start - b.start))
  return (
    <div className="notes" hidden={hidden}>
      <div className="notes-filter row">
        <select aria-label="筛选笔记" value={filter} onChange={(e) => set(e.target.value)}>
          <option value="all">全部 · {list.length}</option>
          <option value="writing">有想法</option>
          <option value="highlight">仅划线</option>
          <option value="bookmark">书签</option>
          <option value="word">生词</option>
          <option value="answer">AI 回答</option>
        </select>
        <Icon name="在当前位置写想法" onClick={write}>
          <Plus />
        </Icon>
        <Icon name={chronological ? '按原文顺序' : '按时间排序'} onClick={() => order(!chronological)}>
          <ArrowUpDown />
        </Icon>
        <button className="row" onClick={exportNotes}>
          <Download />
          导出 Markdown
        </button>
      </div>
      {!!list.length && (
        <div className="search row">
          <Search />
          <input placeholder="搜索这本书的笔记" value={q} onChange={(e) => search(e.target.value)} />
        </div>
      )}
      <TagChips tags={tags} selected={tag} choose={pickTag} />
      <div className="mark-list">
        {!!other.length && (
          <details className="edition-other">
            <summary>在原版本查看 · {other.length}</summary>
            <p>当前版本里没找到唯一的原文位置。点选摘录回到原处。</p>
            {other.map((m) => (
              <button key={m.id} className="ellip" onClick={() => follow?.(m)}>
                {m.title} · {m.text || m.body}
              </button>
            ))}
          </details>
        )}
        {!sorted.length && !other.length ? (
          <Empty
            title={list.length ? '没有匹配的笔记' : '在这里收集想法'}
            icon={<NotebookPen />}
            description={
              list.length
                ? '试试其他关键词或筛选条件。'
                : '选中原文可以划线或写想法。也可以把一段对谈存到这里。'
            }
          />
        ) : (
          sorted.map((n) => (
            <article className={'note-item ' + n.color} key={n.id}>
              <div className="row note-meta">
                {n.kind === 'word' ? (
                  <BookA />
                ) : n.kind === 'bookmark' ? (
                  <Bookmark />
                ) : n.kind === 'answer' ? (
                  <MessageCircleQuestion />
                ) : (
                  <Highlighter />
                )}
                <span className="ellip">{n.title}</span>
                <small>{date(n.created)}</small>
              </div>
              <div className="mark-body">
                {noteParts(n).map((part, i) => (
                  <button key={i} className="mark-quote" onClick={() => jump(part)}>
                    <blockquote>
                      {i > 0 && <small>{part.title} · </small>}
                      {part.text || part.title}
                    </blockquote>
                  </button>
                ))}
                {n.kind === 'word' && n.context && n.context.text !== n.text && (
                  <p className="word-sentence">{n.context.text}</p>
                )}
                {n.body &&
                  (n.kind === 'answer' ? (
                    <Answer turn={{ answer: n.body, refs: n.related ?? [] }} saved locate={jump} />
                  ) : (
                    <p>{n.body}</p>
                  ))}
                {n.tags?.length ? (
                  <small className="note-labels">{n.tags.map((t) => '#' + t).join('  ')}</small>
                ) : null}
              </div>
              <div className="row note-actions">
                <button onClick={() => jump(n)}>定位原文</button>
                <button onClick={() => ask(n)}>追问</button>
                {customize && n.kind !== 'bookmark' && !!n.text && (
                  <button onClick={() => customize(n)}>自定义问一问</button>
                )}
                <button onClick={() => edit(n)}>编辑</button>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  )
}

function ReadingWidth({ p, change }: { p: Prefs; change: (p: Partial<Prefs>) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  const relative = pageWidthPercent(p)
  React.useLayoutEffect(() => {
    if (relative !== undefined) return
    const box = ref.current?.closest('.reader')?.querySelector('.paper')
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width))
    observer.observe(box)
    return () => observer.disconnect()
  }, [relative])
  const value = relative ?? Math.min(100, Math.max(25, Math.round((100 * p.width) / Math.max(1, available))))
  const label = relative === undefined ? String(p.width) : value + '%'
  return (
    <div className="range-row width-control row" ref={ref}>
      版心
      <input
        type="range"
        aria-label="版心"
        min={25}
        max={100}
        step={1}
        value={value}
        aria-valuetext={relative === undefined ? label + ' 像素' : label}
        onChange={(e) => change({ widthPercent: +e.target.value })}
      />
      <span>{label}</span>
      <button aria-pressed={relative === 100} onClick={() => change({ widthPercent: 100 })}>
        全宽
      </button>
    </div>
  )
}

export function Appearance({
  p,
  change,
  pdf,
  only,
  toggle,
  reset,
  close,
}: {
  p: Prefs
  change: (p: Partial<Prefs>) => void
  pdf: boolean
  only: boolean
  toggle: () => void
  reset: () => void
  close: () => void
}) {
  return (
    <>
      <div className="backdrop" onMouseDown={close} />
      <div className="appearance floating" role="region" aria-label="排版面板">
        <div className="row appearance-title">
          <h3>阅读外观</h3>
          <button className="subtle" onClick={reset}>
            恢复默认
          </button>
          <Icon name="关闭排版面板" onClick={close}>
            <X />
          </Icon>
        </div>
        <Themes theme={p.theme} change={(theme) => change({ theme })} />
        {pdf && !p.pdfText ? (
          <div className="font-options">
            <button aria-pressed={!p.continuous} onClick={() => change({ continuous: false })}>
              单页
            </button>
            <button aria-pressed={!!p.continuous} onClick={() => change({ continuous: true })}>
              连续滚动
            </button>
          </div>
        ) : null}
        {pdf && !p.pdfText ? (
          <div className="row spread adjust">
            <span>页面缩放</span>
            <Icon
              name="缩小页面"
              onClick={() => change({ fitPage: false, zoom: clamp(p.zoom - 0.15, 0.5, 3) })}
            >
              <Minus />
            </Icon>
            <button onClick={() => change({ fitPage: false, zoom: 1 })}>
              {p.fitPage ? '整页' : Math.round(p.zoom * 100) + '%'}
            </button>
            <Icon
              name="放大页面"
              onClick={() => change({ fitPage: false, zoom: clamp(p.zoom + 0.15, 0.5, 3) })}
            >
              <Plus />
            </Icon>
          </div>
        ) : (
          <>
            <div className="font-options">
              {Object.entries({ serif: '宋体', sans: '黑体', kai: '楷体', mono: '等宽' }).map(([k, name]) => (
                <button key={k} aria-pressed={p.font === k} onClick={() => change({ font: k })}>
                  {name}
                </button>
              ))}
            </div>
            <div className="row spread adjust">
              <span>字号</span>
              <Icon name="减小字号" onClick={() => change({ size: clamp(p.size - 2, 12, 48) })}>
                <Minus />
              </Icon>
              <strong>{p.size}</strong>
              <Icon name="增大字号" onClick={() => change({ size: clamp(p.size + 2, 12, 48) })}>
                <Plus />
              </Icon>
            </div>
            {(
              [
                ['leading', '行距', 1.2, 2.7, 0.05],
                ['gap', '段距', 0, 2, 0.05],
              ] as const
            ).map(([k, t, min, max, step]) => (
              <label className="range-row row" key={k}>
                {t}
                <input
                  type="range"
                  aria-label={t}
                  min={min}
                  max={max}
                  step={step}
                  value={p[k]}
                  onChange={(e) => change({ [k]: +e.target.value })}
                />
                <span>{p[k]}</span>
              </label>
            ))}
            <ReadingWidth p={p} change={change} />
            <div className="font-options">
              <button aria-pressed={p.flow === 'scroll'} onClick={() => change({ flow: 'scroll' })}>
                滚动
              </button>
              <button aria-pressed={p.flow === 'page'} onClick={() => change({ flow: 'page' })}>
                翻页
              </button>
            </div>
            <div className="row spread">
              <label>
                <input type="checkbox" checked={p.indent} onChange={() => change({ indent: !p.indent })} />{' '}
                首行缩进
              </label>
              <label>
                <input type="checkbox" checked={p.justify} onChange={() => change({ justify: !p.justify })} />{' '}
                两端对齐
              </label>
            </div>
          </>
        )}
        <label className="only">
          <input type="checkbox" checked={only} onChange={toggle} /> 单独为本书保存排版
        </label>
      </div>
    </>
  )
}
