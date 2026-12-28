import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { GuideRequestPool, mapGuideParts } from '../src/core/guide-pool'
import { guideConcurrency, guideMaxConcurrency } from '../src/core/guide'
import { analyzeChapter } from '../src/core/guide-generation'
import { guideCommand } from '../src/main/guide-record'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
test('三种模型的自动额度、手动选择与无效参数边界', () => {
  assert.equal(guideMaxConcurrency, 4)
  for (const provider of ['claude', 'codex', 'deepseek'] as const) {
    assert.equal(guideConcurrency(provider), provider === 'deepseek' ? 4 : 3)
    assert.equal(guideConcurrency(provider, 0), guideConcurrency(provider))
    for (const n of [1, 2, 3, 4]) assert.equal(guideConcurrency(provider, n), n)
  }
  const choice = { provider: 'claude', model: '' }
  const inputs = [
    {
      type: 'analyze',
      sources: [{ id: 'c1', title: '起雾', first: 0, last: 0, from: 0, chars: 300 }],
      choice,
    },
    { type: 'rewrite', index: 0, budget: 300, choice },
    ...['savePlan', 'write'].map((type) => ({ type, weights: [3], total: 300, style: '论点式', choice })),
  ]
  for (const input of inputs) {
    assert(guideCommand.safeParse(input).success)
    for (const concurrency of [0, 1, 2, 3, 4])
      assert(guideCommand.safeParse({ ...input, concurrency }).success)
    for (const concurrency of [-1, 0.5, 5, 50, NaN, '4', Infinity, null])
      assert(!guideCommand.safeParse({ ...input, concurrency }).success)
  }
  assert(!guideCommand.safeParse({ type: 'get', concurrency: 3 }).success)
})
test('同一层独立批次有界并发，乱序返回时按输入顺序合并', async () => {
  const waits = [deferred(), deferred(), deferred(), deferred()]
  const started: number[] = []
  const result = mapGuideParts([10, 20, 30, 40], 2, async (v, i) => {
    started.push(i)
    await waits[i].promise
    return v + i
  })
  await tick()
  assert.deepEqual(started, [0, 1])
  waits[1].resolve()
  await tick()
  assert.deepEqual(started, [0, 1, 2])
  waits[2].resolve()
  await tick()
  assert.deepEqual(started, [0, 1, 2, 3])
  waits[3].resolve()
  waits[0].resolve()
  assert.deepEqual(await result, [10, 21, 32, 43])
  assert.deepEqual(await mapGuideParts([], 1, async () => 0), [])
})
test('发生批次错误后不再领取新任务，待已运行任务结束才返回最早的错误', async () => {
  const gate = deferred()
  const started: number[] = []
  let finished = false
  const result = mapGuideParts([1, 2, 3, 4], 2, async (n) => {
    started.push(n)
    if (n === 1) {
      await gate.promise
      throw Error('较晚错误')
    }
    throw Error('首个错误')
  }).finally(() => {
    finished = true
  })
  const checked = assert.rejects(result, /首个错误/)
  await tick()
  assert.equal(finished, false)
  assert.deepEqual(started, [1, 2])
  gate.resolve()
  await checked
  assert.deepEqual(started, [1, 2])
})
test('三章共享全局上限，长章不能独占第一波，空出的请求位立即复用', async () => {
  const pool = new GuideRequestPool(3)
  const gates = Array.from({ length: 6 }, deferred)
  const starts: number[] = []
  const jobs = [0, 0, 0, 1, 2, 2].map((lane, i) =>
    pool.run(lane, async () => {
      starts.push(i)
      await gates[i].promise
      return i
    }),
  )
  await tick()
  assert.deepEqual(starts, [0, 3, 4])
  gates[4].resolve()
  await jobs[4]
  await tick()
  assert.equal(starts.length, 4)
  assert.equal(starts[3], 5)
  gates.forEach((g) => g.resolve())
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5])
})
test('暂停或服务中断时取消排队任务，禁止继续送出请求，已发送的有独立收尾', async () => {
  const pool = new GuideRequestPool(1)
  const gate = deferred()
  const started: number[] = []
  const run = (i: number) =>
    pool.run(i, async () => {
      started.push(i)
      await gate.promise
      return i
    })
  const op = run(0)
  const explicitlyRejected = [assert.rejects(run(1), /已暂停/), assert.rejects(run(2), /已暂停/)]
  await tick()
  pool.stop('已暂停')
  pool.stop('另一个错误')
  await Promise.all(explicitlyRejected)
  await assert.rejects(run(3), /已暂停/)
  gate.resolve()
  assert.equal(await op, 0)
  assert.deepEqual(started, [0])
})
test('两层并发不会相乘，所有控件以外的越界上限均会拒绝', async () => {
  for (const bad of [0, -1, 1.5, 5, Infinity, NaN]) {
    assert.throws(() => new GuideRequestPool(bad))
    await assert.rejects(mapGuideParts([1], bad, async () => 1))
  }
  const pool = new GuideRequestPool(4)
  let calls = 0,
    active = 0,
    peak = 0
  const result = await mapGuideParts([0, 1, 2, 3], 4, async (lane) =>
    mapGuideParts([0, 1, 2, 3, 4, 5], 4, async (part) =>
      pool.run(lane, async () => {
        calls++
        peak = Math.max(peak, ++active)
        await tick()
        active--
        return lane * 10 + part
      }),
    ),
  )
  assert.equal(calls, 24)
  assert.equal(peak, 4)
  assert.equal(result[2][4], 24)
})

test('同一章首次失败后可以修复，格式连续两次出错时不再下发另一批已经排队的重试', async () => {
  const text = '春汛时雾气弥漫，河边的渡船暂停通行。'.repeat(3900)
  const source = { id: 'c1', title: '渡口', first: 0, last: 0, from: 0, chars: text.length }
  const g = {
    book: 'b'.repeat(64),
    title: '试验',
    choice: { provider: 'codex' as const, model: '' },
    updated: 1,
    chapters: [{ source }],
    turns: [],
    marks: [],
  }
  const pool = new GuideRequestPool(2)
  const hold = deferred()
  const busy = pool.run(1, () => hold.promise)
  const sent: number[] = []
  try {
    await assert.rejects(
      analyzeChapter(
        g,
        0,
        [{ text, title: '渡口', start: 0, end: text.length, section: 0 }],
        (prompt, signal) =>
          pool.run(0, async () => {
            signal?.throwIfAborted()
            sent.push(Number(prompt.match(/"part":(\d+)/)?.[1]))
            return '{'
          }),
        undefined,
        2,
      ),
      /没有通过核对/,
    )
    assert.deepEqual(sent, [1, 2, 1])
  } finally {
    hold.resolve()
    await busy
  }
})
