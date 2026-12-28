import type { DatabaseSync } from 'node:sqlite'
import { textPattern } from '../core/reading'
import type { Passage, ShelfHit } from '../core/types'

type Match = {
  book: string
  sourceTitle: string
  section: number
  title: string
  ocr: boolean
  body: string
  start: number
  end: number
}

// One turn per book, and within a book one per section. Fill any spare
// places from the remaining matches instead of imposing a hard per-book cap.
function* alternate<T>(groups: Iterable<Generator<T>>, cancelled: () => boolean) {
  const active: Generator<T>[] = []
  function* advance(group: Generator<T>) {
    const next = group.next()
    if (!next.done) {
      active.push(group)
      yield next.value
    }
  }
  try {
    for (const group of groups) {
      if (cancelled()) return
      yield* advance(group)
    }
    while (active.length && !cancelled()) yield* advance(active.shift()!)
  } finally {
    // Close all suspended read cursors when a result limit or cancellation wins.
    for (const group of active) group.return(undefined)
  }
}

function bounds({ body, start, end }: Match, before: number, after: number) {
  let a = Math.max(0, start - before),
    b = Math.min(body.length, end + after)
  if (a && /[\uDC00-\uDFFF]/.test(body.charAt(a))) a--
  if (/[\uDC00-\uDFFF]/.test(body.charAt(b))) b++
  return { start: a, end: b }
}

export class Queries {
  constructor(
    private sql: DatabaseSync,
    private fulltext: boolean,
    private cancelled = () => false,
  ) {}

  // Trigrams are most useful for a sparse match. If the shortlist overflows,
  // switch to independent book cursors so early rows never hide later books.
  private indexed(word: string) {
    if (!this.fulltext || Array.from(word).length < 3 || /[%_]/.test(word)) return
    const rows = this.sql
      .prepare(
        'SELECT c.book,c.section FROM library_trigrams r JOIN content c ON c.rowid=r.rowid WHERE r.text LIKE ? LIMIT 81',
      )
      .all('%' + word + '%')
    if (rows.length === 81) return
    const sections = new Map<string, number[]>()
    for (const row of rows) {
      const book = String(row.book)
      const list = sections.get(book) ?? []
      list.push(Number(row.section))
      sections.set(book, list)
    }
    return sections
  }

  private *matches(word: string, excerpts = false, exclude = '') {
    const { cancelled } = this
    if (!word || cancelled()) return
    const pattern = textPattern(word)
    // SQLite's lower/LIKE only fold ASCII. Use the same Unicode matching as
    // the reader for other cased scripts. Uncased text needs no case conversion.
    const unicode = /\p{Cased}/u.test(word.replace(/[a-z]/gi, ''))
    const indexed = unicode ? undefined : this.indexed(word)
    if (indexed && !indexed.size) return
    const books = this.sql
      .prepare(
        "SELECT id,json_extract(data,'$.title') AS title FROM books WHERE id<>? AND json_extract(data,'$.archived')=0 ORDER BY rowid",
      )
      .all(exclude)
    // Search UTF-8 bytes before decoding an entire section for a short Han
    // query. Always confirm matches on the original text for DOM offsets.
    const sql = this.sql
    const utf8 = sql.prepare('PRAGMA encoding').get()?.encoding === 'UTF-8'
    const needle = !indexed && utf8 && !/\p{Cased}/u.test(word) ? Buffer.from(word) : undefined
    const select =
      'SELECT section,title,ocr,' +
      (utf8 ? 'CAST(text AS BLOB)' : 'text') +
      ' AS body FROM content WHERE book=?'
    const lookup = indexed && sql.prepare(select + ' AND section=?')
    function* rows(book: string) {
      if (!lookup) {
        yield* sql.prepare(select + ' ORDER BY section').iterate(book)
        return
      }
      for (const section of indexed!.get(book)?.sort((a, b) => a - b) ?? []) {
        const row = lookup.get(book, section)
        if (row) yield row
      }
    }
    function* sections(book: string, sourceTitle: string) {
      for (const row of rows(book)) {
        if (cancelled()) return
        const raw = row.body
        let body: string
        if (raw instanceof Uint8Array) {
          const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
          if (needle && !bytes.includes(needle)) continue
          body = bytes.toString('utf8')
        } else body = String(raw)
        const section = Number(row.section),
          title = String(row.title),
          ocr = !!row.ocr
        function* hits() {
          let skip = -1
          for (const m of body.matchAll(pattern)) {
            const start = m.index
            if (start <= skip) continue
            const end = start + m[0].length
            yield { book, sourceTitle, section, title, ocr, body, start, end }
            if (excerpts) skip = end + 260
          }
        }
        yield hits()
      }
    }
    yield* alternate(
      books.map((b) => alternate(sections(String(b.id), String(b.title)), cancelled)),
      cancelled,
    )
  }

  search(query: string): ShelfHit[] {
    const hits: ShelfHit[] = []
    for (const hit of this.matches(query.trim().slice(0, 200))) {
      const { book, section, title, ocr, body, start, end } = hit
      const window = bounds(hit, 36, 50)
      hits.push({
        book,
        section,
        title,
        start,
        end,
        text: body.slice(start, end),
        ...(ocr ? { ocr: true } : {}),
        preview: body.slice(window.start, window.end),
      })
      if (hits.length === 80) break
    }
    return this.cancelled() ? [] : hits
  }

  excerpts(exclude: string, query: string): Passage[] {
    const entries: Passage[] = []
    for (const hit of this.matches(query.trim().slice(0, 150), true, exclude)) {
      const { book: source, sourceTitle, section, title, ocr, body } = hit
      const { start, end } = bounds(hit, 195, 260)
      entries.push({ source, sourceTitle, section, title, ocr, start, end, text: body.slice(start, end) })
      if (entries.length === 75) break
    }
    return this.cancelled() ? [] : entries
  }
}
