import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import {
  sameGuideChapters,
  guideLeaves,
  guideLeafIndex,
  roundFocus,
  guideForSource,
} from '../src/core/guide-pages'
import type { Guide, GuideChapter, GuideFocus, GuideRound } from '../src/core/guide'
import type { Passage } from '../src/core/types'
import { GuidePages } from '../src/ui/guide-pages'
import { pieceTargets } from '../src/ui/guide-selection'
import { guideNotes } from '../src/core/guide-context'

const ref: Passage = { section: 0, start: 2, end: 4, title: '第一章', text: '大雾' }
const bell: Passage = { section: 1, start: 0, end: 2, title: '第二章', text: '铃声' }
const round: GuideRound = {
  id: 'one',
  title: '为什么敲铃？',
  topic: '雾中的信号',
  topicIntro: '视线受阻时，人们改用听觉。',
  blocks: [
    { title: '大雾中的航行', text: '第一段灯塔。\n第二段灯塔。', refs: [ref] },
    { title: '', text: '另一个例子。', extra: true, refs: [ref, bell] },
  ],
  concepts: [
    { name: '能见度', meaning: '看得多远', kind: 'new' },
    { name: '声源', meaning: '发声的物体', kind: 'extra' },
  ],
}
const chapter: GuideChapter = {
  source: { id: 'A', title: '第一章 起雾', first: 0, last: 1, from: 0, chars: 100 },
  rounds: [round, { ...round, id: 'two', title: '听到什么？', topicIntro: undefined }],
}
const pending: GuideChapter = { source: { ...chapter.source, id: 'B', title: '第二章 待写' } }
const final: GuideChapter = {
  source: { ...chapter.source, id: 'C', title: '第三章 归航' },
  rounds: [{ ...round, title: '最后一声铃' }],
  skipped: '略去相同的天气记录。',
}
const guide: Guide = {
  book: 'a'.repeat(64),
  title: '灯塔',
  choice: { provider: 'codex', model: '' },
  chapters: [chapter, pending, final],
  marks: [],
  turns: [],
  updated: 1,
}

test('availability, chapter-scoped identity and resume survive out-of-order generation', () => {
  const pos = { chapter: 'C', round: 'one', offset: 0.6 }
  const pages = guideLeaves(guide.chapters)
  assert.equal(pages.length, 3)
  assert.equal(guideLeafIndex(pages, pos), 2)
  assert.equal(guideLeafIndex(guideLeaves([chapter, { ...pending, rounds: [round] }, final]), pos), 3)
  assert.equal(guideLeafIndex(pages, { ...pos, round: 'old' }), 2)
  assert.equal(guideLeafIndex([], pos), -1)
  const focus = roundFocus(chapter, round)
  assert.notEqual(focus.key, roundFocus(final, round).key)
  assert.equal(focus.round, 'one')
  assert.equal(focus.chapter, 'A')
  assert.match(focus.text, /第一段灯塔/)
  assert.match(focus.text, /补充.*另一个例子/s)
  assert.match(focus.text, /能见度.*看得多远/s)
  assert.deepEqual(focus.refs, [ref, bell])
})

test('the reading sheet saves exactly the clicked part, keeps prose separate from prompts, and links raw text', async () => {
  const dom = new JSDOM('<!doctype html><body><main></main></body>', { pretendToBeVisual: true })
  const { window } = dom,
    { document } = window
  const highlights = new Map<string, Set<Range>>()
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Range: window.Range,
    CSS: { highlights },
    Highlight: class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges)
      }
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const root = createRoot(document.querySelector('main')!)
  let lastPosition: Guide['position']
  const marks: GuideFocus[] = [],
    asks: GuideFocus[] = [],
    sources: Passage[] = [],
    depths: number[] = []
  const sections = [
    { title: '第一章', text: '漫天大雾中' },
    { title: '第二章', text: '铃声响起' },
  ]
  const render = (g: Guide, focus?: GuideFocus, original = '漫天大雾中', queued?: number[]) =>
    act(() =>
      root.render(
        createElement(GuidePages, {
          guide: g,
          jump: focus && { ...focus, seq: marks.length, offset: 0 },
          fontSize: 18,
          compact: false,
          busy: !!queued,
          progress: queued ? { done: 0, total: 1, steps: [], queued } : undefined,
          sections:
            original === sections[0].text ? sections : [{ title: '第一章', text: original }, sections[1]],
          onMark: (f) => marks.push(f),
          onAsk: (f) => asks.push(f),
          onSource: (r) => sources.push(r),
          onPosition: (p) => {
            lastPosition = p
          },
          onDepth: (i) => depths.push(i),
        }),
      ),
    )
  try {
    await render(guide, undefined, undefined, [2])
    assert.match(
      document.querySelector('.gp-entry:nth-child(2)')?.textContent ?? document.body.textContent ?? '',
      /未生成/,
    )
    await render(guide, undefined, undefined, [1])
    assert.match(document.body.textContent ?? '', /排队中/)
    await render(guide)
    const readers = document.querySelectorAll<HTMLElement>('[data-guide-round]')
    assert.equal(readers.length, 3)
    const page = readers[0]
    const press = async (label: string, scope: ParentNode = page) => {
      const button = Array.from(scope.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label') === label || b.textContent.trim() === label,
      )
      assert.ok(button, label)
      await act(() => button.click())
    }
    await press('标记本节')
    assert.deepEqual(marks[0], roundFocus(chapter, round))
    await press('标记段落')
    assert.equal(marks[1].text, '第一段灯塔。')
    assert.deepEqual(marks[1].refs, [ref])
    await press('标记概念「能见度」')
    assert.match(marks[2].text, /能见度.*看得多远/)
    await press('问本节')
    assert.deepEqual(asks[0], marks[0])
    await press('在原书中打开')
    assert.deepEqual(sources, [ref])
    await press('调整详略', readers[2])
    assert.deepEqual(depths, [2])
    // A mark must not run Piece refs for other rounds of this book.
    const untouched = readers[1].querySelector<HTMLElement>('.gp-copy')!
    const originalFocus = pieceTargets.get(untouched)
    assert.ok(originalFocus)
    await render({
      ...guide,
      updated: guide.updated + 1,
      marks: [
        { ...marks[1], created: 3 },
        { ...marks[1], text: '另一版的灯塔。', created: 4 },
      ],
    })
    assert.strictEqual(pieceTargets.get(untouched), originalFocus)
    await press('取消标记段落')
    assert.deepEqual(marks.at(-1), marks[1])
    await press('标记略读说明', readers[2])
    assert.equal(marks.at(-1)?.text, final.skipped)
    assert.equal(marks.at(-1)?.refs.length, 0)
    await press('查看原文')
    assert.equal(page.querySelector('blockquote mark')?.textContent, '大雾')
    const parts = Array.from(page.querySelectorAll<HTMLElement>('[data-guide-text]'))
    const text = (value: string) => parts.find((p) => p.textContent === value)!.firstChild!
    const range = document.createRange()
    range.setStart(text('第一段灯塔。'), 2)
    range.setEnd(text('第二段灯塔。'), 5)
    Object.assign(window.Range.prototype, {
      getBoundingClientRect: () => new window.DOMRect(80, 90, 120, 56),
    })
    const pick = async () => {
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      await act(() => {
        page.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
      })
    }
    await pick()
    await press('标记选文', document)
    assert.equal(marks.at(-1)!.text, '段灯塔。\n第二段灯塔')
    assert.deepEqual(marks.at(-1)!.refs, [ref])
    await pick()
    await press('提问', document)
    assert.deepEqual(asks.at(-1), marks.at(-1))
    await render(guide, marks.at(-1))
    assert.equal(page.querySelector('[data-guide-target]')?.textContent, '第一段灯塔。')
    const source = page.querySelector('blockquote mark')!.firstChild!
    range.setStart(source, 0)
    range.setEnd(source, 2)
    await pick()
    await press('提问', document)
    assert.equal(asks.at(-1)?.text, '大雾')
    assert.deepEqual(asks.at(-1)?.refs, [ref])
    assert.match(asks.at(-1)!.title, /原书/)
    const sourceMark = { ...asks.at(-1)!, created: 5 }
    await render({ ...guide, marks: [sourceMark] })
    const selectedSource = () => [...highlights.get('guide-selection')!].map(String).join('')
    assert.equal(selectedSource(), '大雾')
    await press('收起原文')
    await press('查看原文')
    assert.equal(selectedSource(), '大雾')
    const selectExcerpt = async (start: number, from: number, end: number, to: number) => {
      const parts = page.querySelectorAll('blockquote [data-guide-text]')
      range.setStart(parts[start].firstChild!, from)
      range.setEnd(parts[end].firstChild!, to)
      await pick()
      await press('标记选文', document)
      return marks.at(-1)!
    }
    const before = await selectExcerpt(0, 0, 0, 2)
    assert.equal(before.text, '漫天')
    assert.equal(before.refs[0].text, '漫天')
    assert.match(guideNotes({ ...guide, marks: [{ ...before, created: 6 }] }), /section=1&start=0&end=2\)/)
    const inside = await selectExcerpt(1, 1, 1, 2)
    assert.equal(inside.refs[0].start, 3)
    assert.equal(inside.refs[0].text, '雾')
    const spanning = await selectExcerpt(0, 1, 2, 1)
    assert.equal(spanning.refs.length, 1)
    assert.equal(spanning.refs[0].text, '天大雾中')
    assert.equal(spanning.refs[0].start, 1)
    assert.equal(spanning.refs[0].end, 5)
    const changed = '🌊'.repeat(50) + '漫天大雾中 看海'
    await render(guide, undefined, changed)
    const after = await selectExcerpt(2, 1, 2, 4)
    assert.equal(after.text, '看海')
    assert.equal(after.refs[0].start, changed.indexOf('看海'))
    assert.equal(after.refs[0].end, changed.length)
    await render(guide, undefined, '这里的引文已经找不到')
    const stale = await selectExcerpt(0, 0, 0, 2)
    assert.equal(stale.text, '大雾')
    assert.deepEqual(stale.refs, [])
    await render(guide)
    await press('收起原文')
    marks.push(asks.at(-1)!)
    await render(guide, asks.at(-1))
    assert.equal(page.querySelector('blockquote [data-guide-target]')?.textContent, '大雾')
    marks.push(marks[2])
    await render(guide, marks[2])
    assert.match(page.querySelector('[data-guide-target]')?.textContent ?? '', /能见度/)
    await render(guide, { ...marks[1], text: '另一版的灯塔。' })
    assert.equal(page.querySelector('[data-guide-target]'), null)

    // A heading near the top must not promote the previous round to the active chat context.
    const paper = document.querySelector<HTMLElement>('.gp-paper')!
    Object.defineProperty(paper, 'clientHeight', { value: 600 })
    readers.forEach((reader, i) =>
      Object.defineProperties(reader, {
        offsetTop: { value: i * 400 },
        offsetHeight: { value: 400 },
      }),
    )
    await press('标记本节', readers[1])
    await render(guide, marks.at(-1))
    assert.equal(paper.scrollTop, 400)
    const heading = readers[1].querySelector<HTMLElement>('h2')!
    heading.getBoundingClientRect = () => new window.DOMRect(80, 300, 240, 56)
    await press('标记本节', readers[1])
    await render(guide, marks.at(-1))
    assert.equal(paper.scrollTop, 562)
    assert.deepEqual(lastPosition, { chapter: 'A', round: 'two', offset: 162 / 400 })

    // Sections in an EPUB may include multiple chapters. Don't offer hidden
    // text to be selected or sent to the agent in the excerpt control.
    await render({
      ...guide,
      selection: ['A'],
      chapters: [{ ...chapter, source: { ...chapter.source, last: 0, from: 1, to: 4 } }, pending],
    })
    if (!readers[0].querySelector('blockquote')) await press('查看原文')
    assert.equal(readers[0].querySelector('blockquote')?.textContent, '天大雾')
    assert.doesNotMatch(document.querySelector('.gp-index')!.textContent ?? '', /第二章 待写/)
  } finally {
    await act(() => root.unmount())
    window.close()
  }
})
test('从原书选文找覆盖最多的讲解段落，找不到引文只定位到本章，不跨过章节边界', () => {
  const first = {
    ...chapter,
    source: { ...chapter.source, last: 0, to: 10 },
    rounds: [
      round,
      {
        ...round,
        id: 'r2',
        blocks: [
          { title: '注意', text: '船来了。\n听见了。', refs: [{ ...ref, start: 4, end: 7, text: '看不见' }] },
        ],
      },
    ],
  }
  const text = '前面大雾看不见船只。末尾'
  const target = guideForSource([first], { ...ref, start: 3, end: 6, text: '雾看不' }, text)
  assert.equal(target?.round, 'r2')
  assert.equal(target?.key, 'A:r2:r:b0:0')
  assert.equal(target?.text, '船来了。')
  const fallback = guideForSource([first], { ...ref, start: 8, end: 9, text: '只' }, text)
  assert.equal(fallback?.round, 'one')
  assert.equal(fallback?.key, undefined)
  assert.equal(guideForSource([first], { ...ref, start: 10, end: 12, text: '末尾' }, text), undefined)
  assert.equal(guideForSource([first], ref, '已更改的索引'), undefined)
})

test('合并对谈不重建相同章节，新章插入只替换实际变动，改过同长度的一句话也要刷新', () => {
  const mouths = guide.chapters
  const fresh = structuredClone(mouths)
  assert.equal(sameGuideChapters(mouths, fresh), mouths)
  fresh[1].rounds = structuredClone(fresh[2].rounds)
  const expanded = sameGuideChapters(mouths, fresh)
  assert.equal(expanded[0], mouths[0])
  assert.equal(expanded[1], fresh[1])
  assert.equal(expanded[2], mouths[2])
  const edited = structuredClone(expanded)
  edited[2].rounds![0].blocks[0].text = edited[2].rounds![0].blocks[0].text.replace('灯塔', '渡船')
  const replaced = sameGuideChapters(expanded, edited)
  assert.equal(replaced[1], expanded[1])
  assert.notEqual(replaced[2], expanded[2])
  assert.match(replaced[2].rounds![0].blocks[0].text, /渡船/)
  assert.equal(sameGuideChapters(mouths, []).length, 0)
})
