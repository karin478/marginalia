import { clamp } from './types'

// Bounding boxes are normalized to the displayed, unrotated page, top-left origin.
export type ScanLine = { text: string; box: [number, number, number, number] }
export type PageSlot = { top: number; width: number; height: number }
export function streamLayout(
  count: number,
  w: number,
  h: number,
  zoom: number,
  fit: boolean,
  rotation: number,
  ratios: Map<number, number>,
) {
  const pages: PageSlot[] = []
  let top = 20
  for (let i = 0; i < count; i++) {
    const r = ratios.get(i) ?? ratios.get(0) ?? Math.SQRT2
    const ratio = rotation % 180 ? 1 / r : r
    const width = Math.max(240, w - 60) * zoom
    const height = fit ? Math.min(width * ratio, Math.max(80, h - 66)) : width * ratio
    pages.push({
      top,
      width: Math.round((height / ratio) * 100) / 100,
      height: Math.round(height * 100) / 100,
    })
    top += Math.ceil(height) + 20
  }
  return pages
}
function at(slots: PageSlot[], top: number) {
  let lo = 0,
    hi = slots.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (slots[mid].top <= top) lo = mid
    else hi = mid - 1
  }
  return lo
}
export function streamPosition(slots: PageSlot[], top: number, height: number) {
  // A nearly offscreen previous page should not win after the neighboring
  // scan's measured aspect ratio replaces the cover estimate. On very short
  // pages the reference point must still stay inside the first visible page.
  const first = at(slots, top)
  const section = at(slots, top + Math.min(height, slots[first].height) * 0.4)
  return { section, local: clamp((top - slots[section].top) / slots[section].height) }
}
export function streamWindow(slots: PageSlot[], top: number, height: number, direction = 1) {
  const here = at(slots, top)
  const next = at(slots, top + height)
  const pixels = slots[here].width * slots[here].height
  const forward = pixels > 4_500_000 ? 1 : pixels > 2_200_000 ? 2 : 3
  const first = Math.max(0, here - (direction < 0 ? forward : 1))
  const last = Math.min(slots.length - 1, next + (direction < 0 ? 1 : forward))
  return Array.from({ length: 1 + last - first }, (_, n) => first + n)
}

export async function renderUntil(
  job: { promise: Promise<unknown>; cancel: () => void },
  signal?: AbortSignal,
) {
  const abort = () => job.cancel()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) abort()
    await job.promise
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

// The PDF.js text layer appends a <br> after each hasEOL item. Mirror
// textMap's handling of empty blocks without flattening embedded line breaks.
export function pdfText(items: readonly ({ str: string; hasEOL: boolean } | { type: string })[]) {
  let text = '',
    separator = false
  for (const item of items) {
    if (!('str' in item)) continue
    if (item.str) {
      if (separator && text && !text.endsWith('\n')) text += '\n'
      separator = false
      text += item.str
    }
    if (item.hasEOL) separator = true
  }
  return text
}

export function rotatedLine([a, b, c, d]: ScanLine['box'], w: number, h: number, rotation: number) {
  const angle = ((rotation % 360) + 360) % 360
  const x = angle === 90 ? 1 - b : angle === 180 ? 1 - a : angle === 270 ? b : a
  const y = angle === 90 ? a : angle === 180 ? 1 - b : angle === 270 ? 1 - a : b
  return {
    left: w * x,
    top: h * y,
    width: (angle % 180 ? h : w) * (c - a),
    height: (angle % 180 ? w : h) * (d - b),
    angle,
  }
}

// A scanner may stamp a selectable page number on otherwise raster pages.
// Preserve it in the native cache, but do not mistake it for the book body.
export function pdfBody(text: string, explicit = false) {
  const s = text.trim()
  if (!s) return false
  return (
    explicit ||
    s.length > 24 ||
    !/^[—–-]?(?:第)?\d{1,6}页?[—–-]?$/u.test(s.normalize('NFKC').replace(/\s/gu, ''))
  )
}
