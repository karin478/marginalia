import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join, basename } from 'node:path'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  existsSync,
  symlinkSync,
  renameSync,
} from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { NotebookVault, detectVault, fixtureVault, bookName } from '../src/main/vault'
import { newItem, addItem, embed } from '../src/core/journal'
import { readMap, writeMap, branch } from '../src/core/mindmap'

const fixtures = new FixtureFolders()
const stores: Library[] = []
afterEach(() => {
  for (const db of stores.splice(0)) db.close()
  fixtures.clean()
})
const header =
  '---\ntype: book-moc\ntopic: 阅读\ntitle: 弄堂\nauthor: 作家\ncreated: 2020-03-02\ncustom: [旧, 书]\n---\n'
const base = '\n# 弄堂\n\n## 边读边想\n\n老文字。\n\n## 我的原子笔记\n\n[[别处]]\n'
async function example() {
  const dir = fixtures.make('book-vault-')
  const db = new Library(join(dir, 'local'))
  stores.push(db)
  const file = join(dir, '弄堂.txt')
  writeFileSync(file, '原文')
  const b = await db.ingest(file)
  db.change(b.id, { title: '《弄堂》', author: '作家' })
  const cfg = fixtureVault(dir)
  const folder = join(cfg.root, cfg.books)
  for (const path of [folder, join(cfg.root, cfg.boards), join(cfg.root, cfg.maps)])
    mkdirSync(path, { recursive: true })
  const path = join(folder, '弄堂.md')
  const vault = new NotebookVault(db, cfg)
  return { dir, db, cfg, folder, path, id: b.id, vault }
}
test('only a configured book vault is used, and the test profile can never fall through to personal files', async () => {
  const { dir, cfg } = await example()
  assert.equal(await detectVault(join(dir, 'empty')), undefined)
  const o = join(dir, 'Library/Application Support/obsidian')
  const c = join(dir, '.config/daily-note-capture')
  mkdirSync(o, { recursive: true })
  mkdirSync(c, { recursive: true })
  writeFileSync(join(o, 'obsidian.json'), JSON.stringify({ vaults: { one: { path: cfg.root } } }))
  writeFileSync(
    join(c, 'config.json'),
    JSON.stringify({
      books: { folder: cfg.books, section: '边读边想' },
      mindmap_folder: cfg.maps,
      canvas_folder: cfg.boards,
    }),
  )
  assert.equal((await detectVault(dir))?.root, realpathSync(cfg.root))
  assert.equal(await detectVault(dir, join(dir, 'missing-test-folder')), undefined)
  assert.equal(bookName('《弄堂》'), '弄堂')
  assert.doesNotMatch(bookName('../书名/../../私密'), /\/|\.\./)
})
test('a new book remains fileless until authored, then uses the configured book template and exact Markdown including whitespace', async () => {
  const { dir, cfg, db, path, id } = await example()
  writeFileSync(
    join(cfg.root, '书籍模板.md'),
    '---\ntype: book-moc\ntopic: 阅读\ntitle: {{title}}\nauthor: {{author}}\ncreated: {{date}}\ncover: {{cover}}\n---\n\n# {{title}}\n\n## {{section}}\n\n## 我的原子笔记\n',
  )
  const vault = new NotebookVault(db, { ...cfg, template: '书籍模板.md' })
  const j = await vault.open(id)
  assert.equal(j.link?.state, 'ready')
  assert.match(j.body, /## 边读边想/)
  assert.ok(!existsSync(path))
  const body = j.body.replace('## 边读边想', '## 边读边想\n\n字  词\n\n# 自己的标题\n  精确保留。')
  vault.save(id, { body })
  await vault.drain()
  const seen = readFileSync(path, 'utf8')
  assert.ok(seen.endsWith(body))
  assert.match(seen, /title: .*弄堂/)
  assert.doesNotMatch(seen, /\{\{/)
  assert.equal((await vault.open(id)).body, body)
  assert.equal((await vault.open(id)).link?.state, 'linked')
  assert.equal(db.journal(id).body, body)
  const uri = await vault.uri(id)
  assert.equal(new URL(uri).searchParams.get('file'), cfg.books + '/' + basename(path))
  assert.ok(!readFileSync(path, 'utf8').includes(dir))
})
test('the same file round-trips in both directions without rewriting frontmatter, including external edits and preserved CRLFs', async () => {
  const { db, id, path, vault } = await example()
  writeFileSync(path, (header + base).replaceAll('\n', '\r\n'))
  const initial = await vault.open(id)
  assert.equal(initial.body, base)
  const body = base.replace('老文字。', '手写 **我说的话**。')
  vault.save(id, { body })
  await vault.drain()
  assert.equal(readFileSync(path, 'utf8'), (header + body).replaceAll('\n', '\r\n'))
  writeFileSync(path, header + body + '外部新内容。')
  const next = await vault.open(id)
  assert.equal(next.body, body + '外部新内容。')
  assert.equal(db.journal(id).body, next.body)
  assert.equal(next.link?.state, 'linked')
})
test('divergent Obsidian and local writing never silently overwrite one another; explicit reconciliation rechecks the exact other file', async () => {
  const { db, id, path, vault } = await example()
  writeFileSync(path, header + base)
  await vault.open(id)
  writeFileSync(path, header + base + 'Obsidian 新稿')
  vault.save(id, { body: base + '本地新稿' })
  await vault.drain()
  const conflict = await vault.open(id)
  assert.equal(conflict.link?.state, 'conflict')
  assert.equal(db.journal(id).body, base + '本地新稿')
  assert.equal(readFileSync(path, 'utf8'), header + base + 'Obsidian 新稿')
  writeFileSync(path, header + base + '后续修改')
  const stale = await vault.reconcile(id, conflict.link!.revision!)
  assert.equal(stale.link?.state, 'conflict')
  assert.equal(readFileSync(path, 'utf8'), header + base + '后续修改')
  const done = await vault.reconcile(id, stale.link!.revision!)
  assert.equal(done.link?.state, 'linked')
  assert.match(done.body, /后续修改/)
  assert.match(done.body, /本地新稿/)
  assert.equal(readFileSync(path, 'utf8'), header + done.body)
})
test('local legacy writing and existing Obsidian writing require an explicit merge, not a blind first save', async () => {
  const { db, id, path, vault } = await example()
  db.saveJournal(id, { body: '已写的旧笔记' })
  writeFileSync(path, header + base)
  const j = await vault.open(id)
  assert.equal(j.link?.state, 'conflict')
  assert.equal(j.body, '已写的旧笔记')
  assert.equal(readFileSync(path, 'utf8'), header + base)
})
test('attachments are real offline .excalidraw and rich Markdown files, externally edited maps reload; a missing attachment is not recreated silently', async () => {
  const { cfg, id, path, vault } = await example()
  const note = await vault.open(id)
  const drawing = JSON.stringify({
    type: 'excalidraw',
    elements: [{ type: 'text', text: '甲' }],
    files: {},
    version: 2,
  })
  const a = { ...newItem('board', '弄堂', '白板 1'), content: drawing }
  const b = newItem('map', '弄堂', '人物')
  vault.save(id, addItem(note, a, note.body.length))
  const second = await vault.open(id)
  vault.save(id, addItem(second, b, second.body.length))
  await vault.drain()
  const body = readFileSync(path, 'utf8')
  assert.ok(body.includes(embed(a)))
  assert.ok(body.includes(embed(b)))
  assert.equal(readFileSync(join(cfg.root, cfg.boards, a.file), 'utf8'), drawing)
  const file = join(cfg.root, cfg.maps, b.file)
  const map = readMap(readFileSync(file, 'utf8'))
  assert.equal(map.mindData[0][0].text, '人物')
  writeFileSync(file, writeMap(branch(map, 'n00', '新的想法')))
  const changed = await vault.open(id)
  assert.ok(changed.items?.find((n) => n.id === b.id)?.content.includes('新的想法'))
  renameSync(file, file + '.moved')
  vault.save(id, { body: changed.body + '新段落' })
  await vault.drain()
  assert.ok(!existsSync(file))
  assert.notEqual((await vault.open(id)).link?.state, 'linked')
})
test('private frontmatter, mismatched authors, file redirection, lost files and arbitrary paths fail closed and leave local drafts accessible', async () => {
  const { dir, id, path, vault, db } = await example()
  writeFileSync(path, header.replace('topic:', 'private: true\ntopic:') + '测试私有正文')
  const hidden = await vault.open(id)
  assert.equal(hidden.link?.state, 'blocked')
  assert.doesNotMatch(JSON.stringify(hidden), /测试私有正文/)
  vault.save(id, { body: '留在本地' })
  await vault.drain()
  assert.equal(db.journal(id).body, '留在本地')
  assert.ok(readFileSync(path, 'utf8').endsWith('测试私有正文'))
  writeFileSync(path, header.replace('author: 作家', 'author: 另一个人') + '另一本')
  assert.notEqual((await vault.open(id)).link?.state, 'linked')
  const target = join(dir, 'other.md')
  renameSync(path, target)
  symlinkSync(target, path)
  assert.equal((await vault.open(id)).link?.state, 'blocked')
  await assert.rejects(vault.bind(id, target))
  assert.ok(readFileSync(target, 'utf8').endsWith('另一本'))
})
test('a previously linked book whose file disappears is not silently re-created by saving', async () => {
  const { db, id, path, vault } = await example()
  writeFileSync(path, header + base)
  await vault.open(id)
  renameSync(path, path + '.changed')
  vault.save(id, { body: '新的想法' })
  await vault.drain()
  assert.equal((await vault.open(id)).link?.state, 'missing')
  assert.equal(existsSync(path), false)
  assert.equal(db.journal(id).body, '新的想法')
})

test('a new file is not duplicated on restart after editing a previously local draft, and a mismatched filename can be explicitly attached', async () => {
  const { cfg, db, id, folder, path, vault } = await example()
  db.saveJournal(id, { body: '一段当时的感受。' })
  const initial = await vault.open(id)
  assert.match(initial.body, /边读边想\n\n一段当时的感受。/)
  assert.ok(!existsSync(path))
  const first = await vault.create(id)
  assert.equal(first.link?.state, 'linked')
  const restored = await new NotebookVault(db, cfg).open(id)
  assert.equal(restored.body, first.body)
  assert.equal(restored.body.split('一段当时的感受。').length, 2)
  const relocated = join(folder, '明确关联的标题.md')
  renameSync(path, relocated)
  const bound = await vault.bind(id, relocated)
  assert.equal(bound.link?.state, 'linked')
  assert.equal(bound.link?.path, cfg.books + '/明确关联的标题.md')
})
test('after losing a vault path, a queued save must still be a local success; reconnecting must keep the last version', async () => {
  const { id, cfg, path, vault, db } = await example()
  writeFileSync(path, header + base)
  await vault.open(id)
  renameSync(cfg.root, cfg.root + '.off')
  for (let i = 1; i <= 9; i++) vault.save(id, { body: '本机草稿 ' + i })
  await vault.drain()
  assert.equal(db.journal(id).body, '本机草稿 9')
  renameSync(cfg.root + '.off', cfg.root)
  const next = await vault.open(id)
  assert.equal(next.link?.state, 'linked')
  assert.equal(readFileSync(path, 'utf8'), header + '本机草稿 9')
})

test('if a drawing is edited on both sides, explicit recovery gives each scene its own page without overwriting the other one', async () => {
  const { cfg, id, path, vault } = await example()
  const note = await vault.open(id)
  const scene = (text: string) =>
    JSON.stringify({ type: 'excalidraw', elements: [{ type: 'text', text }], files: {} })
  const a = { ...newItem('board', '弄堂', '白板 1'), content: scene('第一张') }
  vault.save(id, addItem(note, a, note.body.length))
  await vault.drain()
  const source = join(cfg.root, cfg.boards, a.file)
  writeFileSync(source, scene('外部改动'))
  vault.save(id, { item: { ...a, content: scene('本机改动') } })
  await vault.drain()
  const conflict = await vault.open(id)
  assert.equal(conflict.link?.state, 'conflict')
  assert.equal(conflict.link?.attachment, a.id)
  assert.ok(conflict.link?.revision)
  const fixed = await vault.reconcile(id, conflict.link!.revision!)
  assert.equal(fixed.link?.state, 'linked')
  assert.equal(fixed.items?.length, 2)
  assert.equal(fixed.items![0].content, scene('外部改动'))
  assert.equal(readFileSync(source, 'utf8'), scene('外部改动'))
  const duplicate = fixed.items![1]
  assert.equal(readFileSync(join(cfg.root, cfg.boards, duplicate.file), 'utf8'), scene('本机改动'))
  assert.ok(readFileSync(path, 'utf8').includes(embed(duplicate)))
})
test('after external deletion of the full text, keeping both versions restores the old local text to a distinct section', async () => {
  const { id, path, vault } = await example()
  writeFileSync(path, header + base)
  await vault.open(id)
  writeFileSync(path, header)
  vault.save(id, { body: base + '旧文之后继续写' })
  const conflict = await vault.open(id)
  assert.equal(conflict.link?.state, 'conflict')
  const merged = await vault.reconcile(id, conflict.link!.revision!)
  assert.ok(merged.body.includes('旧文之后继续写'))
})
test('a frontmatter change alone is kept, private notes stay inaccessible and unsafe directories never resolve', async () => {
  const { id, cfg, path, vault, db } = await example()
  writeFileSync(path, header + base)
  await vault.open(id)
  const changed = header.replace('2020-03-02', '2022-06-23')
  writeFileSync(path, changed + base)
  vault.save(id, { body: '新段落。' })
  await vault.drain()
  assert.equal(readFileSync(path, 'utf8'), changed + '新段落。')
  writeFileSync(path, header.replace('---\ntype', '---\n"private": true\ntype') + '秘密')
  assert.equal((await vault.open(id)).link?.state, 'blocked')
  await assert.rejects(vault.uri(id))
  assert.equal(db.journal(id).body, '新段落。')
  for (const books of ['../外部', 'Marginalia/私密', 'Marginalia/Diary', '/tmp']) {
    const invalid = new NotebookVault(db, { ...cfg, books })
    assert.equal((await invalid.open(id)).link?.state, 'blocked')
  }
})
test('pending author changes survive a restart even if the file was never created, without nesting the template on top of itself', async () => {
  const { id, cfg, db, vault, path } = await example()
  const j = await vault.open(id)
  const changed = j.body + '我的文字'
  vault.save(id, { body: changed })
  renameSync(cfg.root, cfg.root + '.off')
  await vault.drain()
  renameSync(cfg.root + '.off', cfg.root)
  const next = await new NotebookVault(db, cfg).open(id)
  assert.equal(next.body, changed)
  assert.equal(next.link?.state, 'linked')
  assert.equal(readFileSync(path, 'utf8').split('边读边想').length, 2)
})

test('a restart with no vault available reports local saves and reconnects edits, even for a never-created book file', async () => {
  const { id, path, vault, cfg, db } = await example()
  const local = await vault.open(id)
  const disconnected = new NotebookVault(db)
  const draft = local.body + '离线编辑\n'
  assert.equal((await disconnected.open(id)).link?.state, 'offline')
  disconnected.save(id, { body: draft })
  assert.equal((await disconnected.open(id)).body, draft)
  assert.ok(!existsSync(path))
  assert.equal((await new NotebookVault(db, cfg).open(id)).link?.state, 'linked')
  assert.equal(readFileSync(path, 'utf8').split('边读边想').length, 2)
  assert.ok(readFileSync(path, 'utf8').endsWith(draft))
})
test('an item-only first edit preserves the notebook template and includes an entry for the old drawing', async () => {
  const { id, path, vault, db } = await example()
  const content = JSON.stringify({ type: 'excalidraw', elements: [] })
  db.saveJournal(id, { body: '以前的记录', drawing: content })
  const old = await vault.open(id)
  const item = old.items![0]
  vault.save(id, {
    item: { ...item, content: JSON.stringify({ type: 'excalidraw', elements: [], version: 2 }) },
  })
  await vault.drain()
  const text = readFileSync(path, 'utf8')
  assert.match(text, /## 边读边想/)
  assert.equal(text.split('以前的记录').length, 2)
  assert.ok(text.includes(embed(item)))
  assert.ok(text.endsWith(db.journal(id).body))
})
test('a formerly empty side of a version pair uses its shared book note instead of reporting the EPUB as a different book', async () => {
  const { id, path, vault, db, dir } = await example()
  const pdf = join(dir, 'PDF.txt')
  writeFileSync(pdf, '此处代替一份 PDF。')
  const other = await db.ingest(pdf)
  db.sql.prepare("UPDATE books SET data=json_set(data,'$.format',?) WHERE id=?").run('EPUB', id)
  db.sql.prepare("UPDATE books SET data=json_set(data,'$.format',?) WHERE id=?").run('PDF', other.id)
  db.change(other.id, { title: '弄堂', author: '作家' })
  writeFileSync(path, header + base)
  assert.equal((await vault.open(id)).link?.state, 'linked')
  db.pair(other.id, id, true)
  const share = await vault.open(id)
  assert.equal(share.link?.state, 'linked')
  assert.equal(share.body, base)
  assert.equal(share.book, other.id)
})

test('a delayed edit using an older screen cannot overwrite a just-arrived Obsidian change or invalidate unrelated page edits', async () => {
  const { id, path, cfg, vault } = await example()
  writeFileSync(path, header + base)
  const original = await vault.open(id)
  const page = newItem('map', '弄堂', '棋局')
  vault.save(id, addItem(original, page, original.body.length))
  const shown = await vault.open(id)
  const other = shown.body + '\n外部改动。'
  writeFileSync(path, header + other)
  const mapPath = join(cfg.root, cfg.maps, page.file)
  const changed = writeMap(branch(readMap(page.content), 'n00', '外部节点'))
  writeFileSync(mapPath, changed)
  await vault.open(id)
  vault.save(id, { body: shown.body + '\n本机改动。' }, shown.link?.version)
  vault.save(
    id,
    { item: { ...page, content: writeMap(branch(readMap(page.content), 'n00', '本机节点')) } },
    shown.link?.version,
  )
  await vault.drain()
  assert.equal(readFileSync(path, 'utf8'), header + other)
  assert.equal(readFileSync(mapPath, 'utf8'), changed)
  const review = await vault.open(id)
  assert.equal(review.link?.state, 'conflict')
  const done = await vault.reconcile(id, review.link!.revision!)
  assert.equal(done.link?.state, 'linked')
  assert.match(done.body, /本机改动/)
  assert.match(done.body, /外部改动/)
  assert.equal(done.items?.length, 2)
  assert.ok(done.items!.some((p) => p.content.includes('本机节点')))
})
test('two attachments and text changed on both sides can be reconciled once; all hashes are rechecked', async () => {
  const { id, path, cfg, vault } = await example()
  writeFileSync(path, header + base)
  const items = ['张', '王'].map((s) => newItem('map', '弄堂', s))
  for (const item of items) {
    const doc = await vault.open(id)
    vault.save(id, addItem(doc, item, doc.body.length))
  }
  const current = await vault.open(id)
  const external = current.body + '外部。'
  writeFileSync(path, header + external)
  vault.save(id, { body: current.body + '本机。' })
  const file = (i: number) => join(cfg.root, cfg.maps, items[i].file)
  const branchContent = (i: number, who: string) =>
    writeMap(branch(readMap(items[i].content), 'n00', who + i))
  for (const [i, item] of items.entries()) {
    writeFileSync(file(i), branchContent(i, '外部节点'))
    vault.save(id, { item: { ...item, content: branchContent(i, '本机节点') } })
  }
  const clash = await vault.open(id)
  assert.equal(clash.link?.state, 'conflict')
  writeFileSync(file(1), branchContent(1, '稍后修改'))
  const stale = await vault.reconcile(id, clash.link!.revision!)
  assert.equal(stale.link?.state, 'conflict')
  assert.notEqual(stale.link?.revision, clash.link?.revision)
  assert.equal(readFileSync(path, 'utf8'), header + external)
  const merged = await vault.reconcile(id, stale.link!.revision!)
  assert.equal(merged.link?.state, 'linked')
  assert.equal(merged.items!.length, 4)
  assert.ok(merged.body.includes('外部。') && merged.body.includes('本机。'))
  assert.ok(
    merged.items!.filter((i) => i.name.includes('本机稿')).every((i) => merged.body.includes(embed(i))),
  )
  assert.equal(readFileSync(file(1), 'utf8'), branchContent(1, '稍后修改'))
  assert.equal((await vault.open(id)).items!.length, 4)
})

test('book notes renamed in Obsidian are discovered by exact frontmatter title and author, with ambiguous and unrelated notes left alone', async () => {
  const { id, path, vault, cfg, dir, folder } = await example()
  const file = join(folder, '旧文件名.md')
  writeFileSync(file, header + base)
  writeFileSync(
    join(folder, '同名异著.md'),
    header.replace('author: 作家', 'author: 另一个人') + '别人的正文',
  )
  writeFileSync(join(folder, '禁止关联.md'), header.replace('topic: 阅读', 'private: true') + '不应读取')
  const other = join(dir, '伪装.md')
  writeFileSync(other, header + '从别处来的文件')
  symlinkSync(other, join(folder, '绕路.md'))
  const matched = await vault.open(id)
  assert.equal(matched.link?.state, 'linked')
  assert.equal(matched.link?.path, cfg.books + '/旧文件名.md')
  assert.equal(matched.body, base)
  vault.save(id, { body: base + '只填这里' })
  await vault.drain()
  assert.equal(readFileSync(file, 'utf8'), header + base + '只填这里')
  assert.ok(!existsSync(path))
  assert.equal(readFileSync(other, 'utf8'), header + '从别处来的文件')
})
test('multiple equally named book pages never pick one at random or create a third file', async () => {
  const { id, path, vault, folder } = await example()
  for (const s of ['a', 'b']) writeFileSync(join(folder, s + '.md'), header + base)
  assert.equal((await vault.open(id)).link?.state, 'blocked')
  vault.save(id, { body: '本地稿' })
  await vault.drain()
  assert.ok(!existsSync(path))
})
test('Markdown and its page files re-open together on another installation, ignoring code examples and missing embeds', async () => {
  const { cfg, id, path, vault } = await example()
  const a = newItem('map', '弄堂', '棋局'),
    b = { ...newItem('board', '弄堂', '旧信'), content: JSON.stringify({ type: 'excalidraw', elements: [] }) }
  const codeExample = newItem('map', '弄堂', '示例')
  const body =
    base +
    embed(a) +
    '\n\n' +
    embed(b) +
    '\n\n\x60\x60\x60md\n' +
    embed(codeExample) +
    '\n\x60\x60\x60\n\n![[手写链接]]\n'
  for (const item of [a, b, codeExample])
    writeFileSync(join(cfg.root, item.kind === 'map' ? cfg.maps : cfg.boards, item.file), item.content)
  writeFileSync(path, header + body)
  const restored = await vault.open(id)
  assert.equal(restored.body, body)
  assert.equal(restored.link?.state, 'linked')
  assert.deepEqual(
    restored.items?.map((p) => p.file),
    [a.file, b.file],
  )
  assert.equal((await vault.open(id)).items?.length, 2)
  const loaded = restored.items![0]
  const content = writeMap(branch(readMap(loaded.content), 'n00', '双向更新'))
  vault.save(id, { item: { ...loaded, content } })
  await vault.drain()
  assert.equal(readFileSync(join(cfg.root, cfg.maps, a.file), 'utf8'), content)
  assert.equal(readFileSync(path, 'utf8'), header + body)
})

test('a manual Obsidian binding follows an independent EPUB into its PDF family and back, without orphaning the existing note', async () => {
  const { id, dir, db, folder, vault } = await example()
  const pdf = join(dir, 'other.txt'),
    file = join(folder, '我自己的文件名.md')
  writeFileSync(pdf, 'PDF 测试。')
  const other = await db.ingest(pdf)
  db.sql.prepare("UPDATE books SET data=json_set(data,'$.format',?) WHERE id=?").run('EPUB', id)
  db.sql.prepare("UPDATE books SET data=json_set(data,'$.format',?) WHERE id=?").run('PDF', other.id)
  db.change(other.id, { title: '重新排版的书' })
  const keys = header.replace('title: 弄堂', 'title: 我自己定义的标题')
  writeFileSync(file, keys + base)
  await vault.open(other.id)
  assert.equal((await vault.bind(id, file)).body, base)
  await vault.pair(other.id, id, true)
  const shared = await vault.open(other.id)
  assert.equal(shared.link?.state, 'linked')
  assert.ok(shared.link!.path!.endsWith('我自己的文件名.md'))
  vault.save(other.id, { body: base + '共读。' })
  await vault.drain()
  assert.equal(readFileSync(file, 'utf8'), keys + base + '共读。')
  await vault.pair(other.id, id, false)
  const split = await vault.open(id)
  assert.equal(split.link?.state, 'linked')
  assert.equal(split.body, base + '共读。')
  assert.equal(readFileSync(file, 'utf8'), keys + base + '共读。')
  assert.ok(!existsSync(join(folder, '重新排版的书.md')))
})
test('opening a file never normalizes existing mixed newlines or strips an untouched header', async () => {
  const { id, path, vault } = await example()
  const original = header.replaceAll('\n', '\r\n') + base
  writeFileSync(path, original)
  assert.equal((await vault.open(id)).body, base)
  assert.equal(readFileSync(path, 'utf8'), original)
})
test('ambiguous privacy declarations fail closed even when one line says false', async () => {
  const { id, path, vault } = await example()
  writeFileSync(path, header.replace('topic: 阅读', 'private: false\nprivate: true') + '不应当被加载的资料。')
  const result = await vault.open(id)
  assert.equal(result.link?.state, 'blocked')
  assert.ok(!JSON.stringify(result).includes('不应当被加载的资料'))
})
