import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises'
import { FixtureFolders } from './fixture-folders'
import { GuideService } from '../src/main/guide-service'
import { Library } from '../src/main/library'
import { GuideDeepSeek } from '../src/main/guide-deepseek'
import type { GuideActivity, GuideChoice } from '../src/core/guide'
import type { AgentRequest, AgentEvent } from '../src/core/types'

type Provider = GuideChoice['provider']
const providers: Provider[] = ['claude', 'codex', 'deepseek']
function gate() {
  let open!: () => void
  const promise = new Promise<void>((r) => {
    open = r
  })
  return { open, promise }
}
async function fixture(t: TestContext, provider: Provider, counts: number[]) {
  const dirs = new FixtureFolders()
  const root = dirs.make('guide-parallel-')
  const db = new Library(join(root, 'data'))
  t.after(() => {
    api.shutdown()
    hold?.open()
    db.close()
    dirs.clean()
  })
  const file = join(root, '潮声.txt')
  const entries = counts.map((length, section) => ({
    title: '章' + (section + 1),
    text: Array.from(
      { length: Math.ceil(length / 13) },
      (_, n) => '编号' + section + '第' + String(n).padStart(6, '0') + '处海浪卷过堤岸。',
    )
      .join('')
      .slice(0, length),
    section,
  }))
  writeFileSync(file, entries.map((e) => e.text).join('\n\n'))
  const { id } = await db.ingest(file)
  db.change(id, { count: entries.length, indexed: entries.length })
  db.index(id, entries)
  const sources = entries.map((e) => ({
    id: 'c' + (e.section + 1),
    title: e.title,
    first: e.section,
    last: e.section,
    from: 0,
    chars: e.text.length,
  }))
  const choice: GuideChoice =
    provider === 'deepseek' ? { provider, model: 'deepseek/testing' } : { provider, model: 'testing' }
  const started: string[] = [],
    signals: AbortSignal[] = [],
    live: GuideActivity[] = []
  const published: number[] = []
  let fullUpdates = 0,
    ongoing = 0,
    peak = 0,
    hold: ReturnType<typeof gate> | undefined,
    offline = false,
    answers = 0
  const controlled = new Map<string, AbortController>()
  async function simulate(prompt: string, signal: AbortSignal) {
    const [stage] = prompt.split('\n', 1)
    if (stage.startsWith('页边·阅读问答')) {
      answers++
      return '海浪。'
    }
    const lines = prompt.split('\n')
    const h = lines.find((r) => r.startsWith('{"book"') && r.includes('"part"'))
    const { order, part } = h ? JSON.parse(h) : { order: 0, part: 0 }
    started.push([stage, order, part].join('/'))
    signals.push(signal)
    peak = Math.max(peak, ++ongoing)
    try {
      if (hold)
        await Promise.race([
          hold.promise,
          new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true })),
        ])
      if (signal.aborted) throw Error('已取消')
      if (offline) throw Error('离线')
      await wait((5 - (part % 5)) * 2)
      if (stage === '页边·拆书分析')
        return JSON.stringify({
          summary: '第' + part + '批',
          weight: 3,
          topics: [{ title: '海浪', rounds: ['批次' + part] }],
        })
      if (stage === '页边·全书统筹') return JSON.stringify({ summary: '海岸', style: '故事线', glossary: [] })
      if (stage === '页边·独立审校') return '{"ok":true}'
      assert.equal(stage, '页边·逐章写作')
      const source = JSON.parse(lines.at(-1)!).sources[0]
      const { target } = JSON.parse(lines.at(-2)!)
      return JSON.stringify({
        rounds: [
          {
            topic: '海浪',
            title: '批次' + part,
            blocks: [
              {
                title: '编号' + part,
                text: '浪'.repeat(target),
                refs: [{ n: 1, quote: source.text.slice(0, 40) }],
              },
            ],
          },
        ],
      })
    } finally {
      ongoing--
    }
  }
  const runner = {
    async run(req: AgentRequest, notify: (e: AgentEvent) => void) {
      assert(req.prompt.startsWith('页边·阅读问答'), '生成不能挤占普通问答')
      notify({ id: req.id, replace: await simulate(req.prompt, new AbortController().signal), done: true })
    },
    async runGuide(req: AgentRequest, notify: (e: AgentEvent) => void) {
      assert.equal(req.provider, provider)
      assert(req.longSelection)
      assert(!req.prompt.startsWith('页边·阅读问答'))
      const controller = new AbortController()
      controlled.set(req.id, controller)
      try {
        notify({ id: req.id, replace: await simulate(req.prompt, controller.signal), done: true })
      } finally {
        controlled.delete(req.id)
      }
    },
    cancel() {},
    cancelGuide(key: string) {
      controlled.get(key)?.abort()
    },
  }
  const deep = new GuideDeepSeek({
    timeoutMs: 3000,
    readConfig: () => 'DEFAULT_MODEL=deepseek/testing\nOPENROUTER_API_KEY=fixture-parallel-test',
    fetch: async (_url, options) => {
      assert.equal(provider, 'deepseek')
      const data = JSON.parse(options!.body as string)
      const content = await simulate(data.messages[0].content, options!.signal!)
      return Response.json({
        model: choice.model,
        choices: [{ finish_reason: 'stop', message: { content } }],
      })
    },
  })
  const api = new GuideService(
    db,
    runner,
    {
      async syncGuide(_g, action) {
        if (typeof action === 'number') published.push(action)
      },
    },
    (book: string, activity?: GuideActivity) => {
      assert.equal(book, id)
      if (activity) live.push(activity)
      else fullUpdates++
    },
    deep,
  )
  const analyze = (concurrency?: number, selection?: string[]) =>
    api.command(id, { type: 'analyze', choice, sources, selection, concurrency })
  const write = (concurrency?: number, only?: string) =>
    api.command(id, {
      type: 'write',
      choice,
      weights: sources.map(() => 3),
      style: '故事线',
      total: 2600 * sources.length,
      only,
      concurrency,
    })
  const reset = () => {
    assert.equal(ongoing, 0)
    peak = 0
    started.length = 0
    live.length = 0
    signals.length = 0
    published.length = 0
    fullUpdates = 0
  }
  return {
    api,
    id,
    db,
    choice,
    signals,
    analyze,
    write,
    started,
    live,
    published,
    reset,
    peak: () => peak,
    ongoing: () => ongoing,
    answers: () => answers,
    fullUpdates: () => fullUpdates,
    pauseRequests: () => {
      hold = gate()
    },
    release: () => {
      hold?.open()
      hold = undefined
    },
    offline: () => {
      offline = true
    },
  }
}

for (const provider of providers) {
  test(provider + ' 单独长章使用自动并发，写与审重叠，按原书顺序组装，进度不夹带书稿', async (t) => {
    const f = await fixture(t, provider, [172000])
    const limit = provider === 'deepseek' ? 4 : 3
    const result = await f.analyze()
    assert(!result.message, result.message)
    assert.equal(f.peak(), limit)
    const topics = result.guide!.chapters[0].plan!.topics
    assert(topics.length >= 4)
    assert.equal(f.started.length, topics.length + 1)
    assert.deepEqual(
      topics.map((x) => x.title),
      topics.map(() => '海浪'),
    )
    assert.deepEqual(
      topics.map((x) => x.part),
      topics.map((_, i) => i),
    )
    assert.equal(
      f.live.some((e) => e.progress?.running === limit),
      true,
    )
    assert(!JSON.stringify(f.live).includes('海浪'))
    assert(f.fullUpdates() < topics.length + 2)
    f.reset()
    const done = await f.write()
    assert(!done.message, done.message)
    assert.equal(f.peak(), limit)
    assert.equal(f.started.length, 2 * topics.length)
    const r = done.guide!.chapters[0].rounds!
    assert.deepEqual(
      r.map((rr) => rr.title),
      topics.map((_, i) => '批次' + (i + 1)),
    )
    assert.deepEqual(
      r.map((rr) => rr.id),
      topics.map((_, i) => 'c1-r' + (i + 1)),
    )
    const starts = r.map((rr) => rr.blocks[0].refs[0].start)
    assert.deepEqual(
      starts,
      [...starts].sort((a, b) => a - b),
    )
    for (let i = 1; i <= r.length; i++)
      assert(f.started.indexOf('页边·逐章写作/1/' + i) < f.started.indexOf('页边·独立审校/1/' + i))
    assert.deepEqual(f.published, [0])
    assert(f.live.every((e) => e.progress && e.progress.limit === limit && e.progress.running! <= limit))
    const steps = f.live.flatMap((e) => e.progress!.steps.map((step) => step.completed ?? 0))
    assert.deepEqual(
      steps,
      steps.slice().sort((a, b) => a - b),
    )
    assert.equal(steps.at(-1), topics.length)
    assert.equal(f.ongoing(), 0)
  })
  test(provider + ' 多个长章共用4个位置，暂停会取消已发送和排队请求，重开可降为单路', async (t) => {
    const f = await fixture(t, provider, [138000, 140000, 141000, 144000, 145000])
    f.pauseRequests()
    const running = f.analyze(4)
    await tick()
    const state = f.api.state(f.id)
    assert.equal(state.progress?.running, 4)
    assert.equal(state.progress?.limit, 4)
    assert.deepEqual(
      f.started.map((s) => s.split('/')[1]),
      ['1', '2', '3', '4'],
    )
    await f.api.command(f.id, { type: 'pause' })
    assert(f.signals.every((s) => s.aborted))
    f.release()
    const result = await running
    assert.match(result.message ?? '', /暂停/)
    assert.equal(f.started.length, 4)
    assert.equal(f.ongoing(), 0)
    assert.equal(result.progress, undefined)
    assert.equal(f.db.guide(f.id)!.concurrency, 4)
    assert(result.guide!.chapters.every((c) => !c.plan && !c.error))
    f.reset()
    const resumed = await f.analyze(1)
    assert(!resumed.message, resumed.message)
    assert.equal(f.peak(), 1)
    assert.equal(f.db.guide(f.id)!.concurrency, 1)
    f.reset()
    const done = await f.write(4)
    assert(!done.message, done.message)
    assert.equal(f.peak(), 4)
    assert.equal(done.guide!.chapters.filter((c) => c.rounds).length, 5)
    assert.deepEqual(f.published.sort(), [0, 1, 2, 3, 4])
  })
}

test('并发上限可手动保存、切回自动，已完成章节在添加章节和后台并行追问后仍一致', async (t) => {
  const f = await fixture(t, 'codex', [172000, 172000, 172000])
  await f.analyze(2)
  assert.equal(f.peak(), 2)
  const save = await f.api.command(f.id, {
    type: 'savePlan',
    choice: f.choice,
    concurrency: 1,
    weights: [3, 3, 3],
    total: 7800,
    style: '故事线',
  })
  assert.equal(save.guide!.concurrency, 1)
  f.reset()
  const first = await f.write(undefined, 'c1')
  assert(!first.message, first.message)
  assert.equal(f.peak(), 1)
  const original = first.guide!.chapters[0]
  const r = original.rounds![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:1',
    text: r.blocks[0].text,
    title: r.title,
    refs: r.blocks[0].refs,
  }
  f.reset()
  f.pauseRequests()
  const pending = f.write(0)
  await tick()
  assert.equal(f.api.state(f.id).progress?.limit, 3)
  assert.equal(f.peak(), 3)
  await f.api.command(f.id, { type: 'ask', focus, choice: f.choice, question: '什么？' })
  await f.api.command(f.id, { type: 'mark', focus })
  assert.equal(f.answers(), 1)
  f.release()
  const done = await pending
  assert(!done.message, done.message)
  assert.equal(done.guide!.marks.length, 1)
  assert.equal(done.guide!.turns[0].answer, '海浪。')
  assert.deepEqual(done.guide!.chapters[0], original)
  assert.equal(done.guide!.concurrency, 0)
  f.reset()
  const rewrite = await f.api.command(f.id, {
    type: 'rewrite',
    choice: f.choice,
    concurrency: 4,
    index: 1,
    budget: 2500,
  })
  assert(!rewrite.message, rewrite.message)
  assert.equal(f.peak(), 4)
  assert.equal(rewrite.guide!.chapters[1].plan!.budget, 2500)
  assert.equal(rewrite.guide!.marks.length, 1)
  assert.equal(rewrite.guide!.turns.length, 1)
})
test('服务异常停止派发排队中的批次和后续章，不会破坏原有分析', async (t) => {
  const f = await fixture(t, 'claude', [140000, 140000, 140000, 140000])
  const previous = await f.analyze(2, ['c1'])
  assert(!previous.message, previous.message)
  f.reset()
  f.offline()
  const done = await f.analyze(2, ['c1', 'c2', 'c3', 'c4'])
  assert.match(done.message ?? '', /离线/)
  assert.deepEqual(done.guide!.chapters[0], previous.guide!.chapters[0])
  assert(!done.guide!.chapters[3].error)
  assert.deepEqual(f.started, ['页边·拆书分析/2/1', '页边·拆书分析/3/1'])
  assert.equal(f.ongoing(), 0)
})
