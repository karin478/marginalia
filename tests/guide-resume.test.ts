import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { GuideService } from '../src/main/guide-service'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import type { AgentRequest, AgentEvent } from '../src/core/types'

async function scenario(t: TestContext) {
  const fx = new FixtureFolders()
  const root = fx.make('yebian-resume-')
  const location = join(root, 'local')
  let db = new Library(location)
  const file = join(root, '临岸.txt')
  const text = Array.from(
    { length: 9000 },
    (_, i) => '第' + String(i).padStart(6, '0') + '处白浪靠近岸边，远处是雾中的码头。',
  )
    .join('')
    .slice(0, 142000)
  writeFileSync(file, text)
  const { id } = await db.ingest(file)
  db.change(id, { count: 1, indexed: 1 })
  db.index(id, [{ title: '渡口', text, section: 0 }])
  const sources = [{ id: 'c1', title: '渡口', first: 0, last: 0, from: 0, chars: text.length }]
  const choice = { provider: 'codex' as const, model: 'fixture' }
  const calls: string[] = []
  const held = new Map<string, () => void>()
  let throttle = ''
  let blocker = '',
    ready = Promise.withResolvers<void>(),
    reused = 0,
    drafts = 0
  const runner = {
    cancel(key: string) {
      held.get(key)?.()
    },
    async run(req: AgentRequest, notify: (e: AgentEvent) => void) {
      const lines = req.prompt.split('\n'),
        step = lines[0].slice(3)
      const head = lines.find((r) => r.startsWith('{"book"') && r.includes('"part":'))
      const part = head ? JSON.parse(head).part : 0
      const name = step + part
      calls.push(name)
      if (step === throttle) {
        if (part === 2) throw Error('模拟限流')
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      if (name === blocker) {
        await new Promise<void>((r) => held.set(req.id, r))
        held.delete(req.id)
        throw Error('暂停模拟')
      }
      let output: unknown
      if (step === '拆书分析')
        output = { summary: '归航' + part, weight: 3, topics: [{ title: '海浪', rounds: ['批次' + part] }] }
      else if (step === '全书统筹') output = { summary: '归航', style: '故事线', glossary: [] }
      else if (step === '逐章写作') {
        const first = JSON.parse(lines.at(-1)!).sources[0]
        const count = JSON.parse(lines.at(-2)!).target
        output = {
          rounds: [
            {
              topic: '海浪',
              title: '批次' + part,
              blocks: [
                {
                  title: '第' + part + '批',
                  text: '待审' + String(part) + '浪'.repeat(count - 3),
                  refs: [{ n: 1, quote: first.text.slice(0, 38) }],
                },
              ],
            },
          ],
        }
      } else if (step === '独立审校') {
        const draft = JSON.parse(lines.at(-2)!).draft
        const block = draft.rounds[0].blocks[0]
        block.text = block.text.replace('待审', '通过')
        output = { ok: false, ...draft }
      } else throw Error('意外请求')
      notify({ id: req.id, replace: JSON.stringify(output), done: true })
    },
  }
  const open = () =>
    new GuideService(db, runner, { async syncGuide() {} }, (_, a) => {
      const progress = a?.progress
      drafts = Math.max(drafts, progress?.resumedDrafts ?? 0)
      reused = Math.max(reused, progress?.reused ?? 0)
      if (progress?.steps.some((s) => s.completed === 3)) ready.resolve()
    })
  let api = open()
  t.after(() => {
    api.shutdown()
    db.close()
    fx.clean()
  })
  const reset = () => {
    blocker = ''
    throttle = ''
    ready = Promise.withResolvers<void>()
    calls.length = 0
    reused = 0
    drafts = 0
  }
  const restart = () => {
    api.shutdown()
    db.close()
    db = new Library(location)
    api = open()
    reset()
  }
  const analyze = (concurrency = 4, model = 'fixture') =>
    api.command(id, { type: 'analyze', sources, choice: { ...choice, model }, concurrency })
  const write = (concurrency = 4, style = '故事线') =>
    api.command(id, { type: 'write', choice, weights: [3], style, total: 2600, concurrency })
  const interrupt = async (step: '拆书分析' | '独立审校') => {
    reset()
    blocker = step + '2'
    const running = step === '拆书分析' ? analyze() : write()
    await ready.promise
    assert.equal(held.size, 1)
    await api.command(id, { type: 'pause' })
    const result = await running
    assert.match(result.message ?? '', /暂停/)
    assert.equal(held.size, 0)
    assert(!result.guide!.chapters[0].rounds)
    return result
  }
  const cache = () => db.sql.prepare('SELECT * FROM guide_batches WHERE book=?').all(id)
  const backup = async () => {
    const file = await saveSnapshot(db, root)
    const copy = new Library(join(root, 'copy'))
    try {
      await mergeSnapshot(copy, file)
      assert.deepEqual(copy.guide(id), db.guide(id))
      const table = copy.sql.prepare("SELECT name FROM sqlite_master WHERE name='guide_batches'").get()
      if (table) assert.equal(copy.sql.prepare('SELECT COUNT(*) AS n FROM guide_batches').get()!.n, 0)
    } finally {
      copy.close()
    }
  }
  return {
    calls,
    cache,
    analyze,
    write,
    restart,
    interrupt,
    backup,
    drafts: () => drafts,
    reused: () => reused,
    throttle: (stage: string) => {
      throttle = stage
    },
  }
}

test(
  '暂停后重开，从未完成的批次继续分析与写审，复用经过核对的最终稿，手调并发不造成重复付费',
  { timeout: 10000 },
  async (t) => {
    const f = await scenario(t)
    await f.interrupt('拆书分析')
    assert.equal(f.cache().length, 3)
    f.restart()
    const plan = await f.analyze(2)
    assert(!plan.message, plan.message)
    assert.deepEqual(f.calls, ['拆书分析2', '全书统筹0'])
    assert.equal(f.reused(), 3)
    assert.equal(f.cache().length, 0)
    const paused = await f.interrupt('独立审校')
    assert.equal(f.cache().length, 4)
    assert.equal(f.cache().filter((row) => String(row.data).includes('待审2')).length, 1)
    assert.equal(f.cache().filter((row) => String(row.data).includes('通过')).length, 3)
    assert.doesNotMatch(JSON.stringify(paused), /待审|第000051处|页边·逐章写作/)
    assert.doesNotMatch(JSON.stringify(f.cache()), /第000051处|页边·逐章写作/)
    await f.backup()
    f.restart()
    const done = await f.write(1)
    assert(!done.message, done.message)
    assert.equal(f.reused(), 3)
    assert.equal(f.drafts(), 1)
    assert.deepEqual(f.calls, ['独立审校2'])
    const rounds = done.guide!.chapters[0].rounds!
    assert.deepEqual(
      rounds.map((r) => r.blocks[0].text.slice(0, 3)),
      ['通过1', '通过2', '通过3', '通过4'],
    )
    assert.equal(f.cache().length, 0)
    assert.equal(done.guide!.marks.length, 0)
    assert.equal(done.guide!.turns.length, 0)
  },
)
test('换模型重新分析、换讲法重新写，不复用旧模型的检查点', { timeout: 10000 }, async (t) => {
  const f = await scenario(t)
  await f.interrupt('拆书分析')
  f.restart()
  const plan = await f.analyze(3, 'second-model')
  assert(!plan.message, plan.message)
  assert.equal(f.reused(), 0)
  assert.equal(f.calls.length, 5)
  assert.equal(f.cache().length, 0)
  await f.interrupt('独立审校')
  f.restart()
  const done = await f.write(2, '按论证次序讲')
  assert(!done.message, done.message)
  assert.equal(f.reused(), 0)
  assert.equal(f.calls.length, 8)
  assert.equal(f.cache().length, 0)
})

test('遇到限流不再派单，随后返回的合格分析和审校结果可复用', async (t) => {
  const f = await scenario(t)
  f.throttle('拆书分析')
  const analysis = await f.analyze()
  assert.match(analysis.message ?? '', /模拟限流/)
  assert.equal(f.calls.length, 4)
  assert.equal(f.cache().length, 3)
  f.restart()
  const plan = await f.analyze(2)
  assert(!plan.message, plan.message)
  assert.deepEqual(f.calls, ['拆书分析2', '全书统筹0'])
  f.restart()
  f.throttle('独立审校')
  const interrupted = await f.write()
  assert.match(interrupted.message ?? '', /模拟限流/)
  assert.equal(f.calls.length, 8)
  assert.equal(f.cache().length, 4)
  assert.equal(f.cache().filter((row) => String(row.data).includes('待审2')).length, 1)
  assert(!interrupted.guide!.chapters[0].rounds)
  f.restart()
  const result = await f.write()
  assert(!result.message, result.message)
  assert.equal(f.drafts(), 1)
  assert.equal(f.reused(), 3)
  assert.deepEqual(f.calls, ['独立审校2'])
  assert.deepEqual(
    result.guide!.chapters[0].rounds!.map((r) => r.blocks[0].text.slice(0, 3)),
    ['通过1', '通过2', '通过3', '通过4'],
  )
  assert.equal(f.cache().length, 0)
})
