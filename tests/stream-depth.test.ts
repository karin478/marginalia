import test from 'node:test'
import assert from 'node:assert/strict'
import { guideTopicsAtDepth, guideCoverage, setGuideDepth } from '../src/core/guide-depth'
import type { GuidePlan } from '../src/core/guide'
const seed = (): GuidePlan => ({
  budget: 888,
  weight: 3,
  summary: '练习',
  topics: [
    { title: '信号', rounds: ['第一封信', '第二封信', '第三封信'] },
    { title: '回声', part: 0, rounds: ['钟声', '回音'] },
    { title: '孤独的岛屿', part: 1, rounds: ['原文很短'] },
    { title: '回家', part: 2, rounds: ['看见灯光', '港口的桅杆', '钟响', '靠岸'] },
  ],
})
test('缩短时让每个原文分组都有讲解，覆盖完整提纲，恢复后回到原始顺序', () => {
  const plan = seed(),
    initial = structuredClone(plan)
  assert.equal(guideCoverage(plan, 0, 1), undefined)
  const fast = guideTopicsAtDepth(plan, 5)
  assert.deepEqual(plan, initial)
  assert.deepEqual(
    fast.flatMap((t) => t.rounds.map(() => t.part ?? 0)),
    [0, 0, 1, 2],
  )
  setGuideDepth(plan, 5)
  assert.deepEqual(plan.topics, fast)
  assert.equal(plan.depth, 5)
  assert.deepEqual(
    guideCoverage(plan, 0, 20)?.flat(),
    initial.topics.flatMap((t) => t.rounds),
  )
  assert.deepEqual(guideCoverage(plan, 2, 1), [['原文很短']])
  setGuideDepth(plan, 10)
  assert.deepEqual(plan.topics, guideTopicsAtDepth(initial, 10))
  assert.deepEqual(
    plan.topics.flatMap((t) => t.rounds.map(() => t.part ?? 0)),
    [0, 0, 0, 1, 2, 2],
  )
  setGuideDepth(plan, 20)
  assert.deepEqual(plan.topics, initial.topics)
  assert.equal(plan.fullTopics, undefined)
  assert.equal(guideCoverage(plan, 0, 1), undefined)
})
test('压缩小节尽量保持自然边界并控制标题长度，短章不改标题', () => {
  const p = seed()
  setGuideDepth(p, 5)
  assert.deepEqual(guideCoverage(p, 0, 2), [
    ['第一封信', '第二封信', '第三封信'],
    ['钟声', '回音'],
  ])
  assert.equal(p.topics.find((t) => t.part === 1)?.rounds[0], '原文很短')
  const q = seed()
  q.topics = [
    { title: '题'.repeat(160), rounds: ['𠮷'.repeat(80), '沿河', '安静', '一'.repeat(180), '🛶'.repeat(90)] },
  ]
  for (const t of guideTopicsAtDepth(q, 5)) {
    assert(t.title.length <= 180 && t.title.isWellFormed())
    assert(t.rounds.every((r) => r.length <= 180 && r.isWellFormed()))
  }
})
test('若选择标准或导读，任意分组长度都只合并相邻小节，重复切换不丢失', () => {
  for (const size of [1, 2, 3, 4, 7, 8, 9, 10, 16, 24, 51, 112, 189]) {
    const p = seed()
    p.topics = Array.from({ length: size }, (_, i) => ({ part: 0, title: '主题' + i, rounds: ['标题' + i] }))
    const original = structuredClone(p.topics)
    for (const depth of [5, 10, 5, 20] as const) {
      setGuideDepth(p, depth)
      assert.equal(p.topics.flatMap((t) => t.rounds).length, Math.ceil((size * depth) / 20))
      if (depth !== 20)
        assert.deepEqual(
          guideCoverage(p, 0, 300)?.flat(),
          original.flatMap((t) => t.rounds),
        )
    }
    assert.deepEqual(p.topics, original)
  }
})
