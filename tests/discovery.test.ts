import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planPrompt, parsePlan, discoveryResults, seedWords } from '../src/core/discovery'
const sections = [
  { title: '港口', text: '海岸线上有一座废弃的灯塔。'.repeat(24) },
  {
    title: '旧桥',
    text: '日落时有人在桥头散步。'.repeat(250) + '橡木柱子下刻着水位线。' + '月亮升起。'.repeat(130),
  },
  { title: '潮汐', text: '水位线也叫潮痕。潮痕在花岗岩上延伸了好几米。' },
  { title: 'Later', text: 'A line of seaweed on the rocks is an indicator of high water.' },
]
test('planning prompt excludes body, history, notes and absolute paths, enforces response-only protocol', () => {
  const content = planPrompt('港口', '哪一段提到水文证据？', sections)
  assert.match(content, /旧桥/)
  assert.match(content, /水文证据/)
  assert.doesNotMatch(content, /橡木柱子|花岗岩|seaweed/)
  assert.ok(content.length < 9000)
  assert.match(content, /JSON/)
})
test('accept fenced model output only as inert bounded search terms and valid section numbers', () => {
  const result = parsePlan(
    '```json\n{"keywords":["水位线","潮痕","水位线","  ","tidal mark"],"sections":[0,2,999,2,3,"abc"]}\n```',
    4,
  )
  assert.deepEqual(result, { keywords: ['水位线', '潮痕', 'tidal mark'], sections: [1, 2] })
  assert.throws(() => parsePlan('suggestions: try the shell', 4))
  assert.throws(() => parsePlan('{"keywords":[12,""],"sections":[123]}', 4))
})
test('a vocabulary expansion locates exact excerpts in separate chapters and languages, no invented quotes', () => {
  const hits = discoveryResults(sections, { keywords: ['潮痕', '水位线', 'seaweed'], sections: [0] })
  assert.ok(hits.some((x) => x.section === 2 && x.text.includes('花岗岩')))
  assert.ok(hits.some((x) => x.section === 1 && x.text.includes('橡木柱子')))
  assert.ok(hits.some((x) => x.section === 3))
  assert.ok(hits.some((x) => x.section === 0 && x.basis === '目录线索'))
  for (const h of hits) assert.equal(h.text, sections[h.section].text.slice(h.start, h.end))
  assert.equal(discoveryResults(sections, { keywords: ['没出现的字'], sections: [] }).length, 0)
  assert.ok(seedWords('What did the lighthouse keeper say?').includes('lighthouse'))
  assert.ok(seedWords('他为什么提到潮痕？').includes('潮痕'))
})

import { discoveryWindow } from '../src/core/discovery'
test('a language clue can guide English terms without sending any chapter body', () => {
  const english = [
    {
      title: '第 2 页',
      text: 'The helmsman returned an amber compass to the captain of the second boat. '.repeat(8),
    },
  ]
  const p = planPrompt('海湾', '船长收到的东西是什么？', english)
  assert.match(p, /正文.*英文/)
  assert.doesNotMatch(p, /helmsman|amber compass|captain|second boat/)
})
test('discovery keeps exact chapter offsets and never offers another chapter to the model or user', () => {
  const range = { first: 1, last: 2, from: 5, to: 4, title: '片段' }
  const texts = [
    { title: '前面', text: '点' },
    { title: '页', text: '不要这一句第一个点在这里。' },
    { title: '页2', text: '中间的点秘密' },
    { title: '尾声', text: '点' },
  ]
  const local = discoveryWindow(texts, 'chapter', 1, 3, range)
  const plan = planPrompt('书', '哪个点？', local)
  assert.doesNotMatch(plan, /前面|尾声|秘密|不要这一句/)
  const matches = discoveryResults(local, { keywords: ['点'], sections: [] })
  assert.equal(matches.length, 2)
  assert.equal(matches[0].start, 5)
  for (const r of matches) assert.equal(r.text, texts[r.section].text.slice(r.start, r.end))
  const before = discoveryWindow(texts, 'read', 2, 3)
  assert.ok(!JSON.stringify(before).includes('秘密'))
  assert.equal(discoveryResults(before, { keywords: ['点'], sections: [] }).length, 2)
})
