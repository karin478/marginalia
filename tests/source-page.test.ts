import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sourceAnchor, uniqueLine } from '../src/core/source-page'
const text = '第一页的一句话。\n第二页的字。\n下一行。'
const view = { section: 0, start: 0, end: text.length, progress: 0.6 }
const pages = [
  { section: 0, start: 0 },
  { section: 0, start: text.indexOf('第', 4) },
]
test('original pane follows a hovered line or selection within a multi-page view, clamps at the source boundary', () => {
  const first = sourceAnchor(text, view, pages, 2)
  assert.equal(first.page, 1)
  assert.equal(first.line, '第一页的一句话。')
  const pos = text.indexOf('页的字')
  const second = sourceAnchor(text, view, pages, 2, pos)
  assert.equal(second.page, 2)
  assert.equal(second.line, '第二页的字。')
  assert.equal(sourceAnchor(text, view, pages, 2, pos, pos + 2).line, '页的')
  const missing = sourceAnchor(text, view, undefined, 10)
  assert.equal(missing.exact, false)
  assert.equal(missing.line, '')
  assert.equal(sourceAnchor(text, view, pages, 1, pos).exact, false)
  assert.equal(sourceAnchor(text, view, pages, 2, 0, text.length).line, '第一页的一句话。')
})
test('raw PDF text must independently support one unambiguous exact match', () => {
  assert.deepEqual(uniqueLine('第1页\n这是一座 旧桥。', '一座旧桥'), { start: 6, end: 11 })
  assert.equal(uniqueLine('旧桥。旧桥。', '旧桥'), null)
  assert.equal(uniqueLine('212123', '212123'), null)
  assert.equal(uniqueLine('灯台', '灯塔'), null)
  assert.equal(uniqueLine('a list', 'a'), null)
})
