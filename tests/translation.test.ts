import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { bookTranslate } from '../src/main/translate'
import {
  ZipReader,
  ZipWriter,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
} from '@zip.js/zip.js'
const f = new FixtureFolders()
afterEach(() => f.clean())
function fixture(mode: 'chinese' | 'bilingual', bad = '') {
  const dir = f.make('reader-translate-')
  const script = join(dir, 'book-translate')
  writeFileSync(
    script,
    '#!' +
      process.execPath +
      '\n' +
      String.raw`
 const fs=require('node:fs'),path=require('node:path')
 const args=process.argv.slice(2)
 fs.writeFileSync('called',JSON.stringify({args,cache:process.env.TIKTOKEN_CACHE_DIR,key:process.env.OPENROUTER_API_KEY}))
 const out=args[args.indexOf('--out-dir')+1]
 fs.mkdirSync(out,{recursive:true})
 const target=path.join(out,'《灯塔》.epub')
 const bad=${JSON.stringify(bad)}
 if(bad==='outside')fs.symlinkSync(args[0],target)
 else if(bad==='corrupt')fs.writeFileSync(target,'PK123')
 else fs.copyFileSync(args[0],target)
 console.error('[bt] glossary: 6 entries injected')
 console.error('[bt] book   : never reveal a private path')
 console.error('[bt] model  : '+(bad==='log'?'deepseek/model EXTRA sk-private':'deepseek/deepseek-v4.1-flash-1214'))
 console.error('[bt] cost   : ~$0.28 (deepseek/foo)')
 console.error('[bt] qa     : QA 覆盖 '+(bad==='low'?6:96.4)+'% · 漏译 3 · sk-private')
 console.log(target)
 `,
    { mode: 0o700 },
  )
  const input = join(dir, 'extract.epub')
  copyFileSync(resolve('dist/samples/tide.epub'), input)
  const output = join(dir, 'output.epub')
  const events: unknown[] = []
  const run = () =>
    bookTranslate(script)({
      dir,
      input,
      output,
      mode,
      signal: new AbortController().signal,
      progress: (p) => events.push(p),
    })
  return { dir, input, output, run, events }
}
for (const mode of ['chinese', 'bilingual'] as const)
  test(
    'translation wrapper ' +
      mode +
      ' keeps the glossary, QA and Chinese title, disables Telegram and filters logs',
    async () => {
      const { dir, input, output, run, events } = fixture(mode)
      const report = await run()
      assert.equal(report.coverage, 96.4)
      assert.equal(report.cost, 0.28)
      assert.equal(report.translationModel, 'deepseek/deepseek-v4.1-flash-1214')
      const calls = JSON.parse(readFileSync(join(dir, 'called'), 'utf8'))
      assert.equal(calls.args[0], input)
      assert.ok(calls.args.includes('--no-tg'))
      assert.equal(calls.args.includes('--bilingual'), mode === 'bilingual')
      assert.ok(!calls.args.includes('--no-glossary'))
      assert.ok(!calls.key)
      assert.ok(typeof calls.cache === 'string' && !calls.cache.startsWith(dir))
      assert.doesNotMatch(JSON.stringify(events), /sk-private|private path/)
      assert.ok(events.length)
      assert.deepEqual(readFileSync(output), readFileSync(input))
    },
  )
test('unrecognized model log details are never recorded as edition metadata', async () => {
  const report = await fixture('bilingual', 'log').run()
  assert.equal(report.translationModel, undefined)
  assert.doesNotMatch(JSON.stringify(report), /sk-private/)
})
test('unverified output, symbolic links and sub-threshold QA are rejected', async () => {
  for (const bad of ['outside', 'low', 'corrupt']) await assert.rejects(fixture('chinese', bad).run())
})

for (const mode of ['chinese', 'bilingual'] as const)
  test(
    'normalizes generated ' +
      mode +
      ' EPUB metadata, nav, duplicated translation IDs and secondary type without altering media',
    async () => {
      const { input, output, run } = fixture(mode)
      const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, extendedTimestamp: false })
      const text = (key: string, xml: string) => zip.add(key, new TextReader(xml))
      await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0 })
      await text(
        'META-INF/container.xml',
        '<container><rootfiles><rootfile full-path="Book/volume.opf"/></rootfiles></container>',
      )
      await text(
        'Book/volume.opf',
        '<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">a</dc:identifier><dc:identifier id="id">b</dc:identifier><dc:title>The Lantern</dc:title><dc:language>en</dc:language></metadata><manifest><item id="toc" properties="nav" href="contents.xhtml"/><item id="c" href="c.xhtml"/></manifest><spine><itemref idref="c"/></spine></package>',
      )
      const head =
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">'
      await text(
        'Book/contents.xhtml',
        head +
          '<head><title/></head><body><nav epub:type="toc" role="doc-toc"><h2/><ol><li><a href="c.xhtml#n1">灯塔</a></li></ol></nav></body></html>',
      )
      await text(
        'Book/c.xhtml',
        head +
          '<head><title>The Lantern</title></head><body><span id="p0032" epub:type="pagebreak"/>' +
          (mode === 'bilingual'
            ? '<h1 id="n1">The Lamp</h1><h1 id="n1" data-bt-dim="5" style="font-size:0.50em;color:#999;opacity:0.45;">灯 &amp; 塔</h1>' +
              '<p>Light</p><p data-bt-dim="5" data-bt-orig-style="color:#437;font-size:1.1em" style="color:#437;font-size:1.1em;font-size:0.50em;color:#999;opacity:0.45;">灯光</p>'
            : '<h1 id="n1">灯 &amp; 塔</h1>') +
          '<p><a href="#n1">见前文</a></p></body></html>',
      )
      const legacy = head + '<body><p>salt&nbsp;&mdash;water</p></body></html>'
      const incomplete = head + '<body><p>kept<br>intact</p></body></html>'
      if (mode === 'chinese') {
        await text('Book/legacy.xhtml', legacy)
        await text('Book/incomplete.xhtml', incomplete)
      }
      const image = new Uint8Array(480000).map((_, i) => i % 239)
      await zip.add('Book/plate.png', new Uint8ArrayReader(image))
      const bytes = await zip.close()
      writeFileSync(input, bytes)
      await run()
      assert.deepEqual(readFileSync(input), Buffer.from(bytes))
      const result = readFileSync(output)
      assert.equal(result.readUInt16LE(8), 0)
      assert.equal(result.readUInt16LE(28), 0)
      const reader = new ZipReader(new Uint8ArrayReader(result), { useWebWorkers: false })
      try {
        const entries = await reader.getEntries()
        assert.equal(entries[0].filename, 'mimetype')
        const file = (name: string) => {
          const entry = entries.find((x) => x.filename === name)
          assert.ok(entry && !entry.directory)
          return entry
        }
        const extract = (name: string) => file(name).getData(new TextWriter(), { checkSignature: true })
        const meta = await extract('Book/volume.opf')
        assert.equal(meta.match(/ id="id"/g)?.length, 1)
        assert.match(meta, /<dc:language>zh-Hans<\/dc:language>/)
        assert.equal(meta.includes('<dc:language>en</dc:language>'), mode === 'bilingual')
        const nav = await extract('Book/contents.xhtml')
        assert.match(nav, /<title>目录<\/title>/)
        assert.match(nav, /<h2>目录<\/h2>/)
        assert.ok(nav.includes('c.xhtml#n1'))
        const chapter = await extract('Book/c.xhtml')
        assert.equal(chapter.match(/id="n1"/g)?.length, 1)
        assert.ok(chapter.includes('id="p0032"') && chapter.includes('href="#n1"'))
        assert.ok(chapter.includes('灯 &amp; 塔'))
        assert.ok(chapter.includes('lang="zh-Hans"'))
        assert.doesNotMatch(chapter, /opacity:0.45|font-size:0.50em/)
        if (mode === 'chinese') {
          assert.equal(await extract('Book/legacy.xhtml'), legacy)
          assert.equal(await extract('Book/incomplete.xhtml'), incomplete)
        } else {
          assert.equal(chapter.match(/data-yebian-translation="1"/g)?.length, 2)
          assert.ok(chapter.includes('style="color:#437;font-size:1.1em"'))
          assert.doesNotMatch(chapter, /data-bt-/)
        }
        assert.deepEqual(
          await file('Book/plate.png').getData(new Uint8ArrayWriter(), { checkSignature: true }),
          image,
        )
      } finally {
        await reader.close()
      }
    },
  )
