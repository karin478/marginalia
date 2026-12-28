import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { guideSignal } from '../core/guide-connection'
import { readerUrl } from '../core/links'
import { id, index, ratio, short } from './records'
import { folderFor } from './desktop'
import type { Library } from './library'
import type { Book } from '../core/types'

const range = z
  .strictObject({ section: index, start: index, end: index, quote: z.string().max(1800).optional() })
  .refine((r) => r.end >= r.start)
const common = { book: id, mode: z.enum(['strict', 'explore']) }
const signal = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('source'),
    ranges: z.array(range).min(1).max(6),
    selection: z.boolean(),
    chapter: short.optional(),
    progress: ratio.optional(),
    sourcePage: index.positive().optional(),
  }),
  z.strictObject({ ...common, kind: z.literal('guide'), guide: guideSignal }),
])
export type ReadingSignal = z.infer<typeof signal>

const owner = 'Marginalia/reading-v1'
// A single small atomic replacement also works synchronously at window shutdown.
// Never replace a symlink, an unrecognised file or a non-private directory.
function publish(base: string, data: object) {
  const stat = lstatSync(base)
  if (!stat.isDirectory() || stat.mode & 0o077) throw Error('阅读连接需要私有资料目录。')
  const file = join(base, '当前阅读.json')
  const previous = lstatSync(file, { throwIfNoEntry: false })
  if (
    previous &&
    (!previous.isFile() ||
      previous.size > 256 * 1024 ||
      JSON.parse(readFileSync(file, 'utf8')).schema !== owner)
  )
    throw Error('当前阅读.json 已被占用，未覆盖。')
  const temp = join(base, '.reading-' + randomUUID())
  const json =
    JSON.stringify(
      { schema: owner, pid: process.pid, updatedAt: new Date().toISOString(), ...data },
      null,
      2,
    ) + '\n'
  writeFileSync(temp, json, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temp, file)
  } catch (e) {
    unlinkSync(temp)
    throw e
  }
}

export class ReadingLink {
  private sequence = 0
  private active?: ReadingSignal
  private renewal?: ReturnType<typeof setInterval>
  private folder?: string
  private ready = new Map<string, { folder: string; identity: string }>()
  private base: string
  constructor(
    private db: Library,
    private opened?: (id: string) => void,
  ) {
    this.base = join(db.root, '桌面讨论')
  }

  clear() {
    this.sequence++
    clearInterval(this.renewal)
    this.renewal = undefined
    this.active = undefined
    this.folder = undefined
    try {
      if (lstatSync(this.base, { throwIfNoEntry: false })) publish(this.base, { status: 'idle' })
    } catch {
      /* An unavailable export must never prevent closing the app. */
    }
  }

  sourceReady(book: string, dir?: string) {
    this.ready.delete(book)
    if (dir) {
      try {
        const s = lstatSync(join(dir, '正文.txt'))
        if (s.isFile() && !(s.mode & 0o277))
          this.ready.set(book, { folder: dir, identity: [s.dev, s.ino, s.ctimeMs, s.size].join('/') })
      } catch {
        /* The current excerpt remains usable without the full text. */
      }
    }
    if (this.active?.book === book) return this.update(this.active).catch(() => {})
  }

  private passage(book: Book, p: z.infer<typeof range>) {
    if (book.count && p.section >= book.count) throw Error('无效的阅读位置。')
    const entry = this.db.sql
      .prepare('SELECT title,text,ocr FROM reading_content WHERE book=? AND section=?')
      .get(book.id, p.section)
    let raw = String(entry?.text ?? '')
    let scan = false
    // A linked EPUB may omit a printed header or marginal note selected on the scan.
    // Accept only a match in the indexed text or the book's actual OCR layer.
    if (p.quote && raw.slice(p.start, p.start + p.quote.length) !== p.quote) {
      const row = this.db.sql
        .prepare('SELECT text FROM pdf_layers WHERE book=? AND section=?')
        .get(book.id, p.section)
      const layer = String(row?.text ?? '')
      raw = layer.slice(p.start, p.start + p.quote.length) === p.quote ? layer : ''
      scan = true
    }
    const start = Math.min(p.start, raw.length),
      end = Math.min(p.end, raw.length)
    const stop = Math.min(end > start ? end : start + 900, start + 1800)
    return {
      section: p.section + 1,
      title: scan ? '第 ' + (p.section + 1) + ' 页' : String(entry?.title ?? '').slice(0, 512),
      start,
      end,
      ocr: scan || !!entry?.ocr,
      indexed: scan ? !!raw : !!entry,
      before: raw.slice(Math.max(start - 160, 0), start),
      text: raw.slice(start, stop),
      after: raw.slice(stop, stop + 200),
      truncated: stop < end,
      url: readerUrl(book.id, { section: p.section, start: scan ? 0 : start, end: scan ? 0 : end }),
    }
  }

  async update(input: ReadingSignal | null) {
    if (!input) return this.clear()
    const value = signal.parse(input)
    if (this.active && this.active.book !== value.book) this.clear()
    const token = ++this.sequence
    try {
      const book = this.db.get(value.book)
      if (book.archived) throw Error('书已移入回收站。')
      const folder = this.folder ?? (await folderFor(this.db.root, book))
      if (token !== this.sequence) return
      if (!this.folder) this.opened?.(book.id)
      const verified = this.ready.get(book.id)
      const ranges = value.kind === 'source' ? value.ranges : value.guide.refs
      const selected = value.kind === 'source' ? value.selection : value.guide.selection
      const payload = {
        status: 'reading',
        mode: value.mode,
        kind: value.kind,
        book: { id: book.id, title: book.title, author: book.author, format: book.format, count: book.count },
        folder,
        sourceFile: verified?.folder === folder ? join(folder, '正文.txt') : undefined,
        sourceIdentity: verified?.folder === folder ? verified.identity : undefined,
        focus: selected ? 'selection' : 'screen',
        ...(value.kind === 'guide'
          ? { guide: value.guide }
          : { chapter: value.chapter, progress: value.progress, sourcePage: value.sourcePage }),
        passages: ranges.map((p) => this.passage(book, p)),
      }
      publish(this.base, payload)
      this.active = value
      this.folder = folder
      // An unchanged page remains live even when agents cannot probe the app process.
      this.renewal ??= setInterval(() => {
        if (this.active) void this.update(this.active).catch(() => {})
      }, 45000).unref()
    } catch (error) {
      if (token === this.sequence) this.clear()
      throw error
    }
  }
}
