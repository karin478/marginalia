import test from 'node:test'
import assert from 'node:assert/strict'
import type { Guide, GuideChoice, GuideFocus } from '../src/core/guide'
import { analyzeChapter, overviewFor, writeChapter } from '../src/core/guide-generation'
import { guideContext } from '../src/core/guide-context'

const text = '仓房的旧钟有时要慢七分钟。把两份时刻表摆在一起，才能算出这一次误差有多大。'
const passage = { section: 0, title: '旧钟', text, start: 0, end: text.length }
const focus: GuideFocus = { chapter: 'c1', round: 'c1-r1', key: 'b1', title: '旧钟', text, refs: [passage] }
const plan = {
  summary: '钟面上的读数',
  weight: 4,
  topics: [{ title: '计时', rounds: ['差了几分钟？'] }],
  budget: 100,
}
const block = {
  text: '钟慢七分钟只是有时发生。核对时要把两份时刻表放在一起。',
  refs: [{ n: 1, quote: '仓房的旧钟有时要慢七分钟。' }],
}
const draft = { rounds: [{ topic: '计时', title: '差了几分钟？', blocks: [block], concepts: [] }] }
const make = (provider: GuideChoice['provider'] = 'claude', style = '阶梯式'): Guide => ({
  book: 'f'.repeat(64),
  title: '准时到站',
  choice: { provider, model: 'fixture' },
  updated: 1,
  chapters: [
    {
      source: { id: 'c1', title: '旧钟', first: 0, last: 0, from: 0, chars: text.length },
      plan: { ...plan },
    },
  ],
  overview: { summary: plan.summary, style, glossary: [] },
  selection: ['c1'],
  marks: [],
  turns: [],
})
test('能装入同一批的单章直接依据本章提出讲法，不再串行发出第二个统筹请求', async () => {
  const g = make()
  const long = text.repeat(300)
  g.chapters[0].source.chars = long.length
  let n = 0
  const a = await analyzeChapter(g, 0, [{ ...passage, text: long, end: long.length }], async (p) => {
    n++
    assert.match(p, /"approach"/)
    assert.match(p, /讲法名称/)
    assert.match(p, /关键|难点/)
    return JSON.stringify({ ...plan, approach: '阶梯式，先把钟面放在一起' })
  })
  g.chapters[0].plan = a
  const result = await overviewFor(g, async () => {
    n++
    return JSON.stringify(g.overview)
  })
  assert.equal(n, 1)
  assert.equal(result.style, '阶梯式，先把钟面放在一起')
})
test('长章分为多批时仍统一检查全章方案，避免以开头代表整章', async () => {
  const g = make()
  const long = text.repeat(2200)
  g.chapters[0].source.chars = long.length
  let n = 0
  g.chapters[0].plan = await analyzeChapter(g, 0, [{ ...passage, text: long, end: long.length }], async () =>
    JSON.stringify({ ...plan, approach: '局部视角' }),
  )
  await overviewFor(g, async () => {
    n++
    return JSON.stringify(g.overview)
  })
  assert.equal(n, 1)
})
test('从试读扩选时重新推荐整书讲法。读者改过的讲法仍可保留', async () => {
  for (const custom of [true, false]) {
    const g = make('claude', custom ? '我想听一段对话' : '讲慢七分钟')
    g.chapters[0].plan!.approach = '讲慢七分钟'
    g.chapters[0].rounds = [{ id: 'one', topic: '计时', title: '差了几分钟', blocks: [], concepts: [] }]
    g.chapters.push({
      source: { id: 'c2', title: '时差', first: 1, last: 1, from: 0, chars: 200 },
      plan: { ...plan, summary: '另一种时间' },
    })
    g.selection = ['c1', 'c2']
    const o = await overviewFor(g, async () =>
      JSON.stringify({ summary: '书的总览', style: '按问题讲解', glossary: [] }),
    )
    assert.equal(o.style, custom ? '我想听一段对话' : '按问题讲解')
  }
})
test('三种引擎各自使用经对照的写作约束，审校同样检查限定词、数字和出处', async () => {
  for (const p of ['codex', 'claude', 'deepseek'] as const) {
    const g = make(p)
    const calls: string[] = []
    await writeChapter(g, 0, [passage], async (q) => {
      calls.push(q)
      return calls.length === 1 ? JSON.stringify(draft) : '{"ok":true}'
    })
    assert.equal(calls.length, 2)
    assert.match(calls[0], /会让读者改口/)
    assert.match(calls[0], p === 'claude' ? /算错/ : p === 'deepseek' ? /有时、可能/ : /只为确有必要/)
    if (p === 'codex') assert.doesNotMatch(calls[0], /输出只保留|算错|有时、可能/)
    assert.match(calls[1], /限定词/)
    assert.match(calls[1], /分母|单位/)
    for (const s of calls) {
      assert.match(s, /不翻译、不拼接/)
      assert.deepEqual(JSON.parse(s.split('\n').at(-1)!).sources, [{ n: 1, text }])
    }
  }
})
test('问答使用当前请求引擎的提示，保留原始问题、来源与第二行上下文快照', () => {
  const g = make('deepseek')
  const q = '钟总是慢七分钟吗？'
  for (const p of ['claude', 'deepseek', 'codex'] as const) {
    const { refs, prompt } = guideContext(g, [passage], focus, q, undefined, p)
    assert.equal(JSON.parse(prompt.split('\n')[1]).书名, g.title)
    assert.equal(prompt.split('\n').at(-1), q)
    assert.ok(refs.length)
    if (p === 'deepseek') assert.doesNotMatch(prompt, /两小段/)
    else assert.match(prompt, /若前提有误先纠正/)
  }
})
test('短章和自定义讲法也不会把下一章的结局带进本章写作和审校', async () => {
  const g = make('claude', '沿着车票的去向读')
  g.chapters.push({
    source: { id: 'c2', title: '失踪者归来', first: 1, last: 1, from: 0, chars: 200 },
    plan: { ...plan, topics: [{ title: '真相揭晓', rounds: ['在这里'] }] },
  })
  g.selection = ['c1', 'c2']
  await writeChapter(g, 0, [passage], async (p) => {
    assert.doesNotMatch(p, /失踪者归来|真相揭晓/)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft) : '{"ok":true}'
  })
})
test('引文错误要定位到具体轮次和段落，避免整稿盲目再写', async () => {
  const calls: string[] = []
  await writeChapter(make(), 0, [passage], async (p) => {
    calls.push(p)
    return calls.length === 1
      ? JSON.stringify({
          ...draft,
          rounds: [
            { ...draft.rounds[0], blocks: [block, { ...block, refs: [{ n: 2, quote: '没有写过这句话' }] }] },
          ],
        })
      : p.startsWith('页边·逐章写作')
        ? JSON.stringify(draft)
        : '{"ok":true}'
  })
  assert.match(calls[1], /第1轮第2段/)
  assert.deepEqual(
    calls.map((x) => x.split('\n')[0]),
    ['页边·逐章写作', '页边·逐章写作', '页边·独立审校'],
  )
})
test('试读小节的提纲先交代讲法名称和适用理由，要求读完整批并保留必要条件', async () => {
  const prompts: string[] = []
  await analyzeChapter(make('codex'), 0, [passage], async (p) => {
    prompts.push(p)
    return JSON.stringify({ ...plan, approach: '论点式，先说明限定词' })
  })
  assert.match(prompts[0], /讲法名称/)
  assert.match(prompts[0], /限定词/)
})
test('DeepSeek 短章与叙事材料沿用较稳的一段式讲法，严格核对引文和正文总量', async () => {
  const g = make('deepseek', '按人物看到的事倒叙')
  const prompts: string[] = []
  await analyzeChapter(g, 0, [passage], async (p) => {
    prompts.push(p)
    return JSON.stringify({ ...plan, approach: '一件事的两种讲法' })
  })
  await writeChapter(g, 0, [passage], async (p) => {
    prompts.push(p)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft) : '{"ok":true}'
  })
  assert.match(prompts[0], /本章讲解方式/)
  assert.match(prompts[1], /依据本批原文，写一段可直接连读的中文讲解书/)
  assert.match(prompts[1], /选一个关键细节讲清缘由/)
  assert.doesNotMatch(prompts[2], /有时、可能|会让读者改口/)
  assert.match(prompts[2], /若全部通过/)
})
test('加选前只分析过一章也应按整书更新讲法', async () => {
  const g = make('claude', '先看钟面')
  g.chapters[0].plan!.approach = '先看钟面'
  g.chapters.push({
    source: { id: 'c2', title: '另一站', first: 1, last: 1, from: 0, chars: 200 },
    plan: { ...plan },
  })
  g.selection = ['c1', 'c2']
  const pending = Object.assign(g, { preparing: true, previousSelection: ['c1'] })
  const { trialStyle } = await import('../src/core/guide-generation')
  assert.equal(trialStyle(pending), true)
})

test('极短单轮提纲不把模型整段解释塞进书中标题，保留有意义的问题与多轮标题', async () => {
  const source = make('deepseek')
  const question = '夜班车为什么晚点？'
  const long = '这是一段本应出现在正文里的冗长解释，却被误当作试读的小标题。'.repeat(2)
  const generate = (titles: string[]) =>
    analyzeChapter(source, 0, [passage], async () =>
      JSON.stringify({ ...plan, topics: [{ title: question, rounds: titles }] }),
    )
  assert.deepEqual((await generate([long])).topics[0].rounds, [question])
  assert.deepEqual((await generate(['车站的钟快了几分？'])).topics[0].rounds, ['车站的钟快了几分？'])
  assert.deepEqual((await generate([long, '下一班呢？'])).topics[0].rounds, [long, '下一班呢？'])
})

test('极短单章用独立对照的提示，用户修改讲法后转回常规方案', async () => {
  for (const provider of ['codex', 'claude'] as const) {
    const g = make(provider)
    const ch = g.chapters[0]
    const calls: string[] = []
    delete ch.plan
    delete g.overview
    const ask = async (p: string) => {
      calls.push(p)
      if (p.startsWith('页边·拆书分析')) return JSON.stringify({ ...plan, approach: '阶梯式，先看检验表' })
      return p.startsWith('页边·逐章写作') ? JSON.stringify(draft) : '{"ok":true}'
    }
    ch.plan = await analyzeChapter(g, 0, [passage], ask)
    g.overview = await overviewFor(g, ask)
    ch.plan.budget = 100
    await writeChapter(g, 0, [passage], ask)
    assert.equal(calls.length, 3)
    if (provider === 'codex') {
      assert.match(calls[0], /开头的疑问与结尾/)
      assert.match(calls[1], /能独立读懂的书页/)
      assert.match(calls[2], /有没有交代转折/)
    } else {
      assert.match(calls[0], /本章讲解方式/)
      assert.match(calls[1], /选一个关键细节讲清缘由/)
    }
    g.overview.style = '我想专看教材里的推导'
    await writeChapter(g, 0, [passage], ask)
    assert.match(calls[3], /会让读者改口/)
  }
})
