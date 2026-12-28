import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { join } from 'node:path'
import { Library, formatOf } from '../src/main/library'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const fixture = () => {
  const root = fixtures.make('marginalia-test-')
  const path = join(root, '海边.PdF')
  writeFileSync(path, '%PDF-1.6\n原文')
  return { root, path, db: new Library(join(root, 'data')) }
}
test('normalize Kindle spelling, reject unrelated or disguised files, private copy by content', async () => {
  assert.equal(formatOf('a.awz3'), 'AZW3')
  assert.equal(formatOf('a.azw3'), 'AZW3')
  assert.equal(formatOf('a.moBi'), 'MOBI')
  assert.throws(() => formatOf('a.pdf.js'))
  const { db, path, root } = fixture()
  const book = await db.ingest(path)
  assert.equal(book.format, 'PDF')
  const path2 = join(root, 'different.pdf')
  writeFileSync(path2, readFileSync(path))
  assert.equal((await db.ingest(path2)).id, book.id)
  assert.equal(db.list().length, 1)
  writeFileSync(path, 'invalid')
  assert.match((await db.bytes(book.id)).toString(), /原文/)
  await assert.rejects(db.ingest(path))
  await assert.rejects(db.bytes('../bad'))
  db.close()
})
test('reopening restores position, unique notes, threads, own metadata, search cache and reading history', async () => {
  const { db, path, root } = fixture()
  const { id } = await db.ingest(path)
  const point = { section: 2, start: 17, fraction: 0.48, progress: 0.44 }
  db.change(id, { title: '灯影', author: '林', favorite: true, collection: '散文', point, opened: 20 })
  const mark = {
    id: 'n',
    book: id,
    title: '海',
    text: '这里',
    section: 2,
    start: 17,
    end: 19,
    body: '问题',
    kind: 'note' as const,
    color: 'green' as const,
    created: 44,
  }
  db.mark(mark)
  db.mark({ ...mark, body: '原话' })
  db.thread({
    id: 't',
    book: id,
    title: '讨论',
    created: 20,
    turns: [{ question: '灯塔？', answer: '守望者 [1]', provider: 'codex', refs: [mark], created: 21 }],
  })
  db.index(id, [{ section: 2, text: '这里是灯塔。', title: '海' }])
  db.tick(id, 12)
  db.setting('prefs', { font: 22 })
  db.close()
  const reopened = new Library(join(root, 'data'))
  const b = reopened.list()[0]
  assert.equal(b.title, '灯影')
  assert.deepEqual(b.point, point)
  assert.equal(reopened.marks(id).length, 1)
  assert.equal(reopened.marks(id)[0].body, '原话')
  assert.equal(reopened.threads(id)[0].turns[0].refs[0].start, 17)
  assert.equal(reopened.search('灯塔')[0].start, 3)
  assert.equal(reopened.days()[0].seconds, 12)
  assert.equal(reopened.settings().prefs.font, 22)
  reopened.change(id, { archived: true })
  assert.equal(reopened.search('灯塔').length, 0)
  assert.ok(existsSync(path))
  assert.equal((await reopened.ingest(path)).archived, false)
  assert.equal(reopened.marks(id).length, 1)
  reopened.removeMark(id, 'n')
  assert.deepEqual(reopened.marks(id), [])
  reopened.close()
})
test('a mark or thread cannot be reassigned or deleted by another book', async () => {
  const { db, path, root } = fixture()
  const a = await db.ingest(path)
  const second = join(root, 'b.pdf')
  writeFileSync(second, '%PDF-1.6\n第二本')
  const b = await db.ingest(second)
  const mark = {
    id: 'x',
    book: a.id,
    title: '海',
    text: '海',
    section: 0,
    start: 0,
    end: 1,
    body: '',
    kind: 'highlight' as const,
    color: 'gold' as const,
    created: 1,
  }
  db.mark(mark)
  db.removeMark(b.id, 'x')
  assert.equal(db.marks(a.id).length, 1)
  assert.deepEqual(db.marks(b.id), [])
  db.change(a.id, { id: b.id, format: 'EPUB', path: '/tmp/bad' } as any)
  assert.equal(db.list().find((x) => x.id === a.id)?.format, 'PDF')
  db.close()
})
test('cross-book search excludes archived and current books, emits precise selectable content and usable source IDs', async () => {
  const { db, root, path } = fixture()
  const a = await db.ingest(path)
  const second = join(root, 'b.txt')
  const text = '🌊潮水。'.repeat(180) + '旧灯塔还在。' + '海岸。'.repeat(180)
  writeFileSync(second, text)
  const b = await db.ingest(second)
  db.index(a.id, [{ section: 0, text: '旧灯塔', title: '第一本' }])
  db.index(b.id, [{ section: 0, text, title: '灯塔' }])
  const refs = db.excerpts(a.id, '旧灯塔')
  assert.equal(refs.length, 1)
  const r = refs[0]
  assert.equal(r.source, b.id)
  assert.equal(r.sourceTitle, 'b')
  assert.ok(r.text.includes('旧灯塔还在。'))
  assert.equal(text.slice(r.start, r.end), r.text)
  assert.ok(r.text.length < 700)
  db.change(b.id, { archived: true })
  assert.equal(db.excerpts(a.id, '旧灯塔').length, 0)
  db.close()
})
test('page reads are bounded and cannot address other files, stale copies, or unsupported formats', async () => {
  const { root, path, db } = fixture()
  const bytes = Buffer.concat([readFileSync(path), Buffer.alloc(3 * 1024 * 1024, 70)])
  writeFileSync(path, bytes)
  const { id } = await db.ingest(path)
  const part = await db.pdfRange(id, 4, 13)
  assert.deepEqual(part, bytes.subarray(4, 13))
  assert.deepEqual(await db.pdfRange(id, bytes.length - 1, bytes.length), bytes.subarray(-1))
  for (const [start, end] of [
    [-1, 4],
    [0, 0],
    [0, 2.1],
    [4, 1],
    [0, bytes.length],
    [bytes.length, bytes.length + 1],
    [NaN, 4],
  ]) {
    await assert.rejects(db.pdfRange(id, start, end))
  }
  await assert.rejects(db.pdfRange('../file', 0, 7))
  const txt = join(root, 'original.txt')
  writeFileSync(txt, 'test text')
  const other = await db.ingest(txt)
  await assert.rejects(db.pdfRange(other.id, 0, 2))
  writeFileSync(join(db.books, id), 'too short')
  await assert.rejects(db.pdfRange(id, 0, 5))
  db.close()
})
test('dialogue history matches questions and answers only, excludes archived books, pages by newest turn', async () => {
  const { db, path } = fixture()
  const { id } = await db.ingest(path)
  const turn = {
    question: '在哪？',
    answer: '旧桥下 [1]',
    created: 12,
    provider: 'codex' as const,
    refs: [],
    prompt: 'hidden material',
  }
  db.thread({
    id: 't1',
    book: id,
    title: '开头',
    created: 1,
    turns: [turn, { ...turn, question: '走哪条路？', answer: '延伸的栈道 [1]', created: 42 }],
  })
  db.thread({ id: 't2', book: id, title: '名字', created: 14, turns: [{ ...turn, created: 24 }] })
  assert.equal(db.dialogues('旧桥').length, 2)
  assert.equal(db.dialogues('hidden').length, 0)
  assert.equal(db.dialogues('栈道')[0].turn, 1)
  assert.equal(db.dialogues('哪条路')[0].id, 't1')
  assert.equal(db.dialogues('', 1, 1)[0].id, 't2')
  assert.ok(!JSON.stringify(db.dialogues('')).includes('hidden material'))
  db.change(id, { archived: true })
  assert.deepEqual(db.dialogues('旧桥'), [])
  db.close()
})
test('each book keeps one resumable reading task separate from permanent settings and conversations', async () => {
  const { db, path, root } = fixture()
  const { id } = await db.ingest(path)
  assert.equal(db.study(id), null)
  const job = {
    question: '水位怎么测？',
    range: { first: 0, last: 1, from: 0, title: '全书' },
    provider: 'codex' as const,
    model: '',
    digest: 'V1',
    next: 1,
    total: 2,
    hits: [],
    rejected: 0,
  }
  db.saveStudy(id, job)
  db.close()
  const reopened = new Library(join(root, 'data'))
  assert.deepEqual(reopened.study(id), job)
  assert.equal(JSON.stringify(reopened.settings()).includes('水位'), false)
  reopened.saveStudy(id, null)
  assert.equal(reopened.study(id), null)
  reopened.close()
})
test('shelf search returns exact UTF-16 passages with context, multiple matches, punctuation and updates', async () => {
  const { db, path, root } = fixture()
  const b = await db.ingest(path)
  const phrase = '🌊很远的旧灯塔。另一个旧灯塔也在这里。100%_yes。C++ or "book"'
  db.index(b.id, [{ section: 0, title: '序', text: phrase }])
  const hits = db.search('旧灯塔')
  assert.equal(hits.length, 2)
  assert.equal(hits[1].start, phrase.lastIndexOf('旧灯塔'))
  assert.equal(hits[1].text, '旧灯塔')
  assert.ok(hits[1].preview?.includes('另一个'))
  assert.equal(db.search('灯塔').length, 2)
  assert.equal(db.search('100%_yes').length, 1)
  assert.equal(db.search('C++ or "book"')[0]?.text, 'C++ or "book"')
  assert.equal(db.search('oR "Book"')[0]?.text, 'or "book"')
  assert.equal(db.excerpts('external', '旧灯塔').length, 1)
  db.index(b.id, [{ section: 0, title: '新', text: '进入新港口', ocr: true }])
  assert.equal(db.search('旧灯塔').length, 0)
  assert.equal(db.search('新港口')[0]?.ocr, true)
  db.close()
  const reopened = new Library(join(root, 'data'))
  assert.equal(reopened.search('新港口').length, 1)
  assert.equal(reopened.search('旧灯塔').length, 0)
  reopened.close()
})
test('background catalog metadata preserves simultaneous custom edits without resending the whole library', async () => {
  const { db, path } = fixture()
  const b = await db.ingest(path)
  db.change(b.id, { title: '我写的标题', custom: true })
  const indexed = db.describe(b.id, {
    title: '自动读取的标题',
    author: '推测作者',
    count: 7,
    problem: '',
    cover: '',
  })
  assert.equal(indexed.title, '我写的标题')
  assert.equal(indexed.author, '')
  assert.equal(indexed.count, 7)
  db.close()
})
test('existing libraries gain a trigram index without re-import, metadata and text stay intact', async () => {
  const { db, path, root } = fixture()
  const book = await db.ingest(path)
  db.index(book.id, [{ section: 0, title: '沿岸', text: '旧城里只剩一个邮筒。' }])
  db.close()
  // Recreate the earlier two-table search input in an additional temporary directory.
  const { DatabaseSync } = await import('node:sqlite')
  const legacy = join(root, 'legacy')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(legacy)
  const sql = new DatabaseSync(join(legacy, 'Library.sqlite'))
  sql.prepare('ATTACH DATABASE ? AS original').run(join(root, 'data', 'Library.sqlite'))
  sql.exec(
    'CREATE TABLE books AS SELECT * FROM original.books; CREATE TABLE content AS SELECT * FROM original.content; PRAGMA user_version=1',
  )
  sql.close()
  const upgraded = new Library(legacy)
  assert.equal(upgraded.search('一个邮筒').length, 1)
  assert.ok(upgraded.sql.prepare("SELECT name FROM sqlite_master WHERE name='library_trigrams'").get())
  assert.equal(upgraded.content(book.id)[0].text, '旧城里只剩一个邮筒。')
  upgraded.close()
})
test('folder import is bounded and restricts discovery to chosen books, never links, hidden files or personal text', async () => {
  const { scanFolder } = await import('../src/main/folders')
  const { mkdirSync, symlinkSync } = await import('node:fs')
  const { db, root } = fixture()
  const folder = join(root, 'choose')
  mkdirSync(join(folder, '小说'), { recursive: true })
  mkdirSync(join(folder, 'private.app'))
  for (const f of [
    'A.epub',
    '小说/B.AWZ3',
    '小说/c.mobi',
    'd.pdf',
    '.hidden.pdf',
    'log.txt',
    '日记.md',
    'private.app/content.pdf',
  ])
    writeFileSync(join(folder, f), 'unopened')
  symlinkSync(root, join(folder, 'cycle'))
  symlinkSync(join(root, '海边.PdF'), join(folder, 'link.pdf'))
  const found = await scanFolder(folder)
  assert.deepEqual(
    found.paths.sort(),
    ['A.epub', 'd.pdf', '小说/B.AWZ3', '小说/c.mobi'].map((s) => join(folder, s)).sort(),
  )
  assert.equal(found.size, 32)
  await assert.rejects(scanFolder(folder, 2), /过多|超过/)
  db.close()
})
test('bulk change is atomic, ignores duplicates, cannot change file or title, restores archived groups', async () => {
  const { root, path, db } = fixture()
  const b = await db.ingest(path)
  const f = join(root, 'a.txt')
  writeFileSync(f, 'other')
  const second = await db.ingest(f)
  assert.throws(() => db.organize([b.id, 'unknown'], { favorite: true }))
  assert.equal(db.get(b.id).favorite, false)
  assert.equal(
    db.organize([b.id, b.id, second.id], { collection: '港口', favorite: true, title: '不允许' } as any),
    2,
  )
  assert.equal(db.get(b.id).title, b.title)
  assert.equal(db.get(second.id).collection, '港口')
  db.organize([b.id, second.id], { archived: true })
  assert.equal(db.get(b.id).archived, true)
  db.organize([b.id, second.id], { archived: false, finished: true })
  assert.equal(db.get(second.id).collection, '港口')
  assert.equal(db.get(second.id).finished, true)
  db.close()
})
test('only book archive formats may use the record reader and every request stays inside the matching copy', async () => {
  const { root, path, db } = fixture()
  const epub = join(root, 'sample.epub')
  const data = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(2_000_000, 31)])
  writeFileSync(epub, data)
  const { id } = await db.ingest(epub)
  assert.deepEqual(await db.ebookRange(id, 13, 670), data.subarray(13, 670))
  await assert.rejects(db.ebookRange((await db.ingest(path)).id, 0, 5))
  await assert.rejects(db.ebookRange(id, 0, 1_900_000))
  await assert.rejects(db.ebookRange(id, data.length - 2, data.length + 1))
  await assert.rejects(db.ebookRange('../etc', 0, 2))
  writeFileSync(join(db.books, id), 'short')
  await assert.rejects(db.ebookRange(id, 0, 1))
  db.close()
})
test('shelf results and progress updates return local thumbnail URLs only, even for large covers', async () => {
  const { path, db } = fixture()
  const { id } = await db.ingest(path)
  const media = Buffer.alloc(220_000, 77)
  const data = 'data:image/jpeg;base64,' + media.toString('base64')
  const url = 'margin://app/covers/' + id
  const first = db.describe(id, { title: '海岸', cover: data, count: 1 })
  assert.ok(first.cover.length < 120, 'base64 should never travel back with book metadata')
  assert.equal(first.cover, url)
  assert.equal(db.get(id).cover, url)
  assert.equal(db.list()[0].cover, url)
  assert.equal(db.change(id, { opened: 120 }).cover, url)
  assert.equal(db.describe(id, { cover: url, count: 1 }).cover, url)
  assert.deepEqual(db.thumbnail(id), { type: 'image/jpeg', data: media })
  assert.equal(db.thumbnail('../bad'), null)
  assert.equal(db.thumbnail('f'.repeat(64)), null)
  assert.equal(db.change(id, { cover: 'https://example.org/sample.jpg' }).cover, url)
  assert.ok(JSON.stringify(db.list()).length < 1200)
  db.close()
})
test('questions for later stay offline, preserve exact refs, and leave the queue only after a committed answer', async () => {
  const { db, path, root } = fixture()
  const book = (await db.ingest(path)).id
  const first = {
    book,
    id: 'first',
    created: 99,
    question: '灯塔旁边有什么？',
    refs: [{ section: 2, title: '第三页', text: '潮汐', start: 3, end: 5 }],
  }
  const second = { ...first, id: 'second', question: '风向？', created: 120 }
  db.defer(first)
  db.defer(second)
  db.defer(second)
  assert.equal(db.threads(book).length, 0)
  const list = db.later()
  assert.equal(list.length, 2)
  assert.equal(list[0].id, 'second')
  assert.equal(list[1].section, 2)
  assert.equal(list[1].start, 3)
  assert.equal(list[1].count, 1)
  assert.ok(!('refs' in list[1]))
  assert.throws(() => db.defer({ ...first, id: 'invalid', refs: [] }))
  assert.throws(() => db.defer({ ...first, id: 'bad', question: ' ' }))
  db.change(book, { archived: true })
  assert.equal(db.later().length, 0)
  db.change(book, { archived: false })
  db.close()
  const copy = new Library(join(root, 'data'))
  assert.deepEqual(copy.deferred(book, first.id), first)
  copy.sql.exec(
    "CREATE TEMP TRIGGER test_block BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT,'blocked'); END",
  )
  const saved = {
    book,
    id: 'thread',
    title: first.question,
    created: 101,
    turns: [
      {
        provider: 'codex' as const,
        created: 101,
        question: first.question,
        answer: '一座桥 [1]',
        refs: first.refs,
        laterId: 'first',
      },
    ],
  }
  assert.throws(() => copy.thread(saved))
  assert.equal(copy.later().length, 2)
  copy.sql.exec('DROP TRIGGER test_block')
  copy.thread(saved)
  assert.equal(copy.later().length, 1)
  assert.equal(copy.deferred(book, 'first'), null)
  copy.removeLater('b'.repeat(64), 'second')
  assert.equal(copy.later().length, 1)
  copy.removeLater(book, 'second')
  assert.equal(copy.later().length, 0)
  copy.close()
})

test('whole text reads reject changed and linked library copies like paged reads do', async () => {
  const { db, root } = fixture()
  const { renameSync, symlinkSync } = await import('node:fs')
  const src = join(root, '稍后读.txt')
  writeFileSync(src, '测试例句。')
  const b = await db.ingest(src)
  const local = join(db.books, b.id)
  writeFileSync(local, '更长的文件内容。')
  await assert.rejects(db.bytes(b.id))
  renameSync(local, local + '.old')
  symlinkSync(src, local)
  await assert.rejects(db.bytes(b.id))
  db.close()
})

test('shelf search uses an independent read-only connection, handles two Han characters, filters archived and source books', async () => {
  const { ShelfSearch } = await import('../src/main/search')
  const { db, path } = fixture()
  const { id } = await db.ingest(path)
  db.index(id, [{ section: 0, title: '一', text: '早晨雾气散去，灯塔下的邮筒亮着灯。' }])
  const search = new ShelfSearch(db.root)
  try {
    assert.deepEqual(await search.search('灯塔'), db.search('灯塔'))
    assert.deepEqual(await search.search('晨'), db.search('晨'))
    assert.deepEqual(await search.excerpts('', '雾气散去'), db.excerpts('', '雾气散去'))
    assert.deepEqual(await search.excerpts(id, '灯'), [])
    db.change(id, { archived: true })
    assert.deepEqual(await search.search('灯塔'), [])
    db.change(id, { archived: false })
    const list = await Promise.all(
      Array.from({ length: 15 }, (_, i) => search.search(i === 14 ? '灯塔' : '海岸')),
    )
    assert.equal(list.at(-1)?.length, 1)
  } finally {
    search.close()
    db.close()
  }
})

test('restart reclaims only stale private staging files, preserving recent, named and linked files', async () => {
  const { db } = fixture()
  const { utimesSync, symlinkSync, lstatSync } = await import('node:fs')
  const marker = '4da12db0-7994-42d7-ad09-0adf9e221083'
  const stage = join(db.books, '.import-' + marker)
  const restored = join(db.books, '.restore-' + marker)
  const untouched = join(db.books, '.import-mine')
  const recent = join(db.books, '.import-' + marker.replace('4da', '9da'))
  const link = join(db.books, '.restore-' + marker.replace('4da', '8da'))
  for (const name of [stage, restored, untouched, recent]) {
    writeFileSync(name, 'demo', { mode: 0o600 })
    if (name !== recent) utimesSync(name, 100, 100)
  }
  symlinkSync(untouched, link)
  db.close()
  const restarted = new Library(db.root)
  assert.equal(existsSync(stage), false)
  assert.equal(existsSync(restored), false)
  assert.ok(existsSync(recent) && lstatSync(link).isSymbolicLink() && existsSync(untouched))
  restarted.close()
})

test('older PDF text stays searchable while stale native rows are re-extracted, preserving OCR and marks', async () => {
  const { db, path, root } = fixture()
  const { id } = await db.ingest(path)
  db.change(id, { count: 2, indexed: 2 })
  db.index(id, [
    { section: 0, title: '一', text: 'redship' },
    { section: 1, title: '二', text: 'OCR 保留', ocr: true },
  ])
  db.sql.exec('PRAGMA user_version=2')
  db.close()
  const upgraded = new Library(join(root, 'data'))
  assert.equal(upgraded.get(id).indexed, 0)
  assert.equal(upgraded.search('redship').length, 1)
  assert.deepEqual(
    upgraded.content(id, true).map((x) => x.text),
    ['OCR 保留'],
  )
  upgraded.index(id, [
    { section: 0, title: '一', text: 'red ship' },
    { section: 1, title: '二', text: '不得覆盖' },
  ])
  upgraded.change(id, { indexed: 2 })
  assert.deepEqual(
    upgraded.content(id, true).map((x) => x.text),
    ['red ship', 'OCR 保留'],
  )
  upgraded.close()
  const again = new Library(join(root, 'data'))
  assert.equal(again.get(id).indexed, 2)
  assert.equal(again.search('red ship').length, 1)
  again.close()
})
