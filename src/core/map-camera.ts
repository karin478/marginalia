import type { layoutMap } from './mindmap'
import { clamp } from './types'

export type Camera = { x: number; y: number; scale: number }
export type ViewSize = { width: number; height: number }
export const minMapZoom = 0.05,
  maxMapZoom = 5
export function mapCamera(raw: string | null) {
  if (!raw) return
  try {
    const c = JSON.parse(raw)
    if (
      [c.x, c.y, c.scale].every(Number.isFinite) &&
      Math.max(Math.abs(c.x), Math.abs(c.y)) <= 1e7 &&
      c.scale >= minMapZoom &&
      c.scale <= maxMapZoom
    )
      return { x: c.x as number, y: c.y as number, scale: c.scale as number }
  } catch {}
}
// World coordinates of the point in the middle of the visible panel. No scroll edges.
export function fitMap(bounds: ReturnType<typeof layoutMap>, size: ViewSize): Camera {
  return {
    x: bounds.left + bounds.width / 2,
    y: bounds.top + bounds.height / 2,
    scale: clamp(Math.min(size.width / bounds.width, size.height / bounds.height), minMapZoom, 1.18),
  }
}
export function moveMap(c: Camera, dx: number, dy: number): Camera {
  return { x: c.x - dx / c.scale, y: c.y - dy / c.scale, scale: c.scale }
}
export function zoomMap(c: Camera, requested: number, at = { x: 0, y: 0 }): Camera {
  const scale = clamp(requested, minMapZoom, maxMapZoom)
  const shift = 1 / c.scale - 1 / scale
  return { x: c.x + at.x * shift, y: c.y + at.y * shift, scale }
}
