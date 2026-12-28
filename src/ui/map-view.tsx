import {
  useLayoutEffect,
  useState,
  useRef,
  useMemo,
  type PointerEvent as Pointer,
  type MouseEvent,
} from 'react'
import { layoutMap, type MindMap, type Placed } from '../core/mindmap'
import { fitMap, moveMap, zoomMap, mapCamera, type Camera } from '../core/map-camera'
import { clamp } from '../core/types'
import { useLive } from './components'

type Point = { x: number; y: number }
type Grab = Point & { pointer: number; start: Camera; moving?: Placed; active: boolean }
type Preview = { dx: number; dy: number; node: Placed; over?: string }
export function wire(a: Placed, b: Placed, outline: boolean) {
  const x = a.left + 71,
    y = a.top + 24,
    u = b.left + 71,
    v = b.top + 24
  if (outline && u > x + 32 && v > y + 50)
    return (
      'M' +
      (x - 48) +
      ' ' +
      y +
      ' V' +
      (v - 16) +
      ' Q' +
      (x - 48) +
      ' ' +
      v +
      ' ' +
      (x - 32) +
      ' ' +
      v +
      ' H' +
      u
    )
  if (Math.abs(x - u) > 125 || Math.abs(y - v) < 72)
    return 'M' + x + ' ' + y + ' C ' + (x + u) / 2 + ' ' + y + ',' + (x + u) / 2 + ' ' + v + ',' + u + ' ' + v
  return 'M' + x + ' ' + y + ' C ' + x + ' ' + (y + v) / 2 + ',' + u + ' ' + (y + v) / 2 + ',' + u + ' ' + v
}
const worldCenter = (n: Placed) => ({ x: n.left + 71, y: n.top + 24 })
function stored(key: string) {
  try {
    return mapCamera(localStorage.getItem(key))
  } catch {
    return
  }
}
function persist(key: string, c?: Camera) {
  try {
    if (c) localStorage.setItem(key, JSON.stringify(c))
    else localStorage.removeItem(key)
  } catch {}
}
export function useMapView(
  itemId: string,
  map: MindMap,
  id: string,
  drop: (id: string, delta: Point, target?: string) => void,
) {
  const key = 'map-view-v1.' + itemId
  const view = useRef<HTMLDivElement>(null)
  const [size, measure] = useState({ width: 0, height: 0 })
  const [camera, set] = useState<Camera | undefined>(() => stored(key))
  const [fitAll, showAll] = useState(false)
  const grab = useRef<Grab | undefined>(undefined)
  const ignoreClick = useRef(false)
  const [preview, paint] = useState<Preview>()
  const saved = useLive(camera)
  const stack = size.width < 495 && !map.yebianLayout && map.mindData[0].length > 1
  const layout = useMemo(() => layoutMap(map, false, stack), [map, stack])
  const byId = useMemo(() => new Map(layout.nodes.map((n) => [n.item.id, n])), [layout])
  const chosen = byId.get(id)
  const full = fitMap(layout, size)
  const current = camera ?? (fitAll || full.scale >= 0.78 ? full : { x: 0, y: 0, scale: 0.86 })
  const factor = current.scale
  const live = useLive(current)
  const fit = () => {
    showAll(true)
    set(undefined)
  }
  const zoom = (to: number) => set(zoomMap(current, to))
  const center = (node = chosen) => {
    if (node) set({ ...worldCenter(node), scale: Math.max(factor, 0.7) })
  }
  useLayoutEffect(() => {
    const el = view.current!
    const resize = () => measure({ width: el.clientWidth, height: el.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (grab.current) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      const rect = el.getBoundingClientRect()
      const where = { x: e.clientX - rect.x - rect.width / 2, y: e.clientY - rect.y - rect.height / 2 }
      if (e.clientX < rect.left || e.clientY < rect.top) where.x = where.y = 0
      const delta = unit * e.deltaY
      set((prev) => {
        const c = prev ?? live.current
        if (e.ctrlKey || e.metaKey)
          return zoomMap(c, c.scale * Math.exp(clamp(-delta * 0.006, -0.4, 0.4)), where)
        return e.shiftKey && !e.deltaX ? moveMap(c, -delta, 0) : moveMap(c, -unit * e.deltaX, -delta)
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      observer.disconnect()
      persist(key, saved.current)
    }
  }, [key])
  useLayoutEffect(() => {
    const timer = setTimeout(() => persist(key, camera), 220)
    return () => clearTimeout(timer)
  }, [key, camera])
  // Reveal new selections, never undo a deliberate pan on the next render.
  const lastSelection = useRef(id)
  useLayoutEffect(() => {
    if (!chosen || !size.width || !size.height || lastSelection.current === id) return
    lastSelection.current = id
    const c = worldCenter(chosen)
    if (
      (Math.abs(c.x - current.x) + 78) * factor > size.width / 2 ||
      (Math.abs(c.y - current.y) + 30) * factor > size.height / 2
    )
      center()
  }, [id, chosen, size])
  const hit = (e: Pointer) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-mindid]')
    return el && view.current?.contains(el) ? el.dataset.mindid : undefined
  }
  const cancel = () => {
    grab.current = undefined
    paint(undefined)
  }
  const update = (e: Pointer, finish = false) => {
    const g = grab.current
    if (!g || g.pointer !== e.pointerId) return
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y
    if (g.active || Math.hypot(dx, dy) > 4) {
      g.active = true
      ignoreClick.current = true
      if (g.moving) {
        const node = g.moving,
          over = hit(e)
        const target = over === node.item.id ? undefined : over
        const x = dx / g.start.scale,
          y = dy / g.start.scale
        set(g.start)
        if (!finish) paint({ node, dx: x, dy: y, over: target })
        else drop(node.item.id, { x, y }, target)
      } else set(moveMap(g.start, dx, dy))
    }
    if (finish) cancel()
  }
  const handlers = {
    onPointerDown: (e: Pointer<HTMLDivElement>) => {
      if (grab.current || ![0, 1].includes(e.button)) return
      const el = e.target as Element
      if (!e.button && el.closest('input')) return
      const button = el.closest<HTMLElement>('button')
      if (!e.button && button && !button.dataset.mindid) return
      if (e.button === 1) e.preventDefault()
      const n = button?.dataset.mindid ? byId.get(button.dataset.mindid) : undefined
      ignoreClick.current = false
      ;(button ?? e.currentTarget).setPointerCapture(e.pointerId)
      grab.current = {
        x: e.clientX,
        y: e.clientY,
        start: current,
        pointer: e.pointerId,
        moving: e.button === 0 && !e.shiftKey && n && !n.item.isRoot ? n : undefined,
        active: false,
      }
    },
    onPointerMove: (e: Pointer) => update(e),
    onPointerUp: (e: Pointer) => update(e, true),
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
    onAuxClick: (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault()
    },
    onClickCapture: (e: MouseEvent) => {
      if (e.detail && ignoreClick.current) {
        e.preventDefault()
        e.stopPropagation()
        ignoreClick.current = false
      }
    },
  }
  const dx = size.width / 2 - current.x * factor,
    dy = size.height / 2 - current.y * factor
  const sheet = {
    width: layout.width,
    height: layout.height,
    transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + factor + ')',
  }
  const grid = {
    backgroundPosition: dx + 'px ' + dy + 'px',
    backgroundSize: 17 * clamp(factor, 0.72, 1.8) + 'px ' + 17 * clamp(factor, 0.72, 1.8) + 'px',
  }
  return { view, layout, byId, chosen, handlers, sheet, grid, preview, factor, fit, zoom, center }
}
