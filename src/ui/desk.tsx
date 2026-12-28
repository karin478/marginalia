import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  BookOpenText,
  ChevronDown,
  ChevronUp,
  Columns2,
  LockKeyhole,
  LockKeyholeOpen,
  Plus,
  RefreshCw,
  Search,
  Table2,
  Trash2,
  Undo2,
  Users,
  X,
} from 'lucide-react'
import {
  addRows,
  newDesk,
  readSoFar,
  expandRow,
  compareNote,
  matrixNote,
  applyCells,
  cellPassage,
  castPrompt,
  matrixPrompt,
  parseCast,
  visibleAt,
  columns,
  setCell,
  sameCell,
  kinds,
  quoteBlock,
  type Desk,
  type CellKey,
  type Edge,
  type Cell,
  type Profile,
  type CastDraft,
} from '../core/desk'
import { uid, errText, providerName, type Passage, type ReadingView, type AgentConfig } from '../core/types'
import { askForEvidence } from '../core/study'
import { api, Icon } from './components'
import type { Volume } from './volume'
import { useFloating } from './floating'
import './desk.css'

type Tab = 'compare' | 'people' | 'matrix'
type Undo = Pick<Desk, 'rows' | 'cols' | 'cells' | 'comment'> | { removed: Profile }
function withDrafts(d: Desk, list: CastDraft[]): Desk {
  const next = { ...d }
  if (list.length) next.castDrafts = list
  else delete next.castDrafts
  return next
}
function resumeDesk(d: Desk) {
  if (!d.castDrafts) return d
  // Older versions could keep several updates to one entry. Drafts are
  // newest first. Retain every other copy as a separate, unsaved entry.
  const claimed = new Set<string>()
  return withDrafts(
    d,
    d.castDrafts.map((draft) => {
      if (!draft.id) return draft
      const saved = d.people.find((p) => p.id === draft.id)
      if (claimed.has(draft.id) || !saved || !visibleAt(saved.at, draft.at))
        return { ...draft, id: undefined }
      claimed.add(draft.id)
      return draft
    }),
  )
}
export function useDesk(book: string, toast: (msg: string) => void) {
  const task = useDeskTask(book)
  const [missing, mark] = useState<CellKey[]>([])
  const [data, set] = useState<Desk>()
  const [error, warn] = useState('')
  const [saveError, failed] = useState('')
  const [tab, open] = useState<Tab>()
  const [draft, fill] = useState<CastDraft>()
  const [analysis, show] = useState<{
    key: string
    source: Passage
    returnTo?: Passage
    sample: Passage[]
    items: ReturnType<typeof parseCast>
  }>()
  const history = useRef<Undo[]>([])
  const typing = useRef<{ key: string; time: number }>(undefined)
  const current = useRef<Desk | undefined>(undefined)
  const version = useRef(0)
  const [writing, saving] = useState(false)
  useEffect(() => {
    let active = true
    history.current = []
    typing.current = undefined
    current.current = undefined
    set(undefined)
    mark([])
    warn('')
    failed('')
    saving(false)
    show(undefined)
    fill(undefined)
    void api
      .desk(book)
      .then((result) => {
        if (!active) return
        const d = result ? resumeDesk(result) : newDesk()
        set(d)
        current.current = d
      })
      .catch((e) => {
        if (active) warn('无法读取精读草稿。' + errText(e))
      })
    return () => {
      active = false
      version.current++
    }
  }, [book])
  const change = (d: Desk, step: boolean | string | { removed: Profile } = true) => {
    const time = Date.now()
    if (step && current.current && (step !== typing.current?.key || time - typing.current.time > 1000)) {
      // Table history never owns a copy of the user's profiles or unfinished judgments.
      const { rows, cols, cells, comment } = current.current
      history.current.push(typeof step === 'object' ? step : { rows, cols, cells, comment })
      if (history.current.length > 30) history.current.shift()
    }
    typing.current = typeof step === 'string' ? { key: step, time } : undefined
    current.current = d
    set(d)
    saving(true)
    const n = ++version.current
    // The main process validates and commits these in IPC order in one synchronous transaction.
    void api
      .saveDesk(book, d)
      .then(() => {
        if (n === version.current) failed('')
      })
      .catch((e) => {
        if (n === version.current) {
          failed(errText(e))
          toast('精读草稿未保存，请重试。')
        }
      })
      .finally(() => {
        if (n === version.current) saving(false)
      })
  }
  const collect = (pins: Passage[]) => {
    if (!current.current) return toast(error || '正在读取精读草稿。')
    try {
      const next = addRows(current.current, pins)
      if (next.rows.length !== current.current.rows.length) change(next)
      open('compare')
    } catch (e) {
      toast(errText(e))
    }
  }
  const find = (text: string, edge?: Edge) => {
    if (!edge) return toast('请等待本页载入。')
    fill({
      names: Array.from(text.trim()).slice(0, 100).join(''),
      note: '',
      at: { section: edge.section, end: edge.end },
    })
    open('people')
  }
  return {
    task,
    missing,
    mark,
    data,
    current,
    tab,
    open,
    change,
    draft,
    fill,
    analysis,
    show,
    stage: (list: CastDraft[]) => {
      if (!current.current) return
      change(withDrafts(current.current, list), false)
    },
    collect,
    find,
    error,
    saveError,
    writing,
    undo: history.current.length > 0,
    revert: () => {
      const prior = history.current.at(-1),
        live = current.current
      if (!live || !prior) return
      if ('removed' in prior) {
        if (live.people.length >= 80) return toast('本书已记录 80 个条目，请先整理。')
        if (live.people.some((p) => p.id === prior.removed.id)) return toast('条目已存在，已保留当前内容。')
        history.current.pop()
        change({ ...live, people: [prior.removed, ...live.people] }, false)
      } else {
        history.current.pop()
        change({ ...live, ...prior }, false)
      }
    },
  }
}
type Control = ReturnType<typeof useDesk>
type Props = {
  ctrl: Control
  v: Volume
  book: string
  view?: ReadingView
  revision: number
  agent: AgentConfig
  marks: Passage[]
  jump: (p: Passage) => void
  send: (p: Passage[]) => void
  append: (md: string) => boolean
}
type Run = (text: () => string, receive: (s: string) => string | void) => void
type ViewProps = Props & {
  d: Desk
  run: Run
  busy: boolean
  note: (s: string) => void
  write: (md: string) => void
  follow: (p: Passage) => void
}
// The panel closes to show a source. The book owns the pending request so it
// survives that navigation and a late matrix result can merge with live edits.
function useDeskTask(book: string) {
  const [message, note] = useState('')
  const [provider, working] = useState<AgentConfig['provider']>()
  const task = useRef<AbortController | null>(null)
  const stop = () => {
    task.current?.abort()
    task.current = null
    working(undefined)
  }
  useEffect(() => {
    working(undefined)
    note('')
    return () => {
      task.current?.abort()
      task.current = null
    }
  }, [book])
  const run = (agent: AgentConfig, ...[text, receive]: Parameters<Run>) => {
    if (task.current) return
    const token = new AbortController()
    task.current = token
    working(agent.provider)
    note('')
    void (async () => {
      try {
        const { provider, model, effort } = agent
        const reply = await askForEvidence(
          api,
          { id: uid(), provider, model, effort, prompt: text() },
          token.signal,
        )
        if (!token.signal.aborted) note(receive(reply) || '')
      } catch (e) {
        if (!token.signal.aborted) note(errText(e))
      } finally {
        if (task.current === token) {
          task.current = null
          working(undefined)
        }
      }
    })()
  }
  return { message, note, provider, run, stop }
}
export function ReadingDesk(props: Props) {
  const { ctrl, agent, book } = props
  const { data: d, tab, open } = ctrl
  const { message, note, provider, stop } = ctrl.task
  const busy = !!provider
  const run: Run = (text, receive) => ctrl.task.run(agent, text, receive)
  const panel = useFloating(
    'desk',
    { x: innerWidth - 316, y: 48, bottom: 48 },
    600,
    Math.min(innerHeight - 85, 760),
  )
  const close = () => open(undefined)
  const follow = (p: Passage) => {
    close()
    props.jump(p)
  }
  const write = (md: string) => {
    if (props.append(md)) close()
  }
  const view = d ? { ...props, d, run, busy, note, follow, write } : null
  const canWrite = !!d?.rows.length && tab !== 'people'
  const editingPerson =
    tab === 'people' &&
    ctrl.draft &&
    visibleAt(ctrl.draft.at, props.view) &&
    !d?.people.some((p) => p === ctrl.draft)
  return (
    <section
      className="instant desk"
      {...panel.frame}
      aria-label="精读工作台"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) close()
      }}
    >
      <header className="row" {...panel.head}>
        {panel.grip}
        <strong>精读</strong>
        <span className="desk-save ellip" role="status">
          {ctrl.error
            ? '读取失败'
            : ctrl.saveError
              ? '保存失败'
              : ctrl.writing
                ? '保存中…'
                : d
                  ? editingPerson
                    ? '条目待保存'
                    : '草稿已存本机'
                  : '读取中…'}
        </span>
        {ctrl.undo && (
          <Icon name="撤销上次精读修改" onClick={ctrl.revert} disabled={busy}>
            <Undo2 />
          </Icon>
        )}
        {panel.enlarge}
        <Icon name="关闭精读" onClick={close}>
          <X />
        </Icon>
      </header>
      <div className="row desk-tabs">
        <button aria-pressed={tab === 'compare'} onClick={() => open('compare')}>
          <Columns2 />
          对读
        </button>
        <button aria-pressed={tab === 'people'} onClick={() => open('people')}>
          <Users />
          人物簿
        </button>
        <button aria-pressed={tab === 'matrix'} onClick={() => open('matrix')}>
          <Table2 />
          对照表
        </button>
      </div>
      {ctrl.saveError && d && (
        <div className="desk-status">
          保存失败 · {ctrl.saveError} <button onClick={() => ctrl.change(d, false)}>重试</button>
        </div>
      )}
      {ctrl.error && <p>{ctrl.error}</p>}
      {view &&
        (tab === 'people' ? (
          <Cast {...view} />
        ) : tab === 'matrix' ? (
          <Matrix {...view} />
        ) : (
          <Compare {...view} />
        ))}
      {(message || busy) && (
        <div className="desk-status" role="status">
          {busy ? (
            <>
              {providerName[provider]} 正在核对选文… <button onClick={stop}>停止</button>
            </>
          ) : (
            message
          )}
        </div>
      )}
      {canWrite && (
        <footer className="row">
          <button
            onClick={() => {
              close()
              props.send(d!.rows.map((r) => r.p))
            }}
          >
            带到对谈
          </button>
          <button
            className="primary"
            onClick={() => write(tab === 'matrix' ? matrixNote(d!, book) : compareNote(d!, book))}
          >
            写入本书笔记
          </button>
        </footer>
      )}
      {panel.handles}
    </section>
  )
}

function RowContext({ p, v }: { p: Passage; v: Volume }) {
  const [context, load] = useState<ReturnType<typeof expandRow>>()
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        let text: string | undefined
        if (p.source && p.source !== v.id)
          text = (await api.content(p.source)).find((s) => s.section === p.section)?.text
        else {
          if (!v.known.has(p.section) && !v.pdf) await v.load(p.section)
          text = v.sections[p.section]?.text
        }
        if (active) load(text ? expandRow(p, text) : null)
      } catch {
        if (active) load(null)
      }
    })()
    return () => {
      active = false
    }
  }, [p, v])
  if (!context)
    return (
      <>
        <p>{p.text}</p>
        <small>{context === null ? '位置或原文已变化，仅展示原摘录。' : '正在读取前后文…'}</small>
      </>
    )
  return (
    <p className="desk-expanded">
      {context.before}
      <mark>{p.text}</mark>
      {context.after}
    </p>
  )
}
const label = (p: Passage) =>
  [p.sourceTitle, p.title || '第 ' + (p.section + 1) + ' 节', p.sourcePage ? '原页 ' + p.sourcePage : '']
    .filter(Boolean)
    .join(' · ')
function Compare({ ctrl, d, marks, v, follow }: ViewProps) {
  const [opened, toggle] = useState<string[]>([])
  const { change } = ctrl
  const move = (i: number, offset: number) => {
    const rows = d.rows.slice()
    rows.splice(i + offset, 0, ...rows.splice(i, 1))
    change({ ...d, rows })
  }
  return (
    <div className="desk-body">
      <div className="desk-bar row">
        <span>{d.rows.length} / 6 段</span>
        {marks.length > 0 && (
          <select
            aria-label="从划线加入对读"
            value=""
            onChange={(e) => {
              if (e.target.value) ctrl.collect([marks[Number(e.target.value)]])
            }}
          >
            <option value="">从本书划线添加</option>
            {marks.map((r, i) => (
              <option value={i} key={i}>
                {r.text.slice(0, 64)}
              </option>
            ))}
          </select>
        )}
      </div>
      {!d.rows.length && (
        <div className="desk-empty">
          <BookOpenText />
          <strong>把相隔几页的话放在一起</strong>
          <p>在正文选中文字，点「更多」里的「加入对读」。也可以把对谈里选好的几段一起带过来。</p>
        </div>
      )}
      {d.rows.map(({ p, id }, i) => (
        <article className="desk-row" key={id}>
          <div className="row">
            <small>{String(i + 1).padStart(2, '0')}</small>
            <button
              className="desk-loc ellip"
              title={label(p)}
              aria-label={'定位选文 ' + (i + 1)}
              onClick={() => follow(p)}
            >
              {label(p)}
            </button>
            <Icon
              name={(opened.includes(id) ? '收起' : '展开') + '前后文 ' + (i + 1)}
              onClick={() => toggle(opened.includes(id) ? opened.filter((x) => x !== id) : [...opened, id])}
            >
              {opened.includes(id) ? <ChevronUp /> : <ChevronDown />}
            </Icon>
            <Icon name={'上移选文 ' + (i + 1)} disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Icon>
            <Icon name={'下移选文 ' + (i + 1)} disabled={i === d.rows.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Icon>
            <Icon
              name={'移除对读选文 ' + (i + 1)}
              onClick={() =>
                change({
                  ...d,
                  rows: d.rows.filter((x) => x.id !== id),
                  cells: d.cells.filter((c) => c.row !== id),
                })
              }
            >
              <X />
            </Icon>
          </div>
          {opened.includes(id) ? <RowContext p={p} v={v} /> : <p>{p.text}</p>}
        </article>
      ))}
      {!!d.rows.length && (
        <label className="desk-field">
          对读总评
          <textarea
            aria-label="对读总评"
            placeholder="把几处线索放在一起，你看到了什么？"
            maxLength={30000}
            value={d.comment}
            onChange={(e) => change({ ...d, comment: e.target.value }, 'comment')}
          />
        </label>
      )}
      <p className="desk-tip">展开前后文只在本机查看。带到对谈时只放入选文，等你提问再发送。</p>
    </div>
  )
}
function Cast({ d, ctrl, view, revision, v, agent, book, run, busy, write, note, follow }: ViewProps) {
  const edge = view ? { section: view.section, end: view.end } : undefined
  const draft = ctrl.draft && visibleAt(ctrl.draft.at, edge) ? ctrl.draft : undefined
  const names = draft?.names ?? ''
  const [count, display] = useState(12)
  const skip = draft?.excluded ?? []
  const { analysis, show } = ctrl
  const result = useMemo(
    () => readSoFar(v.sections, names, edge, v.known),
    [v, names, edge?.section, edge?.end, revision],
  )
  const keyOf = (p: { section: number; offset: number }) => p.section + '-' + p.offset
  const hits = useMemo(() => result.hits.filter((p) => !skip.includes(keyOf(p))), [result, skip])
  const sample = hits.length > 24 ? [...hits.slice(0, 12), ...hits.slice(-12)] : hits
  // More pages may add mentions. Keep the prior result tied to its exact
  // evidence, the reader's exclusions and the original spoiler boundary.
  const key = JSON.stringify([book, ctrl.draft?.names, ctrl.draft?.excluded ?? []])
  const savedAnalysis = analysis?.key === key ? analysis : undefined
  const earlier = savedAnalysis && edge && (!draft || !visibleAt(savedAnalysis.source, edge))
  const findings =
    draft &&
    savedAnalysis &&
    !earlier &&
    savedAnalysis.sample.every((p) => v.sections[p.section]?.text.slice(p.start, p.end) === p.text)
      ? savedAnalysis.items
      : []
  const through =
    savedAnalysis && (v.pdf ? '第 ' + (savedAnalysis.source.section + 1) + ' 页' : savedAnalysis.source.title)
  const entries = d.people.filter((p) => visibleAt(p.at, edge))
  const staged = !!draft && d.castDrafts?.includes(draft)
  // Keep older conflicting drafts as independent copies. A later recovery
  // must not silently overwrite this profile or disclose a future draft.
  const others = (d.castDrafts ?? [])
    .filter((p) => p !== draft)
    .map((p) => (draft?.id && p.id === draft.id ? { ...p, id: undefined } : p))
  const recover = (d.castDrafts ?? []).filter((p) => p !== draft && visibleAt(p.at, edge))
  const update = (patch: Partial<CastDraft>) => {
    if (!edge) return
    note('')
    const next = {
      names: '',
      note: '',
      ...draft,
      ...(patch.names !== undefined ? { excluded: [] } : {}),
      ...patch,
      at: edge,
    }
    // A name-only lookup isn't a new draft. Track the first judgment or
    // exclusion immediately so every way out of the editor is safe.
    const keep = !!(next.id || next.note.trim() || next.excluded?.length)
    if (keep && others.length >= 80) return note('本书已有 80 份草稿，请先保存或丢弃一份。')
    if (keep || staged) ctrl.stage(keep ? [next, ...others] : others)
    ctrl.fill(next)
  }
  useEffect(() => {
    display(12)
  }, [names])
  const save = () => {
    if (!edge || !draft || !names.trim()) return
    if (d.people.length >= 80 && !d.people.some((p) => p.id === draft.id))
      return note('本书已记录 80 个条目，请先整理。')
    const saved: Profile = { ...draft, id: draft.id ?? uid(), names: names.trim(), at: edge }
    ctrl.change(
      { ...withDrafts(d, others), people: [saved, ...d.people.filter((p) => p.id !== saved.id)] },
      false,
    )
    ctrl.fill(saved)
    note('已保存，下次读到这里可以接着看。')
  }
  const location = (at: Edge) => {
    const section = v.sections[at.section]
    // Land at the end of the page, even after reflow, to restore its boundary.
    let start = Math.max(0, at.end - 1)
    if (start > 0 && /[\uDC00-\uDFFF]/u.test(section.text.charAt(start))) start--
    return { ...at, title: section.title, start, text: section.text.slice(start, at.end) }
  }
  const checkSource = (p: Passage) => {
    if (savedAnalysis && edge && !earlier) show({ ...savedAnalysis, returnTo: location(edge) })
    follow(p)
  }
  const analyze = () => {
    if (!edge) return
    const source = location(edge)
    run(
      () => castPrompt(names, sample),
      (reply) => {
        const items = parseCast(sample, reply)
        if (!items.length) return '未获得可逐字核对的出处。'
        show({ key, items, source, sample })
      },
    )
  }
  const exportNote = () => {
    const excerpt = findings.length
      ? findings.map((f) => '**' + kinds[f.kind] + '** · ' + f.text + '\n\n' + quoteBlock(f.p, book))
      : sample.map((p) => quoteBlock(p, book))
    write(
      [
        '### 人物与概念 · ' + names,
        draft?.note.trim() ? '我的判断 · ' + draft.note : '',
        findings.length ? '分析截至 ' + through : '',
        ...excerpt,
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
  }
  const visible = hits.length > count ? [...hits.slice(0, count - 1), hits.at(-1)!] : hits
  const group = (kind: 'fact' | 'guess') =>
    findings.some((f) => f.kind === kind) && (
      <div data-kind={kind}>
        <strong>{kind === 'fact' ? '有原句的陈述' : '模型推断'}</strong>
        {findings
          .filter((f) => f.kind === kind)
          .map((f, i) => (
            <button onClick={() => checkSource(f.p)} key={i}>
              {f.text}
              <small>「{f.quote}」</small>
            </button>
          ))}
      </div>
    )
  return (
    <>
      <div className="desk-body">
        <div className="desk-search row">
          <Search size={16} />
          <input
            aria-label="人物、概念或别名"
            placeholder="输入人名或概念，多个别名用顿号分开"
            maxLength={200}
            disabled={!edge}
            value={names}
            onChange={(e) => update({ names: e.target.value })}
          />
          {staged && (
            <Icon
              name="丢弃人物簿草稿"
              onClick={() => {
                if (!window.confirm('丢弃这份人物簿草稿？已保存的条目会保留。')) return
                ctrl.stage(others)
                ctrl.fill(undefined)
              }}
            >
              <Trash2 />
            </Icon>
          )}
          {draft && (
            <Icon name="新查一个条目" onClick={() => ctrl.fill(undefined)}>
              <X />
            </Icon>
          )}
        </div>
        {(!!entries.length || !!recover.length) && (
          <div className="desk-entries">
            {recover.map((p, i) => (
              <button
                key={'draft-' + i}
                className="ellip"
                aria-label={'恢复草稿 ' + (p.names.trim() || '未命名')}
                title={p.note.slice(0, 100)}
                onClick={() => ctrl.fill(p)}
              >
                草稿 · {p.names.trim() || '未命名'}
              </button>
            ))}
            {entries.map((p) => (
              <button
                key={p.id}
                className="ellip"
                aria-label={'打开条目 ' + p.names}
                aria-pressed={draft?.id === p.id}
                onClick={() =>
                  ctrl.fill(
                    d.castDrafts?.find((other) => other.id === p.id && visibleAt(other.at, edge)) ?? p,
                  )
                }
              >
                {p.names}
              </button>
            ))}
          </div>
        )}
        {edge ? (
          <p className="desk-tip">
            只查到当前页 · {v.pdf ? '第 ' + (edge.section + 1) + ' 页' : v.sections[edge.section]?.title}{' '}
            {result.pending > 0 ? ' · ' + result.pending + ' 页或节缺少文字，已跳过' : ''}
          </p>
        ) : (
          <p>等候正文载入…</p>
        )}
        {earlier && (
          <div className="desk-status">
            回看原文时已隐藏后续分析。{' '}
            <button onClick={() => follow(savedAnalysis.returnTo ?? savedAnalysis.source)}>返回分析处</button>
          </div>
        )}
        {names.trim() ? (
          <>
            <div className="desk-bar row">
              <span>
                {result.total - (result.hits.length - hits.length)} 次提及
                {result.total > 1200 ? ' · 仅列首尾各 600 处' : ''}
              </span>
              {skip.length > 0 && (
                <button onClick={() => update({ excluded: [] })}>恢复已排除的 {skip.length} 处</button>
              )}
              <button disabled={busy || !sample.length} onClick={analyze}>
                分析变化
              </button>
            </div>
            <p className="desk-tip">
              点分析才把名称和{hits.length > 24 ? '最早及最近各 12 处' : sample.length + ' 处'}原句交给{' '}
              {providerName[agent.provider]}。模型可能带入书外知识，请核对出处。
            </p>
            <div className="desk-cast">
              <div>
                {!!findings.length && (
                  <div className="desk-findings">
                    <p className="desk-tip">上次分析截至 {through}，后续内容未纳入。</p>
                    {group('fact')}
                    {group('guess')}
                  </div>
                )}
                <label className="desk-field">
                  我的判断
                  <textarea
                    aria-label="我的判断"
                    maxLength={4000}
                    placeholder="留在本机，分析时不发送"
                    value={draft?.note ?? ''}
                    onChange={(e) => update({ note: e.target.value })}
                  />
                </label>
                <div className="row desk-save-person">
                  <button onClick={save}>{draft?.id ? '更新条目' : '记入人物簿'}</button>
                  {draft?.id && !staged && (
                    <Icon
                      name="移除条目"
                      onClick={() => {
                        const removed = d.people.find((p) => p.id === draft.id)
                        if (!removed) return
                        ctrl.change(
                          { ...withDrafts(d, others), people: d.people.filter((p) => p.id !== draft.id) },
                          { removed },
                        )
                        ctrl.fill(undefined)
                      }}
                    >
                      <Trash2 />
                    </Icon>
                  )}
                </div>
              </div>
              <div className="desk-timeline">
                {visible.length === 0 && <p className="desk-tip">已载入的这部分还没找到，试试别名。</p>}
                {visible.map((p, i) => (
                  <div className="desk-hit" key={keyOf(p)}>
                    <button onClick={() => checkSource(p)}>
                      <small>
                        {!i ? '首次 · ' : i === visible.length - 1 ? '最近 · ' : ''}
                        {label(p)}
                      </small>
                      {p.text.slice(0, p.offset - p.start)}
                      <mark>{p.match}</mark>
                      {p.text.slice(p.offset - p.start + p.match.length)}
                    </button>
                    <Icon
                      name="排除本次同名"
                      onClick={() => {
                        if (skip.length >= 1200) return note('已排除 1,200 处，请缩小检索范围。')
                        update({ excluded: [...skip, keyOf(p)] })
                      }}
                    >
                      <X />
                    </Icon>
                  </div>
                ))}
                {hits.length > count && (
                  <button onClick={() => display(count + 24)}>
                    再看中间的 {Math.min(24, hits.length - count)} 处
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="desk-empty">
            <Users />
            <strong>从人物出场到概念演变</strong>
            <p>输入名字或从原文里选词。只查已读到的部分，回翻后暂时隐藏更晚的条目。</p>
          </div>
        )}
      </div>
      {!!sample.length && (
        <footer className="row">
          <small className="ellip">
            {findings.length ? '包含判断、分析和引文' : '包含判断和 ' + sample.length + ' 处原文'}
          </small>
          <button className="primary" onClick={exportNote}>
            写入本书笔记
          </button>
        </footer>
      )}
    </>
  )
}

function Matrix({ d, ctrl, run, busy, agent, follow, note }: ViewProps) {
  const { change, missing, mark } = ctrl
  const byKey = (id: CellKey) => d.cells.find((c) => sameCell(c, id))
  const generate = (jobs: CellKey[]) => {
    if (!jobs.length) return note('没有可补的空格。要重跑一格，请先解锁它。')
    if (jobs.some((key) => !d.cols.find((c) => c.id === key.col)?.name.trim())) return note('请先填好列名。')
    run(
      () => matrixPrompt(d, jobs),
      (reply) => {
        const live = ctrl.current.current!
        const { desk, skipped, missing: failed } = applyCells(live, jobs, reply, d)
        mark((previous) => [...previous.filter((c) => !jobs.some((job) => sameCell(c, job))), ...failed])
        if (desk !== live) change(desk)
        return (
          '填入 ' +
          (jobs.length - skipped) +
          ' 格' +
          (failed.length ? ' · ' + failed.length + ' 格无有效依据，未修改' : '') +
          (skipped > failed.length ? ' · 已保留手动修改' : '') +
          '。请核对引句和结论。'
        )
      },
    )
  }
  const fill = (limit = 6) =>
    generate(
      d.rows
        .slice(0, limit)
        .flatMap((r) => d.cols.map((c) => ({ row: r.id, col: c.id })))
        .filter((key) => {
          const c = byKey(key)
          return !c?.locked && !c?.text.trim()
        }),
    )
  const [pending, replace] = useState<keyof typeof import('../core/desk').templates>()
  const pick = (preset: '文学' | '哲学') => {
    if (d.cells.length && pending !== preset) {
      replace(preset)
      return
    }
    change({ ...d, cols: columns(preset), cells: [] })
    replace(undefined)
  }
  const edit = (key: CellKey, text: string) => {
    mark((list) => list.filter((c) => !sameCell(c, key)))
    change(setCell(d, { ...key, text, kind: 'own', locked: true }), 'cell:' + key.row + ':' + key.col)
  }
  return (
    <div className="desk-body">
      <div className="desk-bar row">
        <span>列模板</span>
        <button disabled={busy} onClick={() => pick('文学')}>
          文学
        </button>
        <button disabled={busy} onClick={() => pick('哲学')}>
          哲学
        </button>
        <button
          disabled={busy || d.cols.length >= 8}
          onClick={() => change({ ...d, cols: [...d.cols, { id: uid(), name: '新列' }] })}
        >
          <Plus />
          添加列
        </button>
      </div>
      {pending && (
        <div className="desk-status">
          切换模板会替换当前各列和填写内容。<button onClick={() => replace(undefined)}>取消</button>{' '}
          <button onClick={() => pick(pending)}>换为{pending}</button>
        </div>
      )}
      {d.rows.length ? (
        <div className="desk-bar row">
          <span>
            {d.rows.length} 段 · {d.cols.length} 列
          </span>
          <button disabled={busy} onClick={() => fill(3)} aria-label="试填前三段">
            {d.rows.length < 3 ? '试填这 ' + d.rows.length + ' 段' : '试填前三段'}
          </button>
          <button disabled={busy} onClick={() => fill()}>
            补齐空格
          </button>
        </div>
      ) : (
        <div className="desk-empty">
          <Table2 />
          <strong>每一行对应一段选文</strong>
          <p>先在原文选中一段，点「更多」里的「加入对读」。你可以自定列名，手写内容或按格提取。</p>
          <button onClick={() => ctrl.open('compare')}>添加对读选文</button>
        </div>
      )}
      <p className="desk-tip">
        编辑自动上锁。试填、补齐和重跑只发送对应原文及列名给 {providerName[agent.provider]}
        。逐字匹配只验证引文，推断请自行判断。
      </p>
      <div className="desk-grid">
        <table className="desk-matrix">
          <thead>
            <tr>
              <th>选文</th>
              {d.cols.map((col, i) => (
                <th key={col.id}>
                  <div className="row">
                    <input
                      maxLength={48}
                      aria-label={'第 ' + (i + 1) + ' 列名称'}
                      value={col.name}
                      placeholder="输入列名"
                      onChange={(e) => {
                        mark((list) => list.filter((c) => c.col !== col.id))
                        change(
                          {
                            ...d,
                            cols: d.cols.map((c) => (c.id === col.id ? { ...c, name: e.target.value } : c)),
                          },
                          'col:' + col.id,
                        )
                      }}
                    />
                    <Icon
                      name={'移除第 ' + (i + 1) + ' 列'}
                      disabled={busy || d.cols.length === 1}
                      onClick={() =>
                        change({
                          ...d,
                          cols: d.cols.filter((c) => c.id !== col.id),
                          cells: d.cells.filter((c) => c.col !== col.id),
                        })
                      }
                    >
                      <X />
                    </Icon>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.rows.map(({ id: row, p }, i) => (
              <tr key={row}>
                <th>
                  <button onClick={() => follow(p)} title={p.text}>
                    <small>
                      {i + 1} · {label(p)}
                    </small>
                    {p.text.length > 90 ? p.text.slice(0, 89) + '…' : p.text}
                  </button>
                </th>
                {d.cols.map(({ id: col, name }, j) => {
                  const key = { row, col },
                    prefix = '第 ' + (i + 1) + ' 行第 ' + (j + 1) + ' 列'
                  const c: Cell = byKey(key) ?? { ...key, text: '', kind: 'own', locked: false }
                  const ref = cellPassage(p, c.quote)
                  const failed = missing.some((cell) => sameCell(cell, key))
                  return (
                    <td key={col}>
                      <div className="row">
                        <small data-kind={failed ? 'guess' : c.kind}>
                          {failed ? '未找到依据' : c.text ? kinds[c.kind] : '待填'}
                        </small>
                        <Icon
                          name={(c.locked ? '解锁' : '锁定') + prefix}
                          onClick={() => change(setCell(d, { ...c, locked: !c.locked }))}
                        >
                          {c.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
                        </Icon>
                        <Icon
                          name={'重跑' + prefix}
                          disabled={busy || c.locked}
                          onClick={() => generate([key])}
                        >
                          <RefreshCw />
                        </Icon>
                      </div>
                      <textarea
                        maxLength={2000}
                        aria-label={'选文 ' + (i + 1) + ' · ' + name}
                        value={c.text}
                        placeholder="写下判断…"
                        onChange={(e) => edit(key, e.target.value)}
                      />
                      <button
                        className="desk-evidence"
                        aria-label={'核对' + prefix}
                        onClick={() => follow(ref)}
                      >
                        {c.quote ? '「' + c.quote + '」' + (ref === p ? ' · 原段' : '') : '查看原段'}
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="desk-tip">用「对读」调整行顺序，单击引句核对原文。</p>
    </div>
  )
}
