import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import type { Guide, GuideChoice } from '../src/core/guide'
import type { Passage } from '../src/core/types'
import { writeChapter } from '../src/core/guide-generation'

const groupCount = 12
const pieces = 14 * groupCount
const sentence = '潮声在第三次测量后减弱，水位和流速分别记录，观察者仍须检查此前的风向，'
const perPiece = 3088
const total = perPiece * pieces
const budget = Math.round(total / 5)
const concurrency = 3

function setup(provider: GuideChoice['provider'], lead: boolean) {
  const refs: Passage[] = Array.from({ length: pieces }, (_, i) => {
    const start = i * perPiece
    const anchor = (
      '试验第' +
      String(i).padStart(3, '0') +
      '组，核对测站潮汐差与风向的共同变化，逐次记录风速、风向及水深，不能据此推断单一因果'
    )
      .slice(0, 48)
      .padEnd(48, '。')
    const text = sentence.repeat(120).slice(0, 3040) + anchor
    assert.equal(text.length, perPiece)
    return { title: '观察表', section: 0, text, start, end: start + perPiece }
  })
  const topics = Array.from({ length: groupCount }, (_, part) => ({
    title: '第' + (part + 1) + '组观测结果的适用范围',
    part,
    rounds: Array.from({ length: 12 }, (_, i) => '如何判断第' + (i + 1) + '个条件对水位的影响？'),
  }))
  const guide: Guide = {
    title: '潮汐试验手册（合成测试材料）',
    book: 'd'.repeat(64),
    choice: { provider, model: 'fixture' },
    chapters: [
      {
        source: { id: 'c1', title: '观察表', chars: total, first: 0, last: 0, from: 0 },
        plan: {
          budget,
          weight: 3,
          topics,
          summary: '测站结果与因果关系',
          ...(lead ? { layout: 'stream' as const } : {}),
        },
      },
    ],
    overview: { summary: '数据能说明什么？', style: '阶梯式', glossary: ['潮差'] },
    updated: 1,
    marks: [],
    turns: [],
  }
  return { refs, guide }
}

type Row = { id?: number; n: number; text: string }
function simulateWriter(
  data: { target: number; outline: { title: string; topic: string }[] },
  sources: Row[],
  stream: boolean,
) {
  return JSON.stringify({
    rounds: data.outline.map((r, ri) => {
      const length =
        Math.floor(data.target / data.outline.length) + Number(ri < data.target % data.outline.length)
      return {
        ...(stream ? {} : r),
        blocks: Array.from({ length: 5 }, (_, bi) => {
          const size = Math.floor(length / 5) + Number(bi < length % 5)
          const refs = [0, 1].map((offset) => {
            const n = ((ri + bi + offset) % 14) + 1
            const piece = sources.find((x) => x.n === n && (!stream || x.text.length === 48))!
            return stream ? piece.id : { n, quote: piece.text.slice(-48) }
          })
          return { title: '复核第' + (bi + 1) + '次观测', text: sentence.repeat(8).slice(0, size), refs }
        }),
        concepts: [{ name: '测站', meaning: '统一工具和口径记录观测值的地点', kind: 'new' }],
      }
    }),
  })
}

type Configuration = 'legacy' | 'paired' | 'lead'
type Timing = 'flat' | 'weighted'
// Each test advances a virtual clock. Flat means 1 s per request; the
// illustrative weighted model charges 1 s + input/3000 + output/80. Neither
// figure represents measured model latency, tokens or monetary cost.
async function simulate(
  provider: GuideChoice['provider'],
  config: Configuration,
  timing: Timing,
  changes = false,
) {
  const stream = config !== 'legacy'
  const { guide, refs } = setup(provider, config === 'lead')
  const pending: { time: number; finish: () => void }[] = []
  const metrics = {
    config,
    writes: 0,
    reviews: 0,
    pairs: 0,
    original: 0,
    input: 0,
    writerOutput: 0,
    editorOutput: 0,
    peak: 0,
    first: 0,
    elapsed: 0,
  }
  let now = 0
  const ask = async (prompt: string) => {
    const lines = prompt.split('\n')
    const materials: Row[] = JSON.parse(lines.at(-1)!).sources
    const data = JSON.parse(lines.at(-2)!)
    metrics.original += materials.reduce((s, a) => s + a.text.length, 0)
    metrics.input += prompt.length
    let reply: string
    if (prompt.startsWith('页边·逐章写作')) {
      metrics.writes++
      reply = simulateWriter(data, materials, stream)
      metrics.writerOutput += reply.length
    } else {
      assert(prompt.startsWith('页边·独立审校'))
      metrics.reviews++
      const verdict = (draft: { rounds: { blocks: { text: string; refs: unknown[] }[] }[] }) => {
        if (!changes) return { ok: true }
        const first = draft.rounds[0].blocks[0]
        first.text = '海' + first.text.slice(1)
        return stream
          ? { ok: false, patches: [{ round: 1, block: 1, text: first.text, refs: first.refs }] }
          : { ok: false, ...draft }
      }
      if (data.manuscripts) {
        metrics.pairs++
        reply = JSON.stringify({
          reviews: data.manuscripts.map((m: { id: number; draft: Parameters<typeof verdict>[0] }) => ({
            id: m.id,
            ...verdict(m.draft),
          })),
        })
      } else reply = JSON.stringify(verdict(data.draft))
      metrics.editorOutput += reply.length
    }
    const seconds = timing === 'weighted' ? 1 + prompt.length / 3000 + reply.length / 80 : 1
    return new Promise<string>((resolve) => {
      pending.push({ time: now + seconds, finish: () => resolve(reply) })
      metrics.peak = Math.max(metrics.peak, pending.length)
    })
  }
  const promise = writeChapter(
    guide,
    0,
    refs,
    ask,
    undefined,
    concurrency,
    undefined,
    stream
      ? {
          onSlice(s) {
            if (!s.offset) metrics.first = now
          },
        }
      : undefined,
  )
  let settled = false
  void promise.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )
  while (!settled) {
    await tick()
    if (settled) break
    const next = pending.sort((a, b) => a.time - b.time).shift()
    assert(next, 'no requests remain but the chapter did not settle')
    now = next.time
    next.finish()
  }
  const result = await promise
  assert.equal(pending.length, 0)
  assert.equal(result.rounds.length, 12 * groupCount)
  assert.equal(
    result.rounds.flatMap((r) => r.blocks).reduce((n, b) => n + b.text.length, 0),
    budget,
  )
  assert.equal(metrics.peak, concurrency)
  metrics.elapsed = now
  if (!stream) metrics.first = now
  return { result, metrics }
}

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(provider + ' 同原文、同正文、同位置、三路并行，合审减少重复读取且首节不等待整章', async () => {
    for (const [timing, changes] of [
      ['flat', false],
      ['weighted', false],
      ['weighted', true],
    ] as const) {
      const old = await simulate(provider, 'legacy', timing, changes)
      const pair = await simulate(provider, 'paired', timing, changes)
      const lead = await simulate(provider, 'lead', timing, changes)
      if (process.env.YEBIAN_ENGINE_BENCH)
        console.log(
          JSON.stringify({
            provider,
            timing,
            changes,
            total,
            budget,
            metrics: [old.metrics, pair.metrics, lead.metrics],
          }),
        )
      assert.deepEqual(pair.result, old.result)
      assert.equal(old.metrics.writes, 24)
      assert.equal(pair.metrics.writes, old.metrics.writes)
      assert.equal(pair.metrics.pairs, 12)
      assert.equal(pair.metrics.reviews, old.metrics.reviews / 2)
      assert.equal(old.metrics.original, total * 4)
      assert.equal(pair.metrics.original, total * 3)
      assert(pair.metrics.writerOutput < old.metrics.writerOutput)
      if (changes) assert(pair.metrics.editorOutput < old.metrics.editorOutput)
      assert(lead.metrics.first < old.metrics.first)
      assert(pair.metrics.elapsed < old.metrics.elapsed)
      assert(lead.metrics.elapsed < old.metrics.elapsed)
    }
  })
}
