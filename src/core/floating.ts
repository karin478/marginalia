import { clamp } from './types'
type Size = { width: number; height: number }
export type Box = Size & { left: number; top: number }
const gap = 12
export function fitBox(b: Box, viewport: Size): Box {
  const w = Math.max(1, viewport.width - gap * 2),
    h = Math.max(1, viewport.height - gap * 2)
  const width = Math.min(w, Math.max(340, b.width))
  const height = Math.min(h, Math.max(240, b.height))
  return {
    left: clamp(b.left, gap, w + gap - width),
    top: clamp(b.top, gap, h + gap - height),
    width,
    height,
  }
}
export function shiftBox(b: Box, x: number, y: number, v: Size) {
  return fitBox({ ...b, left: b.left + x, top: b.top + y }, v)
}
export function resizeBox(b: Box, dir: string, x: number, y: number, v: Size) {
  const fit = fitBox(b, v)
  let { left, top } = fit
  let right = fit.left + fit.width,
    bottom = fit.top + fit.height
  if (dir.includes('n')) top = clamp(top + y, gap, Math.max(gap, bottom - 240))
  if (dir.includes('s')) bottom = clamp(bottom + y, Math.min(v.height - gap, top + 240), v.height - gap)
  if (dir.includes('e')) right = clamp(right + x, Math.min(v.width - gap, left + 340), v.width - gap)
  if (dir.includes('w')) left = clamp(left + x, gap, Math.max(gap, right - 340))
  return fitBox({ left, top, width: right - left, height: bottom - top }, v)
}
