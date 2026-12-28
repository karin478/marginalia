import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import {
  newSpace,
  branchInput,
  rememberBranch,
  discardBranch,
  addTurn,
  blankCard,
  blankName,
  removeCard,
  untouched,
  child,
  ancestry,
  requestFor,
  here,
  addMaterial,
  pointTo,
  learningUrl,
  parseLearningUrl,
  visibleTree,
  type Space,
} from '../src/core/learning'
import { learningRecord } from '../src/main/learning-record'
import { LearningStore } from '../src/core/learning-store'
import { sessionMarkdown } from '../src/core/learning-graph'
import type { AgentEvent, AgentRequest } from '../src/core/types'
const folders = new FixtureFolders()
afterEach(() => folders.clean())
const opts = { provider: 'codex', model: '', effort: 'high' } as const
function talk(s: Space, q: string, a: string) {
  const t = addTurn(here(s), q, opts)
  t.answer = a
  t.state = 'done'
  return t
}
function tree() {
  const s = newSpace('一战')
  const root = here(s)
  const r = talk(s, '起点', '七月危机 + 战后秩序')
  talk(s, '太晚了', '父亲新增的秘密')
  const other = child(s, root.id, { at: r.id }, '战后秩序')
  talk(s, '兄弟不能被看到', '巴黎和会')
  const july = child(s, root.id, { at: r.id, quote: '七月危机', offset: 0 }, '七月危机')
  const j = talk(s, '七月哪一天', '7 月 23 日')
  talk(s, '同一分支补问', '迟到的答案')
  const leaf = child(s, july.id, { at: j.id, quote: '23 日' }, '最后通牒')
  return { s, root, r, other, july, leaf }
}
test('ancestor snapshots stop at each fork and never import sideways conversation', () => {
  const { s, root, july, leaf } = tree()
  assert.deepEqual(
    ancestry(s, leaf.id).map((n) => n.id),
    [root.id, july.id, leaf.id],
  )
  const { prompt, trimmed } = requestFor(s, leaf, '新问题')
  assert(!trimmed)
  for (const token of ['起点', '七月危机', '7 月 23 日', '新问题']) assert.ok(prompt.includes(token))
  for (const token of ['父亲新增的秘密', '巴黎和会', '迟到的答案']) assert.ok(!prompt.includes(token))
  assert.equal(s.nodes.length, 4)
  assert.throws(() => child(s, root.id, { at: 'unknown' }, '不能静默改成末尾'))
  root.done = true
  assert(!leaf.done)
  assert.equal(learningRecord.parse(s).nodes.length, 4)
})
test('unanswered parent and material versions have stable boundaries', () => {
  const s = newSpace('书')
  const root = here(s)
  const m = addMaterial(s, root, { title: '原文', text: '很早的材料' })
  const branch = child(s, root.id, { quote: '很早', source: m.id }, '问题')
  assert.equal(branch.material, m.id)
  s.active = root.id
  addMaterial(s, root, { title: '替换', text: '后来的材料' })
  talk(s, '不应看见', '也不应看见')
  const req = requestFor(s, branch, '然后呢')
  assert.match(req.prompt, /很早的材料/)
  assert.doesNotMatch(req.prompt, /后来的材料|不应看见/)
  assert.equal(learningRecord.parse(s).materials.length, 2)
})
test('long paths use an explicit history budget, keep first and last, never discard the new question', () => {
  const s = newSpace('长对谈')
  talk(s, '追踪起点', '初始')
  for (let i = 0; i < 100; i++) talk(s, '问题' + i, '中'.repeat(2200))
  talk(s, '昨天', '最后一个独有答案')
  const r = requestFor(s, here(s), '新的问题')
  assert.ok(r.prompt.length <= 160000 && r.trimmed)
  assert.match(r.prompt, /追踪起点/)
  assert.match(r.prompt, /最后一个独有答案/)
  assert.match(r.prompt, /新的问题/)
  assert.equal(here(s).turns.length, 102)
})
test('deep traversal, fold and malformed snapshots', () => {
  const { s, root } = tree()
  for (let i = 0; i < 160; i++) child(s, s.active, {}, '再问第' + i + '层')
  assert.equal(ancestry(s, s.active).length, 163)
  assert.equal(visibleTree(s).length, 164)
  root.fold = true
  assert.equal(visibleTree(s).length, 1)
  root.fold = false
  const url = learningUrl(s.id, s.active)
  assert.deepEqual(parseLearningUrl(url), { space: s.id, node: s.active })
  assert.equal(parseLearningUrl(url + '/..'), null)
  assert.equal(parseLearningUrl('yebian://learn/../../x'), null)
  learningRecord.parse(s)
  const bad = structuredClone(s)
  bad.nodes[1].parent = bad.nodes[1].id
  assert.equal(learningRecord.safeParse(bad).success, false)
  const stale = structuredClone(s)
  stale.nodes[1].origin = { at: crypto.randomUUID() }
  assert.equal(learningRecord.safeParse(stale).success, false)
  assert.throws(() => pointTo(s, 'not-found'))
})
test('sqlite, optimistic revisions, backup merge and collision safety', async () => {
  const base = folders.make('study-db-')
  const a = new Library(join(base, 'a')),
    b = new Library(join(base, 'b'))
  try {
    const { s, root, r } = tree()
    root.draft = '尚未发送的主线问题'
    const branch = branchInput(root, { at: r.id, snapshot: true })
    branch.draft = '独立的分支草稿'
    rememberBranch(root, branch)
    a.saveLearning(s, 0)
    const copy = a.learning()[0]
    assert.equal(copy.rev, 1)
    assert.equal(copy.active, s.active)
    assert.throws(() => a.saveLearning(s, 0))
    const dir = await saveSnapshot(a, base)
    await mergeSnapshot(b, dir)
    assert.deepEqual(b.learning(), a.learning())
    copy.nodes[0].name = '本机新修改'
    b.saveLearning(copy, 1)
    await mergeSnapshot(b, dir)
    assert.equal(b.learning()[0].nodes[0].name, '本机新修改')
  } finally {
    a.close()
    b.close()
  }
})
test('sending, streaming and model text are incapable of opening branches; retries and switching keep original node', async () => {
  const listeners = new Set<(e: AgentEvent) => void>()
  const dispatch = (e: AgentEvent) => {
    for (const receive of listeners) receive(e)
  }
  const calls: AgentRequest[] = [],
    writes: Space[] = []
  const store = new LearningStore({
    learning: async () => [],
    saveLearning: async (s, rev) => {
      writes.push(structuredClone(s))
      return rev + 1
    },
    onReply: (f) => {
      listeners.add(f)
      return () => {
        listeners.delete(f)
      }
    },
    ask: async (q) => {
      calls.push(q)
    },
    stop: async () => {},
  })
  await store.load()
  const s = store.create('测试'),
    first = here(s)
  await store.send(s, first, 'breakdown', opts)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].session, undefined)
  const id = calls[0].id
  dispatch({ id, delta: '新增分支：A、B、C、D' })
  dispatch({ id, done: true })
  assert.equal(s.nodes.length, 1)
  const b = child(s, first.id, { at: first.turns[0].id }, '问 A')
  await store.send(s, b, '手动开枝', opts)
  await store.send(s, first, '继续原对谈', opts)
  dispatch({ id: calls[2].id, replace: '只属于原对谈' })
  dispatch({ id: calls[1].id, delta: '只属于 A' })
  dispatch({ id: calls[1].id, done: true })
  dispatch({ id: calls[2].id, done: true })
  await store.flush()
  assert.equal(s.nodes.length, 2)
  assert.equal(writes.at(-1)?.nodes[1].turns[0].answer, '只属于 A')
  assert.equal(first.turns[1].answer, '只属于原对谈')
  assert.doesNotMatch(requestFor(s, b, '再问').prompt, /只属于原对谈/)
})

test('forking from an answer uses its exact material, the topic plus button uses the active material', () => {
  const s = newSpace('假设')
  const root = here(s)
  const original = addMaterial(s, root, { title: '原材料', text: '早期独有信息' })
  const a = talk(s, '第一问', '第一答')
  const newer = addMaterial(s, root, { title: '新材料', text: '晚期独有信息' })
  const branch = child(s, root.id, { at: a.id, snapshot: true }, '从第一答分支')
  assert.equal(branch.material, original.id)
  assert.doesNotMatch(requestFor(s, branch, '问').prompt, /晚期独有信息/)
  const other = child(s, root.id, { at: a.id }, '从节点分支')
  assert.equal(other.material, newer.id)
  assert.equal(learningRecord.parse(s).nodes.length, 3)
})
test('a later material cannot enter an earlier text-only fork; a quoted request matches its preview', () => {
  const s = newSpace('无材料')
  const root = here(s)
  const t = talk(s, '主线', '等一等')
  addMaterial(s, root, { title: 'X', text: '不能泄露的材料内容' })
  const anchor = { at: t.id, quote: '等一等', snapshot: true }
  const before = requestFor(s, root, '怎么回事', anchor)
  const fork = child(s, root.id, anchor, '怎么回事')
  assert.equal(before.prompt, requestFor(s, fork, '怎么回事').prompt)
  assert.equal(fork.material, undefined)
  assert.doesNotMatch(before.prompt, /不能泄露的材料内容/)
})
test('one very long space keeps a stable preview and orders recent answers without changing model context across manual links', () => {
  const s = newSpace('主干')
  const n = here(s)
  addMaterial(s, n, { title: '一本书', text: 'A'.repeat(1400000) })
  n.refs = [{ name: '旁支', node: crypto.randomUUID(), space: s.id, text: 'B'.repeat(37000) }]
  for (let i = 0; i < 80; i++) talk(s, '问题 ' + i, '回答 ' + i + ' ' + String(i).repeat(1000))
  const result = requestFor(s, n, '本轮的唯一问句')
  assert.ok(result.trimmed)
  assert.ok(result.prompt.length <= 160000)
  assert.ok(result.prompt.includes('问题 0\n') && result.prompt.includes('问题 79\n'))
  assert.ok(result.prompt.endsWith('本轮的唯一问句'))
})

test('shutdown freezes partial replies, reloading an unexpected pending state requires a manual retry', async () => {
  const listeners = new Set<(e: AgentEvent) => void>()
  const stopped: string[] = []
  const asks: AgentRequest[] = []
  let persisted: Space
  const client = {
    learning: async () => (persisted ? [structuredClone(persisted)] : []),
    saveLearning: async (s: Space, rev: number) => {
      persisted = structuredClone(s)
      persisted.rev = rev + 1
      return persisted.rev
    },
    onReply: (f: (e: AgentEvent) => void) => {
      listeners.add(f)
      return () => {
        listeners.delete(f)
      }
    },
    ask: async (q: AgentRequest) => {
      asks.push(q)
    },
    stop: async (id: string) => {
      stopped.push(id)
    },
  }
  const store = new LearningStore(client)
  await store.load()
  const s = store.create('A')
  await store.send(s, here(s), '这条没有结束', opts)
  const id = asks[0].id
  for (const f of listeners) f({ id, delta: '已经看到的部分' })
  await store.interrupt()
  assert.equal(listeners.size, 0)
  assert.deepEqual(stopped, [id])
  assert.equal(persisted!.nodes[0].turns[0].answer, '已经看到的部分')
  assert.equal(persisted!.nodes[0].turns[0].state, 'error')
  persisted!.nodes[0].turns[0].state = 'pending'
  const fresh = new LearningStore(client)
  await fresh.load()
  await fresh.flush()
  assert.equal(fresh.active, 0)
  assert.equal(asks.length, 1)
  assert.equal(persisted!.nodes[0].turns[0].state, 'error')
  assert.match(persisted!.nodes[0].turns[0].error ?? '', /被中断/)
})
test('no prompt goes out on a failed local write, and drafts are durable after explicit retry', async () => {
  let fail = true,
    count = 0
  const writes: Space[] = []
  const store = new LearningStore({
    learning: async () => [],
    onReply: () => () => {},
    stop: async () => {},
    ask: async () => {
      count++
    },
    saveLearning: async (s, rev) => {
      if (fail) throw Error('暂时不可写')
      writes.push(structuredClone(s))
      return rev + 1
    },
  })
  await store.load()
  const s = store.create('不会发出去')
  await store.send(s, here(s), '保留这条问题', opts)
  assert.equal(count, 0)
  assert.equal(here(s).turns[0].state, 'error')
  await store.flush()
  assert.ok(store.error)
  fail = false
  here(s).draft = '我准备好的新问题'
  store.change(s, true)
  assert.equal(await store.flush(), true)
  assert.equal(writes.at(-1)?.nodes[0].draft, '我准备好的新问题')
  assert.equal(store.error, '')
})
test('restoring while the learning room is loaded recovers unfinished imports without resubmitting them', async () => {
  const recovered = newSpace('断点')
  addTurn(here(recovered), '未答复的问题', opts)
  let incoming: Space[] = []
  const store = new LearningStore({
    learning: async () => structuredClone(incoming),
    onReply: () => () => {},
    stop: async () => {},
    ask: async () => assert.fail('automatic retry'),
    saveLearning: async (_, rev) => rev + 1,
  })
  await store.load()
  incoming = [recovered]
  await store.refresh()
  await store.refresh()
  await store.flush()
  assert.equal(store.spaces.length, 1)
  assert.equal(store.spaces[0].nodes[0].turns[0].state, 'error')
})

test('fork drafts are per selection, do not become nodes, and never leak into a different prompt or exported notes', () => {
  const { s, root, r, other } = tree()
  root.draft = '尚未发出的主线问题'
  root.refs = [{ space: s.id, node: other.id, name: '旁线', text: '主线才用得上的引用' }]
  const a = { at: r.id, quote: '原话', offset: 2, snapshot: true },
    b = { ...a, offset: 6 }
  const first = branchInput(root, a)
  rememberBranch(root, first)
  assert.equal(root.forkDrafts, undefined)
  first.draft = '还没问的第一题'
  first.refs = [{ space: s.id, node: other.id, name: '对照', text: '第一题单独引用', trimmed: true }]
  rememberBranch(root, first)
  const second = branchInput(root, b)
  second.draft = '还没问的第二题'
  rememberBranch(root, second)
  assert.equal(branchInput(root, { ...a }), first)
  assert.equal(branchInput(root, b), second)
  assert.equal(s.nodes.length, 4)
  const normal = requestFor(s, root, root.draft)
  assert.match(normal.prompt, /主线才用得上的引用/)
  assert.doesNotMatch(normal.prompt, /第一题单独引用|还没问的/)
  const preview = requestFor(s, root, first.draft, a)
  assert.match(preview.prompt, /第一题单独引用/)
  assert.equal(preview.trimmed, true)
  assert.doesNotMatch(preview.prompt, /主线才用得上|尚未发出|还没问的第二题/)
  assert.doesNotMatch(requestFor(s, root, second.draft, b).prompt, /第一题单独引用|主线才用得上/)
  assert.doesNotMatch(sessionMarkdown(s, [root]), /还没问的|尚未发出|第一题单独引用|主线才用得上/)
  learningRecord.parse(s)
  const next = child(s, root.id, a, first.draft)
  next.refs = first.refs
  discardBranch(root, first)
  assert.equal(preview.prompt, requestFor(s, next, first.draft).prompt)
  assert.equal(branchInput(root, b), second)
  second.draft = ''
  rememberBranch(root, second)
  assert.equal(root.forkDrafts, undefined)
  assert.equal(root.draft, '尚未发出的主线问题')
})
test('restored fork drafts reject a different parent, broken material or duplicate anchor', () => {
  const { s, root, r, other } = tree()
  const draft = branchInput(root, { at: r.id })
  draft.draft = '核对草稿'
  rememberBranch(root, draft)
  learningRecord.parse(s)
  for (const origin of [{ at: other.turns[0].id }, { source: crypto.randomUUID() }]) {
    const copy = structuredClone(s)
    copy.nodes[0].forkDrafts![0].origin = origin
    assert(!learningRecord.safeParse(copy).success)
  }
  root.forkDrafts!.push(structuredClone(draft))
  assert(!learningRecord.safeParse(s).success)
})

test('a shared composer preview uses the visible references and cannot borrow an anchored fork draft', () => {
  const { s, root, r } = tree()
  const origin = { at: r.id }
  const anchor = branchInput(root, origin)
  anchor.draft = '以前留在这里的问题'
  anchor.refs = [{ space: s.id, node: root.id, name: '旧引用', text: '与本轮无关' }]
  rememberBranch(root, anchor)
  root.refs = [{ space: s.id, node: root.id, name: '新引用', text: '这次明确选中的内容' }]
  const text = '什么是不成文法'
  const preview = requestFor(s, root, text, origin, root.refs)
  assert.match(preview.prompt, /这次明确选中的内容/)
  assert.doesNotMatch(preview.prompt, /与本轮无关/)
  const n = child(s, root.id, origin, text)
  n.refs = root.refs
  assert.equal(preview.prompt, requestFor(s, n, text).prompt)
  assert.equal(branchInput(root, origin), anchor)
})

test('old spaces and new forests coexist in a full SQLite backup, restore keeps independent prompts and links', async () => {
  const base = folders.make('study-forest-')
  const a = new Library(join(base, 'old')),
    b = new Library(join(base, 'new'))
  try {
    const { addRoot } = await import('../src/core/learning')
    const { relate } = await import('../src/core/learning-graph')
    const { s: original } = tree()
    a.saveLearning(original, 0)
    const s = newSpace('旧根')
    const first = here(s)
    talk(s, '起初的内容', '一份不相关的讨论')
    const extra = addRoot(s, '第二个主题', { x: -123, y: 567 })
    s.free = true
    const r = talk(s, '新话题', '只与第二根有关的内容')
    const n = child(s, extra.id, { at: r.id }, '再下一层')
    n.draft = '还没问完'
    relate([s], s, first, s, n, '相关')
    a.saveLearning(s, 0)
    const data = await saveSnapshot(a, base)
    await mergeSnapshot(b, data)
    await mergeSnapshot(b, data)
    assert.deepEqual(b.learning(), a.learning())
    const restored = b.learning().find((it) => it.id === s.id)!
    const prompt = requestFor(restored, here(restored), '继续').prompt
    assert.match(prompt, /第二根/)
    assert.doesNotMatch(prompt, /不相关的讨论|起初的内容/)
    assert.equal(here(restored).draft, '还没问完')
  } finally {
    a.close()
    b.close()
  }
})

test('canvases saved in the removed outline and reading views open as a map', () => {
  const s = newSpace('旧画布')
  for (const view of ['map', 'outline', 'compare'])
    assert.equal(learningRecord.parse({ ...s, view }).view, 'map')
  assert.throws(() => learningRecord.parse({ ...s, view: 'grid' }))
})

test('a question is sent as typed, context is added without any house instructions', () => {
  const s = newSpace('普法战争')
  const n = here(s)
  assert.equal(requestFor(s, n, '普法战争').prompt, '普法战争')
  talk(s, '普法战争', '1870 年开战')
  const { prompt } = requestFor(s, n, '用简单的话讲')
  assert.ok(prompt.startsWith('沿途对谈\n'))
  assert.ok(prompt.endsWith('\n本轮问题\n用简单的话讲'))
  assert.doesNotMatch(prompt, /Mermaid|Markdown|你正在|默认简体|你只能/)
})
test('a blank card is a branch at the last answer; its own title travels only with the first question', () => {
  const s = newSpace('一战')
  const root = here(s)
  const t = talk(s, '一战', '1914 年')
  const card = blankCard(s, root.id, { at: t.id })
  assert.equal(card.name, blankName)
  assert.equal(card.parent, root.id)
  assert.equal(s.active, card.id)
  assert.ok(!requestFor(s, card, '讲讲').prompt.includes(blankName))
  card.name = '法国的处境'
  assert.match(requestFor(s, card, '讲讲').prompt, /1914 年[^]*当前卡片\n法国的处境\n本轮问题\n讲讲$/)
  talk(s, '讲讲', '好')
  assert.doesNotMatch(requestFor(s, card, '再讲讲').prompt, /当前卡片/)
  assert.equal(learningRecord.parse(s).nodes.length, 2)
})
test('only an untouched card can be removed, together with nothing else', () => {
  const s = newSpace('一战')
  const root = here(s)
  const card = blankCard(s, root.id, {})
  const kept = blankCard(s, root.id, {})
  assert.ok(untouched([s], s, card) && !untouched([s], s, root))
  const inner = blankCard(s, kept.id, {})
  kept.fold = false
  assert.ok(!untouched([s], s, kept))
  inner.draft = '写到一半'
  assert.ok(!untouched([s], s, inner))
  inner.draft = ''
  s.links.push({ id: crypto.randomUUID(), from: root.id, space: s.id, to: inner.id, label: '相关' })
  assert.ok(!untouched([s], s, inner))
  assert.throws(() => removeCard([s], s, inner))
  s.active = card.id
  removeCard([s], s, card)
  assert.equal(s.active, root.id)
  assert.equal(s.nodes.length, 3)
  assert.equal(learningRecord.parse(s).nodes.length, 3)
})
