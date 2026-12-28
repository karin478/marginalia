import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { textMap, cleanDocument, safeMarkdown } from '../src/ui/text'
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://test.invalid' })
Object.assign(globalThis, {
  document: dom.window.document,
  window: dom.window,
  DOMParser: dom.window.DOMParser,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Range: dom.window.Range,
  Element: dom.window.Element,
})
test('nested emphasis, links and Chinese paragraphs map in both directions without touching the DOM', () => {
  const doc = new DOMParser().parseFromString(
    '<p>字<em>里</em>行间。</p>\n <p>下<a href="#note">一</a>句。<br>完</p>',
    'text/html',
  )
  const root = cleanDocument(doc)
  const map = textMap(root)
  assert.equal(map.text, '字里行间。\n下一句。\n完')
  const r = map.range(1, 8)!
  assert.equal(r.toString().replace(/\s/g, ''), '里行间。下一')
  assert.deepEqual(map.offsets(r), [1, 8])
  assert.equal(root.querySelector('a')?.dataset.jump, '#note')
  const r2 = document.createRange()
  r2.selectNodeContents(root)
  assert.deepEqual(map.offsets(r2), [0, map.text.length])
})
test('pair translations without accepting styles or changing text offsets from an EPUB', () => {
  const root = cleanDocument(
    new DOMParser().parseFromString(
      '<h2>A</h2><h2 data-yebian-translation="1">甲</h2><p>B</p><p style="opacity:0.45" data-bt-dim="5">乙</p><span data-yebian-translation="1">C</span><p data-yebian-translation="2">丙</p>',
      'text/html',
    ),
  )
  assert.deepEqual(
    Array.from(root.querySelectorAll('[data-translation="1"]'), (el) => el.localName),
    ['h2', 'p'],
  )
  assert.equal(root.querySelector('[style],[data-bt-dim],[data-yebian-translation]'), null)
  assert.equal(textMap(root).text, 'A\n甲\nB\n乙\nC\n丙')
})
test('never import external code, network assets, style or privileged controls', () => {
  const doc = new DOMParser().parseFromString(
    '<base href="https://invalid/"><div style="position:fixed" id="root" class="toolbar" data-action="ask"><input><img src="https://track.invalid" onerror="bad()"><img src="fig.png"><script>x</script><iframe src="file:/"></iframe><form>问</form><a href="javascript:evil">X</a></div>',
    'text/html',
  )
  const root = cleanDocument(doc)
  assert.equal(
    root.querySelectorAll(
      'script,input,iframe,form,[src],[style],[class],[id],[data-action],[data-jump],[onerror]',
    ).length,
    0,
  )
  assert.equal(root.querySelectorAll('[data-asset]').length, 1)
  assert.equal(root.querySelector('img')?.dataset.asset, 'fig.png')
  assert.equal(root.querySelector('div')?.dataset.anchor, 'root')
  const html = safeMarkdown('**真的** [1] [2] [Z](javascript:void) <img onerror="bad" src="https://bad">', 1)
  assert.match(html, /strong/)
  assert.equal((html.match(/data-cite=/g) ?? []).length, 1)
  assert.doesNotMatch(html, /onerror|javascript:|<img|href=/)
})
test('SVG pages become passive images and keep searchable glyphs, never app markup or remote assets', async () => {
  const { rasterSource } = await import('../src/ui/graphics')
  const svg = new DOMParser().parseFromString(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 900"><style>.st{fill:url(#paint)} @import "https://x";</style><script>bad()</script><image href="https://bad/track"/><foreignObject><iframe/></foreignObject><path id="x" onclick="bad()" d="M1 1L2 2"/><text x="3">岛屿</text></svg>',
    'image/svg+xml',
  ).documentElement
  const { data, text } = await rasterSource(svg, async () => null)
  assert.doesNotMatch(data, /script|onclick|https:|iframe|foreignObject/)
  assert.match(data, /viewBox="0 0 800 900"/)
  assert.equal(text, '岛屿')
})
test('ebook footnotes retain a safe reference and an exact body without the next note or a backlink', async () => {
  const { noteTarget } = await import('../src/ui/text')
  const book = new DOMParser().parseFromString(
    '<p>参考<a epub:type="noteref" href="#n7">七</a>。</p><aside role="doc-footnote" id="n7"><p>先观潮。</p><p>再看影子。<a role="doc-backlink" href="#a">↩</a></p></aside><aside id="n8">保密</aside><a href="#page" data-footnote="1">普通</a>',
    'text/html',
  )
  const root = cleanDocument(book)
  assert.equal(root.querySelector<HTMLElement>('[data-note-ref]')?.dataset.jump, '#n7')
  assert.equal(root.querySelectorAll('[data-note-ref]').length, 1)
  const p = noteTarget(root, 'n7', 3, '注释')!
  assert.equal(p.text, '先观潮。\n再看影子。')
  assert.equal(p.text, textMap(root).text.slice(p.start, p.end))
  assert.equal(noteTarget(root, 'missing', 3, '注释'), null)
})
test('native EPUB mathematics preserve fractions and superscripts, exclude active markup and hidden annotations from the text index', () => {
  const doc = new DOMParser().parseFromString(
    '<p>原式 <math display="block"><semantics><mfrac style="color:red" onclick="bad()"><msup><mi>x</mi><mn>2</mn></msup><mn>3</mn></mfrac><annotation encoding="application/x-tex">不要带隐藏提示</annotation><annotation-xml encoding="text/html"><img src="https://bad"></annotation-xml></semantics></math></p>',
    'text/html',
  )
  const root = cleanDocument(doc)
  assert.equal(root.querySelector('math')?.namespaceURI, 'http://www.w3.org/1998/Math/MathML')
  assert.ok(root.querySelector('math mfrac msup mi'))
  assert.equal(root.querySelector('math')?.getAttribute('display'), 'block')
  assert.equal(root.querySelectorAll('annotation,annotation-xml,img,[style],[onclick]').length, 0)
  assert.equal(textMap(root).text, '原式 x23')
})
test('answers render TeX as passive mathematical notation, keeping citations, code examples and currency distinct', () => {
  const value =
    '分数 \\(\\frac{x^2}{3}\\) [1]。\\[\\sqrt{y}\\] 和 $$z_{1}$$ 与 $E=mc^2$。价格 $12 和 $20。代码 ' +
    '\x60$x^2$\x60'
  const box = document.createElement('div')
  box.innerHTML = safeMarkdown(value, 3)
  assert.equal(box.querySelectorAll('math').length, 4)
  assert.equal(box.querySelectorAll('math[display=block]').length, 2)
  assert.ok(box.querySelector('mfrac msup') && box.querySelector('msqrt') && box.querySelector('msub'))
  assert.equal(box.querySelectorAll('[data-cite]').length, 1)
  assert.equal(box.querySelector('code')?.textContent, '$x^2$')
  assert.match(box.textContent!, /价格 \$12 和 \$20/)
  assert.equal(box.querySelectorAll('annotation,annotation-xml').length, 0)
})
test('an equation may not create live links, new controls, CSS or fake citation buttons', () => {
  const bad =
    '\\(\\href{javascript:evil}{[2]}\\) $$\\includegraphics{https://bad}$$ \\(\\htmlStyle{color:red}{x}\\) \\(f[1]=x\\)'
  const box = document.createElement('div')
  box.innerHTML = safeMarkdown(bad, 3)
  assert.equal(box.querySelectorAll('a,button,img,[style],[onerror],[href],script,annotation').length, 0)
  assert.ok(box.textContent!.includes('x'))
})

test('citation buttons follow rendered quotes through emphasis, code, formula and saved answer headings', async () => {
  const { renderAnswer } = await import('../src/ui/text')
  const text = '渡船停航的第七天。旧桥北侧的邮筒里，多出一封没有邮票的信。'
  const refs = [{ section: 3, start: 13, end: 13 + text.length, title: '潮汐来信', text }]
  const raw =
    '**哪两条线索？**\n\n`“这是错误指向的句子” [97]` 与 $x[89]$。\n\n“**旧桥北侧**的邮筒里” [1]。\n\n**“一封没有邮票的信”** [1]。“书里没有这样的句子” [1]。还有 [9]。<span data-at="1" data-cite="2">x</span>'
  const view = renderAnswer(raw, refs)
  const box = document.createElement('div')
  box.innerHTML = view.html
  const buttons = [...box.querySelectorAll<HTMLElement>('[data-cite]')]
  assert.equal(buttons.length, 3)
  assert.deepEqual(
    view.checks.map((c) => c.status),
    ['match', 'match', 'absent'],
  )
  assert.deepEqual(view.invalid, [9])
  assert.deepEqual(
    buttons.map((b) => view.resolve(b)?.text),
    ['旧桥北侧的邮筒里', '一封没有邮票的信', text],
  )
  assert.equal(view.resolve(box.querySelector('span')!), undefined)
})

test('inline spaces around line breaks survive without adding whitespace between paragraphs', () => {
  const html = '<p><em>Moby</em>\n<b>Dick</b></p>\n<p>Next</p>'
  const doc = new DOMParser().parseFromString(html, 'text/html')
  assert.equal(textMap(cleanDocument(doc)).text, 'Moby Dick\nNext')
})
test('UTF-16 with BOM preserves the opening character in both byte orders', async () => {
  const { decodeBookText } = await import('../src/ui/volume')
  assert.equal(decodeBookText(Buffer.from('\ufeff第一页。', 'utf16le')), '第一页。')
  assert.equal(decodeBookText(Buffer.from('\ufeff第一页。', 'utf16le').swap16()), '第一页。')
})
test('a stale or failed switch cannot release the current book; one bad section cannot hide later results', async () => {
  const { Catalog } = await import('../src/ui/volume')
  const original = window.reader
  const indexed: number[] = []
  const a = { id: 'a', title: 'A', format: 'TXT' } as import('../src/core/types').Book
  const b = { ...a, id: 'b' }
  const changes: any[] = []
  ;(window as any).reader = {
    async bytes(id: string) {
      if (id === 'b') throw Error('missing')
      return new TextEncoder().encode('第一章 铜钟\n第二章 航线\n第三章 临岸')
    },
    async change(_id: string, p: any) {
      changes.push(p)
      return { ...a, ...p }
    },
    async describe() {
      return a
    },
    async index(_id: string, rows: any[]) {
      indexed.push(...rows.map((r) => r.section))
    },
  }
  try {
    const c = new Catalog(
      () => {},
      () => {},
    )
    const current = await c.get(a)
    c.select('a')
    let closed = 0
    current.close = () => {
      closed++
    }
    await assert.rejects(
      c.visit(b, async () => true),
      /missing/,
    )
    assert.equal(await c.visit(a, async () => false), undefined)
    assert.equal(await c.get(a), current)
    assert.equal(closed, 0)
    current.known.delete(1)
    current.load = async () => {
      throw Error('bad part')
    }
    await c.prepare(a)
    assert.deepEqual(indexed, [0, 2])
    assert.match(changes.at(-1).problem, /2/)
  } finally {
    ;(window as any).reader = original
  }
})
test('only fenced mermaid blocks retain diagram semantics and source remains inert', () => {
  const source = '\x60\x60\x60mermaid\nflowchart LR\n A[云] --> B[海]\n\x60\x60\x60'
  const box = document.createElement('div')
  box.innerHTML = safeMarkdown(source + '\n<p class="answer" onclick="alert(1)">例子</p>', 0)
  assert.equal(
    box.querySelector('pre code.language-mermaid')?.textContent?.trim(),
    'flowchart LR\n A[云] --> B[海]',
  )
  assert.equal(box.querySelector('[onclick],.answer'), null)
  const doc = new DOMParser().parseFromString(
    '<pre><code class="language-mermaid">graph LR;A-->B</code></pre>',
    'text/html',
  )
  assert.ok(cleanDocument(doc).querySelector('pre code.language-mermaid'))
})

test('live OCR source mapping keeps the PDF page label, precision of a selection and offset of the highlight when the edition omits headers', async () => {
  const { scanMap, scanPassage, readingRange } = await import('../src/ui/pdf-map')
  const { locationLabel } = await import('../src/core/reading')
  const root = document.createElement('div')
  root.dataset.scan = 'true'
  root.innerHTML = '<span>3 研究</span><br><span>前提是否充</span><br><span>分？</span>'
  const section = { title: '第 25 页 · EPUB', text: '前提是否充分？', ocr: true }
  const m = scanMap(root, () => section)
  const p = scanPassage(m, 24, section, 8, 12)
  assert.equal(p.text, '否充分')
  assert.equal(p.start, 3)
  assert.equal(p.end, 6)
  assert.equal(p.ocr, true)
  assert.equal(locationLabel(p), '第 25 页')
  assert.equal(readingRange(m, p)?.toString(), '否充分')
  assert.equal(readingRange(m, { start: 2, end: 4 })?.toString(), '是否')
  const unmapped = scanPassage(m, 24, section, 0, 4)
  assert.equal(unmapped.text, '3 研究')
  assert.equal(readingRange(m, unmapped)?.toString(), '3 研究')
  assert.equal(readingRange(m, { start: 0, end: 2, text: '没有' }), null)
})

test('journal preview converts only valid reading links to local controls, never web links, raw buttons or fenced code', () => {
  const url = 'yebian://read/' + '7'.repeat(64) + '?section=1&start=0&end=13'
  const source =
    '[核对选文](' +
    url +
    ') [外链](https://example.org) [无效](yebian://read/x) <button data-reader="' +
    url +
    '">伪按钮</button>\n\n~~~md\n[不跳转](' +
    url +
    ')\n~~~'
  const box = document.createElement('div')
  box.innerHTML = safeMarkdown(source, 0, true)
  assert.equal(box.querySelectorAll('button').length, 1)
  assert.equal(box.querySelector('button')!.dataset.reader, url)
  assert.equal(box.querySelector('button')!.textContent, '核对选文')
  assert.equal(box.querySelectorAll('a,[href],[src],script').length, 0)
  box.innerHTML = safeMarkdown(source, 0)
  assert.equal(box.querySelectorAll('a,button,[data-reader],[href]').length, 0)
})
