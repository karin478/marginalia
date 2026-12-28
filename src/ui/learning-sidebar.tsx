import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Folder as FolderIcon,
  FolderPlus,
  Network,
  PanelLeft,
} from 'lucide-react'
import type { Space } from '../core/learning'
import {
  addFolder,
  emptyTree,
  folderChoices,
  moveFolder,
  patchFolder,
  placeSpace,
  readTree,
  removeFolder,
  treeRows,
  type Folder,
  type LearningTree,
} from '../core/learning-tree'
import { errText } from '../core/types'
import { api, Icon, Modal, useLive } from './components'
import { learning } from './learning-state'

const narrow = matchMedia('(max-width: 1080px)')
// A wide window keeps the list beside the map and remembers it. A narrow one
// has no room for both, so there the list is only a temporary layer.
export function useSidebar(side: boolean, remember: (open: boolean) => void) {
  const [tight, setTight] = useState(narrow.matches)
  const [peek, setPeek] = useState(false)
  useEffect(() => {
    const change = () => {
      setTight(narrow.matches)
      setPeek(false)
    }
    narrow.addEventListener('change', change)
    return () => narrow.removeEventListener('change', change)
  }, [])
  const open = tight ? peek : side
  return {
    open,
    floating: tight,
    toggle: () => (tight ? setPeek(!peek) : remember(!side)),
    // Following a link closes the temporary layer, never the remembered list.
    settle: () => setPeek(false),
  }
}
type Sidebar = ReturnType<typeof useSidebar>

export function SidebarToggle({ bar }: { bar: Sidebar }) {
  return (
    <Icon name={bar.open ? '收起画布栏' : '显示画布栏'} aria-expanded={bar.open} onClick={bar.toggle}>
      <PanelLeft />
    </Icon>
  )
}

function useTree(toast: (message: string) => void) {
  const [tree, set] = useState<LearningTree>()
  const live = useRef(tree)
  const report = useLive(toast)
  useEffect(() => {
    let gone = false
    void api.settings().then(
      (s) => {
        if (gone) return
        live.current = readTree(s.learningTree)
        set(live.current)
      },
      (e) => {
        if (!gone) report.current('没能读取文件夹：' + errText(e))
      },
    )
    return () => {
      gone = true
    }
  }, [])
  // Until the saved folders are read, nothing may be written over them.
  const update = (change: (tree: LearningTree) => LearningTree) => {
    if (!live.current) return
    const next = change(live.current)
    if (next === live.current) return
    live.current = next
    set(next)
    void api.setting('learningTree', next).catch((e) => report.current('文件夹改动尚未保存：' + errText(e)))
  }
  return { tree, update }
}

type Target = { folder: Folder; space?: undefined } | { space: Space; folder?: undefined }
type Action =
  { kind: 'create'; parent?: string } | { kind: 'rename'; target: Target } | { kind: 'move'; target: Target }
const nameOf = (t: Target) => (t.folder ? t.folder.name : t.space.nodes[0].name)
const idOf = (t: Target) => (t.folder ? t.folder.id : t.space.id)

export function LearningSidebar({
  bar,
  active,
  open,
  fresh,
  archive,
  toast,
}: {
  bar: Sidebar
  active?: Space
  open: (s: Space) => void
  fresh: () => void
  archive: () => void
  toast: (message: string) => void
}) {
  const { tree, update } = useTree(toast)
  const [menu, setMenu] = useState<{ target: Target; at: DOMRect }>()
  const [action, act] = useState<Action>()
  const [over, setOver] = useState<string>()
  const drag = useRef<Target>(undefined)
  const shown = tree ?? emptyTree()
  const spaces = learning.spaces.filter((s) => !s.archived)
  const archived = learning.spaces.length - spaces.length
  const rows = treeRows(shown, spaces)

  const place = (target: Target, folder?: string) =>
    update((t) =>
      target.folder ? moveFolder(t, target.folder.id, folder) : placeSpace(t, target.space.id, folder),
    )
  // Dropping on a canvas files next to it, dropping on empty space un-files.
  const zone = (key: string, folder?: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag.current) return
      e.preventDefault()
      e.stopPropagation()
      if (over !== key) setOver(key)
    },
    onDrop: (e: DragEvent) => {
      if (!drag.current) return
      e.preventDefault()
      e.stopPropagation()
      place(drag.current, folder)
      drag.current = undefined
      setOver(undefined)
    },
  })
  const row = (target: Target, depth: number, folder: string | undefined, children: ReactNode) => (
    <div
      key={idOf(target)}
      className="learn-shelf-row"
      data-row={nameOf(target)}
      data-depth={depth}
      data-over={(target.folder && over === target.folder.id) || undefined}
      data-current={(target.space && target.space === active) || undefined}
      style={{ paddingLeft: 6 + depth * 14 }}
      draggable
      onDragStart={(e) => {
        drag.current = target
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', nameOf(target))
      }}
      onDragEnd={() => {
        drag.current = undefined
        setOver(undefined)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ target, at: new DOMRect(e.clientX, e.clientY, 0, 0) })
      }}
      {...zone(idOf(target), folder)}
    >
      {children}
      <Icon
        name={'管理 ' + nameOf(target)}
        aria-haspopup="menu"
        className="learn-shelf-more"
        onClick={(e) => setMenu({ target, at: e.currentTarget.getBoundingClientRect() })}
      >
        <Ellipsis />
      </Icon>
    </div>
  )
  return (
    <>
      {bar.floating && <div className="learn-shelf-shade" onClick={bar.settle} />}
      <aside
        className="learn-shelf"
        aria-label="学习画布"
        data-floating={bar.floating || undefined}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !bar.floating || e.defaultPrevented) return
          e.stopPropagation()
          bar.settle()
        }}
      >
        <div className="row spread learn-shelf-head">
          <strong>学习画布</strong>
          <Icon name="新建文件夹" disabled={!tree} onClick={() => act({ kind: 'create' })}>
            <FolderPlus />
          </Icon>
        </div>
        <div className="learn-shelf-list" data-over={over === '' || undefined} {...zone('')}>
          {rows.map((r) =>
            r.folder
              ? row(
                  { folder: r.folder },
                  r.depth,
                  r.folder.id,
                  <button
                    className="row"
                    aria-label={(r.folder.fold ? '展开 ' : '折叠 ') + r.folder.name}
                    aria-expanded={!r.folder.fold}
                    title={r.folder.name}
                    onClick={() => update((t) => patchFolder(t, r.folder.id, { fold: !r.folder.fold }))}
                  >
                    {r.folder.fold ? <ChevronRight /> : <ChevronDown />}
                    <FolderIcon />
                    <span className="ellip">{r.folder.name}</span>
                    <small>{r.count || ''}</small>
                  </button>,
                )
              : row(
                  { space: r.space },
                  r.depth,
                  shown.places[r.space.id],
                  <button
                    className="row"
                    aria-label={'打开画布 ' + r.space.nodes[0].name}
                    aria-current={r.space === active ? 'true' : undefined}
                    title={r.space.nodes[0].name}
                    onClick={() => {
                      if (r.space !== active) open(r.space)
                      bar.settle()
                    }}
                  >
                    <Network />
                    <span className="ellip">{r.space.nodes[0].name}</span>
                    {r.space.nodes.some((n) => n.unread) && <i role="img" aria-label="有未读回答" />}
                    <small title="已弄懂 / 全部问题">
                      {r.space.nodes.filter((n) => n.done).length}/{r.space.nodes.length}
                    </small>
                  </button>,
                ),
          )}
          {!rows.length && <p className="hint">问出第一个问题后，画布会列在这里。</p>}
        </div>
        {archived > 0 && (
          <button className="row learn-shelf-archive" onClick={archive}>
            <Archive />
            已归档 {archived}
          </button>
        )}
      </aside>
      {menu && (
        <RowMenu
          at={menu.at}
          name={nameOf(menu.target)}
          close={() => setMenu(undefined)}
          items={menuItems(menu.target)}
        />
      )}
      {action?.kind === 'move' && (
        <MoveForm
          tree={shown}
          target={action.target}
          close={() => act(undefined)}
          move={(folder) => {
            place(action.target, folder)
            act(undefined)
          }}
        />
      )}
      {(action?.kind === 'create' || action?.kind === 'rename') && (
        <NameForm action={action} close={() => act(undefined)} apply={(name) => rename(action, name)} />
      )}
    </>
  )
  function rename(action: Exclude<Action, { kind: 'move' }>, name: string) {
    if (action.kind === 'create') update((t) => addFolder(t, name, action.parent).tree)
    else if (action.target.folder) {
      const { id } = action.target.folder
      update((t) => patchFolder(t, id, { name }))
    } else {
      action.target.space.nodes[0].name = name
      learning.change(action.target.space)
    }
    act(undefined)
  }
  function menuItems(target: Target): [string, () => void][] {
    const shared: [string, () => void][] = [
      ['重命名', () => act({ kind: 'rename', target })],
      ['移动到…', () => act({ kind: 'move', target })],
    ]
    if (target.folder) {
      const { id } = target.folder
      return [
        ['新建子文件夹', () => act({ kind: 'create', parent: id })],
        ...shared,
        ['删除文件夹', () => update((t) => removeFolder(t, id))],
      ]
    }
    return [
      ...shared,
      [
        '归档',
        () => {
          target.space.archived = true
          learning.change(target.space)
          if (target.space === active) fresh()
        },
      ],
    ]
  }
}

function RowMenu({
  at,
  name,
  items,
  close,
}: {
  at: DOMRect
  name: string
  items: [string, () => void][]
  close: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const done = useLive(close)
  useLayoutEffect(() => {
    const el = ref.current!
    const back = document.activeElement
    el.style.left = Math.max(8, Math.min(at.left, innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(at.bottom + 4, innerHeight - el.offsetHeight - 8)) + 'px'
    el.querySelector('button')?.focus()
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) done.current()
    }
    const leave = () => done.current()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('blur', leave)
    window.addEventListener('resize', leave)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('blur', leave)
      window.removeEventListener('resize', leave)
      if (back instanceof HTMLElement && el.contains(document.activeElement)) back.focus()
    }
  }, [])
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={name}
      className="learn-shelf-menu"
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
        const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const list = [...ref.current!.querySelectorAll('button')]
        const i = list.indexOf(document.activeElement as HTMLButtonElement)
        list[(i + step + list.length) % list.length].focus()
      }}
    >
      {items.map(([label, run]) => (
        <button
          key={label}
          role="menuitem"
          onClick={() => {
            close()
            run()
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function NameForm({
  action,
  apply,
  close,
}: {
  action: Exclude<Action, { kind: 'move' }>
  apply: (name: string) => void
  close: () => void
}) {
  const canvas = action.kind === 'rename' && !!action.target.space
  const [value, set] = useState(action.kind === 'rename' ? nameOf(action.target) : '')
  const done = () => {
    if (value.trim()) apply(value.trim())
  }
  return (
    <Modal
      title={action.kind === 'create' ? '新建文件夹' : canvas ? '重命名画布' : '重命名文件夹'}
      close={close}
    >
      <input
        className="learn-field"
        data-focus
        aria-label={canvas ? '画布名称' : '文件夹名称'}
        value={value}
        maxLength={canvas ? 120 : 80}
        onFocus={(e) => e.target.select()}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          // Closing returns focus to the opener, which would take the same Enter as a click.
          e.preventDefault()
          done()
        }}
      />
      {canvas && <p className="hint">也会改起始问题的标题，原来的提问和回答不变。</p>}
      <div className="actions">
        <button className="primary" disabled={!value.trim()} onClick={done}>
          {action.kind === 'create' ? '新建' : '保存'}
        </button>
      </div>
    </Modal>
  )
}

function MoveForm({
  tree,
  target,
  move,
  close,
}: {
  tree: LearningTree
  target: Target
  move: (folder?: string) => void
  close: () => void
}) {
  const now = target.folder ? target.folder.parent : tree.places[target.space.id]
  const choices = folderChoices(tree, target.folder?.id)
  return (
    <Modal title={'把「' + nameOf(target) + '」移动到'} close={close}>
      <div className="learn-list learn-shelf-choices">
        <button className="row" aria-current={!now ? 'true' : undefined} onClick={() => move()}>
          最外层
        </button>
        {choices.map(({ folder, depth }) => (
          <button
            key={folder.id}
            className="row"
            aria-current={now === folder.id ? 'true' : undefined}
            style={{ paddingLeft: 12 + depth * 16 }}
            onClick={() => move(folder.id)}
          >
            <FolderIcon />
            <span className="ellip">{folder.name}</span>
          </button>
        ))}
      </div>
      {!choices.length && <p className="hint">还没有别的文件夹，先在画布栏右上角新建一个。</p>}
    </Modal>
  )
}
