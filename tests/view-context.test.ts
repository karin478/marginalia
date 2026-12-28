import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makePrompt, findEvidence } from '../src/core/reading'
import { discoveryWindow } from '../src/core/discovery'
import type { Context, ReadingView } from '../src/core/types'

const visible = '船长摘下眼镜，仔细地看了三遍。'
const before = '上页线索，'
const after = '后页答案，凶手另有其人。'
const sections = [
  { title: '前页', text: '锚点之外' },
  { title: '章名也可能泄露答案', text: before + visible + after },
]
const view: ReadingView = {
  section: 1,
  total: 2,
  format: 'EPUB',
  start: before.length,
  end: before.length + visible.length,
  page: 2,
  pages: 3,
  progress: 0.52,
}
const selected = { section: 0, title: '不要传此标题', start: 0, end: 2, text: '锚点' }
const base = { section: 1, sections, offset: 0, pins: [], question: '我现在这一页写了什么？', view }
const context: Context = {
  title: '我的书',
  question: base.question,
  scope: 'selection',
  mode: 'strict',
  history: [{ provider: 'codex', question: '旧问题', answer: '旧答案', refs: [], created: 1 }],
  refs: [selected],
  view,
}

test('a current page is explicit metadata, never confused with the source page, title, notes or previous turns', () => {
  for (const scope of ['selection', 'notes', 'read'] as const) {
    const prompt = makePrompt({ ...context, scope })
    assert.match(prompt, /当前阅读位置.*第 2 节.*本节第 2 .*共 3 页/)
    assert.match(prompt, /52%/)
    assert.match(prompt, /"位置":"第 1 节"/)
    assert.doesNotMatch(prompt, /旧答案|此标题|船长|后页答案|泄露/)
    assert.doesNotMatch(makePrompt({ ...context, scope, view: undefined }), /当前阅读位置/)
  }
  const pdf = makePrompt({ ...context, view: { ...view, format: 'PDF', section: 14, total: 83 } })
  assert.match(pdf, /当前阅读位置.*PDF.*第 15 页.*共 83 页/)
  assert.doesNotMatch(pdf, /本节第/)
})
test('the visible page has priority over off-screen context, a narrow scope has no pins or history, and search obeys the page', () => {
  const nearby = findEvidence({ ...base, scope: 'nearby' })
  assert.equal(nearby.refs[0].text, visible)
  assert.equal(nearby.refs[0].start, before.length)
  assert.ok(nearby.refs.slice(1).some((x) => x.text.includes('上页线索')))
  const refs = findEvidence({ ...base, pins: [selected], scope: 'screen' }).refs
  assert.deepEqual(
    refs.map((x) => x.text),
    [visible],
  )
  const prompt = makePrompt({ ...context, scope: 'screen', refs })
  assert.match(prompt, /本屏正文/)
  assert.doesNotMatch(prompt, /旧答案|上页线索|后页答案|另有其人|泄露|锚点/)
  const window = discoveryWindow(sections, 'screen', 1, 0, undefined, view)
  assert.equal(window.length, 1)
  assert.equal(window[0].text, visible)
  assert.equal(window[0].offset, before.length)
  assert.equal(window[0].actual, 1)
  assert.equal(findEvidence({ ...base, scope: 'screen', view: { ...view, section: 0 } }).refs.length, 0)
  assert.equal(findEvidence({ ...base, scope: 'screen', view: undefined }).refs.length, 0)
})
test('PDF page mode uses a physical page, including OCR or zoom, and never borrows from other pages', () => {
  const refs = findEvidence({ ...base, scope: 'screen', view: { ...view, format: 'PDF' } }).refs
  assert.equal(refs.length, 1)
  assert.equal(refs[0].text, sections[1].text)
  assert.equal(refs[0].start, 0)
  const near = findEvidence({ ...base, scope: 'nearby', view: { ...view, format: 'PDF' } }).refs
  assert.deepEqual(
    near.map((p) => p.text),
    [sections[1].text],
  )
  const blank = findEvidence({
    ...base,
    sections: [sections[0], { title: '第 2 页', text: '' }],
    scope: 'screen',
    view: { ...view, format: 'PDF' },
  })
  assert.equal(blank.refs.length, 0)
})

test('PDF material labels stay accurate with position sharing off and partial selections on the current page', () => {
  const pdfSections = [sections[0], { ...sections[1], title: '第 2 页' }]
  const pdfView: ReadingView = { ...view, format: 'PDF' }
  const { refs } = findEvidence({ ...base, sections: pdfSections, scope: 'screen', view: pdfView })
  const without = makePrompt({ ...context, view: undefined, scope: 'screen', refs })
  assert.match(without, /范围 本页正文/)
  assert.match(without, /"范围":"本页正文"/)
  assert.doesNotMatch(without, /本屏|当前阅读位置/)
  const pins = [{ ...refs[0], start: before.length, end: before.length + visible.length, text: visible }]
  const near = findEvidence({ ...base, sections: pdfSections, scope: 'nearby', view: pdfView, pins })
  const prompt = makePrompt({ ...context, scope: 'nearby', view: pdfView, refs: near.refs })
  const excerpt = prompt.split('\n').find((l) => l.includes('"材料":"' + visible + '"'))
  assert.ok(excerpt)
  assert.doesNotMatch(excerpt, /本页正文/)
  const full = findEvidence({ ...base, sections: pdfSections, scope: 'nearby', view: pdfView })
  assert.match(
    makePrompt({ ...context, scope: 'nearby', view: pdfView, refs: full.refs }),
    /"范围":"本页正文"/,
  )
})

test('nearby has the same scope in preview and history and does not send a pinned selection twice', () => {
  const pins = [
    { ...selected, section: 1, text: visible, start: before.length, end: before.length + visible.length },
  ]
  const refs = findEvidence({ ...base, pins, scope: 'nearby' }).refs
  assert.match(makePrompt({ ...context, scope: 'nearby', refs }), /范围 选文及上下文/)
  const lines = makePrompt({ ...context, scope: 'nearby', refs }).split('\n')
  for (const [i, name] of ['选文', '前文', '后文'].entries()) {
    const line = lines.find((s) => s.startsWith('[' + (i + 1) + '] '))!
    assert.ok(line.includes('"片段":"' + name + '"'))
    assert.ok(line.includes('"起点":' + refs[i].start))
  }
  assert.equal(refs.filter((p) => p.text.includes(visible)).length, 1)
  assert.equal(refs[0].text, visible)
  assert.ok(refs.some((p) => p.text === before) && refs.some((p) => p.text === after))
  assert.match(
    makePrompt({ ...context, scope: 'nearby', refs: findEvidence({ ...base, scope: 'nearby' }).refs }),
    /范围 当前位置附近/,
  )
})
