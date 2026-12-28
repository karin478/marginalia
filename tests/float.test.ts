import test from 'node:test'
import assert from 'node:assert/strict'
import { fitBox, shiftBox, resizeBox } from '../src/core/floating'

const rect = { left: 140, top: 60, width: 430, height: 350 }
const windowSize = { width: 900, height: 700 }
test('inquiry windows can move in any direction, keeping the title and resize handle inside the viewport', () => {
  assert.deepEqual(shiftBox(rect, 17, -23, windowSize), { ...rect, left: 157, top: 37 })
  assert.deepEqual(shiftBox(rect, 1e4, -1e4, windowSize), { ...rect, left: 458, top: 12 })
  assert.deepEqual(fitBox(rect, { width: 287, height: 209 }), { left: 12, top: 12, width: 263, height: 185 })
})
test('all eight resize directions preserve the opposite handle and clamp at both ends', () => {
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const r = resizeBox(rect, dir, 25, 30, windowSize)
    assert.equal(r.left, rect.left + (dir.includes('w') ? 25 : 0))
    assert.equal(r.top, rect.top + (dir.includes('n') ? 30 : 0))
    assert.equal(r.top + r.height, 410 + (dir.includes('s') ? 30 : 0))
    assert.equal(r.left + r.width, 570 + (dir.includes('e') ? 25 : 0))
  }
  assert.deepEqual(resizeBox(rect, 'nw', -900, -700, windowSize), {
    left: 12,
    top: 12,
    width: 558,
    height: 398,
  })
  assert.deepEqual(resizeBox(rect, 'se', -900, -700, windowSize), { ...rect, width: 340, height: 240 })
})
