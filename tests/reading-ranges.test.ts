import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readingRanges } from '../src/ui/reading-ranges'
import type { Passage } from '../src/core/types'

const screen = { section: 4, start: 20, end: 100 }
const passage: Passage = { section: 4, start: 19, end: 21, text: '大雾', title: '归航' }
const first = { section: 4, start: 19, end: 21 }
function layout(top: number, bottom: number, left = 5, right = 10) {
  const box = { getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 100 }) }
  return {
    startContainer: { parentElement: { closest: () => box } },
    getClientRects: () => [{ top, bottom, left, right }],
  } as unknown as Range
}

test('一字仍在屏幕内就保留选文，移出后恢复当前屏，无选文时只传坐标', () => {
  assert.deepEqual(readingRanges(screen), { selection: false, ranges: [screen] })
  assert.deepEqual(readingRanges(screen, { passage }), { selection: true, ranges: [first] })
  assert.equal(readingRanges({ ...screen, start: 21 }, { passage }).selection, false)
  assert.equal(readingRanges({ ...screen, section: 8 }, { passage }).selection, false)
})

test('PDF 的视觉位置优先于滚动中的近似页码、偏移，横移越界也清除', () => {
  const select = (r: Range) => readingRanges(screen, { passage }, () => r)
  assert.deepEqual(select(layout(-10, 1)), { selection: true, ranges: [first] })
  assert.deepEqual(select(layout(-10, 0)), { selection: false, ranges: [screen] })
  assert.equal(select(layout(20, 30, 100, 150)).selection, false)
  assert.equal(readingRanges({ ...screen, section: 3 }, { passage }, () => layout(199, 203)).selection, true)
})

test('跨页选择只要部分可见便一并保留，最多六段，仅 OCR 传有限长的原句', () => {
  const continuations = Array.from({ length: 6 }, (_, i) => ({
    ...passage,
    section: i + 5,
    ocr: true,
    text: '原文'.repeat(1400),
  }))
  const selected = { passage, continuations }
  const link = readingRanges(screen, selected, (p) => (p.section === 9 ? layout(180, 201) : layout(-25, -8)))
  assert.equal(link.ranges.length, 6)
  assert.deepEqual(link.ranges[0], first)
  assert.deepEqual(link.ranges.at(-1), { ...first, section: 9, quote: '原文'.repeat(900) })
  assert.deepEqual(
    readingRanges(screen, selected, () => layout(-25, -8)),
    { selection: false, ranges: [screen] },
  )
})
