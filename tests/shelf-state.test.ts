import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Book } from '../src/core/types'
import { editionCards, indexStatus } from '../src/ui/shelf-state'

const v = (id: string, opened: number, stamp: number, progress: number, editionOf?: string) =>
  ({
    id,
    opened,
    editionOf,
    format: id === 'A' ? 'PDF' : 'EPUB',
    point: { stamp, progress },
    created: 1,
    problem: '',
  }) as Book
test('归并的书卡保留书名、封面和管理对象，续读、进度与排序均取版本组', () => {
  const original = v('A', 0, 0, 0),
    version = v('B', 20, 19, 0.4, 'A')
  const conversion = v('C', 10, 5, 0.3, 'B')
  const { grouped, reading, progress } = editionCards([conversion, version, original])
  assert.equal(grouped.size, 1)
  assert.equal(grouped.get('A')?.length, 3)
  assert.equal(grouped.get('A')?.[0], original)
  assert.equal(reading(original), version)
  assert.equal(progress(original), 0.4)
  assert.equal(original.opened, 0)
  const p = editionCards([v('D', 11, 0, 0), v('E', 1, 4, 0.8, 'D')])
  assert.equal(p.reading(p.grouped.get('D')![0]).id, 'D')
  assert.equal(p.progress(p.grouped.get('D')![0]), 0.8)
})
test('隐藏归档版本，索引部分失败明确保留原始问题，未打开书状态不回退', () => {
  const b = v('A', 0, 0, 0)
  const only = editionCards([b, { ...v('B', 20, 16, 0.55, 'A'), archived: true }])
  assert.equal(only.grouped.get('A')?.length, 1)
  assert.equal(only.reading(b), b)
  assert.equal(indexStatus('未能索引第 13、32 节'), '2 节未索引')
  assert.equal(indexStatus('未能索引第 3、5、9、10、15、16、17、20 页等 12 处'), '12 页未索引')
  assert.equal(indexStatus('文件不可读'), '打开失败')
  assert.equal(indexStatus(''), '')
})

test('合并卡优先已有讲解、无讲解时选最近阅读版本，版本各自的读完标记合成整组状态', () => {
  const a = v('A', 20, 8, 0.4)
  const b = v('B', 32, 9, 0.5, 'A')
  const c = v('C', 18, 12, 0.1, 'B')
  const old = { ...v('D', 83, 15, 0.8, 'A'), archived: true }
  const group = editionCards([a, b, c, old])
  assert.equal(group.agent(a, new Set()), b)
  assert.equal(group.agent(a, new Set(['C', 'A', 'D'])), a)
  assert.equal(group.agent(b, new Set(['C'])), c)
  assert.equal(group.agent(a, new Set(['A', 'B'])), b)
  assert.equal(group.finished(a), false)
  const both = editionCards([
    { ...a, finished: true },
    { ...b, finished: true },
  ])
  assert.equal(both.finished(a), true)
  assert.equal(editionCards([{ ...a, finished: true }, b]).finished(a), false)
})
