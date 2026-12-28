import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { Library } from '../src/main/library'
import { Queries } from '../src/main/queries'
import { ShelfSearch } from '../src/main/search'
import { FixtureFolders } from './fixture-folders'

const id = (n: number) => String(n).padStart(64, '0')
function shelf(t: TestContext, books: string[][]) {
  const dirs = new FixtureFolders()
  const db = new Library(dirs.make('shelf-queries-'))
  t.after(() => {
    db.close()
    dirs.clean()
  })
  const add = db.sql.prepare('INSERT INTO books(id,data) VALUES(?,?)')
  const index = db.sql.prepare('INSERT INTO content(book,section,title,text,ocr) VALUES(?,?,?,?,?)')
  db.transaction(() => {
    for (const [b, texts] of books.entries()) {
      add.run(id(b), JSON.stringify({ id: id(b), title: '试读 ' + b, archived: false }))
      texts.forEach((text, s) => index.run(id(b), s, '同名节', text, s % 2))
    }
  })
  return db
}

test('一个长章节出现上百次，先覆盖其他书及同名章节，随后再补满剩余名额', (t) => {
  const long = ('港口灯塔' + '星'.repeat(500)).repeat(100)
  const books = [[long, '又一座港口灯塔'], ['南边港口灯塔。'], ['北面港口灯塔'], ['港口灯塔已封存']]
  const db = shelf(t, books)
  db.change(id(3), { archived: true })
  for (const query of ['灯塔', '港口灯塔']) {
    const hits = db.search(query)
    assert.equal(hits.length, 80)
    assert.deepEqual(
      hits.slice(0, 4).map((r) => [r.book, r.section]),
      [
        [id(0), 0],
        [id(1), 0],
        [id(2), 0],
        [id(0), 1],
      ],
    )
    assert(!hits.some((r) => r.book === id(3)))
    assert.equal(hits[3].ocr, true)
    assert.equal(new Set(hits.map((r) => [r.book, r.section, r.start].join(':'))).size, 80)
    const refs = db.excerpts(id(1), query)
    assert.equal(refs.length, 75)
    assert.deepEqual(
      refs.slice(0, 3).map((r) => [r.source, r.sourceTitle, r.section]),
      [
        [id(0), '试读 0', 0],
        [id(2), '试读 2', 0],
        [id(0), '试读 0', 1],
      ],
    )
    assert(!refs.some((r) => r.source === id(1) || r.source === id(3)))
    for (const r of refs) assert.equal(r.text, books[Number(r.source)][r.section].slice(r.start, r.end))
  }
})

test('一书有百余个命中章节，80 条书架结果和 75 段材料依然覆盖整批书', (t) => {
  const books = Array.from({ length: 20 }, (_, b) =>
    Array.from({ length: b ? 6 : 120 }, (_, i) => '🍃自由航行。自由航行！' + i),
  )
  const db = shelf(t, books)
  for (const engine of [db, new Queries(db.sql, false)]) {
    for (const query of ['自由', '自由航行']) {
      const hits = engine.search(query)
      assert.equal(hits.length, 80)
      assert.equal(new Set(hits.map((r) => r.book)).size, 20)
      assert.equal(new Set(hits.map((r) => r.book + '/' + r.section)).size, 80)
      assert(hits.every((r) => r.start === 2 && r.text === query && r.preview?.includes('🍃')))
      const refs = engine.excerpts(id(5), query)
      assert.equal(refs.length, 75)
      assert.equal(new Set(refs.map((r) => r.source)).size, 19)
      assert.equal(new Set(refs.map((r) => r.source + '/' + r.section)).size, 75)
    }
  }
})

test('标点一律按字面值，多语种大小写与书内查找一致，命中偏移按 UTF-16', (t) => {
  const text = '🌘C++ or "Book"，100%_yes。a[1]。ΑΘΉΝΑ。ПРИВЕТ。ÉTÉ。𠮷日。'
  const db = shelf(t, [[text], ['100X_yes，a1，c++。']])
  for (const query of ['C++ OR "BOOK"', '100%_yes', 'a[1]', 'Αθήνα', 'привет', 'été', '𠮷日']) {
    const hits = db.search(query)
    assert.equal(hits.length, 1, query)
    assert.equal(hits[0].book, id(0))
    assert.equal(hits[0].text.toLowerCase(), query.toLowerCase())
    assert.equal(hits[0].start, text.toLowerCase().indexOf(query.toLowerCase()))
  }
})

test('首屏的密集重复词不会遮住同章稍远的引用，预览和跨书摘录的边界都不截断 emoji', (t) => {
  const text = '🌘' + '南'.repeat(35) + '灯塔' + '北'.repeat(49) + '🌘'
  const refs = '🌕' + '星'.repeat(194) + '港口' + '浪'.repeat(259) + '🌕'
  const db = shelf(t, [[text, refs, '候鸟'.repeat(100) + '羽'.repeat(600) + '候鸟']])
  assert(db.search('灯塔')[0].preview!.isWellFormed())
  const p = db.excerpts('', '港口')[0]
  assert(p.text.isWellFormed())
  assert.equal(p.text, refs.slice(p.start, p.end))
  assert.equal(db.excerpts('', '候鸟').length, 2)
})

test('已在运行的旧查询及时取消，不返回早期命中；不同搜索框、不同排除书互不取消', async (t) => {
  const books = [['潮声，夜风和海岸'], ['潮声，夜风和木船'], ['潮声，海岸和船笛']]
  const db = shelf(t, books)
  const worker = join(db.root, 'search.cjs')
  const fromApp = createRequire(resolve('package.json'))
  writeFileSync(
    worker,
    'require(' +
      JSON.stringify(fromApp.resolve('tsx/cjs')) +
      ')\nrequire(' +
      JSON.stringify(resolve('src/main/search-worker.ts')) +
      ')',
  )
  const search = new ShelfSearch(db.root, worker)
  try {
    assert.deepEqual(await search.search('潮声'), db.search('潮声'))
    const old = search.search('潮声')
    const excerpts = search.excerpts(id(1), '夜风')
    const fresh = search.search('船笛')
    assert.deepEqual(await old, [])
    assert.deepEqual(await excerpts, db.excerpts(id(1), '夜风'))
    assert.deepEqual(await fresh, db.search('船笛'))
    const discarded = search.excerpts(id(0), '潮声')
    const keep = search.excerpts(id(1), '海岸')
    const latest = search.excerpts(id(0), '木船')
    assert.deepEqual(await discarded, [])
    assert.deepEqual(await keep, db.excerpts(id(1), '海岸'))
    assert.deepEqual(await latest, db.excerpts(id(0), '木船'))
    db.change(id(2), { archived: true })
    assert.deepEqual(await search.search('船笛'), [])
    const closing = search.search('潮声')
    search.close()
    assert.deepEqual(await closing, [])
  } finally {
    search.close()
  }
})

test('扫描中途发现取消时立即停止，不扫描余下书籍、不返回半份结果', (t) => {
  const db = shelf(
    t,
    Array.from({ length: 20 }, (_, i) => [i === 0 || i === 19 ? '鲸汐' : '浪'.repeat(100)]),
  )
  for (const kind of ['search', 'excerpts']) {
    let checks = 0
    const engine = new Queries(db.sql, false, () => ++checks >= 5)
    const found = kind === 'search' ? engine.search('鲸汐') : engine.excerpts('', '鲸汐')
    assert.deepEqual(found, [])
    assert(checks >= 5 && checks < 10)
  }
})

test('单册长书扫描罕见短语时每节都可取消，截断和取消后立即释放读游标', (t) => {
  const db = shelf(t, [Array.from({ length: 240 }, (_, i) => (i === 239 ? '鲸汐' : '浪') + '甲乙')])
  let checks = 0
  const engine = new Queries(db.sql, false, () => ++checks >= 20)
  assert.deepEqual(engine.search('鲸汐'), [])
  assert(checks >= 20 && checks < 30)
  assert.equal(db.search('甲乙').length, 80)
  db.sql.prepare('UPDATE content SET text=? WHERE book=? AND section=?').run('新内容', id(0), 0)
  assert.equal(db.search('新内容').length, 1)
  assert.equal(db.sql.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()?.busy, 0)
})
