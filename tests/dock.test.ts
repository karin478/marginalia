import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dockLayout, dockPreferences } from '../src/core/dock'

test('the agent can grow past the old cap to the edge and recover the preferred width after a resize', () => {
  const prefs = dockPreferences({ panelWidth: 1017 })
  const wide = dockLayout(1560, 934, prefs, false, false)
  assert.equal(wide.width, 1017)
  assert.equal(wide.reserve, 1017)
  const edge = dockLayout(1340, 870, { ...prefs, width: 1320 }, false, false)
  assert.equal(edge.width, 1320)
  assert.ok(1340 - edge.reserve >= 300)
  const max = dockLayout(1340, 870, prefs, false, true)
  assert.equal(max.width, 1340)
  assert.equal(max.reserve, 1017)
  assert.equal(dockLayout(820, 580, prefs, false, false).width <= 820, true)
  assert.equal(dockLayout(1560, 934, prefs, false, false).width, 1017)
  assert.equal(dockLayout(1340, 870, dockPreferences({}), false, false).width, 372)
})
test('dual mode reserves independent room for both panes, stacks when narrow and adapts to zoom', () => {
  const prefs = dockPreferences({ panelWidth: 480, dock: { dualWidth: 810, ratio: 0.61, zoom: 100 } })
  const wide = dockLayout(1500, 900, prefs, true, false)
  assert.equal(wide.width, 810)
  assert.equal(wide.stacked, false)
  assert.ok(wide.first >= 480)
  assert.ok(wide.width - wide.first >= 300)
  const narrow = dockLayout(820, 580, { ...prefs, dualWidth: 430 }, true, false)
  assert.equal(narrow.stacked, true)
  assert.ok(narrow.first >= 250)
  assert.ok(580 - 104 - narrow.first >= 126)
  const zoomed = dockLayout(1350, 900, { ...prefs, zoom: 150 }, false, false)
  assert.ok(zoomed.width >= 450)
  assert.equal(dockLayout(1420, 900, { ...prefs, zoom: 150, notesZoom: 150 }, true, false).stacked, true)
  const fallback = dockPreferences({
    panelWidth: NaN,
    dock: { zoom: -100, ratio: 80, dualWidth: 'not a number' },
  })
  assert.ok(fallback.zoom >= 80 && fallback.ratio < 1)
  assert.equal(fallback.width, 372)
  assert.ok(Number.isFinite(dockLayout(1040, 620, fallback, true, false).width))
})

test('a wide display has room for both tools and reducing the window restores access to the book', () => {
  const prefs = dockPreferences({})
  const roomy = dockLayout(3440, 1350, prefs, true, false)
  assert.ok(roomy.width >= 1560 && roomy.width < 2300)
  const previous = { ...prefs, width: 2020 }
  assert.ok(dockLayout(3440, 1350, previous, true, false).width >= 2020)
  assert.ok(dockLayout(1010, 756, previous, false, false).width <= 710)
  assert.equal(dockLayout(3440, 1350, previous, false, false).width, 2020)
  assert.equal(dockLayout(1010, 756, previous, false, true).width, 1010)
})

test('independent typography migrates both old scales and accounts for the two real pane widths', () => {
  const old = dockPreferences({ dock: { zoom: 130 } })
  assert.equal(old.notesZoom, 130)
  const prefs = dockPreferences({
    dock: { zoom: 200, notesZoom: 90, chatSize: 26, notesSize: 19, dualWidth: 930 },
  })
  assert.equal(prefs.zoom, 200)
  assert.equal(prefs.notesZoom, 90)
  assert.equal(prefs.chatSize, 26)
  assert.equal(prefs.notesSize, 19)
  const v = dockLayout(1800, 900, prefs, true, false)
  assert.equal(v.stacked, false)
  assert.ok(v.minFirst >= 600 && v.minSecond < 300)
  const notes = dockLayout(1400, 850, prefs, false, false, true)
  assert.equal(notes.scale, 0.9)
  assert.ok(notes.width < 400)
  const bounded = dockPreferences({ dock: { zoom: 999, notesZoom: -30, chatSize: -5, notesSize: 400 } })
  assert.deepEqual([bounded.zoom, bounded.notesZoom, bounded.chatSize, bounded.notesSize], [250, 80, 12, 36])
})
test('compact work area leaves 60 percent of the book by default and respects a manually set width', () => {
  const defaults = dockPreferences({})
  assert.ok(dockLayout(820, 615, defaults, false, false).width <= 328)
  assert.equal(dockLayout(820, 615, { ...defaults, width: 405 }, false, false).width, 405)
})
test('stacked panels leave the majority of a small window for reading by default', () => {
  assert.ok(dockLayout(820, 580, dockPreferences({}), true, false).width <= 369)
})

test('small split panes keep 55 percent for the reader when either scale increases, with manual full screen', () => {
  const p = dockPreferences({})
  for (const scale of [100, 150, 180, 250]) {
    const settings = { ...p, zoom: scale, notesZoom: scale }
    const r = dockLayout(820, 580, settings, true, false)
    assert.ok(r.stacked && r.width <= 369 && r.reserve === r.width)
    assert.equal(dockLayout(820, 580, settings, true, true).width, 820)
  }
})
