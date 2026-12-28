import type { IndexEntry, Section } from '../core/types'
import { pdfBody, type ScanLine } from '../core/pdf-layout'

type Status = 'idle' | 'pending' | 'ready' | 'empty' | 'failed'
type Task = { visible: Array<() => boolean>; job: Promise<ScanLine[] | undefined> }

// Native PDF text stays separate from fallbacks, including on the first
// background index of a book which is also being read.
export class PageText {
  private original: Section[]
  private linked = new Map<number, Section>()
  private seen = new Map<number, Section>()
  private cache = new Map<number, ScanLine[]>()
  private status = new Map<number, Status>()
  private waiters = new Map<number, Task>()
  private serial = Promise.resolve()
  private generation = 0
  private closed = false
  private listeners = new Set<() => void>()
  loading?: Promise<void>
  constructor(
    private pages: Section[],
    private fetchLines: (i: number, force: boolean) => Promise<ScanLine[]>,
  ) {
    this.original = pages.slice()
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private notify() {
    if (!this.closed) for (const fn of this.listeners) fn()
  }
  current(i: number) {
    return this.pages[i]
  }
  native(i: number) {
    return this.original[i]
  }
  isLinked(i: number) {
    return this.linked.has(i) && this.pages[i] === this.linked.get(i)
  }
  hasBody(i: number) {
    const s = this.original[i]
    return pdfBody(s.text, s.ocr)
  }
  hasText(i: number) {
    return this.hasBody(i) || this.pages[i] !== this.original[i]
  }
  state(i: number) {
    return this.status.get(i) ?? 'idle'
  }
  private apply(i: number) {
    const s = this.original[i]
    this.pages[i] = this.hasBody(i) ? s : (this.linked.get(i) ?? this.seen.get(i) ?? s)
  }
  setNative(i: number, text: string, ocr = false) {
    if (this.original[i].ocr && !ocr) return
    this.original[i] = { title: this.original[i].title, text, ...(ocr ? { ocr: true } : {}) }
    this.apply(i)
  }
  load(get: () => Promise<IndexEntry[]>) {
    const key = ++this.generation
    const task = get()
      .then((entries) => {
        if (this.closed || key !== this.generation) return
        const affected = new Set(this.linked.keys())
        this.linked.clear()
        for (const e of entries) {
          if (!this.pages[e.section] || !e.text.trim()) continue
          affected.add(e.section)
          const table = e.title.endsWith(' · EPUB') ? this.linked : this.seen
          table.set(e.section, e)
        }
        for (const i of affected) this.apply(i)
      })
      .finally(() => {
        if (key === this.generation) {
          this.loading = undefined
          this.notify()
        }
      })
    this.loading = task
    this.notify()
    return task
  }
  lines(i: number, visible: () => boolean = () => true, force = false): Promise<ScanLine[] | undefined> {
    if (this.closed) return Promise.resolve(undefined)
    const previous = this.cache.get(i)
    if (previous?.length || (!force && previous)) return Promise.resolve(previous)
    const pending = this.waiters.get(i)
    if (pending) {
      pending.visible.push(visible)
      return pending.job
    }
    const views = [visible]
    const run = async () => {
      if (this.closed || !views.some((check) => check())) return
      this.status.set(i, 'pending')
      this.notify()
      try {
        const lines = await this.fetchLines(i, force)
        if (this.closed) return
        if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value!)
        this.cache.set(i, lines)
        this.status.set(i, lines.length ? 'ready' : 'empty')
        if (lines.length) {
          this.seen.set(i, {
            title: this.original[i].title,
            text: lines.map((l) => l.text).join('\n'),
            ocr: true,
          })
          this.apply(i)
        }
        return lines
      } catch (e) {
        this.status.set(i, 'failed')
        throw e
      } finally {
        this.notify()
      }
    }
    const job = this.serial.then(run).finally(() => this.waiters.delete(i))
    this.serial = job.then(
      () => {},
      () => {},
    )
    this.waiters.set(i, { visible: views, job })
    return job
  }
  close() {
    this.closed = true
    this.generation++
    this.listeners.clear()
    this.cache.clear()
  }
}
