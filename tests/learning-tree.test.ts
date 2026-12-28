import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addFolder,
  emptyTree,
  folderChoices,
  mergeTree,
  moveFolder,
  patchFolder,
  placeSpace,
  readTree,
  removeFolder,
  treeRows,
  type LearningTree,
} from '../src/core/learning-tree'

const tree: LearningTree = {
  folders: [
    { id: 'pol', name: '政治' },
    { id: 'his', name: '历史' },
    { id: 'uk', name: '英国', parent: 'pol' },
    { id: 'law', name: '宪法', parent: 'uk' },
  ],
  places: { a: 'uk', b: 'law', c: 'his' },
}
const spaces = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
const rows = (t: LearningTree, list = spaces) =>
  treeRows(t, list).map((r) => '  '.repeat(r.depth) + (r.folder ? r.folder.name + ' ' + r.count : r.space.id))

test('folders nest by name before canvases, and canvases keep the given order', () => {
  assert.deepEqual(rows(tree), [
    '历史 1',
    '  c',
    '政治 2',
    '  英国 2',
    '    宪法 1',
    '      b',
    '    a',
    'd',
    'e',
  ])
  assert.deepEqual(rows(emptyTree()), ['a', 'b', 'c', 'd', 'e'])
})
test('a folded folder hides its contents but still counts them, including nested canvases', () => {
  assert.deepEqual(rows(patchFolder(tree, 'pol', { fold: true })), ['历史 1', '  c', '政治 2', 'd', 'e'])
  assert.deepEqual(rows(tree, [{ id: 'a' }]), ['历史 0', '政治 1', '  英国 1', '    宪法 0', '    a'])
})
test('damaged saved trees never hide a canvas', () => {
  for (const raw of [
    undefined,
    null,
    3,
    'x',
    [],
    {},
    { folders: 1, places: [] },
    { folders: [null, {}, { id: 1 }] },
  ])
    assert.deepEqual(readTree(raw), emptyTree())
  const broken = readTree({
    folders: [
      { id: 'x', name: '甲', parent: 'y' },
      { id: 'y', name: '乙', parent: 'x' },
      { id: 'z', name: '丙', parent: 'gone' },
      { id: 'z', name: '重复' },
      { id: 's', name: '自己', parent: 's' },
      { id: 'n', name: '  ' },
    ],
    places: { a: 'x', b: 'gone', c: 'z', d: 7, e: 's' },
  })
  const shown = treeRows(broken, spaces).flatMap((r) => (r.space ? [r.space.id] : []))
  assert.deepEqual(shown.sort(), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(broken.folders.map((f) => f.id).sort(), ['s', 'x', 'y', 'z'])
  assert.deepEqual(broken.places, { a: 'x', c: 'z', e: 's' })
  assert.deepEqual(readTree(tree), tree)
})
test('adding and renaming trims names and ignores blanks', () => {
  const { tree: next, id } = addFolder(tree, '  美国  ', 'pol')
  assert.deepEqual(next.folders.at(-1), { id, name: '美国', parent: 'pol' })
  assert.equal(tree.folders.length, 4)
  assert.equal(patchFolder(tree, 'uk', { name: '   ' }), tree)
  assert.equal(patchFolder(tree, 'uk', { name: ' 联合王国 ' }).folders[2].name, '联合王国')
  assert.throws(() => addFolder(tree, ' '), /名称/)
  assert.equal(addFolder(tree, '长'.repeat(200)).tree.folders.at(-1)!.name.length, 80)
  assert.equal('parent' in addFolder(tree, '无', 'gone').tree.folders.at(-1)!, false)
})
test('a folder cannot move into itself or anything below it', () => {
  assert.equal(moveFolder(tree, 'pol', 'pol'), tree)
  assert.equal(moveFolder(tree, 'pol', 'law'), tree)
  assert.equal(moveFolder(tree, 'uk', 'gone'), tree)
  assert.deepEqual(rows(moveFolder(tree, 'uk', 'his')).slice(0, 4), [
    '历史 3',
    '  英国 2',
    '    宪法 1',
    '      b',
  ])
  const top = moveFolder(tree, 'uk')
  assert.equal('parent' in top.folders[2], false)
  assert.deepEqual(
    folderChoices(tree, 'uk').map((f) => [f.folder.name, f.depth]),
    [
      ['历史', 0],
      ['政治', 0],
    ],
  )
  assert.deepEqual(
    folderChoices(tree).map((f) => [f.folder.name, f.depth]),
    [
      ['历史', 0],
      ['政治', 0],
      ['英国', 1],
      ['宪法', 2],
    ],
  )
})
test('canvases move between folders and back to the top level', () => {
  assert.equal(placeSpace(tree, 'd', 'his').places.d, 'his')
  assert.equal('a' in placeSpace(tree, 'a').places, false)
  assert.equal(placeSpace(tree, 'a', 'gone'), tree)
  assert.equal(tree.places.a, 'uk')
})
test('deleting a folder keeps every canvas and subfolder one level up', () => {
  const next = removeFolder(tree, 'uk')
  assert.deepEqual(rows(next), ['历史 1', '  c', '政治 2', '  宪法 1', '    b', '  a', 'd', 'e'])
  const top = removeFolder(removeFolder(next, 'pol'), 'law')
  assert.deepEqual(rows(top), ['历史 1', '  c', 'a', 'b', 'd', 'e'])
})
test('a restored backup adds folders but never refiles a canvas already filed here', () => {
  const merged = mergeTree(tree, {
    folders: [
      { id: 'uk', name: '旧名字' },
      { id: 'art', name: '艺术' },
      { id: 'jazz', name: '爵士', parent: 'art' },
    ],
    places: { a: 'art', d: 'jazz', e: 'gone' },
  })
  assert.equal(merged.folders.find((f) => f.id === 'uk')!.name, '英国')
  assert.deepEqual(merged.places, { a: 'uk', b: 'law', c: 'his', d: 'jazz' })
  assert.equal(merged.folders.find((f) => f.id === 'jazz')!.parent, 'art')
})
