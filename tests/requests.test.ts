import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Conversations } from '../src/core/requests'
import type { AgentEvent, AgentRequest, Thread } from '../src/core/types'
const task = {
  turn: { question: '邮筒在哪里？', answer: '', provider: 'codex' as const, refs: [], created: 1 },
  prompt: '材料',
}
function setup() {
  const events = new Set<(e: AgentEvent) => void>()
  const calls: AgentRequest[] = [],
    saved: Thread[] = []
  const queue = new Conversations({
    onReply: (f) => {
      events.add(f)
      return () => {
        events.delete(f)
      }
    },
    ask: async (req) => {
      calls.push(req)
    },
    saveThread: async (t) => {
      saved.push(t)
    },
  })
  const emit = (e: AgentEvent) => {
    for (const f of events) f(e)
  }
  return { queue, calls, saved, emit, events }
}
test('jobs keep streaming through unmounts, isolate books, reject races and save one complete response', async () => {
  const { queue, calls, saved, emit, events } = setup()
  let updates = 0
  const off = queue.subscribe(() => updates++)
  queue.start('a', undefined, task)
  const id = calls[0].id
  off()
  queue.start('a', undefined, task)
  queue.start('b', undefined, task)
  assert.equal(calls.length, 2)
  emit({ id, delta: '临时' })
  emit({ id: calls[1].id, delta: 'B' })
  assert.equal(queue.get('b')?.turn.answer, 'B')
  assert.equal(queue.get('a')?.turn.answer, '临时')
  emit({ id, replace: '旧桥北侧 [1]' })
  emit({ id, done: true })
  emit({ id, done: true })
  await new Promise((r) => setImmediate(r))
  assert.equal(updates, 1)
  const result = queue.get('a')
  assert.equal(result?.thread?.turns.length, 1)
  assert.equal(result?.thread?.turns[0].answer, '旧桥北侧 [1]')
  assert.equal(saved.length, 1)
  assert.equal(events.size, 1)
  queue.dismiss('a', id)
  assert.equal(queue.get('a'), undefined)
  queue.dismiss('b', calls[1].id)
  assert.ok(queue.get('b'))
  emit({ id: calls[1].id, done: true, error: '已停止生成' })
  assert.equal(queue.get('b')?.error, '已停止生成')
  assert.equal(saved.length, 1)
  assert.equal(events.size, 0)
})
test('an explicitly attached crop travels with this question only and is retained in its local sources', async () => {
  const { queue, calls, saved, emit } = setup()
  const figure = {
    title: '插图',
    section: 2,
    start: 0,
    end: 0,
    text: '',
    image: 'data:image/jpeg;base64,example-only',
  }
  queue.start('a', undefined, { ...task, turn: { ...task.turn, refs: [figure] } })
  assert.equal(calls[0].image, figure.image)
  emit({ id: calls[0].id, delta: '看图可知 [1]' })
  emit({ id: calls[0].id, done: true })
  await new Promise((r) => setImmediate(r))
  assert.equal(saved[0].turns[0].refs[0].image, figure.image)
  queue.dismiss('a', calls[0].id)
  queue.start('a', saved[0], task)
  assert.equal(calls[1].image, undefined)
})

test('per-turn model and effort are dispatched, frozen in history and never carried to a different provider', async () => {
  const { queue, calls, saved, emit } = setup()
  const job = { ...task, turn: { ...task.turn, model: 'model-local', effort: 'xhigh' as const } }
  queue.start('first', undefined, job)
  assert.equal(calls[0].effort, 'xhigh')
  assert.equal(calls[0].model, 'model-local')
  emit({ id: calls[0].id, delta: 'hello' })
  emit({ id: calls[0].id, done: true })
  await new Promise((r) => setImmediate(r))
  assert.equal(saved[0].turns[0].effort, 'xhigh')
  queue.start('second', undefined, job, 'claude')
  assert.equal(calls[1].model, '')
  assert.equal(calls[1].effort, 'max')
})
test('a burst shows first text immediately and saves the exact final answer and resolved model without overriding preferences', async () => {
  const { queue, calls, saved, emit } = setup()
  let renders = 0
  queue.subscribe(() => renders++)
  queue.start('a', undefined, task)
  const id = calls[0].id
  emit({ id, delta: '首' })
  assert.equal(queue.get('a')?.turn.answer, '首')
  for (let i = 0; i < 150; i++) emit({ id, delta: '字' })
  emit({ id, replace: '最终回答 [1]' })
  emit({ id, done: true, actualModel: 'gpt-local' })
  await new Promise((r) => setImmediate(r))
  assert.equal(saved[0].turns[0].answer, '最终回答 [1]')
  assert.equal(saved[0].turns[0].actualModel, 'gpt-local')
  assert.equal(calls[0].model, '')
  assert.ok(renders < 8, 'too many updates: ' + renders)
})

test('continuing a PDF thread from EPUB saves one record while the active file supplies the new evidence', async () => {
  const { queue, calls, saved, emit } = setup()
  const original = { ...task.turn, answer: '前一轮', created: 3 }
  const thread = { book: 'pdf', id: 'common', created: 3, title: '对谈', turns: [original] }
  queue.start('epub', thread, { ...task, turn: { ...task.turn, scope: 'nearby', provider: 'claude' } })
  assert.equal(calls[0].session?.book, 'epub')
  emit({ id: calls[0].id, delta: '新一轮' })
  emit({ id: calls[0].id, done: true })
  await new Promise((r) => setImmediate(r))
  assert.equal(saved[0].book, 'pdf')
  assert.equal(saved[0].id, 'common')
  assert.equal(saved[0].turns[1].edition, 'epub')
  assert.deepEqual(saved[0].turns[0], original)
})
