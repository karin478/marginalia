import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LiveNote, type NoteEditor } from './live-note'
import { AttachmentName } from './item-name'
import { MindEditor } from './mind-editor'
import {
  PenLine,
  CodeXml,
  TextCursorInput,
  PenTool,
  Plus,
  Download,
  FileInput,
  Eye,
  ArrowUpRight,
  Network,
  ExternalLink,
  Link2,
} from 'lucide-react'
import { api, Icon, type Global, writeClipboard } from './components'
import { readMap } from '../core/mindmap'
import {
  type JournalItem,
  addExcerpt,
  newItem,
  addItem,
  applyPatch,
  queuePatch,
  renameItem,
  itemLink,
  pageEmbeds,
  type Journal,
  type JournalPatch,
} from '../core/journal'
import { errText, type Book, type Passage } from '../core/types'
import { backlink, parseReaderUrl } from '../core/links'
import { safeMarkdown } from './text'
import { useDiagrams } from './diagrams'
import type { Destination } from './volume'

const Board = lazy(async () => {
  Object.assign(window, { EXCALIDRAW_ASSET_PATH: new URL('./', document.baseURI).href })
  if (!document.getElementById('board-style')) {
    const sheet = document.createElement('link')
    sheet.id = 'board-style'
    sheet.rel = 'stylesheet'
    sheet.href = new URL('board.css', document.baseURI).href
    document.head.append(sheet)
  }
  return import('./board')
})

export function useJournal(book: Book, g: Global) {
  const [data, set] = useState<Journal>()
  const latest = useRef<Journal | undefined>(undefined)
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const failed = useRef(new Set<string>())
  const [tab, open] = useState<'long' | 'clips'>()
  const [preview, view] = useState(false)
  const [pageId, selectPage] = useState('')
  const [destination, setDestination] = useState<{ target: string }>()
  const boardGuard = useRef<(() => boolean) | null>(null)
  const pending = useRef(false)
  const queued = useRef<JournalPatch[]>([])
  const [focus, requestFocus] = useState(0)
  const focusAt = useRef<number | undefined>(undefined)
  const [reload, retryLoad] = useState(0)
  const waitingToLeave = useRef(false)
  const [checking, check] = useState(false)
  const checkToken = useRef(0)
  const vault = async (action?: 'merge' | 'choose' | 'open' | 'create') => {
    const previous = latest.current
    if (!previous || pending.current || failed.current.size || boardGuard.current?.()) return
    const token = ++checkToken.current
    if (action) check(true)
    try {
      const remote = action
        ? await api.notebookAction(book.id, action, previous.link?.revision)
        : await api.journal(book.id)
      if ((!action && token !== checkToken.current) || previous !== latest.current) return
      if (
        remote.modified !== previous.modified ||
        remote.body !== previous.body ||
        JSON.stringify(remote.link) !== JSON.stringify(previous.link)
      ) {
        latest.current = remote
        set(remote)
      }
    } catch (e) {
      if (action) g.toast(errText(e))
    } finally {
      if (action) check(false)
    }
  }
  const linked = !!data?.link
  useEffect(() => {
    if (!linked || pageId || checking || busy) return
    const pull = () => {
      if (!document.hidden) void vault()
    }
    window.addEventListener('focus', pull)
    const delayed = data?.link?.state === 'pending' ? setTimeout(pull, 780) : undefined
    const timer = setInterval(() => {
      if (document.hasFocus() && document.querySelector('.journal')) pull()
    }, 5000)
    return () => {
      window.removeEventListener('focus', pull)
      clearInterval(timer)
      clearTimeout(delayed)
      checkToken.current++
    }
  }, [book.id, linked, data?.link?.state, busy, pageId, checking, data?.body])
  useEffect(() => {
    let live = true
    void api
      .journal(book.id)
      .then((j) => {
        if (live) {
          latest.current = j
          set(j)
          warn('')
        }
      })
      .catch((e) => {
        if (live) warn(errText(e))
      })
    const guard = (e: Event) => {
      if (!boardGuard.current?.() && !pending.current && !failed.current.size) return
      e.preventDefault()
      waitingToLeave.current = true
      const visible = document.querySelector<HTMLElement>('.journal,.board-window')?.getClientRects().length
      if (!visible) g.toast('尚未保存，内容仍在此窗口。请打开本书笔记重试。')
    }
    window.addEventListener('beforeunload', guard)
    window.addEventListener('reader-leave-note', guard)
    return () => {
      live = false
      window.removeEventListener('beforeunload', guard)
      window.removeEventListener('reader-leave-note', guard)
    }
  }, [book.id, reload])
  // Start the first write immediately and coalesce later keystrokes while it
  // is pending. A slow or failed older save can never overwrite a newer draft.
  const flush = async () => {
    if (pending.current) return
    pending.current = true
    work(true)
    try {
      while (queued.current.length) {
        const patch = queued.current.shift()!
        const fields = Object.keys(patch).map((k) => (k === 'item' ? 'item:' + patch.item!.id : k))
        try {
          await api.saveJournal(book.id, patch, latest.current?.link?.version)
          for (const k of fields) failed.current.delete(k)
          if (!failed.current.size) warn('')
        } catch (e) {
          for (const k of fields) failed.current.add(k)
          warn(errText(e))
        }
      }
    } finally {
      pending.current = false
      work(false)
      if (waitingToLeave.current && !failed.current.size) g.toast('')
      waitingToLeave.current = false
    }
  }
  const save = (patch: JournalPatch) => {
    if (!latest.current) return
    const j = applyPatch(latest.current, patch)
    if (j.link && j.link.state !== 'conflict') j.link = { ...j.link, state: 'pending' }
    checkToken.current++
    latest.current = j
    set(j)
    queuePatch(queued.current, patch)
    void flush()
  }
  const retry = () => {
    if (!latest.current) {
      retryLoad((n) => n + 1)
      return
    }
    if (pending.current) return
    const patch: JournalPatch = {}
    if (failed.current.has('body')) patch.body = latest.current.body
    if (failed.current.has('drawing')) patch.drawing = latest.current.drawing
    for (const entry of latest.current.items ?? []) {
      if (failed.current.has('item:' + entry.id)) save({ item: entry })
    }
    if (Object.keys(patch).length) save(patch)
  }
  const append = (md: string, kind: 'discussion' | 'quote' = 'discussion') => {
    const old = latest.current
    if (!old) {
      g.toast(error ? '本书笔记未能打开，请重试。' : '正在打开本书笔记，请稍后再试。')
      return
    }
    const body = addExcerpt(old.body, md, old.link ? kind : 'plain')
    save({ body })
    focusAt.current = body.lastIndexOf(md) + md.length
    open('long')
    view(false)
    requestFocus((v) => v + 1)
  }
  const cite = (pins: Passage[]) =>
    append(
      pins
        .map((r) => '> ' + r.text.replace(/\n/g, '\n> ') + '\n\n' + backlink(r.source || book.id, r))
        .join('\n\n'),
      'quote',
    )
  return {
    data,
    tab,
    open,
    preview,
    view,
    busy,
    error,
    save,
    editItem: (id: string, edit: { name: string } | { content: string }) => {
      const journal = latest.current
      const item = journal?.items?.find((i) => i.id === id)
      if (!item || !journal) return
      const patch =
        'name' in edit
          ? renameItem(journal.body, item, edit.name)
          : { item: { ...item, content: edit.content } }
      if (patch.item) save(patch)
    },
    cite,
    append,
    focus,
    focusAt,
    reveal: (entry: import('../core/connected').RefNote) => {
      open('long')
      view(false)
      setDestination(entry.target ? { target: entry.target } : undefined)
      selectPage(entry.item ?? '')
      if (!entry.item) {
        focusAt.current = entry.index
        requestFocus((n) => n + 1)
      }
    },
    pageId,
    destination,
    selectPage: (page: string) => {
      setDestination(undefined)
      selectPage(page)
    },
    vault,
    checking,
    retry,
    boardGuard,
  }
}
export type JournalControl = ReturnType<typeof useJournal>
function Fragment({ source }: { source: string }) {
  const html = safeMarkdown(source, 0, true)
  const diagram = useDiagrams(html)
  return <div ref={diagram} dangerouslySetInnerHTML={{ __html: html }} />
}
function Preview({
  source,
  follow,
  items,
  open,
}: {
  source: string
  follow: (url: string) => void
  items: JournalItem[]
  open: (id: string) => void
}) {
  const parts: (JournalItem | string)[] = []
  let start = 0
  for (const m of pageEmbeds(source)) {
    const entry = items.find((p) => itemLink(p) === m.file || p.file === m.file)
    if (!entry) continue
    parts.push(source.slice(start, m.start), entry)
    start = m.end
  }
  parts.push(source.slice(start))
  const bare = source.replace(/\]\(yebian:\/\/read\/[^)]+\)/g, ']')
  const links = [
    ...new Set(bare.match(/yebian:\/\/read\/[a-f0-9]{64}\?section=\d+&start=\d+&end=\d+/g) ?? []),
  ]
  return (
    <div
      className="journal-preview answer"
      onClick={(e) => {
        const url = (e.target as Element).closest<HTMLElement>('button[data-reader]')?.dataset.reader
        if (url && parseReaderUrl(url)) follow(url)
      }}
    >
      {parts.map((part, i) =>
        typeof part === 'string' ? (
          <Fragment key={i} source={part} />
        ) : (
          <button key={i} className="page-entry" onClick={() => open(part.id)}>
            {part.kind === 'board' ? <PenTool /> : <Network />}
            <span>
              <strong>{part.name}</strong>
              <small>{part.kind === 'board' ? 'Excalidraw 白板' : 'Markmind 思维导图'}</small>
            </span>
            <ArrowUpRight />
          </button>
        ),
      )}
      {links.map((url, i) =>
        parseReaderUrl(url) ? (
          <button key={url} className="journal-link" onClick={() => follow(url)}>
            回到原文 {i + 1}
            <ArrowUpRight size={14} />
          </button>
        ) : null,
      )}
    </div>
  )
}
function VaultLink({ j }: { j: JournalControl }) {
  const link = j.data!.link!
  const [compare, toggle] = useState(false)
  const disabled = j.busy || j.checking
  const same = link.state === 'linked'
  const text =
    link.state === 'ready'
      ? '保存到 Obsidian'
      : same
        ? '已同步至 Obsidian'
        : link.state === 'pending'
          ? '本机已存 · 同步中'
          : link.state === 'conflict'
            ? '查看两份改动'
            : '重试同步'
  return (
    <div className="journal-vault">
      {!!link.message && link.state !== 'ready' && link.state !== 'pending' && <small>{link.message}</small>}
      {compare && link.state === 'conflict' && (
        <div className="journal-conflict">
          {link.attachment && (
            <p>
              {link.attachments?.join('、')} 在 Obsidian
              里的原件会保留。页边里的改动将分别另存为「本机稿」，作为新条目加在笔记末尾。
            </p>
          )}
          {link.external !== undefined && (
            <>
              <strong>Obsidian 中的版本</strong>
              <pre>{link.external}</pre>
              <strong>页边本机稿</strong>
              <pre>{j.data!.body}</pre>
              <p>保留 Obsidian 正文，把本机稿中不同的部分附在后面。</p>
            </>
          )}
          <button disabled={disabled} onClick={() => void j.vault('merge')}>
            合并并保留两份
          </button>
          <button onClick={() => toggle(false)}>稍后处理</button>
        </div>
      )}
      <div className="row">
        <button
          className="ellip"
          aria-label={text}
          disabled={disabled}
          title={link.path ?? link.message}
          onClick={() => {
            if (link.state === 'conflict') toggle((v) => !v)
            else void j.vault(link.state === 'ready' ? 'create' : undefined)
          }}
        >
          {j.checking ? '核对中…' : text}
        </button>
        {same && (
          <Icon name="在 Obsidian 打开本书笔记" disabled={disabled} onClick={() => void j.vault('open')}>
            <ExternalLink />
          </Icon>
        )}
        <Icon name="关联已有读书笔记" disabled={disabled} onClick={() => void j.vault('choose')}>
          <Link2 />
        </Icon>
      </div>
    </div>
  )
}
export function Notebook({
  book,
  journal: j,
  count,
  children,
  write,
  exportMd,
  follow,
  g,
  from,
}: {
  book: Book
  journal: JournalControl
  count: number
  children: React.ReactNode
  write: () => void
  exportMd: () => void
  follow: (d: Destination) => void
  g: Global
  from: Destination
}) {
  const editor = useRef<NoteEditor | null>(null)
  const [source, toggleSource] = useState(() => {
    try {
      return localStorage.getItem('notebook-mode') === 'source'
    } catch {
      return false
    }
  })
  const switchMode = () => {
    try {
      localStorage.setItem('notebook-mode', source ? 'live' : 'source')
    } catch {}
    j.view(false)
    toggleSource(!source)
  }
  const visitLink = (url: string) => {
    const loc = parseReaderUrl(url)
    if (loc) loc.book === book.id ? follow(loc) : g.follow(loc.book, loc, from)
  }
  const mapFile = useRef<HTMLInputElement>(null)
  const items = j.data?.items ?? []
  const active = items.find((x) => x.id === j.pageId)
  const cursor = useRef<{ tail: number; top: number } | undefined>(undefined)
  const show = (id: string) => {
    if (!j.data) return
    if (editor.current)
      cursor.current = {
        tail: j.data.body.length - editor.current.selectionStart,
        top: editor.current.scrollTop,
      }
    j.selectPage(id)
  }
  const done = () => {
    if (j.busy || j.boardGuard.current?.()) return
    j.selectPage('')
    requestAnimationFrame(() => {
      const el = editor.current
      if (el && cursor.current) {
        const at = Math.max(0, el.value.length - cursor.current.tail)
        el.focus()
        el.setSelectionRange(at, at)
        el.scrollTop = cursor.current.top
      }
    })
  }
  const defaultPosition = () => {
    const body = j.data?.body ?? ''
    const heading = j.data?.link && /^##[ \t]+边读边想[ \t]*$/m.exec(body)
    if (!heading) return body.length
    const at = heading.index + heading[0].length
    const end = body.slice(at).search(/^#{1,2}[ \t]/m)
    return end < 0 ? body.length : Math.max(at, at + end - 1)
  }
  const insert = (kind: JournalItem['kind'], imported?: { name: string; content: string }) => {
    if (!j.data || j.error) return
    const label = kind === 'board' ? '白板 ' : '思维导图 '
    const item = newItem(
      kind,
      g.editions[0]?.title ?? book.title,
      imported?.name || label + (items.filter((p) => p.kind === kind).length + 1),
    )
    if (imported) item.content = imported.content
    const offset = editor.current?.selectionEnd ?? defaultPosition()
    const patch = addItem(j.data, item, offset)
    cursor.current = { tail: j.data.body.length - offset, top: editor.current?.scrollTop ?? 0 }
    j.save(patch)
    j.open('long')
    j.selectPage(item.id)
  }
  const importMap = async (file: File) => {
    try {
      if (file.size > 16_000_000 || !file.name.toLowerCase().endsWith('.md'))
        throw Error('请选择 Markmind 的 Markdown 文件。')
      const content = await file.text()
      const map = readMap(content)
      const name = map.mindData[0].find((n) => n.isRoot)!.text
      if (!mapFile.current) return
      insert('map', { name, content })
    } catch (e) {
      g.toast(e instanceof SyntaxError ? '导图 JSON 无法解析，原文件未改动。' : errText(e))
    }
  }
  const clips = j.tab === 'clips' || (!j.tab && !!count && !j.data?.body)
  useLayoutEffect(() => {
    const node = editor.current
    if (node && j.data?.link) {
      const at = defaultPosition()
      node.setSelectionRange(at, at)
    }
  }, [j.data?.book, j.preview, clips, !!active])
  useEffect(() => {
    const node = editor.current
    if (node && j.focus && j.focusAt.current != null) {
      node.focus()
      const at = j.focusAt.current
      j.focusAt.current = undefined
      node.setSelectionRange(at, at)
      if (at >= node.value.length - 2) node.scrollTop = node.scrollHeight
      else
        node.scrollTop = Math.max(0, (node.scrollHeight * at) / node.value.length - node.clientHeight * 0.74)
    }
  }, [j.focus, !!active])
  if (active) {
    if (active.kind === 'map') return <MindEditor key={active.id} item={active} j={j} close={done} />
    return (
      <Suspense fallback={<div className="board-loading">正在打开白板…</div>}>
        <Board key={active.id} control={j} item={active} dark={g.night} close={done} />
      </Suspense>
    )
  }
  return (
    <>
      <div className="journal-nav row">
        <button aria-pressed={!clips} onClick={() => j.open('long')}>
          本书笔记
        </button>
        <button aria-pressed={clips} onClick={() => j.open('clips')}>
          摘录与批注{count ? ' ' + count : ''}
        </button>
      </div>
      {clips ? (
        children
      ) : (
        <div className="notes journal" aria-label="本书笔记">
          <div className="row journal-tools">
            <Icon
              name={source ? '切换到实时预览' : '切换到 Markdown 源码'}
              disabled={!j.data}
              aria-pressed={source}
              onClick={switchMode}
            >
              {source ? <TextCursorInput size={15} /> : <CodeXml size={15} />}
            </Icon>
            <Icon
              name={j.preview ? '编辑长笔记' : '预览长笔记'}
              disabled={!j.data}
              aria-pressed={j.preview}
              onClick={() => j.view(!j.preview)}
            >
              {j.preview ? <PenLine size={15} /> : <Eye size={15} />}
            </Icon>
            <button
              className="row"
              aria-label="插入白板"
              disabled={!j.data || !!j.error}
              title="在光标处插入 Excalidraw 白板"
              onClick={() => insert('board')}
            >
              <PenTool size={15} />
              白板
            </button>
            <button
              className="row"
              aria-label="插入思维导图"
              disabled={!j.data || !!j.error}
              title="在光标处插入 Markmind 思维导图"
              onClick={() => insert('map')}
            >
              <Network size={15} />
              思维导图
            </button>
            <input
              ref={mapFile}
              hidden
              aria-label="导入 Markmind 文件"
              type="file"
              accept=".md"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void importMap(file)
              }}
            />
            <Icon
              name="从 Markmind 文件插入思维导图"
              disabled={!j.data || !!j.error}
              onClick={() => mapFile.current?.click()}
            >
              <FileInput />
            </Icon>
            <Icon
              name="在当前位置写想法"
              onClick={() => {
                j.open('clips')
                write()
              }}
            >
              <Plus />
            </Icon>
            <Icon name="导出 Markdown" onClick={exportMd}>
              <Download />
            </Icon>
          </div>
          {!!items.length && (
            <nav className="journal-pages" aria-label="本书附件">
              {items.map((x) => (
                <div className="attachment-chip" key={x.id}>
                  <button aria-label={'打开' + x.name} title={x.name} onClick={() => show(x.id)}>
                    {x.kind === 'map' ? <Network size={14} /> : <PenTool size={14} />}
                    <span className="ellip">{x.name}</span>
                  </button>
                  <AttachmentName compact item={x} commit={(name) => j.editItem(x.id, { name })} />
                </div>
              ))}
            </nav>
          )}
          {j.error && (
            <div className="journal-error" role="alert">
              <strong>{j.data ? '尚未保存，内容仍在此窗口' : '未能加载本书笔记'}</strong>
              <div>{j.error}</div>
              <button disabled={j.busy} onClick={j.retry}>
                {j.data ? '重试保存' : '重新加载'}
              </button>
              {j.data?.body && (
                <button onClick={() => void writeClipboard(j.data!.body, g, '已复制笔记全文')}>
                  复制全文
                </button>
              )}
            </div>
          )}
          {j.data &&
            (j.preview ? (
              <Preview source={j.data.body} items={items} open={show} follow={visitLink} />
            ) : (
              <LiveNote
                source={source}
                editor={editor}
                body={j.data.body}
                items={items}
                open={show}
                follow={visitLink}
                limit={() => g.toast('笔记已超过 400 万字，请缩短后再粘贴。')}
                change={(body) => j.save({ body })}
              />
            ))}
          <footer className="row spread">
            <span>{j.data?.body.length ?? 0} 字</span>
            {j.data?.link && !j.error && <VaultLink j={j} />}
            {!j.error && !j.data?.link && (
              <span role="status">{!j.data ? '正在读取…' : j.busy ? '正在保存…' : '已自动保存'}</span>
            )}
          </footer>
        </div>
      )}
    </>
  )
}
