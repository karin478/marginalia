import { Worker } from 'node:worker_threads'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { Library } from './library'
import type { Book, IndexEntry } from '../core/types'
import type { ScanLine } from '../core/pdf-layout'

const ratio = z.number().min(0).max(1)
const geometry = z
  .array(
    z.object({
      text: z.string().trim().min(1).max(4096),
      box: z.tuple([ratio, ratio, ratio, ratio]).refine(([a, b, c, d]) => c > a && d > b),
    }),
  )
  .max(2400)
export function scanLines(raw: unknown): ScanLine[] {
  const lines = geometry.parse(raw)
  if (lines.reduce((n, l) => n + l.text.length, 0) > 120000) throw Error('此页识别结果太长')
  return lines
}
function priority(b: Book) {
  return (b.scan?.profile === 'proof' ? 4 : 0) + (b.scan?.paired ? 0 : 1)
}
export class PdfPages {
  private jobs = new Map<string, Promise<IndexEntry[]>>()
  constructor(
    private db: Library,
    private script = resolve('dist/pdf-pages-worker.cjs'),
    private changed?: (book: string) => void,
  ) {}
  private pdf(id: string) {
    const b = this.db.get(id)
    if (b.format !== 'PDF' || b.archived) throw Error('原 PDF 不可用')
    return b
  }
  private check(id: string, i: number) {
    const b = this.pdf(id)
    if (!Number.isSafeInteger(i) || i < 0 || i >= (b.count || 100000)) throw Error('无效的 PDF 页码')
  }
  layout(id: string, i: number): ScanLine[] | undefined {
    this.check(id, i)
    const r = this.db.sql.prepare('SELECT lines FROM pdf_layers WHERE book=? AND section=?').get(id, i)
    if (!r) return
    return scanLines(JSON.parse(String(r.lines)))
  }
  remember(id: string, i: number, raw: ScanLine[]) {
    this.check(id, i)
    const lines = scanLines(raw)
    // A native or linked page may take precedence over this OCR fallback.
    const effective =
      this.changed && this.db.sql.prepare('SELECT text FROM reading_content WHERE book=? AND section=?')
    const previous = effective?.get(id, i)?.text
    this.db.sql
      .prepare('INSERT OR REPLACE INTO pdf_layers(book,section,text,lines) VALUES(?,?,?,?)')
      .run(id, i, lines.map((l) => l.text).join('\n'), JSON.stringify(lines))
    if (previous !== effective?.get(id, i)?.text) this.changed?.(id)
  }
  async prepare(id: string, count: number) {
    const pdf = this.pdf(id)
    if (!Number.isSafeInteger(count) || count < 1 || (pdf.count && pdf.count !== count))
      throw Error('PDF 页数不匹配')
    const existing = this.jobs.get(id)
    if (existing) return existing
    const task = this.collect(id, count).finally(() => this.jobs.delete(id))
    this.jobs.set(id, task)
    return task
  }
  private async collect(id: string, count: number) {
    // Never match titles or use translations, even when they share a journal.
    const candidates = this.db
      .list()
      .filter(
        (b) =>
          b.format === 'EPUB' &&
          !b.archived &&
          b.scan?.source === id &&
          b.scan.pages === count &&
          !b.scan.translation &&
          !b.scan.target,
      )
      .sort((a, b) => priority(b) - priority(a) || b.created - a.created)
    const sql = this.db.sql
    const cached = sql
      .prepare('SELECT edition,count(*) AS size FROM pdf_pages WHERE book=? GROUP BY edition')
      .get(id)
    for (const b of candidates) {
      if (cached?.edition === b.id && cached.size === count) break
      const pages = await this.read(b, count)
      if (!pages?.some((s) => s.trim()) || this.db.get(b.id).archived) continue
      this.pdf(id)
      this.db.transaction(() => {
        sql.prepare('DELETE FROM pdf_pages WHERE book=?').run(id)
        const put = sql.prepare('INSERT INTO pdf_pages(book,edition,section,text) VALUES(?,?,?,?)')
        pages.forEach((text, i) => put.run(id, b.id, i, text))
      })
      this.changed?.(id)
      break
    }
    return sql
      .prepare('SELECT section,title,text FROM page_text WHERE book=? ORDER BY section')
      .all(id)
      .map((r) => ({ ...r, ocr: true }) as IndexEntry)
  }
  private read(b: Book, count: number) {
    return new Promise<string[] | null>((done) => {
      const worker = new Worker(this.script, {
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 256 },
        workerData: { path: join(this.db.books, b.id), size: b.size, id: b.id, count },
      })
      const timer = setTimeout(() => {
        void worker.terminate()
        done(null)
      }, 45000)
      worker.once('message', (data) => done(Array.isArray(data) && data.length === count ? data : null))
      worker.once('error', () => done(null))
      worker.once('exit', () => {
        clearTimeout(timer)
        done(null)
      })
    })
  }
}
