import * as pdfjs from 'pdfjs-dist'
import type { Book, IndexEntry, Section } from '../core/types'
import { clamp } from '../core/types'
import { plainRoot } from './text'
import type { Volume, Toc } from './volume'
import { applyCache } from './volume'
import { PageText } from './live-pdf'
const resource = (s: string) => new URL(s, document.baseURI).href
pdfjs.GlobalWorkerOptions.workerSrc = resource('pdf.worker.mjs')
pdfjs.GlobalWorkerOptions.rendererSrc = resource('pdf.renderer.mjs')

import { pdfBody, pdfText, renderUntil } from '../core/pdf-layout'
export type PdfVolume = {
  live: PageText
  ensure: (i: number) => Promise<void>
  figure: (i: number, rotation: number) => Promise<HTMLCanvasElement>
  render: (
    i: number,
    width: number,
    zoom: number,
    rotation: number,
    height?: number,
    signal?: AbortSignal,
  ) => Promise<HTMLElement>
  recognize: (i: number) => Promise<string>
}
const rangeSize = 512 * 1024
class LocalPdf extends pdfjs.PDFDataRangeTransport {
  stopped = false
  fail?: (e: unknown) => void
  constructor(
    readonly book: Book,
    first: Uint8Array,
  ) {
    super(book.size, new Uint8Array(first), true)
  }
  requestDataRange(begin: number, end: number) {
    void this.read(begin, end).catch((e) => {
      if (!this.stopped) this.fail?.(e)
    })
  }
  async read(begin: number, end: number) {
    if (end > this.book.size || begin < 0 || end <= begin) throw Error('PDF 请求范围异常')
    const chunk = new Uint8Array(end - begin)
    for (let offset = begin; offset < end; offset += rangeSize) {
      if (this.stopped) return
      const part = await window.reader.pdfRange(this.book.id, offset, Math.min(offset + rangeSize, end))
      chunk.set(part, offset - begin)
    }
    if (!this.stopped) this.onDataRange(begin, chunk)
  }
  abort() {
    this.stopped = true
  }
}
export async function makePdf(book: Book, cache: IndexEntry[]): Promise<Volume> {
  const first = await window.reader.pdfRange(book.id, 0, Math.min(rangeSize, book.size))
  const range = new LocalPdf(book, first)
  const source =
    book.size <= rangeSize
      ? { data: new Uint8Array(first) }
      : { range, rangeChunkSize: rangeSize, disableStream: true, disableAutoFetch: true }
  const loading = pdfjs.getDocument({
    ...source,
    cMapUrl: resource('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: resource('standard_fonts/'),
    wasmUrl: resource('wasm/'),
    iccUrl: resource('iccs/'),
    isEvalSupported: false,
    enableXfa: false,
    enableScripting: false,
    useWorkerFetch: true,
    useSystemFonts: true,
    maxImageSize: 64_000_000,
  } as any)
  const failure = new Promise<never>((_, reject) => {
    range.fail = (e) => {
      reject(e)
      void loading.destroy()
    }
  })
  const doc = await Promise.race([loading.promise, failure]).catch((e) => {
    void loading.destroy()
    if (e.name === 'PasswordException') throw Error('PDF 有密码保护，请选择未加密副本。')
    throw e
  })
  const toc: Toc[] = []
  const pages: Section[] = Array.from({ length: doc.numPages }, (_, i) => ({
    title: '第 ' + (i + 1) + ' 页',
    text: '',
  }))
  async function outline(items: any[], depth = 0) {
    if (!items || depth > 12) return
    for (const entry of items) {
      try {
        const d = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : entry.dest
        if (d?.length) {
          const section = typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0])
          if (section >= 0 && section < pages.length) toc.push({ section, title: entry.title, depth })
        }
      } catch {}
      await outline(entry.items, depth + 1)
    }
  }
  await outline((await doc.getOutline().catch(() => [])) ?? [])
  const info = (await doc.getMetadata().catch(() => null))?.info as
    { Title?: string; Author?: string } | undefined
  async function draw(
    i: number,
    target: number,
    rotation = 0,
    dpr = 1,
    height = Infinity,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    const page = await doc.getPage(i + 1)
    signal?.throwIfAborted()
    const rotate = (page.rotate + rotation) % 360
    const original = page.getViewport({ scale: 1, rotation: rotate })
    const scale = clamp(Math.min(target / original.width, height / original.height), 0.002, 10)
    const viewport = page.getViewport({ scale, rotation: rotate })
    const mult = Math.min(dpr, Math.sqrt(18500000 / (viewport.width * viewport.height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(mult * viewport.width)
    canvas.height = Math.ceil(mult * viewport.height)
    canvas.style.width = viewport.width + 'px'
    canvas.style.height = viewport.height + 'px'
    try {
      await renderUntil(
        page.render({
          canvas,
          viewport,
          transform: mult === 1 ? undefined : [mult, 0, 0, mult, 0, 0],
          annotationMode: pdfjs.AnnotationMode.ENABLE,
        }),
        signal,
      )
    } catch (error) {
      canvas.width = canvas.height = 0
      throw error
    } finally {
      // Drop operator lists for off-screen, OCR, thumbnail and canceled renders too.
      page.cleanup()
    }
    return { page, canvas, viewport }
  }
  // Feed Vision a consistent upright page, independent of thumbnail scale,
  // scroll zoom and manual rotations. Only the visible queue uses this path.
  const scanLines = async (i: number, force: boolean) => {
    const cached = await window.reader.pdfLayer(book.id, i)
    if (cached?.length || (!force && cached)) return cached
    const { canvas } = await draw(i, 1650, 0, 1, 2650)
    try {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
      if (!blob) throw Error('未能提取页面图像')
      return await window.reader.ocr(book.id, i, new Uint8Array(await blob.arrayBuffer()))
    } finally {
      canvas.width = canvas.height = 0
    }
  }
  async function extract(i: number) {
    if (!v.known.has(i)) {
      const page = await doc.getPage(i + 1)
      const content = await page.getTextContent()
      if (!v.known.has(i)) {
        live.setNative(i, pdfText(content.items))
        v.known.add(i)
      }
    }
    return pages[i].text
  }
  const live = new PageText(pages, scanLines)
  const pdf: PdfVolume = {
    live,
    async ensure(i) {
      if (!v.known.has(i)) await extract(i)
      if (live.hasBody(i)) return
      await live.loading?.catch(() => {})
      if (!live.hasText(i) && live.state(i) !== 'failed') await live.lines(i)
    },
    async render(i, width, zoom, rotation, height, signal) {
      const { page, canvas, viewport } = await draw(
        i,
        Math.max(240, width - 60) * zoom,
        rotation,
        Math.min(2, window.devicePixelRatio || 1),
        height ? Math.max(80, height - 66) : Infinity,
        signal,
      )
      signal?.throwIfAborted()
      signal?.addEventListener(
        'abort',
        () => {
          canvas.width = canvas.height = 0
        },
        { once: true },
      )
      const root = document.createElement('div')
      root.className = 'pdf-page'
      root.style.width = viewport.width + 'px'
      root.style.height = viewport.height + 'px'
      root.style.setProperty('--total-scale-factor', String(viewport.scale * viewport.userUnit))
      root.style.setProperty('--scale-factor', String(viewport.scale))
      root.style.setProperty('--scale-round-x', '1px')
      root.style.setProperty('--scale-round-y', '1px')
      const layer = document.createElement('div')
      layer.className = 'textLayer'
      root.append(canvas, layer)
      const content = await page.getTextContent()
      signal?.throwIfAborted()
      const original = pdfText(content.items)
      if (pdfBody(original)) {
        const text = new pdfjs.TextLayer({
          textContentSource: content,
          container: layer,
          viewport,
        })
        await renderUntil({ promise: text.render(), cancel: () => text.cancel() }, signal)
      } else {
        // The OCR overlay already rotates each observation inside the visible
        // canvas. Do not give it the unrotated PDF.js clipping rectangle.
        layer.dataset.scan = 'true'
      }
      live.setNative(i, original)
      v.known.add(i)
      // Rebuild only same-document destinations. Never retain an annotation's script or URL.
      for (const a of (await page.getAnnotations({ intent: 'display' }).catch(() => [])).slice(0, 300)) {
        signal?.throwIfAborted()
        if (a.annotationType !== pdfjs.AnnotationType.LINK || !a.dest || a.url || !Array.isArray(a.rect))
          continue
        try {
          const dest = typeof a.dest === 'string' ? await doc.getDestination(a.dest) : a.dest
          if (!dest?.length) continue
          const section = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0])
          if (section < 0 || section >= pages.length) continue
          const [x, y] = viewport.convertToViewportPoint(a.rect[0], a.rect[1])
          const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3])
          const button = document.createElement('button')
          button.className = 'pdf-link'
          button.dataset.pdfSection = String(section)
          button.title = '跳转到第 ' + (section + 1) + ' 页'
          button.setAttribute('aria-label', button.title)
          Object.assign(button.style, {
            left: Math.min(x, x2) + 'px',
            top: Math.min(y, y2) + 'px',
            width: Math.abs(x2 - x) + 'px',
            height: Math.abs(y2 - y) + 'px',
          })
          root.append(button)
        } catch {}
      }
      return root
    },
    async figure(i, rotation) {
      return (await draw(i, 2180, rotation, 1, 2600)).canvas
    },
    async recognize(i) {
      await extract(i)
      if (live.hasBody(i)) throw Error('本页已有文字，无需重复识别。')
      const lines = await live.lines(i, undefined, true)
      if (!lines?.length) throw Error('本页没有识别到文字')
      if (live.isLinked(i)) return pages[i].text
      const text = lines.map((l) => l.text).join('\n')
      live.setNative(i, text, true)
      v.known.add(i)
      await window.reader.index(book.id, [{ section: i, ...live.native(i) }])
      return text
    },
  }
  const v: Volume = {
    id: book.id,
    title: info?.Title?.trim() || book.title,
    author: info?.Author?.trim() || '',
    sections: pages,
    toc,
    known: new Set(),
    cover:
      book.cover ||
      (await draw(0, 330)
        .then((x) => x.canvas.toDataURL('image/jpeg', 0.83))
        .catch(() => '')),
    pdf,
    load: async (i, show) => {
      if (show) await pdf.ensure(i).catch(() => {})
      return plainRoot(await extract(i))
    },
    resolve: async () => null,
    close: () => {
      live.close()
      void loading.destroy()
    },
  }
  applyCache(v, cache)
  for (const item of cache) if (pages[item.section]) live.setNative(item.section, item.text, !!item.ocr)
  return v
}
