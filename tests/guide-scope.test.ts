import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectedGuideChapters, type GuideChapter } from '../src/core/guide'
import { isGuidePreface, guideBatch, guideTarget, nextGuideChapter } from '../src/core/guide-scope'

const chapters: GuideChapter[] = ['简介', '自序', '第一版序', '第二版序', '导言', '先验感性论'].map(
  (title, i) => ({
    source: { id: 'c' + (i + 1), title, first: i, last: i, from: 0, chars: (i + 1) * 1000 },
    plan: { summary: title, topics: [], weight: 3, budget: (i + 1) * 200 },
  }),
)
test('识别目录的简介和序，不误去导言、序列和专业正文，操作可逆', () => {
  assert.deepEqual(
    chapters.filter((c) => isGuidePreface(c.source.title)).map((c) => c.source.id),
    ['c1', 'c2', 'c3', 'c4'],
  )
  for (const title of [
    '内容简介',
    '译者序',
    '序言',
    '再版序',
    '作者简介',
    '序',
    '序一',
    'Preface',
    'Foreword',
    '序言：怎样读这本书',
    '初版自序',
    '第二版序言',
    '第 3 版序',
  ])
    assert(isGuidePreface(title), title)
  for (const title of [
    '序列的检测',
    '序章',
    '导论',
    '导言',
    '第一章 导论',
    '第一章 简介',
    '多项式的序',
    '社会秩序',
    'Introduction',
    '前言的重要性',
  ])
    assert(!isGuidePreface(title), title)
})
test('限定范围保持原书编号及顺序，选章目标随未完成原文改变，已完成稿件不参与重分配', () => {
  assert.equal(selectedGuideChapters({ chapters }).length, 6)
  const selection = ['c6', 'c2', 'c4']
  assert.deepEqual(
    selectedGuideChapters({ chapters, selection }).map((c) => c.source.title),
    ['自序', '第二版序', '先验感性论'],
  )
  const rows = chapters.map((c, i) => (i === 1 ? { ...c, rounds: [] } : c))
  const weights = [0, 3, 0, 1, 0, 2]
  assert.equal(guideTarget(rows, selection), 2000)
  assert.deepEqual(guideBatch(rows, selection, weights, 2000), [0, 400, 0, 500, 0, 1500])
  assert.equal(guideTarget(rows, ['c2']), 0)
  assert.equal(guideTarget(rows, ['c2', 'c4'], 10), 400)
})

test('只加下一章按已写的正文接续，不回头把排除的简介、序和导言当作下一章', () => {
  const rows = chapters.map((c, i) => (i === 4 ? { ...c, rounds: [] } : c))
  assert.equal(nextGuideChapter(rows)?.source.id, 'c6')
  assert.equal(nextGuideChapter([...rows.slice(0, 5), { ...rows[5], rounds: [] }]), undefined)
})

test('试读后补章时，已写章节和选择略过的长章都不会把额度推给新增短章', () => {
  const rows = structuredClone(chapters.slice(0, 3))
  rows[0].source.chars = 100000
  rows[0].plan!.weight = 0
  rows[0].plan!.budget = 0
  rows[1].rounds = []
  rows[2].source.chars = 2000
  const selection = ['c1', 'c2', 'c3']
  assert.equal(guideTarget(rows, selection), 400)
  assert.equal(guideTarget(rows, selection, 10), 200)
  assert.equal(guideTarget(rows, selection, 30, [0, 3, 3]), 600)
  assert.equal(guideTarget(rows, selection, 20, [3, 3, 3]), 20400)
  assert.equal(guideTarget(rows, selection, 20, [3, 3, 0]), 20000)
  assert.deepEqual(guideBatch(rows, selection, [0, 3, 3], guideTarget(rows, selection)), [0, 400, 400])
})
