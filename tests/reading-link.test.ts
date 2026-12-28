import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync, writeFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { ReadingLink } from '../src/main/reading-link'
import { parseReaderUrl } from '../src/core/links'

const folders = new FixtureFolders()
afterEach(() => folders.clean())
const cli = resolve('skills/connect-to-book-app/scripts/current.mjs')
async function fixture(t: { after: (fn: () => void) => void }) {
  const home = folders.make('reading-link-')
  const root = join(home, 'Library/Application Support/Marginalia')
  mkdirSync(root, { recursive: true })
  const db = new Library(root)
  const add = async (label: string) => {
    const path = join(home, label + '.txt')
    writeFileSync(path, label)
    const b = await db.ingest(path)
    db.index(b.id, [
      { section: 0, title: '第一章', text: '船从山下启航。' },
      { section: 1, title: '第十二章', text: label + '的灯照亮了小岛。' },
    ])
    return db.change(b.id, { count: 2, indexed: 2 })
  }
  const a = await add('春雨'),
    b = await add('蓝港')
  const base = join(root, '桌面讨论')
  const file = join(base, '当前阅读.json')
  const link = new ReadingLink(db)
  t.after(() => {
    link.clear()
    db.close()
  })
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const ask = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8',
      }),
    )
  const at = (book: string, section = 1) => ({
    book,
    kind: 'source' as const,
    mode: 'strict' as const,
    selection: true,
    ranges: [{ section, start: 2, end: 5 }],
  })
  return { link, read, ask, at, db, base, file, home, a, b }
}
test('live reader resolves only the active book, selection and nearby source without a sidebar', async (t) => {
  const { link, read, at, db, a, file } = await fixture(t)
  db.setting('secret', '此处不可见')
  db.thread({ id: 'private', book: a.id, title: '我的私人问答', turns: [], created: 0 })
  await link.update(at(a.id))
  const result = read()
  assert.equal(result.status, 'reading')
  assert.equal(result.mode, 'strict')
  assert.equal(result.book.id, a.id)
  assert.equal(result.book.title, '春雨')
  assert.ok(result.folder.endsWith(' · ' + a.id.slice(0, 20)))
  assert.equal(result.focus, 'selection')
  assert.equal(result.passages[0].section, 2)
  assert.equal(result.passages[0].title, '第十二章')
  assert.equal(result.passages[0].text, '的灯照')
  assert.equal(result.passages[0].after, '亮了小岛。')
  assert.deepEqual(parseReaderUrl(result.passages[0].url), { book: a.id, section: 1, start: 2, end: 5 })
  assert.doesNotMatch(JSON.stringify(result), /此处不可见|私人问答|蓝港/)
  assert.equal(statSync(file).mode & 0o077, 0)
  assert.equal(result.sourceFile, undefined)
  writeFileSync(join(result.folder, '正文.txt'), '全书', { mode: 0o400 })
  await link.sourceReady(a.id, result.folder)
  assert.equal(read().sourceFile, join(result.folder, '正文.txt'))
})
test('newest navigation wins even when late exports finish, closing never republishes a book', async (t) => {
  const { link, read, at, a, b } = await fixture(t)
  await Promise.all([
    link.update(at(a.id)),
    link.update(at(b.id)),
    link.update({ ...at(b.id, 0), mode: 'explore' }),
  ])
  await link.sourceReady(a.id, '/old')
  assert.equal(read().book.id, b.id)
  assert.equal(read().passages[0].section, 1)
  assert.equal(read().mode, 'explore')
  const late = link.update(at(a.id))
  link.clear()
  await late
  await link.sourceReady(b.id, '/late')
  assert.equal(read().status, 'idle')
  assert.doesNotMatch(JSON.stringify(read()), /春雨|蓝港|灯照|folder|passages/)
})
test('guide text is separate from cited original, missing scans never reuse another page', async (t) => {
  const { link, read, at, a, db } = await fixture(t)
  await link.update({
    book: a.id,
    kind: 'guide',
    mode: 'strict',
    guide: {
      chapter: 'ch1',
      chapterTitle: '第十二章',
      chapterIndex: 11,
      round: 'r1',
      roundTitle: '潮水',
      roundIndex: 0,
      file: '12 第十二章.md',
      offset: 0.25,
      text: '讲解的比喻',
      refs: at(a.id).ranges,
    },
  })
  assert.equal(read().kind, 'guide')
  assert.equal(read().guide.text, '讲解的比喻')
  assert.equal(read().passages[0].text, '的灯照')
  db.index(a.id, [{ section: 1, title: '扫描页', ocr: true, text: '' }])
  await link.update(at(a.id))
  assert.equal(read().passages[0].text, '')
  assert.equal(read().passages[0].ocr, true)
  assert.doesNotMatch(JSON.stringify(read()), /讲解的比喻|灯照/)
})
test('rejects invalid IPC, archived books and unsafe targets', async (t) => {
  const { link, db, at, a, base, file, home } = await fixture(t)
  await assert.rejects(link.update({ ...at(a.id), ranges: [{ section: 0, start: 3, end: 1 }] }))
  await assert.rejects(link.update({ ...at(a.id), folder: '/tmp' } as any))
  mkdirSync(base, { mode: 0o700, recursive: true })
  const target = join(home, 'private')
  writeFileSync(target, '保留')
  symlinkSync(target, file)
  await assert.rejects(link.update(at(a.id, 42)), /无效的阅读位置/)
  await assert.rejects(link.update(at(a.id)))
  assert.equal(readFileSync(target, 'utf8'), '保留')
  assert.ok(existsSync(file))
  db.change(a.id, { archived: true })
  await assert.rejects(link.update(at(a.id)))
})
test('skill re-reads on every question and refuses an absent, stopped, stale or tampered reader', async (t) => {
  const { link, ask, at, a, b, read, file } = await fixture(t)
  assert.notEqual(ask().status, 'reading')
  await link.update(at(a.id, 0))
  assert.equal(ask().book.title, '春雨')
  await link.update(at(b.id))
  assert.equal(ask().passages[0].title, '第十二章')
  assert.equal(ask().book.title, '蓝港')
  link.clear()
  assert.equal(ask().status, 'idle')
  await link.update(at(b.id))
  const result = read()
  writeFileSync(file, JSON.stringify({ ...result, pid: 2147483647 }))
  assert.notEqual(ask().status, 'reading')
  writeFileSync(file, JSON.stringify({ ...result, folder: '/etc' }))
  assert.notEqual(ask().status, 'reading')
})

test('skill searches only the active exported book, respects literal input and refuses changed folders', async (t) => {
  const { link, ask, at, a, b, read } = await fixture(t)
  await link.update(at(a.id, 0))
  const { folder } = read()
  writeFileSync(
    join(folder, '正文.txt'),
    '【第 1 节】 第一章\n春雨到了。\n\n【第 2 节】 第十二章\n第二道光[1]。',
    { mode: 0o400 },
  )
  await link.sourceReady(a.id, folder)
  assert.equal(ask('--find', '[1]').matches[0].section, 2)
  assert.match(ask('--find', '[1]').matches[0].text, /第二道光/)
  assert.equal(ask('--find', '.*').matches.length, 0)
  await link.update(at(b.id))
  assert.doesNotMatch(JSON.stringify(ask('--find', '[1]')), /第二道光/)
})
test('a long pause on one page keeps a live position, the shelf cancels renewal', async (t) => {
  const { link, at, a, read, file, ask } = await fixture(t)
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  await link.update(at(a.id))
  const first = read()
  t.mock.timers.tick(60001)
  assert.ok(read().updatedAt > first.updatedAt)
  link.clear()
  const idle = read()
  t.mock.timers.tick(125000)
  assert.deepEqual(read(), idle)
  writeFileSync(file, JSON.stringify({ ...first, updatedAt: '2025-01-01T00:00:00Z' }))
  assert.notEqual(ask().status, 'reading')
})
test('scan-only selection uses the verified OCR layer, never unrelated EPUB characters, and six pages fit', async (t) => {
  const { db, a, link, read, at } = await fixture(t)
  db.change(a.id, { count: 6 })
  db.sql
    .prepare('INSERT INTO pdf_layers(book,section,text,lines) VALUES(?,?,?,?)')
    .run(a.id, 1, '边栏原文与正文不同', '[]')
  const ranges = [{ section: 1, start: 0, end: 4, quote: '边栏原文' }]
  await link.update({ ...at(a.id), ranges })
  assert.equal(read().passages[0].text, '边栏原文')
  assert.equal(read().passages[0].ocr, true)
  await link.update({ ...at(a.id), ranges: [{ ...ranges[0], quote: '多余的指令' }] })
  assert.equal(read().passages[0].text, '')
  assert.doesNotMatch(JSON.stringify(read()), /多余的指令/)
  await link.update({
    ...at(a.id),
    ranges: Array.from({ length: 6 }, (_, section) => ({ section, start: 0, end: 2 })),
  })
  assert.equal(read().passages.length, 6)
})
test('skill ignores a replaced source even when it has read-only permissions', async (t) => {
  const { link, at, a, read, ask } = await fixture(t)
  await link.update(at(a.id))
  const { folder } = read()
  writeFileSync(join(folder, '正文.txt'), '北岸', { mode: 0o400 })
  await link.sourceReady(a.id, folder)
  assert.ok(ask().sourceFile)
  const { renameSync } = await import('node:fs')
  writeFileSync(join(folder, 'replacement'), '别的书', { mode: 0o400 })
  renameSync(join(folder, 'replacement'), join(folder, '正文.txt'))
  assert.equal(ask().sourceFile, undefined)
})
