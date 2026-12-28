import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import type { Guide, GuideMark, GuideTurn } from '../src/core/guide'
import { guideEvidence, guideNotesView, type NoteThread } from '../src/ui/guide-notes'

const base: GuideMark = {
  key: 'point',
  chapter: 'c1',
  round: 'r2',
  title: '旧稿里的小节',
  text: '海雾阻挡了视线',
  created: 1,
  refs: ['远处的灯', '岸边的钟', '停泊的船'].map((text, i) => ({
    text,
    title: '第' + (i + 1) + '节',
    start: 0,
    end: text.length,
    section: i,
  })),
}
const turn = (
  id: string,
  created: number,
  question: string,
  parent?: string,
  answer = '听钟声。',
): GuideTurn => ({
  ...base,
  id,
  created,
  parent,
  question,
  answer,
  context: '私密检索词',
  model: '内部模型编号',
})
function fixture(): Pick<Guide, 'chapters' | 'marks' | 'turns'> {
  return {
    chapters: ['港口', '山顶'].map((title, i) => ({
      source: { id: 'c' + (i + 1), title, first: i, last: i, from: 0, chars: 100 },
      rounds: ['r1', 'r2'].map((id) => ({ id, title: '新版标题', topic: '示例', blocks: [], concepts: [] })),
    })),
    marks: [
      { ...base, chapter: 'c2', text: '云层' },
      { ...base, round: 'r1', created: 8, text: '灯塔' },
    ],
    turns: [
      turn('b', 4, '另一种办法？', 'a'),
      turn('a', 1, '船长怎么认路？'),
      turn('a1', 2, '举个例子', 'a'),
      turn('a2', 5, '然后呢？', 'a1', '声音从 Station 东侧传来。'),
      turn('c', 3, '船长怎么认路？'),
    ],
  }
}

test('同名首问互不合并，追问按父子关系排序，分支清晰，默认续接最近一问', () => {
  const g = fixture()
  const original = JSON.stringify(g)
  const { groups, threads } = guideNotesView(g, 'all', '')
  assert.equal(threads, 2)
  assert.deepEqual(
    groups.map((group) => group.chapter.title),
    ['港口', '山顶'],
  )
  assert.deepEqual(
    groups[0].rows.map((r) => r.kind),
    ['mark', 'thread', 'thread'],
  )
  const thread = groups[0].rows[1] as NoteThread
  assert.deepEqual(
    thread.turns.map((t) => t.turn.id),
    ['a', 'a1', 'a2', 'b'],
  )
  assert.deepEqual(
    thread.turns.map((t) => t.depth),
    [0, 1, 2, 1],
  )
  assert.deepEqual(
    thread.turns.map((t) => t.branch),
    ['', '1', '1', '2'],
  )
  assert.equal(thread.target.id, 'a2')
  assert.equal(thread.entry.title, '旧稿里的小节')
  assert.equal(JSON.stringify(g), original)
})

test('命中追问保留祖先、原分支号和续接位置，其他分支不混进来', () => {
  const g = fixture()
  const thread = guideNotesView(g, 'threads', '  STATION  ').groups[0].rows[0] as NoteThread
  assert.deepEqual(
    thread.turns.map((t) => t.turn.id),
    ['a', 'a1', 'a2'],
  )
  assert.deepEqual(
    thread.turns.map((t) => t.answerMatch),
    [false, false, true],
  )
  assert.equal(thread.target.id, 'a2')
  const sibling = guideNotesView(g, 'threads', '另一种').groups[0].rows[0] as NoteThread
  assert.deepEqual(
    sibling.turns.map((t) => t.turn.id),
    ['a', 'b'],
  )
  assert.equal(sibling.turns[1].branch, '2')
  assert.equal(sibling.target.id, 'b')
  const earlier = guideNotesView(g, 'threads', '举个例子').groups[0].rows[0] as NoteThread
  assert.equal(earlier.target.id, 'a1')
})

test('关键词同时见于小节标题和某条追问时，优先保留并续接直接命中的支线', () => {
  const g = fixture()
  for (const turn of g.turns) turn.title = '举个例子说明'
  const thread = guideNotesView(g, 'threads', '举个例子').groups[0].rows[0] as NoteThread
  assert.equal(thread.target.id, 'a1')
  assert.deepEqual(
    thread.turns.map((t) => t.turn.id),
    ['a', 'a1'],
  )
})

test('分类可叠加章节、原讲解、标记搜索，隐藏的上下文和原文材料不会造成无关命中', () => {
  const g = fixture()
  assert.equal(guideNotesView(g, 'marks', '灯塔').groups[0].rows.length, 1)
  assert.equal(guideNotesView(g, 'threads', '灯塔').groups.length, 0)
  assert.equal(guideNotesView(g, 'marks', '山顶').groups[0].chapter.id, 'c2')
  assert.equal(guideNotesView(g, 'threads', '海雾').groups[0].rows.length, 2)
  assert.equal(guideNotesView(g, 'threads', '港口').groups[0].rows.length, 2)
  for (const q of ['私密检索词', '内部模型编号', '岸边的钟', '新版标题']) {
    assert.equal(guideNotesView(g, 'all', q).groups.length, 0)
  }
  assert.equal(guideNotesView({ ...g, marks: [], turns: [] }, 'all', '').groups.length, 0)
})

test('历史记录父节点丢失或循环仍可读，不提供会抛错的继续按钮', () => {
  const g = fixture()
  g.turns = [turn('x', 1, '旧问', 'gone'), turn('y', 2, '分支', 'z'), turn('z', 3, '追问', 'y')]
  const rows = guideNotesView(g, 'threads', '').groups[0].rows as NoteThread[]
  assert.deepEqual(rows.flatMap((row) => row.turns.map((t) => t.turn.id)).sort(), ['x', 'y', 'z'])
  assert.ok(rows.every((row) => !row.canResume))
})

test('仅收录回答真正可点击的编号，去重并保留原始序号、原文位置，忽略公式、示例代码、链接和越界编号', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  Object.assign(globalThis, {
    document: dom.window.document,
    window: dom.window,
    NodeFilter: dom.window.NodeFilter,
  })
  try {
    const found = guideEvidence({
      answer: '参考 **[3]** 和 [1]、[3]。' + '\u0060[2]\u0060 $[2]$ [2](example) [19] [0]',
      refs: base.refs,
    })
    assert.deepEqual(
      found.cited.map((r) => r.n),
      [1, 3],
    )
    assert.deepEqual(
      found.retrieved.map((r) => r.n),
      [2],
    )
    assert.equal(found.cited[1].passage, base.refs[2])
    assert.equal(found.retrieved[0].passage, base.refs[1])
    const none = guideEvidence({ answer: '没有引文', refs: base.refs })
    assert.equal(none.cited.length, 0)
    assert.equal(none.retrieved.length, 3)
  } finally {
    dom.window.close()
  }
})
