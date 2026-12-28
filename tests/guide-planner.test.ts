import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideMatches, firstGuideChapter, keepPlanEdits } from '../src/core/guide-scope'
import type { GuideChapter } from '../src/core/guide'

const entry = (title: string, n = 1): GuideChapter => ({
  source: { id: 'c' + n, title, chars: 600, first: n, last: n, from: 0 },
})
const list = (...names: string[]) => names.map((t, i) => entry(t, i + 1))

test('新书优先定位首个明确的第一章；没有章号时保留导言、序幕和自然章名', () => {
  assert.equal(
    firstGuideChapter(list('扉页', '目录', '第一版序', '导言', '第一章 雾起之前', '第二章 去向')),
    'c5',
  )
  assert.equal(
    firstGuideChapter(list('内容简介', '自序', '第一版序', '第二版序', '导言', '先验感性论')),
    'c5',
  )
  assert.equal(firstGuideChapter(list('Copyright', 'Foreword', 'Contents', 'Chapter One. Start')), 'c4')
  assert.equal(firstGuideChapter(list('作者简介', '序幕', '第二章')), 'c2')
  assert.equal(firstGuideChapter(list('简介', '自序')), 'c1')
  assert.equal(firstGuideChapter(list('Introduction', 'Chapter 10 – later')), 'c1')
  assert.equal(firstGuideChapter(list('序幕', '第一章 · 导语', '第二章')), 'c2')
  assert.equal(firstGuideChapter(list('导言', '第一编·第一章 风', '第二编·第一章 雨')), 'c2')
  assert.equal(firstGuideChapter([]), undefined)
})
test('查找标题、作者主题和小节，忽略全半角大小写和多余间隔，不查作者之外的笔记', () => {
  const c = entry('第 １ 章　On Snow')
  c.plan = {
    weight: 1,
    budget: 20,
    topics: [{ title: '山雾', rounds: ['温度有多低'] }],
    summary: '未读的后文',
  }
  for (const s of ['1章', 'snow', '  On   SNOW', '山雾', '温度', ''])
    assert.equal(guideMatches(c, s), true, s)
  assert.equal(guideMatches(c, '后文'), false)
  assert.equal(guideMatches(c, '山雾', false), false)
})
test('补写被略过的章节时保留同范围内其他草稿，只更新已成稿章的权重，不延用到新选区', () => {
  const edit = {
    key: 'old',
    scope: 'book:a,b,c',
    pending: [null, 'a', 'b'],
    weights: [2, 0, 5],
    style: '按观点对读',
    target: '890',
  }
  const saved = {
    key: 'new',
    scope: edit.scope,
    pending: [null, null, 'b'],
    weights: [2, 3, 3],
    style: '复述',
    target: '260',
  }
  assert.deepEqual(keepPlanEdits(edit, saved), {
    ...saved,
    style: edit.style,
    target: '890',
    weights: [2, 3, 5],
  })
  assert.equal(keepPlanEdits(edit, { ...saved, scope: 'book:x,y' }), undefined)
  assert.equal(keepPlanEdits({ ...edit, weights: [2, 4, 5] }, saved), undefined)
  assert.equal(keepPlanEdits(edit, { ...saved, pending: [null, null, 'c'] }), undefined)
  assert.equal(keepPlanEdits(undefined, saved), undefined)
  assert.equal(keepPlanEdits(edit, edit), edit)
})
