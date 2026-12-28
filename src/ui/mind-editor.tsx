import { useLayoutEffect, useRef, useState, useMemo } from 'react'
import {
  Undo2,
  Redo2,
  Download,
  Trash2,
  Minus,
  Plus,
  Scan,
  ChevronRight,
  ChevronDown,
  LocateFixed,
  Wand2,
} from 'lucide-react'
import {
  readMap,
  writeMap,
  branch,
  changeNode,
  removeBranch,
  moveBranch,
  shiftBranch,
  orderBranch,
  reflowMap,
  mapDirection,
  type Direction,
  type MindMap,
} from '../core/mindmap'
import { AttachmentName } from './item-name'
import { renamedEmbeds, itemTitle, type JournalItem } from '../core/journal'
import { useMapView, wire } from './map-view'
import { minMapZoom, maxMapZoom } from '../core/map-camera'
import { errText } from '../core/types'
import { api, Icon } from './components'
import type { JournalControl } from './journal'

import { readCard } from '../core/connected'
import { Tray, BackToSource, useQuoteTarget } from './connected'
type Revision = { map: MindMap; id: string }
export function MindEditor({ item, j, close }: { item: JournalItem; j: JournalControl; close: () => void }) {
  const [state, set] = useState<Revision>(() => {
    const map = readMap(item.content)
    return { map, id: map.mindData[0].find((n) => n.isRoot)!.id }
  })
  const { id, map } = state
  const all = map.mindData[0]
  const current = all.find((n) => n.id === id)!
  const undo = useRef<Revision[]>([]),
    redo = useRef<Revision[]>([])
  const typing = useRef(false)
  const [label, type] = useState(current.text)
  const [editing, editNode] = useState('')
  const [issue, warn] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // Backlinks can reveal a hidden node without changing the saved folds.
  const visible = useMemo<MindMap>(() => {
    const path = new Set<string>()
    const parents = new Map(all.map((n) => [n.id, n]))
    let p = current.pid
    while (p && !path.has(p)) {
      path.add(p)
      p = parents.get(p)?.pid
    }
    return [...path].some((key) => parents.get(key)?.isExpand === false)
      ? { ...map, mindData: [all.map((n) => (path.has(n.id) ? { ...n, isExpand: true } : n))] }
      : map
  }, [map, id])
  const { view, layout, byId, handlers, chosen, sheet, grid, preview, factor, fit, zoom, center } =
    useMapView(item.id, visible, id, (moved, delta, parent) => {
      try {
        typing.current = false
        // Manual positions are relative to the visible layout, even if it was chosen
        // automatically in the narrow panel. Keep that layout on later resizes.
        const basis = map.yebianLayout ? map : { ...map, yebianLayout: layout.direction }
        const next = parent ? moveBranch(basis, moved, parent) : shiftBranch(basis, moved, delta.x, delta.y)
        apply({ map: next, id: moved })
      } catch (error) {
        warn(errText(error))
      }
    })
  const focus = () =>
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
  const apply = (next: Revision, newStep = true, track = true) => {
    if (track) {
      if (newStep) undo.current = [...undo.current.slice(-59), state]
      redo.current = []
    }
    const root = next.map.mindData[0].find((n) => n.isRoot)!
    const nextItem = { ...item, content: writeMap(next.map), name: itemTitle(root.text) || item.name }
    if (nextItem.name !== item.name)
      j.save({ item: nextItem, body: renamedEmbeds(j.data!.body, item, nextItem.name) })
    else j.save({ item: nextItem })
    set(next)
    type(next.map.mindData[0].find((n) => n.id === next.id)!.text)
    warn('')
  }
  const select = (key: string, edit = false) => {
    typing.current = false
    set({ map, id: key })
    type(all.find((n) => n.id === key)!.text)
    if (edit) {
      if (factor < 0.72) center(byId.get(key))
      editNode(key)
    }
  }
  useLayoutEffect(() => {
    const target = j.destination?.target
    if (target && all.some((n) => n.id === target && readCard(n.yebian))) select(target)
  }, [j.destination])
  const history = (back: boolean) => {
    const before = (back ? undo : redo).current.pop()
    if (!before) return
    typing.current = false
    ;(back ? redo : undo).current.push(state)
    // Keep keyboard editing in the field that requested undo. Backspace on a
    // canvas node removes the whole branch, not the preceding character.
    returnFocus.current = document.activeElement === input.current ? undefined : before.id
    apply(before, true, false)
  }
  const add = (parent: string) => {
    try {
      typing.current = false
      const next = branch(map, parent)
      apply({ map: next, id: next.mindData[0].at(-1)!.id })
      focus()
    } catch (e) {
      warn(errText(e))
    }
  }
  const remove = () => {
    if (!current.pid) return
    if (all.some((n) => n.pid === id) && !window.confirm('移除所选节点和它的所有分支？可以撤销。')) return
    returnFocus.current = current.pid
    apply({ map: removeBranch(map, id), id: current.pid })
    typing.current = false
  }
  const change = (value: string) => {
    type(value)
    if (!value.trim()) return
    apply({ map: changeNode(map, id, { text: value }), id }, !typing.current)
    typing.current = true
  }
  const { target, follow } = useQuoteTarget((cards, event) => {
    try {
      typing.current = false
      const parent =
        (event?.target as Element | undefined)?.closest<HTMLElement>('[data-mindid]')?.dataset.mindid ?? id
      let next = map
      for (const card of cards) {
        next = branch(next, parent, Array.from(card.text.trim().replace(/\s+/gu, ' ')).slice(0, 120).join(''))
        next.mindData[0].at(-1)!.yebian = card
      }
      apply({ map: next, id: next.mindData[0].at(-1)!.id })
    } catch (error) {
      warn(errText(error))
    }
  })
  const reflow = (direction: Direction) => {
    typing.current = false
    apply({ map: reflowMap(map, direction), id })
    fit()
  }
  const jump = (node: string) => {
    select(node)
    focusNode(node)
  }
  const focusNode = (node: string) => {
    const buttons = view.current?.querySelectorAll<HTMLButtonElement>('[data-mindid]')
    Array.from(buttons ?? [])
      .find((b) => b.dataset.mindid === node)
      ?.focus({ preventScroll: true })
  }
  const returnFocus = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (returnFocus.current) focusNode(returnFocus.current)
    returnFocus.current = undefined
  }, [map, id])
  const toggle = (node: typeof current) => {
    typing.current = false
    apply({ map: changeNode(map, node.id, { isExpand: node.isExpand === false }), id: node.id })
  }
  const navigate = (key: string) => {
    if (!chosen) return
    let best = Infinity,
      target = ''
    for (const n of layout.nodes) {
      const x = n.left - chosen.left,
        y = n.top - chosen.top
      const axis = key === 'ArrowLeft' ? -x : key === 'ArrowRight' ? x : key === 'ArrowUp' ? -y : y
      const side = key === 'ArrowLeft' || key === 'ArrowRight' ? Math.abs(y) : Math.abs(x)
      if (axis <= 0) continue
      const score = axis + side * 2.7
      if (score < best) {
        best = score
        target = n.item.id
      }
    }
    if (target) jump(target)
  }
  const here = readCard(current.yebian)
  const dark = issue || j.error
  return (
    <section
      className="mind-editor"
      {...target}
      aria-label="本书思维导图"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        const node = e.target instanceof Element && e.target.matches('[data-mindid]')
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault()
          history(!e.shiftKey)
          return
        }
        if (!node && e.target !== input.current) return
        if (e.key === 'Escape') {
          e.preventDefault()
          jump(id)
        } else if (e.key === 'Tab' && !e.shiftKey) {
          e.preventDefault()
          add(id)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          add(e.metaKey ? id : (current.pid ?? id))
        } else if (node) {
          if (e.key.startsWith('Arrow')) {
            e.preventDefault()
            if (e.altKey && current.pid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              const next = orderBranch(map, id, e.key === 'ArrowDown' ? 1 : -1)
              if (next !== map) apply({ map: next, id })
            } else navigate(e.key)
          } else if (e.key === ' ' || e.key === 'F2') {
            e.preventDefault()
            if (e.key === ' ' && chosen?.count) toggle(current)
            else select(id, true)
          } else if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault()
            remove()
          }
        }
      }}
    >
      <header className="row">
        <Tray />
        <AttachmentName
          item={item}
          commit={(name) => {
            typing.current = false
            const root = all.find((n) => n.isRoot)!
            apply({ map: changeNode(map, root.id, { text: name }), id })
          }}
        />
        <small>Markmind · {all.length} 节点</small>
        <button
          className="primary"
          aria-label="完成思维导图"
          disabled={j.busy}
          onClick={() => {
            if (!j.error || window.confirm('导图还没保存，返回本书笔记后仍可重试。要返回吗？')) close()
          }}
        >
          完成
        </button>
      </header>
      <div className="map-tools row">
        <Icon name="撤销导图修改" disabled={!undo.current.length} onClick={() => history(true)}>
          <Undo2 />
        </Icon>
        <Icon name="重做导图修改" disabled={!redo.current.length} onClick={() => history(false)}>
          <Redo2 />
        </Icon>
        <Icon
          name="导出 Markmind 文件"
          disabled={j.busy}
          onClick={() => void api.exportMd(item.name, item.content, 'map').catch((err) => warn(errText(err)))}
        >
          <Download />
        </Icon>
        <select
          className="map-direction"
          aria-label="导图布局"
          title="更换布局会自动整理分支，可撤销"
          value={map.yebianLayout ? mapDirection(map) : 'auto'}
          onChange={(e) => reflow(e.target.value as Direction)}
        >
          {!map.yebianLayout && (
            <option value="auto" disabled>
              自动
            </option>
          )}
          <option value="right">向右</option>
          <option value="both">两侧</option>
          <option value="left">向左</option>
          <option value="down">向下</option>
          <option value="outline">大纲</option>
        </select>
        <Icon name="整理导图布局" onClick={() => reflow(layout.direction)}>
          <Wand2 />
        </Icon>
        <span />
        <Icon name="缩小导图" disabled={factor <= minMapZoom} onClick={() => zoom(factor / 1.2)}>
          <Minus />
        </Icon>
        <button onClick={() => zoom(1)} title="原始大小">
          {Math.round(factor * 100)}%
        </button>
        <Icon name="放大导图" disabled={factor >= maxMapZoom} onClick={() => zoom(factor * 1.2)}>
          <Plus />
        </Icon>
        <Icon name="定位选中节点" onClick={() => center()}>
          <LocateFixed />
        </Icon>
        <Icon name="导图适应窗口" onClick={fit}>
          <Scan />
        </Icon>
      </div>
      <div className="map-view" ref={view} {...handlers} style={grid} aria-label="思维导图画布">
        <div className="map-sheet" style={sheet}>
          <svg width={layout.width} height={layout.height} aria-hidden="true">
            {layout.nodes.map(({ item: node }) => {
              const p = node.pid ? byId.get(node.pid) : undefined
              if (!p) return null
              const line = wire(p, byId.get(node.id)!, layout.direction === 'outline')
              return (
                <path
                  key={node.id}
                  d={line}
                  fill="none"
                  stroke={/^#[\da-f]{6}$/i.test(node.stroke) ? node.stroke : '#72ae96'}
                  strokeWidth={2.3}
                />
              )
            })}
          </svg>
          {layout.nodes.map(({ item: node, left, top, count }) => (
            <div key={node.id} className="map-cluster" style={{ left, top }}>
              <button
                data-mindid={node.id}
                data-drop={preview?.over === node.id ? 'yes' : undefined}
                data-moving={preview?.node.item.id === node.id ? 'yes' : undefined}
                tabIndex={node.id === id ? 0 : -1}
                data-cited={readCard(node.yebian) ? 'yes' : undefined}
                className={'map-node' + (node.isRoot ? ' map-root' : '')}
                title={node.text}
                aria-pressed={node.id === id}
                onClick={() => select(node.id)}
                onDoubleClick={() => select(node.id, true)}
              >
                {node.text}
              </button>
              {editing === node.id && node.id === id && (
                <input
                  className="map-inline"
                  autoFocus
                  aria-label="就地编辑节点"
                  value={label}
                  maxLength={500}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => change(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Tab' && !e.shiftKey) {
                      e.preventDefault()
                      editNode('')
                      add(id)
                    } else if (e.key === 'Enter' || e.key === 'Escape') {
                      e.preventDefault()
                      if (e.key === 'Escape' && typing.current) history(true)
                      else if (!label.trim()) type(current.text)
                      typing.current = false
                      editNode('')
                      requestAnimationFrame(() => focusNode(id))
                    }
                  }}
                  onBlur={() => {
                    if (!label.trim()) type(current.text)
                    typing.current = false
                    editNode('')
                  }}
                />
              )}
              {!!count && (
                <button
                  className="map-fold"
                  data-edge={
                    layout.direction === 'down'
                      ? 'bottom'
                      : layout.direction === 'left' || (layout.direction === 'both' && left < -71)
                        ? 'left'
                        : 'right'
                  }
                  aria-label={node.isExpand === false ? '展开分支' : '折叠分支'}
                  onClick={() => toggle(node)}
                >
                  {node.isExpand === false ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              )}
            </div>
          ))}
          {preview && (
            <div
              aria-hidden
              className="map-node map-ghost"
              style={{ left: preview.node.left + preview.dx, top: preview.node.top + preview.dy }}
            >
              {preview.over ? '移为子节点' : preview.node.item.text}
            </div>
          )}
        </div>
      </div>
      <div className="map-edit">
        {here && <BackToSource card={here} name="定位节点原文" visit={() => follow(here)} />}
        <input
          ref={input}
          value={label}
          maxLength={500}
          aria-label="节点文字"
          onChange={(e) => change(e.target.value)}
          onBlur={() => {
            typing.current = false
            if (!label.trim()) type(current.text)
          }}
        />
        <div className="row">
          <button onClick={() => add(id)} aria-label="添加子节点">
            ＋ 子节点 <kbd>Tab</kbd>
          </button>
          <button disabled={!current.pid} onClick={() => add(current.pid!)} aria-label="添加同级节点">
            ＋ 同级 <kbd>↵</kbd>
          </button>
          <Icon name="移除节点" disabled={!current.pid} onClick={remove}>
            <Trash2 />
          </Icon>
        </div>
        <small role="status">
          {dark ||
            (j.busy
              ? '正在保存…'
              : here
                ? '已保存 · 双击编辑，点上方出处回到原文'
                : '拖空白或按中键平移 · ⌘ 滚轮缩放 · 双击编辑')}
        </small>
        {j.error && <button onClick={j.retry}>重试保存</button>}
      </div>
    </section>
  )
}
