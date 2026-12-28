import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  viewLabel,
  segments,
  evidence,
  makePrompt,
  findText,
  cite,
  progressOf,
  toMarkdown,
} from '../src/core/reading'
const sections = [
  { title: '海岸', text: '海浪拍打岸边。黎明时分，我在岸边等一艘船。'.repeat(75) },
  { title: '迷路', text: '灯塔的守望者没有钟表。他用日影计算时刻。日影在石面上移动。' },
  { title: '答案', text: '天亮后，守望者遇见了名叫许铃音的人。结局不可泄漏。' },
]
const base = { sections, section: 1, offset: 13, question: '许铃音是谁？', scope: 'book' as const, pins: [] }
test('show the original PDF range together with the actual EPUB location', () => {
  const view = {
    format: 'EPUB' as const,
    section: 2,
    total: 12,
    start: 80,
    end: 150,
    progress: 0.25,
    page: 2,
    pages: 7,
    sourcePage: 40,
    sourcePageEnd: 42,
  }
  assert.equal(viewLabel(view, true), '原 PDF 第 40–42 页')
  assert.match(viewLabel(view), /第 3 节.*第 2 页.*原 PDF 第 40–42 页/)
  assert.equal(viewLabel({ ...view, sourcePageEnd: undefined }, true), '原 PDF 第 40 页')
  assert.equal(viewLabel({ ...view, sourcePage: undefined }, true), '第 2 页')
  assert.equal(viewLabel({ ...view, format: 'PDF' }, true), '第 3 页')
})
test('split on sentences without losing characters or anchors, cap long runs', () => {
  const text = '海面。'.repeat(220) + 'A'.repeat(1201) + '！🌊大海。'
  const parts = segments(text, 230)
  assert.equal(parts.map((x) => x.text).join(''), text)
  assert.ok(
    parts.every((x) => x.text.length <= 230 && text.slice(x.start, x.start + x.text.length) === x.text),
  )
  assert.equal(
    parts.some((x) => /[\uD800-\uDBFF]$/.test(x.text)),
    false,
  )
})
test('find Chinese names, English case, repeated occurrences, stable exact offsets', () => {
  assert.equal(findText(sections, '岸边', 10).length, 10)
  assert.deepEqual(
    findText([{ title: 'A', text: 'Hat Hat' }], 'hat').map((r) => r.start),
    [0, 4],
  )
  const found = evidence({ ...base, question: '铃音这个人' })
  assert.equal(found[0].section, 2)
  assert.ok(found[0].text.includes('许铃音'))
  for (const e of found) assert.equal(sections[e.section].text.slice(e.start, e.end), e.text)
})
test('selection wins, chapter means one chapter, read scope clips even within current text', () => {
  const pin = { section: 1, start: 0, end: 8, text: sections[1].text.slice(0, 8), title: '迷路' }
  assert.deepEqual(evidence({ ...base, pins: [pin], scope: 'selection' }), [pin])
  assert.ok(evidence({ ...base, scope: 'chapter' }).every((s) => s.section === 1))
  const limited = evidence({ ...base, scope: 'read', pins: [{ ...pin, section: 2, text: '结局不可泄漏' }] })
  assert.ok(limited.length && limited.every((e) => e.section < 1 || (e.section === 1 && e.end <= 13)))
  assert.equal(JSON.stringify(limited).includes('日影'), false)
  assert.deepEqual(evidence({ ...base, sections: [{ text: '', title: '扫描页' }], section: 0 }), [])
})
test('summary covers separated chapters, within budget, including the last', () => {
  const sections = Array.from({ length: 20 }, (_, i) => ({ title: '章节' + i, text: '风潮'.repeat(500) }))
  const refs = evidence({ ...base, question: '梳理全书脉络', sections })
  assert.ok(refs.length >= 5 && refs.length <= 12)
  assert.ok(refs.some((e) => e.section === 0) && refs.some((e) => e.section === 19))
  assert.ok(refs.map((e) => e.text).join('').length <= 12000)
})
test('only trusted citation ids become links, no hallucinated references', () => {
  const refs = evidence(base)
  assert.equal(cite('[1]', refs), refs[0])
  assert.equal(cite('[999]', refs), undefined)
  assert.equal(cite('[0]', refs), undefined)
  const prompt = makePrompt({
    title: '试读',
    question: '谁？',
    refs,
    history: [],
    scope: 'book',
    mode: 'strict',
  })
  assert.match(prompt, /\[1\]/)
  assert.match(prompt, /证据不足/)
  assert.match(prompt, /谁？/)
  assert.match(prompt, /指令/)
})

test('旧版回答偏好安全回落，严格模式只以本书为证，两种方式都不授权搜索', async () => {
  const { bookMode } = await import('../src/core/types')
  assert.deepEqual(['coach', 'free', 'web', 'strict', 'explore', undefined].map(bookMode), [
    'strict',
    'strict',
    'strict',
    'strict',
    'explore',
    'strict',
  ])
  const refs = evidence(base)
  const prior = {
    mode: 'explore' as const,
    answer: '书外传闻',
    question: '书外呢？',
    provider: 'codex' as const,
    refs,
    created: 1,
  }
  const ctx = {
    title: '海岸',
    scope: 'book' as const,
    question: '只看书呢？',
    refs,
    history: [prior],
    web: true,
  }
  const strict = makePrompt({ ...ctx, mode: 'strict' })
  assert.match(strict, /只能依据本轮.*本书原文/)
  assert.doesNotMatch(strict, /书外传闻|请使用内置联网搜索/)
  const open = makePrompt({ ...ctx, mode: 'explore' })
  assert.match(open, /可以延伸讨论.*书外背景/)
  assert.doesNotMatch(open, /请使用内置联网搜索/)
  assert.match(makePrompt({ ...ctx, mode: 'free' }), /请使用内置联网搜索/)
})
test('progress handles empty image chapters and bounded edges', () => {
  assert.equal(progressOf(sections, 0, 0), 0)
  assert.equal(progressOf(sections, 2, 1), 1)
  assert.equal(
    progressOf(
      [
        { text: '', title: 'A' },
        { text: '', title: 'B' },
      ],
      1,
      0,
    ),
    0.5,
  )
})
test('Markdown separates user words, quotes and model answers and retains provenance', () => {
  const mark = {
    id: 'a',
    book: 'b',
    kind: 'note' as const,
    section: 1,
    start: 0,
    end: 3,
    title: '迷路',
    text: '灯塔的\n守望者',
    body: '我原来的想法',
    color: 'gold' as const,
    created: 1000,
  }
  const md = toMarkdown(
    { title: '海岸', author: '林', format: 'EPUB' },
    [mark],
    [{ question: '谁？', answer: '守望者 [1]', provider: 'codex', refs: [mark], created: 1000 }],
  )
  for (const part of ['# 海岸', '> 灯塔的\n> 守望者', '我原来的想法', '迷路', '谁？', '守望者 [1]', 'Codex'])
    assert.ok(md.includes(part), part)
})
test('ask a subsection inside one physical EPUB spine item, never include adjacent sections', () => {
  const sections = [{ title: '合集', text: '第一章秘密。第二章蓝帽子。第三章秘密。' }]
  const start = sections[0].text.indexOf('第二')
  const end = sections[0].text.indexOf('第三')
  const refs = evidence({
    section: 0,
    offset: 0,
    scope: 'chapter',
    pins: [],
    question: '解释内容',
    sections,
    chapter: { first: 0, last: 0, from: start, to: end, title: '第二章' },
  })
  assert.equal(refs.length, 1)
  assert.equal(refs[0].text, '第二章蓝帽子。')
  assert.equal(refs[0].start, start)
  assert.equal(refs[0].title, '第二章')
})
test('logical chapter spanning multiple documents clips both edge fragments', () => {
  const sections = [
    { title: 'a', text: '早期。现在。' },
    { title: 'b', text: '此刻。' },
    { title: 'c', text: '后续。下一章。' },
  ]
  const refs = evidence({
    section: 0,
    offset: 0,
    scope: 'chapter',
    pins: [],
    question: '总结',
    sections,
    chapter: { first: 0, last: 2, from: 3, to: 3, title: '中场' },
  })
  assert.equal(refs.map((r) => r.text).join(''), '现在。此刻。后续。')
})
test('percentage seek uses the same weights as the progress display, even in one long chapter and mixed image pages', async () => {
  const { seekProgress } = await import('../src/core/reading')
  const book = [
    { title: 'cover', text: '' },
    { title: 'part', text: 'a'.repeat(50) },
    { title: 'end', text: 'b'.repeat(12) },
  ]
  for (const f of [0, 0.01, 0.2, 0.41, 0.99, 1]) {
    const d = seekProgress(book, f)
    assert.ok(Math.abs(progressOf(book, d.section, d.fraction) - f) < 0.0001)
  }
  assert.deepEqual(seekProgress(book.slice(1, 2), 0.65), { section: 0, fraction: 0.65 })
  assert.deepEqual(seekProgress(book, 1), { section: 2, fraction: 1 })
  assert.deepEqual(seekProgress(book, 0.5, true), { section: 1, fraction: 0.5 })
  assert.deepEqual(seekProgress(book, -1), { section: 0, fraction: 0 })
})
test('the attached figure is a numbered citation, never dumped into the prompt or a later unrelated question', () => {
  const figure = {
    section: 1,
    start: 0,
    end: 0,
    text: '',
    title: '第 2 页 · 局部',
    image: 'data:image/jpeg;base64,example-only',
  }
  const refs = evidence({ ...base, scope: 'selection', pins: [figure] })
  assert.deepEqual(refs, [figure])
  const prompt = makePrompt({
    title: '试读',
    refs,
    scope: 'selection',
    question: '这幅图说明什么？',
    mode: 'strict',
    history: [],
  })
  assert.match(prompt, /\[1\].*附图/)
  assert.ok(!prompt.includes('base64'))
  assert.ok(!prompt.includes('日影'))
  assert.ok(evidence({ ...base, pins: [figure], scope: 'read' }).every((p) => !p.image))
})

test('restricted prompts never send the beginning of a chapter as a location label', () => {
  for (const scope of ['selection', 'read', 'notes'] as const) {
    const prompt = makePrompt({
      question: '原句是什么？',
      mode: 'strict',
      title: '书名',
      scope,
      history: [],
      refs: [
        {
          title: '章节第一句，可能含有剧透或私密文字',
          text: '只有这一句',
          section: 3,
          start: 87,
          end: 92,
        },
      ],
    })
    assert.ok(!prompt.includes('私密文字'))
    assert.ok(prompt.includes('只有这一句'))
    assert.ok(prompt.includes('第 4 节'))
  }
})

test('a targeted follow-up treats the chosen model quote as disputed text, never original evidence or automatic history', () => {
  const refs = evidence(base)
  const reply = { provider: 'claude' as const, quote: '隐藏着深意 [9]。' }
  const t = {
    question: '你从哪里看出来的？',
    answer: '证据不足。',
    reply,
    refs,
    provider: 'codex' as const,
    created: 3,
  }
  const prompt = makePrompt({
    title: '潮声',
    history: [{ ...t, answer: '其他内容不得传送' }],
    scope: 'book',
    mode: 'strict',
    ...t,
  })
  assert.match(prompt, /待核对的 Claude 回答/)
  assert.match(prompt, /隐藏着深意/)
  assert.doesNotMatch(prompt, /其他内容不得传送|\[9\]/)
  assert.ok(prompt.includes('不能作为原书证据'))
  assert.ok(prompt.includes('"材料":"' + refs[0].text + '"'))
  const md = toMarkdown({ title: '海岸', format: 'EPUB', author: '' }, [], [t])
  assert.match(md, /追问 Claude 的回答/)
  assert.ok(md.includes('隐藏着深意'))
})

import { pinProblem, appendPins } from '../src/core/reading'
test('manual sources never silently drop earlier choices or truncate a chosen passage or attached notes', () => {
  const ref = { title: '海', section: 0, start: 0, end: 4, text: '四个汉字' }
  const many = Array.from({ length: 6 }, (_, start) => ({ ...ref, start, end: start + 4 }))
  assert.equal(pinProblem([ref]), '')
  assert.match(pinProblem([{ ...ref, text: 'a'.repeat(11999), note: '说明' }]), /12,000/)
  assert.match(
    pinProblem([
      { ...ref, image: 'a' },
      { ...ref, image: 'b' },
    ]),
    /一张/,
  )
  assert.deepEqual(appendPins(many, [ref]), many)
  assert.equal(appendPins(many, [{ ...ref, section: 2 }]), null)
  assert.deepEqual(appendPins(many.slice(0, 1), [many[1]]), many.slice(0, 2))
})
test('automatic limits do not cut a Unicode pair at the end of an excerpt or a personal note', () => {
  const ref = { title: '海', section: 0, start: 0, end: 12001, text: 'a'.repeat(11999) + '🌊' }
  const [a] = evidence({ ...base, scope: 'selection', pins: [ref] })
  assert.equal(a.text.isWellFormed(), true)
  assert.equal(a.end, a.start + a.text.length)
  const [b] = evidence({
    ...base,
    scope: 'notes',
    notes: [
      {
        ...ref,
        text: '海',
        end: 1,
        id: 'a',
        book: 'a',
        created: 100,
        kind: 'note',
        color: 'line',
        body: 'p'.repeat(11998) + '🌊',
      },
    ],
  })
  assert.equal(b.note?.isWellFormed(), true)
})

test('restricted prompts keep true PDF page numbers and reject suffixes pretending to be page labels', () => {
  const ref = { section: 4, title: '第 5 页', start: 0, end: 2, text: '原文' }
  const prompt = makePrompt({
    title: '海湾',
    question: '两页说了什么？',
    mode: 'strict',
    scope: 'selection',
    refs: [ref, { ...ref, title: '第 6 页 其他隐私', section: 5 }],
    history: [],
  })
  assert.ok(prompt.includes('"位置":"第 5 页"'))
  assert.ok(!prompt.includes('其他隐私'))
  assert.ok(prompt.includes('"位置":"第 6 节"'))
})

import { findEvidence } from '../src/core/reading'
test('retrieval distinguishes complete, ranked, intentional overview and unmatched selections', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({
    title: 'Chapter ' + (i + 1),
    text: 'A pale dawn lit the harbor. '.repeat(25),
  }))
  many[6].text = 'The helmsman returned a brass compass. ' + many[6].text + '六角罗盘。'
  const search = (q: string) => findEvidence({ ...base, sections: many, question: q })
  const sampled = search('谁把黄铜导航仪交还给船长？')
  assert.equal(sampled.method, 'no-match')
  assert.ok(sampled.refs.length <= 12)
  assert.equal(search('全书导读，梳理全书').method, 'overview')
  const result = search('全书哪一节提到六角罗盘？')
  assert.equal(result.method, 'ranked')
  assert.equal(result.refs[0].section, 6)
  assert.equal(findEvidence({ ...base, sections: many.slice(0, 2), question: '陌生概念' }).method, 'complete')
  const prompt = makePrompt({
    title: '港口',
    question: '为什么',
    refs: sampled.refs,
    mode: 'strict',
    scope: 'book',
    history: [],
    method: 'no-match',
  })
  assert.ok(prompt.includes('没有命中问题关键词'))
  assert.ok(prompt.includes('抽样'))
})

test('notes with only reader text can be ranked without a zero length passage', () => {
  const notes = Array.from({ length: 40 }, (_, i) => ({
    title: '记事',
    text: '',
    section: 0,
    start: i,
    end: i,
    body: i === 5 ? '铜制罗盘的画法' : '天气记录',
    id: 'n' + i,
    book: 'b',
    kind: 'note' as const,
    color: 'blue' as const,
    created: i,
  }))
  const answer = evidence({ ...base, scope: 'notes', question: '哪条想法里有铜制罗盘？', notes })
  assert.equal(answer[0].note, '铜制罗盘的画法')
})

test('PDF crops and whole-page pictures keep page numbers without relaying arbitrary title text', () => {
  const p = {
    section: 3,
    title: '第 4 页',
    start: 0,
    end: 0,
    text: '',
    image: 'data:image/jpeg;base64,SAMPLE',
  }
  const prompt = makePrompt({
    title: '样书',
    question: '图里是什么？',
    mode: 'strict',
    scope: 'selection',
    history: [],
    refs: [
      { ...p, title: '第 4 页 · 局部图片' },
      { ...p, title: '第 4 页 · 整张图片' },
      { ...p, title: '第 4 页 · 局部图片 剧透' },
      { ...p, title: '第 4 页 · 整张图片', image: undefined, text: '无图正文' },
    ],
  })
  assert.equal(prompt.split('"位置":"第 4 页"').length - 1, 2)
  assert.equal(prompt.split('"位置":"第 4 节"').length - 1, 2)
  assert.ok(!prompt.includes('剧透'))
})
test('normal reading skips EPUB non-linear appendices but indexed page links remain stable', async () => {
  const { linearStep, seekProgress } = await import('../src/core/reading')
  const book = [
    { title: 'A', text: '甲' },
    { title: '扫描夹页', text: '任意文字', auxiliary: true },
    { title: 'B', text: '乙' },
    { title: '重复目录', text: '目录文字', auxiliary: true },
  ]
  assert.equal(linearStep(book, 0, 1), 2)
  assert.equal(linearStep(book, 2, -1), 0)
  assert.equal(linearStep(book, 2, 1), -1)
  assert.equal(progressOf(book, 0, 1), 0.5)
  assert.equal(progressOf(book, 2, 1), 1)
  assert.deepEqual(seekProgress(book, 1), { section: 2, fraction: 1 })
  assert.deepEqual(seekProgress(book, 0.5), { section: 2, fraction: 0 })
})

test('follow-up requests retain cited passages first and respect the 12k budget even for long-lived sessions', async () => {
  const { followPins, pinProblem } = await import('../src/core/reading')
  const all = Array.from({ length: 11 }, (_, i) => ({
    title: '标题',
    text: String(i).padEnd(1560, '文'),
    section: i,
    start: 0,
    end: 1560,
  }))
  const selected = followPins(all, '先复核第十段 [10]，以及第十一段 [11]。')
  assert.equal(pinProblem(selected), '')
  assert.deepEqual(
    selected.map((p) => p.section),
    [9, 10],
  )
  const uncited = followPins(all, '没有材料编号')
  assert.equal(pinProblem(uncited), '')
  assert.ok(uncited.length > 0 && uncited.length < all.length)
  assert.deepEqual(followPins(all.slice(0, 2), '如 [1]'), all.slice(0, 2))
})
