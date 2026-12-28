import test from 'node:test'
import assert from 'node:assert/strict'
import { cardFor, readCard, sourceFor, linkedNotes, attachmentNotes } from '../src/core/connected'
import { readerUrl } from '../src/core/links'
import { newMap, writeMap, branch } from '../src/core/mindmap'
const id = 'c'.repeat(64),
  other = 'd'.repeat(64)
const p = { section: 0, start: 3, end: 5, text: '旧桥', title: '第一章', note: '仅个人备注', sourcePage: 3 }
test('a visual excerpt keeps only the quote, attribution and safe location, no hidden notes or context', () => {
  const card = cardFor(id, '小书', p)
  assert.deepEqual(readCard(JSON.parse(JSON.stringify(card))), card)
  assert.equal(JSON.stringify(card).includes('仅个人备注'), false)
  assert.equal(sourceFor(card, id)?.start, 3)
  assert.equal(sourceFor(card, other)?.edition, id)
  assert.equal(sourceFor(card, other)?.sourcePage, 3)
  for (const url of ['file:///tmp/file', 'https://example.org', 'yebian://read/bad', 'javascript:alert(1)'])
    assert.equal(readCard({ ...card, url }), null)
  assert.equal(readCard({ ...card, text: 123 }), null)
})
test('backreferences find distinct notebook paragraphs, ignore code, foreign links and malformed data', () => {
  const link = readerUrl(id, p),
    text =
      '> 旧桥\n\n[回到原文](' +
      link +
      ')\n\n自己的新想法。\n\n另一个引用 [读原句](' +
      link +
      ')\n\n[其他书](' +
      readerUrl(other, p) +
      ')\n\n~~~md\n' +
      link +
      '\n~~~\n'
  const found = linkedNotes(text, [id])
  assert.equal(found.length, 2)
  assert.equal(found[0].quote, '旧桥')
  assert.match(found[0].preview, /自己的新想法/)
  assert.ok(found[0].index < found[1].index)
  assert.equal(text.slice(found[1].index).startsWith('另一个引用'), true)
})
test('map and board links remain after renaming and custom data is validated on read', () => {
  const yebian = cardFor(id, '小书', p)
  const a = branch(newMap('线索'), 'n00', '我改过的节点')
  a.mindData[0][1].yebian = yebian
  const found = attachmentNotes(
    [
      { kind: 'map', name: '导图', id: 'a', file: '', content: writeMap(a) },
      {
        kind: 'board',
        name: '白板',
        id: 'b',
        file: '',
        content: JSON.stringify({
          type: 'excalidraw',
          elements: [
            { id: 'rec12', customData: { yebian } },
            { isDeleted: true, customData: { yebian } },
          ],
        }),
      },
      { kind: 'board', name: '白板', id: 'c', file: '', content: 'invalid' },
    ],
    [id],
  )
  assert.deepEqual(
    found.map((r) => r.item),
    ['a', 'b'],
  )
  assert.deepEqual(
    found.map((r) => r.target),
    ['n01', 'rec12'],
  )
  assert.match(found[0].preview, /我改过的节点/)
})
