import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { GuideRequestPool } from '../src/core/guide-pool'
import { guideConcurrency } from '../src/core/guide'
const gate = () => {
  let go!: () => void
  const ready = new Promise<void>((r) => {
    go = r
  })
  return { go, ready }
}
test('a reader jumps ahead of background work, a review opens the requested chapter before the next writer', async () => {
  const p = new GuideRequestPool(1),
    hold = gate(),
    order: string[] = []
  const first = p.run(0, () => hold.ready)
  await tick()
  const put = (n: number, s: string, lane: 'normal' | 'review' | 'reader') =>
    p.run(
      n,
      async () => {
        order.push(s)
      },
      lane,
    )
  const next = [
    put(0, 'background', 'normal'),
    put(1, 'other review', 'review'),
    put(2, 'focused', 'normal'),
    put(2, 'ready', 'review'),
    put(0, 'reader', 'reader'),
  ]
  p.prioritize(2)
  hold.go()
  await Promise.all([first, ...next])
  assert.deepEqual(order, ['reader', 'ready', 'focused', 'other review', 'background'])
})
test('continuous foreground traffic cannot strand a waiting chapter or displace in-flight work', async () => {
  const p = new GuideRequestPool(1),
    hold = gate(),
    order: number[] = []
  const first = p.run(0, () => hold.ready)
  await tick()
  const pending = [1, ...Array(24).fill(2)].map((i) =>
    p.run(
      i,
      async () => {
        order.push(i)
      },
      i === 2 ? 'reader' : 'normal',
    ),
  )
  p.prioritize(2)
  await tick()
  assert.equal(order.length, 0)
  hold.go()
  await Promise.all([first, ...pending])
  assert.equal(order[0], 2)
  assert(order.indexOf(1) <= 10)
})
for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(
    provider + ' automatic scales with sustained load, backs off after repeated stalls, never exceeds four',
    async () => {
      let now = 0
      const p = new GuideRequestPool(guideConcurrency(provider), true, () => now)
      const running: ReturnType<typeof gate>[] = []
      const counts: number[] = []
      const calls = Array.from({ length: 44 }, (_, i) =>
        p.run(i % 6, async () => {
          const h = gate()
          running.push(h)
          counts.push(running.length)
          await h.ready
        }),
      )
      await tick()
      const wave = async (ms: number) => {
        now += ms
        running.splice(0).forEach((g) => g.go())
        await tick()
        await tick()
      }
      assert.equal(running.length, guideConcurrency(provider))
      for (let n = 0; n < 3; n++) await wave(32000)
      assert.equal(p.limit, 4)
      assert.equal(running.length, 4)
      await wave(160000)
      assert(p.limit < 4 && p.limit >= 2)
      while (running.length) await wave(35000)
      await Promise.all(calls)
      assert.equal(Math.max(...counts), 4)
    },
  )
}
test('manual limits and tiny automatic bursts remain fixed', async () => {
  for (const auto of [true, false]) {
    let now = 0
    const p = new GuideRequestPool(3, auto, () => now)
    const jobs = Array.from({ length: 36 }, (_, i) =>
      p.run(i % 5, async () => {
        now += auto ? 1 : 9000
        await tick()
      }),
    )
    await Promise.all(jobs)
    assert.equal(p.limit, 3)
  }
})

test('long backlogs reserve a slot for old writers without delaying an actionable review by a whole queue', async () => {
  const pool = new GuideRequestPool(4)
  const active: Array<ReturnType<typeof gate>> = []
  const order: string[] = []
  const work = (n: number, name: string, lane: 'normal' | 'review' | 'reader') =>
    pool.run(
      n,
      async () => {
        order.push(name)
        const hold = gate()
        active.push(hold)
        await hold.ready
      },
      lane,
    )
  const jobs = Array.from({ length: 24 }, (_, i) => work(i % 6, 'w' + i, 'normal'))
  const wave = async () => {
    active.splice(0).forEach((h) => h.go())
    await tick()
    await tick()
  }
  await tick()
  await wave()
  assert.equal(order.length, 8)
  const tail = order.length
  pool.prioritize(9)
  jobs.push(work(9, 'read', 'reader'), work(10, 'ready', 'review'))
  await wave()
  const front = order.slice(tail)
  while (active.length) await wave()
  await Promise.all(jobs)
  assert(front.includes('read') && front.includes('ready'), front.join(','))
  assert(front.some((n) => n.startsWith('w')))
})
