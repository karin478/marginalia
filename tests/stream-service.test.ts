import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import { FixtureFolders } from './fixture-folders'
import { GuideService } from '../src/main/guide-service'
import { GuideBatchCache } from '../src/main/guide-batch-cache'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import { readableRounds, type Guide, type GuideChoice, type GuideActivity } from '../src/core/guide'
import { writeChapter } from '../src/core/guide-generation'
import { guidePassages } from '../src/core/guide-source'
import type { AgentRequest, AgentEvent } from '../src/core/types'

type Send = (prompt: string, id: string) => Promise<string>
async function fixture(t: TestContext, n = 1, provider: GuideChoice['provider'] = 'claude', short = false) {
  const fx = new FixtureFolders()
  const root = fx.make('yebian-stream-')
  const db = new Library(join(root, 'library'))
  const text = Array.from(
    { length: 9000 },
    (_, i) => '第' + String(i).padStart(6, '0') + '处白浪靠近岸边，远处是雾中的码头。',
  )
    .join('')
    .slice(0, short ? 12000 : 142000)
  const rows = Array.from({ length: n }, (_, i) => ({
    text: String(i) + text.slice(1),
    title: '第' + (i + 1) + '章',
    section: i,
  }))
  const file = join(root, '岛屿.txt')
  writeFileSync(file, rows.map((r) => r.text).join('\n'))
  const { id } = await db.ingest(file)
  db.change(id, { count: n, indexed: n })
  db.index(id, rows)
  const choice: GuideChoice =
    provider === 'deepseek'
      ? { provider, model: 'deepseek/testing' }
      : { provider, model: 'fixture', effort: 'medium' }
  const sources = rows.map(({ title, text, section }) => ({
    id: 'c' + (section + 1),
    title,
    first: section,
    last: section,
    from: 0,
    chars: text.length,
  }))
  const selection = sources.map((s) => s.id)
  const topic = (part: number) => ({ part, title: '岸', rounds: ['浪' + (part + 1)] })
  const initial: Guide = {
    book: id,
    title: '岛屿',
    selection,
    choice,
    concurrency: 1,
    updated: 1,
    chapters: sources.map((source) => ({
      source,
      plan: { summary: '浪声', weight: 3, budget: 2600, topics: (short ? [0] : [0, 1, 2, 3]).map(topic) },
    })),
    overview: { style: '故事线', summary: '海岸', glossary: ['雾'] },
    marks: [],
    turns: [],
  }
  db.saveGuide(initial)
  const events: GuideActivity[] = []
  const calls: string[] = []
  const files: Guide[] = []
  let onFile: ((g: Guide) => Promise<void>) | undefined
  const canceled: string[] = []
  const header = (prompt: string) => {
    const lines = prompt.split('\n')
    const h = lines.find((r) => r.startsWith('{"book"') && r.includes('"part"'))
    const { part, order } = h ? JSON.parse(h) : { part: 0, order: 0 }
    const stage = lines[0].slice(3)
    return { part, order, stage, lines }
  }
  const reply: Send = async (prompt) => {
    const { part, order, stage, lines } = header(prompt)
    if (stage.startsWith('阅读问答')) return '答复已保存。'
    if (stage === '独立审校') {
      const draft = JSON.parse(lines.at(-2)!).draft
      for (const r of draft.rounds) r.blocks[0].text = r.blocks[0].text.replace('草稿', '通过')
      return JSON.stringify({ ok: false, ...draft })
    }
    assert.equal(stage, '逐章写作')
    const first = JSON.parse(lines.at(-1)!).sources[0]
    const { outline, target } = JSON.parse(lines.at(-2)!)
    return JSON.stringify({
      rounds: outline.map(({ topic, title }: { topic: string; title: string }) => ({
        topic,
        title,
        blocks: [
          {
            title: '讲解',
            text: '草稿' + order + part + '岸'.repeat(Math.max(0, Math.floor(target / outline.length) - 4)),
            refs: [{ n: 1, quote: first.text.slice(0, 40) }],
          },
        ],
        concepts: [{ name: '岸线', meaning: '陆地边界', kind: 'new' }],
      })),
    })
  }
  let execute = reply
  const respond = async (prompt: string, key: string) => {
    const { stage, order, part } = header(prompt)
    calls.push([stage, order, part].join('/'))
    return execute(prompt, key)
  }
  const cancel = (key: string) => {
    canceled.push(key)
  }
  const cli = {
    async run(req: AgentRequest, notify: (e: AgentEvent) => void) {
      assert.notEqual(provider, 'deepseek')
      notify({ id: req.id, replace: await respond(req.prompt, req.id), done: true })
    },
    cancel,
  }
  const open = () =>
    new GuideService(
      db,
      cli,
      {
        async syncGuide(g) {
          files.push(g)
          if (onFile) await onFile(g)
        },
      },
      (_, a) => {
        if (a) events.push(a)
      },
      {
        status: () => ({ ready: true, model: choice.model, message: '' }),
        run: async (key, prompt) => ({ output: await respond(prompt, key), actualModel: choice.model }),
        cancel,
      },
    )
  const api = open()
  t.after(() => {
    api.shutdown()
    db.close()
    fx.clean()
  })
  const write = (args = {}) =>
    api.command(id, {
      type: 'write',
      choice,
      weights: sources.map(() => 3),
      total: n * 2600,
      style: '故事线',
      ...args,
    })
  // Synthesize a legacy 0.24 checksum-protected checkpoint using the old contract.
  async function seed(which: ('approved' | 'draft' | 'missing')[], i = 0) {
    const g = db.guide(id)!
    const dest = new GuideBatchCache(db.sql, id, choice, g.selection!).forChapter('writing', i, () => {})
    let j = 0
    await writeChapter(g, i, guidePassages(sources[i], rows), (prompt) => reply(prompt, ''), undefined, 1, {
      get() {
        return undefined
      },
      hit() {},
      put(key, value) {
        const what = which[j++]
        if (what === 'approved') dest.put(key, value)
        if (what === 'draft')
          dest.drafts!.put(key, JSON.parse(JSON.stringify(value).replaceAll('通过', '草稿')))
      },
    })
    assert.equal(j, 4)
  }
  return {
    id,
    rows,
    root,
    db,
    api,
    events,
    files,
    onFile: (fn: typeof onFile) => {
      onFile = fn
    },
    canceled,
    calls,
    choice,
    write,
    seed,
    header,
    reply,
    run: (fn: Send) => {
      execute = fn
    },
    open,
    sources,
  }
}

test('旧版零调用恢复已审连续小节。跳过草稿和间隔，位置、标记、回答在续写后仍然保留', async (t) => {
  const f = await fixture(t)
  const { id, db, api, choice } = f
  await f.seed(['approved', 'draft', 'approved', 'missing'])
  const before = await api.command(id, { type: 'get' })
  const c = before.guide!.chapters[0]
  assert.equal(c.partial?.rounds.length, 1)
  assert.equal(c.partial?.done, 2)
  assert.equal(c.partial?.total, 4)
  assert.equal(c.partial?.drafts, 1)
  assert.equal(c.rounds, undefined)
  assert.doesNotMatch(JSON.stringify(before), /草稿|通过13|逐章写作/)
  assert.equal(f.calls.length, 0)
  const r = readableRounds(c)![0],
    focus = {
      chapter: 'c1',
      round: r.id,
      title: r.title,
      key: 'p',
      text: r.blocks[0].text,
      refs: r.blocks[0].refs,
    }
  await api.command(id, { type: 'mark', focus })
  await api.command(id, { type: 'ask', focus, choice, question: '什么是岸线？' })
  const position = { chapter: 'c1', round: r.id, offset: 0.72 }
  await api.position(id, position)
  assert.deepEqual(db.guide(id)?.position, position)
  const snapshot = await saveSnapshot(db, f.root)
  const copy = new Library(join(f.root, 'backup'))
  try {
    await mergeSnapshot(copy, snapshot)
    assert.deepEqual(copy.guide(id), db.guide(id))
    assert.doesNotMatch(JSON.stringify(copy.guide(id)), /草稿/)
  } finally {
    copy.close()
  }
  f.calls.length = 0
  const done = await f.write({ depth: 20 })
  assert(!done.message, done.message)
  assert.deepEqual(f.calls, ['独立审校/1/2', '逐章写作/1/4', '独立审校/1/4'])
  assert.deepEqual(done.guide!.chapters[0].rounds![0], r)
  assert.equal(done.guide!.chapters[0].partial, undefined)
  assert.deepEqual(done.guide!.position, position)
  assert.equal(done.guide!.turns[0].answer, '答复已保存。')
  assert.equal(done.guide!.marks[0].text, focus.text)
  assert.equal(f.events.at(-1)?.progress.reviewed, 4)
  assert.equal(f.events.at(-1)?.progress.batches, 4)
  assert.equal(f.events.at(-1)?.progress.chars, 2600)
  assert.equal(f.events.at(-1)?.progress.resumedDrafts, 1)
  assert.equal(f.events.at(-1)?.progress.reused, 2)
  assert.doesNotMatch(JSON.stringify(f.events), /草稿|通过11|逐章写作/)
})

test('原文变化、校验失败或草稿不得在启动时发布', async (t) => {
  for (const failure of ['digest', 'source', 'draft']) {
    const f = await fixture(t)
    await f.seed([failure === 'draft' ? 'draft' : 'approved'])
    if (failure === 'digest') f.db.sql.exec("UPDATE guide_batches SET checksum='fault'")
    else if (failure === 'source') f.db.index(f.id, [{ ...f.rows[0], text: '改' + f.rows[0].text.slice(1) }])
    const state = await f.api.command(f.id, { type: 'get' })
    assert.equal(readableRounds(state.guide!.chapters[0]), undefined)
    assert.equal(f.calls.length, 0)
  }
})

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(provider + ' 一批过审立即可读，下一批未完成可暂停，重开后接续不重写', async (t) => {
    const f = await fixture(t, 1, provider)
    const waiting = Promise.withResolvers<void>(),
      ready = Promise.withResolvers<void>()
    f.run(async (p, key) => {
      const h = f.header(p)
      if (h.part === 2 && h.stage === '独立审校') {
        ready.resolve()
        await waiting.promise
        throw Error('已暂停')
      }
      return f.reply(p, key)
    })
    const pending = f.write()
    await ready.promise
    const p = f.api.state(f.id)
    await f.api.command(f.id, { type: 'pause' })
    waiting.resolve()
    const stopped = await pending
    assert.match(stopped.message ?? '', /暂停/)
    assert.equal(p.stage, 'writing')
    assert.equal(p.guide!.chapters[0].partial?.rounds[0].id, 'c1-r1')
    assert.equal(p.progress?.reviewed, 1)
    assert.equal(p.progress?.batches, 4)
    assert(p.progress?.started && p.progress.lastCompleted! >= p.progress.started)
    assert.doesNotMatch(JSON.stringify(p), /草稿/)
    assert.equal(stopped.guide!.chapters[0].partial?.drafts, 1)
    f.api.shutdown()
    f.calls.length = 0
    const next = f.open()
    const cold = await next.command(f.id, { type: 'get' })
    assert.equal(cold.guide!.chapters[0].partial?.rounds.length, 1)
    f.run(f.reply)
    const done = await next.command(f.id, {
      type: 'write',
      choice: f.choice,
      weights: [3],
      total: 2600,
      style: '故事线',
    })
    next.shutdown()
    assert(!done.message, done.message)
    assert.deepEqual(f.calls, [
      '独立审校/1/2',
      '逐章写作/1/3',
      '独立审校/1/3',
      '逐章写作/1/4',
      '独立审校/1/4',
    ])
    assert.deepEqual(
      done.guide!.chapters[0].rounds?.map((r) => r.id),
      ['c1-r1', 'c1-r2', 'c1-r3', 'c1-r4'],
    )
  })
}

test('单路优先指定排队章，下次释放工位立即切换，未选与已停止任务不得插队', async (t) => {
  const f = await fixture(t, 3)
  const waiting = Promise.withResolvers<void>()
  f.run(async (p, key) => {
    if (f.calls.length === 1) await waiting.promise
    return f.reply(p, key)
  })
  const task = f.write()
  await tick()
  assert.equal(f.calls.length, 1)
  let error: unknown
  try {
    await f.api.command(f.id, { type: 'prioritize', index: 2 })
  } catch (e) {
    error = e
  }
  waiting.resolve()
  const done = await task
  assert.ifError(error)
  assert(!done.message, done.message)
  assert.equal(f.calls[1], '逐章写作/3/1')
  assert.equal(f.calls.length, 24)
  assert.equal(done.guide?.chapters.filter((c) => c.rounds).length, 3)
  await assert.rejects(f.api.command(f.id, { type: 'prioritize', index: 0 }))
})

test('不得在缩小选择时悄悄移除已可读的小节', async (t) => {
  const f = await fixture(t, 2)
  await f.seed(['approved'])
  await f.api.command(f.id, { type: 'get' })
  await assert.rejects(
    f.api.command(f.id, { type: 'analyze', sources: f.sources, selection: ['c2'], choice: f.choice }),
    /保留/,
  )
  assert.equal(f.calls.length, 0)
})

test('明确选择深度可缩编并复原原计划，旧书已有小节时拒绝静默覆盖', async (t) => {
  const f = await fixture(t)
  const g = f.db.guide(f.id)!
  const topics = g.chapters[0].plan!.topics
  for (const x of topics) x.rounds = ['开篇', '经过', '转折', '余音']
  f.db.saveGuide(g)
  const save = (depth: 5 | 10 | 20) =>
    f.api.command(f.id, {
      type: 'savePlan',
      choice: f.choice,
      style: '故事线',
      depth,
      total: 2600,
      weights: [3],
    })
  const short = (await save(5)).guide!.chapters[0].plan!
  assert.equal(short.layout, 'stream')
  assert.equal(short.depth, 5)
  assert.equal(short.topics.flatMap((x) => x.rounds).length, 4)
  assert.deepEqual(short.fullTopics, topics)
  assert.equal((await save(10)).guide!.chapters[0].plan!.topics.flatMap((x) => x.rounds).length, 8)
  assert.deepEqual((await save(20)).guide!.chapters[0].plan!.topics, topics)
  const h = await fixture(t)
  await h.seed(['approved', 'draft'])
  const original = (await h.api.command(h.id, { type: 'get' })).guide!.chapters[0].partial
  await assert.rejects(h.write({ depth: 5, total: 1200 }), /保留/)
  await assert.rejects(h.write({ depth: 20, style: '不同讲法' }), /保留/)
  assert.deepEqual(h.db.guide(h.id)!.chapters[0].partial, original)
  assert.equal(h.calls.length, 0)
})

function growth(prompt: string) {
  if (prompt.startsWith('页边·独立审校')) return '{"ok":true}'
  assert(prompt.startsWith('页边·深入展开'))
  const units = JSON.parse(prompt.split('\n').at(-1)!).units
  return JSON.stringify({
    items: units.map(({ id }: { id: string }) => ({
      id,
      title: '海岸',
      text: '补充论证' + id,
      sources: [1],
    })),
  })
}

test('在单路写作中扩展已审节，复用同一并发池，不重复展开或夹带笔记，收尾不覆盖追加段', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'missing', 'draft'])
  const state = await f.api.command(f.id, { type: 'get' })
  const [r] = readableRounds(state.guide!.chapters[0])!
  const hold = Promise.withResolvers<void>()
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'p',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await f.api.command(f.id, { type: 'mark', focus })
  let live = 0,
    peak = 0
  f.run(async (p, key) => {
    try {
      peak = Math.max(peak, ++live)
      if (f.calls.length === 1) await hold.promise
      if (p.includes('"units":')) return growth(p)
      return await f.reply(p, key)
    } finally {
      live--
    }
  })
  const pending = f.write()
  await tick()
  assert.equal(f.calls.length, 1)
  const expand = { type: 'expand' as const, index: 0, round: r.id, choice: f.choice }
  const expansion = f.api.command(f.id, expand)
  await tick()
  const liveState = f.api.state(f.id)
  hold.resolve()
  const [expanded, done] = await Promise.all([expansion, pending])
  assert.deepEqual(liveState.expanding, { index: 0, round: r.id })
  assert.equal(peak, 1)
  assert.equal(f.calls[1], '深入展开/0/0')
  assert.equal(expanded.expanding, undefined)
  const chapter = done.guide!.chapters[0]
  assert.equal(chapter.rounds![0].blocks.length, 1)
  assert.equal(chapter.expansions?.[r.id][0].text, '补充论证' + r.id)
  assert.equal(readableRounds(chapter)![0].blocks.length, 2)
  assert.equal(done.guide!.marks[0].text, focus.text)
  const before = f.calls.length
  await assert.rejects(f.api.command(f.id, expand), /没有待展开/)
  assert.equal(f.calls.length, before)
})

test('整章展开每四节审后即保存，后续失败不丢已展开部分，继续时只处理剩余小节', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved'])
  const g = (await f.api.command(f.id, { type: 'get' })).guide!
  const c = g.chapters[0]
  c.rounds = Array.from({ length: 9 }, (_, i) => ({ ...c.partial!.rounds[0], id: 'c1-r' + (i + 1) }))
  delete c.partial
  f.db.saveGuide(g)
  const cmd = { type: 'expand' as const, index: 0, choice: f.choice }
  f.run(async (p) => {
    if (f.calls.length === 3) throw Error('本地模拟暂停服务')
    return growth(p)
  })
  await assert.rejects(f.api.command(f.id, cmd), /暂停服务/)
  assert.equal(Object.keys(f.db.guide(f.id)!.chapters[0].expansions ?? {}).length, 4)
  assert.equal(f.api.state(f.id).expanding, undefined)
  const groups: string[] = []
  f.run(async (p) => {
    if (p.startsWith('页边·深入展开'))
      groups.push(...JSON.parse(p.split('\n').at(-1)!).units.map((u: { id: string }) => u.id))
    return growth(p)
  })
  const all = await f.api.command(f.id, cmd)
  assert.deepEqual(groups, ['c1-r5', 'c1-r6', 'c1-r7', 'c1-r8', 'c1-r9'])
  assert.equal(Object.keys(all.guide!.chapters[0].expansions ?? {}).length, 9)
})

test('扩写只读本书已审内容，不能展开未知章节、未审小节，暂停后丢弃迟到回复', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'draft'])
  await f.api.command(f.id, { type: 'get' })
  const cmd = { type: 'expand' as const, index: 0, choice: f.choice }
  await assert.rejects(f.api.command(f.id, cmd), /整章/)
  await assert.rejects(f.api.command(f.id, { ...cmd, index: 5 }))
  await assert.rejects(f.api.command(f.id, { ...cmd, round: 'c1-r2' }))
  assert.equal(f.calls.length, 0)
  const hold = Promise.withResolvers<void>()
  f.run(async (p) => {
    await hold.promise
    return growth(p)
  })
  const pending = f.api.command(f.id, { ...cmd, round: 'c1-r1' })
  await tick()
  await f.api.command(f.id, { type: 'pause' })
  hold.resolve()
  await assert.rejects(pending, /暂停|停止/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.api.state(f.id).expanding, undefined)
  assert.equal(f.db.guide(f.id)!.chapters[0].expansions, undefined)
})

test('返回书架后仍能查询纯计数的活动快照，完成后清空', async (t) => {
  const f = await fixture(t)
  assert.equal(f.api.currentActivity(), null)
  const hold = Promise.withResolvers<void>()
  f.run(async (p, key) => {
    await hold.promise
    return f.reply(p, key)
  })
  const task = f.write()
  await tick()
  const activity = f.api.currentActivity()
  hold.resolve()
  const done = await task
  assert(!done.message, done.message)
  assert.equal(activity?.book, f.id)
  assert.equal(activity?.progress.running, 1)
  assert.equal(activity?.progress.batches, 4)
  assert.doesNotMatch(JSON.stringify(activity), /逐章写作|岛屿|海岸|雾|草稿/)
  assert.equal(f.api.currentActivity(), null)
})

test('单章先写后剩余预算原样复用，不因重新四舍五入破坏未完成写作身份', async (t) => {
  const f = await fixture(t, 3)
  const g = f.db.guide(f.id)!
  const weights = [1, 1, 3],
    budgets = [1501, 1500, 4502]
  g.chapters.forEach((c, i) => Object.assign(c.plan!, { weight: weights[i], budget: budgets[i] }))
  f.db.saveGuide(g)
  await f.seed(['approved', 'draft'], 1)
  const before = await f.api.command(f.id, { type: 'get' })
  assert.equal(before.guide!.chapters[1].partial?.done, 1)
  const first = await f.write({ only: 'c1', weights, total: 7503 })
  assert(!first.message, first.message)
  const next = await f.write({ only: 'c2', weights, total: 6002 })
  assert(!next.message, next.message)
  assert.deepEqual(
    next.guide!.chapters.map((c) => c.plan!.budget),
    budgets,
  )
  assert(!f.calls.includes('逐章写作/2/1') && !f.calls.includes('逐章写作/2/2'))
})

test('迁移的已审前缀在临时表删除且备份恢复后仍可继续，只补剩余小节', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'approved', 'approved', 'draft'])
  const g = (await f.api.command(f.id, { type: 'get' })).guide!
  const original = g.chapters[0].partial!
  assert.equal(original.rounds.length, 3)
  assert.equal(Object.keys(original.receipts ?? {}).length, 3)
  assert.doesNotMatch(JSON.stringify(original.receipts), /通过|_key|草稿|原文|码头|system|prompt/)
  const path = await saveSnapshot(f.db, f.root)
  const db = new Library(join(f.root, 'restored'))
  try {
    await mergeSnapshot(db, path)
    db.change(f.id, { count: 1, indexed: 1 })
    db.index(f.id, f.rows)
    const calls: string[] = []
    const api = new GuideService(
      db,
      {
        cancel() {},
        async run(req, notify) {
          const { stage, part } = f.header(req.prompt)
          calls.push(stage + '/' + part)
          notify({ id: req.id, replace: await f.reply(req.prompt, req.id), done: true })
        },
      },
      { async syncGuide() {} },
      () => {},
    )
    const prior = await api.command(f.id, { type: 'get' })
    assert.equal(prior.guide!.chapters[0].partial?.drafts ?? 0, 0)
    const result = await api.command(f.id, {
      type: 'write',
      total: 2600,
      choice: f.choice,
      style: '故事线',
      weights: [3],
    })
    api.shutdown()
    assert(!result.message, result.message)
    assert.deepEqual(calls, ['逐章写作/4', '独立审校/4'])
    assert.deepEqual(result.guide!.chapters[0].rounds!.slice(0, 3), original.rounds)
    assert.equal(result.guide!.chapters[0].partial, undefined)
  } finally {
    db.close()
  }
})

test('旧稿凭证过期或失配时不补写覆盖，任何已审小节和所在笔记仍可读', async (t) => {
  for (const mismatch of ['source', 'receipt', 'prose', 'model', 'topic']) {
    const f = await fixture(t)
    await f.seed(['approved', 'draft'])
    const g = (await f.api.command(f.id, { type: 'get' })).guide!
    f.db.sql.exec('DELETE FROM guide_batches')
    const c = g.chapters[0]
    if (mismatch === 'source') f.db.index(f.id, [{ ...f.rows[0], text: '新' + f.rows[0].text.slice(1) }])
    if (mismatch === 'receipt') delete c.partial!.receipts
    if (mismatch === 'prose') c.partial!.rounds[0].blocks[0].text = '备份中手动调整的内容'
    if (mismatch === 'model') g.choice = { provider: 'codex', model: 'test' }
    if (mismatch === 'topic') c.plan!.topics[0].title = '新的主题'
    f.db.saveGuide(g)
    const original = structuredClone(c.partial!.rounds)
    await assert.rejects(f.write({ choice: g.choice }), /保留|保护/)
    assert.equal(f.calls.length, 0)
    assert.deepEqual(f.db.guide(f.id)!.chapters[0].partial!.rounds, original)
  }
})

test('标记已审部分时无需重复加载整书的索引或重放所有缓存', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'draft'])
  const g = (await f.api.command(f.id, { type: 'get' })).guide!
  const r = g.chapters[0].partial!.rounds[0]
  const read = f.db.content.bind(f.db)
  let lookups = 0
  f.db.content = (...args) => {
    lookups++
    return read(...args)
  }
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'p',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  for (let i = 0; i < 5; i++) {
    await f.api.command(f.id, { type: 'mark', focus })
    await f.api.command(f.id, { type: 'get' })
  }
  assert.equal(lookups, 0)
})

test('连续跳读两个尚在排队的章节，最后的阅读选择占下一个空位且每章只写一次', async (t) => {
  const f = await fixture(t, 4)
  const gate = Promise.withResolvers<void>()
  f.run(async (p, key) => {
    if (f.calls.length === 1) await gate.promise
    return f.reply(p, key)
  })
  const pending = f.write()
  await tick()
  await f.api.command(f.id, { type: 'prioritize', index: 2 })
  await f.api.command(f.id, { type: 'prioritize', index: 3 })
  gate.resolve()
  const done = await pending
  assert(!done.message, done.message)
  assert.equal(f.calls[1], '逐章写作/4/1')
  assert.equal(new Set(f.calls).size, 32)
  assert.equal(f.calls.length, 32)
  assert(f.events.every((x) => x.progress.running! <= 1))
})

test('短时间内暂停也将可读前缀导出到资料目录，不需要等下一次模型回复', async (t) => {
  const f = await fixture(t)
  const hold = Promise.withResolvers<void>(),
    ready = Promise.withResolvers<void>()
  f.run(async (p, key) => {
    const { stage, part } = f.header(p)
    if (stage === '逐章写作' && part === 2) {
      ready.resolve()
      await hold.promise
    }
    return f.reply(p, key)
  })
  const pending = f.write()
  await ready.promise
  await f.api.command(f.id, { type: 'pause' })
  hold.resolve()
  const done = await pending
  assert.match(done.message ?? '', /暂停/)
  assert.equal(done.guide?.chapters[0].partial?.done, 1)
  assert.equal(f.files.at(-1)?.chapters[0].partial?.done, 1)
  assert.doesNotMatch(JSON.stringify(f.files), /草稿/)
})

test('只读回放缓存不能清理、写入或删除任意已保留的批次', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'draft'])
  const cache = new GuideBatchCache(f.db.sql, f.id, f.choice, ['c1'], 'peek')
  const rows = () => f.db.sql.prepare('SELECT digest FROM guide_batches ORDER BY digest').all()
  const before = rows()
  const cp = cache.forChapter('writing', 0, () => {})
  cp.put('新请求', { text: '未审内容' })
  assert.deepEqual(rows(), before)
  cache.finish(0)
  assert.deepEqual(rows(), before)
})

test('无检查点的章节只计算批次数，不应为进度预报多次构建提示词并查询空表', async (t) => {
  const f = await fixture(t, 2)
  const opening = t.mock.method(GuideBatchCache.prototype, 'forChapter')
  const ok = await f.write()
  assert(!ok.message, ok.message)
  assert.equal(opening.mock.callCount(), 2)
  assert.equal(f.events.at(0)?.progress.batches, 8)
})

test('从旧版待审稿直接续写只加载一次书籍原文', async (t) => {
  const f = await fixture(t)
  await f.seed(['approved', 'draft'])
  const calls = t.mock.method(f.db, 'content')
  const ok = await f.write()
  assert(!ok.message, ok.message)
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(f.calls.length, 5)
})

test('保留已读内容时可改并发、换模型追问，不能通过模型设置、扩章或其他章节重写使已有凭证失效', async (t) => {
  const f = await fixture(t, 2)
  const original = f.db.guide(f.id)!
  original.selection = ['c1']
  f.db.saveGuide(original)
  await f.seed(['approved', 'draft'])
  const g = (await f.api.command(f.id, { type: 'get' })).guide!
  const different = { provider: 'codex' as const, model: 'fixture' }
  const r = readableRounds(g.chapters[0])![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'p',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await f.api.command(f.id, { type: 'ask', focus, choice: different, question: '岸线是什么？' })
  const adjusted = await f.api.command(f.id, { type: 'settings', choice: f.choice, concurrency: 3 })
  assert.equal(adjusted.guide!.concurrency, 3)
  await assert.rejects(f.api.command(f.id, { type: 'settings', choice: different, concurrency: 3 }), /保留/)
  await assert.rejects(
    f.api.command(f.id, { type: 'analyze', sources: f.sources, selection: ['c1', 'c2'], choice: f.choice }),
    /保留/,
  )
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.db.guide(f.id)!.choice, f.choice)
  assert.equal(f.db.guide(f.id)!.turns.length, 1)
  const h = await fixture(t, 2)
  await h.seed(['approved', 'draft'])
  await h.api.command(h.id, { type: 'get' })
  await assert.rejects(
    h.api.command(h.id, { type: 'rewrite', index: 1, budget: 2000, choice: different }),
    /保留/,
  )
  assert.equal(h.calls.length, 0)
})

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(provider + ' 连续短章也能用满动态并发，累计进度不因前章释放而回退', async (t) => {
    const f = await fixture(t, 12, provider, true)
    let clock = Date.now()
    t.mock.method(Date, 'now', () => clock)
    f.run(async (p, key) => {
      await tick()
      clock += 2000
      return f.reply(p, key)
    })
    const ok = await f.write({ concurrency: 0 })
    assert(!ok.message, ok.message)
    assert.equal(f.events[0].progress.limit, provider === 'deepseek' ? 4 : 3)
    assert.equal(Math.max(...f.events.map((e) => e.progress.running!)), 4)
    assert(f.events.every((e) => e.progress.running! <= e.progress.limit!))
    const chars = ok
      .guide!.chapters.flatMap((c) => c.rounds!.flatMap((r) => r.blocks))
      .reduce((n, b) => n + b.text.length, 0)
    for (const key of ['reviewed', 'chars'] as const) {
      const series = f.events.map((e) => e.progress[key]!)
      assert.equal(series[0], 0)
      assert(series.every((v, i) => !i || series[i - 1] <= v))
      assert.equal(series.at(-1), key === 'reviewed' ? 12 : chars)
    }
  })
}

test('相邻两批快速通过后，第三批仍在生成时目录和已读小节同步，无需等待新的模型响应', async (t) => {
  const f = await fixture(t)
  const hold = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  f.run(async (p, key) => {
    const { stage, part } = f.header(p)
    if (stage === '逐章写作' && part === 3) {
      started.resolve()
      await hold.promise
    }
    return f.reply(p, key)
  })
  const pending = f.write()
  try {
    await started.promise
    for (let k = 0; k < 4; k++) await tick()
    const saved = f.db.guide(f.id)!.chapters[0].partial
    assert.equal(saved?.done, 2)
    assert.equal(f.files.at(-1)?.chapters[0].partial?.done, 2)
    assert.deepEqual(f.files.at(-1)?.chapters[0].partial?.rounds, saved.rounds)
    assert.doesNotMatch(JSON.stringify(f.files), /草稿/)
  } finally {
    hold.resolve()
    await pending
  }
})

test('导出在途时只合并最新已审进度，不占用模型工位或用旧稿覆盖新稿', async (t) => {
  const f = await fixture(t)
  const slow = Promise.withResolvers<void>(),
    first = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>(),
    next = Promise.withResolvers<void>()
  const last = Promise.withResolvers<void>(),
    end = Promise.withResolvers<void>()
  const published: number[] = []
  f.onFile(async (g) => {
    const p = g.chapters[0].partial
    if (!p) return
    if (p.done === 1) {
      first.resolve()
      await slow.promise
    }
    published.push(p.done)
  })
  f.run(async (p, key) => {
    const { stage, part } = f.header(p)
    if (stage === '逐章写作' && part === 2) {
      waiting.resolve()
      await next.promise
    }
    if (stage === '逐章写作' && part === 4) {
      last.resolve()
      await end.promise
    }
    return f.reply(p, key)
  })
  const pending = f.write()
  try {
    await waiting.promise
    await Promise.race([
      first.promise,
      new Promise<void>((_, reject) => setTimeout(() => reject(Error('首批未导出')), 800).unref()),
    ])
    next.resolve()
    await last.promise
    assert.equal(f.db.guide(f.id)!.chapters[0].partial?.done, 3)
    assert.deepEqual(published, [])
    slow.resolve()
    for (let n = 0; n < 6; n++) await tick()
    assert.deepEqual(published, [1, 3])
  } finally {
    slow.resolve()
    next.resolve()
    end.resolve()
    await pending
  }
  assert.equal(f.files.at(-1)?.chapters[0].rounds?.length, 4)
})

for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(provider + ' 排队、写作、审校与纠错计时分开，历史保留至本次会话，检查点命中不算新请求', async (t) => {
    const f = await fixture(t, 1, provider)
    await f.seed(['approved', 'draft', 'missing', 'missing'])
    let retried = false
    f.run(async (p, key) => {
      if (!retried && f.header(p).stage === '逐章写作') {
        retried = true
        return 'malformed'
      }
      return f.reply(p, key)
    })
    const done = await f.write()
    assert(!done.message, done.message)
    const timing = done.lastTiming
    assert.ok(timing)
    assert.equal(timing.queue.count, 6)
    assert.equal(timing.writing.count, 2)
    assert.equal(timing.review.count, 3)
    assert.equal(timing.retry.count, 1)
    assert.equal(timing.analysis.count, 0)
    assert.ok(timing.firstMs != null && timing.firstMs <= timing.elapsedMs)
    assert.equal(timing.oldest, undefined)
    assert.deepEqual(f.api.state(f.id).lastTiming, timing)
    assert(f.events.some((e) => e.progress.timing?.oldest?.stage === 'review'))
    assert(f.events.some((e) => e.progress.timing?.oldest?.stage === 'retry'))
    assert.equal(f.open().state(f.id).lastTiming, undefined)
    assert.doesNotMatch(JSON.stringify(done.guide), /firstMs|lastTiming|elapsedMs/)
    assert.doesNotMatch(JSON.stringify(timing), /草稿|讲解|岛屿|上次输出有误/)
  })
}
