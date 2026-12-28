import test from 'node:test'
import assert from 'node:assert/strict'
import { inquiryContext, prepareInquiry, readPresets, chapterIndex, type Plan } from '../src/core/inquiry'
import { passage } from '../src/core/reading'
const text = '开头的暗号。\n她借来一把伞。\n他看了她一眼，走了。\n她倚在门边。\n尾声的暗号。'
const sections = [
  { text, title: '第一章' },
  { text: '次日。天光渐亮。', title: '下半章' },
]
const start = text.indexOf('一眼')
const pins = [{ ...passage(sections, 0, start, start + 2), note: '私人笔记', context: { text: '不相干' } }]
const plan: Plan = {
  scope: 'nearby',
  paragraphs: 1,
  instruction: '用现实主义视角分析人性博弈。',
  diagram: true,
}
const get = (scope: Plan['scope']) =>
  inquiryContext({
    sections,
    pins,
    plan: { ...plan, scope },
    page: { section: 0, from: start - 3, to: start + 5 },
    chapter: { first: 0, from: 0, last: 1, to: 3, title: '第一章' },
  })
test('custom inquiry sends the exact selected text and explicitly chosen context, not the annotation or unrelated pages', () => {
  const only = get('only')
  const answer = prepareInquiry('书名', plan, only)
  assert.equal(only.refs.length, 1)
  assert.match(answer.prompt, /用现实主义视角分析人性博弈。/)
  assert.match(answer.prompt, /mermaid/i)
  assert.doesNotMatch(answer.prompt, /私人笔记|暗号|借来|门边|一般含义|250 字|次日/)
  const page = get('page')
  assert.equal(page.refs.map((r) => r.text).join('').length, 8)
  assert.ok(page.refs.map((r) => r.text).includes('一眼'))
  const near = get('nearby')
  assert.equal(near.refs[0].text, '一眼')
  const material = near.refs.map((r) => r.text).join('')
  assert.match(material, /借来/)
  assert.match(material, /门边/)
  assert.doesNotMatch(material, /暗号|次日/)
  assert.equal(material.split('一眼').length, 2)
  assert.equal(get('chapter').refs.at(-1)?.text, '次日。')
  assert.match(
    get('chapter')
      .refs.map((x) => x.text)
      .join(''),
    /尾声的暗号/,
  )
})
test('cross-page selection keeps both pins, and full chapter refuses to silently sample or guess an absent boundary', () => {
  const other = passage(sections, 1, 0, 3)
  const scope = inquiryContext({ sections, pins: [...pins, other], plan })
  assert.deepEqual(
    scope.refs.slice(0, 2).map((x) => x.text),
    ['一眼', '次日。'],
  )
  assert.throws(() => inquiryContext({ sections, pins, plan: { ...plan, scope: 'chapter' } }), /目录|章节/)
  assert.throws(
    () =>
      inquiryContext({
        sections,
        pins,
        plan: { ...plan, scope: 'page' },
        page: { section: 1, from: 0, to: 3 },
      }),
    /本页|选文/,
  )
  assert.throws(
    () => prepareInquiry('书', plan, { ...scope, refs: [{ ...other, text: '好'.repeat(61000) }] }),
    /过长|范围/,
  )
})
test('chapter lookup respects embedded headings and does not send the rest of the book for a preface', () => {
  const toc = [
    { section: 0, title: '序', depth: 0 },
    { section: 1, title: '第一章', depth: 0 },
    { section: 1, title: '对话', depth: 1, start: 90 },
    { section: 4, title: '第二章', depth: 0 },
  ]
  assert.equal(chapterIndex(toc, 1, 91), 1)
  assert.equal(chapterIndex(toc, 0, 1), 0)
  assert.equal(chapterIndex(toc.slice(1), 0, 1), -1)
})
test('stored presets only include the reusable instruction and range, never a book snippet', () => {
  const saved = readPresets([{ ...plan, name: '人性', text: '私有文字' }, null, { scope: 'web' }])
  assert.deepEqual(saved, [{ ...plan, name: '人性' }])
})

test('an explicitly chosen long chapter keeps the last page, retaining the smaller cap for ordinary lookups', () => {
  const content = '纸'.repeat(125760) + '到了本章末尾。'
  const context = inquiryContext({
    sections: [{ text: content, title: '第五章' }],
    pins: [passage([{ text: content, title: '第五章' }], 0, 0, 9)],
    plan: { ...plan, scope: 'chapter' },
    chapter: { first: 0, last: 0, from: 0, title: '第五章' },
  })
  const result = prepareInquiry('阅读材料', { ...plan, scope: 'chapter' }, context)
  assert.ok(result.longSelection)
  assert.match(result.prompt, /到了本章末尾。/)
  assert.throws(() => prepareInquiry('阅读材料', plan, context), /过长/)
  assert.throws(
    () =>
      prepareInquiry(
        '阅读材料',
        { ...plan, scope: 'chapter' },
        { ...context, refs: [{ ...context.refs[0], text: content.repeat(2) }] },
      ),
    /过长/,
  )
})

test('chapter boundaries projected from a PDF are resolved after reflow sections are loaded, including an end in the middle of a section', async () => {
  const { chapterRange } = await import('../src/ui/volume')
  const originalPages = [
    { anchor: 'p17', section: 0, start: undefined as number | undefined },
    { anchor: 'p22', section: 2, start: undefined as number | undefined },
  ]
  const items = originalPages.map((n, i) => ({ ...n, depth: 0, title: i ? '第二章' : '第一章' }))
  const v = {
    originalPages,
    sections: [{}, {}, {}],
    load: async (i: number) => {
      originalPages.find((p) => p.section === i)!.start = i === 0 ? 49 : 66
    },
  } as unknown as import('../src/ui/volume').Volume
  assert.deepEqual(await chapterRange(v, items, 0), { first: 0, from: 49, last: 2, to: 66, title: '第一章' })
})
test('material for a custom inquiry labels selected text and ordered surroundings across sections', () => {
  const q = prepareInquiry('书', plan, get('nearby'))
  assert.match(q.prompt, /"片段":"选文"/)
  assert.match(q.prompt, /"片段":"前文"/)
  assert.match(q.prompt, /"片段":"后文"/)
  assert.doesNotMatch(prepareInquiry('书', plan, get('only')).prompt, /"片段":"前文"/)
})

test('unnumbered story titles own their subsections, while part and collection titles do not send the whole volume', () => {
  const stories = [
    { section: 0, title: '秋雨', depth: 0 },
    { section: 1, title: '一', depth: 1 },
    { section: 2, title: '二', depth: 1 },
    { section: 3, title: '渡口', depth: 0 },
  ]
  assert.equal(chapterIndex(stories, 2, 2), 0)
  const collection = [
    { section: 0, title: '第一卷', depth: 0 },
    ...stories.map((p) => ({ ...p, depth: p.depth + 1 })),
  ]
  assert.equal(chapterIndex(collection, 1, 7), 1)
  const whole = [
    { section: 0, title: '短篇集', depth: 0 },
    ...stories.map((p) => ({ ...p, depth: p.depth + 1 })),
  ]
  assert.equal(chapterIndex(whole, 2, 0), 1)
  const flat = stories.map((p) => ({ ...p, depth: 0 }))
  assert.equal(chapterIndex(flat, 2, 2), 2)
})

test('custom questions and re-answers use only book or open mode and discard obsolete web presets', () => {
  const ctx = get('only')
  assert.match(prepareInquiry('书', { ...plan, lens: 'strict' }, ctx).prompt, /只能依据本轮/)
  assert.match(prepareInquiry('书', plan, ctx).prompt, /可以延伸讨论/)
  const restored = readPresets([{ ...plan, lens: 'web', name: 'test' }])[0]
  const selected = prepareInquiry('书', restored, ctx)
  assert.equal(selected.lens, 'explore')
  assert.match(selected.prompt, /不要使用工具、读取文件或联网/)
  assert.match(selected.withLens('strict').prompt, /只能依据本轮/)
  assert.notEqual(readPresets([{ ...plan, lens: 'web', name: 'test' }])[0]?.lens, 'web')
  assert.equal(readPresets([{ ...plan, lens: 'strict', name: 'test' }])[0].lens, 'strict')
  assert.equal(readPresets([{ ...plan, lens: 'explore', name: 'test' }])[0].lens, 'explore')
})
