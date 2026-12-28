import test from 'node:test'
import assert from 'node:assert/strict'
import {
  newMap,
  writeMap,
  readMap,
  branch,
  changeNode,
  removeBranch,
  layoutMap,
  verifyMap,
} from '../src/core/mindmap'
import { newItem, embed, itemAt, addItem, applyPatch, itemLink } from '../src/core/journal'
test('a Markmind rich page is one nested flat node array, heading equals root, branch colors survive, and extra plugin fields remain intact', () => {
  const tree = newMap('人物动机')
  const parent = branch(tree, 'n00', '试探')
  const child = branch(parent, 'n01', '一把伞')
  const saved = changeNode(child, 'n00', { text: '来信与借伞' })
  const body = writeMap(saved)
  assert.ok(
    body.startsWith('---\n\nmindmap-plugin: rich\n\n---\n# 来信与借伞\n\n\x60\x60\x60 json\n{"theme"'),
  )
  const data = JSON.parse(body.split('\n')[8])
  assert.equal(data.mindData.length, 1)
  const [root, a, b] = data.mindData[0]
  assert.deepEqual(
    [root.main, root.isRoot, root.id, root.layout.layoutName, root.text],
    [true, true, 'n00', 'mindmap2', '来信与借伞'],
  )
  assert.equal(b.pid, a.id)
  assert.ok(a.stroke)
  assert.equal(b.stroke, a.stroke)
  const decorated = readMap(body.replace('"text":"试探"', '"note":"留在这里","text":"试探"'))
  assert.match(writeMap(changeNode(decorated, 'n02', { text: '一封信' })), /留在这里/)
  const folded = changeNode(decorated, a.id, { isExpand: false })
  assert.equal(layoutMap(folded).nodes.length, 2)
  assert.equal(readMap(writeMap(folded)).mindData[0].length, 3)
  assert.equal(removeBranch(child, a.id).mindData[0].length, 1)
  assert.throws(() => removeBranch(child, root.id))
  assert.equal(tree.mindData[0].length, 1)
})
test('duplicate IDs, bad parents, cycles, multiple roots or a single bracket layer cannot be opened or written', () => {
  const tree = branch(branch(newMap('关系'), 'n00', '关系一'), 'n01', '关系二')
  const [root, a, b] = tree.mindData[0]
  for (const bad of [
    [root, a],
    [[root, root]],
    [[root, { ...a, pid: 'missing' }]],
    [[root, { ...a, pid: b.id }, b]],
    [[root, { ...a, id: root.id }]],
    [[a, b]],
    [[root], [a]],
    [],
  ]) {
    const data = { ...tree, mindData: bad }
    assert.throws(() => verifyMap(data))
    assert.throws(() => writeMap(data as any))
    assert.throws(() => readMap(writeMap(tree).replace(JSON.stringify(tree), JSON.stringify(data))))
  }
  assert.throws(() => readMap('普通笔记'))
})
test('multiple inline pages have durable links and the surrounding book note survives, including insertion in the middle', () => {
  const a = newItem('board', '../长夜/[[危险]]', '白板 1')
  const b = newItem('map', '长夜', '人物关系')
  assert.match(a.file, /\.excalidraw$/)
  assert.doesNotMatch(a.file, /\/|\[|\]|\.\./)
  assert.match(b.file, /\.md$/)
  const draft = { book: 'x', body: '第一段。\n第二段。', drawing: '', modified: 0 }
  const next = applyPatch(draft, addItem(draft, a, 4))
  const last = applyPatch(next, addItem(next, b, next.body.length))
  assert.ok(last.body.startsWith('第一段。\n\n!['))
  assert.equal(itemAt(last.body, last.body.indexOf(embeddedName(a)) + 1, last.items!), a.id)
  assert.match(last.body, /第二段。/)
  assert.ok(last.body.includes(embed(b)))
  assert.equal(last.items?.length, 2)
  assert.notEqual(itemLink(a), itemLink(b))
  const edited = applyPatch(last, { item: { ...b, name: '更新的名字' } })
  assert.equal(edited.items![0].id, a.id)
  assert.equal(edited.items![1].name, '更新的名字')
  assert.equal(edited.body, last.body)
  function embeddedName(i: typeof a) {
    return itemLink(i)
  }
})

test('explicit saves to an Obsidian notebook respect existing sections, hand-written whitespace and code fences', async () => {
  const { addExcerpt } = await import('../src/core/journal')
  const body =
    '\n# 借伞\n\n## 边读边想\n\n手写  \n\n\x60\x60\x60md\n## 讨论\n\x60\x60\x60\n\n## 阅读状态\n  不能修改   \n\n'
  const discussion = addExcerpt(body, '### 朋友\n\n这是提问', 'discussion')
  assert.ok(discussion.includes('\n## 讨论\n\n### 朋友\n\n这是提问\n\n## 阅读状态'))
  assert.ok(discussion.endsWith('  不能修改   \n\n'))
  const another = addExcerpt(discussion, '### 第二个问题', 'discussion')
  assert.equal(another.split('## 讨论').length, 3)
  assert.ok(another.indexOf('## 阅读状态') > another.indexOf('### 第二个问题'))
  const quote = addExcerpt(another, '> 选文', 'quote')
  assert.ok(quote.indexOf('> 选文') < quote.indexOf('### 朋友'))
  assert.ok(quote.startsWith(body.slice(0, body.indexOf('## 阅读状态'))))
  assert.ok(addExcerpt('旧文   \n', '引用', 'plain').startsWith('旧文   \n'))
})
test('valid item filenames are always within the filesystem limit even for long emoji book titles', async () => {
  const { validItem } = await import('../src/core/journal')
  const page = newItem('board', '🌲'.repeat(40), '🟨'.repeat(50))
  assert.ok(validItem(page))
})
