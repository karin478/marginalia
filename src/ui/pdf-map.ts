import { alignScannedLines, matchPage } from '../core/pdf-align'
import { rotatedLine, type ScanLine } from '../core/pdf-layout'
import { anchor, relocate } from '../core/provenance'
import type { Passage, Section } from '../core/types'
import type { PageText } from './live-pdf'
import { textMap, type TextMap } from './text'

// A text layer lives only as long as its canvas. Read the current source
// lazily: the linked EPUB may finish loading after this layer was mounted.
const pages = new WeakMap<TextMap, () => ReturnType<typeof matchPage> | undefined>()
export function scanMap(layer: HTMLElement, current: () => Section) {
  const map = textMap(layer)
  if (layer.dataset.scan) {
    let value = '',
      projection: ReturnType<typeof matchPage> | undefined
    pages.set(map, () => {
      const text = current().text
      if (text === map.text || !text) return
      if (value !== text) {
        value = text
        projection = matchPage(map.text, value)
      }
      return projection
    })
  }
  return map
}
export function scanPassage(
  map: TextMap,
  section: number,
  page: Section,
  start: number,
  end: number,
): Passage {
  const mapper = pages.get(map)?.()
  const normalized = mapper?.toBook(start, end)
  const ocr = page.ocr || pages.has(map)
  if (normalized)
    return {
      section,
      title: page.title,
      ...normalized,
      text: page.text.slice(normalized.start, normalized.end),
      ocr: true,
    }
  // The unmodified OCR selection still has a precise visual location, even
  // if the edition omitted it. Never label such a quote as EPUB text.
  const ref = {
    section,
    title: mapper ? '第 ' + (section + 1) + ' 页' : page.title,
    start,
    end,
    text: map.text.slice(start, end),
    ...(ocr ? { ocr: true } : {}),
  }
  return mapper ? anchor(ref, map.text) : ref
}

type Span = { start: number; end: number; text?: string; prefix?: string; suffix?: string; title?: string }
export function readingRange(map: TextMap, p: Span): Range | null {
  const mapper = pages.get(map)?.()
  // An explicit saved quotation must still match the image. A header/side
  // note present only on the scan is anchored directly in its own layer.
  if (p.text && (!mapper || !p.title?.endsWith(' · EPUB'))) {
    const visual = relocate({ ...p, title: p.title ?? '', section: 0, text: p.text }, map.text)
    if (visual) return map.range(visual.start, visual.end)
    if (!mapper) return null
  }
  if (mapper) {
    const m = mapper.toPage(p.start, p.end)
    if (m && (!p.text || sameText(p.text, map.text.slice(m.start, m.end)))) return map.range(m.start, m.end)
    if (p.text) {
      const v = relocate({ ...p, title: p.title ?? '', section: 0, text: p.text }, map.text)
      if (v) return map.range(v.start, v.end)
    }
    return null
  }
  return map.range(p.start, p.end)
}
function sameText(a: string, b: string) {
  const key = (s: string) => s.normalize('NFKC').replace(/\s/gu, '')
  return key(a) === key(b)
}
export function bookOffset(map: TextMap, at: number, end = false) {
  const proj = pages.get(map)?.()
  if (!proj) return at
  // Try a short phrase inside this line first. It can move independently
  // from its neighbors, for example in two-column text.
  for (const size of [12, 6, 3, 1]) {
    const span = proj.toBook(end ? Math.max(0, at - size) : at, end ? at : at + size)
    if (span) return end ? span.end : span.start
  }
  return undefined
}

function overlay(layer: HTMLElement, lines: ScanLine[], rotation: number) {
  const root = layer.parentElement!
  const w = parseFloat(root.style.width),
    h = parseFloat(root.style.height)
  const ctx = document.createElement('canvas').getContext('2d')!
  const font = '32px "PingFang SC", sans-serif'
  ctx.font = font
  const frag = document.createDocumentFragment()
  for (const line of lines) {
    const b = rotatedLine(line.box, w, h, rotation)
    const metrics = ctx.measureText(line.text)
    const natural = metrics.width
    // Chromium paints selection using font metrics rather than CSS line
    // height. Center the visible highlight within the observed glyph row.
    const fontBox = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent || 32
    const sy = (1.12 * b.height) / fontBox
    const adjust = (b.height - 32 * sy) / 2
    if (!natural || !b.width || !b.height) continue
    const s = document.createElement('span')
    s.textContent = line.text
    s.style.font = font
    s.style.lineHeight = '1'
    s.style.left = b.left + 'px'
    s.style.top = b.top + 'px'
    s.style.transform =
      'rotate(' + b.angle + 'deg) translateY(' + adjust + 'px) scale(' + b.width / natural + ',' + sy + ')'
    if (frag.childNodes.length) frag.append(document.createElement('br'))
    frag.append(s)
  }
  layer.replaceChildren(frag)
}

// Attach only after the image has painted, so Vision never delays the first
// frame or blocks PDF.js during a fling. Only still-visible slots enter the queue.
export function enableScan(
  live: PageText,
  i: number,
  layer: HTMLElement,
  rotation: number,
  signal: AbortSignal,
  ready: () => void,
) {
  if (!layer.dataset.scan || signal.aborted) return
  let inView = false,
    timer = 0,
    attached = false
  let edition: Section | undefined
  const visible = () => inView && !signal.aborted && layer.isConnected
  const request = async () => {
    if (!visible() || live.state(i) === 'failed' || (attached && edition === live.current(i))) return
    const lines = await live.lines(i, visible).catch(() => undefined)
    if (!lines?.length || signal.aborted || !layer.isConnected) return
    const page = live.current(i)
    if (attached && edition === page) return
    const display = live.isLinked(i) ? alignScannedLines(lines, page.text) : lines
    edition = page
    if (!attached || layer.textContent !== display.map((row) => row.text).join('')) {
      overlay(layer, display, rotation)
      ready()
    }
    attached = true
    observer.disconnect()
  }
  const observer = new IntersectionObserver(
    ([entry]) => {
      inView = entry.isIntersecting
      window.clearTimeout(timer)
      if (inView && !attached)
        timer = window.setTimeout(
          () => void request(),
          live.state(i) === 'ready' ? 0 : entry.intersectionRatio < 0.12 ? 460 : 80,
        )
    },
    { root: layer.closest('.paper'), threshold: [0, 0.12] },
  )
  const unsubscribe = live.subscribe(() => {
    if (visible() && live.state(i) === 'ready' && edition !== live.current(i)) void request()
  })
  observer.observe(layer)
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      window.clearTimeout(timer)
      unsubscribe()
    },
    { once: true },
  )
}
