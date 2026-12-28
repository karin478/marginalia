import { DatabaseSync } from 'node:sqlite'
import {
  constants,
  mkdirSync,
  readdirSync,
  lstatSync,
  unlinkSync,
  createReadStream,
  createWriteStream,
} from 'node:fs'
import { open, rename, stat, unlink } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createHash, randomUUID } from 'node:crypto'
import { join, basename, extname } from 'node:path'
import { deskRecord } from './records'
import { readableRounds, type Guide, type GuidePosition } from '../core/guide'
import { guideRecord, guidePosition } from './guide-record'
import { learningRecord } from './learning-record'
import type { Space } from '../core/learning'
import type { Desk } from '../core/desk'
import type { Study } from '../core/study'
import { pdfBody } from '../core/pdf-layout'
import { Queries } from './queries'
import {
  bookLimit,
  independent,
  isIndependentTurn,
  blankPoint,
  type LaterQuestion,
  type LaterSummary,
} from '../core/types'
import { editionParent } from '../core/editions'
import {
  newItem,
  type JournalItem,
  type Journal,
  type JournalPatch,
  type JournalSummary,
} from '../core/journal'
import { deferredRecord, journalPatch } from './records'
import type {
  Book,
  Format,
  IndexEntry,
  Thread,
  Mark,
  Day,
  Dialogue,
  ShelfChanges,
  ShelfHit,
  Passage,
} from '../core/types'
export const supported = ['epub', 'pdf', 'azw3', 'awz3', 'mobi', 'txt', 'md']
export function formatOf(path: string) {
  const ext = extname(path).slice(1).toLowerCase()
  if (!supported.includes(ext)) throw Error('支持 EPUB、PDF、MOBI、AZW3、TXT 和 Markdown')
  return (ext === 'awz3' ? 'AZW3' : ext.toUpperCase()) as Format
}
const parse = (row: any) => JSON.parse(row.data)
const str = JSON.stringify
const coverURL = (id: string) => 'margin://app/covers/' + id
const bookRow = (row: Record<string, unknown>): Book => {
  const data = parse(row)
  return { ...data, cover: row.hasCover ? coverURL(data.id) : '' }
}
const validId = (id: string) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)
function today() {
  const d = new Date()
  return new Date(d.valueOf() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}
function reclaimStagingFiles(dir: string) {
  const before = Date.now() - 7 * 86400_000
  for (const name of readdirSync(dir)) {
    if (
      !/^\.(import|restore)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(name)
    )
      continue
    try {
      const path = join(dir, name)
      const st = lstatSync(path)
      if (st.isFile() && st.mtimeMs < before && st.nlink === 1) unlinkSync(path)
    } catch {
      /* Stale scratch files must never prevent reopening a library. */
    }
  }
}
export class Library {
  readonly sql: DatabaseSync
  private fulltext = false
  readonly books: string
  constructor(readonly root: string) {
    this.books = join(root, 'Books')
    mkdirSync(this.books, { recursive: true, mode: 0o700 })
    reclaimStagingFiles(this.books)
    this.sql = new DatabaseSync(join(root, 'Library.sqlite'))
    this.sql.function('pdf_body', { deterministic: true }, (text, ocr) =>
      Number(pdfBody(String(text ?? ''), !!ocr)),
    )
    this.sql.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS books(id TEXT PRIMARY KEY,data TEXT NOT NULL,cover TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS journals(book TEXT PRIMARY KEY REFERENCES books(id),body TEXT NOT NULL,drawing TEXT NOT NULL,modified INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS journal_items(book TEXT REFERENCES books(id),id TEXT,data TEXT NOT NULL,PRIMARY KEY(book,id));
      CREATE TABLE IF NOT EXISTS marks(book TEXT REFERENCES books(id),id TEXT,data TEXT NOT NULL,PRIMARY KEY(book,id));
      CREATE TABLE IF NOT EXISTS free_threads(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_spaces(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads(book TEXT REFERENCES books(id),id TEXT,data TEXT NOT NULL,PRIMARY KEY(book,id));
      CREATE TABLE IF NOT EXISTS content(book TEXT REFERENCES books(id),section INTEGER,title TEXT,text TEXT,ocr INTEGER,PRIMARY KEY(book,section));
      CREATE TABLE IF NOT EXISTS pdf_refresh(book TEXT,section INTEGER,PRIMARY KEY(book,section));
      CREATE TABLE IF NOT EXISTS pdf_pages(book TEXT REFERENCES books(id),edition TEXT REFERENCES books(id),
        section INTEGER,text TEXT NOT NULL,PRIMARY KEY(book,section));
      CREATE TABLE IF NOT EXISTS pdf_layers(book TEXT REFERENCES books(id),section INTEGER,
        text TEXT NOT NULL,lines TEXT NOT NULL,PRIMARY KEY(book,section));
      -- Native PDF text and explicit OCR stay untouched. Derived caches do not
      -- get written back by the ordinary indexer or exported into backups.
      CREATE TEMP VIEW linked_pages AS
        SELECT p.book,p.section,p.text FROM pdf_pages p JOIN books e ON e.id=p.edition
        WHERE p.text!='' AND json_extract(e.data,'$.archived')=0
          AND json_extract(e.data,'$.scan.source')=p.book
          AND json_extract(e.data,'$.scan.target') IS NULL
          AND json_extract(e.data,'$.scan.translation') IS NULL;
      CREATE TEMP VIEW page_text AS
        SELECT book,section,'第 '||(section+1)||' 页 · EPUB' AS title,text,1 AS ocr FROM linked_pages
        UNION ALL
        SELECT l.book,l.section,'第 '||(l.section+1)||' 页',l.text,1 FROM pdf_layers l
          WHERE l.text!='' AND NOT EXISTS(SELECT 1 FROM linked_pages p WHERE p.book=l.book AND p.section=l.section);
      CREATE TEMP VIEW reading_content AS
        SELECT c.book,c.section,c.title,c.text,c.ocr FROM content c
        WHERE pdf_body(c.text,c.ocr) OR NOT EXISTS(SELECT 1 FROM page_text p WHERE p.book=c.book AND p.section=c.section)
        UNION ALL
        SELECT p.book,p.section,p.title,p.text,p.ocr FROM page_text p
        WHERE NOT EXISTS(SELECT 1 FROM content c WHERE c.book=p.book AND c.section=p.section AND pdf_body(c.text,c.ocr));
      CREATE TABLE IF NOT EXISTS days(book TEXT REFERENCES books(id),day TEXT,seconds INTEGER,PRIMARY KEY(book,day));
      CREATE TABLE IF NOT EXISTS later(book TEXT REFERENCES books(id),id TEXT,data TEXT NOT NULL,PRIMARY KEY(book,id));
      CREATE TABLE IF NOT EXISTS guides(book TEXT PRIMARY KEY REFERENCES books(id),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS guide_points(book TEXT PRIMARY KEY REFERENCES books(id),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS desks(book TEXT PRIMARY KEY REFERENCES books(id),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS studies(book TEXT PRIMARY KEY REFERENCES books(id),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,data TEXT NOT NULL);
      PRAGMA recursive_triggers=ON;
    `)
    // FTS5 is an optional accelerator. The content table remains the source of truth.
    try {
      this.transaction(() => {
        const existed = !!this.sql
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='library_trigrams'")
          .get()
        this.sql.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS library_trigrams USING fts5(text,content='content',tokenize='trigram',detail=none);
          CREATE TRIGGER IF NOT EXISTS content_added AFTER INSERT ON content BEGIN
            INSERT INTO library_trigrams(rowid,text) VALUES(new.rowid,new.text);
          END;
          CREATE TRIGGER IF NOT EXISTS content_removed AFTER DELETE ON content BEGIN
            INSERT INTO library_trigrams(library_trigrams,rowid,text) VALUES('delete',old.rowid,old.text);
          END;
          CREATE TRIGGER IF NOT EXISTS content_edited AFTER UPDATE OF text ON content WHEN new.text!=old.text BEGIN
            INSERT INTO library_trigrams(library_trigrams,rowid,text) VALUES('delete',old.rowid,old.text);
            INSERT INTO library_trigrams(rowid,text) VALUES(new.rowid,new.text);
          END;
        `)
        if (!existed) this.sql.exec("INSERT INTO library_trigrams(library_trigrams) VALUES('rebuild')")
      })
      this.fulltext = true
    } catch (e) {
      if (!/no such module|no such tokenizer/i.test(String(e))) throw e
    }
    if (Number(this.sql.prepare('PRAGMA user_version').get()?.user_version) < 3)
      this.transaction(() => {
        // Retain the old text for search until each freshly extracted PDF
        // page arrives. Never invalidate OCR, notes, tags or reading progress.
        this.sql.exec(`
          INSERT OR IGNORE INTO pdf_refresh(book,section)
            SELECT c.book,c.section FROM content c JOIN books b ON c.book=b.id
            WHERE c.ocr=0 AND json_extract(b.data,'$.format')='PDF';
          UPDATE books SET data=json_set(data,'$.indexed',0)
            WHERE id IN (SELECT book FROM pdf_refresh);
          PRAGMA user_version=3;
        `)
      })
  }
  close() {
    this.sql.close()
  }
  transaction<T>(f: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE')
    try {
      const result = f()
      this.sql.exec('COMMIT')
      return result
    } catch (e) {
      this.sql.exec('ROLLBACK')
      throw e
    }
  }
  get(id: string): Book {
    if (!validId(id)) throw Error('无效的书籍编号')
    const row = this.sql
      .prepare('SELECT data,length(CAST(cover AS BLOB))>0 AS hasCover FROM books WHERE id=?')
      .get(id)
    if (!row) throw Error('没有找到这本书')
    return bookRow(row)
  }
  list(): Book[] {
    return this.sql
      .prepare('SELECT data,length(CAST(cover AS BLOB))>0 AS hasCover FROM books ORDER BY rowid DESC')
      .all()
      .map(bookRow)
  }
  thumbnail(id: string) {
    if (!validId(id)) return null
    const row = this.sql.prepare('SELECT cover FROM books WHERE id=?').get(id)
    if (!row || typeof row.cover !== 'string' || row.cover.length > 1_000_000) return null
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(row.cover)
    return m ? { type: m[1], data: Buffer.from(m[2], 'base64') } : null
  }
  async ingest(path: string, sample = false, scan?: Book['scan']): Promise<Book> {
    const format = formatOf(path),
      file = await stat(path)
    const max = bookLimit(format)
    if (!file.isFile() || !file.size || file.size > max)
      throw Error('请选择非空、且不超过 ' + (max === 2_000_000_000 ? '2 GB' : '768 MB') + ' 的书籍文件')
    const input = await open(path, 'r')
    const header = Buffer.alloc(1024)
    try {
      await input.read(header, 0, header.length, 0)
    } finally {
      await input.close()
    }
    if (
      (format === 'EPUB' && header.readUInt32LE(0) !== 0x04034b50) ||
      (format === 'PDF' && !header.includes('%PDF-')) ||
      ((format === 'AZW3' || format === 'MOBI') &&
        !['BOOKMOBI', 'TEXtREAd'].includes(header.toString('ascii', 60, 68)))
    )
      throw Error('文件内容与后缀不符，可能已损坏或受保护')
    if ((format === 'MOBI' || format === 'AZW3') && header.readUInt16BE(76) > 0) {
      const first = header.readUInt32BE(78)
      if (first > 0 && first + 14 <= header.length && header.readUInt16BE(first + 12) !== 0)
        throw Error('该 Kindle 文件已加密，请选择无 DRM 的版本')
    }
    const hash = createHash('sha256')
    const tmp = join(this.books, '.import-' + randomUUID())
    try {
      await pipeline(
        createReadStream(path, { end: file.size }),
        new Transform({
          transform(buf, _, done) {
            hash.update(buf)
            done(null, buf)
          },
        }),
        createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
      )
      if ((await stat(tmp)).size !== file.size) throw Error('原文件在导入时发生变化，请重试。')
      const id = hash.digest('hex')
      await rename(tmp, join(this.books, id))
      const source = scan && this.get(scan.source)
      if (source && scan) {
        if (source.archived || source.id === id) throw Error('原书不可用。')
        const previous = this.sql.prepare('SELECT data FROM books WHERE id=?').get(id)
        if (previous) {
          const existing: Omit<Book, 'cover'> = parse(previous)
          if (existing.scan?.source && existing.scan.source !== source.id)
            throw Error('这份 EPUB 已关联另一本书。')
          if (!existing.scan) {
            const journal = this.journal(id)
            if (journal.body || journal.drawing)
              throw Error('这份 EPUB 已有独立笔记或白板，保留原状，未合并。')
            this.sql.prepare('UPDATE books SET data=? WHERE id=?').run(str({ ...existing, scan }), id)
          }
        }
      }
      const book: Omit<Book, 'cover'> = {
        id,
        title: basename(path, extname(path)),
        author: '',
        format,
        size: file.size,
        created: Date.now(),
        opened: 0,
        point: blankPoint,
        favorite: false,
        archived: false,
        collection: '',
        finished: false,
        count: 0,
        indexed: 0,
        current: '',
        problem: '',
        seconds: 0,
        sample,
        ...(source && scan
          ? {
              scan,
              title:
                source.title.slice(0, 475) +
                (scan.translation
                  ? scan.translation === 'bilingual'
                    ? ' · 双语版'
                    : ' · 中文版'
                  : (scan.target ? ' · 中译稿' : scan.language === 'en' ? ' · 英文' : '') +
                    (scan.paired ? ' · 原页对照版' : scan.profile === 'proof' ? ' · 校读版' : ' · 通读版')),
              custom: true,
              author: source.author,
              collection: source.collection,
            }
          : {}),
      }
      this.sql.prepare('INSERT OR IGNORE INTO books(id,data) VALUES(?,?)').run(id, str(book))
      return this.change(id, {
        archived: false,
        ...(this.get(id).problem.startsWith('备份缺少') ? { problem: '' } : {}),
      })
    } catch (e) {
      await unlink(tmp).catch(() => {})
      throw e
    }
  }
  pdfRange(id: string, begin: number, end: number) {
    return this.readRange(id, begin, end, ['PDF'])
  }
  ebookRange(id: string, begin: number, end: number) {
    return this.readRange(id, begin, end, ['EPUB', 'AZW3', 'MOBI'])
  }
  private async readRange(id: string, begin: number, end: number, allowed: Format[]) {
    if (
      !validId(id) ||
      !Number.isSafeInteger(begin) ||
      !Number.isSafeInteger(end) ||
      begin < 0 ||
      end <= begin ||
      end - begin > 1024 * 1024
    )
      throw Error('书籍读取范围无效')
    const row = this.sql.prepare('SELECT data FROM books WHERE id=?').get(id)
    const book = row && parse(row)
    if (!book || !allowed.includes(book.format) || end > book.size) throw Error('未找到相应的书籍数据')
    const file = await open(join(this.books, id), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size !== book.size) throw Error('本地书籍文件有变化，请重新导入。')
      const result = Buffer.alloc(end - begin)
      let n = 0
      while (n < result.length) {
        const { bytesRead } = await file.read(result, n, result.length - n, begin + n)
        if (!bytesRead) throw Error('本地书籍文件内容不完整')
        n += bytesRead
      }
      return result
    } finally {
      await file.close()
    }
  }
  async bytes(id: string) {
    const book = this.get(id)
    const file = await open(join(this.books, id), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const meta = await file.stat()
      if (!meta.isFile() || meta.size !== book.size) throw Error('本地书籍文件有变化，请重新导入。')
      const data = await file.readFile()
      if (createHash('sha256').update(data).digest('hex') !== book.id)
        throw Error('本地书籍校验失败，请重新导入原件。')
      return data
    } finally {
      await file.close()
    }
  }
  organize(ids: string[], patch: ShelfChanges) {
    if (!Array.isArray(ids) || ids.length > 40000) throw Error('无效的书目')
    const unique = [...new Set(ids)]
    const select = this.sql.prepare('SELECT data FROM books WHERE id=?')
    const update = this.sql.prepare('UPDATE books SET data=? WHERE id=?')
    return this.transaction(() => {
      for (const id of unique) {
        const row = validId(id) && select.get(id)
        if (!row) throw Error('找不到所选书籍，已取消本次操作。')
        const b: Book = parse(row)
        for (const key of ['favorite', 'finished', 'archived'] as const)
          if (typeof patch[key] === 'boolean') b[key] = patch[key]
        if (typeof patch.collection === 'string') b.collection = patch.collection.trim().slice(0, 500)
        update.run(str(b), id)
      }
      return unique.length
    })
  }
  describe(id: string, patch: Partial<Book>) {
    const latest = this.get(id)
    return this.change(id, {
      count: patch.count,
      cover: patch.cover,
      problem: patch.problem,
      ...(!latest.custom ? { title: patch.title, author: patch.author } : {}),
    })
  }
  change(id: string, patch: Partial<Book>) {
    const b = this.get(id)
    for (const key of ['title', 'author', 'current', 'problem', 'collection'] as const)
      if (typeof patch[key] === 'string') b[key] = patch[key].trim().slice(0, 500)
    for (const key of ['favorite', 'archived', 'finished', 'custom'] as const)
      if (typeof patch[key] === 'boolean') b[key] = patch[key]
    for (const key of ['count', 'indexed', 'opened'] as const)
      if (typeof patch[key] === 'number' && Number.isFinite(patch[key]) && patch[key] >= 0)
        b[key] = patch[key]
    if (
      patch.point &&
      ['section', 'start', 'fraction', 'progress'].every((k) => Number.isFinite((patch.point as any)[k]))
    )
      b.point = patch.point
    if (patch.prefs && typeof patch.prefs === 'object') b.prefs = patch.prefs
    if (
      typeof patch.cover === 'string' &&
      patch.cover.length < 1_000_000 &&
      /^data:image\/(?:png|jpeg|webp);base64,/.test(patch.cover)
    )
      b.cover = patch.cover
    const { cover, ...data } = b
    if (cover.startsWith('data:')) {
      this.sql.prepare('UPDATE books SET data=?,cover=? WHERE id=?').run(str(data), cover, id)
      b.cover = coverURL(id)
    } else this.sql.prepare('UPDATE books SET data=? WHERE id=?').run(str(data), id)
    return b
  }
  original(id: string) {
    let b = this.get(id)
    const seen = new Set<string>()
    while (editionParent(b) && !seen.has(b.id)) {
      const source = editionParent(b)!
      seen.add(b.id)
      if (!this.sql.prepare('SELECT 1 FROM books WHERE id=?').get(source)) break
      b = this.get(source)
    }
    return b.id
  }
  pair(pdf: string, epub: string, joinEditions: boolean, updateLinks?: () => void) {
    const a = this.get(pdf),
      b = this.get(epub)
    if (
      a.format !== 'PDF' ||
      b.format !== 'EPUB' ||
      a.archived ||
      b.archived ||
      editionParent(a) ||
      b.scan ||
      typeof joinEditions !== 'boolean'
    )
      throw Error('请选择一份独立的 PDF 和 EPUB。')
    if (joinEditions ? b.editionOf != null : b.editionOf !== pdf)
      throw Error('关联状态已变化，请刷新后重试。')
    return this.transaction(() => {
      if (joinEditions) {
        const target = this.journal(pdf),
          source = this.journal(epub)
        const extra = source.body && !target.body.includes(source.body) ? source.body : ''
        const body =
          extra && target.body ? target.body + '\n\n## 来自 EPUB 的笔记\n\n' + extra : target.body || extra
        if (body.length > 4_000_000) throw Error('合并后的笔记过长，两个版本仍保持独立。')
        if (body !== target.body || source.items?.length) {
          this.sql
            .prepare(
              "INSERT INTO journals VALUES(?,?,'',?) ON CONFLICT(book) DO UPDATE SET body=excluded.body,modified=excluded.modified",
            )
            .run(pdf, body, Date.now())
          for (const item of source.items ?? []) {
            const old = target.items?.find((x) => x.id === item.id)
            if (old && old.content !== item.content) throw Error('有两份不同的同名附件，暂未合并。')
            if (!old) this.sql.prepare('INSERT INTO journal_items VALUES(?,?,?)').run(pdf, item.id, str(item))
          }
        }
      }
      const row = this.sql.prepare('SELECT data FROM books WHERE id=?').get(epub)!
      const data = parse(row)
      if (joinEditions) data.editionOf = pdf
      else delete data.editionOf
      this.sql.prepare('UPDATE books SET data=? WHERE id=?').run(str(data), epub)
      updateLinks?.()
      return this.get(epub)
    })
  }
  journal(id: string): Journal {
    const book = this.original(id)
    const row = this.sql.prepare('SELECT * FROM journals WHERE book=?').get(book)
    const j: Journal = row ? ({ ...row } as unknown as Journal) : { book, body: '', drawing: '', modified: 0 }
    const items: JournalItem[] = this.sql
      .prepare('SELECT data FROM journal_items WHERE book=? ORDER BY rowid')
      .all(book)
      .map(parse)
    if (j.drawing && !items.some((n) => n.id === book.slice(0, 32)))
      items.unshift({
        ...newItem('board', this.get(book).title, '旧白板', book.slice(0, 32)),
        content: j.drawing,
      })
    if (items.length) {
      j.items = items
      j.drawing = items.find((n) => n.kind === 'board')?.content ?? j.drawing
    }
    return j
  }
  journals(): JournalSummary[] {
    return this.sql
      .prepare(
        `SELECT book,body,drawing<>'' OR EXISTS(SELECT 1 FROM journal_items i WHERE i.book=j.book) as hasDrawing,modified
         FROM journals j WHERE body<>'' OR drawing<>'' OR EXISTS(SELECT 1 FROM journal_items i WHERE i.book=j.book) ORDER BY modified DESC`,
      )
      .all()
      .map((row) => ({ ...row, hasDrawing: !!row.hasDrawing }) as JournalSummary)
      .filter((j) => this.original(j.book) === j.book)
  }
  saveJournal(id: string, patch: JournalPatch) {
    const book = this.original(id)
    const p = journalPatch.parse(patch)
    const now = Date.now()
    return this.transaction(() => {
      if (p.item) {
        const item = p.item
        const old = this.sql
          .prepare('SELECT data FROM journal_items WHERE book=? AND id=?')
          .get(book, item.id)
        if (old) {
          const prior: JournalItem = parse(old)
          if (item.file !== prior.file || item.kind !== prior.kind)
            throw Error('附件来源发生变化，请重新打开笔记。')
        } else {
          const j = this.journal(book)
          const legacy = j.items?.find((x) => x.id === book.slice(0, 32))
          if (legacy)
            this.sql
              .prepare('INSERT OR IGNORE INTO journal_items VALUES(?,?,?)')
              .run(book, legacy.id, str(legacy))
        }
        if (item.id === book.slice(0, 32) && item.kind === 'board') p.drawing = item.content
        this.sql
          .prepare(
            'INSERT INTO journal_items VALUES(?,?,?) ON CONFLICT(book,id) DO UPDATE SET data=excluded.data',
          )
          .run(book, item.id, str(item))
      }
      this.sql
        .prepare(
          "INSERT INTO journals VALUES(?,coalesce(?,''),coalesce(?,''),?) ON CONFLICT(book) DO UPDATE SET body=coalesce(?,journals.body),drawing=coalesce(?,journals.drawing),modified=excluded.modified",
        )
        .run(book, p.body ?? null, p.drawing ?? null, now, p.body ?? null, p.drawing ?? null)
      return now
    })
  }
  mark(n: Mark) {
    this.sql.prepare('INSERT OR REPLACE INTO marks VALUES(?,?,?)').run(n.book, n.id, str(n))
  }
  removeMark(book: string, id: string) {
    this.sql.prepare('DELETE FROM marks WHERE book=? AND id=?').run(book, id)
  }
  marks(book?: string): Mark[] {
    return (
      book
        ? this.sql.prepare('SELECT data FROM marks WHERE book=?').all(book)
        : this.sql.prepare('SELECT data FROM marks').all()
    )
      .map(parse)
      .sort((a, b) => b.created - a.created)
  }
  defer(question: LaterQuestion) {
    const q = deferredRecord.parse(question)
    this.sql.prepare('INSERT OR REPLACE INTO later VALUES(?,?,?)').run(q.book, q.id, str(q))
  }
  later(): LaterSummary[] {
    return this.sql
      .prepare(
        `
     SELECT l.book,l.id,json_extract(l.data,'$.question') AS question,
       json_extract(l.data,'$.created') AS created,
       json_array_length(l.data,'$.refs') AS count,
       json_extract(l.data,'$.refs[0].title') AS title,
       CASE WHEN json_extract(l.data,'$.refs[0].source') IS NULL
         THEN json_extract(l.data,'$.refs[0].section') ELSE 0 END AS section,
       CASE WHEN json_extract(l.data,'$.refs[0].source') IS NULL
         THEN json_extract(l.data,'$.refs[0].start') ELSE 0 END AS start
     FROM later l JOIN books b ON l.book=b.id WHERE json_extract(b.data,'$.archived')=0
     ORDER BY created DESC,l.rowid DESC`,
      )
      .all() as unknown as LaterSummary[]
  }
  deferred(book: string, id: string): LaterQuestion | null {
    const row = this.sql.prepare('SELECT data FROM later WHERE book=? AND id=?').get(book, id)
    return row ? parse(row) : null
  }
  removeLater(book: string, id: string) {
    this.sql.prepare('DELETE FROM later WHERE book=? AND id=?').run(book, id)
  }
  learning(): Space[] {
    return this.sql
      .prepare('SELECT data FROM learning_spaces ORDER BY rowid DESC')
      .all()
      .map((row) => learningRecord.parse(parse(row)))
  }
  saveLearning(input: Space, revision: number) {
    const s = learningRecord.parse(input)
    if (s.rev !== revision) throw Error('保存版本不一致')
    s.rev++
    const data = str(s)
    const result = revision
      ? this.sql
          .prepare('UPDATE learning_spaces SET data=?,rev=? WHERE id=? AND rev=?')
          .run(data, s.rev, s.id, revision)
      : this.sql
          .prepare('INSERT OR IGNORE INTO learning_spaces(id,rev,data) VALUES(?,?,?)')
          .run(s.id, s.rev, data)
    if (!result.changes) throw Error('学习空间已有新版本，未覆盖原内容，请先导出本次修改。')
    return s.rev
  }
  thread(t: Thread) {
    if (t.book === independent) {
      if (!t.turns.every(isIndependentTurn)) throw new Error('自由对话不能包含书籍材料')
      this.sql.prepare('INSERT OR REPLACE INTO free_threads VALUES(?,?)').run(t.id, str(t))
      return
    }
    this.transaction(() => {
      this.sql.prepare('INSERT OR REPLACE INTO threads VALUES(?,?,?)').run(t.book, t.id, str(t))
      const last = t.turns.at(-1)
      if (last?.laterId && !last.error && last.answer.trim())
        this.removeLater(last.edition ?? t.book, last.laterId)
    })
  }
  dialogues(query: string, limit = 80, offset = 0): Dialogue[] {
    const q = query.trim().slice(0, 180).toLowerCase()
    const rows = this.sql
      .prepare(
        `WITH items(book,id,data,seq) AS (
        SELECT t.book,t.id,t.data,t.rowid FROM threads t JOIN books b ON t.book=b.id WHERE json_extract(b.data,'$.archived')=0
        UNION ALL SELECT ?,id,data,rowid FROM free_threads
      )
      SELECT t.book,t.id,j.key as turn,json_extract(j.value,'$.question') as question,
      json_extract(j.value,'$.answer') as answer,json_extract(j.value,'$.created') as created,
      json_extract(j.value,'$.provider') as provider
      FROM items t JOIN json_each(t.data,'$.turns') j
      WHERE (instr(lower(question),?)>0 OR instr(lower(answer),?)>0)
      ORDER BY created DESC,t.seq DESC,t.book,turn DESC LIMIT ? OFFSET ?`,
      )
      .all(independent, q, q, Math.max(1, Math.min(100, Math.trunc(limit))), Math.max(0, Math.trunc(offset)))
    const excerpt = (s: string) => {
      const i = Math.max(0, s.toLowerCase().indexOf(q) - 56)
      return (i ? '…' : '') + s.slice(i, i + 240) + (i + 240 < s.length ? '…' : '')
    }
    return rows.map(
      (row) =>
        ({
          ...row,
          question: excerpt(String(row.question)),
          answer: excerpt(String(row.answer)),
        }) as Dialogue,
    )
  }
  threads(book: string): Thread[] {
    if (book === independent)
      return this.sql.prepare('SELECT data FROM free_threads ORDER BY rowid DESC').all().map(parse)
    return this.sql.prepare('SELECT data FROM threads WHERE book=? ORDER BY rowid DESC').all(book).map(parse)
  }
  removeThread(book: string, id: string) {
    if (book === independent) {
      this.sql.prepare('DELETE FROM free_threads WHERE id=?').run(id)
      return
    }
    this.sql.prepare('DELETE FROM threads WHERE book=? AND id=?').run(book, id)
  }
  index(book: string, entries: IndexEntry[]) {
    this.transaction(() => {
      const q = this.sql.prepare(
        'INSERT INTO content VALUES(?,?,?,?,?) ON CONFLICT(book,section) DO UPDATE SET title=excluded.title,text=excluded.text,ocr=excluded.ocr WHERE content.ocr=0 OR excluded.ocr=1',
      )
      const fresh = this.sql.prepare('DELETE FROM pdf_refresh WHERE book=? AND section=?')
      for (const e of entries) {
        q.run(book, e.section, e.title, e.text, e.ocr ? 1 : 0)
        fresh.run(book, e.section)
      }
    })
  }
  content(book: string, freshOnly = false): IndexEntry[] {
    const table = freshOnly ? 'content' : 'reading_content'
    const filter = freshOnly
      ? ' AND (ocr=1 OR NOT EXISTS(SELECT 1 FROM pdf_refresh p WHERE p.book=content.book AND p.section=content.section))'
      : ''
    return this.sql
      .prepare('SELECT section,title,text,ocr FROM ' + table + ' WHERE book=?' + filter + ' ORDER BY section')
      .all(book)
      .map((r) => ({ ...r, ocr: !!r.ocr }) as IndexEntry)
  }
  search(query: string): ShelfHit[] {
    return new Queries(this.sql, this.fulltext).search(query)
  }
  excerpts(exclude: string, query: string): Passage[] {
    return new Queries(this.sql, this.fulltext).excerpts(exclude, query)
  }
  guideBooks() {
    return this.sql
      .prepare('SELECT book FROM guides')
      .all()
      .map((row) => String(row.book))
  }
  guide(book: string): Guide | null {
    const row = this.sql
      .prepare(
        'SELECT g.data,p.data AS location FROM guides g LEFT JOIN guide_points p USING(book) WHERE g.book=?',
      )
      .get(book)
    if (!row) return null
    const guide = guideRecord.parse(parse(row))
    if (row.location) {
      const p = guidePosition.parse(JSON.parse(String(row.location)))
      if (
        guide.chapters.some(
          (c) => c.source.id === p.chapter && readableRounds(c)?.some((r) => r.id === p.round),
        )
      )
        guide.position = p
    }
    return guide
  }
  saveGuidePosition(book: string, p: GuidePosition) {
    this.sql
      .prepare('INSERT OR REPLACE INTO guide_points(book,data) VALUES(?,?)')
      .run(book, str(guidePosition.parse(p)))
  }
  saveGuide(g: Guide) {
    this.sql
      .prepare('INSERT OR REPLACE INTO guides(book,data) VALUES(?,?)')
      .run(g.book, str(guideRecord.parse(g)))
  }
  desk(book: string): Desk | null {
    const row = this.sql.prepare('SELECT data FROM desks WHERE book=?').get(book)
    return row ? deskRecord.parse(parse(row)) : null
  }
  saveDesk(book: string, d: Desk) {
    this.sql
      .prepare('INSERT OR REPLACE INTO desks(book,data) VALUES(?,?)')
      .run(book, str(deskRecord.parse(d)))
  }
  study(book: string): Study | null {
    const row = this.sql.prepare('SELECT data FROM studies WHERE book=?').get(book)
    return row ? parse(row) : null
  }
  saveStudy(book: string, state: Study | null) {
    if (!state) {
      this.sql.prepare('DELETE FROM studies WHERE book=?').run(book)
      return
    }
    this.sql.prepare('INSERT OR REPLACE INTO studies(book,data) VALUES(?,?)').run(book, str(state))
  }
  setting(k: string, value: unknown) {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(k)) throw Error('无效设置')
    this.sql.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k, str(value))
  }
  settings(): Record<string, any> {
    return Object.fromEntries(
      this.sql
        .prepare('SELECT k,data FROM settings ORDER BY rowid')
        .all()
        .map((r) => [r.k, parse(r)]),
    )
  }
  tick(id: string, seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 65) return
    this.transaction(() => {
      this.sql
        .prepare(
          'INSERT INTO days VALUES(?,?,?) ON CONFLICT(book,day) DO UPDATE SET seconds=seconds+excluded.seconds',
        )
        .run(id, today(), seconds)
      this.sql
        .prepare(
          "UPDATE books SET data=json_set(data,'$.seconds',json_extract(data,'$.seconds')+?) WHERE id=?",
        )
        .run(seconds, id)
    })
  }
  days(): Day[] {
    return this.sql.prepare('SELECT * FROM days ORDER BY day DESC').all() as Day[]
  }
}
