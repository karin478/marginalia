import { useState, useRef, useEffect, type PointerEvent as Pointer, type CSSProperties } from 'react'
import { GripVertical, Maximize2, Minimize2 } from 'lucide-react'
import { fitBox, shiftBox, resizeBox, type Box } from '../core/floating'
import { Icon, useLive, type Global } from './components'
export function typeShortcut(e: KeyboardEvent) {
  if (e.isComposing || e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return
  return e.key === '=' || e.key === '+' || e.code === 'NumpadAdd'
    ? 1
    : e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract'
      ? -1
      : e.key === '0'
        ? 0
        : undefined
}
export function AnswerSize({ g }: { g: Global }) {
  const change = useLive(g.adjustAnswer)
  useEffect(() => {
    // macOS consumes the native menu equivalents before keydown. This also covers
    // shifted "+", keypad keys and layouts with no matching menu accelerator.
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      const delta = typeShortcut(e)
      if (delta == null) return
      e.preventDefault()
      e.stopPropagation()
      change.current(delta)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  return (
    <div className="answer-size row" role="group" aria-label="问答字号">
      <button
        aria-label="缩小问答字号"
        title="缩小字号 ⌘ −"
        disabled={g.answerSize <= 12}
        onClick={() => g.adjustAnswer(-1)}
      >
        −
      </button>
      <button aria-label="重置问答字号" title="恢复 15 像素 ⌘ 0" onClick={() => g.adjustAnswer(0)}>
        {g.answerSize}
      </button>
      <button
        aria-label="放大问答字号"
        title="放大字号 ⌘ +"
        disabled={g.answerSize >= 40}
        onClick={() => g.adjustAnswer(1)}
      >
        +
      </button>
    </div>
  )
}

type Kind = 'explain' | 'compose' | 'analysis' | 'desk'
const bounds = () => ({ width: innerWidth, height: innerHeight })
const dims = new Map<Kind, { width: number; height: number }>()
export function useFloating(
  kind: Kind,
  anchor: { x: number; y: number; bottom: number },
  width: number,
  height: number,
) {
  const root = useRef<HTMLElement>(null)
  const [viewport, resize] = useState(bounds)
  const [box, set] = useState<Box>()
  const [full, toggle] = useState(false)
  const [sizing, mark] = useState('')
  const drag = useRef<{ id: number; dir: string; start: Box; x: number; y: number; last?: Box } | undefined>(
    undefined,
  )
  useEffect(() => {
    const onResize = () => resize(bounds())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const prior = dims.get(kind)
  const w =
      prior?.width ??
      (kind === 'desk' ? width : Math.min(width, Math.max(360, Math.floor(viewport.width * 0.46)))),
    h = prior?.height ?? height
  // Keep the reading and page toolbars available on first open. Manual moves,
  // resizes and the explicit full-window control still use the whole viewport.
  const bottom = viewport.height - (kind === 'desk' ? 12 : 58)
  const rightEdge = viewport.width - w - 12
  const toRight = kind !== 'desk' && rightEdge > anchor.x + 82
  const toLeft = kind !== 'desk' && !toRight && w + 94 < anchor.x
  const beside = toRight || toLeft
  const top = kind === 'desk' ? 12 : beside && viewport.height >= 540 ? 114 : 66
  const above = !beside && anchor.y - top > bottom - anchor.bottom
  const room = Math.max(anchor.y - top - 12, bottom - anchor.bottom - 12)
  const size = Math.min(h, bottom - top, beside || prior || kind === 'compose' ? h : Math.max(260, room))
  const y = beside ? Math.max(114, anchor.y - 36) : above ? anchor.y - 12 - size : anchor.bottom + 12
  const start = fitBox(
    {
      width: w,
      height: size,
      left: toRight ? rightEdge : toLeft ? 12 : anchor.x - w / 2,
      top: Math.max(top, Math.min(y, bottom - size)),
    },
    viewport,
  )
  const current = full
    ? fitBox({ left: 12, top: 12, ...viewport }, viewport)
    : box
      ? fitBox(box, viewport)
      : start
  const compact = (kind === 'explain' || kind === 'analysis') && !full && !box && !prior
  const style: CSSProperties = compact
    ? {
        width: current.width,
        left: current.left,
        maxHeight: current.height,
        minHeight: Math.min(160, current.height),
        ...(above ? { bottom: viewport.height - current.top - current.height } : { top: current.top }),
      }
    : { ...current }
  const reset = () => {
    dims.delete(kind)
    set(undefined)
    toggle(false)
  }
  const handle = (dir: string) => ({
    onPointerDown(e: Pointer<HTMLElement>) {
      if (
        full ||
        e.button !== 0 ||
        !e.isPrimary ||
        (e.target as Element).closest('button,input,select,a,textarea')
      )
        return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      const real = root.current?.getBoundingClientRect()
      const start = real
        ? { left: real.left, top: real.top, width: real.width, height: real.height }
        : current
      drag.current = { id: e.pointerId, dir, x: e.clientX, y: e.clientY, start }
      mark(dir)
    },
    onPointerMove(e: Pointer<HTMLElement>) {
      const d = drag.current
      if (!d || d.id !== e.pointerId || d.dir !== dir) return
      const x = e.clientX - d.x,
        y = e.clientY - d.y
      d.last = dir === 'move' ? shiftBox(d.start, x, y, viewport) : resizeBox(d.start, dir, x, y, viewport)
      set(d.last)
    },
    onLostPointerCapture(e: Pointer<HTMLElement>) {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      if (d.last && d.dir !== 'move') dims.set(kind, { width: d.last.width, height: d.last.height })
      drag.current = undefined
      mark('')
    },
  })
  const grip = <GripVertical className="grabber" aria-hidden="true" size={16} />
  const head = {
    ...handle('move'),
    title: '拖动标题栏移动 · 拖动边角调整大小 · 双击恢复默认',
    onDoubleClick: (e: React.MouseEvent) => {
      if (!(e.target as Element).closest('button,input,select,a,textarea')) reset()
    },
  }
  const enlarge = (
    <Icon name={full ? '还原浮窗' : '放大浮窗'} onClick={() => toggle(!full)}>
      {full ? <Minimize2 /> : <Maximize2 />}
    </Icon>
  )
  const handles =
    !full &&
    ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map((dir) => (
      <i
        key={dir}
        aria-hidden="true"
        className="float-edge"
        data-edge={dir}
        title="拖动调整大小"
        {...handle(dir)}
      />
    ))
  return {
    frame: { ref: root, style, 'data-moving': sizing || undefined, 'data-expanded': full || undefined },
    head,
    grip,
    enlarge,
    handles,
    root,
  }
}
