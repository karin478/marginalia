import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newItem, renameItem, embed, itemLink, type JournalPatch, queuePatch } from '../src/core/journal'
import { branch, readMap, writeMap } from '../src/core/mindmap'

const a = newItem('board', '来信', '白板 1', 'abcdefghijklx')
const b = newItem('map', '来信', '关系图', 'bcdefghijklmx')
test('renaming updates managed aliases only, preserving file IDs, code, hand labels, and unrelated text', () => {
  const plain = '![[' + itemLink(a) + ']]'
  const hand = '![[' + itemLink(a) + '|自定义说明]]'
  const examples = '\x60' + embed(a) + '\x60\n\x60\x60\x60\n' + embed(a) + '\n\x60\x60\x60'
  const body = [embed(a), plain, hand, embed(b), examples, '最后一段  '].join('\n')
  const p = renameItem(body, a, '  线索 / 侧写  ')
  const next = { ...a, name: '线索 侧写' }
  assert.deepEqual(p.item, next)
  assert.equal(p.body, [embed(next), embed(next), hand, embed(b), examples, '最后一段  '].join('\n'))
  assert.equal(renameItem(body, a, '#').item, undefined)
  assert.deepEqual(renameItem(body, a, '白板 1'), {})
})
test('map rename is reflected in the root node and keeps all other rich data', () => {
  const map = branch(readMap(b.content), 'n00', '船票')
  const current = { ...b, content: writeMap({ ...map, extra: '保留' }) }
  const p = renameItem('![[ ' + b.file + ']]\n![[' + b.file + '|关系图]]\n' + embed(b), current, '桥与船')
  assert.equal(p.body, '![[ ' + b.file + ']]\n![[' + b.file + '|桥与船]]\n![[' + itemLink(b) + '|桥与船]]')
  assert.equal(p.item!.file, b.file)
  const updated = readMap(p.item!.content)
  assert.equal(updated.mindData[0][0].text, '桥与船')
  assert.deepEqual(updated.mindData[0][1], map.mindData[0][1])
  assert.equal(updated.extra, '保留')
})
test('autosave combines typing but never coalesces edits to different attachments into one patch', () => {
  const writes: JournalPatch[] = []
  queuePatch(writes, { item: a, body: '1' })
  queuePatch(writes, { body: '2' })
  queuePatch(writes, { item: { ...a, name: 'A' }, body: '3' })
  queuePatch(writes, { item: b, body: '4' })
  queuePatch(writes, { body: '5' })
  assert.deepEqual(writes, [
    { item: { ...a, name: 'A' }, body: '3' },
    { item: b, body: '5' },
  ])
})

test('rename leaves escaped examples, indented code, and multi-backtick spans as written', () => {
  const example = embed(a)
  const literals = [
    '\\' + example,
    '    ' + example,
    '\x60\x60code \x60 ' + example + '\x60\x60',
    '> ~~~md\n> ' + example + '\n> ~~~',
  ]
  const before = [...literals, example].join('\n\n')
  const after = [...literals, embed({ ...a, name: '新名字' })].join('\n\n')
  assert.equal(renameItem(before, a, '新名字').body, after)
})
