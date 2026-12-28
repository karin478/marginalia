import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createElement, act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { defaultAgent } from '../src/core/types'
import type { Guide, GuideCommand, GuideRound } from '../src/core/guide'
import { GuidePlanPage } from '../src/ui/guide-plan'
import { GuidePages } from '../src/ui/guide-pages'

const makeRound = (id: string): GuideRound => ({
  id,
  topic: '归港',
  title: '航标 ' + id,
  blocks: [
    {
      title: '声源',
      text: '雾里循着铃声前进。',
      refs: [{ section: 0, title: '岸边', start: 0, end: 2, text: '铜铃' }],
    },
  ],
  concepts: [],
})
function example(): Guide {
  return {
    book: 'fog',
    title: '雾港',
    choice: { provider: 'codex', model: '', effort: 'medium' },
    chapters: ['导言', '潮汐'].map((title, i) => ({
      source: { id: 'c' + (i + 1), title, first: i, last: i, from: 0, chars: 10000 },
      plan: {
        weight: 3,
        budget: 2000,
        summary: '本章讨论港口的能见度。'.repeat(35),
        topics: [{ title: '归港', rounds: ['一', '二', '三', '四', '五', '六', '七', '八'] }],
      },
    })),
    overview: { summary: '为什么听见铃声就能找到码头？'.repeat(30), glossary: [], style: '故事线' },
    updated: 1,
    marks: [],
    turns: [],
  }
}

function ui(t: TestContext) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>', { pretendToBeVisual: true })
  const { window } = dom,
    { document } = window
  Object.assign(window, { reader: { modelCatalog: async () => [] } })
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Range: window.Range,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const root = createRoot(document.querySelector('main')!)
  t.after(async () => {
    await act(() => root.unmount())
    window.close()
  })
  const sent: GuideCommand[] = []
  const read: unknown[][] = []
  const cfg = { cli: { ...defaultAgent, effort: 'medium' as const } }
  const g = example()
  const draft = { current: undefined }
  const plan = (patch: Partial<ComponentProps<typeof GuidePlanPage>> = {}) =>
    act(async () =>
      root.render(
        createElement(GuidePlanPage, {
          draft,
          title: g.title,
          author: '',
          sources: [],
          state: { guide: g, active: [] },
          config: cfg,
          configure: () => {},
          send: (cmd) => sent.push(cmd),
          read: (...v: unknown[]) => {
            read.push(v)
          },
          adjust: () => {},
          pending: false,
          choosing: false,
          choose: () => {},
          extending: false,
          ...patch,
        }),
      ),
    )
  const pages = (patch: Partial<ComponentProps<typeof GuidePages>> = {}) =>
    act(() =>
      root.render(
        createElement(GuidePages, {
          guide: g,
          sections: [{ title: '岸边', text: '铜铃挂在岸边。' }],
          onDepth: () => {},
          onPosition: () => {},
          onMark: () => {},
          onAsk: () => {},
          onSource: () => {},
          fontSize: 18,
          busy: false,
          compact: false,
          ...patch,
        }),
      ),
    )
  const button = (name: string, scope: ParentNode = document) => {
    const btn = Array.from(scope.querySelectorAll('button')).find(
      (b) => (b.getAttribute('aria-label') || b.textContent.trim()) === name,
    )
    assert.ok(btn, 'missing ' + name)
    return btn
  }
  const press = async (name: string, scope?: ParentNode) => act(() => button(name, scope).click())
  return { g, document, plan, pages, button, press, sent, read }
}

test('拆书方案直接选择三种深度，联动篇幅、待写目录与提交，不触发提前调用', async (t) => {
  const { document, plan, button, press, sent } = ui(t)
  await plan()
  const depth = document.querySelector('[aria-label="阅读深度"]')
  assert.ok(depth)
  assert.match(depth.textContent, /快速导读.*标准阅读.*深度精讲/)
  assert.equal(button('20%').getAttribute('aria-pressed'), 'true')
  const target = document.querySelector<HTMLInputElement>('[aria-label="全书目标字数"]')!
  await press('10%')
  assert.equal(target.value, '2000')
  await press('5%')
  assert.equal(target.value, '1000')
  assert.equal(sent.length, 0)
  assert.match(document.querySelector('.guide-plan-actions summary')?.textContent ?? '', /2 小节/)
  await press('仅保存方案')
  assert.equal(sent.at(-1)?.type, 'savePlan')
  assert.equal((sent.at(-1) as { depth?: number }).depth, 5)
  await press('只生成 潮汐')
  assert.deepEqual(
    { ...sent.at(-1) },
    {
      type: 'write',
      weights: [3, 3],
      total: 1000,
      style: '故事线',
      choice: { provider: 'codex', model: '', effort: 'medium' },
      only: 'c2',
      concurrency: 0,
      depth: 5,
    },
  )
})
test('长总览在方案与正文默认收起，展开后可阅读、标记完整内容', async (t) => {
  const { g, document, plan, pages, press } = ui(t)
  await plan()
  const preview = document.querySelector<HTMLElement>('.guide-settings .guide-synopsis')!
  assert.ok(preview)
  assert.equal(preview.querySelector('button')!.getAttribute('aria-expanded'), 'false')
  assert.equal(
    document.querySelectorAll('.guide-ch-row .guide-synopsis button[aria-expanded=false]').length,
    2,
  )
  await press('展开总览', preview)
  assert.equal(preview.querySelector('button')!.getAttribute('aria-expanded'), 'true')
  g.chapters[0].rounds = [makeRound('一')]
  const marks: string[] = []
  await pages({ onMark: (f) => marks.push(f.text) })
  await press('展开章总览')
  await press('标记章总览')
  assert.deepEqual(marks, [g.chapters[0].plan!.summary])
})

test('旧方案保留所有权重及模型并优先开放已审节，草稿不能阅读', async (t) => {
  const { g, document, plan, button, press, sent, read } = ui(t)
  g.choice = { provider: 'claude', model: '', effort: 'medium' }
  g.chapters[0].partial = { rounds: [makeRound('一'), makeRound('二')], total: 4, done: 1, drafts: 1 }
  g.chapters[0].error = '引文待修'
  g.chapters[1].partial = { rounds: [], total: 5, done: 0, drafts: 1 }
  await plan({ config: { cli: { ...defaultAgent, ...g.choice } } })
  assert.equal(document.querySelectorAll('.guide-read-part').length, 1)
  await press('阅读 导言')
  assert.deepEqual(read, [[0]])
  assert.match(document.querySelector('.guide-stream')!.textContent!, /已审 1 \/ 9 批/)
  assert.match(document.querySelector('.guide-stream')!.textContent!, /2 节可读/)
  assert.match(document.querySelector('.guide-stream')!.textContent!, /2 份草稿/)
  assert.match(document.querySelector('.guide-ch-error')!.textContent!, /引文待修/)
  assert.ok(!document.querySelector('.guide-ratios button:not(:disabled)'))
  assert.ok(!document.querySelector('.guide-ch-row select:not(:disabled)'))
  assert.ok(!document.querySelector('.guide-fields :is(input,textarea):not(:disabled)'))
  assert.equal(document.querySelectorAll('.guide-engines button:not(:disabled)').length, 0)
  assert.equal(button('2 路').disabled, false)
  await press('只生成 导言')
  assert.deepEqual(sent[0], {
    type: 'write',
    weights: [3, 3],
    total: 4000,
    style: '故事线',
    choice: g.choice,
    only: 'c1',
    concurrency: 0,
  })
  assert.ok(!Object.hasOwn(sent[0], 'depth'))
})
test('后台写作显示本轮分批进度与可读入口，优先其他章不会重开任务', async (t) => {
  const { g, document, plan, press, read, sent } = ui(t)
  g.chapters[0].partial = { rounds: [makeRound('一')], total: 4, done: 1 }
  await plan({
    state: {
      guide: g,
      stage: 'writing',
      active: [0],
      progress: {
        done: 0,
        total: 2,
        batches: 9,
        reviewed: 1,
        chars: 1234,
        queued: [1],
        running: 2,
        limit: 3,
        steps: [{ index: 0, kind: '审校', current: 2, total: 4, completed: 1 }],
      },
    },
  })
  assert.match(document.querySelector('.guide-busy')!.textContent!, /已审 1 \/ 9 批/)
  assert.match(document.querySelector('.guide-busy')!.textContent!, /1,234 字/)
  const meter = document.querySelector<HTMLProgressElement>('.guide-busy progress')!
  assert.equal(meter.value, 1)
  assert.equal(meter.max, 9)
  await press('优先生成 潮汐')
  assert.deepEqual(sent, [{ type: 'prioritize', index: 1 }])
  await press('阅读已审小节')
  assert.deepEqual(read, [[0]])
})

test('新书即使不点击预设也采用 20% 新分批，三种引擎保留独立配置', async (t) => {
  const { plan, press, sent } = ui(t)
  for (const provider of ['claude', 'codex', 'deepseek'] as const) {
    await plan({
      config:
        provider === 'deepseek'
          ? {
              cli: defaultAgent,
              useDeepSeek: true,
              deep: { ready: true, model: 'deepseek/test', message: '' },
            }
          : { cli: { ...defaultAgent, provider } },
    })
    await press('生成全书')
    const cmd = sent.at(-1)!
    assert.equal(cmd.type, 'write')
    if (cmd.type === 'write') {
      assert.equal(cmd.depth, 20)
      assert.equal(cmd.choice.provider, provider)
    }
  }
})
test('已审吞吐扣除缓存，未完成时没有误导性的倒计时', async (t) => {
  const { plan, g, document } = ui(t)
  await plan({
    state: {
      guide: g,
      stage: 'writing',
      active: [0],
      progress: {
        done: 0,
        total: 2,
        batches: 9,
        reviewed: 4,
        chars: 3000,
        baseChars: 2000,
        started: Date.now() - 120000,
        running: 2,
        limit: 3,
        steps: [],
      },
    },
  })
  assert.match(document.querySelector('.guide-stream')!.textContent!, /500 字\/分/)
})

test('部分已完成后重新打开显示精确原预算，保留最后一字的分配', async (t) => {
  const { g, document, plan } = ui(t)
  g.chapters[0].plan!.weight = 1
  g.chapters[0].plan!.budget = 1501
  g.chapters[0].rounds = [makeRound('已完成')]
  g.chapters[1].plan!.weight = 1
  g.chapters[1].plan!.budget = 1500
  g.chapters.push({
    ...g.chapters[1],
    source: { ...g.chapters[1].source, id: 'c3', title: '尾声' },
    plan: { ...g.chapters[1].plan!, weight: 3, budget: 4502 },
  })
  await plan()
  assert.deepEqual(
    [...document.querySelectorAll('.guide-ch-row > strong')].map((e) => e.textContent),
    ['1,501', '1,500', '4,502'],
  )
})

test('引用校对失败时保留具体原因，收起模型修复提示并指明已有正文可读', async (t) => {
  const { g, document, plan } = ui(t)
  const issue = '逐章写作没有通过核对。第5轮第5段，引文在材料13中缺失或重复，请截取较长的连续原句，勿改写。'
  g.chapters[0].partial = { rounds: [makeRound('一')], total: 4, done: 1 }
  g.chapters[0].error = issue
  g.chapters[1].error = '登录超时，请重新登录'
  await plan()
  const details = document.querySelector<HTMLDetailsElement>('details.guide-ch-error')
  assert.ok(details)
  assert.equal(details.open, false)
  assert.match(details.querySelector('summary')!.textContent!, /引文待复核.*仍可阅读/)
  assert.doesNotMatch(details.querySelector('summary')!.textContent!, /第5轮/)
  await act(async () => details.querySelector('summary')!.click())
  assert.equal(details.open, true)
  assert.ok(details.textContent?.includes(issue))
  assert.match(document.querySelector('p.guide-ch-error')!.textContent!, /登录超时/)
})

test('方案可展开请求耗时统计，等待和重试独立列出，显示第一节可读耗时', async (t) => {
  const { g, document, plan } = ui(t)
  const timing = {
    queue: { count: 5, ms: 20000 },
    analysis: { count: 0, ms: 0 },
    writing: { count: 2, ms: 201000 },
    review: { count: 2, ms: 23000 },
    retry: { count: 1, ms: 1000 },
    firstMs: 73990,
    elapsedMs: 181000,
  }
  await plan({ state: { guide: g, active: [], lastTiming: timing } })
  const card = document.querySelector<HTMLDetailsElement>('.guide-clock')!
  assert.ok(card)
  assert.equal(card.open, false)
  assert.match(card.textContent, /上轮耗时/)
  assert.match(card.textContent, /排队/)
  assert.match(card.textContent, /写作/)
  assert.match(card.textContent, /审校/)
  assert.match(card.textContent, /纠错/)
  assert.match(card.textContent, /新内容首次可读/)
  assert.match(card.textContent, /1 分 13 秒/)
  await plan({
    state: {
      guide: g,
      active: [1],
      stage: 'writing',
      progress: {
        done: 0,
        total: 2,
        steps: [],
        timing: { ...timing, oldest: { stage: 'review', started: Date.now() } },
      },
    },
  })
  const current = document.querySelector<HTMLDetailsElement>('.guide-clock')!
  assert.match(current.textContent, /本轮耗时/)
  assert.match(current.textContent, /审校中/)
  await plan()
  assert.equal(document.querySelector('.guide-clock'), null)
})
