import { test } from 'node:test'
import assert from 'node:assert/strict'
import { anchor, relocate, quoteChecks, citedPassage } from '../src/core/provenance'
import { evidence, makePrompt } from '../src/core/reading'
const original = '研究员拿起海图。第三根柱子有字。水面平静。十五米外，第三根柱子有字。小船靠岸。'
const match = '第三根柱子有字'
const start = original.lastIndexOf(match)
const pin = { title: '水线', section: 0, start, end: start + match.length, text: match }
test('retain the correct occurrence after source whitespace drift; avoid guessing between ambiguous copies', () => {
  const saved = anchor(pin, original)
  assert.equal(saved.text, match)
  assert.equal(saved.suffix, '。小船靠岸。')
  const drift = '新的一行。\n' + original.replaceAll('根柱', '根\n柱')
  const adjusted = relocate(saved, drift)!
  assert.equal(adjusted.start, drift.lastIndexOf('第三根'))
  assert.equal(drift.slice(adjusted.start, adjusted.end), '第三根\n柱子有字')
  assert.equal(relocate(pin, drift), null)
  assert.equal(relocate(saved, '丢失的内容'), null)
  assert.equal(relocate(saved, original)?.start, start)
})
test('quote checks verify wording and nearby source numbers, including explicit mismatch, no invented links', () => {
  const refs = [
    { title: '水线', section: 1, text: '岸边日落。\n水面平静。', start: 20, end: 31 },
    { title: '回忆', section: 2, text: '海面下的沉船已经消失了。', start: 0, end: 12 },
  ]
  const checks = quoteChecks(
    '他说“岸边日落。水面平静” [1]。另有“海面下的沉船已经消失” [1]。还有“海面下有一只小鸟” [2]。',
    refs,
  )
  assert.deepEqual(
    checks.map((x) => x.status),
    ['match', 'mismatch', 'absent'],
  )
  assert.equal(checks[0].ref?.text, '岸边日落。\n水面平静')
  assert.equal(checks[0].ref?.start, 20)
  assert.equal(checks[1].source, 2)
  assert.equal(checks[2].ref, undefined)
  assert.equal(citedPassage(1, refs, checks)?.end, 30)
  assert.equal(citedPassage(3, refs, checks), undefined)
  assert.equal(quoteChecks('标题“问书”与代码 `"abcdefg"`。', refs).length, 0)
})
test('selection with surrounding context centers on the actual selection, not the viewport start', () => {
  const s = {
    text: '海面。'.repeat(1500) + '小舟悄悄靠岸，旧桥下有人。' + '黎明。'.repeat(500),
    title: '古镇',
  }
  const i = s.text.indexOf('旧桥')
  const refs = evidence({
    section: 0,
    sections: [s],
    pins: [{ ...pin, start: i, end: i + 2, text: '旧桥' }],
    question: '为什么？',
    scope: 'nearby',
    offset: 0,
  })
  assert.equal(refs[0].text, '旧桥')
  assert.ok(refs.some((r) => r.text.includes('小舟悄悄靠岸')))
  assert.equal(
    refs.some((r) => r.start === 0),
    false,
  )
})
test('clean scope prompts omit unrelated conversation and the note source remains distinct from book text', () => {
  const notes = [
    {
      ...pin,
      id: 't',
      book: 'b',
      color: 'blue' as const,
      kind: 'answer' as const,
      created: 5,
      body: '这是以前模型写的猜测',
    },
  ]
  const refs = evidence({
    sections: [{ title: '水线', text: original }],
    section: 0,
    offset: 5,
    pins: [],
    notes,
    scope: 'notes',
    question: '当时的想法',
  })
  assert.equal(refs[0].note, '这是以前模型写的猜测')
  assert.equal(refs[0].text, pin.text)
  const prompt = makePrompt({
    title: '例',
    question: '继续',
    mode: 'strict',
    scope: 'notes',
    refs,
    history: [{ question: '剧透', answer: '旧的隐私信息', provider: 'codex', refs: [], created: 0 }],
  })
  assert.doesNotMatch(prompt, /旧的隐私信息/)
  assert.match(prompt, /这是以前模型写的猜测/)
  assert.match(prompt, /AI 回答/)
})
test('same offsets in distinct books remain distinct; read-to-here cannot include external pins', () => {
  const other = { ...pin, source: 'x', sourceTitle: '另一本书' }
  const params = {
    section: 0,
    sections: [{ title: '桥', text: original }],
    pins: [pin, other],
    offset: original.length,
    question: '对照阅读',
  }
  const refs = evidence({ ...params, scope: 'selection' })
  assert.equal(refs.length, 2)
  const prompt = makePrompt({
    title: '本书',
    question: '问题',
    mode: 'strict',
    refs,
    history: [],
    scope: 'selection',
  })
  assert.match(prompt, /另一本书/)
  assert.equal(
    evidence({ ...params, scope: 'read' }).some((e) => e.source),
    false,
  )
})

test('each numbered citation belongs to its adjacent quote and a failed match never borrows a good target', () => {
  const text = '潮水刚越过第二道门槛。旧桥北侧的邮筒里有信。'
  const refs = [
    { ...pin, text, start: 40, end: 40 + text.length },
    { ...pin, text: '第二份独立材料。', start: 0, end: 8 },
  ]
  const answer =
    '“潮水刚越过第二道门槛” [1]。\n“旧桥北侧的邮筒里” [1] [2]，接着“夜里海边弥漫着雨雾” [1]。同一句“旧桥北侧的邮筒里”[2]。'
  const checks = quoteChecks(answer, refs)
  assert.deepEqual(
    checks.map((c) => c.status),
    ['match', 'match', 'absent', 'mismatch'],
  )
  const hits = Array.from(
    answer.matchAll(/\[(\d+)\]/g),
    (m) => citedPassage(+m[1], refs, checks, m.index)?.text,
  )
  assert.deepEqual(hits, ['潮水刚越过第二道门槛', '旧桥北侧的邮筒里', refs[1].text, text, refs[1].text])
  assert.equal(checks[3].ref?.start, 40 + text.indexOf('旧桥'))
  assert.equal(citedPassage(1, refs, checks, answer.length)?.text, text)
})

test('picture quotations need visual checking only if the picture could actually be the cited source', () => {
  const pic = { ...pin, image: 'data:image/jpeg;base64,AAA', text: '', start: 0, end: 0 }
  const refs = [pin, pic]
  const checks = quoteChecks(
    '“Northern Harbor”[2]，“原文不曾提到这件事” [1]，“第三根柱子有字” [2]，“Only An Image” [9]。',
    refs,
  )
  assert.deepEqual(
    checks.map((c) => c.status),
    ['image', 'absent', 'mismatch', 'absent'],
  )
  assert.equal(checks[0].source, 2)
  assert.equal(checks[0].ref?.image, pic.image)
  assert.equal(quoteChecks('图中写着“Northern Harbor”。', [pic])[0].status, 'image')
  assert.equal(quoteChecks('图中写着“Northern Harbor”。', refs)[0].status, 'absent')
  assert.equal(quoteChecks('“Northern Harbor”[2] 和 “Northern Harbor”[2]', refs).length, 1)
})
