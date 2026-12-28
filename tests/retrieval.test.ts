import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findEvidence, makePrompt } from '../src/core/reading'
import { discoveryResults } from '../src/core/discovery'

const sections = Array.from({ length: 80 }, (_, i) => ({
  title: '第 ' + (i + 1) + ' 节',
  text: '航行记录。海风很轻，岸上只有几排停泊的船。'.repeat(38),
}))
const cases: [number, string, string, string][] = [
  [6, '三号灯塔的维修费用共计七百元。', '三号灯塔修了多少钱？', '灯塔'],
  [
    12,
    'Elliot used a pendulum to measure the interval.',
    'What did Elliot measure the interval with?',
    'pendulum',
  ],
  [16, '清晨的目击者说，门框靠南的一侧被红漆标记。', '门框哪一侧涂了红漆？', '红漆'],
  [25, 'A thick fog arrived at daybreak, delaying the departure.', '清晨出发为何推迟？', 'departure'],
  [33, 'No ship entered the bay on Tuesday.', '周二有船进港吗？', 'Tuesday'],
  [38, 'Driftwood was used as a makeshift anchor.', '临时船锚是什么做的？', 'anchor'],
  [49, '新规禁止渔船靠岸时使用扩音器。', '靠岸时能开扩音器吗？', '扩音器'],
  [55, 'At midnight a bell rang twice above the water.', '午夜有什么声音？', 'midnight'],
  [73, '教室里最后一块玻璃被拆下。', '最后一块玻璃在何处？', '玻璃'],
  [
    78,
    'The helmsman returned the brass compass to the captain.',
    'Which item did the helmsman return?',
    'helmsman',
  ],
]
for (const [i, body] of cases) sections[i].text = body + '\n' + sections[i].text

const base = { sections, section: 0, offset: 0, pins: [], scope: 'book' as const }
test('eighty-section retrieval check: exact words give first hits and a known translation finds each English fact', () => {
  for (const [i, body, question, key] of cases) {
    const result = findEvidence({ ...base, question })
    if (![25, 33, 38, 55].includes(i)) {
      assert.equal(result.refs[0].section, i, question)
      assert.ok(result.refs[0].text.includes(body), question)
    } else if (!result.refs.some((r) => r.text.includes(body))) {
      assert.ok(
        ['one-match', 'no-match'].includes(result.method ?? ''),
        question + ' must be reviewed before sending',
      )
    }
    const hits = discoveryResults(sections, { keywords: [key], sections: [] })
    assert.ok(
      hits.some((h) => h.section === i && h.text.includes(body)),
      key,
    )
  }
})
test('a lone incidental term in a long search is distinct from zero hits or a focused single-term query', () => {
  const question = '清晨出发为何推迟？'
  const result = findEvidence({ ...base, question })
  assert.equal(result.method, 'one-match')
  assert.equal(result.onlyTerm, '清晨')
  assert.equal(result.refs[0].section, 16)
  assert.equal(findEvidence({ ...base, question: '清晨' }).method, 'ranked')
  assert.equal(findEvidence({ ...base, question: '红漆标记在哪里？' }).method, 'ranked')
  const prompt = makePrompt({
    ...result,
    history: [],
    question,
    mode: 'strict',
    scope: 'book',
    title: '航行',
  })
  assert.ok(prompt.includes('只命中一个检索词'))
  assert.ok(!prompt.includes('抽样材料。若材料'))
})
test('a hidden title cannot be the sole match of a read-so-far question', () => {
  const titled = sections.map((s, i) => ({ ...s, title: i === 16 ? '绝密航标' : s.title }))
  const result = findEvidence({
    ...base,
    sections: titled,
    scope: 'read',
    section: 68,
    offset: 4,
    question: '绝密航标在哪里？',
  })
  assert.equal(result.method, 'no-match')
})
test('按主题总结从全书找原文，普通概览仍均匀取材，未读部分保持在范围外', () => {
  const rows = sections.map((x) => ({ ...x }))
  rows[17].text = '从致良知讲起，实践才能辨别判断。' + rows[17].text
  for (const question of [
    '总结作者对致良知的看法',
    '梳理全书中致良知的脉络',
    'Summarize how Elliot recorded the interval.',
  ]) {
    const found = findEvidence({ ...base, sections: rows, question })
    assert.equal(found.method, 'ranked', question)
    assert.equal(found.refs[0].section, question.startsWith('S') ? 12 : 17, question)
  }
  for (const question of ['总结全书', '全书导读，梳理全书', 'Summarize this book', '概述本章']) {
    const found = findEvidence({ ...base, sections: rows, question })
    assert.equal(found.method, 'overview', question)
    assert.equal(found.refs.at(-1)?.section, rows.length - 1)
  }
  const hidden = findEvidence({
    ...base,
    sections: rows,
    scope: 'read',
    section: 14,
    offset: 50,
    question: '总结致良知的作用',
  })
  assert.ok(hidden.refs.every((r) => r.section <= 14))
  assert.ok(!JSON.stringify(hidden.refs).includes('致良知'))
})
test('长问题末段的明确主题不会被开头背景挤走', () => {
  const background =
    '海风吹过东边坡地，山脚下的蓝花长出了很多不一样的叶子，码头上的那些儿童都知道哪里可以捡到五颜六色的小石头，有些人领着小狗走到很远的地方才回来。'
  for (const n of [1, 6]) {
    const question = background.repeat(n) + '我更关心的是，谁在门框上做了红漆标记？'
    const found = findEvidence({ ...base, question })
    assert.equal(found.method, 'ranked')
    assert.equal(found.refs[0].section, 16)
  }
})
