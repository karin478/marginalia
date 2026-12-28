import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ZipWriter, Uint8ArrayWriter, TextReader } from '@zip.js/zip.js'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { localBooks } from '../src/main/dialog'
import { PdfPages } from '../src/main/pdf-pages'
import type { Book } from '../src/core/types'

const folders = new FixtureFolders()
afterEach(() => folders.clean())
const marker = (n: number) =>
  '<span id="p' +
  String(n).padStart(4, '0') +
  '" role="doc-pagebreak" title="' +
  n +
  '">原 PDF 第 ' +
  n +
  ' 页</span>'
async function setup() {
  const root = folders.make('reader-original-')
  const file = join(root, '港口.pdf')
  writeFileSync(file, '%PDF-1.6\n原文')
  const db = new Library(join(root, 'profile'))
  const pdf = await db.ingest(file)
  db.describe(pdf.id, { count: 4, title: '港口', author: '', cover: '', problem: '' })
  db.index(
    pdf.id,
    ['内嵌原文', '', '手动识别', ''].map((text, i) => ({
      section: i,
      text,
      title: '第 ' + (i + 1) + ' 页',
      ocr: i === 2,
    })),
  )
  const make = async (
    word: string,
    changes: Partial<Book['scan']> = {},
    bad = false,
    aux = false,
    plate = false,
  ) => {
    const path = join(root, word + '.epub')
    const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
    const write = (file: string, text: string) => zip.add(file, new TextReader(text))
    await write(
      'META-INF/container.xml',
      '<container><rootfiles><rootfile full-path="EPUB/package.opf"/></rootfiles></container>',
    )
    await write(
      'EPUB/package.opf',
      '<package><manifest><item id="a" href="c0001.xhtml"/><item id="b" href="c0004.xhtml"/><item id="x" href="appendix.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b" linear="' +
        (aux ? 'no' : 'yes') +
        '"/><itemref idref="x" linear="no"/></spine></package>',
    )
    await write(
      'EPUB/c0004.xhtml',
      '<html><body>' +
        marker(4) +
        (plate
          ? '<h2>第1章</h2><div class="picture"><img src="p4.jpg" alt="第1章"/></div>'
          : '<p>末页' + word + '</p>') +
        '</body></html>',
    )
    await write(
      'EPUB/c0001.xhtml',
      '<html><head><title>标题</title></head><body>' +
        marker(1) +
        '<p>跳过甲。' +
        marker(bad ? 3 : 2) +
        '跨<b>页</b> &amp; ' +
        word +
        '</p><script>恶意内容</script><p hidden="hidden">隐藏段落</p><aside>注释。</aside>' +
        marker(3) +
        '第三页</body></html>',
    )
    await write('EPUB/appendix.xhtml', '<html><body>附录不应串入</body></html>')
    writeFileSync(path, await zip.close())
    return db.ingest(path, false, {
      source: pdf.id,
      pages: 4,
      language: 'zh',
      paired: false,
      review: [],
      alerts: [],
      plates: 0,
      variants: 0,
      ...changes,
    })
  }
  return { root, db, pdf, make, pages: new PdfPages(db) }
}

test('PDF questions reuse the matching original-language EPUB by exact page even on existing empty index rows', async () => {
  const { db, make, pdf, pages } = await setup()
  await make('傍晚')
  const entries = await pages.prepare(pdf.id, 4)
  assert.equal(entries.find((x) => x.section === 1)?.text, '跨页 & 傍晚\n注释。')
  const all = db.content(pdf.id)
  assert.deepEqual(
    all.map((x) => x.text),
    ['内嵌原文', '跨页 & 傍晚\n注释。', '手动识别', '末页傍晚'],
  )
  assert.equal(all[1].ocr, true)
  assert.match(all[1].title, /第 2 页.*EPUB/)
  const tools = localBooks(db.sql)
  assert.deepEqual(
    tools.outline(pdf.id).map((x) => x.section),
    [0, 1, 2, 3],
  )
  assert.equal(tools.excerpt(pdf.id, 1, 0)?.text, all[1].text)
  assert.deepEqual(
    tools.search(pdf.id, '傍晚').map((x) => x.section),
    [1, 3],
  )
  db.index(pdf.id, [{ title: '第 2 页', section: 1, text: '' }])
  assert.equal(db.content(pdf.id)[1].text, all[1].text)
  assert.equal(db.content(pdf.id, true)[1].text, '')
  assert.deepEqual(await pages.prepare(pdf.id, 4), entries)
  db.close()
})
test('proof edition supersedes the first conversion. Archived, translated and malformed books never leak into a PDF', async () => {
  const { db, make, pdf, pages } = await setup()
  await make('译文', { translation: 'bilingual' })
  await make('翻译', { target: 'zh-Hans', language: 'en' })
  await make('页数不符', { pages: 5 })
  await make('无效锚点', {}, true)
  assert.equal((await pages.prepare(pdf.id, 4)).length, 0)
  const old = await make('通读')
  assert.equal((await pages.prepare(pdf.id, 4)).at(-1)?.text, '末页通读')
  const better = await make('校读', { profile: 'proof' })
  await pages.prepare(pdf.id, 4)
  assert.equal(db.content(pdf.id)[3].text, '末页校读')
  db.change(better.id, { archived: true })
  assert.equal(localBooks(db.sql).search(pdf.id, '校读').length, 0)
  await pages.prepare(pdf.id, 4)
  assert.equal(db.content(pdf.id)[3].text, '末页通读')
  db.change(old.id, { archived: true })
  await pages.prepare(pdf.id, 4)
  assert.equal(db.content(pdf.id)[3].text, '')
  await assert.rejects(pages.prepare(better.id, 4))
  await assert.rejects(pages.prepare(pdf.id, 5))
  db.close()
})
test('no existing PDF index required. Page geometry survives restarts without contaminating native text', async () => {
  const { db, pdf, root, make, pages } = await setup()
  db.sql.prepare('DELETE FROM content WHERE book=? AND section=3').run(pdf.id)
  const lines = [{ text: '图层内容', box: [0.1, 0.14, 0.7, 0.19] as [number, number, number, number] }]
  pages.remember(pdf.id, 3, lines)
  pages.remember(pdf.id, 0, lines)
  assert.equal(localBooks(db.sql).excerpt(pdf.id, 3, 0)?.text, '图层内容')
  assert.equal(db.content(pdf.id)[0].text, '内嵌原文')
  assert.throws(() => pages.remember(pdf.id, 4, lines))
  assert.throws(() => pages.remember(pdf.id, 1, [{ text: 'bad', box: [0, 0, Infinity, 1] }]))
  const ed = await make('校读', { profile: 'proof' })
  await pages.prepare(pdf.id, 4)
  assert.equal(db.content(pdf.id)[3].text, '末页校读')
  db.close()
  const reopened = new Library(join(root, 'profile'))
  const after = new PdfPages(reopened)
  assert.deepEqual(after.layout(pdf.id, 3), lines)
  assert.equal(reopened.content(pdf.id)[3].text, '末页校读')
  reopened.change(ed.id, { archived: true })
  assert.equal(reopened.content(pdf.id)[3].text, '图层内容')
  reopened.close()
})
test('a numbered scan appendix can be nonlinear without invalidating every body page or admitting unrelated image appendices', async () => {
  const { db, pdf, pages, make } = await setup()
  await make('正文', { profile: 'proof' }, false, true)
  assert.equal((await pages.prepare(pdf.id, 4)).at(-1)?.text, '末页正文')
  db.close()
})

test('an EPUB heading followed by a page image cannot hide the original scan contents', async () => {
  const { db, pdf, pages, make } = await setup()
  await make('目录', {}, false, false, true)
  const scan = '注释的具体内容在图片里。'
  assert.equal(
    (await pages.prepare(pdf.id, 4)).some((r) => r.section === 3),
    false,
  )
  pages.remember(pdf.id, 3, [{ text: scan, box: [0.1, 0.1, 0.85, 0.26] }])
  assert.equal(db.content(pdf.id)[3].text, scan)
  assert.equal(localBooks(db.sql).excerpt(pdf.id, 3, 0)?.text, scan)
  assert.equal((await pages.prepare(pdf.id, 4)).at(-1)?.text, scan)
  db.close()
})

test('a scan with just an embedded folio can be queried through its OCR and keeps its unchanged native cache', async () => {
  const { db, pdf, pages } = await setup()
  db.index(pdf.id, [{ section: 3, title: '第 4 页', text: '— 4 —' }])
  assert.equal(db.content(pdf.id)[3].text, '— 4 —')
  pages.remember(pdf.id, 3, [{ text: '港口有三艘船。', box: [0.2, 0.2, 0.66, 0.26] }])
  assert.equal(db.content(pdf.id)[3].text, '港口有三艘船。')
  assert.equal(db.content(pdf.id, true)[3].text, '— 4 —')
  assert.equal(localBooks(db.sql).excerpt(pdf.id, 3, 0)?.text, '港口有三艘船。')
  db.close()
})
test('source refresh follows PDF text changes, never a repeated page read or a hidden OCR fallback', async (t) => {
  const { db, pdf, make } = await setup()
  t.after(() => db.close())
  const changes: string[] = []
  const pages = new PdfPages(db, undefined, (id) => changes.push(id))
  const lines = [{ text: '港口的船长', box: [0.2, 0.1, 0.9, 0.2] as [number, number, number, number] }]
  pages.remember(pdf.id, 0, lines)
  pages.remember(pdf.id, 1, [])
  assert.deepEqual(changes, [])
  pages.remember(pdf.id, 1, lines)
  assert.deepEqual(changes, [pdf.id])
  pages.remember(pdf.id, 1, lines)
  await pages.prepare(pdf.id, 4)
  assert.deepEqual(changes, [pdf.id])
  await make('傍晚')
  await pages.prepare(pdf.id, 4)
  assert.deepEqual(changes, [pdf.id, pdf.id])
  await pages.prepare(pdf.id, 4)
  pages.remember(pdf.id, 1, [])
  assert.deepEqual(changes, [pdf.id, pdf.id])
})
