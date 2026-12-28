import React, { useEffect, useRef, useState } from 'react'
import { Columns2, Rows2, MessagesSquare, NotebookPen, Expand, Shrink, Minus, Plus, X } from 'lucide-react'
import { dockLayout, dockPreferences, type DockPrefs, type Side } from '../core/dock'
import { clamp } from '../core/types'
import { api, Icon, useLive } from './components'

export const canLeaveNote = () => window.dispatchEvent(new Event('reader-leave-note', { cancelable: true }))

export function useReaderDock(journal = false, checkingSource = false) {
  const [mode, apply] = useState<Side>(journal ? 'notes' : checkingSource ? '' : 'chat')
  const [prefs, setPrefs] = useState(() => dockPreferences({}))
  const [hydrated, hydrate] = useState(false)
  const [full, enlarge] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef<Pick<DockPrefs, 'width' | 'dualWidth'> | undefined>(undefined)
  const drag = (active: boolean) => {
    dragStart.current = active ? { width: prefs.width, dualWidth: prefs.dualWidth } : undefined
    setDragging(active)
  }
  const [bounds, resize] = useState(() => ({ w: innerWidth, h: innerHeight }))
  const dual = mode === 'both'
  const [focus, focusPane] = useState<'chat' | 'notes'>('chat')
  const looking = dual ? focus : mode === 'notes' ? 'notes' : 'chat'
  const layout = dockLayout(bounds.w, bounds.h, prefs, dual, full, mode === 'notes')
  const patch = (changes: Partial<DockPrefs>) => setPrefs((old) => ({ ...old, ...changes }))
  useEffect(() => {
    let active = true
    void api.settings().then((s) => {
      if (!active) return
      const state = dockPreferences(s)
      setPrefs(state)
      if (state.split && !checkingSource) apply('both')
      hydrate(true)
    })
    const fit = () => resize({ w: innerWidth, h: innerHeight })
    window.addEventListener('resize', fit)
    return () => {
      active = false
      window.removeEventListener('resize', fit)
    }
  }, [])
  useEffect(() => {
    if (hydrated && !dragging) void api.setting('dock', prefs)
  }, [prefs, hydrated, dragging])
  // Zoom shortcuts act on the side last used. Clicks count as well as focus,
  // because plain text in either side never takes keyboard focus.
  const inside = useRef(false)
  useEffect(() => {
    const track = (e: Event) => {
      if (!(e.target instanceof Element)) return
      if (e.target.closest('.dock-host')) inside.current = true
      else if (e.target.closest('.stage')) inside.current = false
    }
    window.addEventListener('pointerdown', track, true)
    window.addEventListener('focusin', track, true)
    return () => {
      window.removeEventListener('pointerdown', track, true)
      window.removeEventListener('focusin', track, true)
    }
  }, [])
  const active = () => !!mode && inside.current
  const show = (next: Side) => {
    if (
      ((dual && next !== 'both') || (mode === 'notes' && next !== 'notes' && next !== 'both')) &&
      !canLeaveNote()
    )
      return false
    if (next && prefs.split !== (next === 'both')) patch({ split: next === 'both' })
    if (!next) {
      enlarge(false)
      inside.current = false
    }
    apply(next)
    return true
  }
  const changeWidth = (next?: number) => {
    if (next !== undefined && next >= bounds.w - 3) {
      // Treat reaching the window edge as a temporary maximize. Keep a usable width for Restore.
      if (dragStart.current) patch(dragStart.current)
      enlarge(true)
      return
    }
    enlarge(false)
    const value = next === undefined ? undefined : clamp(Math.round(next), layout.min, bounds.w)
    patch(dual ? { dualWidth: value } : { width: value ?? 372 })
  }
  const reveal = () => {
    if (!mode) return
    enlarge(false)
    if (layout.normal > layout.reserve) changeWidth(Math.max(layout.min, bounds.w - 370))
  }
  const zoom = (delta: number, target = looking) => {
    const key = target === 'chat' ? 'zoom' : 'notesZoom'
    setPrefs((old) => ({ ...old, [key]: delta ? clamp(old[key] + delta * 10, 80, 250) : 100 }))
    focusPane(target)
  }
  return {
    looking,
    focusPane,
    mode,
    prefs,
    layout,
    full,
    dragging,
    dual,
    show,
    changeWidth,
    reveal,
    zoom,
    active,
    patch,
    enlarge,
    drag,
  }
}
type Dock = ReturnType<typeof useReaderDock>

function Separator({
  name,
  vertical = true,
  reverse = false,
  value,
  min,
  max,
  move,
  reset,
  drag,
  at,
}: {
  name: string
  vertical?: boolean
  reverse?: boolean
  value: number
  min: number
  max: number
  move: (n: number) => void
  reset: () => void
  drag: (value: boolean) => void
  at: (e: React.PointerEvent<HTMLDivElement>) => number
}) {
  return (
    <div
      className={reverse ? 'resizer' : 'pane-divider'}
      tabIndex={0}
      role="separator"
      aria-label={name}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={value + ' 像素'}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      title={name + ' · 拖动或用方向键调整，双击恢复'}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag(true)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(at(e))
      }}
      onLostPointerCapture={() => drag(false)}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        const d =
          e.key === (vertical ? 'ArrowLeft' : 'ArrowUp')
            ? -1
            : e.key === (vertical ? 'ArrowRight' : 'ArrowDown')
              ? 1
              : 0
        if (!d && !['Enter', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Home') move(min)
        else if (e.key === 'End') move(max)
        else if (!d) reset()
        else move(value + (reverse ? -1 : 1) * d * (e.shiftKey ? 64 : 16))
      }}
    />
  )
}

export function SideDock({
  dock: d,
  count,
  children,
  notes,
}: {
  dock: Dock
  count: number
  children: React.ReactNode
  notes: React.ReactNode
}) {
  const { mode, prefs, layout: l, full, dual, show } = d
  const pane = useRef<HTMLElement>(null)
  const action = useLive(d.zoom)
  const [typeOpen, typeset] = useState(false)
  const sizeKey = d.looking === 'chat' ? 'chatSize' : 'notesSize'
  const currentSize = prefs[sizeKey]
  const adjustFont = (step: number) => d.patch({ [sizeKey]: step ? clamp(currentSize + step, 12, 36) : 16 })
  const focusLabel = d.looking === 'chat' ? '对谈' : '笔记'
  const style = (side: 'chat' | 'notes') => {
    const scale = (side === 'chat' ? prefs.zoom : prefs.notesZoom) / 100
    return {
      '--dock-scale': scale,
      '--read-size': prefs[side === 'chat' ? 'chatSize' : 'notesSize'] + 'px',
      '--read-leading': prefs[side === 'chat' ? 'chatLeading' : 'notesLeading'],
      '--read-face':
        prefs[side === 'chat' ? 'chatFont' : 'notesFont'] === 'serif'
          ? 'var(--serif)'
          : 'var(--sans, system-ui)',
      flex: side === 'chat' && dual ? '0 0 ' + l.first / scale + 'px' : undefined,
    } as React.CSSProperties
  }
  useEffect(() => {
    if (!typeOpen) return
    const hide = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        typeset(false)
      }
    }
    window.addEventListener('keydown', hide, true)
    return () => window.removeEventListener('keydown', hide, true)
  }, [typeOpen])
  useEffect(() => typeset(false), [mode])
  useEffect(() => {
    const n = pane.current!
    let total = 0,
      then = 0
    const wheel = (e: WheelEvent) => {
      if (
        !(e.ctrlKey || e.metaKey) ||
        document.querySelector('dialog[open]') ||
        e.defaultPrevented ||
        (e.target as Element).closest('.board-window,.mind-editor,.diagram-scroll')
      )
        return
      e.preventDefault()
      const now = performance.now()
      if (now - then > 320 || total * e.deltaY < 0) total = 0
      then = now
      total += e.deltaY
      if (Math.abs(total) >= 8) {
        const target = e.target as HTMLElement
        action.current(
          total < 0 ? 1 : -1,
          target.closest('.dock-notes') ? 'notes' : target.closest('.dock-chat') ? 'chat' : undefined,
        )
        total = 0
      }
    }
    n.addEventListener('wheel', wheel, { passive: false })
    return () => n.removeEventListener('wheel', wheel)
  }, [])
  const setFirst = (n?: number) => {
    if (l.stacked)
      d.patch({ stackRatio: n === undefined ? 0.65 : clamp(n, l.minFirst, l.span - l.minSecond) / l.span })
    else d.patch({ ratio: n === undefined ? 0.52 : clamp(n, l.minFirst, l.span - l.minSecond) / l.span })
  }
  return (
    <div className="dock-host" style={{ width: l.reserve }} hidden={!mode}>
      <aside
        className={'margin' + (full ? ' maximized' : '') + (l.width > l.reserve ? ' over-book' : '')}
        style={{ width: l.width, '--dock-scale': 1 } as React.CSSProperties}
        ref={pane}
      >
        <Separator
          name="调整侧栏宽度"
          reverse
          value={l.width}
          min={l.min}
          max={innerWidth}
          move={d.changeWidth}
          drag={d.drag}
          reset={() => d.changeWidth()}
          at={(e) => innerWidth - e.clientX}
        />
        <div className="tabs row dock-tools">
          <button aria-pressed={mode === 'chat'} onClick={() => show('chat')}>
            <MessagesSquare />
            对谈
          </button>
          <button aria-label="笔记" aria-pressed={mode === 'notes'} onClick={() => show('notes')}>
            <NotebookPen />
            笔记{count > 0 && <small>{count > 99 ? '99+' : count}</small>}
          </button>
          <button
            aria-label="同时显示对谈和笔记"
            title={dual ? '切回单栏' : '同时显示对谈和笔记'}
            aria-pressed={dual}
            onClick={() => show(dual ? 'chat' : 'both')}
          >
            {l.stacked ? <Rows2 /> : <Columns2 />}
            {l.stacked ? '上下' : '并排'}
          </button>
          <div className="dock-zoom row">
            <button
              type="button"
              className="type-toggle"
              aria-label="侧栏字号与排版"
              aria-expanded={typeOpen}
              title="分别调整对谈、笔记字号与缩放"
              onClick={() => typeset(!typeOpen)}
            >
              Aa
            </button>
            <Icon
              name={'减小' + focusLabel + '字号'}
              disabled={currentSize <= 12}
              onClick={() => adjustFont(-1)}
            >
              <Minus />
            </Icon>
            <button
              type="button"
              className="current-size"
              aria-label={'重置' + focusLabel + '字号'}
              title={focusLabel + '正文 ' + currentSize + ' px · 点击恢复 16 px'}
              onClick={() => adjustFont(0)}
            >
              {dual && <span>{focusLabel} </span>}
              {currentSize}
              <small> px</small>
            </button>
            <Icon
              name={'增大' + focusLabel + '字号'}
              disabled={currentSize >= 36}
              onClick={() => adjustFont(1)}
            >
              <Plus />
            </Icon>
          </div>
          <Icon name={full ? '还原侧栏' : '铺满窗口'} onClick={() => d.enlarge(!full)}>
            {full ? <Shrink /> : <Expand />}
          </Icon>
          <Icon name="关闭侧栏" onClick={() => show('')}>
            <X />
          </Icon>
        </div>
        {typeOpen && (
          <>
            <div
              className="type-dismiss"
              onPointerDown={(e) => {
                e.preventDefault()
                typeset(false)
              }}
            />
            <div role="region" aria-label="侧栏排版" className="dock-type floating">
              <div className="row spread">
                <strong>侧栏排版</strong>
                <Icon name="关闭侧栏排版" onClick={() => typeset(false)}>
                  <X />
                </Icon>
              </div>
              {(['chat', 'notes'] as const).map((side) => {
                const chat = side === 'chat',
                  name = chat ? '对谈' : '笔记'
                const size = chat ? 'chatSize' : 'notesSize',
                  zoom = chat ? 'zoom' : 'notesZoom',
                  face = chat ? 'chatFont' : 'notesFont',
                  leading = chat ? 'chatLeading' : 'notesLeading'
                return (
                  <section key={side} onFocus={() => d.focusPane(side)}>
                    <div className="row spread">
                      <b>{name}</b>
                      <select
                        aria-label={name + '字体'}
                        value={prefs[face]}
                        onChange={(e) => d.patch({ [face]: e.target.value })}
                      >
                        <option value="sans">系统黑体</option>
                        <option value="serif">宋体</option>
                      </select>
                      <button
                        className="subtle"
                        aria-label={'重置' + name + '排版'}
                        onClick={() => d.patch({ [size]: 16, [zoom]: 100, [face]: 'sans', [leading]: 1.8 })}
                      >
                        重置
                      </button>
                    </div>
                    <label>
                      字号
                      <input
                        type="range"
                        min="12"
                        max="36"
                        aria-label={name + '字号'}
                        value={prefs[size]}
                        onChange={(e) => d.patch({ [size]: +e.target.value })}
                      />
                      <output>{prefs[size]} px</output>
                    </label>
                    <label>
                      行距
                      <input
                        type="range"
                        min="1.3"
                        max="2.4"
                        step="0.1"
                        aria-label={name + '行距'}
                        value={prefs[leading]}
                        onChange={(e) => d.patch({ [leading]: +e.target.value })}
                      />
                      <output>{prefs[leading].toFixed(1)}</output>
                    </label>
                    <label>
                      缩放
                      <input
                        type="range"
                        min="80"
                        max="250"
                        step="10"
                        aria-label={name + '缩放'}
                        value={prefs[zoom]}
                        onChange={(e) => d.patch({ [zoom]: +e.target.value })}
                      />
                      <output>{prefs[zoom]}%</output>
                    </label>
                  </section>
                )
              })}
              <small>顶栏加减只调当前栏文字。缩放会调整整栏，提问框保持原大小。</small>
            </div>
          </>
        )}
        <div className={'dock-content' + (l.stacked ? ' stacked' : '') + (dual ? ' paired' : '')}>
          <div
            className="dock-chat"
            hidden={mode === 'notes'}
            style={style('chat')}
            onFocusCapture={() => d.focusPane('chat')}
            onPointerDownCapture={() => d.focusPane('chat')}
          >
            {children}
          </div>
          {dual && (
            <Separator
              name="调整对谈与笔记比例"
              vertical={!l.stacked}
              value={l.first}
              min={l.minFirst}
              max={l.span - l.minSecond}
              move={setFirst}
              reset={() => setFirst()}
              drag={d.drag}
              at={(e) => {
                const box = e.currentTarget.parentElement!.getBoundingClientRect()
                return l.stacked ? e.clientY - box.top - 3 : e.clientX - box.left - 3
              }}
            />
          )}
          <div
            className="dock-notes"
            hidden={mode === 'chat'}
            style={style('notes')}
            onFocusCapture={() => d.focusPane('notes')}
            onPointerDownCapture={() => d.focusPane('notes')}
          >
            {notes}
          </div>
        </div>
      </aside>
    </div>
  )
}
