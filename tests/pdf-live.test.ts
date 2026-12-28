import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PageText } from '../src/ui/live-pdf'
import type { ScanLine } from '../src/core/pdf-layout'
import type { Section } from '../src/core/types'
const line = (text: string): ScanLine => ({ text, box: [0, 0, 1, 1] })
const blank = (): Section[] =>
  Array.from({ length: 4 }, (_, i) => ({ title: '第 ' + (i + 1) + ' 页', text: '' }))
const entry = (n: number) => ({
  title: '第 ' + (n + 1) + ' 页 · EPUB',
  text: '来自关联稿' + n,
  section: n,
  ocr: true,
})
test('one visible OCR request per page, merged with manual requests, dropped when offscreen, and never reindexes the EPUB as native PDF text', async () => {
  let begin!: () => void
  const pending = new Promise<void>((r) => (begin = r))
  const calls: number[] = []
  const pages = blank()
  const live = new PageText(pages, async (i) => {
    calls.push(i)
    await pending
    return [line('识别' + i)]
  })
  const a = live.lines(1),
    also = live.lines(1)
  let visible = true
  const canceled = live.lines(2, () => visible)
  const b = live.lines(3)
  visible = false
  await live.load(async () => [entry(0), entry(1)])
  assert.equal(pages[1].text, '来自关联稿1')
  assert.deepEqual(calls, [1])
  begin()
  assert.equal((await a)?.[0].text, '识别1')
  assert.equal((await also)?.[0].text, '识别1')
  assert.equal(await canceled, undefined)
  assert.equal((await b)?.[0].text, '识别3')
  assert.deepEqual(calls, [1, 3])
  assert.equal(pages[1].text, '来自关联稿1')
  assert.equal(pages[3].text, '识别3')
  assert.equal(live.native(1).text, '')
  assert.equal(live.native(3).text, '')
  live.setNative(0, '原生')
  live.setNative(1, '')
  assert.equal(pages[0].text, '原生')
  assert.equal(pages[1].text, '来自关联稿1')
  await live.load(async () => [])
  assert.equal(pages[1].text, '识别1')
  assert.equal(pages[3].text, '识别3')
  assert.equal(live.state(3), 'ready')
})
test('a late linked page or OCR response cannot overwrite a newer edition, existing explicit OCR or a native page', async () => {
  const pages = blank()
  pages[0] = { text: '手动识别', title: '第 1 页', ocr: true }
  const live = new PageText(pages, async () => [line('本地')])
  let old!: (s: ReturnType<typeof entry>[]) => void
  const p = live.load(() => new Promise((r) => (old = r)))
  await live.load(async () => [entry(0), entry(1)])
  old([{ ...entry(1), text: '旧版' }])
  await p
  assert.equal(pages[1].text, '来自关联稿1')
  await live.lines(0)
  assert.equal(pages[0].text, '手动识别')
  assert.equal(live.native(0).text, '手动识别')
  live.setNative(1, '原生文字')
  await live.lines(1)
  assert.equal(pages[1].text, '原生文字')
  live.close()
  assert.equal(await live.lines(2), undefined)
})
test('a blank scan and a failed request do not poison a retry or prevent another page from being read', async () => {
  const pages = blank()
  let n = 0
  const live = new PageText(pages, async () => {
    if (n++ === 0) throw Error('failed')
    return n === 2 ? [] : [line('光线恢复')]
  })
  await assert.rejects(live.lines(0), /failed/)
  assert.equal(live.state(0), 'failed')
  assert.deepEqual(await live.lines(1), [])
  assert.equal(live.state(1), 'empty')
  assert.equal(pages[1].text, '')
  await live.lines(0)
  assert.equal(pages[0].text, '光线恢复')
})

test('embedded page numbers do not suppress automatic scan text, but native prose and explicit OCR win', async () => {
  const pages = blank()
  const live = new PageText(pages, async () => [line('灯塔的正文藏在扫描图片里。')])
  for (const [i, t] of ['— ３ —', '第 7 页', '3 只船', '29'].entries()) {
    live.setNative(i, t, i === 3)
    assert.equal(pages[i].text, t)
    await live.lines(i)
    assert.equal(live.native(i).text, t)
    assert.equal(pages[i].text, i < 2 ? '灯塔的正文藏在扫描图片里。' : t)
  }
  await live.load(async () => [entry(0), entry(2)])
  assert.equal(pages[0].text, '来自关联稿0')
  assert.equal(pages[2].text, '3 只船')
})
