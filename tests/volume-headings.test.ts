import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { Catalog, shouldResumeIndex } from '../src/ui/volume'
import type { Book } from '../src/core/types'
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://test.invalid' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  DOMParser: dom.window.DOMParser,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
})
async function read(text: string) {
  Object.assign(dom.window, { reader: { bytes: async () => new TextEncoder().encode(text) } })
  return new Catalog(
    () => {},
    () => {},
  ).get({ id: 'fixture', title: '试读', format: 'TXT', count: 0, indexed: 0 } as Book)
}
test('独立成行的无空格章回可分章，也能和带空格、带序号的标题混用，正文内的叙事不丢字', async () => {
  for (const [first, second, third] of [
    ['第一章风起', '第二章：小船', '第三章迷雾'],
    ['第一回大雾笼海', '第二回港口有人', '第三回渡船靠岸'],
    ['第9章开灯', '第10章 靠岸', '第11章夜色'],
    ['第一卷起航', '第二卷 海上', '第三卷归家'],
    ['第一部起航', '第二部 海上', '第三部归家'],
    ['第一节起航', '第二节 海上', '第三节归家'],
  ]) {
    const text = [
      first,
      '第一部分记下一些杂事。',
      '第二节课',
      '第一回铃响时，小船靠岸。',
      second,
      '第二章的结尾写了什么？',
      '第三回见她时，她常常回想。',
      third,
      '晚了。',
    ].join('\n')
    const rows = (await read(text)).sections
    assert.deepEqual(
      rows.map((x) => x.title),
      [first, second, third],
    )
    assert.equal(rows.map((x) => x.text).join('\n'), text)
  }
  const only = await read('地图\n第一章的内容已经介绍过\n下周复习')
  assert.equal(only.sections.length, 1)
})
test('仍有未访问节的部分索引故障会自动继续，打不开和已扫至末节的书仍保持手动重试', () => {
  const b = { archived: false, count: 120, indexed: 17, problem: '未能索引第 2、7 节' } as Book
  assert.equal(shouldResumeIndex(b), true)
  assert.equal(shouldResumeIndex({ ...b, problem: '未能索引第 8 页等 12 处' }), true)
  assert.equal(shouldResumeIndex({ ...b, indexed: 120 }), false)
  assert.equal(shouldResumeIndex({ ...b, problem: '文件不可读' }), false)
  assert.equal(shouldResumeIndex({ ...b, archived: true }), false)
  assert.equal(shouldResumeIndex({ ...b, indexed: 0, count: 0, problem: '' }), true)
})
