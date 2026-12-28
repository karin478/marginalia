import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import {
  addMaterial,
  addTurn,
  branchInput,
  here,
  newSpace,
  rememberBranch,
  requestFor,
  type Space,
} from '../src/core/learning'
import { LearningStore } from '../src/core/learning-store'
import { learningRecord } from '../src/main/learning-record'
import type { AgentEvent, AgentRequest } from '../src/core/types'

const folders = new FixtureFolders()
afterEach(() => folders.clean())
const opts = { provider: 'claude', model: '' } as const
function harness(save?: (s: Space, rev: number) => Promise<number>) {
  const events = new Set<(e: AgentEvent) => void>()
  const persisted = new Map<string, Space>()
  const prompts: AgentRequest[] = []
  const writes: string[] = []
  const store = new LearningStore({
    learning: async () => [],
    onReply: (f) => {
      events.add(f)
      return () => {
        events.delete(f)
      }
    },
    saveLearning: async (s, rev) => {
      writes.push(s.id)
      const next = save ? await save(s, rev) : rev + 1
      persisted.set(s.id, { ...s, rev: next })
      return next
    },
    ask: async (req) => {
      prompts.push(req)
      for (const listener of events) listener({ id: req.id, delta: '模拟答复', done: true })
    },
    stop: async () => {},
  })
  return { store, writes, persisted, prompts }
}
test('a failed space does not block a different question or lose the failed draft', async () => {
  const broken = newSpace('未能写入的港口')
  const working = newSpace('正常的灯塔')
  let fail = true
  const { store, writes, persisted, prompts } = harness(async (s, rev) => {
    if (s.id === broken.id && fail) throw Error('暂时只读')
    return rev + 1
  })
  here(broken).draft = '完整保留这句话'
  store.change(broken, true)
  await store.send(working, here(working), '海风从哪边来', opts)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].prompt, /海风从哪边来/)
  assert.equal(persisted.get(working.id)?.nodes[0].turns[0].answer, '模拟答复')
  assert.match(store.error, /未能写入的港口.*暂时只读/)
  assert.equal(store.pending, true)
  await store.send(working, here(working), '继续讨论', opts)
  assert.equal(prompts.length, 2)
  assert.equal(writes.filter((id) => id === broken.id).length, 1)
  fail = false
  assert.equal(await store.flush(), true)
  assert.equal(store.pending, false)
  assert.equal(store.error, '')
  assert.equal(persisted.get(broken.id)?.nodes[0].draft, '完整保留这句话')
})
test('queued saves drain past failures, but a question whose own write fails stays local', async () => {
  const a = newSpace('甲'),
    b = newSpace('乙')
  const { promise, resolve } = Promise.withResolvers<void>()
  const { store, prompts, persisted } = harness(async (s, rev) => {
    if (s.id === a.id) {
      await promise
      throw Error('无法保存')
    }
    return rev + 1
  })
  const one = store.send(a, here(a), '第一问', opts)
  const two = store.send(b, here(b), '第二问', opts)
  resolve()
  await Promise.all([one, two])
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].prompt, /第二问/)
  assert.equal(here(a).turns[0].state, 'error')
  assert.equal(here(a).turns[0].question, '第一问')
  assert.equal(await store.flush(), false)
  assert.equal(persisted.get(b.id)?.nodes[0].turns[0].state, 'done')
})
for (const source of ['answer', 'material'] as const)
  test(
    'follow-up keeps the selected ' + source + ' and its exact preview, without creating children',
    async () => {
      const { store, prompts, persisted } = harness()
      const space = newSpace('港口')
      const n = here(space)
      const material = addMaterial(space, n, { title: '一封信', text: '船夫的来信' })
      const t = addTurn(n, '谁寄的信', opts)
      t.state = 'done'
      t.answer = '坐在船上的人'
      const focus =
        source === 'answer'
          ? { quote: '船上', at: t.id, snapshot: true, offset: 2 }
          : { source: material.id, quote: '船夫', offset: 0 }
      const draft = branchInput(n, focus)
      n.draft = '暂存的普通草稿'
      draft.draft = '这句指谁'
      rememberBranch(n, draft)
      const preview = requestFor(space, n, draft.draft, undefined, draft.refs, focus)
      assert.ok(preview.prompt.endsWith('本轮选文\n' + focus.quote + '\n本轮问题\n这句指谁'))
      await store.send(space, n, draft.draft, opts, draft, focus)
      assert.equal(prompts[0].prompt, preview.prompt)
      assert.equal(space.nodes.length, 1)
      assert.equal(n.draft, '暂存的普通草稿')
      assert.equal(n.forkDrafts, undefined)
      const saved = learningRecord.parse(persisted.get(space.id))
      assert.deepEqual(saved.nodes[0].turns.at(-1)?.focus, focus)
      const removed = requestFor(space, n, '再问一次', undefined, [], undefined)
      assert.doesNotMatch(removed.prompt, /本轮选文/)
    },
  )
test('old and focused turns both survive backup, and unknown quote anchors are rejected', async () => {
  const s = newSpace('校验空间')
  const n = here(s)
  const source = addTurn(n, '旧问题', opts)
  source.answer = '海湾里的声音'
  source.state = 'done'
  const legacy = structuredClone(s)
  assert.deepEqual(learningRecord.parse(legacy), legacy)
  const focus = { quote: '声音', at: source.id, offset: 4 }
  const t = addTurn(n, '新问题', opts, undefined, focus)
  t.state = 'done'
  t.answer = '铃声'
  assert.deepEqual(learningRecord.parse(s).nodes[0].turns[1].focus, focus)
  const root = folders.make('yb-branch-backup-')
  const db = new Library(join(root, 'from')),
    restored = new Library(join(root, 'to'))
  try {
    db.saveLearning(s, 0)
    const snapshot = await saveSnapshot(db, root)
    await mergeSnapshot(restored, snapshot)
    const turns = restored.learning()[0].nodes[0].turns
    assert.equal(turns[0].focus, undefined)
    assert.deepEqual(turns[1].focus, focus)
  } finally {
    db.close()
    restored.close()
  }
  for (const anchor of [
    { ...focus, at: t.id },
    { ...focus, at: newSpace('未知').id },
    { quote: '无效', source: s.id },
    { quote: 'x'.repeat(16001) },
  ]) {
    t.focus = anchor
    assert.equal(learningRecord.safeParse(s).success, false)
  }
})
test('cast drafts stay separate from saved people and survive restore, editing and clean-up', async () => {
  const { writeFileSync } = await import('node:fs')
  const { newDesk } = await import('../src/core/desk')
  const { deskRecord } = await import('../src/main/records')
  const root = folders.make('yb-cast-backup-')
  const db = new Library(join(root, 'from')),
    restored = new Library(join(root, 'to'))
  try {
    const file = join(root, '来信.txt')
    writeFileSync(file, '邮筒旁的旧桥。')
    const { id } = await db.ingest(file)
    const p = { id: 'a', names: '父亲', at: { section: 0, end: 5 }, note: '旧记录' }
    const legacy = { ...newDesk(), people: [p] }
    db.saveDesk(id, legacy)
    assert.deepEqual(db.desk(id), legacy)
    const draft = { names: '旧桥', note: '这只是推测', excluded: ['0-2'], at: { section: 0, end: 5 } }
    const editing = { ...p, note: '草拟修改', names: '' }
    const data = { ...legacy, castDrafts: [draft, editing] }
    db.saveDesk(id, data)
    assert.deepEqual(db.desk(id), data)
    const snapshot = await saveSnapshot(db, root)
    await mergeSnapshot(restored, snapshot)
    const copy = restored.desk(id)!
    assert.deepEqual(copy, data)
    copy.castDrafts![0].note += '，还得验证。'
    restored.saveDesk(id, copy)
    await mergeSnapshot(restored, snapshot)
    assert.equal(restored.desk(id)?.castDrafts?.[0].note, '这只是推测，还得验证。')
    assert.deepEqual(restored.desk(id)?.people, [p])
    for (const bad of [
      { ...draft, note: 'x'.repeat(4001) },
      { ...draft, excluded: ['../../'] },
      { ...draft, at: { section: -1, end: 3 } },
      { ...draft, unknown: 'untrusted' },
    ]) {
      assert.equal(deskRecord.safeParse({ ...legacy, castDrafts: [bad] }).success, false)
    }
    restored.saveDesk(id, legacy)
    assert.deepEqual(restored.desk(id), legacy)
  } finally {
    db.close()
    restored.close()
  }
})
test('a focused follow-up travels with its question in explicit references and exported Markdown, excluding unsubmitted drafts', async () => {
  const { refOf, sessionMarkdown } = await import('../src/core/learning-graph')
  const s = newSpace('船只')
  const n = here(s)
  const m = addMaterial(s, n, { title: '旧航线', text: '船夫\n听见了铃声。无关手稿。' })
  n.material = undefined
  const t = addTurn(n, '这句说的什么', opts, undefined, {
    source: m.id,
    quote: '船夫\n听见了铃声。',
    offset: 0,
  })
  t.state = 'done'
  t.answer = '寺庙在附近。'
  n.draft = '不能附带的草稿'
  const snapshot = refOf(s, n).text
  assert.match(snapshot, /选文：船夫\n听见了铃声。\n我问：这句说的什么/)
  const md = sessionMarkdown(s, [n])
  assert.match(md, /材料　旧航线/)
  assert.match(md, /> 船夫\n> 听见了铃声。\n\n\*\*我：\*\*/)
  assert.doesNotMatch(md + snapshot, /无关手稿|不能附带的草稿/)
})
test('a short reference and a short exchange leave their unused space for the actual reading material', () => {
  const s = newSpace('船只')
  const n = here(s)
  addMaterial(s, n, { title: '长材料', text: '甲'.repeat(250000) })
  const ref = '保留完整引用' + '乙'.repeat(100)
  n.refs = [{ name: '旁证', space: s.id, node: n.id, text: ref }]
  const t = addTurn(n, '已有的问题', opts)
  t.state = 'done'
  t.answer = '这是一段简短的回答。'
  n.refs = t.refs
  const p = requestFor(s, n, '本轮发问')
  assert.ok(p.trimmed)
  assert.ok(p.prompt.length > 159500 && p.prompt.length <= 160000, 'length ' + p.prompt.length)
  assert.ok(p.prompt.includes(ref))
  assert.ok(p.prompt.includes(t.answer))
  assert.equal(p.prompt, requestFor(s, n, '本轮发问').prompt)
})
test('a short material returns space to long references, preserving the first and latest answers', () => {
  const s = newSpace('船只')
  const n = here(s)
  const src = '短材料' + '甲'.repeat(100)
  addMaterial(s, n, { title: '短篇', text: src })
  const first = addTurn(n, '最早的问题', opts)
  first.state = 'done'
  first.answer = '乙'.repeat(18000)
  const latest = addTurn(n, '最新的问题', opts)
  latest.state = 'done'
  latest.answer = '新回答'
  n.refs = Array.from({ length: 6 }, (_, i) => ({
    name: '旁证' + i,
    space: s.id,
    node: n.id,
    text: '丙'.repeat(38500),
  }))
  const p = requestFor(s, n, '再问一次')
  assert.ok(p.trimmed)
  assert.ok(p.prompt.length > 159500 && p.prompt.length <= 160000, 'length ' + p.prompt.length)
  assert.ok(p.prompt.includes(src))
  assert.ok(p.prompt.includes(first.answer))
  assert.ok(p.prompt.includes(latest.answer))
})
test('a long first exchange followed by one small exchange stays complete when both fit', () => {
  const s = newSpace('问答')
  const n = here(s)
  const t = addTurn(n, '最初的问题', opts)
  t.state = 'done'
  t.answer = '长'.repeat(80000)
  const u = addTurn(n, '后续的问题', opts)
  u.state = 'done'
  u.answer = '短'
  const result = requestFor(s, n, '继续问')
  assert.equal(result.trimmed, false)
  assert.ok(result.prompt.includes(t.answer))
  assert.ok(result.prompt.endsWith('继续问'))
})
test('a material-only excerpt is stable on a short follow-up but never authorizes other truncation', () => {
  const s = newSpace('书')
  const n = here(s)
  addMaterial(s, n, { title: '风和潮水', text: '船夫听见了铜铃声。'.repeat(25000) })
  const first = requestFor(s, n, '请介绍')
  assert.ok(first.materialExcerpt)
  const t = addTurn(n, '请介绍', opts)
  t.state = 'done'
  t.answer = '这是一轮简短回答。'
  assert.equal(first.materialExcerpt, requestFor(s, n, '后来呢').materialExcerpt)
  assert.equal(
    requestFor(s, n, '追问', undefined, [
      { space: s.id, node: n.id, name: '旁注', text: '对读', trimmed: true },
    ]).materialExcerpt,
    undefined,
  )
  assert.equal(
    requestFor(s, n, '追问', undefined, [], { at: t.id, quote: '回答' }).materialExcerpt,
    undefined,
  )
  t.answer = '长'.repeat(93000)
  assert.equal(requestFor(s, n, '追问').materialExcerpt, undefined)
})
