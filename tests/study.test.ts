import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { studyPlan, studyPrompt, verifiedFindings, studyDigest } from '../src/core/study'
const text = '旧桥的木桩存有数十年来每一次潮汐的记录。🌊\n'
const sections = [
  { title: '前言', text: '禁止带上这一节' },
  { title: '桥', text: '开头缺省。' + text.repeat(2000) },
  { title: '扫描', text: '' },
  { title: '尾声', text: '一行字被冲走了，另一行在灯下变得清晰。临近终章。' },
]
const range = { first: 1, last: 3, from: 5, to: 8, title: '节选' }
test('partition the requested range without gaps, past-the-reader leaks or invented content', async () => {
  const plan = studyPlan(sections, range)
  assert.ok(plan.parts.length > 2)
  assert.equal(plan.skipped, 1)
  const joined = plan.parts
    .flat()
    .map((p) => p.text)
    .join('')
  assert.equal(joined, sections[1].text.slice(5) + sections[3].text.slice(0, 8))
  assert.equal(plan.characters, joined.length)
  for (const part of plan.parts) {
    const prompt = studyPrompt('潮汐', '作者如何测水？', part)
    assert.match(prompt, /作者如何测水/)
    assert.match(prompt, /JSON/)
    assert.ok(prompt.length < 50000)
    assert.doesNotMatch(prompt, /禁止带上这一节|临近终章|开头缺省/)
    for (const p of part) {
      assert.equal(sections[p.section].text.slice(p.start, p.end), p.text)
      assert.doesNotMatch(p.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    }
  }
  assert.equal(await studyDigest(plan), await studyDigest(studyPlan(sections, range)))
  assert.notEqual(await studyDigest(plan), await studyDigest(studyPlan(sections, { ...range, to: 7 })))
})
test('extract only unique literal quotations at their real book location, reject fake refs, invented quotes and malformed results', () => {
  const refs = [
    {
      section: 4,
      start: 100,
      end: 130,
      text: '故事发生在海边。\n第三根柱子记录了八月的潮位。\n海边的风景。',
      title: '第三章',
    },
  ]
  const result = verifiedFindings(
    refs,
    JSON.stringify({
      hits: [
        { n: 1, quote: '第三根柱子记录了八月的潮位。' },
        { n: 1, quote: '第三根柱子记录了八月的潮位。' },
        { n: 1, quote: '其实是在十月。' },
        { n: 2, quote: '故事发生在海边。' },
      ],
    }),
  )
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].start, 100 + refs[0].text.indexOf('第三'))
  assert.equal(result.hits[0].text, '第三根柱子记录了八月的潮位。')
  assert.equal(result.rejected, 2)
  assert.throws(() => verifiedFindings(refs, 'not JSON'))
  assert.throws(() => verifiedFindings(refs, '{"ask":"x"}'))
  assert.deepEqual(verifiedFindings(refs, '{"hits":[]}'), { hits: [], rejected: 0 })
})

import { studySelection } from '../src/core/study'
test('disjoint selections have no gaps added by study mode, fail closed on changed or foreign sources', () => {
  const sample = [
    { title: '含有额外的章节标题', text: '不要这一行。第一条证据。保留秘密。第二条证据。不可见。' },
  ]
  const pins = ['第一条证据。', '第二条证据。'].map((text) => {
    const start = sample[0].text.indexOf(text)
    return { section: 0, title: sample[0].title, text, start, end: start + text.length }
  })
  const specified = studySelection(sample, pins)
  const plan = studyPlan(sample, specified)
  assert.equal(
    plan.parts
      .flat()
      .map((x) => x.text)
      .join(''),
    '第一条证据。第二条证据。',
  )
  assert.doesNotMatch(studyPrompt('书', '什么', plan.parts[0]), /不可见|秘密|不要这一行|额外的章节标题/)
  for (const pin of [
    { ...pins[0], start: 0 },
    { ...pins[0], source: 'other' },
    { ...pins[0], note: '我的理解' },
    { ...pins[1], image: 'x' },
  ]) {
    assert.equal(studyPlan(sample, studySelection(sample, [pin])).characters, 0)
  }
  assert.equal(studyPlan(sample, { first: -1, last: 0, from: 0, title: '尚未填完' }).characters, 0)
  assert.equal(studyPlan(sample, { first: 0, last: 20, from: 0, title: '恢复的范围不完整' }).characters, 0)
})

test('a PDF selection study labels pages without revealing chapter headings', () => {
  const pages = [{ title: '第 1 页', text: '海中有灯塔。' }]
  const pins = [{ title: '第 1 页', section: 0, start: 0, end: 4, text: '海中有灯' }]
  assert.equal(studyPlan(pages, studySelection(pages, pins)).parts[0][0].title, '第 1 页')
})
