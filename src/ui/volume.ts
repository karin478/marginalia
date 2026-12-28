import { ZipReader, BlobWriter, TextWriter, configure } from '@zip.js/zip.js'
import { BookFile } from './book-file'
import { EPUB } from 'foliate-js/epub.js'
import { MOBI } from 'foliate-js/mobi.js'
import { unzlibSync } from 'foliate-js/vendor/fflate.js'
import { marked } from 'marked'
import { imageDocument, rasterURL } from './graphics'
import { cleanDocument, plainRoot, textMap } from './text'
import type { Book, Section, IndexEntry, Chapter, Mark } from '../core/types'
import type { PdfVolume } from './pdf'
configure({ useWebWorkers: false, useCompressionStream: true })
export type Destination = {
  estimated?: boolean
  resume?: boolean
  scanReview?: boolean
  journal?: boolean
  sourcePage?: number
  section: number
  scrolling?: boolean
  listening?: boolean
  word?: Mark
  laterId?: string
  thread?: string
  turn?: number
  anchor?: string
  start?: number
  end?: number
  fraction?: number
}
export type Toc = Destination & { title: string; depth: number }
export interface Volume {
  id: string
  sections: Section[]
  toc: Toc[]
  originalPages?: Destination[]
  title: string
  author: string
  cover: string
  pdf?: PdfVolume
  load(i: number, show?: boolean): Promise<HTMLElement>
  resolve(href: string, i: number): Promise<Destination | null>
  known: Set<number>
  close(): void
}
const meta = (v: any): string => {
  if (!v) return ''
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v)) return v.map(meta).join('、')
  if (typeof v === 'object') return meta(v.name ?? v['zh-CN'] ?? v.zh ?? v.en ?? Object.values(v)[0])
  return ''
}
const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
async function thumbnail(blob?: Blob) {
  if (!blob || blob.size > 30 * 1024 * 1024) return ''
  try {
    const img = await createImageBitmap(blob)
    const c = document.createElement('canvas')
    c.width = 340
    c.height = Math.min(700, Math.round((img.height / img.width) * 340))
    const ctx = c.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.drawImage(img, 0, 0, c.width, c.height)
    img.close()
    return c.toDataURL('image/jpeg', 0.87)
  } catch {
    return ''
  }
}
export function applyCache(v: Volume, items: IndexEntry[]) {
  for (const item of items) {
    if (v.sections[item.section]) {
      v.sections[item.section] = v.sections[item.section].auxiliary ? { ...item, auxiliary: true } : item
      v.known.add(item.section)
    }
  }
}
async function epub(file: BookFile) {
  const zip = new ZipReader(file)
  const entries = await zip.getEntries()
  if (entries.length > 50000 || entries.reduce((n, e) => n + e.uncompressedSize, 0) > 2_000_000_000)
    throw Error('解压后的书籍过大，请拆分后再读。')
  const files = new Map(entries.filter((e) => !e.directory).map((e) => [e.filename, e]))
  const lookup = (path: string) => files.get(path) ?? files.get(decode(path))
  const loadText = async (path: string) => {
    const e = lookup(path)
    if (!e) return null
    if (e.encrypted) throw Error('受保护的 EPUB 文件，请选择无 DRM 的版本。')
    if (e.uncompressedSize > 32_000_000) throw Error('单个章节过大')
    const value = await e.getData(new TextWriter())
    if (path === 'META-INF/encryption.xml' && /aes(128|192|256)|xmlenc#tripledes/i.test(value))
      throw Error('这本 EPUB 已加密，请使用无 DRM 的版本。')
    return value
  }
  const loadBlob = async (path: string, type?: string) => {
    const e = lookup(path)
    if (!e || e.uncompressedSize > 65_000_000) return null
    return e.getData(new BlobWriter(type || (/\.svg$/i.test(path) ? 'image/svg+xml' : '')))
  }
  const raw = await new EPUB({
    loadText,
    loadBlob,
    getSize: (path: string) => lookup(path)?.uncompressedSize ?? 0,
  }).init()
  return {
    raw,
    close: () => {
      void zip.close()
    },
  }
}
async function reflow(book: Book, cached: IndexEntry[]): Promise<Volume> {
  const file = new BookFile(book.size, (begin, end) => window.reader.ebookRange(book.id, begin, end))
  const kindle = book.format !== 'EPUB'
  if (kindle) {
    const first = book.size >= 82 ? new DataView(await file.slice(78, 82).arrayBuffer()).getUint32(0) : 0
    if (
      !first ||
      first + 14 > file.size ||
      new DataView(await file.slice(first + 12, first + 14).arrayBuffer()).getUint16(0) !== 0
    )
      throw Error('此 Kindle 文件已损坏或被加密，请选择无 DRM 的版本。')
  }
  const { raw, close } = kindle
    ? { raw: await new MOBI({ unzlib: unzlibSync }).open(file), close: () => {} }
    : await epub(file)
  const spine: any[] = raw.sections
  if (!spine?.length) throw Error('没有可读的章节')
  const toc: Toc[] = []
  const hasBody = spine.some((s) => s.linear !== 'no')
  const sections: Section[] = spine.map((s, i) => ({
    title: '第 ' + (i + 1) + ' 节',
    text: '',
    ...(hasBody && s.linear === 'no' ? { auxiliary: true } : {}),
  }))
  const urls = new Map<string, string>()
  const resolve = async (href: string, from?: number): Promise<Destination | null> => {
    if (!href) return null
    try {
      const target = from != null && !kindle ? spine[from].resolveHref(href) : href
      const r = await raw.resolveHref(target)
      if (r && r.index >= 0 && r.index < sections.length) {
        const anchor =
          kindle && target.startsWith('filepos:')
            ? 'filepos' + target.slice(8)
            : decode(target.split('#')[1] ?? '')
        return { section: r.index, anchor }
      }
    } catch {}
    return null
  }
  const flatten = async (items: any[], depth = 0) => {
    for (const item of items ?? []) {
      const dest = await resolve(item.href)
      if (dest && item.label) {
        const title = String(item.label).trim()
        toc.push({ ...dest, title, depth })
        if (/^第 \d+ 节$/.test(sections[dest.section].title)) sections[dest.section].title = title
      }
      if (item.subitems && depth < 10) await flatten(item.subitems, depth + 1)
    }
  }
  await flatten(raw.toc)
  const originalPages: Destination[] = []
  if (book.scan && Array.isArray(raw.pageList)) {
    for (const entry of raw.pageList.slice(0, 10000)) {
      const target = await resolve(entry.href)
      if (!target) {
        originalPages.length = 0
        break
      }
      originalPages.push(target)
    }
  }
  const load = async (i: number, show = false) => {
    const s = spine[i]
    if (!s?.createDocument) return plainRoot('')
    let doc: Document
    if (kindle && show) {
      const url = await s.load()
      if (!url.startsWith('blob:')) throw Error('Kindle 章节未能载入')
      doc = new DOMParser().parseFromString(await (await fetch(url)).text(), 'text/html')
    } else {
      doc = await s.createDocument()
      if (doc.querySelector('parsererror') && !kindle) {
        const source = await raw.loadText(s.id)
        if (source) doc = new DOMParser().parseFromString(source, 'text/html')
      }
    }
    if (doc.querySelector('svg'))
      doc = await imageDocument(
        doc,
        show,
        async (uri) => {
          if (kindle) return null
          const key = String(s.resolveHref(uri)).split('#')[0]
          const type = key.match(/\.(png|jpe?g|webp|gif)$/i)?.[1].toLowerCase()
          if (!type) return null
          return rasterURL(await raw.loadBlob(key, 'image/' + (type === 'jpg' ? 'jpeg' : type)))
        },
        (j, data) => {
          const key = ':graphic:' + i + ':' + j
          if (!urls.has(key)) urls.set(key, URL.createObjectURL(new Blob([data], { type: 'image/svg+xml' })))
          return urls.get(key)!
        },
      )
    const content = cleanDocument(doc)
    if (/^第 \d+ 节$/.test(sections[i].title)) {
      const first = content.querySelector('h1,h2,h3,h4')?.textContent?.trim()
      if (first?.length && first.length < 130) sections[i].title = first
      else if (!content.textContent?.trim() && content.querySelector('img'))
        sections[i].title = i === 0 ? '封面' : '插图 ' + (i + 1)
    }
    if (show) {
      const images = [...content.querySelectorAll('img')]
      for (const img of images) {
        const asset = img.dataset.asset!
        if (asset.startsWith('blob:') || asset.startsWith('data:')) img.src = asset
        else if (!kindle) {
          const key = s.resolveHref(asset).split('#')[0]
          if (!urls.has(key)) {
            const blob = await raw.loadBlob(key).catch(() => null)
            if (blob) urls.set(key, URL.createObjectURL(blob))
          }
          if (urls.has(key)) img.src = urls.get(key)!
        }
        img.decoding = 'async'
      }
    }
    if (!volume.known.has(i) || show || originalPages.some((p) => p.section === i && p.start == null)) {
      const map = textMap(content)
      sections[i].text = map.text
      const targets = [...toc, ...originalPages].filter((t) => t.section === i && t.anchor)
      if (targets.length) {
        const elements = new Map(
          [...content.querySelectorAll<HTMLElement>('[data-anchor]')].map((n) => [n.dataset.anchor, n]),
        )
        for (const t of targets) {
          const element = elements.get(t.anchor)
          if (element) t.start = map.location(element, 0)
        }
      }
      volume.known.add(i)
    }
    return content
  }
  const volume: Volume = {
    id: book.id,
    title: meta(raw.metadata?.title) || book.title,
    author: meta(raw.metadata?.author),
    cover: book.cover || (await thumbnail(await raw.getCover?.().catch(() => null))),
    sections,
    toc,
    originalPages,
    known: new Set(),
    load,
    resolve,
    close() {
      for (const u of urls.values()) URL.revokeObjectURL(u)
      raw.destroy?.()
      close()
      file.close()
    },
  }
  applyCache(volume, cached)
  return volume
}
export function decodeBookText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  let text = new TextDecoder().decode(bytes)
  if ((text.match(/�/g)?.length ?? 0) > 10) text = new TextDecoder('gb18030').decode(bytes)
  return text
}
const textHeading =
  /^(?:第[\d一二三四五六七八九十百千万零〇]{1,10}[卷章节部回]|Chapter[ \t]+\d+)(?:[ \t　：:、.．—-][^\n]{0,80})?$/i

// No separator is common in Chinese novels. Require another distinct number
// of the same kind or a title at the beginning, and reject sentence punctuation.
const compactHeading =
  /^第([\d一二三四五六七八九十百千万零〇]{1,10})([章回]|部(?!分)|节(?!课)|卷(?!纸))([^\s，。！？；、,:：.?！!;—-][^，。！？；,;!?]{0,34})$/u
function textBoundaries(text: string) {
  const numbers = new Map<string, Set<string>>()
  const candidates: { at: number; kind?: string }[] = []
  for (const line of text.matchAll(/^[ \t　]*(?:第|chapter)[^\n]*/gim)) {
    const title = line[0].trim()
    const direct = textHeading.test(title)
    const compact = title.match(compactHeading)
    if (!direct && !compact) continue
    const order = title.match(/^第([\d一二三四五六七八九十百千万零〇]{1,10})([章回卷部节])/u)
    if (order) {
      const ids = numbers.get(order[2]) ?? new Set<string>()
      ids.add(order[1])
      numbers.set(order[2], ids)
    }
    candidates.push({ at: line.index, kind: direct ? undefined : compact![2] })
  }
  return candidates.filter(({ kind, at }) => !kind || !at || (numbers.get(kind)?.size ?? 0) > 1)
}

function splitLongText(text: string) {
  const parts: string[] = []
  let start = 0
  while (text.length - start >= 60000) {
    // Limit the scan to a short lookbehind so sparse paragraphs cannot create tiny sections.
    const end = start + 50000
    const tail = text.slice(end - 5000, end)
    const stop = tail.lastIndexOf('\n\n')
    const line = tail.lastIndexOf('\n')
    const sentence = tail.search(/[。？！.!?][^。？！.!?]*$/u)
    const cut = stop >= 0 ? stop + 2 : line >= 0 ? line + 1 : sentence >= 0 ? sentence + 1 : tail.length
    let next = end - tail.length + cut
    if (/[\uDC00-\uDFFF]/u.test(text.charAt(next))) next--
    parts.push(text.slice(start, next))
    start = next
  }
  parts.push(text.slice(start))
  return parts
}

function documentParts(text: string, md: boolean) {
  const parts: string[] = []
  if (md) {
    // The top-level lexer keeps headings inside quotes, lists and fenced code in their parent blocks.
    let part = ''
    for (const token of marked.lexer(text)) {
      if ((token.type === 'heading' && token.depth <= 2) || part.length + token.raw.length >= 60000) {
        if (part.trim()) parts.push(part)
        part = ''
      }
      if (token.type === 'paragraph' && token.raw.length >= 60000) parts.push(...splitLongText(token.raw))
      else part += token.raw
    }
    if (part.trim()) parts.push(part)
  } else {
    let start = 0
    for (const { at } of textBoundaries(text)) {
      const part = text.slice(start, at)
      if (part.trim()) parts.push(...splitLongText(part))
      start = at
    }
    if (text.slice(start).trim()) parts.push(...splitLongText(text.slice(start)))
  }
  return parts
}

// Existing highlights, reading links and answers use the original section numbers and UTF-16 offsets.
function legacyParts(text: string, md: boolean) {
  return text
    .split(md ? /\n(?=##?\s)/ : /\n(?=第[\d一二三四五六七八九十百千万零〇]{1,10}[卷章节部回]|Chapter\s+\d+)/i)
    .filter((p) => p.trim())
    .flatMap((p) => (p.length < 60000 ? [p] : (p.match(/[\s\S]{1,50000}/gu) ?? [])))
}

async function simple(book: Book, bytes: Uint8Array): Promise<Volume> {
  const text = decodeBookText(bytes).replaceAll('\r\n', '\n')
  const md = book.format === 'MD'
  const make = (p: string) =>
    md
      ? cleanDocument(new DOMParser().parseFromString(marked.parse(p, { async: false }), 'text/html'))
      : plainRoot(p)
  let all = documentParts(text, md)
  let legacy = false
  if (book.count) {
    const old = legacyParts(text, md)
    if (old.length === book.count) {
      if (all.length !== old.length) legacy = true
      else if (old.some((part, i) => part.trimEnd() !== all[i].trimEnd())) {
        // Equal section counts can still mask a shifted boundary in a long document.
        const cached = await window.reader.content(book.id).catch(() => [])
        // A partial index may end before the first changed boundary. In that case
        // keep old coordinates, just as when the index is missing altogether.
        const marker = cached.find(({ section }) => all[section]?.trimEnd() !== old[section]?.trimEnd())
        legacy = !marker || textMap(make(all[marker.section])).text !== marker.text
      }
      if (legacy) all = old
    }
  }
  if (!all.length) throw Error('这篇文档没有可读文字')
  const sections = all.map((p, i) => {
    const line = p.trim().split('\n', 1)[0]
    const heading = legacy
      ? /^(?:#{1,6}\s+|第[\d一二三四五六七八九十百千万零〇]{1,10}[卷章节部回]|Chapter\s+\d+)/i.test(line)
      : md
        ? /^#{1,6}\s+/.test(line) || /^[^\n]+\n(?:=+|-+)\s*(?:\n|$)/.test(p)
        : textHeading.test(line) || compactHeading.test(line)
    return {
      title: (heading ? line.replace(/^#+ */, '').slice(0, 50) : '') || '第 ' + (i + 1) + ' 节',
      text: textMap(make(p)).text,
    }
  })
  return {
    id: book.id,
    title: book.title,
    author: '',
    cover: '',
    sections,
    toc: [],
    known: new Set(sections.keys()),
    async load(i) {
      return make(all[i])
    },
    async resolve() {
      return null
    },
    close() {},
  }
}
async function open(book: Book): Promise<Volume> {
  if (book.format === 'PDF') {
    const [{ makePdf }, cache] = await Promise.all([import('./pdf'), window.reader.content(book.id)])
    return makePdf(book, cache)
  }
  if (book.format === 'TXT' || book.format === 'MD') return simple(book, await window.reader.bytes(book.id))
  return reflow(book, await window.reader.content(book.id))
}
export async function chapterRange(v: Volume, items: Toc[], i: number): Promise<Chapter> {
  const t = items[i]
  const next = items
    .slice(i + 1)
    .find(
      (x) =>
        x.depth <= t.depth && (x.section > t.section || (x.section === t.section && x.anchor !== t.anchor)),
    )
  for (const node of [t, next]) {
    if (!node?.anchor || node.start !== undefined) continue
    // Source-PDF headings are projections, not the marker objects populated by load().
    const marker = v.originalPages?.find((p) => p.section === node.section && p.anchor === node.anchor)
    if (marker?.start === undefined) await v.load(node.section, !marker)
    if (marker) {
      if (marker.start == null) throw Error('未找到原页对应的段落，请选择更小的范围。')
      node.start = marker.start
    }
  }
  const from = t.start ?? 0
  const to = next?.start
  const last = next ? (to ? next.section : Math.max(t.section, next.section - 1)) : v.sections.length - 1
  if (next?.section === t.section && (!to || to <= from)) throw Error('分节位置不清楚，请选中要提问的原文。')
  return { first: t.section, last, from, to: to || undefined, title: t.title }
}
export const idle = () => new Promise<void>((r) => setTimeout(r, 0))
const needsIndex = (book: Book) =>
  !book.archived && (!book.count || book.indexed < book.count || !!book.problem)
export function shouldResumeIndex(book: Book) {
  // A partial error describes a skipped page. There may still be unvisited
  // sections after it. Never loop over a complete pass or a file-open failure.
  return (
    needsIndex(book) &&
    (!book.problem || (book.indexed < book.count && /^未能索引第 [\d、]+ [页节]/u.test(book.problem)))
  )
}
export class Catalog {
  private current = ''
  private opening = new Map<string, number>()
  private sessions = new Map<string, Promise<Volume>>()
  private jobs = new Map<string, Promise<void>>()
  private queued = new Set<string>()
  private queue = Promise.resolve()
  constructor(
    public update: (book: Book) => void,
    private refresh: () => void,
    private latest?: (id: string) => Book | undefined,
  ) {}
  private async change(id: string, p: Partial<Book>) {
    this.update(await window.reader.change(id, p))
  }
  private release(id: string) {
    if (this.current === id || this.jobs.has(id) || this.opening.has(id)) return
    const old = this.sessions.get(id)
    this.sessions.delete(id)
    old?.then((v) => v.close()).catch(() => {})
  }
  // A candidate stays pinned until its location and navigation token have
  // both been checked. Failed and superseded opens leave the reader alone.
  async visit(book: Book, accept: (v: Volume) => Promise<boolean>) {
    const id = book.id
    this.opening.set(id, (this.opening.get(id) ?? 0) + 1)
    try {
      const v = await this.get(book)
      if (!(await accept(v))) return
      this.select(id)
      return v
    } finally {
      const count = this.opening.get(id)! - 1
      if (count) this.opening.set(id, count)
      else this.opening.delete(id)
      this.release(id)
    }
  }
  select(id: string) {
    const prev = this.current
    this.current = id
    if (prev !== id) this.release(prev)
  }
  get(book: Book) {
    if (!this.sessions.has(book.id)) {
      const p = open(book)
      this.sessions.set(book.id, p)
      p.catch(() => {
        if (this.sessions.get(book.id) === p) this.sessions.delete(book.id)
      })
    }
    return this.sessions.get(book.id)!
  }
  add(books: Book[]) {
    for (const b of books) {
      if (!needsIndex(b) || this.queued.has(b.id) || this.jobs.has(b.id)) continue
      this.queued.add(b.id)
      this.queue = this.queue
        .then(() => {
          if (!this.queued.delete(b.id)) return
          const current = this.latest?.(b.id) ?? b
          if (needsIndex(current)) return this.prepare(current)
        })
        .catch(() => {})
    }
  }
  prepare(book: Book) {
    // Opening a queued book starts it now and consumes its background slot.
    this.queued.delete(book.id)
    if (!this.jobs.has(book.id)) {
      const task = this.indexBook(book).finally(() => {
        this.jobs.delete(book.id)
        this.release(book.id)
      })
      this.jobs.set(book.id, task)
    }
    return this.jobs.get(book.id)!
  }
  private async indexBook(book: Book) {
    try {
      const v = await this.get(book)
      const count = v.sections.length
      const described = await window.reader.describe(book.id, {
        count,
        problem: '',
        title: v.title,
        author: v.author,
        cover: v.cover,
      })
      this.update(described)
      const indexed = Math.min(count, described.indexed || 0)
      const cached = new Map<number, IndexEntry>()
      // Progress counts visited sections, including failed ones. Check the actual
      // rows instead of starting blindly at the last reported offset.
      if (indexed) {
        for (const row of await window.reader.content(book.id)) cached.set(row.section, row)
      }
      let batch: IndexEntry[] = []
      const missing: number[] = []
      for (let i = 0; i < count; i++) {
        try {
          if (!v.known.has(i)) await v.load(i)
          const { auxiliary, ...entry } = v.pdf?.live.native(i) ?? v.sections[i]
          const previous = cached.get(i)
          if (
            !previous ||
            previous.title !== entry.title ||
            previous.text !== entry.text ||
            !!previous.ocr !== !!entry.ocr
          )
            batch.push({ ...entry, section: i })
        } catch {
          missing.push(i + 1)
        }
        if (batch.length >= 16 || i === count - 1) {
          if (batch.length) await window.reader.index(book.id, batch)
          batch = []
          const problem = missing.length
            ? '未能索引第 ' +
              missing.slice(0, 8).join('、') +
              (v.pdf ? ' 页' : ' 节') +
              (missing.length > 8 ? '等 ' + missing.length + ' 处' : '')
            : ''
          await this.change(book.id, { indexed: Math.max(indexed, i + 1), problem })
          if (book.id === this.current) this.refresh()
        }
        if (batch.length && i % 5 === 0) await idle()
      }
    } catch (e) {
      await this.change(book.id, { problem: (e as Error).message || '打开失败' })
      throw e
    }
  }
}

const outlines = new WeakMap<Volume, Map<string, Promise<Toc[]>>>()
// A converted EPUB carries an explicit original-page list. Never join by title.
export function originalOutline(pdf: Volume, book: Book): Promise<Toc[]> {
  if (!pdf.pdf || !book.scan || book.scan.source !== pdf.id || book.scan.translation || book.scan.target)
    return Promise.resolve([])
  let cache = outlines.get(pdf)
  if (!cache) {
    cache = new Map()
    outlines.set(pdf, cache)
  }
  const old = cache.get(book.id)
  if (old) return old
  const task = open(book).then((other) => {
    try {
      const pages = other.originalPages
      if (!pages?.length || pages.length !== pdf.sections.length) return []
      const toc: Toc[] = []
      for (const entry of other.toc) {
        const i = pages.findIndex(
          (a) => a.section === entry.section && (!entry.anchor || a.anchor === entry.anchor),
        )
        if (i >= 0 && i !== (toc.at(-1)?.section ?? -1))
          toc.push({ section: i, title: entry.title, depth: entry.depth })
      }
      return toc
    } finally {
      other.close()
    }
  })
  cache.set(book.id, task)
  return task
}

// The PDF often has a better chapter hierarchy than its reflowed export.
// Resolve its page targets through the EPUB page list; do not guess from titles.
export function reflowOutline(v: Volume, book: Book): Promise<Toc[]> {
  if (!v.originalPages?.length || book.format !== 'PDF') return Promise.resolve([])
  let cache = outlines.get(v)
  if (!cache) {
    cache = new Map()
    outlines.set(v, cache)
  }
  const prior = cache.get(book.id)
  if (prior) return prior
  const task = open(book).then((source) => {
    try {
      if (source.sections.length !== v.originalPages?.length) return []
      return source.toc.flatMap((t) => {
        const page = v.originalPages?.[t.section]
        return page ? [{ ...page, depth: t.depth, title: t.title }] : []
      })
    } finally {
      source.close()
    }
  })
  cache.set(book.id, task)
  return task
}
