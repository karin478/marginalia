import { test } from 'node:test'
import assert from 'node:assert/strict'
import { discussionsBySection } from '../src/core/discussions'
import type { Thread, Turn } from '../src/core/types'
test('the margin lists genuine discussion points, without cross-book collisions or unrelated retrieved fragments', () => {
  const refs = ['前文', '摘录', '无关', '他书'].map((text, i) => ({
    section: i === 3 ? 0 : i,
    title: '节',
    text,
    start: 0,
    end: 2,
    source: i === 3 ? 'another' : undefined,
  }))
  const turn = (created: number, answer: string, scope: Turn['scope'] = 'book'): Turn => ({
    question: '怎么理解' + created,
    created,
    answer,
    scope,
    refs,
    provider: 'codex',
  })
  const list: Thread[] = [
    {
      id: 'a',
      book: 'this',
      title: '初读',
      created: 1,
      turns: [
        turn(10, '参见 [2]。[2]'),
        turn(20, '另见 [4]'),
        turn(30, '编号错误 [99]'),
        turn(40, '所选片段 [1]', 'selection'),
        turn(55, '没有编号', 'nearby'),
        turn(60, '[1] 和 [2]'),
        turn(70, '代码 `[3]` 不算'),
      ],
    },
  ]
  const index = discussionsBySection(list)
  assert.deepEqual(
    index.get(0)?.map((x) => x.turn),
    [5, 4, 3],
  )
  assert.deepEqual(
    index.get(1)?.map((x) => x.turn),
    [5, 0],
  )
  assert.equal(index.get(1)?.[1].ref.text, '摘录')
  assert.ok(!index.has(2))
  assert.equal(index.get(1)?.[0].thread, 'a')
})

test('questions also appear at an uncited reading position without turning it into evidence, duplicating a match or inventing hidden locations', () => {
  const ref = { section: 1, title: '第 2 页', text: '旧桥', start: 1, end: 3 }
  const view = { section: 8, total: 20, start: 146, end: 310, format: 'PDF' as const, progress: 0.4 }
  const item: Turn = {
    provider: 'codex',
    question: '与前面那句有何不同？',
    answer: '见 [1]',
    created: 101,
    scope: 'selection',
    refs: [ref],
    view,
  }
  const list: Thread[] = [
    {
      id: 'ask',
      book: 'b',
      title: '前后对照',
      created: 99,
      turns: [
        item,
        { ...item, created: 102, view: { ...view, section: 1 } },
        { ...item, created: 103, view: undefined },
        { ...item, created: 104, view: undefined, scope: 'screen', answer: '没有编号。' },
        { ...item, created: 105, error: '取消' },
      ],
    },
  ]
  const index = discussionsBySection(list)
  assert.equal(index.get(8)?.length, 1)
  assert.equal(index.get(8)?.[0].origin, 'position')
  assert.equal(index.get(8)?.[0].ref.start, 146)
  assert.equal(index.get(8)?.[0].ref.text, '')
  assert.equal(index.get(8)?.[0].entry.refs.length, 1)
  assert.deepEqual(
    index.get(1)?.map((x) => x.turn),
    [3, 2, 1, 0],
  )
  assert.ok(index.get(1)?.every((x) => x.origin === 'passage' && x.ref.text === '旧桥'))
})
