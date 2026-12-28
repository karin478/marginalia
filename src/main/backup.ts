import { z } from 'zod'
import { guideRecord } from './guide-record'
import { learningRecord } from './learning-record'
import { mergeTree, readTree } from '../core/learning-tree'
import { themeIds, streamBookLimit, bookLimit, independent, isIndependentTurn, levels } from '../core/types'
import {
  id,
  short,
  key,
  long,
  index,
  ratio,
  place,
  passage,
  deferredRecord,
  replyRecord,
  scanEdition,
  deskRecord,
  journalRow,
  journalItem,
} from './records'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { constants, createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, rm, readFile, writeFile, copyFile, unlink, link } from 'node:fs/promises'
import { readPresets } from '../core/inquiry'
import type { Library } from './library'

const mark = passage.extend({
  tags: z.array(z.string().max(40)).max(12).optional(),
  context: passage.optional(),
  learned: z.boolean().optional(),
  related: z.array(passage).max(24).optional(),
  id: key,
  book: id,
  body: long,
  color: z.enum(['green', 'blue', 'rose', 'line', 'gold']),
  kind: z.enum(['highlight', 'note', 'answer', 'bookmark', 'word']),
  created: index,
})
const turn = z.object({
  edition: id.optional(),
  method: z.enum(['ranked', 'complete', 'overview', 'no-match', 'one-match']).optional(),
  onlyTerm: z.string().max(64).optional(),
  reply: replyRecord.optional(),
  laterId: key.optional(),
  provider: z.enum(['codex', 'claude']),
  question: long,
  answer: long,
  created: index,
  refs: z.array(passage).max(24),
  view: place
    .extend({
      end: index,
      format: z.enum(['TXT', 'MD', 'EPUB', 'PDF', 'AZW3', 'MOBI']),
      total: index.min(1),
      progress: ratio,
      page: index.min(1).optional(),
      pages: index.min(1).optional(),
      sourcePage: index.min(1).optional(),
      sourcePageEnd: index.min(1).optional(),
    })
    .optional(),
  scope: z.enum(['screen', 'nearby', 'selection', 'chapter', 'book', 'read', 'notes']).optional(),
  mode: z.enum(['strict', 'explore', 'coach', 'free']).optional(),
  continued: z.boolean().optional(),
  fetched: index.optional(),
  model: short.optional(),
  actualModel: short.optional(),
  effort: z.enum(levels).optional(),
  comparison: z.boolean().optional(),
  web: z.boolean().optional(),
  prompt: long.optional(),
})
const prefs = z
  .object({
    size: z.number().min(12).max(48),
    leading: z.number().min(1).max(3),
    gap: z.number().min(0).max(3),
    width: z.number().min(350).max(1400),
    widthPercent: z.number().int().min(25).max(100),
    font: z.enum(['serif', 'sans', 'kai', 'mono']),
    theme: z.enum(themeIds),
    flow: z.enum(['scroll', 'page']),
    justify: z.boolean(),
    indent: z.boolean(),
    zoom: z.number().min(0.4).max(4),
    continuous: z.boolean(),
    fitPage: z.boolean(),
    pdfText: z.boolean(),
  })
  .partial()
const book = z
  .object({
    id,
    title: short,
    format: z.enum(['TXT', 'MD', 'EPUB', 'PDF', 'AZW3', 'MOBI']),
    author: short,
    size: index.max(streamBookLimit),
    created: index,
    opened: index,
    point: place.extend({
      fraction: ratio,
      progress: ratio,
      stamp: index.optional(),
      shared: z
        .object({
          section: index,
          page: index.positive().optional(),
          fraction: ratio,
          progress: ratio,
          quote: short.optional(),
          before: short.optional(),
          after: short.optional(),
        })
        .optional(),
    }),
    favorite: z.boolean(),
    archived: z.boolean(),
    finished: z.boolean(),
    collection: short,
    current: short,
    seconds: index,
    custom: z.boolean().optional(),
    sample: z.boolean().optional(),
    editionOf: id.optional(),
    scan: scanEdition.optional(),
    prefs: prefs.optional(),
  })
  .refine((b) => b.size <= bookLimit(b.format))
const study = z
  .object({
    book: id,
    question: z.string().max(1200),
    provider: z.enum(['codex', 'claude']),
    model: z.string().max(100),
    effort: z.enum(levels).optional(),
    digest: id,
    next: index.max(100),
    total: index.min(1).max(100),
    hits: z.array(passage).max(400),
    rejected: index,
    range: z.object({
      spans: z
        .array(z.object({ section: index, start: index, end: index }))
        .min(1)
        .max(12)
        .optional(),
      first: index.max(1e7),
      last: index.max(1e7),
      from: index,
      to: index.optional(),
      title: short,
    }),
  })
  .refine((v) => v.next <= v.total && v.range.last >= v.range.first)
const manifest = z.object({
  guides: z.array(guideRecord).default([]),
  learning: z.array(learningRecord).default([]),
  learningTree: z.unknown().default({}).transform(readTree),
  savedQuestions: z
    .array(z.object({ id: key, title: z.string().min(1).max(48), body: z.string().min(1).max(6000) }))
    .max(200)
    .default([]),
  later: z.array(deferredRecord).default([]),
  desks: z.array(z.strictObject({ book: id, state: deskRecord })).default([]),
  studies: z.array(study).default([]),
  journals: z.array(journalRow).default([]),
  journalItems: z.array(z.strictObject({ book: id, item: journalItem })).default([]),
  inquiryPresets: z.array(z.unknown()).max(60).default([]).transform(readPresets),
  missing: z.array(id).default([]),
  version: z.literal(1),
  books: z.array(book).max(40000),
  marks: z.array(mark),
  general: z
    .array(
      z.object({
        book: z.literal(independent),
        id: key,
        title: short,
        created: index,
        turns: z.array(turn.refine(isIndependentTurn)),
      }),
    )
    .default([]),
  threads: z.array(z.object({ book: id, id: key, title: short, created: index, turns: z.array(turn) })),
  ocr: z.array(z.object({ book: id, section: index, title: short, text: long })),
  days: z.array(z.object({ book: id, day: z.string().regex(/^\d{4}-\d\d-\d\d$/), seconds: index })),
})
const limit = 200 * 1024 * 1024
const oversize =
  '备份清单超过 200 MB。清单包括笔记、白板、Agent 版、学习空间与所附材料、对谈及附图和 OCR 文字，原书文件另计。'
async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  return hash.digest('hex')
}
async function check(path: string, folder = false, max = streamBookLimit) {
  const s = await lstat(path)
  if (s.isSymbolicLink() || (folder ? !s.isDirectory() : !s.isFile() || s.size > max))
    throw Error('备份文件无效或含有链接')
}
export async function saveSnapshot(
  db: Library,
  parent: string,
  permitMissing?: (names: string[]) => Promise<boolean>,
) {
  const all = db.list()
  const data = manifest.parse({
    version: 1,
    savedQuestions: db.settings().savedQuestions ?? [],
    guides: db.sql
      .prepare('SELECT book FROM guides')
      .all()
      .map((row) => db.guide(String(row.book))),
    learning: db.learning(),
    learningTree: db.settings().learningTree ?? {},
    books: all,
    desks: db.sql
      .prepare('SELECT book,data FROM desks')
      .all()
      .map((row) => ({ book: row.book, state: JSON.parse(String(row.data)) })),
    studies: db.sql
      .prepare('SELECT book,data FROM studies')
      .all()
      .map((row) => ({ ...JSON.parse(String(row.data)), book: row.book })),
    later: db.sql
      .prepare('SELECT data FROM later')
      .all()
      .map((row) => JSON.parse(String(row.data))),
    journals: db.sql.prepare('SELECT * FROM journals').all(),
    journalItems: db.sql
      .prepare('SELECT book,data FROM journal_items ORDER BY rowid')
      .all()
      .map((r) => ({ book: r.book, item: JSON.parse(String(r.data)) })),
    inquiryPresets: readPresets(db.settings().inquiryPresets),
    marks: db.marks(),
    general: db.threads(independent),
    threads: all.flatMap((b) => db.threads(b.id)),
    days: db.days(),
    ocr: db.sql.prepare('SELECT book,section,title,text FROM content WHERE ocr=1').all(),
  })
  const json = JSON.stringify(data)
  if (Buffer.byteLength(json) > limit) throw Error(oversize)
  const folder = await mkdtemp(join(parent, '页边备份-' + new Date().toISOString().slice(0, 10) + '-'))
  try {
    await mkdir(join(folder, 'Books'), { mode: 0o700 })
    const missing: string[] = []
    for (const b of data.books) {
      const dest = join(folder, 'Books', b.id)
      const src = join(db.books, b.id)
      const st = await lstat(src).catch((e) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (st?.isFile() && st.size === b.size) {
        await copyFile(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        if ((await digest(dest)) === b.id) continue
        await unlink(dest)
      }
      missing.push(b.title)
      data.missing.push(b.id)
    }
    if (missing.length && !(await permitMissing?.(missing)))
      throw Error('备份未完成，缺少或损坏的书籍包括《' + missing.slice(0, 4).join('》《') + '》。')
    // A manifest is a completion marker, written only after verified copies.
    const final = missing.length ? JSON.stringify(data) : json
    if (Buffer.byteLength(final) > limit) throw Error(oversize)
    await writeFile(join(folder, 'pages.json'), final, { flag: 'wx', mode: 0o600 })
    return folder
  } catch (e) {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
    throw e
  }
}
export async function mergeSnapshot(db: Library, folder: string) {
  await check(folder, true)
  await check(join(folder, 'Books'), true)
  const file = join(folder, 'pages.json')
  await check(file, false, limit)
  const result = manifest.safeParse(JSON.parse(await readFile(file, 'utf8')))
  if (!result.success) throw Error('这份备份的格式不正确或来自更高版本。')
  const data = result.data
  if (new Set(data.learning.map((s) => s.id)).size !== data.learning.length)
    throw Error('备份中有重复的学习空间。')
  const ids = new Set(data.books.map((b) => b.id))
  const formats = new Map(data.books.map((b) => [b.id, b.format]))
  if (
    data.books.some(
      (b) => b.editionOf && (b.scan || b.format !== 'EPUB' || formats.get(b.editionOf) !== 'PDF'),
    )
  )
    throw Error('备份中的阅读版本关系无效。')
  const invalid = [
    ...data.journals,
    ...data.journalItems,
    ...data.later,
    ...data.marks,
    ...data.threads,
    ...data.guides,
    ...data.desks,
    ...data.studies,
    ...data.days,
    ...data.ocr,
  ].some((item) => !ids.has(item.book))
  const missing = new Set(data.missing)
  if (invalid || data.missing.some((id) => !ids.has(id)) || ids.size !== data.books.length)
    throw Error('备份的书籍索引不完整。')
  const tmp = new Map<string, string>()
  try {
    for (const b of data.books) {
      if (missing.has(b.id)) continue
      const src = join(folder, 'Books', b.id)
      await check(src)
      const dest = join(db.books, '.restore-' + randomUUID())
      tmp.set(b.id, dest)
      await copyFile(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      if ((await lstat(dest)).size !== b.size || (await digest(dest)) !== b.id)
        throw Error('书籍内容校验失败，没有导入这份备份。')
    }
    for (const [hash, path] of tmp) {
      const target = join(db.books, hash)
      try {
        await link(path, target)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        await check(target)
        if ((await digest(target)) !== hash) throw Error('本地副本校验失败，请先保留两份数据。')
      }
    }
    return db.transaction(() => {
      let books = 0,
        notes = 0,
        threads = 0
      if (data.savedQuestions.length) {
        const forms: typeof data.savedQuestions = db.settings().savedQuestions ?? []
        for (const q of data.savedQuestions)
          if (!forms.some((f) => f.id === q.id || f.title === q.title)) forms.push(q)
        if (forms.length > 200) throw Error('合并后常用问法超过 200 条，未写入书库。')
        db.setting('savedQuestions', forms)
      }
      const insertBook = db.sql.prepare('INSERT OR IGNORE INTO books(id,data) VALUES(?,?)')
      for (const b of data.books)
        books += Number(
          insertBook.run(
            b.id,
            JSON.stringify({
              ...b,
              indexed: 0,
              count: 0,
              problem: missing.has(b.id) ? '备份缺少原文件，请重新导入同一本书，笔记与对谈已保留。' : '',
            }),
          ).changes,
        )
      const insertJournal = db.sql.prepare('INSERT OR IGNORE INTO journals VALUES(?,?,?,?)')
      for (const row of data.journals)
        notes += Number(insertJournal.run(row.book, row.body, row.drawing, row.modified).changes)
      const insertPage = db.sql.prepare('INSERT OR IGNORE INTO journal_items VALUES(?,?,?)')
      for (const { book, item } of data.journalItems)
        notes += Number(insertPage.run(book, item.id, JSON.stringify(item)).changes)
      if (data.inquiryPresets.length) {
        const presets = readPresets(db.settings().inquiryPresets)
        for (const p of data.inquiryPresets) if (!presets.some((x) => x.name === p.name)) presets.push(p)
        if (presets.length > 60) throw Error('合并后的查询模板超过 60 个，未写入书库。')
        db.setting('inquiryPresets', presets)
      }
      const insertMark = db.sql.prepare('INSERT OR IGNORE INTO marks VALUES(?,?,?)')
      for (const n of data.marks) notes += Number(insertMark.run(n.book, n.id, JSON.stringify(n)).changes)
      const insertSpace = db.sql.prepare('INSERT OR IGNORE INTO learning_spaces VALUES(?,?,?)')
      // Library.learning lists newest rows first. Reinsert oldest first so that
      // spaces with the same modified timestamp retain their original order.
      for (const s of data.learning.toReversed()) {
        const copy = { ...s, rev: Math.max(1, s.rev) }
        threads += Number(insertSpace.run(s.id, copy.rev, JSON.stringify(copy)).changes) * s.nodes.length
      }
      if (data.learningTree.folders.length)
        db.setting('learningTree', mergeTree(readTree(db.settings().learningTree), data.learningTree))
      const insertFree = db.sql.prepare('INSERT OR IGNORE INTO free_threads VALUES(?,?)')
      for (const t of data.general) threads += Number(insertFree.run(t.id, JSON.stringify(t)).changes)
      const insertThread = db.sql.prepare('INSERT OR IGNORE INTO threads VALUES(?,?,?)')
      for (const t of data.threads)
        threads += Number(insertThread.run(t.book, t.id, JSON.stringify(t)).changes)
      const insertLater = db.sql.prepare(`INSERT OR IGNORE INTO later(book,id,data) SELECT ?,?,?
        WHERE NOT EXISTS(SELECT 1 FROM threads t JOIN json_each(t.data,'$.turns') j
        WHERE t.book=? AND json_extract(j.value,'$.laterId')=?)`)
      for (const q of data.later) insertLater.run(q.book, q.id, JSON.stringify(q), q.book, q.id)
      const insertGuide = db.sql.prepare('INSERT OR IGNORE INTO guides(book,data) VALUES(?,?)')
      for (const row of data.guides) insertGuide.run(row.book, JSON.stringify(row))
      const insertDesk = db.sql.prepare('INSERT OR IGNORE INTO desks(book,data) VALUES(?,?)')
      for (const row of data.desks) insertDesk.run(row.book, JSON.stringify(row.state))
      const insertStudy = db.sql.prepare('INSERT OR IGNORE INTO studies(book,data) VALUES(?,?)')
      for (const { book, ...task } of data.studies) insertStudy.run(book, JSON.stringify(task))
      const insertOCR = db.sql.prepare(
        "INSERT INTO content VALUES(?,?,?,?,1) ON CONFLICT(book,section) DO UPDATE SET text=excluded.text,ocr=1 WHERE content.text='' AND content.ocr=0",
      )
      for (const r of data.ocr) insertOCR.run(r.book, r.section, r.title, r.text)
      const insertDay = db.sql.prepare(
        'INSERT INTO days VALUES(?,?,?) ON CONFLICT(book,day) DO UPDATE SET seconds=max(days.seconds,excluded.seconds)',
      )
      for (const d of data.days) insertDay.run(d.book, d.day, d.seconds)
      db.sql.exec(
        "UPDATE books SET data=json_set(data,'$.seconds',coalesce((SELECT sum(seconds) FROM days WHERE book=books.id),0))",
      )
      return { books, notes, threads }
    })
  } finally {
    for (const path of tmp.values()) await unlink(path).catch(() => {})
  }
}
