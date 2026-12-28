import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Guide, GuideCheckpoint, GuideRound } from '../src/core/guide'
import type { Passage } from '../src/core/types'
import {
  writeChapter,
  replayGuideSlices,
  countGuideBatches,
  type GuideSlice,
} from '../src/core/guide-generation'

function example(count = 8, budget = 8000, layout = false) {
  const title = '雾港'
  const text = Array.from(
    { length: 1080 },
    (_, i) => '航标' + String(i).padStart(4, '0') + '号。在清晨的海面，🌊靠岸的渔船。',
  ).join('')
  const start = 8
  const refs: Passage[] = [{ section: 2, start, end: start + text.length, title, text }]
  const source = { id: 'c3', title, chars: text.length, first: 2, last: 2, from: start }
  const topics = [{ title: '归航', rounds: Array.from({ length: count }, (_, i) => '航线 ' + (i + 1)) }]
  const guide: Guide = {
    book: 'c'.repeat(64),
    title: '测试集',
    choice: { provider: 'claude', model: 'test' },
    selection: ['c3'],
    chapters: [
      {
        source,
        plan: {
          summary: '从雾气的变化说起。',
          weight: 3,
          budget,
          topics,
          ...(layout ? { layout: 'stream' as const } : {}),
        },
      },
    ],
    overview: { summary: '追踪声音。', style: '故事线', glossary: ['雾笛'] },
    marks: [],
    turns: [],
    updated: 12,
  }
  return { guide, refs }
}

function checkpoints() {
  const finals = new Map<string, unknown>(),
    drafts = new Map<string, unknown>()
  let reads = 0
  const rows = (rows: Map<string, unknown>) => ({
    get: (key: string) => rows.get(key),
    put(key: string, v: unknown) {
      rows.set(key, structuredClone(v))
    },
    hit() {
      reads++
    },
  })
  const cache: GuideCheckpoint = {
    ...rows(finals),
    drafts: {
      ...rows(drafts),
      forget(key: string) {
        drafts.delete(key)
      },
    },
  }
  return { cache, finals, drafts, hit: () => reads }
}

type Outline = Pick<GuideRound, 'title' | 'topic'>
function requestData(prompt: string) {
  const lines = prompt.split('\n')
  const review = prompt.startsWith('页边·独立审校')
  const data = JSON.parse(lines.at(review ? -3 : -2)!) as { outline: Outline[]; target: number }
  const sources = JSON.parse(lines.at(-1)!).sources as { n: number; text: string }[]
  return { review, ...data, sources }
}

function answer(prompt: string) {
  const { sources, outline, target } = requestData(prompt)
  const n = Math.floor(target / outline.length)
  return JSON.stringify({
    rounds: outline.map((r, i) => ({
      ...r,
      topicIntro: '关于归航。',
      blocks: Array.from({ length: Math.ceil(n / 3000) }, (_, k) => ({
        title: r.title,
        text: '航'.repeat(Math.min(n - k * 3000, 3000)),
        refs: [{ n: 1, quote: sources[0].text.slice(0, 20) }],
      })),
      concepts: [
        { name: '风口', meaning: '入口' + i },
        { name: '风口', meaning: '重复' },
      ],
    })),
  })
}

const ok = '{"ok":true}'
const valid = async (p: string) => (p.startsWith('页边·独立审校') ? ok : answer(p))
const noModel = async () => {
  throw Error('不应再次调用')
}

test('0.24 逐章写作缓存键逐字兼容，离线重放不触发读取计数，复用结果与绝对坐标一致', async () => {
  const { guide, refs } = example()
  const { cache, finals, hit } = checkpoints()
  const original = await writeChapter(guide, 0, refs, valid, undefined, 1, cache)
  const keys = [...finals.keys()].map((k) => createHash('sha256').update(k).digest('hex'))
  assert.deepEqual(keys, [
    '8847591cb709242e2c1599193f88259efcb75addb0fa6be7e96a8fa6093da1b5',
    '14831e53b4fb586b2ca0ab2cd158f28adab91ce86305ed5c869380fae14ff61a',
  ])
  const shifted = refs.map((r) => ({ ...r, start: r.start + 123, end: r.end + 123 }))
  const result = replayGuideSlices(guide, 0, refs, cache)
  assert.equal(hit(), 0)
  assert.equal(result.total, 2)
  assert.equal(result.drafts, 0)
  assert.deepEqual(
    result.slices.map((s) => [s.batch, s.offset, s.rounds.length, s.total]),
    [
      [0, 0, 4, 2],
      [1, 4, 4, 2],
    ],
  )
  assert.deepEqual(
    result.slices.flatMap((s) => s.rounds),
    original.rounds,
  )
  const moved = replayGuideSlices(guide, 0, shifted, cache)
  assert.equal(moved.slices[1].rounds[0].blocks[0].refs[0].start, 123 + refs[0].start)
  const delivered: GuideSlice[] = []
  const resumed = await writeChapter(guide, 0, refs, noModel, undefined, 4, cache, {
    onSlice: (s) => delivered.push(s),
  })
  assert.deepEqual(delivered, result.slices)
  assert.deepEqual(resumed, original)
  assert.equal(hit(), 2)
})

test('跳过无效的已审缓存，草稿只计数，仍可显示后续独立审过的小节', async () => {
  const { guide, refs } = example()
  const { cache, finals, drafts, hit } = checkpoints()
  await writeChapter(guide, 0, refs, valid, undefined, 1, cache)
  const [[key, draft]] = finals
  drafts.set(key, draft)
  finals.set(key, { ok: true })
  const result = replayGuideSlices(guide, 0, refs, cache)
  assert.equal(result.slices.length, 1)
  assert.equal(result.slices[0].batch, 1)
  assert.equal(result.slices[0].rounds[0].id, 'c3-r5')
  assert.equal(result.drafts, 1)
  assert.equal(hit(), 0)
  const calls: string[] = []
  const resumed = await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      calls.push(p.split('\n')[0])
      return ok
    },
    undefined,
    2,
    cache,
    { onSlice() {} },
  )
  assert.equal(resumed.rounds.length, 8)
  assert.deepEqual(calls, ['页边·独立审校'])
  assert.equal(hit(), 2)
  assert.equal(drafts.size, 0)
  guide.overview!.style = '论点式'
  assert.deepEqual(replayGuideSlices(guide, 0, refs, cache), {
    slices: [],
    drafts: 0,
    draftBatches: [],
    total: 2,
  })
})

test('单轮长稿需全部分片通过才可读，断点重建依赖前一片已审内容', async () => {
  const { guide, refs } = example(1, 13000)
  const { cache, finals, drafts } = checkpoints()
  let reviewed = 0
  const delivered: GuideSlice[] = []
  await assert.rejects(
    writeChapter(
      guide,
      0,
      refs,
      async (p) => {
        if (!p.startsWith('页边·独立审校')) return answer(p)
        if (++reviewed === 2) throw Error('网络中断')
        return ok
      },
      undefined,
      3,
      cache,
      { onSlice: (s) => delivered.push(s) },
    ),
    /网络中断/,
  )
  assert.equal(finals.size, 1)
  assert.equal(drafts.size, 1)
  assert.equal(delivered.length, 0)
  assert.deepEqual(replayGuideSlices(guide, 0, refs, cache), {
    slices: [],
    drafts: 1,
    draftBatches: [1],
    total: 3,
  })
  const complete = await writeChapter(guide, 0, refs, valid, undefined, 3, cache, {
    onSlice: (s) => delivered.push(s),
  })
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].batch, 0)
  assert.equal(delivered[0].batches, 3)
  assert.deepEqual(delivered[0].rounds, complete.rounds)
  assert.equal(complete.rounds[0].blocks.length, 6)
  assert.deepEqual(replayGuideSlices(guide, 0, refs, cache).slices, delivered)
})

test('新版首节单独限额、先审先发，保留全部目录、字数和稳定编号', { timeout: 5000 }, async () => {
  const { guide, refs } = example(10, 8200, true)
  const { cache } = checkpoints()
  const gate = Promise.withResolvers<void>(),
    first = Promise.withResolvers<GuideSlice>()
  const targets: number[] = []
  let started = false
  const result = writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      if (p.startsWith('页边·独立审校')) return ok
      const { outline, target } = requestData(p)
      targets.push(target)
      if (outline[0].title === '航线 1') started = true
      else await gate.promise
      return answer(p)
    },
    undefined,
    3,
    cache,
    {
      onSlice(s) {
        first.resolve(s)
      },
    },
  )
  const lead = await first.promise
  gate.resolve()
  const full = await result
  assert(started)
  assert.equal(lead.rounds.length, 1)
  assert.equal(lead.offset, 0)
  assert(targets[0] >= 600 && targets[0] <= 900)
  assert.equal(
    targets.reduce((a, b) => a + b),
    8200,
  )
  assert.deepEqual(
    full.rounds.map((r) => r.id),
    Array.from({ length: 10 }, (_, i) => 'c3-r' + (i + 1)),
  )
  assert.equal(full.rounds.filter((r) => r.topicIntro).length, 1)
  assert.equal(full.rounds[0].concepts.length, 1)
  assert.deepEqual(
    replayGuideSlices(guide, 0, refs, cache).slices.flatMap((s) => s.rounds),
    full.rounds,
  )
})

function compact(p: string, id = 1) {
  const { outline, target } = requestData(p)
  return JSON.stringify({
    rounds: outline.map(() => ({
      blocks: [{ text: '独'.repeat(Math.floor(target / outline.length)), refs: [id] }],
    })),
  })
}

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(provider + ' 支持紧凑编号出处，保留原文与标题，在 UTF-16 坐标原样重建，忽略重复句歧义', async () => {
    const { guide, refs } = example(2, 1000)
    guide.choice = { provider, model: 'fixture' }
    refs[0].text = '第一个晴天。🌊她在码头等。'.repeat(220)
    refs[0].end = refs[0].start + refs[0].text.length
    const { cache, finals } = checkpoints()
    const prompts: string[] = []
    let size = 0
    const result = await writeChapter(
      guide,
      0,
      refs,
      async (p) => {
        prompts.push(p)
        const { review, sources } = requestData(p)
        assert.match(p, /sources.*id/)
        assert(!p.includes('逐字复制'))
        assert.equal(sources.map((s) => s.text).join(''), refs[0].text)
        assert(
          sources.every((r) => r.text.length <= 300 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(r.text)),
        )
        assert(sources.length >= 3)
        size = sources[0].text.length + sources[1].text.length
        return review ? ok : compact(p, 3)
      },
      undefined,
      2,
      cache,
      { onSlice() {} },
    )
    assert.equal(prompts.length, 2)
    assert(finals.has(prompts[0]))
    assert(!JSON.stringify([...finals.values()]).includes('第一个晴天'))
    assert.equal(result.rounds[0].title, '航线 1')
    assert.equal(result.rounds[1].topic, '归航')
    const proof = result.rounds[0].blocks[0].refs[0]
    assert.equal(proof.start, size + refs[0].start)
    assert.equal(proof.text, refs[0].text.slice(proof.start - refs[0].start, proof.end - refs[0].start))
    const shifted = refs.map((r) => ({ ...r, start: r.start + 25, end: r.end + 25 }))
    const replay = replayGuideSlices(guide, 0, shifted, cache)
    assert.equal(replay.slices[0].rounds[0].blocks[0].refs[0].start, proof.start + 25)
    const restored = await writeChapter(guide, 0, refs, noModel, undefined, 2, cache, { onSlice() {} })
    assert.deepEqual(restored, result)
  })
}

test('新版 5% 目录按组携带被压缩的原始标题，缓存也区分合并前的中间小节', async () => {
  const { guide, refs } = example(2, 1000)
  const plan = guide.chapters[0].plan!
  plan.depth = 5
  plan.fullTopics = [{ title: '旧主题', rounds: ['一', '二', '三', '四', '五', '六', '七', '八'] }]
  const { cache } = checkpoints()
  await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      const { review } = requestData(p)
      const details = JSON.parse(p.split('\n').at(review ? -3 : -2)!)
      assert.deepEqual(details.coverage, [
        ['一', '二', '三', '四'],
        ['五', '六', '七', '八'],
      ])
      assert.match(p, /coverage/)
      return review ? ok : compact(p)
    },
    undefined,
    2,
    cache,
    { onSlice() {} },
  )
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 1)
  plan.fullTopics[0].rounds[1] = '改变过的第二节'
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 0)
})

test('旧协议缓存不能冒充紧凑格式跳过审校，越界编号不发布', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache, finals } = checkpoints()
  await writeChapter(guide, 0, refs, valid, undefined, 2, cache)
  const key = [...finals.keys()][0]
  const data = JSON.parse(JSON.stringify(finals.get(key)))
  data.rounds[0].blocks[0].refs = [2]
  finals.set(key, data)
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 0)
  const delivered: GuideSlice[] = []
  await assert.rejects(
    writeChapter(
      guide,
      0,
      refs,
      async (p) => (p.startsWith('页边·逐章写作') ? compact(p, 99999) : ok),
      undefined,
      1,
      cache,
      { onSlice: (s) => delivered.push(s) },
    ),
    /核对|编号/,
  )
  assert.equal(delivered.length, 0)
})

test('独立编辑只提交指定段落和术语补丁，逐项重建原文，缓存持久化干净成稿', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache, finals } = checkpoints()
  let n = 0
  const done = await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      n++
      const { review } = requestData(p)
      if (!review) return compact(p)
      assert.match(p, /patches/)
      return JSON.stringify({
        ok: false,
        patches: [
          { round: 2, block: 1, title: '新标题', text: '换'.repeat(500), refs: [3] },
          { round: 1, concepts: [{ name: '灯塔', meaning: '信标' }], topicIntro: '先看雾。' },
        ],
      })
    },
    undefined,
    1,
    cache,
    { onSlice() {} },
  )
  assert.equal(n, 2)
  assert.equal(done.rounds[0].blocks[0].text, '独'.repeat(500))
  assert.equal(done.rounds[0].topicIntro, '先看雾。')
  assert.equal(done.rounds[0].concepts[0].name, '灯塔')
  assert.equal(done.rounds[1].blocks[0].title, '新标题')
  assert.equal(done.rounds[1].blocks[0].text, '换'.repeat(500))
  assert(done.rounds[1].blocks[0].refs[0].start > refs[0].start + 100)
  assert(!JSON.stringify([...finals.values()]).includes('patches'))
  assert.deepEqual(await writeChapter(guide, 0, refs, noModel, undefined, 3, cache, { onSlice() {} }), done)
})

test('共同拒绝越界、重复、内容空缺、无效引文和矛盾的审校补丁', async () => {
  const { guide, refs } = example(2, 1000)
  const good = { round: 1, block: 1, title: '修改', text: '新'.repeat(500), refs: [3] }
  for (const bad of [
    { ok: false, patches: [] },
    { ok: true, patches: [good] },
    { ok: false, patches: [good, good] },
    { ok: false, patches: [{ ...good, round: 3 }] },
    { ok: false, patches: [{ ...good, block: 2 }] },
    { ok: false, patches: [{ ...good, refs: [99999] }] },
    { ok: false, patches: [{ ...good, refs: [] }] },
    { ok: false, patches: [{ ...good, text: '' }] },
    { ok: false, patches: [{ ...good, title: 'X', source: '不应通过' }] },
    { ok: false, patches: [good], rounds: [] },
  ]) {
    const { cache, finals } = checkpoints()
    const delivered: GuideSlice[] = []
    await assert.rejects(
      writeChapter(
        guide,
        0,
        refs,
        async (p) => (p.startsWith('页边·逐章写作') ? compact(p) : JSON.stringify(bad)),
        undefined,
        1,
        cache,
        { onSlice: (s) => delivered.push(s) },
      ),
      /核对|审校/,
    )
    assert.equal(delivered.length, 0)
    assert.equal(finals.size, 0)
  }
})

test('一处旧引文有误只补本段出处，保留其余文稿，随后仍需独立审校', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache } = checkpoints()
  const stages: string[] = []
  const result = await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      const stage = p.split('\n')[0]
      stages.push(stage)
      if (stage === '页边·逐章写作')
        return JSON.stringify({
          rounds: [
            { blocks: [{ text: '保留'.repeat(250), refs: [1] }] },
            { blocks: [{ text: '待补'.repeat(250), refs: [{ n: 1, quote: '没有对应的原句' }] }] },
          ],
        })
      if (stage === '页边·补引文') {
        assert(!p.includes('保留保留'))
        assert(p.includes('待补待补'))
        return JSON.stringify({ proofs: [{ round: 2, block: 1, refs: [5] }] })
      }
      assert.equal(stage, '页边·独立审校')
      assert(p.includes('保留保留'))
      assert(p.includes('待补待补'))
      return ok
    },
    undefined,
    4,
    cache,
    { onSlice() {} },
  )
  assert.deepEqual(stages, ['页边·逐章写作', '页边·补引文', '页边·独立审校'])
  assert.equal(result.rounds[0].blocks[0].text, '保留'.repeat(250))
  assert.equal(result.rounds[1].blocks[0].text, '待补'.repeat(250))
  assert(result.rounds[1].blocks[0].refs[0].start > refs[0].start)
})

test('多处缺引文合并一次局部核对，部分命中、错位或无依据均拒绝，避免无限重写', async () => {
  const { guide, refs } = example(2, 1000)
  const first = { round: 1, block: 1, refs: [1] },
    second = { round: 2, block: 1, refs: [3] }
  for (const proofs of [
    [first],
    [first, first],
    [first, { ...second, refs: [99999] }],
    [first, { ...second, refs: [] }],
    [first, { ...second, block: 2 }],
  ]) {
    const stages: string[] = []
    const { cache, finals, drafts } = checkpoints()
    await assert.rejects(
      writeChapter(
        guide,
        0,
        refs,
        async (p) => {
          const stage = p.split('\n')[0]
          stages.push(stage)
          if (stage === '页边·逐章写作')
            return JSON.stringify({ rounds: [1, 2].map(() => ({ blocks: [{ text: '稿'.repeat(500) }] })) })
          return JSON.stringify({ proofs })
        },
        undefined,
        4,
        cache,
        { onSlice() {} },
      ),
      /核对|引文/,
    )
    assert.deepEqual(stages, ['页边·逐章写作', '页边·补引文'])
    assert.equal(finals.size + drafts.size, 0)
  }
})

function grouped(p: string) {
  return p.includes('"manuscripts":[')
}
const approvedPair = JSON.stringify({
  reviews: [
    { id: 2, ok: true },
    { id: 1, ok: true },
  ],
})

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(
    provider + ' 同原文两份稿合审，原文只出现一次，单路和多路均能恢复，修改不得串稿',
    { timeout: 4000 },
    async () => {
      for (const limit of [1, 2, 4]) {
        const { guide, refs } = example()
        guide.choice = { provider, model: 'fixture' }
        const { cache, finals, drafts } = checkpoints()
        const delivered: GuideSlice[] = []
        const calls: string[] = []
        let active = 0,
          peak = 0
        const complete = await writeChapter(
          guide,
          0,
          refs,
          async (p) => {
            const stage = p.split('\n')[0]
            calls.push(stage)
            peak = Math.max(peak, ++active)
            await new Promise<void>((r) => setImmediate(r))
            active--
            if (!grouped(p)) return stage === '页边·逐章写作' ? compact(p) : ok
            assert.equal(stage, '页边·独立审校')
            assert.equal(p.split('航标0000号').length, 2)
            assert.equal(p.split('"sources":[').length, 2)
            const data = JSON.parse(p.split('\n').at(-2)!)
            assert.equal(data.manuscripts.length, 2)
            assert.equal(data.manuscripts[0].outline[0].title, '航线 1')
            assert.equal(data.manuscripts[1].outline[0].title, '航线 5')
            return JSON.stringify({
              reviews: [
                { id: 2, ok: false, patches: [{ round: 1, block: 1, text: '后'.repeat(1000), refs: [2] }] },
                { id: 1, ok: true },
              ],
            })
          },
          undefined,
          limit,
          cache,
          { onSlice: (s) => delivered.push(s) },
        )
        assert.deepEqual(calls, ['页边·逐章写作', '页边·逐章写作', '页边·独立审校'])
        assert.equal(peak, Math.min(limit, 2))
        assert.equal(finals.size, 2)
        assert.equal(drafts.size, 0)
        assert.equal(delivered.length, 2)
        assert.equal(complete.rounds[0].blocks[0].text, '独'.repeat(1000))
        assert.equal(complete.rounds[4].blocks[0].text, '后'.repeat(1000))
        assert.deepEqual(
          complete.rounds,
          replayGuideSlices(guide, 0, refs, cache).slices.flatMap((s) => s.rounds),
        )
      }
    },
  )
}

test('合审回复中的单稿失效，仅单独重审这一份，已通过的稿件即时发布', async () => {
  const { guide, refs } = example()
  const { cache, finals, drafts } = checkpoints()
  const delivered: GuideSlice[] = []
  const calls: string[] = []
  const complete = await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      if (p.startsWith('页边·逐章写作')) return compact(p)
      if (grouped(p)) {
        calls.push('合审')
        return JSON.stringify({
          reviews: [
            { id: 1, ok: true },
            { id: 2, ok: false, patches: [{ round: 1, block: 999, text: '文', refs: [3] }] },
          ],
        })
      }
      const { outline } = requestData(p)
      calls.push('单审' + outline[0].title)
      assert.equal(delivered[0].batch, 0)
      assert.equal(finals.size, 1)
      assert.equal(drafts.size, 1)
      return ok
    },
    undefined,
    2,
    cache,
    { onSlice: (s) => delivered.push(s) },
  )
  assert.deepEqual(calls, ['合审', '单审航线 5'])
  assert.equal(complete.rounds.length, 8)
})

test('合审结构异常单审兜底，授权、网络异常不重试且两份初稿均可续审', async () => {
  for (const bad of ['online', 'invalid', 'duplicate', 'off']) {
    const { guide, refs } = example()
    const { cache, finals, drafts } = checkpoints()
    const calls: string[] = []
    const run = () =>
      writeChapter(
        guide,
        0,
        refs,
        async (p) => {
          if (p.startsWith('页边·逐章写作')) return compact(p)
          if (grouped(p)) {
            calls.push('合审')
            if (bad === 'online') return ok
            if (bad === 'invalid') return 'invalid'
            if (bad === 'duplicate')
              return JSON.stringify({
                reviews: [
                  { id: 1, ok: true },
                  { id: 1, ok: true },
                ],
              })
            throw Error('限流')
          }
          const { outline } = requestData(p)
          calls.push('单审' + outline[0].title)
          return ok
        },
        undefined,
        2,
        cache,
        { onSlice() {} },
      )
    if (bad === 'off') {
      await assert.rejects(run(), /限流/)
      assert.deepEqual(calls, ['合审'])
      assert.equal(drafts.size, 2)
      assert.equal(finals.size, 0)
      const result = await writeChapter(
        guide,
        0,
        refs,
        async (p) => {
          assert(grouped(p))
          return approvedPair
        },
        undefined,
        1,
        cache,
        { onSlice() {} },
      )
      assert.equal(result.rounds.length, 8)
    } else {
      await run()
      assert.deepEqual(calls, ['合审', '单审航线 1', '单审航线 5'])
    }
    assert.equal(finals.size, 2)
    assert.equal(drafts.size, 0)
  }
})

test('首节和当前阅读章节不能被并行写作慢任务拦住', { timeout: 4000 }, async () => {
  const { guide, refs } = example()
  const { cache } = checkpoints()
  const gate = Promise.withResolvers<void>()
  const order: string[] = []
  const result = writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      assert(!grouped(p))
      const { review, outline } = requestData(p)
      const first = outline[0].title
      order.push((review ? '审' : '写') + first)
      if (first === '航线 5') await gate.promise
      return review ? ok : compact(p)
    },
    undefined,
    2,
    cache,
    {
      isPriority: () => true,
      onSlice(s) {
        if (s.offset === 0) gate.resolve()
      },
    },
  )
  assert.equal((await result).rounds.length, 8)
  assert.deepEqual(order, ['写航线 1', '写航线 5', '审航线 1', '审航线 5'])
})

test('异常批次不阻止后面独立小节写审，恢复时只补缺失批次，严禁拼错小节', async () => {
  const { guide, refs } = example(12, 18000)
  const { cache, finals } = checkpoints()
  const seen: GuideSlice[] = []
  let invalid = true
  const starts: string[] = []
  const run = () =>
    writeChapter(
      guide,
      0,
      refs,
      async (p) => {
        if (grouped(p)) return approvedPair
        const { review, outline } = requestData(p)
        if (review) return ok
        const first = outline[0].title
        starts.push(first)
        if (invalid && first === '航线 5') return 'invalid'
        return compact(p)
      },
      undefined,
      1,
      cache,
      { onSlice: (s) => seen.push(s) },
    )
  await assert.rejects(run(), /第 ?2 ?批.*核对/)
  assert.deepEqual(starts, ['航线 1', '航线 5', '航线 5', '航线 9'])
  assert.equal(finals.size, 2)
  assert.deepEqual(
    seen.map((s) => s.offset),
    [0, 8],
  )
  assert.deepEqual(replayGuideSlices(guide, 0, refs, cache).slices, seen)
  invalid = false
  starts.length = 0
  const result = await run()
  assert.deepEqual(starts, ['航线 5'])
  assert.equal(result.rounds.length, 12)
  assert.deepEqual(
    result.rounds.map((r) => r.id),
    Array.from({ length: 12 }, (_, i) => 'c3-r' + (i + 1)),
  )
})

function stamped() {
  const f = checkpoints()
  f.cache.stamp = (text: string) => createHash('sha256').update(text).digest('hex')
  return f
}
function persist(guide: Guide, slices: GuideSlice[]) {
  guide.chapters[0].partial = {
    rounds: structuredClone(slices.flatMap((s) => s.rounds)),
    total: slices[0].total,
    done: slices.reduce((n, s) => n + (s.batches ?? 1), 0),
    receipts: Object.fromEntries(slices.map((s) => [String(s.batch), s.receipt!])),
  }
}
test('0.24 旧检查点迁为持久收据，清空临时缓存后直接恢复连续已审稿，允许新旧概念标签按阅读顺序切换', async () => {
  const { guide, refs } = example()
  const { cache, finals, drafts, hit } = stamped()
  const original = await writeChapter(guide, 0, refs, valid, undefined, 1, cache)
  const { slices } = replayGuideSlices(guide, 0, refs, cache)
  assert(slices.every((s) => /^v1\.\d+\.[0-9a-f]{64}$/u.test(s.receipt ?? '')))
  persist(guide, slices)
  finals.clear()
  drafts.clear()
  const lines = guide.chapters[0].partial!.rounds
  lines[0].concepts[0].kind = 'known'
  if (lines[1].topicIntro === undefined) delete lines[1].topicIntro
  const saved = JSON.parse(JSON.stringify(guide)) as Guide
  const reply = replayGuideSlices(saved, 0, refs, cache)
  assert.equal(hit(), 0)
  assert.equal(reply.slices.length, 2)
  const found: GuideSlice[] = []
  const recovered = await writeChapter(saved, 0, refs, noModel, undefined, 4, cache, {
    onSlice: (s) => found.push(s),
  })
  assert.equal(hit(), 2)
  assert.deepEqual(found, reply.slices)
  assert.deepEqual(recovered.rounds, saved.chapters[0].partial!.rounds)
  assert.deepEqual(recovered.rounds[0].blocks, original.rounds[0].blocks)
})

test('收据覆盖校稿、原文、锚点与方案，改动单个字段时拒绝错误复用', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache, finals } = stamped()
  const slices: GuideSlice[] = []
  await writeChapter(guide, 0, refs, valid, undefined, 2, cache, { onSlice: (s) => slices.push(s) })
  assert(slices[0].receipt)
  persist(guide, slices)
  finals.clear()
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 1)
  const changes: ((g: Guide, r: GuideRound) => void)[] = [
    (g) => {
      g.overview!.style = '新风格'
    },
    (g) => {
      g.chapters[0].plan!.budget++
    },
    (g) => {
      g.chapters[0].plan!.summary = '变化'
    },
    (g) => {
      g.chapters[0].plan!.topics[0].rounds[1] = '改变小节'
    },
    (g) => {
      g.choice.model = 'other'
    },
    (g) => {
      g.book = 'a'.repeat(64)
    },
    (g) => {
      g.chapters[0].partial!.receipts!['0'] = 'v1.0.' + 'a'.repeat(64)
    },
    (_, r) => {
      r.title = '改变题目'
    },
    (_, r) => {
      r.topicIntro = '改变引言'
    },
    (_, r) => {
      r.concepts[0].kind = 'extra'
    },
    (_, r) => {
      r.concepts[0].meaning = '改变释义'
    },
    (_, r) => {
      r.blocks[0].text = '改'.repeat(500)
    },
    (_, r) => {
      r.blocks[0].title = '显式改变'
    },
    (_, r) => {
      r.blocks[0].extra = true
    },
    (_, r) => {
      r.blocks[0].refs[0].text = '篡改原文'
    },
    (_, r) => {
      r.blocks[0].refs[0].start++
    },
    (_, r) => {
      r.blocks[0].refs[0].section++
    },
  ]
  for (const change of changes) {
    const g = structuredClone(guide)
    change(g, g.chapters[0].partial!.rounds[0])
    assert.equal(replayGuideSlices(g, 0, refs, cache).slices.length, 0, String(change))
  }
  const edited = structuredClone(refs)
  edited[0].text = edited[0].text.slice(0, -1) + '？'
  assert.equal(replayGuideSlices(guide, 0, edited, cache).slices.length, 0)
  const shifted = refs.map((r) => ({ ...r, start: r.start + 3, end: r.end + 3 }))
  assert.equal(replayGuideSlices(guide, 0, shifted, cache).slices.length, 0)
})

test('同一小节拆为三个分片，收据复现完整的承接关系与计数，错分块数不可误用', async () => {
  const { guide, refs } = example(1, 13000)
  const { cache, finals, hit } = stamped()
  const slices: GuideSlice[] = []
  const original = await writeChapter(guide, 0, refs, valid, undefined, 1, cache, {
    onSlice: (s) => slices.push(s),
  })
  assert.match(slices[0].receipt ?? '', /^v1\.2,2,2\.[0-9a-f]{64}$/)
  persist(guide, slices)
  finals.clear()
  const recovered = replayGuideSlices(guide, 0, refs, cache)
  assert.deepEqual(recovered.slices, slices)
  assert.equal(hit(), 0)
  const done = await writeChapter(guide, 0, refs, noModel, undefined, 2, cache, { onSlice() {} })
  assert.deepEqual(done, original)
  assert.equal(hit(), 3)
  const receipts = guide.chapters[0].partial!.receipts!
  receipts['0'] = receipts['0'].replace('2,2,2', '1,2,3')
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 0)
})

test('收据只用于一致性检查，独立校验已存内容的来源、文字范围和必要出处', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache, finals } = stamped()
  cache.stamp = () => 'a'.repeat(64)
  const slices: GuideSlice[] = []
  await writeChapter(guide, 0, refs, valid, undefined, 1, cache, { onSlice: (s) => slices.push(s) })
  persist(guide, slices)
  finals.clear()
  assert.equal(replayGuideSlices(guide, 0, refs, cache).slices.length, 1)
  const changes: ((r: GuideRound) => void)[] = [
    (r) => {
      r.blocks[0].refs[0].section++
    },
    (r) => {
      r.blocks[0].refs[0].text = '有篡改'
    },
    (r) => {
      r.blocks[0].refs[0].start++
    },
    (r) => {
      r.blocks[0].refs = []
    },
    (r) => {
      r.blocks[0].extra = true
    },
    (r) => {
      r.blocks[0].text = ''
    },
    (r) => {
      r.blocks[0].text = '字'.repeat(3000)
    },
    (r) => {
      r.blocks[0].refs[0].note = '私人笔记'
    },
    (r) => {
      r.id = '另一节'
    },
  ]
  for (const change of changes) {
    const cloned = structuredClone(guide)
    change(cloned.chapters[0].partial!.rounds[0])
    assert.equal(replayGuideSlices(cloned, 0, refs, cache).slices.length, 0, String(change))
  }
})

test('无缓存快速计数与离线回放、首节分离、多步骤分片以及旧版分批保持一致', () => {
  for (const layout of [true, false]) {
    for (const [count, budget] of [
      [1, 13000],
      [10, 8200],
      [2, 1000],
      [72, 4400],
    ]) {
      const { guide, refs } = example(count, budget, layout)
      const { cache } = checkpoints()
      assert.equal(countGuideBatches(guide, 0, refs), replayGuideSlices(guide, 0, refs, cache).total)
    }
  }
})
test('同一原文组内多批大纲和近期标题完全相同，严禁跨批错误复用', async () => {
  const { guide, refs } = example(50, 5000)
  guide.chapters[0].plan!.topics[0].rounds.fill('重复小节')
  const { cache, finals } = checkpoints()
  const replies: string[] = []
  const done = await writeChapter(
    guide,
    0,
    refs,
    async (p) => {
      if (grouped(p)) return approvedPair
      if (p.startsWith('页边·独立审校')) return ok
      replies.push(p)
      const draft = JSON.parse(compact(p))
      draft.rounds[0].blocks[0].text = '批次' + replies.length + '稿'.repeat(97)
      return JSON.stringify(draft)
    },
    undefined,
    1,
    cache,
    { onSlice() {} },
  )
  assert.equal(replies.length, 5)
  assert.equal(new Set(replies).size, 5)
  assert.equal(finals.size, 5)
  assert.deepEqual(
    done.rounds,
    replayGuideSlices(guide, 0, refs, cache).slices.flatMap((s) => s.rounds),
  )
})

for (const combined of [true, false]) {
  test((combined ? '合审' : '单审') + ' 修订本身引文有误，只复核该段，其他审定内容无须重新提交', async () => {
    const { guide, refs } = combined ? example() : example(2, 1000)
    const { cache, finals } = checkpoints()
    const stages: string[] = []
    const size = combined ? 1000 : 500
    const revision = { ok: false, patches: [{ round: 1, block: 1, text: '审'.repeat(size), refs: [99999] }] }
    const result = await writeChapter(
      guide,
      0,
      refs,
      async (p) => {
        const stage = p.split('\n')[0]
        stages.push(stage)
        if (stage === '页边·逐章写作') return compact(p)
        if (stage === '页边·补引文') {
          assert(!p.includes('独独独'))
          assert(p.includes('审审审'))
          if (combined) assert.equal(finals.size, 1)
          return JSON.stringify({ proofs: [{ round: 1, block: 1, refs: [6] }] })
        }
        assert.equal(stage, '页边·独立审校')
        return JSON.stringify(
          combined
            ? {
                reviews: [
                  { id: 2, ...revision },
                  { id: 1, ok: true },
                ],
              }
            : revision,
        )
      },
      undefined,
      2,
      cache,
      { onSlice() {} },
    )
    assert.equal(stages.filter((s) => s === '页边·独立审校').length, 1)
    assert.equal(stages.at(-1), '页边·补引文')
    const block = result.rounds[combined ? 4 : 0].blocks[0]
    assert.equal(block.text, '审'.repeat(size))
    assert(block.refs[0].start > 500)
  })
}

test('即使修订引文二次复核成功，偏离篇幅的修订仍不发布', async () => {
  const { guide, refs } = example(2, 1000)
  const { cache, finals } = checkpoints()
  const stages: string[] = []
  await assert.rejects(
    writeChapter(
      guide,
      0,
      refs,
      async (p) => {
        const stage = p.split('\n')[0]
        stages.push(stage)
        if (stage === '页边·逐章写作') return compact(p)
        if (stage === '页边·补引文') return JSON.stringify({ proofs: [{ round: 1, block: 1, refs: [3] }] })
        return JSON.stringify({
          ok: false,
          patches: [{ round: 1, block: 1, text: '稿'.repeat(3500), refs: [99999] }],
        })
      },
      undefined,
      2,
      cache,
      { onSlice() {} },
    ),
    /篇幅/,
  )
  assert.equal(finals.size, 0)
  assert.deepEqual(stages, ['页边·逐章写作', '页边·独立审校', '页边·补引文'])
})
