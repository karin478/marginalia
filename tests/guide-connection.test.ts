import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { GuidePages } from '../src/ui/guide-pages'
import { guideSignal, type GuideSignal } from '../src/core/guide-connection'
import type { Guide } from '../src/core/guide'

function guideBook(): Guide {
  return {
    book: 'a'.repeat(64),
    title: '灯塔',
    choice: { provider: 'claude', model: '' },
    marks: [],
    turns: [],
    updated: 1,
    chapters: ['出航', '待写', '返航 / 黄昏'].map((title, i) => ({
      source: { id: 'c' + i, title, first: i, last: i, from: 0, chars: 100 },
      rounds:
        i === 1
          ? undefined
          : [
              {
                id: 'c' + i + '-r1',
                topic: '海雾',
                title: '迷雾 ' + i,
                blocks: [
                  {
                    title: '',
                    text: '第一段' + i,
                    refs: [{ section: i, start: 0, end: 2, text: '大雾', title }],
                  },
                  {
                    title: '第二段',
                    text: '起航'.repeat(1000) + '\n敲铃' + i,
                    refs: [{ section: i, start: 2, end: 4, text: '铜铃', title }],
                  },
                ],
                concepts: [],
              },
            ],
      plan: { weight: 1, budget: 2000, summary: '本章导读', topics: [] },
      error: '不可导出',
    })),
  }
}

test('连接跟随已恢复的讲解、跨章跳转、滚动与选文，离开后停止更新', async () => {
  const dom = new JSDOM('<!doctype html><main></main>', { pretendToBeVisual: true })
  const { window } = dom,
    { document } = window
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const root = createRoot(document.querySelector('main')!)
  const guide = guideBook()
  guide.position = { chapter: 'c2', round: 'c2-r1', offset: 0.4 }
  const snapshots: (GuideSignal | null)[] = []
  const latest = () => guideSignal.parse(snapshots.at(-1))
  const noop = () => {}
  await act(() =>
    root.render(
      createElement(GuidePages, {
        guide,
        sections: guide.chapters.map((c) => ({ title: c.source.title, text: '大雾铜铃' })),
        fontSize: 18,
        compact: false,
        busy: false,
        onPosition: noop,
        onAsk: noop,
        onMark: noop,
        onDepth: noop,
        onSource: noop,
        onReading: (signal) => snapshots.push(signal),
      }),
    ),
  )
  assert.equal(latest().file, '03 返航 黄昏.md')
  assert.equal(latest().offset, 0.4)
  assert.equal(latest().roundIndex, 0)
  assert.equal(latest().chapterIndex, 2)
  assert.doesNotMatch(JSON.stringify(snapshots), /不可导出/)
  await act(() => document.querySelector<HTMLButtonElement>('[aria-label="上一节"]')!.click())
  assert.equal(latest().chapter, 'c0')
  assert.match(latest().text, /第一段0/)
  const box = document.querySelector<HTMLElement>('.gp-paper')!
  const rounds = box.querySelectorAll<HTMLElement>('.gp-round')
  Object.defineProperty(rounds[0], 'offsetHeight', { value: 1000 })
  Object.defineProperty(rounds[1], 'offsetTop', { value: 1000 })
  const blocks = rounds[0].querySelectorAll<HTMLElement>('.gp-block')
  blocks[0].getBoundingClientRect = () => ({ top: -420, bottom: -1, height: 419 }) as DOMRect
  blocks[1].getBoundingClientRect = () => ({ top: -1, bottom: 420, height: 421 }) as DOMRect
  const copy = blocks[1].querySelectorAll<HTMLElement>('.gp-copy')
  copy[0].getBoundingClientRect = blocks[0].getBoundingClientRect
  copy[1].getBoundingClientRect = blocks[1].getBoundingClientRect
  const scroll = (y: number) => {
    box.scrollTop = y
    box.dispatchEvent(new window.Event('scroll'))
  }
  const count = snapshots.length
  await act(() => {
    for (let n = 0; n <= 20; n++) scroll(480 + n)
  })
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(snapshots.length, count + 1)
  assert.equal(latest().offset, 0.5)
  assert.match(latest().text, /敲铃0/)
  assert.deepEqual(latest().refs, [{ section: 0, start: 2, end: 4 }])
  const intro = rounds[0].querySelector<HTMLElement>('.gp-summary')!
  intro.getBoundingClientRect = blocks[1].getBoundingClientRect
  await act(() => {
    scroll(5)
  })
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.match(latest().text, /本章导读/)
  const text = rounds[1].querySelector('.gp-copy [data-guide-text]')!.firstChild!
  const range = document.createRange()
  range.setStart(text, 0)
  range.setEnd(text, 2)
  Object.assign(range, { getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 40, right: 80 }) })
  window.getSelection()!.addRange(range)
  await act(() => box.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true })))
  assert.equal(latest().chapter, 'c2')
  assert.equal(latest().selection, true)
  assert.equal(latest().text, '第一')
  await act(() => {
    scroll(501)
  })
  await act(() => root.unmount())
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(snapshots.at(-1), null)
  window.close()
})

test('连接仅接受有界的讲解片段、文件名与原文坐标', () => {
  const signal = {
    chapter: 'c1',
    chapterTitle: '导言',
    round: 'r1',
    roundTitle: '起点',
    chapterIndex: 0,
    roundIndex: 0,
    offset: 0.1,
    text: '开篇',
    file: '01 导言.md',
    refs: [{ section: 0, start: 0, end: 10 }],
  }
  assert.ok(guideSignal.safeParse(signal).success)
  for (const patch of [
    { file: '../笔记.md' },
    { offset: 1.1 },
    { text: 'a'.repeat(1801) },
    { refs: Array(5).fill(signal.refs[0]) },
    { refs: [{ section: 1, start: 2, end: 1 }] },
    { marks: [] },
  ])
    assert.equal(guideSignal.safeParse({ ...signal, ...patch }).success, false)
})
