import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  newMap,
  branch,
  changeNode,
  readMap,
  writeMap,
  layoutMap,
  moveBranch,
  shiftBranch,
  reflowMap,
  orderBranch,
  mapDirection,
  type MindMap,
} from '../src/core/mindmap'
import { zoomMap, mapCamera, fitMap, moveMap } from '../src/core/map-camera'

const original = branch(branch(branch(newMap('家'), 'n00', '码头'), 'n00', '海'), 'n01', '船')
original.mindData[0][3].yebian = { id: 'link' }
original.custom = '留着'
const where = (map: MindMap, id: string) => layoutMap(map).nodes.find((n) => n.item.id === id)!
test('move an entire branch and expand a closed destination without losing unknown fields', () => {
  const folded = changeNode(original, 'n02', { isExpand: false })
  const next = readMap(writeMap(moveBranch(folded, 'n01', 'n02')))
  assert.equal(where(next, 'n01').item.pid, 'n02')
  assert.equal(where(next, 'n02').item.isExpand, true)
  assert.equal(where(next, 'n03').item.pid, 'n01')
  assert.deepEqual(where(next, 'n03').item.yebian, { id: 'link' })
  assert.equal(next.custom, '留着')
  assert.equal(where(original, 'n01').item.pid, 'n00')
  for (const [from, to] of [
    ['n00', 'n03'],
    ['n01', 'n03'],
    ['n01', 'n01'],
    ['n01', 'bad'],
    ['bad', 'n02'],
  ])
    assert.throws(() => moveBranch(original, from, to))
  assert.equal(orderBranch(original, 'n01', 1).mindData[0].filter((n) => n.pid === 'n00')[0].id, 'n02')
})
test('manual drag is stored in canvas coordinates for the whole subtree, and layout restores natural positions', () => {
  const free = readMap(writeMap(shiftBranch(original, 'n01', -270.5, 91)))
  for (const id of ['n01', 'n03']) {
    const p = where(free, id),
      old = where(original, id)
    assert.equal(p.left - old.left, -270.5)
    assert.equal(p.top - old.top, 91)
    assert.equal(p.item.y - old.item.y, 91)
  }
  assert.deepEqual(where(free, 'n02'), where(original, 'n02'))
  assert.equal(where(reflowMap(free, 'right'), 'n03').left, where(original, 'n03').left)
  const left = reflowMap(free, 'left'),
    both = reflowMap(free, 'both'),
    down = reflowMap(free, 'down')
  assert.equal(mapDirection(left), 'left')
  assert.ok(where(left, 'n01').left < where(left, 'n00').left)
  assert.ok(where(both, 'n01').left > where(both, 'n00').left)
  assert.ok(where(both, 'n02').left < where(both, 'n00').left)
  assert.ok(where(down, 'n01').top > where(down, 'n00').top)
  assert.equal(layoutMap(reflowMap(free, 'outline')).nodes.length, 4)
  assert.throws(() => shiftBranch(original, 'n00', 20, 10))
  assert.throws(() => shiftBranch(original, 'n02', NaN, 10))
})
test('a viewport has no scroll limits, zoom stays anchored to the cursor, and cached positions are bounded', () => {
  const size = { width: 405, height: 600 }
  const layout = layoutMap(newMap('原点'))
  const fit = fitMap(layout, size)
  assert.deepEqual([fit.x, fit.y], [0, 0])
  const pan = moveMap(fit, 130, -94)
  assert.equal(pan.x, -130 / fit.scale)
  assert.equal(pan.y, 94 / fit.scale)
  const before = { x: 57, y: -31 }
  for (const z of [0.00001, 0.55, 3, 200]) {
    const next = zoomMap(pan, z, before)
    assert.ok(next.scale >= 0.05 && next.scale <= 5)
    for (const axis of ['x', 'y'] as const)
      assert.ok(
        Math.abs(next[axis] + before[axis] / next.scale - (pan[axis] + before[axis] / pan.scale)) < 1e-8,
      )
  }
  assert.deepEqual(mapCamera(JSON.stringify(pan)), pan)
  for (const bad of ['{', 'null', '"str"', '{"x":0,"y":0,"scale":-12}', '{"x":null,"y":1,"scale":1}'])
    assert.equal(mapCamera(bad), undefined)
})
