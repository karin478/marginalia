import test from 'node:test'
import assert from 'node:assert/strict'
import {
  readableGuide,
  readableRounds,
  type Guide,
  type GuideChapter,
  type GuideRound,
} from '../src/core/guide'
const first: GuideRound = {
  id: 'c1-r1',
  topic: '甲',
  title: '一',
  blocks: [{ title: '', text: '一', refs: [] }],
  concepts: [],
}
const extra = { title: '拓展', text: '多读一点', refs: [] }
const chapter: GuideChapter = {
  source: { id: 'c1', title: '甲', first: 0, last: 0, from: 0, chars: 3 },
  partial: { rounds: [first], done: 1, total: 2, drafts: 1 },
}
const book: Guide = {
  book: 'abc',
  title: '样书',
  updated: 0,
  choice: { provider: 'claude', model: '' },
  marks: [],
  turns: [],
  chapters: [chapter],
}
test('only accepted contiguous rounds enter reader view and they do not finish a chapter', () => {
  const view = readableGuide(book)
  assert.equal(view.chapters[0].rounds?.[0], first)
  assert.equal(chapter.rounds, undefined)
  assert.equal(
    readableRounds({ ...chapter, partial: { done: 0, total: 2, drafts: 2, rounds: [] } }),
    undefined,
  )
  const end = { ...first, id: 'c1-r2' }
  assert.equal(readableRounds({ ...chapter, rounds: [first, end] })?.[1], end)
})
test('expansion appends to the matching round in reader view without overwriting original prose', () => {
  const g = { ...book, chapters: [{ ...chapter, expansions: { 'c1-r1': [extra], 'c1-r3': [extra] } }] }
  const view = readableGuide(g)
  assert.deepEqual(view.chapters[0].rounds?.[0].blocks, [...first.blocks, extra])
  assert.equal(view.chapters[0].rounds?.length, 1)
  assert.equal(readableGuide(view).chapters[0].rounds?.[0].blocks.length, 2)
  assert.equal(first.blocks.length, 1)
  assert.equal(g.chapters[0].rounds, undefined)
})
