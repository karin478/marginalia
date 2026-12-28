import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Guide, GuideChapter, GuideCheckpoint, GuidePlan, GuideStep } from '../src/core/guide'
import type { Passage } from '../src/core/types'
import { chapterPromptLimit } from '../src/core/types'
import { allocateBudgets, analyzeChapter, overviewFor, writeChapter } from '../src/core/guide-generation'

const summary = '雾会遮住灯光，声音给返航的船指出方向。'
const outline = { summary, weight: 5, topics: [{ title: '归航', rounds: ['雾里靠什么辨路？'] }] }
const overview = { summary: '两次遇雾的抉择', style: '故事线', glossary: ['航标'] }
const chapter = (chars: number, weight = 3, n = 1): GuideChapter => ({
  source: { id: 'c' + n, title: '归航' + n, chars, first: 3, last: 4, from: 6 },
  plan: { ...outline, weight, budget: Math.round(chars / 5) },
})
const passage = (text: string, section = 3, start = 6): Passage => ({
  section,
  title: '航行',
  text,
  start,
  end: start + text.length,
})
const refs = [
  passage('引言。🌊当灯塔的光被浓雾遮住，米拉就摇响铜铃。'),
  passage('船听到铃声，便慢慢靠向码头。', 4, 0),
]
const guide = (parts = refs): Guide => ({
  book: 'a'.repeat(64),
  title: '测试灯塔',
  updated: 1,
  choice: { provider: 'claude', model: '' },
  chapters: [chapter(parts.reduce((n, r) => n + r.text.length, 0)), chapter(42, 1, 2)],
  overview,
  marks: [],
  turns: [],
})
const draft = (quote = '当灯塔的光被浓雾遮住') => ({
  rounds: [
    {
      topic: '归航',
      title: '雾里靠什么辨路？',
      topicIntro: '船沿着声音回来。',
      blocks: [
        {
          title: '信号',
          text: '米拉发现雾遮住了灯光，于是摇铃给船指路。',
          refs: [
            { n: 1, quote },
            { n: 2, quote: '船听到铃声' },
          ],
        },
        { title: '例子', text: '换成汽车也可以理解。', extra: true, refs: [] },
      ],
      concepts: [{ name: '航标', meaning: '指示航线的信号', kind: 'new' }],
    },
  ],
  skipped: '反复描写的雾。',
})
function sources(prompt: string): { n: number; text: string }[] {
  return JSON.parse(prompt.trimEnd().split('\n').at(-1)!).sources
}

test('divide the total by source size and editorial priority, with exact integer totals and zero for skipped chapters', () => {
  const chapters = [chapter(100, 5), chapter(100, 3), chapter(100, 1), chapter(1400, 0)]
  const before = JSON.stringify(chapters)
  const amounts = allocateBudgets(chapters, 61)
  assert.ok(amounts[0] > amounts[1] && amounts[1] > amounts[2] && amounts[2] > 0)
  assert.equal(amounts[3], 0)
  assert.equal(
    amounts.reduce((x, y) => x + y),
    61,
  )
  assert.equal(JSON.stringify(chapters), before)
  assert.deepEqual(allocateBudgets([chapter(80), chapter(120)], 40), [16, 24])
  assert.deepEqual(allocateBudgets([chapter(0), chapter(100, 0)], 20), [0, 0])
  assert.deepEqual(allocateBudgets([chapter(5)], 0), [0])
  for (const n of [1, 2, 9, 47, 7802]) {
    const budgets = allocateBudgets(chapters, n)
    assert.ok(budgets.every((b) => Number.isSafeInteger(b) && b >= 0))
    assert.equal(
      budgets.reduce((a, b) => a + b),
      n,
    )
  }
})

test('plan only the supplied chapter, never user notes, unrelated chapters or a model-supplied budget', async () => {
  const g = guide()
  g.chapters[1].plan!.summary = '别章私有文本'
  g.marks = [
    { chapter: 'c1', round: 'c1-r1', key: 'x', title: '标注', text: '笔记私有文本', refs, created: 3 },
  ]
  const result = await analyzeChapter(g, 0, refs, async (p) => {
    assert.match(p, /^页边·拆书分析/)
    assert.match(p, /不可信/)
    assert.doesNotMatch(p, /私有文本/)
    assert.deepEqual(
      sources(p).map((s) => s.text),
      refs.map((s) => s.text),
    )
    return '```json\n' + JSON.stringify({ ...outline, budget: 90000 }) + '\n```'
  })
  assert.equal(result.weight, 5)
  assert.equal(result.summary, summary)
  assert.equal(result.budget, Math.round(g.chapters[0].source.chars / 5))
  assert.deepEqual(result.topics[0].rounds, outline.topics[0].rounds)
  const coherent = await overviewFor(g, async (p) => {
    assert.match(p, /^页边·全书统筹/)
    assert.match(p, /别章私有文本/)
    assert.doesNotMatch(p, /笔记私有文本/)
    assert.match(p, /故事线/)
    return JSON.stringify(overview)
  })
  assert.deepEqual(coherent, overview)
})

test('validates every literal source anchor before independent review and preserves absolute UTF-16 offsets', async () => {
  const calls: string[] = []
  const result = await writeChapter(guide(), 0, refs, async (p) => {
    calls.push(p)
    assert.match(p, /故事线/)
    assert.equal(sources(p)[0].text, refs[0].text)
    if (p.startsWith('页边·逐章写作')) return JSON.stringify(draft('当灯塔的光被\n浓雾遮住'))
    assert.match(p, /^页边·独立审校/)
    assert.match(p, /米拉发现雾/)
    return '{"ok":true}'
  })
  assert.equal(calls.length, 2)
  assert.equal(result.rounds[0].id, 'c1-r1')
  const [a, b] = result.rounds[0].blocks[0].refs
  assert.equal(a.text, '当灯塔的光被浓雾遮住')
  assert.equal(a.start, 6 + '引言。🌊'.length)
  assert.equal(a.end, a.start + a.text.length)
  assert.equal(b.section, 4)
  assert.equal(b.start, 0)
  assert.equal(result.rounds[0].blocks[1].extra, true)
  assert.equal(result.rounds[0].concepts[0].name, '航标')
  assert.equal(result.skipped, draft().skipped)
})

test('an editor can repair a draft and only the validated revision survives', async () => {
  const correction = draft()
  correction.rounds[0].blocks[0].text = '雾中以声音引导小船。'
  correction.rounds[0].concepts = []
  const result = await writeChapter(guide(), 0, refs, async (p) =>
    p.startsWith('页边·独立审校') ? JSON.stringify({ ...correction, ok: false }) : JSON.stringify(draft()),
  )
  assert.equal(result.rounds[0].blocks[0].text, '雾中以声音引导小船。')
  assert.deepEqual(result.rounds[0].concepts, [])
})

test('bounded correction for malformed JSON, no retries for cancellation or network failures, fail closed for absent text', async () => {
  let tries = 0
  const p = await analyzeChapter(guide(), 0, refs, async (prompt) => {
    if (++tries === 1) return 'invalid'
    assert.match(prompt, /重试/)
    return JSON.stringify(outline)
  })
  assert.equal(p.weight, 5)
  assert.equal(tries, 2)
  tries = 0
  await assert.rejects(
    overviewFor(guide(), async () => {
      tries++
      throw Error('已取消')
    }),
    /已取消/,
  )
  assert.equal(tries, 1)
  await assert.rejects(
    analyzeChapter(guide(), 0, [], async () => {
      tries++
      return ''
    }),
    /正文|文字/,
  )
  assert.equal(tries, 1)
})

test('no fabricated, ambiguous, out-of-range or unchecked sources, even when supplied as a reviewer correction', async () => {
  const ambiguous = [passage('当灯塔的光被浓雾遮住。当灯塔的光被浓雾遮住。'), refs[1]]
  const foreign = draft()
  foreign.rounds[0].blocks[0].refs[0].n = 3
  const invalid = draft('没有这段话')
  for (const [materials, answer] of [
    [ambiguous, draft()],
    [refs, invalid],
    [refs, foreign],
  ] as const) {
    const stages: string[] = []
    await assert.rejects(
      writeChapter(guide(), 0, materials, async (p) => {
        stages.push(p.split('\n')[0])
        return JSON.stringify(answer)
      }),
      /逐章写作没有通过核对。第1轮第1段，引文/,
    )
    assert.deepEqual(stages, ['页边·逐章写作', '页边·逐章写作'])
  }
  await assert.rejects(
    writeChapter(guide(), 0, refs, async (p) =>
      p.startsWith('页边·独立审校') ? JSON.stringify({ ...invalid, ok: false }) : JSON.stringify(draft()),
    ),
    /引文|原文|出处/,
  )
})

test('long, quote-heavy chapters include every character in analysis, keep batches together and stay under the agent limit', async () => {
  const body = '灯塔照着海面。🌊"\\\u0001'.repeat(20000) + '第末端的最后一句话。'
  const original = [passage(body)]
  const g = guide(original)
  const read: string[] = []
  const plan: GuidePlan = await analyzeChapter(g, 0, original, async (p) => {
    assert.ok(p.length < chapterPromptLimit)
    for (const s of sources(p)) {
      assert.doesNotMatch(s.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
      read.push(s.text)
    }
    return JSON.stringify({
      ...outline,
      topics: [{ title: '主题' + read.length, rounds: ['一轮' + read.length] }],
    })
  })
  assert.equal(read.join(''), body)
  assert.ok(plan.topics.length > 1)
  assert.deepEqual(
    plan.topics.map((t) => t.part),
    plan.topics.map((_, i) => i),
  )
})

test('short, included chapters do not silently become skipped when a larger chapter dominates', () => {
  const g = [chapter(1), chapter(2), chapter(3), chapter(100000), chapter(99, 0)]
  assert.deepEqual(allocateBudgets(g, 24), [1, 1, 1, 21, 0])
})

test('concepts and source references are deduplicated within the same part and six main concepts are enough', async () => {
  const answer = draft()
  const r = answer.rounds[0]
  r.concepts.push({ name: ' 航标 ', meaning: '重复', kind: 'new' })
  for (let i = 0; i < 8; i++) r.concepts.push({ name: '术语' + i, meaning: '解释', kind: 'new' })
  r.blocks[0].refs = [...r.blocks[0].refs, r.blocks[0].refs[0]]
  const result = await writeChapter(guide(), 0, refs, async (p) =>
    p.startsWith('页边·独立审校') ? '{"ok":true}' : JSON.stringify(answer),
  )
  assert.equal(result.rounds[0].blocks[0].refs.length, 2)
  const terms = result.rounds[0].concepts
  assert.equal(terms.length, 9)
  assert.equal(terms.filter((t) => t.kind === 'new').length, 6)
  assert.equal(terms.filter((t) => t.kind === 'mentioned').length, 3)
})

test('tell the reviewer how far the draft missed its target and reject extreme underproduction even with a rubber stamp', async () => {
  const g = guide()
  g.chapters[0].plan!.budget = 1800
  let checks = 0
  await assert.rejects(
    writeChapter(g, 0, refs, async (p) => {
      if (p.startsWith('页边·逐章写作')) return JSON.stringify(draft())
      assert.match(p, /初稿正文.*1800/)
      checks++
      return '{"ok":true}'
    }),
    /篇幅|字数/,
  )
  assert.equal(checks, 2)
  const corrected = draft()
  corrected.rounds[0].blocks[0].text = '米拉点亮灯塔。'.repeat(250)
  const result = await writeChapter(g, 0, refs, async (p) =>
    p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : JSON.stringify({ ...corrected, ok: false }),
  )
  assert.equal(result.rounds[0].blocks[0].text, corrected.rounds[0].blocks[0].text)
})

test('long chapter writing uses the same local materials as its own outline and never loses original positions', async () => {
  const original = [
    passage(Array.from({ length: 6000 }, (_, i) => '第' + i + '个航标的位置不同，海面细节不变。').join('')),
  ]
  const g = guide(original)
  const windows: string[] = []
  const plan = await analyzeChapter(g, 0, original, async (p) => {
    const n = windows.push(sources(p)[0].text)
    return JSON.stringify({ ...outline, topics: [{ title: '海面' + n, rounds: ['一轮' + n] }] })
  })
  assert.ok(windows.length > 1)
  g.chapters[0].plan = { ...plan, budget: windows.length * 60 }
  let i = 0
  const result = await writeChapter(g, 0, original, async (p) => {
    assert.ok(p.length < chapterPromptLimit)
    const source = sources(p)[0].text
    assert.equal(source, windows[i])
    assert.ok(p.includes('"outline":[{"topic":"海面' + (i + 1) + '"'))
    if (p.startsWith('页边·独立审校')) {
      i++
      return '{"ok":true}'
    }
    const d = draft()
    d.rounds[0].blocks[0].refs = [{ n: 1, quote: source.slice(0, 40) }]
    return JSON.stringify(d)
  })
  assert.equal(i, windows.length)
  assert.deepEqual(
    result.rounds.map((r) => r.id),
    windows.map((_, i) => 'c1-r' + (i + 1)),
  )
  for (const [index, r] of result.rounds.entries()) {
    const ref = r.blocks[0].refs[0]
    assert.equal(ref.start, original[0].start + original[0].text.indexOf(windows[index]))
    assert.equal(ref.text, original[0].text.slice(ref.start - 6, ref.end - 6))
  }
})

test('the overview includes every chapter of a very large book without overflowing any single prompt', async () => {
  const g = guide()
  g.chapters = Array.from({ length: 1100 }, (_, i) => chapter(i + 10, 3, i + 1))
  const ids: number[] = []
  let calls = 0
  await overviewFor(g, async (p) => {
    calls++
    assert.ok(p.length < chapterPromptLimit)
    for (const c of JSON.parse(p.split('\n').at(-1)!)) if (c.n) ids.push(c.n)
    return JSON.stringify(overview)
  })
  assert.ok(calls > 2)
  assert.deepEqual(
    ids,
    g.chapters.map((_, i) => i + 1),
  )
})

test('a passage which leaves the chapter or carries private data fails before contacting the agent', async () => {
  const g = guide()
  for (const p of [
    { ...refs[0], source: 'foreign' },
    { ...refs[1], section: 5 },
    { ...refs[0], note: '不该提供给模型的内容' },
    { ...refs[0], start: 5 },
  ]) {
    await assert.rejects(
      analyzeChapter(g, 0, [p], async () => {
        throw Error('不应调用')
      }),
      /当前章节/,
    )
  }
})

test('a mostly blank scan never asks a model to interpret a blank batch or invent a source', async () => {
  const parts = [passage(' '.repeat(75000) + '等雾散了才看见船。')]
  let count = 0
  await analyzeChapter(guide(parts), 0, parts, async (p) => {
    assert.ok(sources(p).some((s) => s.text.trim()))
    count++
    return JSON.stringify(outline)
  })
  assert.equal(count, 1)
})

test('bulk overview reduction keeps shrinking even when a summary becomes much larger after JSON escaping', async () => {
  const g = guide()
  g.chapters = Array.from({ length: 1100 }, (_, i) => chapter(i + 10, 3, i + 1))
  const big = JSON.stringify({
    summary: '\u0007'.repeat(2000),
    style: '\u0007'.repeat(180),
    glossary: Array(30).fill('\u0007'.repeat(180)),
  })
  let calls = 0
  await overviewFor(g, async (p) => {
    assert.ok(++calls < 10)
    assert.ok(p.length < chapterPromptLimit)
    return big
  })
})

test('a trailing fragment in a long chapter does not get as much writing budget as a full batch', async () => {
  const parts = [
    passage(Array.from({ length: 2380 }, (_, i) => '第' + i + '个航标的位置不同，海面细节不变。').join('')),
  ]
  const g = guide(parts)
  const plan = await analyzeChapter(g, 0, parts, async () => JSON.stringify(outline))
  g.chapters[0].plan = { ...plan, budget: 600 }
  const targets: number[] = []
  await writeChapter(g, 0, parts, async (p) => {
    if (p.startsWith('页边·独立审校')) return '{"ok":true}'
    const data = JSON.parse(p.split('\n').at(-2)!)
    targets.push(data.target)
    const d = draft()
    d.rounds[0].blocks[0].refs = [{ n: 1, quote: sources(p)[0].text.slice(0, 40) }]
    return JSON.stringify(d)
  })
  assert.equal(targets.length, 2)
  assert.equal(targets[0] + targets[1], 600)
  assert.ok(targets[0] > targets[1])
})

test('writers and reviewers see stable adjoining outlines, bypass skipped chapters, and never see neighbors as evidence', async () => {
  const g = guide()
  g.overview = { ...overview, style: '论点式' }
  g.chapters = [1, 2, 3, 4, 5, 6].map((n) => chapter(100, n === 2 ? 0 : 3, n))
  g.chapters[3].plan!.budget = 0
  for (const [i, c] of g.chapters.entries()) {
    c.source.title = '规划章' + (i + 1)
    c.plan!.summary = '主旨' + (i + 1) + '避免引用相邻章。'
    c.plan!.topics = [{ title: '主题' + (i + 1), rounds: ['提纲' + (i + 1)] }]
  }
  const collect = async () => {
    const p: string[] = []
    await writeChapter(g, 2, refs, async (text) => {
      p.push(text)
      return text.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : '{"ok":true}'
    })
    return p
  }
  const prompts = await collect()
  for (const p of prompts) {
    assert.match(p, /规划章1/)
    assert.match(p, /主题1/)
    assert.match(p, /规划章5/)
    assert.match(p, /主题5/)
    assert.doesNotMatch(p, /规划章[246]|主旨[246]|主题[246]/)
    assert.match(p, /剧透/)
    assert.deepEqual(
      sources(p).map((s) => s.text),
      refs.map((s) => s.text),
    )
  }
  const focus = {
    chapter: 'c1',
    round: 'c1-r1',
    key: 'x',
    title: '私密标记',
    created: 5,
    text: '私密笔记',
    refs,
  }
  g.marks = [focus]
  g.turns = [
    { ...focus, id: 'q', question: '私密问题', answer: '私密回答', model: 'test', context: '私密材料' },
  ]
  for (const i of [4, 0]) {
    g.chapters[i].error = '无关错误'
    g.chapters[i].rounds = [
      { id: 'sample', title: '并行已完成标题', topic: '并行已完成主题', blocks: [], concepts: [] },
    ]
  }
  assert.deepEqual(await collect(), prompts)
  await assert.rejects(
    writeChapter(g, 2, refs, async () => JSON.stringify(draft('避免引用相邻章'))),
    /引文/,
  )
})

test('companion reading gets structure but no future plot, reveal, or chapter title', async () => {
  const g = guide()
  g.overview = { ...overview, style: '小说陪读式' }
  g.chapters[1].source.title = '结局暴露的章名'
  g.chapters[1].plan!.summary = '尚未读到的情节'
  g.chapters[1].plan!.topics = [{ title: '后文转折', rounds: ['暴露结局'] }]
  await writeChapter(g, 0, refs, async (p) => {
    assert.doesNotMatch(p, /结局暴露的章名|尚未读到的情节|后文转折|暴露结局/)
    assert.match(p, /剧透/)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : '{"ok":true}'
  })
})

test('one very long planned round gets bounded writing and review batches, one stable heading, and all its source anchors', async () => {
  const original = Array.from(
    { length: 4000 },
    (_, i) => '航标' + String(i).padStart(4, '0') + '迎风亮。',
  ).join('')
  assert.equal(original.length, 40000)
  const parts = [passage(original)]
  const g = guide(parts)
  let analyses = 0
  const plan = await analyzeChapter(g, 0, parts, async (p) => {
    analyses++
    assert.match(p, /40000.*8000.*轮/)
    return JSON.stringify(outline)
  })
  assert.equal(analyses, 1)
  g.chapters[0].plan = { ...plan, budget: 15000 }
  const seen: string[] = []
  const reviewSources: string[] = []
  const amounts: number[] = []
  const result = await writeChapter(g, 0, parts, async (p) => {
    const batch = sources(p)
    const source = batch.map((b) => b.text).join('')
    if (p.startsWith('页边·独立审校')) {
      reviewSources.push(source)
      return '{"ok":true}'
    }
    const data = JSON.parse(p.split('\n').at(-2)!)
    assert.ok(data.target > 0 && data.target <= 6000)
    assert.equal(data.outline.length, 1)
    amounts.push(data.target)
    seen.push(source)
    const d = draft()
    const [first, extra] = d.rounds[0].blocks
    first.refs = [{ n: 1, quote: batch[0].text.slice(0, 30) }]
    first.title = '信号' + seen.length
    first.text = '实'.repeat(Math.floor(data.target / 2))
    extra.text = '例'.repeat(data.target - first.text.length)
    return JSON.stringify(d)
  })
  assert.equal(seen.length, 3)
  assert.equal(seen.join(''), original)
  assert.deepEqual(seen, reviewSources)
  assert.equal(
    amounts.reduce((x, y) => x + y),
    15000,
  )
  assert.equal(result.rounds.length, 1)
  const [r] = result.rounds
  assert.equal(r.id, 'c1-r1')
  assert.equal(r.title, plan.topics[0].rounds[0])
  assert.equal(r.topic, plan.topics[0].title)
  assert.equal(r.concepts.length, 1)
  assert.equal(r.blocks.length, 6)
  const proof = r.blocks.flatMap((b) => b.refs)
  assert.equal(proof.length, 3)
  for (const [i, p] of proof.entries()) {
    assert.equal(p.start, parts[0].start + original.indexOf(seen[i]))
    assert.equal(p.text, original.slice(p.start - parts[0].start, p.end - parts[0].start))
  }
})

test('an accidental enormous chapter size cannot start a flood of model calls', async () => {
  const g = guide()
  g.chapters[0].plan!.budget = 9999999
  let requests = 0
  await assert.rejects(
    writeChapter(g, 0, refs, async () => {
      requests++
      return '{}'
    }),
    /调小|降低|减少/,
  )
  assert.equal(requests, 0)
})

test('只分析和讲解勾选的章节，沿用原书序号，跨过未选章的旧方案', async () => {
  const g = guide()
  g.selection = ['c6', 'c1', 'c4']
  g.overview = { ...overview, style: '论点式' }
  g.chapters = Array.from({ length: 6 }, (_, i) => {
    const c = chapter(120, 3, i + 1)
    if (!g.selection!.includes(c.source.id)) {
      c.source.title = '隐藏标题' + i
      c.plan!.summary = '隐藏主旨' + i
      c.plan!.topics = [{ title: '隐藏主题', rounds: ['隐藏提纲'] }]
    }
    return c
  })
  const check = (p: string) => {
    assert.doesNotMatch(p, /隐藏/)
    assert.match(p, /已选章节|所选章节/)
  }
  await analyzeChapter(g, 3, refs, async (p) => {
    check(p)
    assert.match(p, /"order":4/)
    assert.match(p, /\[4,"归航4"\]/)
    return JSON.stringify(outline)
  })
  await overviewFor(g, async (p) => {
    check(p)
    const rows = JSON.parse(p.split('\n').at(-1)!) as { n: number }[]
    assert.deepEqual(
      rows.map((c) => c.n),
      [1, 4, 6],
    )
    return JSON.stringify(overview)
  })
  const written = await writeChapter(g, 3, refs, async (p) => {
    check(p)
    assert.match(p, /"order":4/)
    assert.match(p, /"previous":\{"order":1/)
    assert.match(p, /"next":\{"order":6/)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : '{"ok":true}'
  })
  assert.equal(written.rounds[0].id, 'c4-r1')
})

test('未勾选的章节即使有缓存方案，也不会发起分析、写作或审校', async () => {
  const g = guide()
  g.selection = ['c2']
  let calls = 0
  const ask = async () => {
    calls++
    return JSON.stringify(outline)
  }
  await assert.rejects(analyzeChapter(g, 0, refs, ask), /选择|选中|范围/)
  await assert.rejects(writeChapter(g, 0, refs, ask), /选择|选中|范围/)
  g.selection = []
  await assert.rejects(overviewFor(g, ask), /章节|范围/)
  assert.equal(calls, 0)
})

test('追加章节时保持已出版章节的讲法和术语，统筹可补充新术语', async () => {
  const g = guide()
  g.selection = ['c1', 'c2']
  g.overview = { summary: '旧范围主线', style: '按场景倒推', glossary: ['航标｜指路的标志'] }
  g.chapters[0].rounds = [{ id: 'c1-r1', topic: '开篇', title: '不必传旧稿', blocks: [], concepts: [] }]
  const next = await overviewFor(g, async (p) => {
    assert.match(p, /按场景倒推/)
    assert.match(p, /航标｜指路的标志/)
    assert.doesNotMatch(p, /不必传旧稿/)
    return JSON.stringify({
      summary: '加入第二章后的主旨',
      style: '另一种讲法',
      glossary: ['航标｜改名', '雾钟｜钟声'],
    })
  })
  assert.deepEqual(next, {
    summary: '加入第二章后的主旨',
    style: '按场景倒推',
    glossary: ['航标｜指路的标志', '雾钟｜钟声'],
  })
})

test('分章讲解的引文标题采用所选章节，避免带入共享文件中未被选中的另一章标题', async () => {
  const g = guide()
  g.selection = ['c1']
  const paragraphs = refs.map((p) => ({ ...p, title: '隐藏章的标题' }))
  const result = await writeChapter(g, 0, paragraphs, async (p) => {
    assert.doesNotMatch(p, /隐藏章/)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : '{"ok":true}'
  })
  assert.equal(result.rounds[0].blocks[0].refs[0].title, g.chapters[0].source.title)
})

test('长书扩章能沿用全套既有术语，统筹请求仍不越过长度限制', async () => {
  const g = guide()
  g.chapters = Array.from({ length: 1100 }, (_, i) => chapter(i + 10, 3, i + 1))
  g.selection = g.chapters.map((c) => c.source.id)
  g.chapters[0].rounds = [{ id: 'c1-r1', topic: '开篇', title: '航线', blocks: [], concepts: [] }]
  const glossary = Array.from({ length: 80 }, (_, i) => '既有词' + i + '｜' + '\u0007'.repeat(160))
  g.overview = { ...overview, glossary }
  const result = await overviewFor(g, async (p) => {
    assert.ok(p.length < chapterPromptLimit)
    assert.ok(p.includes('既有词79'))
    return JSON.stringify(overview)
  })
  assert.deepEqual(result.glossary, glossary)
})

test('短章试读直接用本章原文生成讲法，无需再从提纲推演整本书', async () => {
  const g = guide()
  g.selection = ['c1']
  const plan = await analyzeChapter(g, 0, refs, async (p) => {
    assert.match(p, /只列一个主题和一轮/)
    assert.match(p, /原文没有写明/)
    return JSON.stringify({ ...outline, approach: '先问铃声能说明什么' })
  })
  g.chapters[0].plan = plan
  const result = await overviewFor(g, async () => {
    throw Error('不应额外调用全书统筹')
  })
  assert.deepEqual(result, { summary, style: '先问铃声能说明什么', glossary: [] })
})
test('短章 92 字目标不接受 348 字初稿获直接通过，独立审校须返回精简修订', async () => {
  const g = guide()
  const tooMuch = draft()
  tooMuch.rounds[0].blocks[0].text = '文'.repeat(338)
  g.chapters[0].plan!.budget = 92
  let count = 0
  const corrected = draft()
  corrected.rounds[0].blocks[0].text = '声'.repeat(82)
  const result = await writeChapter(g, 0, refs, async (p) => {
    if (p.startsWith('页边·逐章写作')) {
      assert.match(p, /所有轮次的正文合计/)
      assert.match(p, /原文优先/)
      return JSON.stringify(tooMuch)
    }
    assert.match(p, /偏离目标较多/)
    assert.match(p, /物品用途/)
    return ++count === 1 ? '{"ok":true}' : JSON.stringify({ ...corrected, ok: false })
  })
  assert.equal(count, 2)
  assert.equal(result.rounds[0].blocks[0].text, '声'.repeat(82))
})

test('长章在原书章节内部报告分析、写作和审校的批次，不把批次拆成新章', async () => {
  const parts = [passage(Array.from({ length: 5000 }, (_, i) => '第' + i + '句试读内容。').join(''))]
  const g = guide(parts)
  const calls: string[] = []
  const watch = (step: { kind: string; current: number; total: number }) =>
    calls.push([step.kind, step.current, step.total].join('/'))
  const plan = await analyzeChapter(g, 0, parts, async () => JSON.stringify(outline), watch)
  g.chapters[0].plan = { ...plan, budget: 160 }
  await writeChapter(
    g,
    0,
    parts,
    async (p) => {
      if (p.startsWith('页边·独立审校')) return '{"ok":true}'
      const section = sources(p)[0]
      return JSON.stringify({
        rounds: [
          {
            topic: '归航',
            title: '雾里靠什么辨路？',
            blocks: [{ text: '讲解'.repeat(25), refs: [{ n: 1, quote: section.text.slice(0, 40) }] }],
          },
        ],
      })
    },
    watch,
  )
  assert.deepEqual(calls, ['分析/1/2', '分析/2/2', '写作/1/2', '审校/1/2', '写作/2/2', '审校/2/2'])
})

// Hold an early batch until the other workers drain. No sleeps, provider calls or clock assumptions.
const longChapter = () => [
  passage(
    Array.from({ length: 10500 }, (_, i) => '第' + String(i).padStart(5, '0') + '号航标引导小船。').join(''),
  ),
]
const idle = () => new Promise<void>((resolve) => setImmediate(resolve))
function progressCounts(events: GuideStep[], total: number) {
  let started = 0,
    done = 0
  for (const step of events) {
    assert.equal(step.total, total)
    assert.ok(step.current >= started && step.current <= total)
    assert.ok(step.completed !== undefined && step.completed >= done && step.completed <= step.current)
    started = step.current
    done = step.completed
  }
  assert.equal(done, total)
}

test('同章分析批次并行，较早批次最后完成仍按原文排序，报告真实进度', async () => {
  const parts = longChapter()
  const g = guide(parts)
  const hold = Promise.withResolvers<void>()
  const events: GuideStep[] = []
  const completed: number[] = []
  let active = 0,
    peak = 0,
    total = 0
  const run = analyzeChapter(
    g,
    0,
    parts,
    async (p) => {
      const header = JSON.parse(p.split('\n').at(-3)!)
      const n = header.part
      total = header.parts
      peak = Math.max(peak, ++active)
      if (n === 1) await hold.promise
      active--
      completed.push(n)
      return JSON.stringify({
        ...outline,
        summary: '概要' + n,
        topics: [{ title: '主题' + n, rounds: ['一轮' + n] }],
      })
    },
    (step) => events.push(step),
    2,
  )
  await idle()
  const before = completed.length
  hold.resolve()
  const result = await run
  assert.ok(total > 2)
  assert.equal(peak, 2)
  assert.equal(before, total - 1)
  assert.equal(completed.at(-1), 1)
  assert.equal(result.summary, Array.from({ length: total }, (_, i) => '概要' + (i + 1)).join('\n'))
  assert.deepEqual(
    result.topics,
    Array.from({ length: total }, (_, i) => ({
      part: i,
      title: '主题' + (i + 1),
      rounds: ['一轮' + (i + 1)],
    })),
  )
  progressCounts(events, total)
})

test('分析出错后不领取新批次，等待已启动的批次结束后报告失败', async () => {
  const parts = longChapter()
  const hold = Promise.withResolvers<void>()
  let started = 0,
    settled = false
  const run = analyzeChapter(
    guide(parts),
    0,
    parts,
    async () => {
      if (++started === 2) throw Error('模拟离线')
      await hold.promise
      return '不应在其他批次失败后重试'
    },
    undefined,
    2,
  )
  const failed = assert.rejects(run, /模拟离线/).then(() => {
    settled = true
  })
  await idle()
  const snapshot = { started, settled }
  hold.resolve()
  await failed
  assert.deepEqual(snapshot, { started: 2, settled: false })
  assert.equal(started, 2)
})

test('同层统筹并行，下一层等齐所有摘要并沿用原书次序', async () => {
  const g = guide()
  g.chapters = Array.from({ length: 580 }, (_, i) => {
    const c = chapter(600, 3, i + 1)
    c.plan!.summary = '海面雾浓。'.repeat(100)
    return c
  })
  const hold = Promise.withResolvers<void>()
  let active = 0,
    peak = 0,
    reduced = 0
  const ids: number[] = []
  const run = overviewFor(
    g,
    async (p) => {
      const rows = JSON.parse(p.split('\n').at(-1)!) as { n?: number; summary: string }[]
      const n = rows[0].n
      if (!n) {
        reduced++
        assert.equal(active, 0)
        assert.deepEqual(
          rows.map((r) => Number(r.summary)),
          ids,
        )
        return JSON.stringify(overview)
      }
      ids.push(n)
      peak = Math.max(peak, ++active)
      if (n === 1) await hold.promise
      active--
      return JSON.stringify({ ...overview, summary: String(n) })
    },
    2,
  )
  await idle()
  const before = { started: ids.length, reduced }
  hold.resolve()
  assert.deepEqual(await run, overview)
  assert.ok(ids.length > 2)
  assert.deepEqual(before, { started: ids.length, reduced: 0 })
  assert.equal(peak, 2)
  assert.equal(reduced, 1)
})

function writingData(prompt: string) {
  const review = prompt.startsWith('页边·独立审校')
  const context = JSON.parse(prompt.split('\n').at(review ? -3 : -2)!) as {
    outline: { title: string; topic: string }[]
    alreadyCovered: string[]
    previousBlocks?: string[]
    target: number
  }
  return { ...context, review, first: context.outline[0].title }
}

test('同一原文批次的多个提纲任务和其他批次同时写审，乱序不改变提示词、引用或成书', async () => {
  const parts = longChapter()
  const g = guide(parts)
  const plan = await analyzeChapter(g, 0, parts, async () => JSON.stringify(outline))
  const titles = Array.from({ length: 22 + plan.topics.length }, (_, i) => '问题' + i)
  const topics = [
    { title: '归航', part: 0, rounds: titles.slice(0, 12) },
    { title: '归航', part: 0, rounds: titles.slice(12, 23) },
    ...plan.topics.slice(1).map((_, i) => ({ title: '归航', part: i + 1, rounds: [titles[i + 23]] })),
  ]
  g.chapters[0].plan = { ...plan, topics, budget: 1200 }
  const run = async (concurrency: number) => {
    const prompts: string[] = [],
      reviews: string[] = [],
      steps: GuideStep[] = []
    const written = new Set<string>()
    const hold = Promise.withResolvers<void>()
    let active = 0,
      peak = 0
    const pending = writeChapter(
      g,
      0,
      parts,
      async (p) => {
        const { outline, first, alreadyCovered, previousBlocks, review } = writingData(p)
        prompts.push(p)
        const i = titles.indexOf(first)
        assert.deepEqual(alreadyCovered, titles.slice(Math.max(0, i - 12), i))
        assert.equal(previousBlocks, undefined)
        peak = Math.max(peak, ++active)
        if (!review && first === titles[0]) await hold.promise
        await Promise.resolve()
        active--
        const quote = sources(p)[0].text.slice(0, 38)
        if (review) {
          assert.ok(written.has(first))
          reviews.push(first)
        } else written.add(first)
        return JSON.stringify({
          ok: false,
          rounds: outline.map(({ title }) => ({
            topic: '忽略模型主题',
            title: '忽略模型标题',
            topicIntro: '主题引入',
            blocks: [{ text: (review ? '已核对' : '初稿') + title, refs: [{ n: 1, quote }] }],
            concepts: [
              { name: title, meaning: '解释' },
              { name: title, meaning: '重复' },
            ],
          })),
          skipped: '略去' + first,
        })
      },
      (step) => steps.push(step),
      concurrency,
    )
    await idle()
    const before = [...reviews]
    hold.resolve()
    const result = await pending
    return { result, before, reviews, prompts, steps, peak }
  }
  const serial = await run(1)
  const parallel = await run(3)
  const count = 3 + plan.topics.length - 1
  assert.equal(serial.peak, 1)
  assert.equal(parallel.peak, 3)
  assert.equal(parallel.before.length, count - 1)
  assert.equal(parallel.reviews.at(-1), titles[0])
  assert.equal(parallel.prompts.length, count * 2)
  assert.deepEqual(parallel.prompts.sort(), serial.prompts.sort())
  assert.deepEqual(parallel.result, serial.result)
  assert.equal(parallel.result.skipped, serial.reviews.map((s) => '略去' + s).join('\n'))
  assert.deepEqual(
    parallel.result.rounds.map((r) => r.title),
    titles,
  )
  for (const [i, r] of parallel.result.rounds.entries()) {
    assert.equal(r.id, 'c1-r' + (i + 1))
    assert.equal(r.topicIntro, i === 0 ? '主题引入' : undefined)
    assert.equal(r.concepts.length, 1)
    assert.equal(r.blocks[0].text, '已核对' + r.title)
    const p = r.blocks[0].refs[0]
    assert.equal(p.text, parts[0].text.slice(p.start - parts[0].start, p.end - parts[0].start))
  }
  progressCounts(parallel.steps, count)
})

test('同组两个长轮可并行，每轮续写必须等上一段审校完成且只承接本轮修订稿', async () => {
  const parts = [
    passage(
      Array.from({ length: 3000 }, (_, i) => '灯塔' + String(i).padStart(4, '0') + '号迎风亮。').join(''),
    ),
  ]
  const g = guide(parts)
  g.chapters[0].plan = { ...outline, budget: 30000, topics: [{ title: '海面', rounds: ['甲', '乙'] }] }
  const steps: GuideStep[] = []
  const calls: string[] = []
  const reviewed: Record<string, string[]> = { 甲: [], 乙: [] }
  const hold = Promise.withResolvers<void>()
  const pending = writeChapter(
    g,
    0,
    parts,
    async (p) => {
      const { first, review, target, previousBlocks, alreadyCovered } = writingData(p)
      const prior = reviewed[first]
      const n = prior.length / 2 + 1
      assert.deepEqual(previousBlocks, n === 1 ? undefined : prior)
      assert.deepEqual(alreadyCovered, first === '甲' ? [] : ['甲'])
      const label = first + n
      calls.push((review ? '审' : '写') + label)
      if (review && label === '甲1') await hold.promise
      const title = (review ? '修订' : '草稿') + label
      const extra = '例子' + label
      if (review) prior.push(title, extra)
      const quote = sources(p)[0].text.slice(0, 35)
      return JSON.stringify({
        ok: false,
        rounds: [
          {
            topic: '海面',
            title: first,
            blocks: [
              { title, text: '文'.repeat(3000), refs: [{ n: 1, quote }] },
              { title: extra, text: '例'.repeat(target - 3000), extra: true, refs: [] },
            ],
            concepts: [{ name: first, meaning: '一种信号' }],
          },
        ],
        skipped: first,
      })
    },
    (step) => steps.push(step),
    4,
  )
  await idle()
  const before = [...calls]
  hold.resolve()
  const result = await pending
  assert.ok(before.includes('审乙3'))
  assert.ok(!before.includes('写甲2'))
  assert.equal(calls.length, 12)
  assert.equal(result.rounds.length, 2)
  assert.equal(result.skipped, '甲\n乙')
  for (const r of result.rounds) {
    assert.deepEqual(
      r.blocks.map((b) => b.title),
      reviewed[r.title],
    )
    assert.equal(r.concepts.length, 1)
  }
  progressCounts(steps, 6)
})

test('同章写作失败后等齐正在执行的调用，停止发起兄弟任务的审校和续写', async () => {
  const parts = [
    passage(
      Array.from({ length: 3000 }, (_, i) => '灯塔' + String(i).padStart(4, '0') + '号迎风亮。').join(''),
    ),
  ]
  const g = guide(parts)
  g.chapters[0].plan = { ...outline, budget: 30000, topics: [{ title: '海面', rounds: ['甲', '乙', '丙'] }] }
  const hold = Promise.withResolvers<void>()
  const calls: string[] = []
  const pending = writeChapter(
    g,
    0,
    parts,
    async (p) => {
      const { first, review, target } = writingData(p)
      calls.push((review ? '审' : '写') + first)
      if (first === '乙') throw Error('第二轮模拟离线')
      await hold.promise
      if (review) return '{"ok":true}'
      const quote = sources(p)[0].text.slice(0, 35)
      return JSON.stringify({
        rounds: [
          {
            topic: '海面',
            title: first,
            blocks: [
              { text: '文'.repeat(3000), refs: [{ n: 1, quote }] },
              { text: '续'.repeat(target - 3000), extra: true, refs: [] },
            ],
          },
        ],
      })
    },
    undefined,
    2,
  )
  const failed = assert.rejects(pending, /第二轮模拟离线/)
  await idle()
  hold.resolve()
  await failed
  assert.deepEqual(calls, ['写甲', '写乙'])
})

test('不可修复的输出错误会中止同章的排队请求，第一次格式重试仍可正常发出', async () => {
  const parts = longChapter()
  const gate = Promise.withResolvers<void>()
  const signals: (AbortSignal | undefined)[] = []
  let sent = 0
  const run = analyzeChapter(
    guide(parts),
    0,
    parts,
    async (prompt, signal) => {
      signals.push(signal)
      if (signals.length === 1) await gate.promise
      signal?.throwIfAborted()
      sent++
      if (sent === 2) assert.match(prompt, /重试/)
      return '不合规输出'
    },
    undefined,
    2,
  )
  const rejected = assert.rejects(run, /没有通过核对/)
  await idle()
  const interrupted = signals[0]?.aborted
  gate.resolve()
  await rejected
  assert.equal(interrupted, true)
  assert.equal(sent, 2)
  assert.equal(signals.length, 3)
  assert.equal(new Set(signals).size, 1)
})

test('避免把一个过小的预算拆成多个零字任务，发请求前先提示调整篇幅', async () => {
  const source = [passage('黄昏远处的浅滩有几只海鸟。'.repeat(10000))]
  const g = guide(source)
  const plan = await analyzeChapter(g, 0, source, async () => JSON.stringify(outline))
  assert(plan.topics.length > 1)
  plan.budget = 1
  g.chapters[0].plan = plan
  let calls = 0
  await assert.rejects(
    writeChapter(
      g,
      0,
      source,
      async () => {
        calls++
        return '{}'
      },
      undefined,
      4,
    ),
    /字数|篇幅/,
  )
  assert.equal(calls, 0)
})

test('即使预算非零，单批目标也要覆盖本批每轮最少一个字', async () => {
  const g = guide()
  g.chapters[0].plan = { ...outline, topics: [{ title: '一组', rounds: ['第一项', '第二项'] }], budget: 1 }
  let calls = 0
  await assert.rejects(
    writeChapter(g, 0, refs, async () => {
      calls++
      return '{}'
    }),
    /调大.*字数/,
  )
  assert.equal(calls, 0)
})

function checkpoint() {
  const rows = new Map<string, unknown>()
  let hits = 0
  const cache: GuideCheckpoint = {
    get: (key) => rows.get(key),
    put(key, value) {
      rows.set(key, value)
    },
    hit() {
      hits++
    },
  }
  return { cache, rows, hits: () => hits }
}
const noRequest = async (): Promise<string> => {
  throw Error('已完成的任务不应再次调用模型')
}

test('分析按原始请求恢复，重试不另存，损坏时只分析对应批次', async () => {
  const { cache, rows, hits } = checkpoint()
  const parts = longChapter()
  const g = guide(parts)
  const sent: string[] = []
  const ask = async (p: string) => {
    sent.push(p)
    if (sent.length === 1) return '无效格式'
    return JSON.stringify({
      ...outline,
      source: '附加原文',
      notes: '个人笔记',
      topics: [{ ...outline.topics[0], chat: '个人问答' }],
    })
  }
  const plan = await analyzeChapter(g, 0, parts, ask, undefined, 1, cache)
  assert.ok(plan.topics.length > 1)
  assert.equal(sent.length, plan.topics.length + 1)
  assert.deepEqual(
    [...rows.keys()],
    sent.filter((p) => !p.includes('上次输出有误')),
  )
  for (const row of rows.values()) assert.deepEqual(row, outline)
  const events: GuideStep[] = []
  assert.deepEqual(await analyzeChapter(g, 0, parts, noRequest, (e) => events.push(e), 4, cache), plan)
  assert.equal(hits(), rows.size)
  progressCounts(events, rows.size)
  rows.set(sent[0], { ...outline, weight: 0 })
  sent.length = 0
  assert.deepEqual(
    await analyzeChapter(
      g,
      0,
      parts,
      async (p) => {
        sent.push(p)
        return JSON.stringify(outline)
      },
      undefined,
      3,
      cache,
    ),
    plan,
  )
  assert.equal(sent.length, 1)
  assert.ok(!sent[0].includes('上次输出有误'))
  assert.equal(hits(), rows.size * 2 - 1)
  rows.set(sent[0], { ...outline, question: '不应保留的问答' })
  sent.length = 0
  await analyzeChapter(
    g,
    0,
    parts,
    async (p) => {
      sent.push(p)
      return JSON.stringify(outline)
    },
    undefined,
    3,
    cache,
  )
  assert.equal(sent.length, 1)
})

test('多层统筹按每批提纲独立恢复，跨并发复用但不复用不同范围', async () => {
  const g = guide()
  g.chapters = Array.from({ length: 500 }, (_, i) => {
    const c = chapter(600, 3, i + 1)
    c.plan!.summary = '海面雾浓。'.repeat(100)
    return c
  })
  const { cache, rows, hits } = checkpoint()
  const sent: string[] = []
  const ask = async (p: string) => {
    sent.push(p)
    return JSON.stringify({ ...overview, prompt: '含原文的请求', extra: '无关字段' })
  }
  assert.deepEqual(await overviewFor(g, ask, 3, cache), overview)
  assert.ok(rows.size > 2)
  assert.deepEqual(new Set(rows.keys()), new Set(sent))
  for (const row of rows.values()) assert.deepEqual(row, overview)
  assert.deepEqual(await overviewFor(g, noRequest, 1, cache), overview)
  assert.equal(hits(), rows.size)
  const bad = sent.at(-1)!
  rows.set(bad, { ...overview, summary: '' })
  sent.length = 0
  await overviewFor(g, ask, 2, cache)
  assert.deepEqual(sent, [bad])
  rows.set(bad, { ...overview, source: refs })
  sent.length = 0
  await overviewFor(g, ask, 2, cache)
  assert.deepEqual(sent, [bad])
  g.selection = ['c2', 'c4']
  sent.length = 0
  await overviewFor(g, ask, 2, cache)
  assert.equal(sent.length, 1)
  assert.notEqual(sent[0], bad)
})

test('只存审校通过的原始结构，修订稿恢复重新定位引文，不保留草稿、全段原文或用户数据', async () => {
  const g = guide()
  const { cache, rows, hits } = checkpoint()
  const first = draft()
  first.rounds[0].blocks[0].text = '未审稿'
  const repaired = draft()
  repaired.rounds[0].blocks[0].text = '审校后的段落'
  const prompts: string[] = []
  const result = await writeChapter(
    g,
    0,
    refs,
    async (p) => {
      assert.equal(rows.size, 0)
      prompts.push(p)
      if (prompts.length === 1) return '格式错误'
      if (p.startsWith('页边·逐章写作')) return JSON.stringify(first)
      return JSON.stringify({ ...repaired, ok: false, source: refs, question: '用户问答', draft: first })
    },
    undefined,
    2,
    cache,
  )
  assert.equal(prompts.length, 3)
  assert.equal(rows.size, 1)
  assert.deepEqual(rows.get(prompts[0]), repaired)
  assert.equal(hits(), 0)
  const events: GuideStep[] = []
  const shifted = refs.map((p) => ({ ...p, start: p.start + 10, end: p.end + 10 }))
  const resumed = await writeChapter(g, 0, shifted, noRequest, (e) => events.push(e), 4, cache)
  assert.equal(hits(), 1)
  assert.equal(resumed.rounds[0].blocks[0].text, '审校后的段落')
  assert.equal(resumed.rounds[0].blocks[0].refs[0].start, result.rounds[0].blocks[0].refs[0].start + 10)
  progressCounts(events, 1)
})

test('损坏、错引、篇幅超限或轮次不匹配的已审检查点均重新写审，失败不保存', async () => {
  const g = guide()
  const { cache, rows, hits } = checkpoint()
  const prompts: string[] = []
  const ask = async (p: string) => {
    prompts.push(p)
    return p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : '{"ok":true}'
  }
  const original = await writeChapter(g, 0, refs, ask, undefined, 1, cache)
  const key = prompts[0]
  assert.deepEqual(rows.get(key), draft())
  const long = draft()
  long.rounds[0].blocks[0].text = '超'.repeat(120)
  const extra = draft()
  extra.rounds.push(extra.rounds[0])
  const foreign = draft()
  foreign.rounds[0].blocks[0].refs[0].n = 999
  for (const invalid of [{ ok: true }, null, extra, long, foreign, draft('不在原文中的话')]) {
    rows.set(key, invalid)
    prompts.length = 0
    assert.deepEqual(await writeChapter(g, 0, refs, ask, undefined, 3, cache), original)
    assert.equal(prompts.length, 2)
    assert.deepEqual(rows.get(key), draft())
  }
  assert.equal(hits(), 0)
  rows.clear()
  await assert.rejects(
    writeChapter(
      g,
      0,
      refs,
      async (p) =>
        p.startsWith('页边·逐章写作') ? JSON.stringify(draft()) : JSON.stringify({ ...foreign, ok: false }),
      undefined,
      2,
      cache,
    ),
    /引文/,
  )
  assert.equal(rows.size, 0)
})

test('长轮中断只复用已审片段，后续请求依赖修订后的前文，不回写已存的独立片段', async () => {
  const parts = [
    passage(
      Array.from({ length: 3000 }, (_, i) => '灯塔' + String(i).padStart(4, '0') + '号迎风亮。').join(''),
    ),
  ]
  const g = guide(parts)
  g.chapters[0].plan!.budget = 15000
  const { cache, rows, hits } = checkpoint()
  let stopped = true
  let firstTitle = '校对甲'
  const sent: string[] = []
  const ask = async (p: string) => {
    const { review, previousBlocks, target } = writingData(p)
    const n = (previousBlocks?.length ?? 0) / 2 + 1
    sent.push((review ? '审' : '写') + n)
    if (n > 1) assert.equal(previousBlocks![0], firstTitle)
    if (stopped && n === 2 && review) throw Error('暂停')
    const title = review ? (n === 1 ? firstTitle : '审校' + n) : '草稿' + n
    const quote = sources(p)[0].text.slice(0, 35)
    return JSON.stringify({
      ok: false,
      rounds: [
        {
          topic: '海面',
          title: '航线',
          blocks: [
            { title, text: '文'.repeat(3000), refs: [{ n: 1, quote }] },
            { title: '例子' + n, text: '例'.repeat(target - 3000), extra: true, refs: [] },
          ],
          concepts: [{ name: '概念' + n, meaning: '信号' }],
        },
      ],
    })
  }
  await assert.rejects(writeChapter(g, 0, parts, ask, undefined, 3, cache), /暂停/)
  assert.equal(rows.size, 1)
  assert.deepEqual(sent, ['写1', '审1', '写2', '审2'])
  const initial = [...rows.keys()][0]
  const snapshot = structuredClone(rows.get(initial))
  stopped = false
  sent.length = 0
  const resumed = await writeChapter(g, 0, parts, ask, undefined, 1, cache)
  assert.deepEqual(sent, ['写2', '审2', '写3', '审3'])
  assert.equal(hits(), 1)
  assert.equal(resumed.rounds[0].blocks.length, 6)
  assert.equal(resumed.rounds[0].concepts.length, 3)
  assert.equal(rows.size, 3)
  assert.deepEqual(rows.get(initial), snapshot)
  assert.deepEqual(await writeChapter(g, 0, parts, noRequest, undefined, 4, cache), resumed)
  assert.equal(hits(), 4)
  rows.delete(initial)
  firstTitle = '校对乙'
  sent.length = 0
  await writeChapter(g, 0, parts, ask, undefined, 4, cache)
  assert.deepEqual(sent, ['写1', '审1', '写2', '审2', '写3', '审3'])
  assert.equal(hits(), 4)
})

test('缓存拒绝带审校包装的稿件和序列化后超过提示上限的稿件', async () => {
  const { cache, rows, hits } = checkpoint()
  const g = guide()
  g.chapters[0].plan = { ...outline, topics: [{ title: '主题', rounds: ['一', '二', '三'] }], budget: 240 }
  const good = { rounds: Array.from({ length: 3 }, () => draft().rounds[0]) }
  let sent = 0
  const ask = async (p: string) => {
    sent++
    return p.startsWith('页边·逐章写作') ? JSON.stringify(good) : '{"ok":true}'
  }
  await writeChapter(g, 0, refs, ask, undefined, 1, cache)
  const key = [...rows.keys()][0]
  const oversized = structuredClone(good)
  for (const r of oversized.rounds)
    r.concepts = Array.from({ length: 36 }, () => ({
      name: '\u0007'.repeat(100),
      meaning: '\u0007'.repeat(260),
      kind: 'new',
    }))
  assert.ok(JSON.stringify(oversized).length > chapterPromptLimit)
  for (const bad of [oversized, { ...good, ok: false, source: refs }]) {
    rows.set(key, bad)
    sent = 0
    await writeChapter(g, 0, refs, ask, undefined, 2, cache)
    assert.equal(sent, 2)
    assert.equal(hits(), 0)
  }
})

test('同一批原文乱序中断后只补写未审任务，保持原提纲顺序、分节编号和进度', async () => {
  const g = guide()
  const titles = Array.from({ length: 12 }, (_, i) => '任务' + (i + 1))
  g.chapters[0].plan = { ...outline, budget: 160, topics: [{ title: '主题', rounds: titles }] }
  const { cache, rows, hits } = checkpoint()
  const suspend = Promise.withResolvers<void>()
  let initial = true
  const sent: string[] = []
  const ask = async (p: string) => {
    const { outline, review, first } = writingData(p)
    sent.push((review ? '审' : '写') + first)
    if (initial && first === titles[0]) {
      await suspend.promise
      throw Error('暂停')
    }
    if (review) return '{"ok":true}'
    return JSON.stringify({
      rounds: outline.map(({ title, topic }) => ({
        topic,
        title,
        blocks: [{ text: '成稿' + title, refs: [{ n: 1, quote: '当灯塔的光被浓雾遮住' }] }],
      })),
    })
  }
  const interrupted = assert.rejects(writeChapter(g, 0, refs, ask, undefined, 2, cache), /暂停/)
  await idle()
  suspend.resolve()
  await interrupted
  assert.equal(rows.size, 1)
  initial = false
  sent.length = 0
  const events: GuideStep[] = []
  const result = await writeChapter(g, 0, refs, ask, (e) => events.push(e), 3, cache)
  assert.deepEqual(sent, ['写任务1', '审任务1'])
  assert.equal(hits(), 1)
  progressCounts(events, 2)
  assert.deepEqual(
    result.rounds.map((r) => r.title),
    titles,
  )
  assert.deepEqual(
    result.rounds.map((r) => r.id),
    titles.map((_, i) => 'c1-r' + (i + 1)),
  )
})

test('跨批的单章试读讲法只在本章有效，续写重新统筹，手动改过的讲法保留', async () => {
  const g = guide()
  g.previousSelection = ['c1']
  g.selection = ['c1', 'c2']
  g.preparing = true
  g.styleSource = 'trial'
  const first = g.chapters[0]
  first.rounds = (
    await writeChapter(g, 0, refs, async (p) =>
      p.startsWith('页边·独立审校') ? '{"ok":true}' : JSON.stringify(draft()),
    )
  ).rounds
  assert.equal(first.plan?.approach, undefined)
  const plan = async () => JSON.stringify({ summary: '综合两章', style: '新的讲法', glossary: ['雾港'] })
  assert.equal((await overviewFor(g, plan)).style, '新的讲法')
  g.styleSource = 'custom'
  assert.equal((await overviewFor(g, plan)).style, overview.style)
})
test('并行批次各自保管初稿，另一批不合规导致中止时，重启只需补审待审稿', async () => {
  const parts = [
    passage(
      Array.from({ length: 3000 }, (_, i) => '灯塔' + String(i).padStart(4, '0') + '号迎风亮。').join(''),
    ),
  ]
  const g = guide(parts)
  g.chapters[0].plan = { ...outline, budget: 30000, topics: [{ title: '海面', rounds: ['甲', '乙', '丙'] }] }
  const { cache } = checkpoint()
  const pending = checkpoint()
  cache.drafts = { ...pending.cache, forget: (key) => pending.rows.delete(key) }
  let fail = true
  const calls: string[] = []
  const run = () =>
    writeChapter(
      g,
      0,
      parts,
      async (p, signal) => {
        const { first, review, target } = writingData(p)
        calls.push((review ? '审' : '写') + first)
        if (fail && first === '乙') return 'invalid'
        if (fail && first === '甲') {
          if (!signal?.aborted)
            await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }))
        }
        if (review) return '{"ok":true}'
        const quote = sources(p)[0].text.slice(0, 35)
        return JSON.stringify({
          rounds: [
            {
              topic: '海面',
              title: first,
              blocks: [
                { text: '文'.repeat(3000), refs: [{ n: 1, quote }] },
                { text: '续'.repeat(target - 3000), extra: true, refs: [] },
              ],
            },
          ],
        })
      },
      undefined,
      2,
      cache,
    )
  await assert.rejects(run(), /没有通过核对/)
  assert.deepEqual(calls, ['写甲', '写乙', '写乙'])
  assert.equal(pending.rows.size, 1)
  fail = false
  calls.length = 0
  const result = await run()
  assert.equal(pending.hits(), 1)
  assert.equal(pending.rows.size, 0)
  assert.equal(calls[0], '审甲')
  assert.equal(result.rounds.length, 3)
})
