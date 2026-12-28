import { useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  GitBranch,
  Trash2,
  ArrowUpRight,
  BookOpen,
  Check,
  Columns2,
  Download,
  FileText,
  FolderOpen,
  Globe,
  Link2,
  Monitor,
  Moon,
  Network,
  NotebookPen,
  Paperclip,
  Plus,
  Quote,
  Rows2,
  Search,
  Sun,
  Unlink,
} from 'lucide-react'
import { readerUrl } from '../core/links'
import {
  visibleTree,
  discardBranch,
  anchorKey,
  type Space,
  type Topic,
  type MaterialInput,
  type Material,
  type Reference,
  learningUrl,
} from '../core/learning'
import {
  focusBranch,
  refOf,
  relate,
  related,
  sessionMarkdown,
  summaryAsk,
  rootTitle,
} from '../core/learning-graph'
import { errText, providerName, selectProvider, type IndexEntry } from '../core/types'
import { api, Icon, Modal, writeClipboard } from './components'
import { ModelFields } from './model-fields'
import {
  learning,
  accents,
  completed,
  studyDefaults,
  type StudyControls,
  type BaseControls,
} from './learning-state'

export function Look({ prefs: p, setPrefs: set, dialog }: BaseControls) {
  return (
    <Modal title="分屏与外观" wide close={() => dialog()}>
      <div className="learn-look">
        <div className="learn-form">
          <h3>分屏</h3>
          <div className="learn-options">
            <button aria-pressed={!p.stacked} onClick={() => set({ stacked: false })}>
              <Columns2 />
              左右分屏
            </button>
            <button aria-pressed={p.stacked} onClick={() => set({ stacked: true })}>
              <Rows2 />
              上下分屏
            </button>
          </div>
          <h3>底色</h3>
          <div className="learn-options">
            {(
              [
                ['light', '浅色', Sun],
                ['dark', '深色', Moon],
                ['auto', '跟随系统', Monitor],
              ] as const
            ).map(([v, name, Icon]) => (
              <button key={v} aria-pressed={p.theme === v} onClick={() => set({ theme: v })}>
                <Icon />
                {name}
              </button>
            ))}
          </div>
          <h3>强调色</h3>
          <div className="learn-options swatches">
            {(Object.keys(accents) as Array<keyof typeof accents>).map((a) => (
              <button key={a} aria-pressed={p.accent === a} onClick={() => set({ accent: a })}>
                <i data-swatch={a}>{p.accent === a && <Check />}</i>
                {accents[a]}
              </button>
            ))}
          </div>
          <div className="learn-look-sample" aria-label="排版预览">
            <div style={{ width: p.width + '%' }}>
              <p>夜色渐深，海面传来船笛声。</p>
              <p>灯塔照亮了小船回港的路。</p>
            </div>
          </div>
        </div>
        <div className="learn-form learn-typeset">
          <div className="row spread">
            <h3>学习排版</h3>
            <button
              type="button"
              className="learn-btn"
              aria-label="重置学习排版"
              onClick={() => set(studyDefaults)}
            >
              恢复默认
            </button>
          </div>
          <h3>换行方式</h3>
          <div className="learn-options">
            <button
              aria-pressed={p.proportional}
              title="等比放大，超过窗口宽度时可横向滚动"
              onClick={() => set({ proportional: true })}
            >
              保持行宽比例
            </button>
            <button
              aria-pressed={!p.proportional}
              title="文字在窗口边缘换行，图表仍可横向滚动"
              onClick={() => set({ proportional: false })}
            >
              随窗口换行
            </button>
          </div>
          <h3>字体</h3>
          <div className="learn-options">
            <button aria-pressed={p.face === 'sans'} onClick={() => set({ face: 'sans' })}>
              系统黑体
            </button>
            <button
              aria-pressed={p.face === 'serif'}
              onClick={() => set({ face: 'serif' })}
              style={{ fontFamily: 'var(--serif)' }}
            >
              宋体
            </button>
          </div>
          {(
            [
              ['zoom', '缩放', 60, 250, 10, '%'],
              ['size', '字号', 12, 40, 1, ' px'],
              ['width', '行宽', 25, 100, 1, '%'],
              ['leading', '行距', 1.2, 2.7, 0.05, ''],
              ['gap', '段距', 0, 2, 0.05, ' em'],
            ] as const
          ).map(([key, title, min, max, step, unit]) => (
            <label key={key} className="learn-adjust">
              {title}
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                aria-label={'学习' + title}
                value={p[key]}
                onChange={(e) => set({ [key]: Number(e.target.value) })}
              />
              <output>
                {p[key]}
                {unit}
              </output>
            </label>
          ))}
          <small>
            ⌘ + / − 缩放首页、对谈和图表，⌘ 0 恢复 100%。
            {p.proportional ? '超出分屏时可横向滚动。' : '文字自动换行，图表可单独滚动。'}
          </small>
        </div>
      </div>
      <div className="actions">
        <button className="primary" onClick={() => dialog()}>
          完成
        </button>
      </div>
    </Modal>
  )
}

export function Model({
  g,
  dialog,
  web,
  useWeb,
  current,
}: BaseControls & { web: boolean; useWeb: (v: boolean) => void; current: boolean }) {
  return (
    <Modal title="模型设置" close={() => dialog()}>
      <div className="learn-form">
        <div className="learn-options">
          {(['codex', 'claude'] as const).map((p) => (
            <button
              key={p}
              aria-pressed={g.agent.provider === p}
              onClick={() => g.setAgent(selectProvider(g.agent, p))}
            >
              {providerName[p]}
            </button>
          ))}
        </div>
        <ModelFields value={g.agent} change={g.setAgent} />
        {g.agent.provider === 'claude' && current && (
          <label className="row">
            <input type="checkbox" checked={web} onChange={(e) => useWeb(e.target.checked)} />
            <Globe />
            仅下一问使用 Claude 联网查证
          </label>
        )}
        <label className="row">
          <input
            type="checkbox"
            checked={!!g.agent.alwaysPreview}
            onChange={(e) => g.setAgent({ ...g.agent, alwaysPreview: e.target.checked })}
          />
          发送前总是预览
        </label>
        <p className="muted">
          模型、推理强度和预览与阅读对谈共用。学习模式可自由拓展，发送时只带入当前路径、所附材料和主动引用。
        </p>
      </div>
      <div className="actions">
        <button
          className="subtle"
          onClick={() => {
            dialog()
            g.settings()
          }}
        >
          完整设置
        </button>
        <button className="primary" onClick={() => dialog()}>
          完成
        </button>
      </div>
    </Modal>
  )
}

export async function readTextFile(file: File): Promise<MaterialInput> {
  if (!/\.(txt|md|markdown|mdx)$/i.test(file.name))
    throw Error('请选择 UTF-8 的 TXT 或 Markdown 文件。电子书可先放进书架。')
  if (file.size > 8000000) throw Error('文件过大，可改为粘贴选段。')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  if (!text.trim() || text.length > 2000000 || text.includes('\0'))
    throw Error('请使用有文字且不超过 200 万字的纯文本材料。')
  return { title: file.name, text }
}
export function MaterialForm({
  initial,
  imported,
  existing,
  books,
  apply,
  close,
}: BaseControls & {
  initial?: MaterialInput
  imported?: string
  existing?: Material[]
  apply: (m?: MaterialInput) => void
  close: () => void
}) {
  const [m, edit] = useState<MaterialInput>(initial ?? { title: '', text: '' })
  const [tab, mode] = useState<'content' | 'books' | 'reuse'>('content')
  const [filename, setFilename] = useState(imported)
  const dirty = useRef(false)
  const [id, pick] = useState('')
  const [sections, list] = useState<IndexEntry[]>([])
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const choose = (data: MaterialInput, source?: string) => {
    if (dirty.current && !window.confirm('用新材料替换当前编辑的内容？')) return
    dirty.current = false
    setFilename(source)
    edit({ title: data.title, text: data.text, url: data.url })
    mode('content')
    warn('')
  }
  const load = async (id: string) => {
    pick(id)
    warn('')
    list([])
    if (!id) return
    wait(true)
    try {
      const result = (await api.content(id)).filter((s) => s.text.trim())
      if (!result.length) warn('没有可用正文。等本书建好索引后重试，或在书里选文进入学习。')
      list(result)
    } catch (e) {
      warn(errText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="参考材料" close={close} wide>
      <div className="learn-form">
        <div className="learn-options">
          <button aria-pressed={tab === 'content' && !filename && !m.url} onClick={() => mode('content')}>
            <FileText />
            粘贴文字
          </button>
          <button aria-pressed={tab === 'content' && !!filename} onClick={() => file.current?.click()}>
            <FolderOpen />
            打开文件
          </button>
          <input
            type="file"
            aria-label="导入材料文件"
            ref={file}
            hidden
            accept=".txt,.md,.markdown,.mdx"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f)
                void readTextFile(f)
                  .then((data) => choose(data, f.name))
                  .catch((e) => warn(errText(e)))
            }}
          />
          <button
            aria-pressed={tab === 'books' || (tab === 'content' && !!m.url)}
            onClick={() => mode('books')}
          >
            <BookOpen />
            书架章节
          </button>
          {!!existing?.length && (
            <button aria-pressed={tab === 'reuse'} onClick={() => mode('reuse')}>
              <Paperclip />
              本空间
            </button>
          )}
        </div>
        {tab === 'content' && (
          <>
            {filename && (
              <div className="row learn-file-origin">
                <span className="ellip" title={filename}>
                  {filename}
                </span>
                <span>已导入副本，编辑不会修改原文件。</span>
                <button className="learn-btn" onClick={() => file.current?.click()}>
                  重新选择
                </button>
              </div>
            )}
            <input
              className="learn-field"
              aria-label="材料标题"
              placeholder="标题（可选）"
              maxLength={400}
              value={m.title}
              onChange={(e) => {
                dirty.current = true
                edit({ ...m, title: e.target.value })
              }}
            />
            <textarea
              data-focus
              aria-label="材料正文"
              placeholder="在这里粘贴材料，或打开 UTF-8 的 TXT、Markdown 文件。"
              value={m.text}
              className="learn-field learn-material"
              onChange={(e) => {
                dirty.current = true
                edit({ ...m, text: e.target.value, url: undefined })
              }}
            />
            <div className="row spread muted">
              <span>材料会随这个问题发送，新分支可继承。更换材料会保留旧版本。</span>
              <small>{m.text.length.toLocaleString()} 字</small>
            </div>
          </>
        )}
        {tab === 'books' && (
          <>
            <select
              aria-label="选择书架书籍"
              className="learn-field"
              value={id}
              disabled={busy}
              onChange={(e) => void load(e.target.value)}
            >
              <option value="">选择一本书…</option>
              {books
                .filter((b) => !b.archived && !b.problem)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    《{b.title}》
                  </option>
                ))}
            </select>
            {busy ? (
              <p>正在读取索引…</p>
            ) : (
              <div className="learn-list">
                {sections.map((item) => (
                  <button
                    key={item.section}
                    className="learn-item row"
                    onClick={() => {
                      const url = readerUrl(id, { section: item.section, start: 0, end: item.text.length })
                      choose({
                        title: '《' + books.find((b) => b.id === id)?.title + '》 · ' + item.title,
                        text: item.text,
                        url: url || undefined,
                      })
                    }}
                  >
                    <span className="ellip">{item.title || '第 ' + (item.section + 1) + ' 节'}</span>
                    <small>{item.text.length} 字</small>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {tab === 'reuse' && (
          <div className="learn-list">
            {existing?.map((x) => (
              <button className="learn-item row" key={x.id} onClick={() => choose(x)}>
                <span className="ellip">
                  {x.title} · {x.text.slice(0, 42)}
                </span>
                <small>{x.text.length} 字</small>
              </button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="learn-trouble">
            {error}
          </p>
        )}
      </div>
      <div className="actions">
        {initial && (
          <button className="subtle" onClick={() => apply(undefined)}>
            取消附加
          </button>
        )}
        <button className="subtle" onClick={close}>
          返回
        </button>
        <button
          className="primary"
          disabled={!m.text.trim() || tab !== 'content'}
          onClick={() => {
            if (m.text.length > 2000000) {
              warn('材料超过 200 万字，请选择其中一部分。')
              return
            }
            apply({
              ...m,
              title:
                m.title.trim().slice(0, 400) ||
                Array.from(m.text.trim().split('\n')[0]).slice(0, 20).join('') ||
                '材料',
            })
          }}
        >
          使用这份材料
        </button>
      </div>
    </Modal>
  )
}
function SearchBox({
  query,
  search,
  label = '搜索空间、问题和回答',
}: {
  query: string
  search: (v: string) => void
  label?: string
}) {
  return (
    <div className="row learn-filter">
      <Search />
      <input
        data-focus
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
    </div>
  )
}
function matches(node: Topic, query: string) {
  const key = query.trim().toLocaleLowerCase()
  return (
    !key ||
    [node.name, node.insight].some((x) => x.toLocaleLowerCase().includes(key)) ||
    node.turns.some(
      (t) => t.question.toLocaleLowerCase().includes(key) || t.answer.toLocaleLowerCase().includes(key),
    )
  )
}
export function SpaceList({
  active,
  dialog,
  fresh,
  open,
  show,
}: BaseControls & { active?: Space; show: 'spaces' | 'unread' | 'archived' }) {
  const [query, search] = useState('')
  const [archived, archive] = useState(show === 'archived')
  const [unreadOnly, filter] = useState(show === 'unread')
  const spaces = learning.spaces
    .filter((s) => !!s.archived === archived)
    .sort((a, b) => b.modified - a.modified)
  const items = spaces.flatMap((s) =>
    (query.trim() || unreadOnly
      ? s.nodes.filter((n) => (!unreadOnly || n.unread) && matches(n, query))
      : [s.nodes[0]]
    ).map((n) => ({ s, n })),
  )
  return (
    <Modal title="学习空间" close={() => dialog()} wide>
      <SearchBox query={query} search={search} />
      <div className="row spread learn-tools-line">
        <div className="learn-options">
          <button
            aria-pressed={!archived && !unreadOnly}
            onClick={() => {
              archive(false)
              filter(false)
            }}
          >
            全部空间
          </button>
          <button
            aria-pressed={unreadOnly}
            onClick={() => {
              archive(false)
              filter(true)
            }}
          >
            未读回答
          </button>
          <button
            aria-pressed={archived}
            onClick={() => {
              archive(true)
              filter(false)
            }}
          >
            已归档
          </button>
        </div>
        <button className="learn-btn" onClick={fresh}>
          <Plus />
          新探索
        </button>
      </div>
      <div className="learn-list">
        {items.map(({ s, n }) => (
          <div key={s.id + n.id} className="learn-result row">
            <button
              className="row learn-item"
              onClick={() => open(s, query.trim() || unreadOnly ? n : undefined)}
            >
              <Network />
              <span className="ellip">
                {n.name}
                {s === active && <small>当前</small>}
                <small>
                  {query.trim() && s.nodes[0] !== n ? s.nodes[0].name + ' · ' : ''}
                  {s.nodes.filter((t) => t.done).length} / {s.nodes.length} 已弄懂 ·{' '}
                  {new Date(s.modified).toLocaleDateString('zh-CN')}
                </small>
              </span>
            </button>
            <button
              className="learn-btn"
              aria-label={(archived ? '恢复 ' : '归档 ') + s.nodes[0].name}
              onClick={() => {
                s.archived = !archived
                learning.change(s)
                if (s === active && s.archived) fresh()
              }}
            >
              {archived ? <ArchiveRestore /> : <Archive />}
              {archived ? '恢复' : '归档'}
            </button>
          </div>
        ))}
        {!items.length && (
          <p className="empty">
            {query
              ? '没找到相关对谈。'
              : unreadOnly
                ? '已读完所有新回答。'
                : archived
                  ? '还没有归档的空间。'
                  : '从一个新问题开始，学习记录会保存在这里。'}
          </p>
        )}
      </div>
    </Modal>
  )
}
type Target = { space: Space; node: Topic; rootName?: string }
const keyOf = (s: Space, n: Topic) => s.id + '/' + n.id
function targets(c: StudyControls, query: string) {
  return [c.s, ...learning.spaces.filter((s) => s !== c.s && !s.archived)].flatMap((space) => {
    let rootName = ''
    return visibleTree(space, undefined, true)
      .map(({ node }) => {
        if (!node.parent) rootName = node.name
        return { space, node, rootName }
      })
      .filter(({ node }) => node !== c.n && matches(node, query))
  })
}
function Label({ target: { space, node, rootName } }: { target: Target }) {
  return (
    <span className="ellip">
      {node.name}
      <small>
        {!node.parent ? '起始问题' : (rootName ?? rootTitle(space, node))} · {completed(node)} 轮
      </small>
    </span>
  )
}

export function SavedForks({ c }: { c: StudyControls }) {
  const n = c.n
  const drafts = n.forkDrafts ?? []
  return (
    <Modal title="分支草稿" close={() => c.dialog()}>
      <p className="hint">
        这些首问只保存在「{n.name}」下。打开草稿会回到原来的分叉位置，不会创建节点或发送。
      </p>
      <div className="learn-list">
        {drafts.map((d, i) => {
          const at = n.turns.findIndex((t) => t.id === d.origin.at) + 1
          const title = d.origin.source ? '原始材料' : at ? '第 ' + at + ' 条回答' : '当前问题'
          const quote = Array.from(d.origin.quote ?? '')
            .slice(0, 40)
            .join('')
          return (
            <div key={anchorKey(d.origin)} className="row learn-result">
              <button
                className="learn-item row"
                aria-label={'继续写第 ' + (i + 1) + ' 份分支草稿'}
                onClick={() => c.arm(n, d.origin)}
              >
                <GitBranch />
                <span>
                  {Array.from(d.draft.trim()).slice(0, 100).join('') || '待填写首问'}
                  <small>
                    {title}
                    {quote ? ' · “' + quote + '”' : ''}
                    {d.refs.length ? ' · 引用 ' + d.refs.length + ' 条' : ''}
                  </small>
                </span>
              </button>
              <Icon
                name={'丢弃第 ' + (i + 1) + ' 份分支草稿'}
                onClick={() => {
                  if (!window.confirm('丢弃这份分支草稿和其中的引用？现有对谈会保留。')) return
                  discardBranch(n, d)
                  c.save()
                  if (!n.forkDrafts?.length) c.dialog()
                }}
              >
                <Trash2 />
              </Icon>
            </div>
          )
        })}
      </div>
      <div className="actions">
        <button className="subtle" onClick={() => c.dialog()}>
          返回对谈
        </button>
      </div>
    </Modal>
  )
}

export function Records({ c, mode }: { c: StudyControls; mode: 'refs' | 'compare' }) {
  const { input } = c
  const [query, search] = useState('')
  const [refs, change] = useState<Reference[]>(input.refs)
  const [error, warn] = useState('')
  const [preview, set] = useState<Reference>()
  const compare = mode === 'compare'
  const list = targets(c, query).filter((t) => compare || completed(t.node) || t.node.insight.trim())
  const apply = (synthesize = false) => {
    if (synthesize) {
      const text = (input.draft.trim() ? input.draft + '\n\n' : '') + summaryAsk(refs)
      if (text.length > 23000) {
        warn('输入框内容太长，请先精简问题。')
        return
      }
      input.draft = text
    }
    input.refs = refs
    c.saveInput()
    c.dialog()
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('.learn-compose textarea')?.focus(),
    )
  }
  const toggle = (s: Space, node: Topic, ref?: Reference) => {
    if (!ref && refs.length >= 25) {
      warn('一轮最多引用 25 条。')
      return
    }
    warn('')
    if (ref) {
      change(refs.filter((x) => x !== ref))
      return
    }
    change([...refs, refOf(s, node)])
  }
  return (
    <Modal title={compare ? '选择左页对谈' : '引用对谈'} close={() => c.dialog()} wide>
      <SearchBox query={query} search={search} />
      <p className="hint">
        {compare
          ? '并排阅读两条讨论，两边的上下文保持独立。'
          : '只在下一问引用已选对谈。超长对谈会节选。生成整理提问会填入草稿，等你发送。'}
      </p>
      <div className="learn-list">
        {list.map((t) => {
          const ref = refs.find((r) => r.space === t.space.id && r.node === t.node.id)
          return compare ? (
            <button
              key={keyOf(t.space, t.node)}
              className="learn-item row"
              onClick={() => c.compare(t.space, t.node)}
            >
              <BookOpen />
              <Label target={t} />
            </button>
          ) : (
            <div key={keyOf(t.space, t.node)} className="row learn-result">
              <label className="learn-item row">
                <input type="checkbox" checked={!!ref} onChange={() => toggle(t.space, t.node, ref)} />
                <Label target={t} />
              </label>
              <button className="learn-btn" onClick={() => set(ref ?? refOf(t.space, t.node))}>
                预览
              </button>
            </div>
          )
        })}
        {!list.length && <p className="empty">{query ? '没找到相关对谈。' : '还没有其他可用对谈。'}</p>}
      </div>
      {preview && (
        <div className="learn-preview">
          <div className="row spread">
            <strong className="ellip">{preview.name}</strong>
            <button className="learn-btn" onClick={() => set(undefined)}>
              收起
            </button>
          </div>
          <pre className="learn-raw">{preview.text}</pre>
        </div>
      )}
      {error && <p className="learn-trouble">{error}</p>}
      {!compare && (
        <div className="actions">
          <button className="subtle" disabled={!refs.length} onClick={() => apply(true)}>
            生成整理提问
          </button>
          <button className="primary" onClick={() => apply()}>
            <Quote />
            引用所选（{refs.length}）
          </button>
        </div>
      )}
    </Modal>
  )
}

export function Connections({ c }: { c: StudyControls }) {
  const { s, n } = c
  const [query, search] = useState('')
  const [label, name] = useState('')
  const links = related(learning.spaces, s, n)
  const list = targets(c, query).filter((x) => !links.some((l) => l.space === x.space && l.node === x.node))
  return (
    <Modal title="关联问题" close={() => c.dialog()} wide>
      <p className="hint">关联可以双向跳转。虚线表示关联，实线表示上下文继承。</p>
      <SearchBox query={query} search={search} />
      {!!links.length && (
        <div className="learn-list learn-linked">
          {links.map((l) => (
            <div key={l.id} className="row learn-result">
              <button className="row learn-item" onClick={() => c.open(l.space, l.node)}>
                <ArrowUpRight />
                <Label target={l} />
                <small>{l.label}</small>
              </button>
              <Icon
                name={'解除关联 ' + l.node.name}
                onClick={() => {
                  l.owner.links = l.owner.links.filter((x) => x.id !== l.id)
                  learning.change(l.owner)
                }}
              >
                <Unlink />
              </Icon>
            </div>
          ))}
        </div>
      )}
      <div className="learn-form">
        <label className="row learn-relation">
          关系名称（可选）
          <input
            className="learn-field"
            aria-label="关联名称"
            maxLength={64}
            placeholder="例如「对比」「原因」"
            value={label}
            onChange={(e) => name(e.target.value)}
          />
        </label>
      </div>
      <div className="learn-list">
        {list.map((t) => (
          <button
            key={keyOf(t.space, t.node)}
            className="learn-item row"
            aria-label={'关联到 ' + t.node.name}
            onClick={() => {
              relate(learning.spaces, s, n, t.space, t.node, label)
              c.save()
              c.dialog()
            }}
          >
            <Link2 />
            <Label target={t} />
            <small>建立关联</small>
            <Plus />
          </button>
        ))}
        {!list.length && <p className="empty">{query ? '没找到相关对谈。' : '还没有其他可以关联的问题。'}</p>}
      </div>
    </Modal>
  )
}

export function Notebook({ c, preview }: { c: StudyControls; preview: boolean }) {
  const { s, n, g } = c
  const [picked, change] = useState(() => new Set([n.id]))
  const [scope, setScope] = useState('仅当前')
  const choose = (label: string, ids: Set<string>) => {
    setScope(label)
    change(ids)
  }
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [file, saved] = useState('')
  const selected = visibleTree(s, undefined, true)
    .map((k) => k.node)
    .filter((x) => picked.has(x.id))
  const md = preview ? sessionMarkdown(s, selected, new Date(), learning.spaces) : ''
  const metadata = md.match(/^---\n[\s\S]*?\n---\n\n/)?.[0] ?? ''
  const title = selected.length === 1 ? selected[0].name : rootTitle(s, selected[0])
  const outlineOnly =
    selected.length > 0 && selected.every((node) => !node.turns.length && !node.insight.trim())
  const write = async (vault: boolean) => {
    if (!selected.length || busy) return
    wait(true)
    warn('')
    try {
      if (vault) {
        const name = await api.saveLearningNote(title, md)
        saved(name)
      } else if (await api.exportMd(title, md)) {
        c.dialog()
        g.toast('学习记录已导出')
      }
    } catch (e) {
      warn(errText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={preview ? '预览导出' : '学习笔记'}
      close={() => {
        if (!busy) c.dialog()
      }}
      wide
    >
      {file ? (
        <div className="learn-form">
          <h3>已写入 Obsidian</h3>
          <p className="muted">Marginalia / 学习记录 / {file}</p>
          <div className="actions">
            <button className="primary" onClick={() => c.dialog()}>
              完成
            </button>
          </div>
        </div>
      ) : preview ? (
        <>
          <div className="learn-export">
            <div className="row">
              <button
                className="learn-btn"
                aria-pressed={scope === '整张导图'}
                onClick={() => choose('整张导图', new Set(s.nodes.map((x) => x.id)))}
              >
                整张导图
              </button>
              <button
                className="learn-btn"
                aria-pressed={scope === '仅已弄懂'}
                onClick={() => choose('仅已弄懂', new Set(s.nodes.filter((x) => x.done).map((x) => x.id)))}
              >
                仅已弄懂
              </button>
              <button
                className="learn-btn"
                aria-pressed={scope === '当前及下级'}
                onClick={() => choose('当前及下级', focusBranch(s, n.id))}
              >
                当前及下级
              </button>
              <button
                className="learn-btn"
                aria-pressed={scope === '仅当前'}
                onClick={() => choose('仅当前', new Set([n.id]))}
              >
                仅当前
              </button>
              <span className="muted">
                {scope === '自定义' ? '自定义 · ' : ''}已选 {selected.length} 个问题
              </span>
            </div>
            <div className="learn-choices">
              {visibleTree(s, undefined, true).map(({ node, depth }) => (
                <label key={node.id} style={{ paddingLeft: Math.min(depth, 6) * 12 }}>
                  <input
                    type="checkbox"
                    checked={picked.has(node.id)}
                    onChange={(e) => {
                      const next = new Set(picked)
                      if (e.target.checked) next.add(node.id)
                      else next.delete(node.id)
                      choose('自定义', next)
                    }}
                  />
                  {node.name}
                  {!node.turns.length && <small className="muted">未提问</small>}
                </label>
              ))}
            </div>
            <div className="learn-export-body">
              {selected.length ? (
                <>
                  <strong title={title} className="ellip">
                    导出文件 · {title}
                  </strong>
                  {selected.length === 1 && selected[0].parent && (
                    <small className="muted ellip">
                      来源 · {rootTitle(s, selected[0])}（仅导出所选问题）
                    </small>
                  )}
                  {metadata && (
                    <details>
                      <summary>文档属性</summary>
                      <pre>{metadata}</pre>
                    </details>
                  )}
                  <pre className="learn-raw">{md.slice(metadata.length)}</pre>
                </>
              ) : (
                <p className="muted">请选择要导出的问题。</p>
              )}
            </div>
            <p className="muted">
              {outlineOnly && <strong>暂无问答。仅导出问题、来源与链接。 </strong>}
              {selected.length > 0 && <>新建到 Obsidian · Marginalia / 学习记录 / {title}.md</>}
            </p>
          </div>
          {error && <p className="learn-trouble">{error}</p>}
          <div className="actions">
            <button className="subtle" disabled={busy} onClick={() => c.dialog('notes')}>
              返回
            </button>
            <button
              className="subtle row"
              disabled={busy || !selected.length}
              onClick={() => void write(false)}
            >
              <Download />
              导出 Markdown
            </button>
            <button
              className={outlineOnly ? 'subtle' : 'primary'}
              disabled={busy || !selected.length}
              onClick={() => void write(true)}
            >
              <NotebookPen />
              写入 Obsidian
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row spread learn-tools-line">
            <h3 className="ellip">{n.name}</h3>
            <button
              className="learn-btn"
              onClick={() => void writeClipboard(learningUrl(s.id, n.id), g, '对谈链接已复制')}
            >
              <Link2 />
              复制回链
            </button>
          </div>
          <textarea
            className="learn-field learn-material"
            aria-label="我的笔记"
            data-focus
            value={n.insight}
            maxLength={2000000}
            placeholder="记下你弄懂的部分、还存疑的地方，或从回答旁摘入一段内容。支持 Markdown。"
            onChange={(e) => {
              n.insight = e.target.value
              c.save(true)
            }}
          />
          <p className="hint">在页边本机自动保存。导出前可以选择要保留的对谈并核对全文。</p>
          <div className="actions">
            <button className="subtle" onClick={() => c.dialog()}>
              完成
            </button>
            <button className="primary" onClick={() => c.dialog('export')}>
              预览导出
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
