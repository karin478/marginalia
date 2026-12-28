import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { writeFileSync, readFileSync, symlinkSync, renameSync } from 'node:fs'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import { newSpace } from '../src/core/learning'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
async function example() {
  const root = fixtures.make('page-backup-')
  const original = new Library(join(root, 'before'))
  const copy = new Library(join(root, 'after'))
  const file = join(root, '原文.txt')
  writeFileSync(file, '独一无二的文本。')
  const book = await original.ingest(file)
  const id = book.id
  const m = {
    book: id,
    id: 'note',
    section: 0,
    start: 1,
    end: 3,
    title: '序',
    text: '一无',
    body: '原始想法',
    kind: 'note' as const,
    color: 'blue' as const,
    created: 200,
  }
  original.mark(m)
  original.thread({
    book: id,
    id: 'one',
    title: '关于它',
    created: 25,
    turns: [{ provider: 'codex', question: '什么', answer: '例子 [1]', refs: [m], created: 25 }],
  })
  original.index(id, [{ section: 0, title: '序', text: '独一无二的文本。', ocr: true }])
  original.tick(id, 28)
  original.change(id, { favorite: true, collection: '我的书单' })
  original.setting('arbitrary-private-setting', 'NOPE')
  const folder = await saveSnapshot(original, root)
  return { root, id, book, original, copy, folder, file, m }
}
test('backup roundtrip includes originals, annotations, OCR, threads, metadata and stats but omits unrelated settings', async () => {
  const { folder, copy, id, original, file } = await example()
  assert.ok(!readFileSync(join(folder, 'pages.json'), 'utf8').includes('NOPE'))
  const result = await mergeSnapshot(copy, folder)
  assert.equal(result.books, 1)
  assert.equal(result.notes, 1)
  assert.deepEqual(await copy.bytes(id), readFileSync(file))
  assert.equal(copy.list()[0].collection, '我的书单')
  assert.equal(copy.marks(id)[0].body, '原始想法')
  assert.equal(copy.threads(id)[0].turns[0].answer, '例子 [1]')
  assert.equal(copy.content(id)[0].ocr, true)
  assert.equal(copy.days()[0].seconds, 28)
  copy.close()
  original.close()
})
test('canvas folders travel with a backup and keep the local filing on restore', async () => {
  const { copy, original, root } = await example()
  const spaces = ['英国政治', '一战'].map((name) => newSpace(name))
  for (const s of spaces) original.saveLearning(s, 0)
  const [uk, war] = spaces.map((s) => s.id)
  original.setting('learningTree', {
    folders: [
      { id: 'p', name: '政治' },
      { id: 'k', name: '英国', parent: 'p' },
    ],
    places: { [uk]: 'k', [war]: 'p' },
  })
  const folder = await saveSnapshot(original, root)
  copy.setting('learningTree', { folders: [{ id: 'h', name: '历史' }], places: { [war]: 'h' } })
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.settings().learningTree, {
    folders: [
      { id: 'h', name: '历史' },
      { id: 'p', name: '政治' },
      { id: 'k', name: '英国', parent: 'p' },
    ],
    places: { [uk]: 'k', [war]: 'h' },
  })
  copy.close()
  original.close()
})
test('restore is additive and idempotent, never overwrites later edits or duplicates time', async () => {
  const { folder, copy, id, original, m } = await example()
  await mergeSnapshot(copy, folder)
  copy.mark({ ...m, body: '本地已经改过' })
  copy.change(id, { title: '本地书名' })
  copy.tick(id, 5)
  const second = await mergeSnapshot(copy, folder)
  assert.equal(second.books, 0)
  assert.equal(second.notes, 0)
  assert.equal(copy.get(id).title, '本地书名')
  assert.equal(copy.marks(id)[0].body, '本地已经改过')
  assert.equal(copy.threads(id).length, 1)
  assert.equal(copy.days()[0].seconds, 33)
  copy.close()
  original.close()
})
test('reject partial, tampered and symlinked sources without changing the library', async () => {
  const { folder, copy, id, original, file } = await example()
  const path = join(folder, 'Books', id)
  writeFileSync(path, 'other')
  await assert.rejects(mergeSnapshot(copy, folder), /校验|内容/)
  assert.equal(copy.list().length, 0)
  assert.equal((await original.bytes(id)).toString(), '独一无二的文本。')
  renameSync(path, path + '.old')
  symlinkSync(file, path)
  await assert.rejects(mergeSnapshot(copy, folder), /链接|文件/)
  const entry = join(folder, 'pages.json')
  const data = JSON.parse(readFileSync(entry, 'utf8'))
  data.books[0].id = '../../unexpected'
  writeFileSync(entry, JSON.stringify(data))
  await assert.rejects(mergeSnapshot(copy, folder))
  assert.equal(copy.list().length, 0)
  copy.close()
  original.close()
})
test('a study checkpoint survives backup and never overwrites more recent local progress', async () => {
  const { original, copy, root, id } = await example()
  const state = {
    question: '如何理解独特？',
    range: { first: 0, last: 1, from: 0, title: '整本书' },
    provider: 'codex' as const,
    model: '',
    digest: 'a'.repeat(64),
    next: 1,
    total: 2,
    hits: [{ section: 0, title: '序', start: 0, end: 5, text: '独一无二的' }],
    rejected: 1,
  }
  original.saveStudy(id, state)
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.study(id), state)
  copy.saveStudy(id, { ...state, next: 2 })
  await mergeSnapshot(copy, folder)
  assert.equal(copy.study(id)?.next, 2)
  copy.close()
  original.close()
})
test('a local image source survives a backup, but a URI to an arbitrary file is rejected', async () => {
  const { original, copy, id, root } = await example()
  const t = original.threads(id)[0]
  const { createCanvas } = await import('@napi-rs/canvas')
  const image = createCanvas(32, 32).toDataURL('image/jpeg')
  t.turns[0].refs[0].image = image
  original.thread(t)
  const file = await saveSnapshot(original, root)
  await mergeSnapshot(copy, file)
  assert.equal(copy.threads(id)[0].turns[0].refs[0].image, image)
  t.turns[0].refs[0].image = 'https://example.org/image.jpg'
  original.thread(t)
  await assert.rejects(saveSnapshot(original, root))
  original.close()
  copy.close()
})
test('pending questions and explicitly chosen references are part of a backup, without old conversation history', async () => {
  const { original, copy, root, id } = await example()
  const item = {
    id: 'queued',
    book: id,
    question: '为什么？',
    created: 149,
    refs: [{ section: 0, title: '开头', start: 0, end: 2, text: '原句' }],
  }
  original.defer({ ...item, prompt: '不该存入的历史对谈' } as any)
  const path = await saveSnapshot(original, root)
  assert.ok(!readFileSync(join(path, 'pages.json'), 'utf8').includes('不该存入的历史对谈'))
  await mergeSnapshot(copy, path)
  await mergeSnapshot(copy, path)
  assert.equal(copy.later().length, 1)
  assert.deepEqual(copy.deferred(id, item.id), item)
  copy.thread({
    book: id,
    id: 'resolved',
    title: '为什么？',
    created: 151,
    turns: [
      {
        question: item.question,
        answer: '回答',
        refs: item.refs,
        provider: 'codex',
        created: 151,
        laterId: 'queued',
      },
    ],
  })
  await mergeSnapshot(copy, path)
  assert.equal(copy.later().length, 0)
  original.close()
  copy.close()
})

test('vocabulary backup restores the original sentence and review state', async () => {
  const { original, copy, root, id, m } = await example()
  const context = { section: 0, title: '序', start: 0, end: 8, text: '独一无二的文本。' }
  original.mark({ ...m, kind: 'word', id: 'word', learned: true, context })
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  const result = copy.marks(id).find((n) => n.id === 'word')
  assert.deepEqual(result?.context, context)
  assert.equal(result?.learned, true)
  original.close()
  copy.close()
})

test('an explicitly selected reply survives backup in both a deferred question and a completed thread', async () => {
  const { original, copy, root, id, m } = await example()
  const reply = { provider: 'codex' as const, quote: '需要核查的这一处' }
  original.defer({ book: id, id: 'pending', created: 289, question: '如何核对？', refs: [m], reply })
  const thread = original.threads(id)[0]
  thread.turns[0].reply = reply
  original.thread(thread)
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.deferred(id, 'pending')?.reply, reply)
  assert.deepEqual(copy.threads(id)[0].turns[0].reply, reply)
  original.close()
  copy.close()
})

test('selected-only study checkpoints keep exact ranges during backup to avoid widening on resume', async () => {
  const { original, copy, root, id } = await example()
  const range = { first: 0, last: 0, from: 0, title: '仅选文', spans: [{ section: 0, start: 2, end: 5 }] }
  const state = {
    question: '什么？',
    range,
    provider: 'claude' as const,
    model: '',
    digest: 'e'.repeat(64),
    hits: [],
    rejected: 0,
    next: 0,
    total: 1,
  }
  original.saveStudy(id, state)
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.study(id)?.range, range)
  original.close()
  copy.close()
})

test('user-authored question forms travel with a library but never replace later edits or restore agent preferences', async () => {
  const { original, copy, root } = await example()
  const item = { id: 'q1', title: '动机', body: '作者为什么这样安排？' }
  original.setting('savedQuestions', [item])
  original.setting('agent', { instruction: '本地全局偏好保密' })
  const folder = await saveSnapshot(original, root)
  assert.doesNotMatch(readFileSync(join(folder, 'pages.json'), 'utf8'), /本地全局偏好保密/)
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.settings().savedQuestions, [item])
  copy.setting('savedQuestions', [{ ...item, body: '更新' }])
  await mergeSnapshot(copy, folder)
  assert.equal(copy.settings().savedQuestions.length, 1)
  assert.equal(copy.settings().savedQuestions[0].body, '更新')
  original.close()
  copy.close()
})

test('single-term retrieval warnings remain attached after a question is restored from backup', async () => {
  const { original, copy, root, id } = await example()
  try {
    const thread = original.threads(id)[0]
    Object.assign(thread.turns[0], { method: 'one-match', onlyTerm: '清晨' })
    original.thread(thread)
    await mergeSnapshot(copy, await saveSnapshot(original, root))
    const turn = copy.threads(id)[0].turns[0]
    assert.equal(turn.method, 'one-match')
    assert.equal(turn.onlyTerm, '清晨')
  } finally {
    original.close()
    copy.close()
  }
})

test('restoring a turn preserves the screen snapshot, selected model and effort with older turns intact', async () => {
  const { copy, original, root, id, m } = await example()
  const view = {
    format: 'EPUB' as const,
    start: 5,
    end: 9,
    section: 0,
    total: 1,
    progress: 0.55,
    page: 2,
    pages: 3,
  }
  original.thread({
    book: id,
    id: 'new-view',
    title: '读到这里',
    created: 48,
    turns: [
      {
        provider: 'claude',
        model: 'sonnet',
        effort: 'high',
        view,
        scope: 'screen',
        question: '这里？',
        answer: '文字',
        refs: [m],
        created: 48,
      },
    ],
  })
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  const t = copy.threads(id).find((t) => t.id === 'new-view')!.turns[0]
  assert.deepEqual(t.view, view)
  assert.equal(t.effort, 'high')
  assert.equal(t.scope, 'screen')
  assert.equal(copy.threads(id).find((t) => t.id === 'one')!.turns[0].view, undefined)
  copy.close()
  original.close()
})
test('custom relative text width survives a book backup alongside older pixel preferences', async () => {
  const { root, original, copy, id } = await example()
  try {
    original.change(id, { prefs: { width: 700, widthPercent: 88 } })
    const folder = await saveSnapshot(original, root)
    await mergeSnapshot(copy, folder)
    assert.deepEqual(copy.get(id).prefs, { width: 700, widthPercent: 88 })
  } finally {
    original.close()
    copy.close()
  }
})

test('one notebook per work follows editions, independently persists a board, and merges without overwriting newer edits', async (t) => {
  const { root, original, copy, id } = await example()
  t.after(() => {
    copy.close()
    original.close()
  })
  const file = join(root, '试读.epub')
  writeFileSync(file, 'PK\u0003\u0004ebook')
  const edition = await original.ingest(file, false, {
    source: id,
    paired: false,
    language: 'zh',
    pages: 1,
    plates: 0,
    review: [],
    alerts: [],
    variants: 0,
  })
  assert.equal(original.journal(edition.id).body, '')
  const drawing = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    elements: [{ id: 'one', type: 'text', text: '回忆' }],
    files: {},
  })
  original.saveJournal(id, { body: '# 第一章\n\n旧桥。' })
  original.saveJournal(edition.id, { drawing })
  assert.equal(original.journal(id).drawing, drawing)
  assert.equal(original.journal(edition.id).body, '# 第一章\n\n旧桥。')
  assert.throws(() => original.saveJournal(id, { drawing: '{"type":"unknown"}' }))
  assert.throws(() => original.saveJournal(id, { body: undefined } as any))
  assert.equal(original.journals().length, 1)
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  assert.equal(copy.journal(edition.id).drawing, drawing)
  copy.saveJournal(id, { body: '本地新稿' })
  await mergeSnapshot(copy, folder)
  assert.equal(copy.journal(id).body, '本地新稿')
  assert.equal(copy.journal(edition.id).drawing, drawing)
})
test('a missing original names the book and partial backup requires opt-in, retaining all notes', async (t) => {
  const { root, original, copy, id, book } = await example()
  t.after(() => {
    copy.close()
    original.close()
  })
  original.saveJournal(id, { body: '长笔记' })
  renameSync(join(original.books, id), join(root, 'unavailable.txt'))
  const { readdirSync } = await import('node:fs')
  const before = readdirSync(root)
  await assert.rejects(saveSnapshot(original, root), new RegExp(book.title))
  assert.deepEqual(readdirSync(root), before)
  const folder = await saveSnapshot(original, root, async (bad) => bad.length === 1 && bad[0] === book.title)
  await mergeSnapshot(copy, folder)
  assert.match(copy.get(id).problem, /缺少/)
  assert.equal(copy.journal(id).body, '长笔记')
  assert.equal(copy.marks(id).length, 1)
  assert.equal(copy.threads(id).length, 1)
  const recovered = await copy.ingest(join(root, 'unavailable.txt'))
  assert.equal(recovered.problem, '')
  assert.equal(copy.journal(id).body, '长笔记')
})

test('standalone threads are independently searchable, removable and restorable without a book', async () => {
  const root = fixtures.make('pages-free-')
  const original = new Library(join(root, 'before'))
  const copy = new Library(join(root, 'after'))
  const chat = {
    book: '@free',
    id: 'sky',
    title: '天文',
    created: 65,
    turns: [
      {
        provider: 'claude' as const,
        mode: 'free' as const,
        question: '光年',
        answer: '是一段距离',
        refs: [],
        created: 66,
      },
    ],
  }
  original.thread(chat)
  assert.throws(() => original.thread({ ...chat, turns: [{ ...chat.turns[0], mode: 'strict' }] }))
  assert.equal(original.threads(chat.book).length, 1)
  assert.equal(original.dialogues('距离')[0].book, '@free')
  const backup = await saveSnapshot(original, root)
  assert.deepEqual(await mergeSnapshot(copy, backup), { books: 0, threads: 1, notes: 0 })
  assert.deepEqual(copy.threads(chat.book), [chat])
  assert.equal((await mergeSnapshot(copy, backup)).threads, 0)
  copy.removeThread(chat.book, chat.id)
  assert.deepEqual(copy.dialogues(''), [])
  assert.deepEqual(copy.threads(chat.book), [])
})

test('ranged formats share a large-file budget across ingest and backup, while plain text stays bounded', async () => {
  const root = fixtures.make('size-limits-')
  const { bookLimit } = await import('../src/core/types')
  assert.equal(bookLimit('TXT'), 768 * 1024 * 1024)
  assert.equal(bookLimit('PDF'), 2_000_000_000)
  assert.equal(bookLimit('EPUB'), 2_000_000_000)
  const db = new Library(join(root, 'before'))
  const file = join(root, '插图.epub')
  writeFileSync(file, Buffer.from([80, 75, 3, 4, 0, 1]))
  const b = await db.ingest(file)
  db.sql
    .prepare('UPDATE books SET data=? WHERE id=?')
    .run(JSON.stringify({ ...b, size: 1_000_000_000 }), b.id)
  const folder = await saveSnapshot(db, root, async () => true)
  const copy = new Library(join(root, 'after'))
  await mergeSnapshot(copy, folder)
  assert.equal(copy.get(b.id).size, 1_000_000_000)
})

import { addItem, newItem } from '../src/core/journal'
test('multiple book pages are sparse, validated, reversible across editions and included in backup along with inquiry templates', async (t) => {
  const { root, original, copy, id } = await example()
  t.after(() => {
    original.close()
    copy.close()
  })
  const drawing = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    elements: [{ id: 't', type: 'text', text: '旧白板' }],
    files: {},
  })
  original.saveJournal(id, { body: '思绪', drawing })
  const j = original.journal(id)
  assert.equal(j.items?.[0].content, drawing)
  const map = newItem('map', '潮汐来信', '动机')
  const another = newItem('board', '潮汐来信', '细节')
  original.saveJournal(id, addItem(j, map, 2))
  original.saveJournal(id, addItem(original.journal(id), another, 0))
  assert.throws(() => original.saveJournal(id, { item: { ...map, content: 'not a mindmap' } }))
  assert.throws(() => original.saveJournal(id, { item: { ...map, file: '../file.md' } }))
  assert.throws(() => original.saveJournal(id, { item: { ...another, content: '{"type":"x"}' } }))
  original.saveJournal(id, { item: { ...another, content: drawing.replace('旧白板', '第二张') } })
  assert.equal(original.journal(id).items?.length, 3)
  const form = { name: '人物', scope: 'nearby', paragraphs: 3, diagram: true, instruction: '据原文分析' }
  original.setting('inquiryPresets', [form])
  const folder = await saveSnapshot(original, root)
  await mergeSnapshot(copy, folder)
  assert.deepEqual(copy.journal(id), original.journal(id))
  assert.deepEqual(copy.settings().inquiryPresets, [form])
  copy.saveJournal(id, { item: { ...map, name: '线索' } })
  await mergeSnapshot(copy, folder)
  assert.equal(copy.journal(id).items?.find((x) => x.id === map.id)?.name, '线索')
  assert.ok(copy.journals()[0].hasDrawing)
})

test('manually joined PDF and EPUB share a notebook without pretending to have a verified page map; undo preserves prior files and journals', async (t) => {
  const { root, original, copy, id: txt } = await example()
  t.after(() => {
    original.close()
    copy.close()
  })
  const a = join(root, '新书.pdf'),
    b = join(root, '另一个名字.epub')
  writeFileSync(a, '%PDF-1.4\n%%EOF')
  writeFileSync(b, 'PK\u0003\u0004another')
  const pdf = await original.ingest(a)
  const epub = await original.ingest(b)
  original.saveJournal(pdf.id, { body: '原版旧想法' })
  const drawing = newItem('map', '另一个名字', '我的图')
  original.saveJournal(epub.id, { body: 'EPUB 旧想法', item: drawing })
  assert.throws(() => original.pair(pdf.id, txt, true))
  assert.throws(() => original.pair(epub.id, pdf.id, true))
  const changed = original.pair(pdf.id, epub.id, true)
  assert.equal(changed.editionOf, pdf.id)
  assert.equal(changed.scan, undefined)
  const j = original.journal(epub.id)
  assert.equal(j.book, pdf.id)
  assert.equal(j.items?.[0].id, drawing.id)
  assert.match(j.body, /原版旧想法/)
  assert.match(j.body, /EPUB 旧想法/)
  const snap = await saveSnapshot(original, root)
  await mergeSnapshot(copy, snap)
  assert.equal(copy.original(epub.id), pdf.id)
  assert.deepEqual(copy.journal(epub.id), j)
  original.pair(pdf.id, epub.id, false)
  assert.equal(original.journal(epub.id).body, 'EPUB 旧想法')
  assert.equal(original.journal(pdf.id).body, j.body)
})

test('per-edition reading desk persists across restore without overwriting a newer draft', async () => {
  const { original, copy, id, root } = await example()
  const { newDesk, addRows } = await import('../src/core/desk')
  const state = addRows(newDesk(), [{ section: 0, start: 0, end: 2, text: '独一', title: '序' }])
  try {
    assert.equal(original.desk(id), null)
    original.saveDesk(id, state)
    assert.deepEqual(original.desk(id), state)
    assert.throws(() => original.saveDesk(id, { ...state, rows: [...state.rows, ...state.rows] }))
    const folder = await saveSnapshot(original, fixtures.make('desk-backup-'))
    await mergeSnapshot(copy, folder)
    assert.deepEqual(copy.desk(id), state)
    copy.saveDesk(id, { ...state, comment: '更晚的评论' })
    await mergeSnapshot(copy, folder)
    assert.equal(copy.desk(id)?.comment, '更晚的评论')
    assert.ok(root)
  } finally {
    original.close()
    copy.close()
  }
})
