import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, readFileSync, symlinkSync, readdirSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { newSpace, addTurn, child, here, requestFor, learningUrl, pointTo } from '../src/core/learning'
import {
  layoutTree,
  relate,
  related,
  refOf,
  sessionMarkdown,
  summaryAsk,
  focusBranch,
} from '../src/core/learning-graph'
import { saveLearningNote, fixtureVault } from '../src/main/vault'
import { learningRecord } from '../src/main/learning-record'
const f = new FixtureFolders()
afterEach(() => f.clean())
function starter() {
  const s = newSpace('同盟')
  const root = here(s)
  const t = addTurn(root, '假如没有结盟？', { provider: 'codex', model: '' })
  t.answer = '**试想** A 和 B。'
  t.state = 'done'
  const a = child(s, root.id, { at: t.id, quote: 'A' }, '意大利')
  const b = child(s, root.id, { at: t.id, quote: 'B' }, '英国')
  b.insight = '这只是我的猜测'
  const other = newSpace('地图集')
  const turn = addTurn(here(other), '另外一边？', { provider: 'claude', model: '' })
  turn.answer = '跨空间的秘密'
  turn.state = 'done'
  return { s, root, a, b, other }
}
test('cross-links are navigable in both directions, label is not a prompt, geometry never changes ancestry', () => {
  const { s, root, a, b, other } = starter()
  const spaces = [s, other]
  const original = requestFor(s, a, '原问题').prompt
  relate(spaces, s, a, s, b, '对比')
  relate(spaces, s, a, other, here(other), '秘密连接')
  assert.equal(related(spaces, s, a).length, 2)
  assert.equal(related(spaces, other, here(other))[0].node.id, a.id)
  assert.throws(() => relate(spaces, s, b, s, a, '重复'))
  assert.throws(() => relate(spaces, s, a, s, a, '自己'))
  assert.equal(requestFor(s, a, '原问题').prompt, original)
  const auto = layoutTree(s, false)
  a.xy = { x: 780, y: 108 }
  assert.equal(layoutTree(s, true).find((x) => x.node === a)?.x, 780)
  assert.deepEqual(layoutTree(s, false), auto)
  assert.equal(a.parent, root.id)
  assert.equal(requestFor(s, a, '原问题').prompt, original)
  learningRecord.parse(s)
})
test('many siblings are reachable, overlapping boxes avoided, focus keeps collapsed state intact', () => {
  const { s, root, a, b } = starter()
  for (let j = 0; j < 20; j++) child(s, b.id, {}, '子问题' + j)
  const grouped = layoutTree(s, false)
  assert.equal(grouped.length, 23)
  assert.equal(new Set(grouped.map((k) => [k.x, k.y].join(','))).size, 23)
  assert.equal(focusBranch(s, b.id).size, 21)
  b.fold = true
  assert.equal(layoutTree(s, false).length, 3)
  pointTo(s, a.id)
  assert(b.fold)
  pointTo(s, s.nodes.at(-1)!.id)
  assert(!b.fold)
  assert.equal(s.nodes[0].id, root.id)
})
test('cross-thread citations freeze; an explicit synthesis draft adds no thread and preserves user language', () => {
  const { s, root, a, other } = starter()
  const before = s.nodes.length
  const ref = refOf(other, here(other))
  a.refs = [ref]
  here(other).turns[0].answer = '更新的版本'
  assert.match(requestFor(s, a, '比较一下').prompt, /跨空间的秘密/)
  assert.doesNotMatch(requestFor(s, a, '比较一下').prompt, /更新的版本/)
  assert.match(summaryAsk([ref]), /共识|共同/)
  assert.equal(s.nodes.length, before)
  const md = sessionMarkdown(s, [root, a])
  assert.match(md, /^---\ntype: session\ntopic: 学习记录/)
  assert(md.includes(learningUrl(s.id, a.id)))
  assert.ok(md.includes('假如没有结盟？') && md.includes('**试想** A 和 B。'))
  assert.doesNotMatch(md, /这只是我的猜测/)
})
test('vault export uses an existing notes folder, never overwrites, never follows folder links', async () => {
  const { s, root } = starter()
  const cfg = fixtureVault(f.make('yb-study-'))
  const dir = join(cfg.root, 'Marginalia/学习记录')
  mkdirSync(dir, { recursive: true })
  const md = sessionMarkdown(s, [root])
  const first = await saveLearningNote(cfg, '../选择', md)
  const second = await saveLearningNote(cfg, '../选择', md)
  assert.notEqual(first, second)
  assert.equal(readFileSync(join(dir, first), 'utf8'), md)
  assert.equal(readdirSync(dir).length, 2)
  await assert.rejects(saveLearningNote(undefined, 'no', md))
  const bad = fixtureVault(f.make('yb-study-'))
  mkdirSync(join(bad.root, 'Marginalia'), { recursive: true })
  symlinkSync(dir, join(bad.root, 'Marginalia/学习记录'))
  await assert.rejects(saveLearningNote(bad, 'bad', md))
  assert.equal(readdirSync(dir).length, 2)
})

test('a free canvas can place new branches by the parent without jumping onto an existing card or node', async () => {
  const { placeBranch } = await import('../src/core/learning-graph')
  const { s, a } = starter()
  s.free = true
  a.xy = { x: 1800, y: 100 }
  s.cards.push({ id: crypto.randomUUID(), x: 2020, y: 100, body: '注记' })
  const placed = []
  for (let i = 0; i < 12; i++) {
    const n = child(s, a.id, {}, '分支 ' + i)
    placeBranch(s, n)
    assert.ok(n.xy)
    assert.ok(n.xy.x > a.xy.x)
    assert.ok(n.xy.y >= 244 || n.xy.y + 52 <= 100 || n.xy.x >= 2212)
    placed.push(n.xy)
  }
  assert.equal(new Set(placed.map((p) => p.x + ':' + p.y)).size, 12)
  assert.equal(s.nodes[0].xy, undefined)
})

test('a long explicit reference is labelled as an excerpt before sending', () => {
  const { other, s, a } = starter()
  here(other).turns[0].answer = '很长'.repeat(32000)
  a.refs = [refOf(other, here(other))]
  const payload = requestFor(s, a, '比较一下')
  assert.equal(payload.trimmed, true)
  assert.match(payload.prompt, /长对谈节选/)
})
test('selected-branch export preserves question state and navigable cross-links without exporting sibling content', () => {
  const { s, a, b, other } = starter()
  a.done = true
  relate([s, other], s, a, other, here(other), '前置条件')
  const md = sessionMarkdown(s, [a])
  assert.match(md, /已弄懂/)
  assert.ok(md.includes(learningUrl(other.id, here(other).id)))
  assert.match(md, /前置条件/)
  assert.doesNotMatch(md, /跨空间的秘密/)
  assert.ok(!md.includes(b.insight))
})
test('three thousand topics can be repositioned, folded and traversed without changing parents', () => {
  const s = newSpace('导航')
  for (let i = 1; i < 3000; i++) {
    const parent = s.nodes[Math.floor((i - 1) / 5)]
    child(s, parent.id, {}, '子主题 ' + i)
  }
  const before = s.nodes.map((n) => n.parent)
  for (const vertical of [true, false]) {
    const layout = layoutTree(s, false, s.nodes[0], vertical)
    assert.equal(new Set(layout.map((p) => p.x + ':' + p.y)).size, 3000)
    assert.ok(layout.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
  }
  for (let i = 0; i < 75; i++) {
    const n = s.nodes[((i + 5) * 317) % s.nodes.length]
    n.fold = true
    n.xy = { x: i - 240, y: i * 300 }
    pointTo(s, n.id)
    assert.ok(layoutTree(s, true).some((a) => a.node === n))
  }
  assert.deepEqual(
    s.nodes.map((n) => n.parent),
    before,
  )
  assert.equal(learningRecord.parse(s).nodes.length, 3000)
})

test('a forest keeps independent roots when folded, arranged, linked, exported and restored', async () => {
  const { s, root, a } = starter()
  const { addRoot, visibleTree, ancestry } = await import('../src/core/learning')
  s.free = true
  root.material = undefined
  const p = { x: -456, y: 123 }
  const other = addRoot(s, '新地图里的问题？', p)
  assert.equal(here(s), other)
  assert.equal(other.name, '新地图里的问题')
  assert.equal(other.draft, '新地图里的问题？')
  assert.equal(other.parent, undefined)
  assert.equal(other.origin, undefined)
  assert.deepEqual(other.xy, p)
  assert.equal(other.turns.length, 0)
  assert.throws(() => addRoot(s, '   ', p))
  assert.throws(() => addRoot(s, '无效坐标', { x: NaN, y: 0 }))
  const t = addTurn(other, '第二根自己的问题', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '第二棵树'
  const k = child(s, other.id, { at: t.id }, '第二根上的分支')
  relate([s], s, other, s, a, '同一幅图，不混入上下文')
  assert.deepEqual(ancestry(s, k.id), [other, k])
  assert.match(requestFor(s, k, '继续').prompt, /第二棵树/)
  assert.doesNotMatch(requestFor(s, k, '继续').prompt, /结盟|同一幅图/)
  for (const vertical of [true, false]) {
    const all = layoutTree(s, false, undefined, vertical)
    assert.equal(all.length, 5)
    assert.equal(all.filter((t) => !t.depth).length, 2)
    assert.equal(new Set(all.map(({ x, y }) => x + ':' + y)).size, 5)
  }
  assert.equal(layoutTree(s, true).find((t) => t.node === other)?.x, p.x)
  assert.equal(visibleTree(s, root, true).length, 3)
  root.fold = true
  assert.deepEqual(
    visibleTree(s).map((t) => t.node.id),
    [root.id, other.id, k.id],
  )
  assert.deepEqual(
    visibleTree(s, undefined, true).map((t) => t.depth),
    [0, 1, 1, 0, 1],
  )
  assert.match(
    sessionMarkdown(
      s,
      visibleTree(s, undefined, true).map((t) => t.node),
    ),
    /第二棵树/,
  )
  assert.equal(learningRecord.parse(structuredClone(s)).nodes.length, 5)
  const bad = structuredClone(s)
  bad.nodes[3].origin = { at: root.turns[0].id }
  assert(!learningRecord.safeParse(bad).success)
  bad.nodes[3].parent = k.id
  assert(!learningRecord.safeParse(bad).success)
})
test('restoring multiple independent roots does not turn them into missing-parent branches', () => {
  const { s } = starter()
  const n = here(newSpace('并列起点'))
  s.nodes.push(n)
  assert.equal(layoutTree(s, false).length, 4)
  assert.equal(learningRecord.parse(s).nodes.filter((n) => !n.parent).length, 2)
})

test('multiple root placement avoids existing questions and sticky notes without moving any of them', async () => {
  const { s, root, a, b } = starter()
  s.free = true
  root.xy = { x: 111, y: -89 }
  a.xy = { x: 111, y: -89 + 78 }
  b.xy = { x: 111, y: -89 - 78 }
  s.cards.push({ id: crypto.randomUUID(), body: '便签', x: 110, y: 67 })
  const { rootPosition } = await import('../src/core/learning-graph')
  const original = structuredClone(s)
  assert.deepEqual(rootPosition(s, { x: 2000, y: 500 }), { x: 2000, y: 500 })
  const p = rootPosition(s, { x: 111, y: -89 })
  assert(p.y <= -89 - 156 || p.y >= 200 || Math.abs(p.x - 111) > 195)
  assert.deepEqual(s, original)
  for (const sign of [-1, 1]) {
    const q = rootPosition(s, { x: sign * 1000000000, y: -sign * 1000000000 })
    assert(Math.abs(q.x) <= 10000000 && Math.abs(q.y) <= 10000000)
  }
})

test('references and Markdown taken only from another root never carry the first topic as their title', async () => {
  const { s } = starter()
  const { addRoot } = await import('../src/core/learning')
  const root = addRoot(s, '另一个主题', { x: 0, y: 500 })
  root.insight = '第二个起点的笔记'
  const other = child(s, root.id, {}, '支线')
  other.insight = '当前分支笔记'
  assert.equal(refOf(s, root).name, '另一个主题')
  assert.equal(refOf(s, other).name, '另一个主题 / 支线')
  assert.match(sessionMarkdown(s, [other]), /^# 另一个主题$/m)
  assert.doesNotMatch(sessionMarkdown(s, [root, other]), /同盟/)
  assert.match(sessionMarkdown(s, [s.nodes[0], root]), /^# 同盟$/m)
})
test('rearranging a free canvas anchors descendants even under a collapsed node and reserves their space', async () => {
  const { arrangeCanvas, placeBranch, nodeW, nodeH } = await import('../src/core/learning-graph')
  const s = newSpace('根')
  const root = here(s)
  s.free = true
  const a = child(s, root.id, {}, 'A')
  root.fold = true
  arrangeCanvas(s, false)
  const old = a.xy
  assert.ok(old)
  assert.equal(root.fold, true)
  root.fold = false
  const b = child(s, root.id, {}, 'B')
  placeBranch(s, b)
  for (let i = 0; i < 4; i++) placeBranch(s, child(s, a.id, {}, 'C' + i))
  assert.deepEqual(a.xy, old)
  const points = layoutTree(s, true)
  for (const [i, p] of points.entries())
    for (const q of points.slice(i + 1))
      assert.ok(Math.abs(p.x - q.x) >= nodeW || Math.abs(p.y - q.y) >= nodeH)
})
