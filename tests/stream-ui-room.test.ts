import { test, afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement, act } from 'react'
import type { Root } from 'react-dom/client'
import type { Guide, GuideCommand, GuideRound, GuideState, GuidePosition } from '../src/core/guide'
import { defaultAgent, defaultPrefs, type Book } from '../src/core/types'
import type { Volume } from '../src/ui/volume'
import type { Global } from '../src/ui/components'

const dom = new JSDOM('<!doctype html><main></main>', {
  pretendToBeVisual: true,
  url: 'https://test.invalid',
})
const w = dom.window
const doc = w.document
Object.assign(globalThis, {
  window: w,
  document: doc,
  IS_REACT_ACT_ENVIRONMENT: true,
  innerWidth: 1300,
  innerHeight: 900,
  HTMLElement: w.HTMLElement,
  Node: w.Node,
  Range: w.Range,
  HTMLInputElement: w.HTMLInputElement,
})
Object.assign(w.HTMLElement.prototype, { scrollTo() {} })
Object.assign(w.HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  },
  close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  },
})
require.extensions['.css'] = () => {}

const round = (id: string): GuideRound => ({
  id,
  topic: '能见度',
  title: '航标' + id,
  concepts: [],
  blocks: [
    {
      title: '循声',
      text: '船员听到岸边的铜铃。',
      refs: [{ title: '码头', section: 1, start: 0, end: 2, text: '铜铃' }],
    },
  ],
})
function example(): Guide {
  return {
    book: 'test',
    title: '海港',
    choice: { provider: 'claude', model: '', effort: 'medium' },
    concurrency: 0,
    chapters: ['简介', '导言', '潮汐'].map((title, i) => ({
      source: { id: 'c' + (i + 1), title, first: i, last: i, from: 0, chars: 10000 },
      plan: {
        summary: '雾里听声。',
        topics: [{ title: '能见度', rounds: ['一', '二', '三'] }],
        weight: 3,
        budget: 2000,
      },
      ...(i === 0
        ? { rounds: [round('第零节')] }
        : i === 1
          ? { partial: { rounds: [round('一')], total: 3, done: 1, drafts: 1 } }
          : {}),
    })),
    overview: { summary: '海岸上的天气。', glossary: [], style: '故事线' },
    selection: ['c1', 'c2', 'c3'],
    updated: 1,
    marks: [],
    turns: [],
  }
}
let root: Root,
  guide = example(),
  st: GuideState,
  emit: () => void
const writes: GuideCommand[] = []
const positions: GuidePosition[] = []
let resolveWrite: ((state: GuideState) => void) | undefined
const refresh = () =>
  act(async () => {
    emit()
  })
const update = async (patch: Partial<GuideState>) => {
  st = { ...st, ...patch }
  await refresh()
}
const writing: Partial<GuideState> = {
  stage: 'writing',
  active: [1],
  progress: {
    done: 0,
    total: 2,
    batches: 7,
    reviewed: 1,
    chars: 13,
    queued: [2],
    running: 2,
    limit: 3,
    steps: [{ index: 1, kind: '审校', current: 2, completed: 1, total: 3 }],
  },
}
const snap = () => structuredClone(st)
Object.assign(w, {
  reader: {
    onCommand: () => () => {},
    onGuide: (listener: (book: string) => void) => {
      emit = () => listener('test')
      return () => {}
    },
    onGuideProgress: () => () => {},
    guidePosition: async (_book: string, p: GuidePosition) => {
      positions.push(p)
    },
    modelCatalog: async () => [],
    guide: async (_book: string, cmd: GuideCommand) => {
      if (cmd.type !== 'get') writes.push(cmd)
      if (cmd.type === 'write') {
        st = { ...st, ...writing }
        emit()
        return await new Promise<GuideState>((resolve) => {
          resolveWrite = resolve
        })
      }
      if (cmd.type === 'pause') {
        st = { guide, active: [], message: '已暂停' }
        resolveWrite?.(snap())
        emit()
      }
      if (cmd.type === 'mark') guide.marks.push({ ...cmd.focus, created: 4 })
      return snap()
    },
  },
})
beforeEach(async () => {
  guide = example()
  st = { guide, active: [] }
  writes.length = positions.length = 0
  resolveWrite = undefined
  const { createRoot } = await import('react-dom/client')
  root = createRoot(doc.querySelector('main')!)
})
afterEach(async () => {
  await act(() => root.unmount())
})
const openRoom = async () => {
  const { GuideRoom } = await import('../src/ui/guide-room')
  const volume = {
    sections: guide.chapters.map((c) => ({ title: c.source.title, text: '铜铃挂在木桩上。' })),
  } as Volume
  const book = { id: 'test', title: '海港', count: 3, indexed: 3 } as Book
  const g = { agent: defaultAgent, prefs: defaultPrefs, toast: () => {} } as unknown as Global
  await act(async () =>
    root.render(createElement(GuideRoom, { volume, book, g, close: () => {}, original: () => {} })),
  )
}
const button = (name: string, scope: ParentNode = doc) => {
  const matching = [...scope.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') || b.textContent.trim()) === name,
  )
  assert.ok(matching, 'missing ' + name)
  return matching
}
const press = (name: string, scope?: ParentNode) =>
  act(async () => {
    const el = button(name, scope)
    assert.equal(el.disabled, false, 'disabled ' + name)
    el.click()
  })
test('恢复旧版已审小节时无需调用模型，可标记、问答、看原文并直接续写', async () => {
  await openRoom()
  const p = doc.querySelector<HTMLElement>('[data-guide-round="一"]')!
  assert.ok(p)
  assert.equal(doc.querySelector('.gp-index-link[aria-current]')?.textContent?.includes('航标一'), true)
  assert.equal(doc.querySelectorAll('[data-guide-round]').length, 2)
  assert.equal(writes.length, 0)
  await press('标记段落', p)
  await press('查看原文', p)
  assert.equal(doc.querySelector('.gp-excerpt mark')?.textContent, '铜铃')
  await press('问本节', p)
  assert.equal(writes[0].type, 'mark')
  assert.ok(doc.querySelector('[aria-label="向本节提问"]'))
  await press('关闭侧栏')
  await press('继续生成')
  assert.deepEqual(writes.at(-1), {
    type: 'write',
    weights: [3, 3, 3],
    total: 4000,
    style: '故事线',
    choice: guide.choice,
    concurrency: 0,
  })
  assert.equal(p.isConnected, true)
  assert.match(doc.querySelector('.gp-toc')!.textContent!, /已审 1 \/ 7 批/)
  await press('优先生成 潮汐')
  assert.deepEqual(writes.at(-1), { type: 'prioritize', index: 2 })
  await press('暂停生成')
  assert.ok(button('继续生成'))
  assert.ok(button('取消标记段落', p))
})
test('后台更新、暂停不会破坏已有小节的问答草稿、原文展开与选区', async () => {
  st = { ...st, ...writing }
  guide.position = { chapter: 'c2', round: '一', offset: 0.27 }
  await openRoom()
  const p = doc.querySelector<HTMLElement>('[data-guide-round="一"]')!
  assert.ok(p)
  await press('问本节', p)
  const box = doc.querySelector<HTMLTextAreaElement>('[aria-label="向本节提问"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!.call(
      box,
      '这里如何理解？',
    )
    box.dispatchEvent(new w.Event('input', { bubbles: true }))
  })
  await press('查看原文', p)
  const range = doc.createRange()
  const text = p.querySelector('.gp-copy span')!.firstChild!
  range.setStart(text, 0)
  range.setEnd(text, 2)
  w.getSelection()!.removeAllRanges()
  w.getSelection()!.addRange(range)
  guide.chapters[1].partial!.rounds.push(round('二'))
  guide.chapters[1].partial!.done++
  await refresh()
  assert.ok(doc.querySelector('[data-guide-round="二"]'))
  assert.equal(w.getSelection()!.toString(), '船员')
  assert.equal(doc.querySelector('.gp-excerpt mark')?.textContent, '铜铃')
  assert.equal(box.value, '这里如何理解？')
  await update({ stage: undefined, progress: undefined, active: [] })
  assert.equal(box.isConnected, true)
  assert.equal(box.value, '这里如何理解？')
  assert.equal(p.isConnected, true)
})
test('只对已审小节提供扩展，单节与整章明确确认、不会混入原始标记', async () => {
  st = { ...st, ...writing }
  await openRoom()
  const p = doc.querySelector<HTMLElement>('[data-guide-round="一"]')!
  assert.ok(p)
  assert.equal(p.querySelector('[title="深入展开本章"]'), null)
  await press('深入展开本节', p)
  assert.equal(writes.length, 0)
  assert.match(doc.querySelector('dialog')!.textContent!, /Claude.*额度/)
  await press('确认展开')
  assert.deepEqual(writes.pop(), { type: 'expand', index: 1, round: '一', choice: guide.choice })
  guide.chapters[1].expansions = { 一: [{ title: '远处的风', text: '声音还会受风影响。', refs: [] }] }
  await refresh()
  assert.match(p.textContent!, /声音还会受风影响/)
  assert.match(p.textContent!, /已展开/)
  await press('深入展开本章')
  await press('确认展开')
  assert.deepEqual(writes.pop(), { type: 'expand', index: 0, choice: guide.choice })
})
test('新书第一批通过就能阅读，用户返回方案后不被后台完成事件拉走', async () => {
  delete guide.chapters[0].rounds
  delete guide.chapters[1].partial
  await openRoom()
  await press('生成全书')
  assert.ok(doc.querySelector('.guide-plan-brief'))
  guide.chapters[1].partial = { rounds: [round('一')], done: 1, total: 3 }
  await refresh()
  assert.ok(doc.querySelector('[data-guide-round="一"]'))
  await press('拆书方案')
  assert.ok(doc.querySelector('.guide-plan-brief'))
  guide.chapters[1].rounds = [round('一'), round('二')]
  delete guide.chapters[1].partial
  st = { guide, active: [] }
  await act(async () => {
    resolveWrite?.(snap())
    emit()
  })
  assert.ok(doc.querySelector('.guide-planner'))
  await press('继续阅读')
  assert.ok(doc.querySelector('[data-guide-round="二"]'))
})

test('目录或翻到相邻的已审章节各仅提高一次优先级，重复定位当前章节不再调度', async () => {
  guide.chapters[2].partial = { rounds: [round('三')], total: 4, done: 1 }
  st = { ...st, ...writing }
  await openRoom()
  assert.equal(writes.length, 0)
  await press('下一节')
  assert.deepEqual(writes.at(-1), { type: 'prioritize', index: 2 })
  await press('上一节')
  assert.deepEqual(writes.at(-1), { type: 'prioritize', index: 1 })
  const toc = doc.querySelectorAll<HTMLElement>('.gp-ch-link>button:last-child')
  await act(async () => toc[1].click())
  assert.equal(writes.length, 2)
  await act(async () => toc[2].click())
  assert.equal(writes.length, 3)
  assert.deepEqual(writes.at(-1), { type: 'prioritize', index: 2 })
  await press('拆书方案')
  await press('阅读 导言')
  await press('拆书方案')
  assert.equal(positions.at(-1)?.chapter, 'c2')
})
test('待续写时保护模型、原计划与已审内容，独立展开也可以暂停', async () => {
  await openRoom()
  assert.match(doc.querySelector('.gp-stream-edge')!.textContent!, /尚未写完/)
  assert.ok(button('调整详略').disabled)
  assert.ok(!doc.querySelector('[aria-label="添加章节"]'))
  assert.doesNotMatch(doc.querySelector('.gp-stream-status')!.textContent!, /1 \/ 3 批/)
  await update({ expanding: { index: 1, round: '一' } })
  assert.equal(doc.querySelectorAll('[aria-label="继续生成"]').length, 0)
  await press('暂停展开')
  assert.deepEqual(writes.at(-1), { type: 'pause' })
})
test('从方案页跳到指定的已审章节会持久化这个位置，正在写作时不隐藏后续', async () => {
  guide.position = { chapter: 'c1', round: '第零节', offset: 0.2 }
  await openRoom()
  await press('拆书方案')
  await press('阅读 导言')
  await press('拆书方案')
  assert.deepEqual(positions.at(-1), { chapter: 'c2', round: '一', offset: 0 })
})
test('早先小节展开后保留原整节标记，点击可取消原始快照', async () => {
  await openRoom()
  const p = doc.querySelector<HTMLElement>('[data-guide-round="一"]')!
  await press('标记本节', p)
  assert.ok(button('取消标记本节', p))
  const original = guide.marks[0]
  guide.chapters[1].expansions = { 一: [{ title: '深入 · 风', text: '船帆遮住视线。', refs: [] }] }
  await refresh()
  await press('取消标记本节', p)
  const cmd = writes.at(-1)
  assert.equal(cmd?.type, 'mark')
  if (cmd?.type === 'mark') assert.equal(cmd.focus.text, original.text)
})

test('先前章节插入已审小节和当前章接写时，不重绘已经显示过的中间小节', async () => {
  const { pieceTargets } = await import('../src/ui/guide-selection')
  guide.chapters[1].partial!.rounds.push(round('二'), round('三'))
  guide.chapters[2].partial = { rounds: [round('四'), round('五'), round('六')], done: 1, total: 4 }
  guide.position = { chapter: 'c3', round: '五', offset: 0 }
  st = { ...st, ...writing }
  await openRoom()
  const key = (id: string) =>
    pieceTargets.get(doc.querySelector<HTMLElement>('[data-guide-round="' + id + '"] .gp-copy')!)
  const before = key('五')
  const middle = key('二')
  assert.ok(before)
  assert.ok(middle)
  guide.chapters[1].partial!.rounds.push(round('三乙'))
  await refresh()
  assert.equal(doc.querySelector<HTMLElement>('[data-guide-round="五"]')!.dataset.guideIndex, '6')
  assert.strictEqual(key('五'), before)
  assert.strictEqual(key('二'), middle)
  guide.chapters[1].partial!.rounds[1].blocks[0].text = '船员看到岸边的铜铃。'
  await refresh()
  assert.notStrictEqual(key('二'), middle)
  assert.equal(key('二')?.text, '船员看到岸边的铜铃。')
})
test('从笔记返回正在生成的章节，也会优先安排那一章', async () => {
  const p = guide.chapters[1].partial!.rounds[0]
  guide.marks = [
    {
      created: 5,
      chapter: 'c2',
      round: '一',
      key: 'c2:一:r:b0:0',
      title: p.title,
      text: p.blocks[0].text,
      refs: p.blocks[0].refs,
    },
  ]
  guide.position = { chapter: 'c1', round: '第零节', offset: 0 }
  st = { ...st, ...writing }
  await openRoom()
  await press('阅读笔记')
  const target = doc.querySelector<HTMLButtonElement>('.guide-side article button[title^="回到讲解"]')
  assert.ok(target)
  await act(async () => target.click())
  assert.deepEqual(writes.at(-1), { type: 'prioritize', index: 1 })
})

test('保留旧阅读位置，宽屏与收起目录后都能从已审首章开始，不启动生成', async () => {
  guide.position = { chapter: 'c1', round: '第零节', offset: 0.27 }
  await openRoom()
  const here = () => doc.querySelector('.gp-index-link[aria-current]')?.textContent
  assert.match(here()!, /第零节/)
  const jump = '从导言开始阅读'
  assert.equal(button(jump).closest('.gp-stream-status') !== null, true)
  assert.match(button(jump).textContent!, /1 节可读/)
  assert.equal(doc.querySelectorAll('.gp-fast-read').length, 1)
  await press(jump)
  assert.match(here()!, /航标一/)
  await press('上一节')
  await press('收起目录')
  assert.ok(button(jump).closest('.gp-foot'))
  await press(jump)
  assert.match(doc.querySelector('.gp-turn')!.textContent!, /2 \/ 2/)
  assert.equal(writes.length, 0)
})
test('后台审校中能用已审入口跳转，只向对应章节发送一次优先', async () => {
  guide.position = { chapter: 'c1', round: '第零节', offset: 0.27 }
  st = { ...st, ...writing }
  await openRoom()
  await press('从导言开始阅读')
  assert.deepEqual(writes, [{ type: 'prioritize', index: 1 }])
  assert.match(doc.querySelector('.gp-index-link[aria-current]')!.textContent!, /航标一/)
  assert.equal(doc.querySelectorAll('.gp-fast-read').length, 1)
})

test('章节开头随窗口伸缩与展开章总览保持页首，位置、目录和页码不退回上章', async (t) => {
  let reflow: () => void
  const previous = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      reflow = callback
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  t.after(() => {
    globalThis.ResizeObserver = previous
  })
  guide.position = { chapter: 'c1', round: '第零节', offset: 0.27 }
  guide.chapters[1].plan!.summary = '测试内容。'.repeat(50)
  await openRoom()
  const paper = doc.querySelector<HTMLElement>('.gp-paper')!
  const shell = doc.querySelector<HTMLElement>('.gp-pages')!
  const part = doc.querySelector<HTMLElement>('[data-guide-round="一"]')!
  let base = 1000,
    width = 1340,
    padding = 43
  Object.defineProperties(paper, { clientHeight: { value: 770 }, scrollHeight: { value: 3800 } })
  Object.defineProperties(shell, { clientWidth: { get: () => width } })
  Object.defineProperties(part, { offsetTop: { get: () => base }, offsetHeight: { value: 1600 } })
  const bounds = (top: number) => ({ top, bottom: top + 42, height: 42 }) as DOMRect
  part.getBoundingClientRect = () => bounds(base - paper.scrollTop)
  part.querySelector('h1')!.getBoundingClientRect = () => bounds(base + padding - paper.scrollTop)
  await press('从导言开始阅读')
  await act(async () => paper.dispatchEvent(new w.Event('scroll')))
  assert.equal(paper.scrollTop, 1000)
  base = 1180
  width = 690
  padding = 31
  await act(async () => reflow())
  assert.equal(paper.scrollTop, 1180)
  assert.match(doc.querySelector('.gp-turn')!.textContent!, /2 \/ 2/)
  await press('展开章总览')
  await act(async () => reflow())
  assert.equal(paper.scrollTop, 1180)
  await press('查看原文', part)
  await act(async () => reflow())
  assert.equal(paper.scrollTop, 1180)
  width = 1340
  base = 1000
  padding = 43
  await act(async () => reflow())
  assert.match(doc.querySelector('.gp-index-link[aria-current]')!.textContent!, /航标一/)
  await press('书架')
  assert.deepEqual(positions.at(-1), { chapter: 'c2', round: '一', offset: 0 })
})

test('替换重写只有暂停入口，普通后台生成仍允许同步展开和优先', async () => {
  delete guide.chapters[1].partial
  st = {
    ...st,
    stage: 'writing',
    active: [0],
    progress: { done: 0, total: 1, running: 1, limit: 3, steps: [] },
  }
  await openRoom()
  assert.ok(button('暂停生成'))
  assert.ok(!doc.querySelector('[aria-label^="深入展开"]'))
  await press('拆书方案')
  assert.ok(!doc.querySelector('[aria-label^="优先生成"]'))
  await press('Agent 版')
  await update(writing)
  assert.ok(button('深入展开本节'))
  assert.ok(button('优先生成 潮汐'))
})

test('翻译服务已切换 DeepSeek 型号时保留旧书可读，在恢复原配置前不发无效续写', async (t) => {
  guide.choice = { provider: 'deepseek', model: 'deepseek/original' }
  let model = 'deepseek/new'
  const reader = (w as unknown as { reader: { guideDeepSeek?: () => Promise<unknown> } }).reader
  reader.guideDeepSeek = async () => ({ ready: true, model, message: '' })
  t.after(() => {
    delete reader.guideDeepSeek
  })
  await openRoom()
  assert.equal(button('继续生成').disabled, true)
  assert.match(doc.querySelector('.gp-stream-status')!.textContent!, /翻译模型/)
  await press('拆书方案')
  assert.equal(button('只生成 导言').disabled, true)
  assert.match(doc.querySelector('.guide-submit')!.textContent!, /原翻译模型/)
  assert.match(doc.querySelector('.guide-locked-model')!.textContent!, /deepseek\/original/)
  assert.ok(button('阅读已审小节'))
  assert.equal(writes.length, 0)
  model = 'deepseek/original'
  await press('重新读取')
  assert.equal(button('只生成 导言').disabled, false)
  await press('阅读已审小节')
  await press('继续生成')
  assert.deepEqual((writes.at(-1) as { choice: unknown }).choice, guide.choice)
  await press('暂停生成')
})
