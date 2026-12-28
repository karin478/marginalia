import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editionTarget } from '../src/core/editions'
import { progressOf } from '../src/core/reading'
import { familyPosition, resolvePosition, seekEdition, sharedPosition } from '../src/core/work'
import type { Book } from '../src/core/types'

const print = {
  pdf: true,
  sections: Array.from({ length: 300 }, (_, i) => ({ title: '第 ' + (i + 1) + ' 页', text: '示例' + i })),
}
const position = Object.freeze({ section: 9, fraction: 0.2, progress: 0.5 })

test('底层无页号时不将 EPUB 第十节拿作 PDF 第十页，同时保留同类分节和显式原页', () => {
  assert.deepEqual(editionTarget(position, 300, true), { section: 150, fraction: 0 })
  assert.deepEqual(editionTarget(position, 20, false), { section: 9, fraction: 0.2 })
  assert.deepEqual(editionTarget({ ...position, page: 10 }, 300, true), { section: 9 })
  assert.equal(editionTarget({ ...position, progress: 1 }, 300, true).section, 299)
})

test('普通阅读从手动配对 EPUB 切到 PDF，未匹配时估算，能找到原句则优先，旧定位不变', () => {
  const b = { id: 'print', format: 'PDF', point: { progress: 0 } } as Book
  const old = {
    id: 'flow',
    format: 'EPUB',
    editionOf: 'print',
    point: Object.freeze({ ...position, start: 0, stamp: 77 }),
  } as Book
  const saved = structuredClone(old)
  const projected = familyPosition([b, old], b)!
  assert.deepEqual(resolvePosition(projected, print), { section: 150, fraction: 0, estimated: true })
  const source = {
    sections: Array.from({ length: 10 }, () => ({ title: '试验', text: '一场有两缸新水进门' })),
  }
  const withQuote = sharedPosition(old.point, source)
  const target = {
    ...print,
    sections: print.sections.map((s, i) => (i === 203 ? { ...s, text: '记录。一场有两缸新水进门。' } : s)),
  }
  const exact = resolvePosition(withQuote, target)
  assert.deepEqual([exact.section, exact.start, exact.estimated], [203, 3, undefined])
  assert.deepEqual(old, saved)
})

test('PDF 转无原页锚点 EPUB 时，按正文长度估算并忽略非正文，目标进度可反推', () => {
  const flow = {
    sections: [
      { text: '附'.repeat(8000), title: '附', auxiliary: true },
      { text: '主'.repeat(950), title: '主' },
      { text: '尾'.repeat(50), title: '尾' },
    ],
  }
  const p = resolvePosition({ ...position, page: 151, quote: '没有这一句' }, flow)
  assert.equal(p.section, 1)
  assert.equal(p.estimated, true)
  assert.equal(progressOf(flow.sections, p.section, p.fraction!), 0.5)
  assert.equal(p.sourcePage, undefined)
})

test('无原页号的来处切到有物理分页面的电子版，估算与该版进度条同一尺度，支持尚未加载的锚点', () => {
  const mapped = {
    sections: [
      { title: '序', text: '序' },
      { title: '正文', text: '长'.repeat(2000) },
    ],
    originalPages: [
      { section: 0, start: 0 },
      { section: 1, start: 0 },
      { section: 1, start: 150 },
      { section: 1, start: 950 },
    ],
  }
  for (const progress of [0, 0.5, 0.625, 1]) {
    assert.deepEqual(resolvePosition({ ...position, progress }, mapped), {
      ...seekEdition(mapped, progress),
      estimated: true,
    })
  }
  const cold = {
    ...mapped,
    originalPages: [
      { section: 0, start: 0 },
      { section: 1, anchor: 'p02' },
    ],
  }
  assert.deepEqual(resolvePosition(position, cold), {
    section: 1,
    sourcePage: 2,
    anchor: 'p02',
    estimated: true,
  })
})
