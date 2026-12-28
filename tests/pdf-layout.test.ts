import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { streamLayout, streamPosition, streamWindow } from '../src/core/pdf-layout'
test('keep adjacent mixed-size pages separated, respect rotation and preserve the point through measurement', () => {
  const pages = streamLayout(
    3,
    760,
    680,
    1,
    false,
    0,
    new Map([
      [0, 1.4],
      [1, 0.65],
      [2, 1.3],
    ]),
  )
  assert.equal(pages[0].width, 700)
  assert.equal(pages[0].height, 980)
  assert.ok(pages[1].top > pages[0].top + pages[0].height)
  assert.equal(pages[1].height, 455)
  const pos = streamPosition(pages, pages[1].top + pages[1].height / 2, 680)
  assert.equal(pos.section, 1)
  assert.ok(Math.abs(pos.local - 0.5) < 0.002)
  const fit = streamLayout(
    3,
    760,
    680,
    1,
    true,
    90,
    new Map([
      [0, 1.4],
      [1, 0.65],
    ]),
  )
  assert.ok(fit.every((x) => x.height <= 614 && x.width <= 700))
  assert.ok(fit[0].width > fit[0].height)
  assert.ok(fit[1].width < fit[1].height)
})
test('virtualized page windows never allocate an entire large volume, include the current viewport and never wrap around', () => {
  const slots = streamLayout(5000, 880, 700, 1, false, 0, new Map())
  const top = slots[4212].top + 300
  const window = streamWindow(slots, top, 700)
  assert.ok(window.includes(4212) && window.includes(4213) && window.length <= 6)
  assert.equal(streamPosition(slots, top, 700).section, 4212)
  assert.equal(streamWindow(slots, 0, 700)[0], 0)
  assert.equal(streamWindow(slots, slots.at(-1)!.top, 700).at(-1), 4999)
})

test('continuous scrolling is the default with directional look-ahead and bounded live canvases', async () => {
  const { defaultPrefs } = await import('../src/core/types')
  assert.equal(defaultPrefs.continuous, true)
  const slots = streamLayout(300, 820, 650, 1, false, 0, new Map())
  const down = streamWindow(slots, slots[89].top + 12, 650, 1)
  assert.ok(down.includes(92) && down.includes(88) && down.length <= 7)
  const up = streamWindow(slots, slots[89].top + 12, 650, -1)
  assert.ok(up.includes(86) && up.includes(90) && up.length <= 7)
})
test('unmount aborts in-flight PDF.js work and ignores future aborts after completion', async () => {
  const { renderUntil } = await import('../src/core/pdf-layout')
  const s = new AbortController()
  let cancels = 0
  let fail!: (e: Error) => void
  const p = new Promise<void>((_, reject) => {
    fail = reject
  })
  await renderUntil(
    {
      promise: Promise.resolve(),
      cancel() {
        cancels += 100
      },
    },
    s.signal,
  )
  const busy = renderUntil(
    {
      promise: p,
      cancel() {
        cancels++
        fail(new Error('cancelled'))
      },
    },
    s.signal,
  )
  s.abort()
  await assert.rejects(busy)
  assert.equal(cancels, 1)
})

test('dominant PDF page stays selected after a cover-to-text height correction on a long fling', () => {
  const pages = streamLayout(
    682,
    953,
    770,
    1,
    false,
    0,
    new Map([
      [0, 1.38],
      [54, 1.472],
      [55, 1.472],
    ]),
  )
  const edge = pages[55].top
  // The screen shows ~650 px of page 56 with just a sliver of page 55 on top.
  for (const shift of [102, 124, 170, 270]) assert.equal(streamPosition(pages, edge - shift, 770).section, 55)
  assert.equal(streamPosition(pages, edge - 545, 770).section, 54)
  const short = streamLayout(5, 520, 1040, 1, false, 0, new Map([[0, 0.3]]))
  assert.equal(streamPosition(short, short[1].top, 1040).section, 1)
})

test('invisible and displayed PDF text share offsets even for empty lines and structural items', async () => {
  const { pdfText } = await import('../src/core/pdf-layout')
  const empty = { str: '', hasEOL: true }
  const input = [
    empty,
    { type: 'beginMarkedContent' },
    { str: '三', hasEOL: false },
    { str: '点', hasEOL: true },
    empty,
    { str: '水', hasEOL: true },
    { type: 'endMarkedContent' },
  ]
  assert.equal(pdfText(input), '三点\n水')
  assert.equal(pdfText([{ str: 'A\n\nB', hasEOL: true }, empty, { str: '', hasEOL: false }]), 'A\n\nB')
})

test('live image text uses the same unrotated coordinates for all page angles', async () => {
  const { rotatedLine } = await import('../src/core/pdf-layout')
  const line: [number, number, number, number] = [0.1, 0.2, 0.5, 0.25]
  const box = (angle: number) => {
    const { left, top, width, height } = rotatedLine(line, 300, 600, angle)
    return [left, top, width, height].map(Math.round)
  }
  assert.deepEqual(box(0), [30, 120, 120, 30])
  assert.deepEqual(box(90), [240, 60, 240, 15])
  assert.deepEqual(box(180), [270, 480, 120, 30])
  assert.deepEqual(box(270), [60, 540, 240, 15])
  assert.deepEqual(box(-90), box(270))
})
test('scanned selections preserve the PDF section, exact source offsets and OCR provenance across line wrapping', async () => {
  const { matchPage } = await import('../src/core/pdf-align')
  const original = '正文。认识论（epistemology）研究知识。\n边注：关于知识。'
  const visual = '4 做哲学\n边注：关于知识。\n正文。认识论(epistemology)研究知\n识。'
  const projection = matchPage(visual, original)
  const scan = visual.indexOf('认识论')
  const ref = projection.toBook(scan, visual.length)
  assert.equal(original.slice(ref!.start, ref!.end), '认识论（epistemology）研究知识。')
  const start = original.indexOf('边注')
  const target = projection.toPage(start, original.length)
  assert.equal(visual.slice(target!.start, target!.end), '边注：关于知识。')
  assert.equal(projection.toBook(0, 5), null, 'page headers outside the original must not point to body text')
})
test('scanned selections map short repeated words by their line context without inventing an offset for an absent quote', async () => {
  const { matchPage } = await import('../src/core/pdf-align')
  const raw = '引言\n从知识到知识的过程。\n元问题是知识何以可能。'
  const original = '引言\n从知识到知识的过程。元问题是，知识何以可能。'
  const projection = matchPage(raw, original)
  const n = raw.lastIndexOf('知识'),
    k = original.lastIndexOf('知识')
  assert.deepEqual(projection.toBook(n, n + 2), { start: k, end: k + 2 })
  assert.deepEqual(projection.toPage(k, k + 2), { start: n, end: n + 2 })
  assert.equal(matchPage('大海', '港口').toPage(0, 2), null)
})

test('an original-language page can correct isolated Han misreads, preserving spacing, figures, punctuation, ambiguous lines and immutable OCR', async () => {
  const { alignScannedLines } = await import('../src/core/pdf-align')
  const row = (text: string): import('../src/core/pdf-layout').ScanLine => ({ text, box: [0, 0, 1, 1] })
  const lines = [
    row('（一） 在字宙中的位置。宇宙是什么？'),
    row('一共支付了200元用于购买十一件物品。'),
    row('图书编号'),
    row('我喜欢天上的星星，也喜欢天上的明亮月光。'),
  ]
  const original =
    '(一)在宇宙中的位置。宇宙是什么？一共支付了300元用于购买十一件物品。图书编好。我喜欢海上的星星，也喜欢天上的明亮月光。我喜欢山上的星星，也喜欢天上的明亮月光。'
  const result = alignScannedLines(lines, original)
  assert.equal(result[0].text, '（一） 在宇宙中的位置。宇宙是什么？')
  assert.equal(lines[0].text.includes('字'), true)
  assert.deepEqual(result[0].box, lines[0].box)
  assert.deepEqual(result.slice(1), lines.slice(1))
})
test('out-of-edition OCR selections never pull in an unrelated paragraph at the same offset', async () => {
  const { surroundings } = await import('../src/core/reading')
  const pages = [{ title: '第 1 页 · EPUB', text: '与页眉无关的正文内容。', ocr: true }]
  const quote = { title: '第 1 页', text: '页眉', section: 0, start: 0, end: 2, ocr: true }
  assert.deepEqual(surroundings(pages, [quote], 50), [])
  assert.equal(surroundings(pages, [{ ...quote, start: 1, end: 3 }], 50).length, 2)
})
