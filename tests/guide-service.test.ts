import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import { GuideService } from '../src/main/guide-service'
import { GuideDeepSeek } from '../src/main/guide-deepseek'
import { guideRecord } from '../src/main/guide-record'
import type { GuideSource, GuideFocus } from '../src/core/guide'
import { guideContext } from '../src/core/guide-context'
import type { AgentEvent, AgentRequest } from '../src/core/types'
import { setTimeout as wait } from 'node:timers/promises'

const fixtures = new FixtureFolders()
const choice = { provider: 'claude' as const, model: 'opus' }
afterEach(() => fixtures.clean())
async function setup(limit?: number, onChange = () => {}) {
  const root = fixtures.make('guide-service-')
  const db = new Library(join(root, 'library'))
  const src = join(root, '试读.txt')
  writeFileSync(src, '灯塔起雾')
  const { id } = await db.ingest(src)
  const entries = [1, 2, 3].map((n, i) => ({
    text: '第' + n + '章 小船在漫天大雾中辨认港口传来的钟声，抵达码头。'.repeat(35),
    section: i,
    title: '第' + n + '章',
  }))
  db.change(id, { count: 3, indexed: 3 })
  db.index(id, entries)
  const sources: GuideSource[] = entries.map((e) => ({
    id: 'c' + (e.section + 1),
    first: e.section,
    last: e.section,
    from: 0,
    title: e.title,
    chars: Array.from(e.text.replace(/\s/gu, '')).length,
  }))
  const sent: string[] = [],
    files: unknown[] = []
  let concurrency = 0,
    max = 0,
    fail = false
  const runner = {
    async run(req: AgentRequest, notify: (e: AgentEvent) => void) {
      const { id, prompt } = req
      sent.push(prompt)
      max = Math.max(max, ++concurrency)
      await wait(18)
      concurrency--
      let response: any
      if (prompt.startsWith('页边·拆书分析'))
        response = { summary: '浓雾中的声音', weight: 4, topics: [{ title: '听觉', rounds: ['寻路'] }] }
      else if (prompt.startsWith('页边·全书统筹'))
        response = { summary: '一场浓雾', style: '故事线', glossary: ['雾：视线受阻'] }
      else if (prompt.startsWith('页边·逐章写作')) {
        if (fail) throw Error('模拟离线')
        const quote = JSON.parse(prompt.trim().split('\n').at(-1)!).sources[0].text.slice(0, 20)
        response = {
          rounds: [
            {
              topic: '听觉',
              title: '寻路',
              topicIntro: '仔细听',
              blocks: [
                { title: '雾里', text: '船员通过钟声确认港口的位置。'.repeat(8), refs: [{ n: 1, quote }] },
              ],
              concepts: [{ name: '声音', meaning: '信号', kind: 'new' }],
            },
          ],
          skipped: '',
        }
      } else if (prompt.startsWith('页边·独立审校')) response = { ok: true }
      else if (prompt.startsWith('页边·阅读问答')) response = '是钟声。[1]'
      else throw Error('未知提示')
      notify({ id, replace: typeof response === 'string' ? response : JSON.stringify(response) })
      notify({ id, done: true })
    },
    cancel() {},
  }
  const api = new GuideService(
    db,
    runner,
    {
      async syncGuide(_g, action) {
        files.push(action)
      },
    },
    onChange,
  )
  const get = () => api.state(id)
  const plan = () => api.command(id, { type: 'analyze', sources, choice, concurrency: limit })
  const write = () =>
    api.command(id, { type: 'write', weights: [3, 4, 5], total: 600, choice, style: '故事线' })
  return {
    id,
    db,
    api,
    sources,
    files,
    runner,
    get,
    sent,
    plan,
    write,
    root,
    max: () => max,
    offline: (v: boolean) => {
      fail = v
    },
  }
}
test('初次文件同步尚未完成就启动分析，仍按提交顺序发布，暂停会等同步结束', async () => {
  for (const pause of [false, true]) {
    const { db, id, runner, sent, sources } = await setup()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => (release = resolve))
    let tail = blocked
    const order: string[] = []
    const api = new GuideService(
      db,
      runner,
      {
        syncGuide(g, action) {
          assert(db.guide(id)?.preparing || db.guide(id)?.overview)
          tail = tail.then(() => {
            order.push(String(action) + '-' + g.chapters.filter((c) => c.plan).length)
          })
          return tail
        },
      },
      () => {},
    )
    let done = false
    const result = api.command(id, { type: 'analyze', sources, choice, concurrency: 1 }).then(() => {
      done = true
    })
    await wait(0)
    const started = sent.length
    if (pause) {
      api.stopActive()
      await wait(35)
    }
    const early = done
    release()
    await result
    db.close()
    assert.equal(started, 1)
    assert.equal(early, false)
    assert.deepEqual(order, pause ? ['all-0'] : ['all-0', '0-1', '1-2', '2-3', 'all-3'])
  }
})

test('仅选书才开始，分析和写作两步确认，独立审校、双并发、笔记分离、可恢复备份', async () => {
  const f = await setup(2)
  const { get, api, id, db } = f
  assert.equal(get().guide, null)
  assert.equal(f.sent.length, 0)
  await f.plan()
  assert.equal(get().guide?.overview?.style, '故事线', JSON.stringify(get()))
  assert.equal(f.sent.length, 4)
  assert.equal(f.max(), 2)
  assert.equal(get().guide?.chapters[0].rounds, undefined)
  await f.write()
  assert.equal(get().guide!.chapters.filter((c) => c.rounds).length, 3, JSON.stringify(get()).slice(0, 1000))
  assert(f.files.includes(0))
  assert.equal(f.sent.filter((p) => p.startsWith('页边·独立审校')).length, 3)
  const r = get().guide!.chapters[0].rounds![0]
  const focus: GuideFocus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await api.command(id, { type: 'mark', focus })
  await api.position(id, { chapter: 'c1', round: r.id, offset: 0.3 })
  await api.command(id, { type: 'ask', focus, question: '船靠什么找到港口？', choice })
  assert.equal(get().guide?.turns[0].answer, '是钟声。[1]')
  assert.equal(get().guide?.marks[0].text, focus.text)
  assert(!get().guide?.chapters[0].rounds?.[0].blocks[0].text.includes('是钟声。[1]'))
  const bak = await saveSnapshot(db, f.root)
  const other = new Library(join(f.root, 'restored'))
  await mergeSnapshot(other, bak)
  assert.deepEqual(other.guide(id), db.guide(id))
  assert.equal(other.guide(id)!.position!.offset, 0.3)
  other.close()
  db.close()
})
test('失败可以重试，中断时不把草稿当成成书，重写失败时保留原版', async () => {
  const f = await setup()
  await f.plan()
  const op = f.write()
  await wait(5)
  await f.api.command(f.id, { type: 'pause' })
  await op
  assert.equal(f.get().guide?.chapters[0].rounds, undefined)
  await f.write()
  const c = f.get().guide!.chapters[0]
  assert(c.rounds)
  f.offline(true)
  await f.api.command(f.id, { type: 'rewrite', index: 0, budget: 700, choice })
  const after = f.get().guide!.chapters[0]
  assert.deepEqual(after.rounds, c.rounds)
  assert.equal(after.plan!.budget, c.plan!.budget)
  assert(after.error)
  f.db.close()
})
test('拒绝伪造目录、未选择的书及未知 IPC 指令', async () => {
  const f = await setup()
  await assert.rejects(
    f.api.command(f.id, { type: 'analyze', sources: [{ ...f.sources[0], last: 9000 }], choice }),
  )
  await assert.rejects(
    f.api.command(f.id, { type: 'write', weights: [5], total: 1000, choice, style: '故事线' }),
  )
  await assert.rejects(f.api.command(f.id, { type: 'erase' } as never))
  assert.equal(f.sent.length, 0)
  f.db.close()
})
test('模型服务中断时停止后续章节，保留已经确认的篇幅和略过的章节', async () => {
  const f = await setup(2)
  await f.plan()
  f.offline(true)
  await f.write()
  assert.equal(f.sent.filter((p) => p.startsWith('页边·逐章写作')).length, 2)
  assert.match(f.get().message ?? '', /模拟离线/)
  assert(!f.get().guide?.chapters[2].error)
  f.offline(false)
  const { id, api, db } = f
  await api.command(id, { type: 'write', weights: [3, 0, 2], total: 315, choice, style: '论点式' })
  const chapters = f.get().guide!.chapters
  assert(!chapters[1].error)
  assert.deepEqual(
    chapters.map((c) => !!c.rounds),
    [true, false, true],
  )
  assert.deepEqual(
    chapters.map((c) => c.plan!.budget),
    [189, 0, 126],
  )
  assert.equal(f.get().message, undefined)
  await api.command(id, { type: 'rewrite', index: 1, budget: 270, choice })
  assert(f.get().guide!.chapters[1].rounds)
  assert.equal(f.get().guide!.chapters[1].plan!.budget, 270)
  db.close()
})
test('重写失败保留旧稿与旧提示，续写其他章成功时不误报本次失败', async () => {
  const { db, id, api, plan, get, offline, write } = await setup()
  await plan()
  await api.command(id, {
    type: 'write',
    only: 'c1',
    weights: [3, 4, 5],
    total: 600,
    style: '故事线',
    choice,
  })
  const original = get().guide!.chapters[0].rounds
  offline(true)
  await api.command(id, { type: 'rewrite', index: 0, budget: 120, choice })
  const failed = get().guide!.chapters[0]
  assert.match(failed.error ?? '', /模拟离线/)
  assert.deepEqual(failed.rounds, original)
  offline(false)
  const result = await write()
  db.close()
  assert(result.guide!.chapters.every((c) => c.rounds))
  assert.deepEqual(result.guide!.chapters[0], failed)
  assert.equal(result.message, undefined)
})

test('停机后数据库可立即关闭，慢文件同步结束不会再读取书库、刷新窗口或启动下一章', async () => {
  const { db, id, runner, sent, sources } = await setup()
  const blocked = Promise.withResolvers<void>()
  let notifications = 0
  const service = new GuideService(
    db,
    runner,
    {
      async syncGuide() {
        await blocked.promise
        throw Error('退出时文件夹已关闭')
      },
    },
    () => notifications++,
  )
  const task = service.command(id, { type: 'analyze', sources, choice, concurrency: 1 })
  await wait(0)
  service.shutdown()
  const closed = notifications
  db.close()
  blocked.resolve()
  await task
  assert.equal(notifications, closed)
  assert.equal(sent.length, 1)
  await assert.rejects(service.command(id, { type: 'analyze', sources, choice }), /已停止/)
})

test('停止窗口任务后不会启动后续章节，回答也不会在停止后加入笔记', async () => {
  const f = await setup(2)
  await f.plan()
  const work = f.write()
  await wait(6)
  f.api.stopActive()
  await work
  assert.equal(f.sent.filter((p) => p.startsWith('页边·逐章写作')).length, 2)
  assert(f.get().guide?.chapters.every((c) => !c.rounds && !c.error))
  await f.write()
  const c = f.get().guide!.chapters[0]
  const r = c.rounds![0]
  const focus = {
    chapter: c.source.id,
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  const q = f.api.command(f.id, { type: 'ask', focus, question: '灯光去了哪里？', choice })
  f.api.stopActive()
  await assert.rejects(q, /已停止/)
  assert.equal(f.get().guide?.turns.length, 0)
  f.db.close()
})
test('并行重写、标记与接续问题都保存，跨书或不存在的对话不得续问', async () => {
  const f = await setup()
  await f.plan()
  await f.write()
  const { id, api, db } = f
  const get = () => f.get().guide!
  const r = get().chapters[0].rounds![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  const prompt = { type: 'ask' as const, focus, question: '哪一处起雾？', choice }
  await assert.rejects(api.command(id, { ...prompt, parent: 'missing' }), /对谈/)
  await api.command(id, prompt)
  const first = get().turns[0]
  await Promise.all([
    api.command(id, { type: 'rewrite', index: 0, budget: 400, choice }),
    api.command(id, { ...prompt, question: '有其他线索吗？', parent: first.id }),
    api.command(id, { type: 'mark', focus }),
  ])
  assert.equal(get().marks.length, 1)
  assert.equal(get().turns.length, 2)
  assert.equal(get().turns[1].parent, first.id)
  assert.match(get().turns[1].context, /哪一处起雾/)
  assert.equal(get().chapters[0].plan!.budget, 400)
  db.close()
})
test('在方案页保存讲法和动态篇幅，无需调用模型，已成书后不能借此改写正文', async () => {
  const f = await setup()
  await f.plan()
  const calls = f.sent.length
  const cmd = { type: 'savePlan' as const, style: '先说情境再讲道理', weights: [2, 0, 4], total: 315, choice }
  await f.api.command(f.id, cmd)
  assert.equal(f.sent.length, calls)
  assert.deepEqual(
    f.db.guide(f.id)!.chapters.map((c) => c.plan!.budget),
    [105, 0, 210],
  )
  assert.equal(f.db.guide(f.id)!.overview?.style, cmd.style)
  assert(!f.get().guide?.chapters.some((c) => c.rounds))
  await f.api.command(f.id, { ...cmd, type: 'write' })
  await assert.rejects(f.api.command(f.id, cmd), /调整本章/)
  f.db.close()
})
test('滚动时进度文件重复冲突只通知一次，完整同步后同一冲突可以再提醒', async () => {
  const { db, id, plan, write, runner, get } = await setup()
  await plan()
  await write()
  const round = get().guide!.chapters[0].rounds![0].id
  let notifications = 0
  const service = new GuideService(
    db,
    runner,
    {
      async syncGuide(_g, action) {
        if (action === 'progress') throw Error('讲解进度.md 已被修改')
      },
    },
    () => notifications++,
  )
  const move = (offset: number) => service.position(id, { chapter: 'c1', round, offset })
  await move(0.1)
  await move(0.2)
  await move(0.3)
  const first = notifications
  assert.match(service.state(id).fileError ?? '', /讲解进度/)
  assert.equal(service.state(id).guide!.position!.offset, 0.3)
  assert.equal((await service.command(id, { type: 'sync' })).fileError, undefined)
  const cleared = notifications
  await move(0.4)
  db.close()
  assert.equal(first, 1)
  assert.equal(notifications, cleared + 1)
})

test('阅读翻页只写轻量位置记录，合并备份后仍可继续读，已归档书籍不写进度', async () => {
  const f = await setup()
  await f.plan()
  await f.write()
  const { db, id, api } = f
  const before = () => db.sql.prepare('SELECT data FROM guides WHERE book=?').get(id)?.data
  const text = before()
  const point = { chapter: 'c2', round: f.get().guide!.chapters[1].rounds![0].id, offset: 0.88 }
  const result = await api.position(id, point)
  assert.equal(result, undefined)
  assert.deepEqual(db.guide(id)?.position, point)
  assert.equal(before(), text)
  assert.equal(f.files.at(-1), 'progress')
  await api.position(id, { ...point, round: 'unknown' })
  assert.deepEqual(db.guide(id)?.position, point)
  await assert.rejects(api.position(id, { ...point, offset: 4 }))
  const bak = await saveSnapshot(db, f.root)
  const other = new Library(join(f.root, 'positions'))
  await mergeSnapshot(other, bak)
  assert.deepEqual(other.guide(id)?.position, point)
  other.close()
  db.change(id, { archived: true })
  await assert.rejects(api.position(id, point), /回收站/)
  db.close()
})

test('试读加选采用新的全书讲法，读者已改的讲法仍保留', async () => {
  for (const custom of ['按灯塔日志讲解', '']) {
    const { api, id, db, sources } = await setup()
    const analyze = (selection: string[]) => api.command(id, { type: 'analyze', sources, choice, selection })
    const trial = (await analyze(['c1'])).guide!.overview!.style
    assert.notEqual(trial, '故事线')
    await api.command(id, { type: 'write', weights: [3, 0, 0], total: 130, style: custom || trial, choice })
    const expanded = (await analyze(['c1', 'c2'])).guide!
    db.close()
    assert.equal(expanded.overview!.style, custom || '故事线')
  }
})

test('试读方案尚未写正文时可替换待加选范围，原范围仍可撤回，新概览不沿用临时讲法', async (t) => {
  const { db, id, api, sources, runner, sent } = await setup()
  t.after(() => db.close())
  const analyze = (selection: string[]) => api.command(id, { type: 'analyze', sources, choice, selection })
  const original = (await analyze(['c1'])).guide!
  const run = runner.run
  runner.run = async (req, notify) => {
    if (req.prompt.startsWith('页边·全书统筹')) throw Error('服务中断')
    return run(req, notify)
  }
  await analyze(['c1', 'c2'])
  const start = sent.length
  const pending = (await analyze(['c1', 'c3'])).guide!
  assert.deepEqual(pending.previousSelection, ['c1'])
  assert.deepEqual(pending.overview, original.overview)
  assert(pending.chapters.every((c) => c.plan))
  runner.run = run
  const calls = sent.length
  const restored = (await analyze(['c1'])).guide!
  assert.equal(sent.length, calls)
  assert.deepEqual(restored.overview, original.overview)
  const expanded = (await analyze(['c1', 'c3'])).guide!
  assert.equal(expanded.overview!.style, '故事线')
  assert.doesNotMatch(sent.slice(start).join('\n'), /第2章/)
})

test('讲解用 Claude，追问换 Codex，回答要求按本次选择生成并保存', async () => {
  const { api, id, db, plan, write, get } = await setup()
  await plan()
  await write()
  const g = get().guide!
  const r = g.chapters[0].rounds![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  const question = '听到了什么？'
  const expected = guideContext(g, db.content(id), focus, question, undefined, 'codex')
  const result = await api.command(id, {
    type: 'ask',
    focus,
    question,
    choice: { provider: 'codex', model: '' },
  })
  db.close()
  assert.equal(result.guide!.turns[0].context, expected.prompt)
})

test('按原书序号只试第二章，再加一章、补齐全书。试读稿、笔记和进度不变', async () => {
  const { api, id, db, sources, sent, get, root } = await setup()
  const analyze = (selection: string[]) => api.command(id, { type: 'analyze', sources, choice, selection })
  const generate = (weights: number[], total: number) =>
    api.command(id, { type: 'write', weights, total, choice, style: '从例子讲起' })
  await analyze(['c2'])
  const start = get().guide!
  assert.deepEqual(start.selection, ['c2'])
  assert.deepEqual(
    start.chapters.map((c) => c.plan?.budget),
    [undefined, Math.round(sources[1].chars / 5), undefined],
  )
  assert.equal(sent.length, 1)
  assert(!sent.join('\n').includes('第1章'))
  assert(!sent.join('\n').includes('第3章'))
  await generate([0, 4, 0], 156)
  const c = get().guide!.chapters[1]
  assert.deepEqual(
    get().guide!.chapters.map((x) => !!x.rounds),
    [false, true, false],
  )
  const r = c.rounds![0]
  const focus = {
    chapter: c.source.id,
    round: r.id,
    key: 'c2:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await api.position(id, { chapter: 'c2', round: r.id, offset: 0.72 })
  await api.command(id, { type: 'mark', focus })
  await api.command(id, { type: 'ask', focus, question: '说说其他章节里的港口', choice })
  const before = get().guide!
  const prior = sent.length
  await analyze(['c2', 'c3'])
  const next = get().guide!
  assert.equal(next.overview!.style, '从例子讲起')
  assert.deepEqual(next.chapters[1], c)
  assert.equal(next.chapters[2].plan?.budget, Math.round(sources[2].chars / 5))
  assert.equal(sent.length - prior, 2)
  assert(!sent.slice(prior).join('\n').includes('第1章'))
  await generate([0, 4, 3], 180)
  assert.equal(get().guide!.chapters[2].plan?.budget, 180)
  assert(!sent.join('\n').includes('第1章'))
  const keep = get().guide!.chapters[2]
  await analyze(['c1', 'c2', 'c3'])
  await generate([5, 4, 3], 177)
  const full = get().guide!
  assert(full.chapters.every((c) => c.rounds))
  assert.deepEqual(full.chapters[1].rounds![0].blocks, c.rounds![0].blocks)
  assert.deepEqual(full.chapters[2].rounds![0].blocks, keep.rounds![0].blocks)
  assert.deepEqual(
    full.chapters.map((c) => c.plan?.budget),
    [177, 156, 180],
  )
  assert.deepEqual(full.position, before.position)
  assert.deepEqual(full.marks, before.marks)
  assert.deepEqual(full.turns, before.turns)
  for (const tag of ['拆书分析', '逐章写作', '独立审校'])
    assert.equal(sent.filter((p) => p.startsWith('页边·' + tag)).length, 3)
  const bak = await saveSnapshot(db, root)
  const restored = new Library(join(root, 'restore-partial'))
  await mergeSnapshot(restored, bak)
  assert.deepEqual(restored.guide(id), full)
  restored.close()
  db.close()
})
test('拒绝空选、重复、伪造范围、覆盖完成稿和超范围重写，不向模型发送内容', async () => {
  const { api, db, id, sources, sent, get } = await setup()
  const analyze = (selection: string[]) => api.command(id, { type: 'analyze', sources, selection, choice })
  for (const selection of [[], ['c99'], ['c1', 'c1']]) await assert.rejects(analyze(selection))
  assert.equal(sent.length, 0)
  await analyze(['c2'])
  await assert.rejects(
    api.command(id, { type: 'write', weights: [3, 3, 3], choice, style: '论点式', total: 120 }),
  )
  await api.command(id, { type: 'write', weights: [0, 3, 0], choice, style: '论点式', total: 120 })
  const before = get().guide!
  const calls = sent.length
  await assert.rejects(analyze(['c3']))
  await assert.rejects(api.command(id, { type: 'rewrite', index: 0, budget: 40, choice }))
  await assert.rejects(
    api.command(id, {
      type: 'analyze',
      sources: sources.map((s, i) => (i === 1 ? { ...s, title: '新标题' } : s)),
      selection: ['c2', 'c3'],
      choice,
    }),
  )
  await assert.rejects(api.command(id, { type: 'analyze', sources, choice }))
  assert.equal(sent.length, calls)
  assert.deepEqual(get().guide, before)
  db.close()
})
test('待加选记录只接受真实的旧方案范围，必须包含所有旧稿并且是当前范围的真子集', async () => {
  const { db, id, api, sources, get } = await setup()
  await api.command(id, { type: 'analyze', sources, selection: ['c1', 'c2'], choice })
  await api.command(id, {
    type: 'write',
    only: 'c1',
    weights: [3, 3, 0],
    total: 240,
    style: '问题式',
    choice,
  })
  const guide = get().guide!
  db.close()
  const pending = {
    ...guide,
    preparing: true,
    selection: ['c1', 'c2', 'c3'],
    previousSelection: ['c1', 'c2'],
  }
  assert.deepEqual(guideRecord.parse(pending).previousSelection, ['c1', 'c2'])
  for (const previousSelection of [[], ['c1', 'c1'], ['c1', 'c3'], ['c2'], ['c1', 'c4'], pending.selection])
    assert.equal(guideRecord.safeParse({ ...pending, previousSelection }).success, false)
  for (const change of [
    { overview: undefined },
    { selection: undefined },
    { preparing: false },
    { selection: ['c1', 'c3'] },
  ])
    assert.equal(guideRecord.safeParse({ ...pending, ...change }).success, false)
})

test('加选概览失败并恢复备份，旧范围可续写和问答，离线撤回零调用，重新加选复用已通过的分析', async (t) => {
  const { db, id, api, sources, runner, sent, get, root } = await setup()
  t.after(() => db.close())
  const selection = ['c1', 'c2']
  const style = '问题式，从海上谜题讲起'
  const weights = [3, 4, 0]
  await api.command(id, { type: 'analyze', sources, selection, choice })
  await api.command(id, { type: 'write', only: 'c1', weights, total: 280, style, choice })
  const original = get().guide!
  const run = runner.run
  runner.run = async (req, notify) => {
    if (req.prompt.startsWith('页边·全书统筹')) throw Error('全书统筹中断')
    return run(req, notify)
  }
  const expand = { type: 'analyze' as const, sources, selection: ['c1', 'c2', 'c3'], choice }
  const interrupted = await api.command(id, expand)
  runner.run = run
  assert.match(interrupted.message ?? '', /全书统筹中断/)
  const other = new Library(join(root, 'recover-selection'))
  t.after(() => other.close())
  await mergeSnapshot(other, await saveSnapshot(db, root))
  other.change(id, { count: 3, indexed: 3 })
  other.index(id, db.content(id))
  const restored = new GuideService(other, runner, { async syncGuide() {} }, () => {}, {
    status: () => {
      throw Error('离线撤回不应读取模型配置')
    },
    run: async () => {
      throw Error('离线撤回不应运行模型')
    },
    cancel() {},
  })
  const pending = other.guide(id)!
  assert.deepEqual(pending.previousSelection, selection)
  assert.deepEqual(pending.overview, original.overview)
  assert.deepEqual(pending.chapters.slice(0, 2), original.chapters.slice(0, 2))
  assert(pending.chapters[2].plan)
  const before = sent.length
  await assert.rejects(restored.command(id, { type: 'rewrite', index: 2, budget: 120, choice }))
  await assert.rejects(restored.command(id, { type: 'write', weights: [0, 4, 4], total: 280, style, choice }))
  assert.equal(sent.length, before)
  const revised = await restored.command(id, { type: 'rewrite', index: 0, budget: 130, choice })
  assert.equal(revised.guide!.chapters[0].plan!.budget, 130)
  const r = revised.guide!.chapters[0].rounds![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await restored.command(id, { type: 'ask', focus, question: '请比较全书各章。', choice })
  const total = original.chapters[1].plan!.budget
  const written = await restored.command(id, { type: 'write', weights, total, style, choice })
  assert(written.guide!.chapters[1].rounds)
  assert.equal(written.guide!.chapters[1].plan!.budget, total)
  assert.equal(written.guide!.preparing, true)
  assert(!sent.slice(before).join('\n').includes('第3章'))
  const calls = sent.length
  const undone = await restored.command(id, {
    ...expand,
    selection: ['c2', 'c1'],
    choice: { provider: 'deepseek', model: 'deepseek/offline' },
  })
  assert.equal(sent.length, calls)
  assert.equal(undone.message, undefined)
  assert.equal(undone.guide!.preparing, undefined)
  assert.equal(undone.guide!.previousSelection, undefined)
  assert.deepEqual(undone.guide!.selection, selection)
  assert.deepEqual(undone.guide!.choice, choice)
  assert.deepEqual(undone.guide!.overview, original.overview)
  assert.deepEqual(undone.guide!.chapters, written.guide!.chapters)
  assert.equal(undone.guide!.turns.length, 1)
  const again = await restored.command(id, expand)
  assert.equal(again.message, undefined)
  assert.equal(again.guide!.previousSelection, undefined)
  assert.equal(again.guide!.overview!.style, style)
  assert.equal(sent.length - calls, 1)
  assert.match(sent.at(-1)!, /^页边·全书统筹/)
})

test('旧版本暂停中的加选记录没有原范围，只支持已完成稿重写，未知范围不混入问答', async (t) => {
  const { db, id, api, sources, get, sent } = await setup()
  t.after(() => db.close())
  await api.command(id, { type: 'analyze', sources, selection: ['c1'], choice })
  await api.command(id, { type: 'write', weights: [3, 0, 0], total: 120, style: '故事线', choice })
  const legacy = get().guide!
  legacy.preparing = true
  legacy.selection = ['c1', 'c3']
  legacy.chapters[2].plan = { ...legacy.chapters[0].plan!, summary: '未经统筹的新分析' }
  db.saveGuide(legacy)
  const before = sent.length
  await assert.rejects(api.command(id, { type: 'rewrite', index: 2, budget: 130, choice }))
  const revised = await api.command(id, { type: 'rewrite', index: 0, budget: 130, choice })
  assert.equal(revised.guide!.chapters[0].plan!.budget, 130)
  assert.equal(revised.guide!.preparing, true)
  const r = revised.guide!.chapters[0].rounds![0]
  const focus = {
    chapter: 'c1',
    round: r.id,
    key: 'c1:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await api.command(id, { type: 'ask', focus, question: '请比较全书各章。', choice })
  assert.doesNotMatch(sent.slice(before).join('\n'), /第3章|未经统筹的新分析/)
})

test('新增章节分析中暂停，备份恢复后不重做旧稿，也不会误生成未选章', async () => {
  const { api, db, id, sources, root, runner, sent, get } = await setup()
  await api.command(id, { type: 'analyze', sources, selection: ['c1'], choice })
  await api.command(id, { type: 'write', weights: [3, 0, 0], total: 140, style: '故事线', choice })
  const work = api.command(id, { type: 'analyze', sources, selection: ['c1', 'c3'], choice })
  await wait(6)
  await api.command(id, { type: 'pause' })
  await work
  assert.equal(get().guide!.preparing, true)
  assert.deepEqual(get().guide!.previousSelection, ['c1'])
  assert(get().guide!.chapters[0].rounds)
  const bak = await saveSnapshot(db, root)
  const other = new Library(join(root, 'resume'))
  await mergeSnapshot(other, bak)
  other.change(id, { count: 3, indexed: 3 })
  other.index(id, db.content(id))
  const restored = new GuideService(other, runner, { async syncGuide() {} }, () => {})
  await assert.rejects(
    restored.command(id, { type: 'write', weights: [3, 0, 3], choice, style: '故事线', total: 180 }),
  )
  await restored.command(id, { type: 'analyze', sources, selection: ['c1', 'c3'], choice })
  assert.equal(other.guide(id)!.previousSelection, undefined)
  await restored.command(id, { type: 'write', weights: [3, 0, 3], choice, style: '故事线', total: 180 })
  assert.deepEqual(
    other.guide(id)!.chapters.map((c) => !!c.rounds),
    [true, false, true],
  )
  assert(!sent.join('\n').includes('第2章'))
  assert.equal(sent.filter((p) => p.startsWith('页边·逐章写作')).length, 2)
  other.close()
  db.close()
})
test('已经分析整本书，方案页仍可只写一章，续写时保留剩余预算', async () => {
  const { api, db, id, plan, get, sent } = await setup()
  await plan()
  const cmd = { type: 'write' as const, weights: [2, 3, 5], total: 600, style: '从例子讲起', choice }
  const active = api.command(id, { ...cmd, only: 'c1' })
  await wait(6)
  assert.equal(get().progress?.total, 1)
  assert.equal(get().progress?.steps[0]?.index, 0)
  await active
  assert.deepEqual(
    get().guide!.chapters.map((c) => !!c.rounds),
    [true, false, false],
  )
  assert.equal(sent.filter((p) => p.startsWith('页边·逐章写作')).length, 1)
  await api.command(id, { ...cmd, only: 'c3', total: 480 })
  assert.deepEqual(
    get().guide!.chapters.map((c) => !!c.rounds),
    [true, false, true],
  )
  await api.command(id, { ...cmd, total: 180 })
  assert.deepEqual(
    get().guide!.chapters.map((c) => c.plan?.budget),
    [120, 180, 300],
  )
  assert.equal(sent.filter((p) => p.startsWith('页边·逐章写作')).length, 3)
  db.close()
})

test('DeepSeek 空回答或明确的材料或输出超限只暂停本章，授权、限流、余额和未知请求错误停止整队，均不自动重试', async (t) => {
  const deep = { provider: 'deepseek' as const, model: 'deepseek/test' }
  const { model } = deep
  for (const reason of ['blank', 'length', 'content', 'body', 413, 401, 402, 429, 400]) {
    await t.test(String(reason), async () => {
      const { db, id, runner, plan } = await setup(1)
      await plan()
      let requests = 0
      const client = new GuideDeepSeek({
        readConfig: () => 'DEFAULT_MODEL=' + model + '\nOPENROUTER_API_KEY=fake-test-key',
        fetch: async (_url, init) => {
          if (!requests++) {
            if (typeof reason === 'number') return new Response(null, { status: reason })
            if (reason === 'body') return new Response('x'.repeat(1024 * 1024 + 1))
            const finish_reason = reason === 'length' ? 'length' : 'stop'
            const content = reason === 'blank' ? '   ' : reason === 'content' ? '字'.repeat(150001) : '不完整'
            return Response.json({ model, choices: [{ finish_reason, message: { content } }] })
          }
          const prompt = JSON.parse(String(init?.body)).messages[0].content
          let content = ''
          await runner.run({ ...choice, id: String(requests), prompt }, (e) => {
            if (e.replace) content = e.replace
          })
          return Response.json({ model, choices: [{ finish_reason: 'stop', message: { content } }] })
        },
      })
      const service = new GuideService(db, runner, { async syncGuide() {} }, () => {}, client)
      const result = await service.command(id, {
        type: 'write',
        weights: [3, 4, 5],
        total: 600,
        choice: deep,
        style: '故事线',
        concurrency: 1,
      })
      db.close()
      const local = typeof reason === 'string' || reason === 413
      assert.equal(requests, local ? 5 : 1)
      assert.deepEqual(
        result.guide!.chapters.map((c) => !!c.rounds),
        [false, local, local],
      )
      assert.deepEqual(
        result.guide!.chapters.map((c) => !!c.error),
        [true, false, false],
      )
      assert.match(result.message ?? '', local ? /部分章节未完成/ : /模型调用中断/)
    })
  }
})

test('CLI 固定的材料和回答长度错误不阻断后文，超时仍停止全队', async () => {
  for (const error of [
    '回答过长，已停止',
    '问题或上下文过长，请缩小范围后重试',
    '本轮处理时间过长，请缩小范围后重试。',
  ]) {
    const { db, runner, plan, get } = await setup(1)
    const original = runner.run
    let requests = 0
    runner.run = async (req, notify) => {
      if (requests++) return original(req, notify)
      if (error.startsWith('问题')) throw Error(error)
      notify({ id: req.id, error })
    }
    await plan()
    const state = get()
    db.close()
    const local = !error.startsWith('本轮')
    assert.equal(requests, local ? 3 : 1)
    assert.deepEqual(
      state.guide!.chapters.map((c) => !!c.plan),
      [false, local, local],
    )
    assert.match(state.message ?? '', local ? /部分章节分析失败/ : /模型调用中断/)
  }
})

test('DeepSeek 独立于原书 CLI，拆书、审校和提问都用翻译模型，备份仅存公开型号', async () => {
  const { db, id, sources, root, runner, sent } = await setup()
  const deep = { provider: 'deepseek' as const, model: 'deepseek/deepseek-v4.1-flash-test' }
  const selection = ['c2']
  const invoked: string[] = []
  const client = {
    status: () => ({ ready: true, model: deep.model }),
    async run(key: string, prompt: string, expected: string) {
      assert.equal(expected, deep.model)
      invoked.push(key)
      let output = ''
      await runner.run({ id: key, prompt, ...choice }, (e) => {
        if (e.replace) output = e.replace
      })
      return { output, actualModel: expected }
    },
    cancel() {},
  }
  const service = new GuideService(
    db,
    {
      run: async () => {
        throw Error('不得调用 CLI')
      },
      cancel() {},
    },
    { async syncGuide() {} },
    () => {},
    client,
  )
  await assert.rejects(
    service.command(id, {
      type: 'analyze',
      choice: { ...deep, model: 'deepseek/other' },
      selection,
      sources,
    }),
  )
  await assert.rejects(
    service.command(id, { type: 'analyze', choice: { ...deep, model: 'other/secret' }, selection, sources }),
  )
  assert.equal(invoked.length, 0)
  await service.command(id, { type: 'analyze', selection, sources, choice: deep })
  await service.command(id, { type: 'write', weights: [0, 4, 0], total: 140, style: '论点式', choice: deep })
  const r = db.guide(id)!.chapters[1].rounds![0]
  const focus = {
    chapter: 'c2',
    round: r.id,
    key: 'c2:r',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await service.command(id, { type: 'ask', focus, question: '船靠什么找到港口？', choice: deep })
  assert.equal(new Set(invoked).size, 4)
  assert.equal(sent.length, 4)
  assert.equal(db.guide(id)!.turns[0].model, deep.model)
  const dest = new Library(join(root, 'other'))
  await mergeSnapshot(dest, await saveSnapshot(db, root))
  assert.deepEqual(dest.guide(id)!.choice, deep)
  assert.deepEqual(dest.guide(id)!.selection, selection)
  dest.close()
  db.close()
})

test('并行写作后章先完成，随后暂停也保留正确的概念首次出现位置及同步文件', async () => {
  const f = await setup(3)
  await f.plan()
  const early = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const run = f.runner.run
  const firstDone = Promise.withResolvers<void>(),
    secondDone = Promise.withResolvers<void>()
  f.runner.run = async (req, notify) => {
    if (req.prompt.startsWith('页边·独立审校')) {
      const header = req.prompt
        .split('\n')
        .find((line) => line.startsWith('{"book"') && line.includes('"part":'))
      const { order } = JSON.parse(header!)
      if (order === 1) await early.promise
      if (order === 3) await late.promise
    }
    await run(req, notify)
  }
  const written = new Map<number, string>()
  const service = new GuideService(
    f.db,
    f.runner,
    {
      async syncGuide(g, action) {
        const indices =
          action === 'all' ? g.chapters.map((_, i) => i) : typeof action === 'number' ? [action] : []
        for (const i of indices) {
          const value = g.chapters[i].rounds?.[0].concepts[0].kind
          if (value) {
            written.set(i, value)
            if (i === 1) secondDone.resolve()
            if (i === 0) firstDone.resolve()
          }
        }
      },
    },
    () => {},
  )
  const op = service.command(f.id, { type: 'write', choice, weights: [3, 3, 3], total: 600, style: '故事线' })
  await secondDone.promise
  assert.equal(written.get(1), 'new')
  early.resolve()
  await firstDone.promise
  await service.command(f.id, { type: 'pause' })
  late.resolve()
  const after = await op
  assert.match(after.message ?? '', /暂停/)
  assert.deepEqual(
    after.guide!.chapters.map((c) => c.rounds?.[0].concepts[0].kind),
    ['new', 'known', undefined],
  )
  assert.equal(written.get(1), 'known')
  f.db.close()
})

test('单窗口标记直接返回结果，无需广播导致额外全书读取', async () => {
  let notices = 0
  const { db, id, plan, api } = await setup(2, () => notices++)
  try {
    await plan()
    const focus = { key: 'c1:r1:r', chapter: 'c1', round: 'r1', title: '听觉', text: '船员', refs: [] }
    notices = 0
    const result = await api.command(id, { type: 'mark', focus })
    assert.equal(result.guide?.marks.length, 1)
    assert.equal(notices, 0)
  } finally {
    db.close()
  }
})

test('已生成的书可单独保存问答模型与并发，不重新生成，不改正文和笔记', async () => {
  const { db, id, plan, api, write, sent, get } = await setup()
  try {
    await plan()
    await write()
    const before = get().guide!,
      n = sent.length
    const choice = { provider: 'codex' as const, model: 'test' }
    const change = { type: 'settings' as const, choice, concurrency: 2 }
    const answer = await api.command(id, change)
    assert.equal(sent.length, n)
    assert.deepEqual(answer.guide, { ...before, choice, concurrency: 2, updated: answer.guide?.updated })
    await assert.rejects(api.command(id, { ...change, concurrency: 7 }))
    assert.equal(get().guide?.concurrency, 2)
  } finally {
    db.close()
  }
})

test('待审稿仅留在本地检查点。重新启动继续时只补审校，通过后不留临时稿', async () => {
  const { db, id, runner, sources, sent } = await setup()
  const memory: string[] = []
  const files = {
    async syncGuide(g: import('../src/core/guide').Guide) {
      memory.push(JSON.stringify(g))
    },
  }
  const interrupted = new GuideService(
    db,
    {
      async run(req, notify) {
        if (req.prompt.startsWith('页边·独立审校')) throw Error('校稿时离线')
        return runner.run(req, notify)
      },
      cancel() {},
    },
    files,
    () => {},
  )
  await interrupted.command(id, { type: 'analyze', sources, selection: ['c1'], choice })
  const cmd = { type: 'write' as const, weights: [3, 0, 0], total: 140, style: '故事线', choice }
  const failed = await interrupted.command(id, cmd)
  assert.match(failed.message || '', /校稿时离线/)
  assert.equal(failed.guide?.chapters[0].rounds, undefined)
  assert.doesNotMatch(memory.join(''), /船员通过钟声/)
  assert.doesNotMatch(JSON.stringify(failed), /船员通过钟声/)
  const cached = () => db.sql.prepare('SELECT data FROM guide_batches WHERE book=?').all(id)
  const pending = cached()
  assert.equal(pending.length, 1)
  assert.doesNotMatch(JSON.stringify(pending), /页边·逐章|overview|正文总目标|提问材料|私人提问/)
  interrupted.shutdown()
  const restored = new GuideService(db, runner, files, () => {})
  const before = sent.length
  const result = await restored.command(id, cmd)
  assert.deepEqual(
    sent.slice(before).map((s) => s.split('\n')[0]),
    ['页边·独立审校'],
  )
  assert.match(result.guide!.chapters[0].rounds![0].blocks[0].text, /船员通过钟声/)
  assert.equal(cached().length, 0)
  db.close()
})

test('本章收到空答案只标出该章，后两章继续分析，不为空白内容自动扣第二次额度', async () => {
  const { db, id, sources, runner, sent } = await setup()
  let calls = 0
  const service = new GuideService(
    db,
    {
      async run(req, notify) {
        if (!calls++) {
          notify({ id: req.id, replace: '  ' })
          notify({ id: req.id, done: true })
          return
        }
        return runner.run(req, notify)
      },
      cancel() {},
    },
    { async syncGuide() {} },
    () => {},
  )
  const result = await service.command(id, { type: 'analyze', sources, choice, concurrency: 1 })
  assert.equal(calls, 3)
  assert.equal(sent.length, 2)
  assert.match(result.guide!.chapters[0].error || '', /没有收到/)
  assert(result.guide!.chapters.slice(1).every((c) => c.plan))
  db.close()
})

test('磁盘导出不占用模型工位，单路分析连续领取任务并在收尾前等待所有文件', async () => {
  const { db, id, sources, runner, sent } = await setup()
  const release = Promise.withResolvers<void>()
  let drained = false
  const api = new GuideService(
    db,
    runner,
    {
      async syncGuide() {
        await release.promise
      },
    },
    () => {},
  )
  const job = api.command(id, { type: 'analyze', sources, choice, concurrency: 1 }).then(() => {
    drained = true
  })
  for (let n = 0; n < 75 && sent.length < 3; n++) await wait(6)
  const count = sent.length
  const early = drained
  release.resolve()
  await job
  assert(count >= 3)
  assert.equal(early, false)
  assert.equal(drained, true)
  db.close()
})

test('移除未写章节后新统筹中断，保留自己填写的讲法，可重写已读章节，不夹带旧概览', async () => {
  const { db, id, sources, api, get, sent } = await setup()
  await api.command(id, { type: 'analyze', sources, selection: ['c1', 'c2'], choice })
  await api.command(id, {
    type: 'write',
    weights: [3, 3, 0],
    total: 260,
    only: 'c1',
    style: '按行船的先后次序',
    choice,
  })
  const off = new GuideService(
    db,
    {
      async run() {
        throw Error('模拟离线')
      },
      cancel() {},
    },
    { async syncGuide() {} },
    () => {},
  )
  const result = await off.command(id, { type: 'analyze', sources, selection: ['c1', 'c3'], choice })
  assert.match(result.message || '', /离线/)
  assert.deepEqual(result.guide?.overview, { style: '按行船的先后次序', summary: '', glossary: [] })
  const n = sent.length
  const after = await api.command(id, { type: 'rewrite', index: 0, budget: 160, choice })
  assert.equal(after.guide?.chapters[0].plan?.budget, 160)
  assert.equal(get().guide?.overview?.style, '按行船的先后次序')
  assert.doesNotMatch(sent.slice(n).join(''), /一场浓雾|第2章|第3章|视线受阻/)
  db.close()
})

test('尚未写正文时缩选，保存的自定义讲法原样保留，即使保留章与原范围没有交集', async (t) => {
  for (const selection of [['c2'], ['c3']]) {
    const { db, id, sources, api } = await setup()
    t.after(() => db.close())
    await api.command(id, { type: 'analyze', sources, selection: ['c1', 'c2'], choice })
    const style = '先讲小故事，再梳理线索。\n每章末尾提出一个问题。'
    await api.command(id, { type: 'savePlan', style, weights: [3, 3, 0], total: 245, choice })
    const after = await api.command(id, { type: 'analyze', sources, selection, choice })
    assert.equal(after.guide!.overview?.style, style, selection.toString())
    assert.equal(after.guide!.styleSource, 'custom')
    assert.ok(after.guide!.overview?.summary)
    assert.equal(after.guide!.preparing, undefined)
    assert.ok(!after.guide!.chapters.some((c) => c.rounds))
  }
})

test('纯缩选后重做概览被中断，已获批的未写章解锁，能从备份恢复后续写并忽略移除章', async (t) => {
  const { db, id, sources, api, plan, root, runner, sent } = await setup()
  t.after(() => db.close())
  await plan()
  const style = '先讲事件，再拆概念'
  await api.command(id, { type: 'write', only: 'c1', style, weights: [3, 3, 3], total: 390, choice })
  const run = runner.run
  runner.run = async (req, notify) => {
    if (req.prompt.startsWith('页边·全书统筹')) throw Error('模拟概览断线')
    return run(req, notify)
  }
  const after = await api.command(id, { type: 'analyze', sources, selection: ['c1', 'c2'], choice })
  assert.match(after.message || '', /模拟概览断线/)
  assert.equal(after.guide!.preparing, undefined)
  assert.deepEqual(after.guide!.overview, { style, summary: '', glossary: [] })
  const snapshot = await saveSnapshot(db, root)
  const other = new Library(join(root, 'shrink-recovery'))
  t.after(() => other.close())
  await mergeSnapshot(other, snapshot)
  other.change(id, { count: 3, indexed: 3 })
  other.index(id, db.content(id))
  const restored = new GuideService(other, runner, { async syncGuide() {} }, () => {})
  const n = sent.length
  await assert.rejects(restored.command(id, { type: 'rewrite', index: 2, budget: 130, choice }))
  const result = await restored.command(id, {
    type: 'write',
    only: 'c2',
    style,
    weights: [3, 3, 0],
    total: 130,
    choice,
  })
  assert.ok(result.guide?.chapters[1].rounds?.length)
  assert.doesNotMatch(sent.slice(n).join(''), /第3章|一场浓雾|视线受阻/)
})

test('删章并加选后概览失败，旧方案仅解锁交集，不能暗中批准新分析', async (t) => {
  const { db, id, sources, api, runner } = await setup()
  t.after(() => db.close())
  await api.command(id, { type: 'analyze', sources, selection: ['c1', 'c2'], choice })
  const style = '对话式'
  await api.command(id, { type: 'savePlan', style, weights: [3, 4, 0], total: 245, choice })
  const run = runner.run
  runner.run = async (req, notify) => {
    if (req.prompt.startsWith('页边·全书统筹')) throw Error('概览离线')
    return run(req, notify)
  }
  const after = await api.command(id, { type: 'analyze', sources, selection: ['c2', 'c3'], choice })
  assert.equal(after.guide?.preparing, true)
  assert.deepEqual(after.guide?.previousSelection, ['c2'])
  assert.deepEqual(after.guide?.overview, { style, summary: '', glossary: [] })
  assert.ok(after.guide?.chapters[2].plan)
  await assert.rejects(
    api.command(id, { type: 'write', only: 'c3', style, weights: [0, 0, 3], total: 130, choice }),
  )
  const result = await api.command(id, {
    type: 'write',
    only: 'c2',
    style,
    weights: [0, 3, 0],
    total: 130,
    choice,
  })
  assert.ok(result.guide?.chapters[1].rounds?.length)
  assert.deepEqual(result.guide?.previousSelection, ['c2'])
})

test('排队序号只列出本次尚未开始的真实章节，跳过未选和已有分析，单章写作及暂停时为空', async (t) => {
  const { db, id, sources, api, get } = await setup()
  t.after(() => db.close())
  await api.command(id, { type: 'analyze', sources, selection: ['c2'], choice })
  const extend = api.command(id, {
    type: 'analyze',
    sources,
    selection: ['c1', 'c2', 'c3'],
    choice,
    concurrency: 1,
  })
  await wait(0)
  const first = get()
  await extend
  assert.deepEqual(first.active, [0])
  assert.deepEqual(first.progress?.queued, [2])
  const write = {
    type: 'write' as const,
    style: '故事线',
    weights: [3, 3, 3],
    total: 390,
    choice,
    concurrency: 1,
  }
  const single = api.command(id, { ...write, only: 'c2' })
  await wait(0)
  const second = get()
  await single
  assert.deepEqual(second.active, [1])
  assert.deepEqual(second.progress?.queued, [])
  const rest = api.command(id, write)
  await wait(0)
  const approved = get()
  const pause = await api.command(id, { type: 'pause' })
  await rest
  assert.deepEqual(approved.progress?.queued, [2])
  assert.deepEqual(pause.progress?.queued, [])
})

test('分析结束立即统筹，不等待首批导出，但最后提交和暂停退出仍等待所有在途文件', async (t) => {
  for (const pause of [false, true]) {
    const { db, id, sources, runner, sent } = await setup()
    t.after(() => db.close())
    const gate = Promise.withResolvers<void>()
    let ready = false
    const order: string[] = []
    let tail = gate.promise
    const service = new GuideService(
      db,
      runner,
      {
        syncGuide(g, action) {
          tail = tail.then(() => {
            order.push(String(action) + '-' + (g.overview ? '统筹' : '分析'))
          })
          return tail
        },
      },
      () => {},
    )
    const job = service.command(id, { type: 'analyze', sources, choice, concurrency: 1 }).then((res) => {
      ready = true
      return res
    })
    for (let i = 0; i < 80 && !sent.some((p) => p.startsWith('页边·全书统筹')); i++) await wait(6)
    const overview = sent.some((p) => p.startsWith('页边·全书统筹'))
    if (pause) service.stopActive()
    await wait(40)
    const early = ready
    gate.resolve()
    const result = await job
    assert.ok(overview)
    assert.equal(early, false)
    assert.deepEqual(order, ['all-分析', '0-分析', '1-分析', '2-分析', ...(pause ? [] : ['all-统筹'])])
    assert.equal(!!result.guide?.overview, !pause)
    if (pause) assert.match(result.message || '', /暂停/)
  }
})
