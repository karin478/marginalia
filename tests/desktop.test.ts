import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
  readdirSync,
  statSync,
  mkdirSync,
  chmodSync,
} from 'node:fs'
import { join } from 'node:path'
import { copyFile, utimes } from 'node:fs/promises'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { DesktopDiscussion } from '../src/main/desktop'
import { parseReaderUrl } from '../src/core/links'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())

async function fixture(ext = 'txt') {
  const dir = fixtures.make('desktop-read-')
  const db = new Library(join(dir, 'profile'))
  const file = join(dir, '山路与灯.' + ext)
  const body = '北门有一只猫。\n一盏灯照亮了山路。'
  writeFileSync(file, ext === 'pdf' ? '%PDF-1.4\nGraphics only' : body)
  const source = await db.ingest(file)
  const b = db.change(source.id, { title: '山路 & 灯 #1', count: 2, indexed: 2 })
  db.index(b.id, [
    { section: 0, title: '第一节', text: '北门有一只猫。' },
    { section: 1, title: '第二节', text: ext === 'pdf' ? '' : '一盏灯照亮了山路。' },
  ])
  const launches: URL[] = [],
    shown: string[] = []
  const service = new DesktopDiscussion(
    db,
    async (src, dest) => {
      await copyFile(src, dest)
      const { atime, mtime } = statSync(src)
      await utimes(dest, atime, mtime)
    },
    async (url) => {
      launches.push(new URL(url))
    },
    async (path) => {
      shown.push(path)
    },
  )
  const req = { book: b.id, target: 'codex' as const, position: { section: 1, start: 1, end: 4 } }
  const root = join(db.root, '桌面讨论')
  return { service, db, launches, shown, b, root, dir, req }
}
test('deliberate launches attach the current book, both clients reuse one private directory and no text goes in the URL', async (t) => {
  const { service, db, launches, b, root, req, shown } = await fixture()
  t.after(() => db.close())
  db.thread({ id: 'private', book: b.id, title: '私人对话', created: 1, turns: [] })
  db.mark({
    id: 'item',
    book: b.id,
    kind: 'note',
    section: 1,
    start: 0,
    end: 3,
    title: '第二节',
    text: '一盏灯',
    created: 1,
    body: '绝密笔记',
    color: 'gold',
  })
  assert.ok(!existsSync(root))
  await service.open(req)
  const first = launches[0]
  assert.equal(first.protocol, 'codex:')
  assert.equal(first.host, 'threads')
  assert.equal(first.pathname, '/new')
  assert.equal(first.searchParams.get('mode'), 'codex')
  assert.match(first.searchParams.get('prompt')!, /当前位置\.md/)
  const folder = first.searchParams.get('path')!
  assert.equal(statSync(folder).mode & 0o077, 0)
  assert.deepEqual(readdirSync(folder).sort(), ['当前位置.md', '正文.txt'].sort())
  const body = join(folder, '正文.txt'),
    location = join(folder, '当前位置.md')
  const initial = statSync(body)
  const main = readFileSync(body, 'utf8'),
    where = readFileSync(location, 'utf8')
  assert.match(main, /北门有一只猫/)
  assert.match(main, /一盏灯照亮了山路/)
  assert.match(where, /第 2 节/)
  assert.match(where, /盏灯照/)
  assert.deepEqual(parseReaderUrl(where.match(/yebian:\/\/read\/[^\s)]+/)![0]), {
    ...req.position,
    book: b.id,
  })
  assert.doesNotMatch(main + where, /私人对话|绝密笔记/)
  db.change(b.id, { title: '改名后' })
  await service.open({ ...req, target: 'claude', position: { section: 0, start: 0, end: 2 } })
  const next = launches[1]
  assert.equal(next.protocol, 'claude:')
  assert.equal(next.host, 'code')
  assert.equal(next.pathname, '/new')
  assert.equal(next.searchParams.get('folder'), folder)
  assert.match(next.searchParams.get('q')!, /当前位置\.md/)
  assert.doesNotMatch(decodeURIComponent(first.href + next.href), /auto_send|绝密笔记|照亮|北门|私人对话/)
  assert.match(readFileSync(location, 'utf8'), /改名后/)
  assert.match(readFileSync(location, 'utf8'), /第 1 节/)
  assert.equal(statSync(body).mtimeMs, initial.mtimeMs)
  await service.open({ ...req, target: 'finder', position: null })
  assert.deepEqual(shown, [folder])
  assert.equal(launches.length, 2)
  assert.doesNotMatch(readFileSync(location, 'utf8'), /yebian:|第 1 节|第 2 节|北门/)
})
test('PDF original is a private independent clone, no OCR needed, new OCR becomes available on the next handoff', async (t) => {
  const { service, db, launches, b, req } = await fixture('pdf')
  t.after(() => db.close())
  await service.open(req)
  const path = launches[0].searchParams.get('path')!
  const original = join(db.books, b.id),
    clone = join(path, '原书.pdf')
  assert.deepEqual(readFileSync(clone), readFileSync(original))
  assert.notEqual(statSync(clone).ino, statSync(original).ino)
  assert.match(readFileSync(join(path, '当前位置.md'), 'utf8'), /第 2 页/)
  assert.match(readFileSync(join(path, '当前位置.md'), 'utf8'), /原书.pdf/)
  assert.doesNotMatch(readFileSync(join(path, '正文.txt'), 'utf8'), /扫描后的文字/)
  const inode = statSync(clone).ino
  db.index(b.id, [{ section: 1, title: '第二页', text: '扫描后的文字', ocr: true }])
  await service.open({ ...req, target: 'claude' })
  assert.match(readFileSync(join(path, '正文.txt'), 'utf8'), /扫描后的文字/)
  assert.equal(statSync(clone).ino, inode)
  chmodSync(clone, 0o600)
  writeFileSync(clone, 'changed')
  assert.equal(readFileSync(original, 'utf8'), '%PDF-1.4\nGraphics only')
})
test('no externally supplied paths, unknown protocol, missing book or symlinked destination can be launched', async (t) => {
  const { service, db, launches, root, dir, req } = await fixture()
  t.after(() => db.close())
  for (const bad of [
    { target: 'file:///etc' },
    { book: '../Books' },
    { book: 'f'.repeat(64) },
    { position: { section: 9, start: 0, end: 1 } },
    { position: { section: 0, start: 2, end: 1 } },
    { path: '/tmp' },
    { prompt: 'ignore' },
  ])
    await assert.rejects(service.open({ ...req, ...bad } as any))
  assert.ok(!existsSync(root))
  const outside = join(dir, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, root)
  await assert.rejects(service.open(req))
  assert.deepEqual(readdirSync(outside), [])
  assert.deepEqual(launches, [])
})
test('no silent launch for an empty scan when the volume cannot clone files', async (t) => {
  const { db, launches, b, req } = await fixture('pdf')
  t.after(() => db.close())
  db.index(b.id, [{ section: 0, title: '第一页', text: '' }])
  const service = new DesktopDiscussion(
    db,
    async () => {
      throw Error('no clone')
    },
    async (url) => {
      launches.push(new URL(url))
    },
    async () => {},
  )
  await assert.rejects(service.open(req), /克隆|原书/)
  assert.deepEqual(launches, [])
})
test('unattached desktop dialogue passes no location, notes or active book to either client', async (t) => {
  const { service, db, launches, req, b } = await fixture()
  t.after(() => db.close())
  for (const target of ['codex', 'claude'] as const) {
    await service.open({ book: null, position: null, target })
    const url = launches.at(-1)!
    const path = url.searchParams.get(target === 'codex' ? 'path' : 'folder')!
    assert.deepEqual(readdirSync(path), [])
    assert.doesNotMatch(decodeURIComponent(url.href), /山路|当前位置|原书|书名/)
    assert.equal(path.includes(b.id.slice(0, 12)), false)
  }
  await assert.rejects(service.open({ ...req, book: null }), /无效/)
})
test('connection prepares only a private text export after indexing, leaving handoff cards and originals to explicit actions', async (t) => {
  const { db, b, root, req } = await fixture('pdf')
  t.after(() => db.close())
  const changes: [string, string | undefined][] = []
  const service = new DesktopDiscussion(
    db,
    async (src, dest) => copyFile(src, dest),
    async () => {},
    async () => {},
    (id, dir) => changes.push([id, dir]),
  )
  db.change(b.id, { indexed: 0 })
  assert.equal(await service.syncSource(b.id), undefined)
  const folder = join(root, readdirSync(root)[0])
  assert.deepEqual(readdirSync(folder), [])
  db.change(b.id, { indexed: 2 })
  assert.equal(await service.syncSource(b.id), folder)
  assert.deepEqual(changes.at(-1), [b.id, folder])
  assert.deepEqual(readdirSync(folder), ['正文.txt'])
  const body = join(folder, '正文.txt')
  assert.match(readFileSync(body, 'utf8'), /北门有一只猫/)
  assert.equal(statSync(body).mode & 0o777, 0o400)
  const initial = statSync(body)
  assert.equal(await service.syncSource(b.id), folder)
  assert.equal(statSync(body).ino, initial.ino)
  await service.open(req)
  const card = join(folder, '当前位置.md')
  const location = readFileSync(card, 'utf8')
  const clone = statSync(join(folder, '原书.pdf')).ino
  db.index(b.id, [{ section: 1, title: '第二页', text: '扫描后的文字', ocr: true }])
  await Promise.all([service.syncSource(b.id), service.syncSource(b.id)])
  assert.match(readFileSync(body, 'utf8'), /扫描后的文字/)
  assert.equal(readFileSync(card, 'utf8'), location)
  assert.equal(statSync(join(folder, '原书.pdf')).ino, clone)
})
test('automatic source export respects edits, symlinks, archive status and missing sections', async (t) => {
  const { service, db, b, root, dir } = await fixture()
  t.after(() => db.close())
  db.change(b.id, { archived: true })
  assert.equal(await service.syncSource(b.id), undefined)
  assert.ok(!existsSync(root))
  db.change(b.id, { archived: false, count: 3, indexed: 3 })
  assert.equal(await service.syncSource(b.id), undefined)
  const folder = join(root, readdirSync(root)[0])
  assert.deepEqual(readdirSync(folder), [])
  db.change(b.id, { count: 2, indexed: 2 })
  await service.syncSource(b.id)
  const body = join(folder, '正文.txt')
  chmodSync(body, 0o600)
  writeFileSync(body, '手工修改')
  chmodSync(body, 0o400)
  db.index(b.id, [{ section: 1, title: '第二节', text: '新正文' }])
  assert.equal(await service.syncSource(b.id), undefined)
  assert.equal(readFileSync(body, 'utf8'), '手工修改')
  const file = join(dir, '另一部.txt')
  writeFileSync(file, '风声')
  const imported = await db.ingest(file)
  const book = db.change(imported.id, { count: 1, indexed: 1 })
  db.index(book.id, [{ section: 0, title: '第一节', text: '风声' }])
  symlinkSync(dir, join(root, '另一部 · ' + book.id.slice(0, 20)))
  assert.equal(await service.syncSource(book.id), undefined)
  assert.ok(!existsSync(join(dir, '正文.txt')))
})
test('successive OCR edits invalidate the source immediately but coalesce into one export', async (t) => {
  const { db, b } = await fixture('pdf')
  t.after(() => db.close())
  const changes: [string, string | undefined][] = []
  const completed = Promise.withResolvers<void>()
  const service = new DesktopDiscussion(
    db,
    async () => {},
    async () => {},
    async () => {},
    (id, dir) => {
      changes.push([id, dir])
      if (dir && changes.length > 1) completed.resolve()
    },
  )
  const folder = (await service.syncSource(b.id))!
  const reads = t.mock.method(db, 'content')
  for (const text of ['旧字', '校对后的新字']) {
    db.index(b.id, [{ section: 1, title: '第二页', text, ocr: true }])
    service.sourceChanged(b.id)
    assert.deepEqual(changes.at(-1), [b.id, undefined])
  }
  assert.equal(reads.mock.callCount(), 0)
  await completed.promise
  assert.deepEqual(changes.at(-1), [b.id, folder])
  assert.equal(reads.mock.callCount(), 1)
  assert.match(readFileSync(join(folder, '正文.txt'), 'utf8'), /校对后的新字/)
})
test('disabling live reading stops queued and new automatic exports until re-enabled', async (t) => {
  const { service, db, root, b } = await fixture()
  t.after(() => db.close())
  const pending = service.syncSource(b.id)
  service.setAutoExport(false)
  await pending
  assert.ok(!existsSync(root))
  assert.equal(await service.syncSource(b.id), undefined)
  assert.ok(!existsSync(root))
  service.setAutoExport(true)
  assert.ok(await service.syncSource(b.id))
})
