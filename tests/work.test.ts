import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Book, Mark, Section, Thread, Turn } from '../src/core/types'
import {
  familyPosition,
  sharedPosition,
  resolvePosition,
  placeQuote,
  sharedThreads,
  editOriginal,
} from '../src/core/work'

const id = 'p'.repeat(64),
  other = 'e'.repeat(64)
const pdf = {
  id,
  format: 'PDF',
  opened: 5,
  created: 2,
  point: { section: 1, start: 4, fraction: 0.2, progress: 0.55 },
  title: '长夜',
} as Book
const epub = {
  ...pdf,
  id: other,
  format: 'EPUB',
  opened: 2,
  scan: { source: id, pages: 2 },
  point: { section: 0, start: 0, fraction: 0, progress: 0 },
} as Book
const printed = [
  { title: '第 1 页', text: '开头的月色，第二处。' },
  { title: '第 2 页', text: '在这里看月色如水，末尾。' },
]
const flow = [{ title: '第一章', text: '开头的月色，第二处。\n在这里看月色如水，末尾。' }]
const pages = [
  { section: 0, start: 0 },
  { section: 0, start: flow[0].text.indexOf('在这里') },
]
const view = (sections: Section[], pdf = false) => ({ sections, pdf, originalPages: pdf ? undefined : pages })
test('a family resumes from its last genuine reading location by source page and sentence, not file opening order or title', () => {
  const pos = sharedPosition(pdf.point, view(printed, true))
  assert.equal(pos.page, 2)
  const target = resolvePosition(pos, view(flow))
  assert.equal(target.section, 0)
  assert.equal(target.start, flow[0].text.lastIndexOf('月色'))
  const back = sharedPosition({ ...epub.point, start: target.start! }, view(flow))
  assert.equal(back.page, 2)
  assert.equal(resolvePosition(back, view(printed, true)).start, 4)
  const read = { ...pdf, point: { ...pdf.point, shared: pos, stamp: 20 } }
  assert.deepEqual(familyPosition([read, { ...epub, opened: 40 }], epub), pos)
  assert.equal(familyPosition([read, epub], pdf), undefined)
  assert.equal(familyPosition([{ ...read, archived: true }, epub], epub), undefined)
  assert.equal(familyPosition([read, { ...epub, scan: undefined }], { ...epub, scan: undefined }), undefined)
  const fallback = resolvePosition({ ...pos, quote: '无法匹配的译文' }, view(flow))
  assert.equal(fallback.start, pages[1].start)
})
const mark = {
  book: id,
  id: 'first',
  kind: 'highlight',
  color: 'gold',
  body: '',
  section: 1,
  title: '第 2 页',
  text: '月色',
  created: 5,
  start: 4,
  end: 6,
  sourcePage: 2,
} as Mark
test('one underline projects to a particular original page, even when repeated, and edits and deletes still belong to its owner', () => {
  const placed = placeQuote(mark, view(flow))!
  assert.equal(placed.start, flow[0].text.lastIndexOf('月色'))
  assert.equal(placed.title, '第一章')
  assert.equal(placed.book, id)
  assert.equal(placed.section, 0)
  const updated = editOriginal({ ...placed, body: '我写的想法', color: 'blue' }, mark)
  assert.deepEqual(updated, { ...mark, body: '我写的想法', color: 'blue' })
  assert.equal(placeQuote({ ...mark, text: '没有的句子' }, view(flow)), undefined)
  assert.equal(placeQuote({ ...mark, sourcePage: undefined }, view(flow)), undefined)
  assert.equal(placeQuote({ ...mark, text: '月色如水，', sourcePage: 1 }, view(flow)), undefined)
  const reverse = placeQuote({ ...placed, book: other }, view(printed, true))
  assert.equal(reverse?.section, 1)
  assert.equal(reverse?.start, 4)
})
test('projection folds layout breaks and fullwidth punctuation and will not guess ambiguous selected phrases', () => {
  const one = { ...mark, text: '月色如水,末尾', end: 11 }
  const v = view([{ title: '第一章', text: '月色如水，末尾\n\n月色如\n水，末尾' }])
  v.originalPages = [
    { section: 0, start: 0 },
    { section: 0, start: 9 },
  ]
  const hit = placeQuote(one, v)!
  assert.equal(hit.text, '月色如\n水，末尾')
  assert.equal(hit.start, 9)
  assert.equal(placeQuote({ ...one, sourcePage: undefined }, v), undefined)
})
test('shared conversations retain original ownership and time order through multiple editions', () => {
  const t = (book: string, id: string, created: number) =>
    ({
      book,
      id,
      title: id,
      created: 1,
      turns: [{ question: '原文？', answer: '[1]', provider: 'claude', refs: [mark], created } as Turn],
    }) as Thread
  const a = t(id, 'a', 3),
    b = t(other, 'b', 7)
  assert.deepEqual(
    sharedThreads([[a], [b]]).map((t) => t.id),
    ['b', 'a'],
  )
  assert.equal(sharedThreads([[a]])[0].book, id)
})

import { projectMarks, locateTurn } from '../src/core/work'
test('projected highlights keep their origin and fail closed for missing parts, unrelated images or bookmarks', () => {
  const entry = { ...mark, sourcePage: undefined }
  const missing = { ...entry, id: '2', text: '另一个版本' }
  const note = { ...entry, id: '3', kind: 'note', related: [{ ...missing }] } as Mark
  const result = projectMarks(
    [entry, missing, note, { ...mark, kind: 'bookmark' }],
    epub.id,
    [pdf, epub],
    view(flow),
  )
  assert.equal(result.marks.length, 1)
  assert.equal(result.marks[0].start, flow[0].text.lastIndexOf('月色'))
  assert.equal(result.marks[0].sourcePage, 2)
  assert.deepEqual(
    result.other.map((m) => m.id),
    ['2', '3'],
  )
  assert.equal(locateTurn(mark, { view: { format: 'PDF' } } as Turn, pdf.id, [pdf, epub]).edition, pdf.id)
  const p = locateTurn(
    { ...entry, section: 0 },
    { edition: epub.id, view: { format: 'EPUB', section: 0, start: 4, end: 6, sourcePage: 2 } } as Turn,
    pdf.id,
    [pdf, epub],
  )
  assert.equal(p.sourcePage, 2)
  assert.equal(p.edition, epub.id)
})

import { relatedEditions } from '../src/core/editions'
test('independent imports must be explicitly joined, resume legacy positions, and fall back by book progress if physical pages differ', () => {
  const separate = { ...epub, scan: undefined, editionOf: id }
  assert.equal(relatedEditions([pdf, separate], separate).length, 2)
  assert.equal(familyPosition([pdf, separate], separate)?.page, 2)
  const target = resolvePosition({ section: 0, progress: 0.79, fraction: 0 }, view(printed, true))
  assert.equal(target.section, 1)
  assert.equal(target.estimated, true)
  const test = resolvePosition(
    { section: 77, page: 78, progress: 0.8, fraction: 0.8 },
    {
      sections: [
        { title: '长', text: '长'.repeat(300) },
        { title: '短', text: '短' },
      ],
    },
  )
  assert.equal(test.section, 0)
  assert.equal(test.estimated, true)
})
test('an EPUB underline crossing the printed page joins two visible segments but edits one original', () => {
  const src = { ...mark, book: other, sourcePage: 1, section: 0, text: '第二处。\n在这里', start: 6, end: 14 }
  const { marks, other: unplaced } = projectMarks([src], id, [pdf, epub], view(printed, true))
  assert.equal(unplaced.length, 0)
  assert.equal(marks.length, 1)
  assert.equal(marks[0].text, '第二处。')
  assert.equal(marks[0].related?.[0].text, '在这里')
  assert.equal(marks[0].related?.[0].section, 1)
  assert.equal(editOriginal({ ...marks[0], body: '新感受' }, src).text, src.text)
})
import { discussionsBySection } from '../src/core/discussions'
import { discussionPoint } from '../src/core/work'
import { conversationMarkdown } from '../src/core/conversation-md'
test('the section history and return links preserve print and reflow positions in the very same conversation', () => {
  const first: Turn = {
    created: 5,
    provider: 'claude',
    scope: 'selection',
    question: '哪里',
    answer: '这里 [1]',
    refs: [mark],
  }
  const second: Turn = {
    created: 8,
    provider: 'codex',
    edition: other,
    scope: 'selection',
    question: '为何',
    answer: '起因 [1]',
    refs: [{ ...mark, title: '第一章', section: 0, start: 15, end: 17 }],
  }
  const thread: Thread = { book: id, id: 'a', created: 5, title: '月亮', turns: [first, second] }
  const discussions = discussionsBySection([thread], (r, t, book) =>
    discussionPoint(r, t, book, epub.id, [pdf, epub], view(flow)),
  )
  assert.equal(discussions.get(0)?.length, 2)
  assert.equal(discussions.has(1), false)
  assert.equal(discussions.get(0)?.at(-1)?.ref.start, flow[0].text.lastIndexOf('月色'))
  const md = conversationMarkdown({ id: 'a'.repeat(64), title: '月色' }, [
    { ...second, edition: 'b'.repeat(64) },
  ])
  assert.match(md, /read\/b{64}/)
  assert.doesNotMatch(md, /read\/a{64}/)
})

test('independent editions use surrounding words to distinguish a short repeated line in different sections without guessing ties', () => {
  const lines = ['站在窗边的小林说，好。转身便走。', '站在门边的阿明说，好。沿着街道慢慢回家。']
  const v = { sections: lines.map((text, i) => ({ title: String(i), text })) }
  const phrase = {
    ...mark,
    sourcePage: undefined,
    text: '好。',
    prefix: '门边的阿明说，',
    suffix: '沿着街道慢慢回家。',
  }
  assert.equal(placeQuote(phrase, v)?.section, 1)
  assert.equal(placeQuote({ ...phrase, prefix: '说，', suffix: '' }, v), undefined)
  const repeated = { ...v.sections[1] }
  v.sections.push(repeated)
  assert.equal(placeQuote(phrase, v), undefined)
  repeated.text = '换掉了重句'
  assert.equal(placeQuote(phrase, v)?.section, 1)
})
test('cached page text and a pending end marker never let a highlight leak into the next printed page', () => {
  const v = view(flow)
  const p = { ...mark, sourcePage: 1, text: '月色如水', end: 8 }
  const partial = { ...v, originalPages: [pages[0], { section: 0, anchor: 'p2' }] }
  assert.equal(placeQuote(p, partial), undefined)
  assert.equal(placeQuote(p, v), undefined)
  const other = { sections: [{ title: '本章', text: '月色如水，末尾。' }] }
  assert.ok(placeQuote({ ...mark, sourcePage: undefined }, other))
  other.sections[0].text = '已更换校字'
  assert.equal(placeQuote({ ...mark, sourcePage: undefined }, other), undefined)
})

test('mapped reflow books show and seek on the same scale as the physical PDF even if the opening pages have almost no text', async () => {
  const { seekEdition } = await import('../src/core/work')
  const sections = [
    { title: '序', text: '很短' },
    { title: '导言', text: '字'.repeat(2500) },
  ]
  const v = {
    sections,
    originalPages: [
      { section: 0, start: 0 },
      { section: 1, start: 0 },
      { section: 1, start: 500 },
      { section: 1, start: 1000 },
    ],
  }
  const start = sharedPosition({ section: 1, start: 0, progress: 0.001, fraction: 0 }, v)
  assert.equal(start.page, 2)
  assert.equal(start.progress, 0.25)
  const middle = sharedPosition({ section: 1, start: 750, progress: 0.3, fraction: 0.3 }, v)
  assert.equal(middle.progress, 0.625)
  assert.equal(sharedPosition({ section: 1, start: 0, progress: 0.01, fraction: 0 }, v, 3).progress, 0.5)
  const sought = seekEdition(v, middle.progress)
  assert.deepEqual([sought.section, sought.start, sought.sourcePage], [1, 750, 3])
  const cold = seekEdition(
    {
      sections,
      originalPages: [
        { section: 0, start: 0 },
        { section: 1, anchor: 'p02' },
      ],
    },
    0.58,
  )
  assert.equal(cold.anchor, 'p02')
  assert.equal(cold.sourcePage, 2)
  assert.equal(seekEdition({ ...v, originalPages: undefined }, 0.7).section, 1)
})

test('only an EPUB reference contained in a single-page view inherits the question page', () => {
  const turn: Turn = {
    created: 1,
    provider: 'claude',
    question: '另一处呢？',
    answer: '末尾 [1]',
    refs: [],
    edition: epub.id,
    view: { format: 'EPUB', total: 1, section: 0, start: 2, end: 9, progress: 0, sourcePage: 1 },
  }
  const project = (ref: Mark, item = turn) => locateTurn(ref, item, pdf.id, [pdf, epub])
  const inside = { ...mark, section: 0, start: 2, end: 9, sourcePage: undefined }
  const outside = { ...inside, start: 15, end: 19, text: '月色如水' }
  assert.equal(project(inside).sourcePage, 1)
  assert.equal(project({ ...inside, start: 1 }).sourcePage, undefined)
  assert.equal(project({ ...inside, end: 10 }).sourcePage, undefined)
  assert.equal(project({ ...inside, edition: 'another' }).sourcePage, undefined)
  assert.equal(project({ ...inside, source: 'other-book' }).sourcePage, undefined)
  assert.equal(project(inside, { ...turn, view: { ...turn.view!, sourcePageEnd: 2 } }).sourcePage, undefined)
  assert.equal(project(outside).sourcePage, undefined)
  assert.equal(project({ ...outside, sourcePage: 2 }).sourcePage, 2)
  const locate = (r: Mark) => discussionPoint(r, turn, epub.id, pdf.id, [pdf, epub], view(printed, true))
  assert.equal(locate(outside)?.section, 1)
  assert.equal(locate({ ...outside, text: '没有这句' }), undefined)
  assert.equal(locate({ ...inside, text: '没有这句' })?.section, 0)
})

test('原页在 EPUB 里跨节时，定位首尾节和整段短节，禁止越过下一页或猜重句', () => {
  const sections = ['前页。上半页。共用词', '短节正文', '共用词。下半页。下一页'].map((text, i) => ({
    title: '节' + i,
    text,
  }))
  const originalPages = [
    { section: 0, start: 3 },
    { section: 2, start: sections[2].text.indexOf('下一页') },
  ]
  const v = { sections, originalPages }
  const ref = (text: string) => ({ ...mark, sourcePage: 1, section: 0, text, end: mark.start + text.length })
  for (const [section, text] of ['上半页', '短节正文', '下半页'].entries()) {
    const found = placeQuote(ref(text), v)
    assert.equal(found?.section, section)
    assert.equal(found?.start, sections[section].text.indexOf(text))
  }
  for (const text of ['下一页', '前页', '共用词']) assert.equal(placeQuote(ref(text), v), undefined)
  assert.equal(
    placeQuote(ref('下半页'), { ...v, originalPages: [originalPages[0], { section: 2, anchor: '待加载' }] }),
    undefined,
  )
  const target = discussionPoint(
    ref('下半页'),
    { provider: 'codex', created: 1, question: '哪里？', answer: '末尾', refs: [] },
    id,
    other,
    [pdf, epub],
    v,
  )
  assert.equal(target?.section, 2)
  assert.equal(target?.start, sections[2].text.indexOf('下半页'))
})
