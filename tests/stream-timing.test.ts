import test from 'node:test'
import assert from 'node:assert/strict'
import { GuideClock } from '../src/main/guide-clock'

test('排队独立计量，交叠请求分别计时，首次新内容只记录一次，旧快照不会随计时变化', () => {
  let time = 100
  const clock = new GuideClock(time, () => time)
  const stop1 = clock.start('writing', time)
  time = 120
  const stop2 = clock.start('review', 110)
  time = 140
  const one = clock.snapshot()
  assert.deepEqual(one.queue, { count: 2, ms: 10 })
  assert.deepEqual(one.oldest, { stage: 'writing', started: 100 })
  assert.equal(one.firstMs, undefined)
  assert.equal(one.writing.count, 0)
  stop1()
  clock.opened()
  assert.deepEqual(clock.snapshot().oldest, { stage: 'review', started: 120 })
  time = 240
  clock.opened()
  stop2()
  time = 260
  const stop3 = clock.start('retry', 160)
  time = 280
  stop3()
  const last = clock.snapshot()
  assert.deepEqual(last.queue, { count: 3, ms: 110 })
  assert.deepEqual(last.writing, { count: 1, ms: 40 })
  assert.deepEqual(last.review, { count: 1, ms: 120 })
  assert.deepEqual(last.retry, { count: 1, ms: 20 })
  assert.equal(last.oldest, undefined)
  assert.equal(last.firstMs, 40)
  assert.equal(last.elapsedMs, 180)
  assert.equal(one.queue.count, 2)
  assert.equal(one.writing.ms, 0)
})
test('系统时钟回拨时不报告负值', () => {
  const clock = new GuideClock(100, () => 50)
  const stop = clock.start('analysis', 90)
  stop()
  clock.opened()
  const summary = clock.snapshot()
  assert.equal(summary.analysis.ms, 0)
  assert.equal(summary.queue.ms, 0)
  assert.equal(summary.firstMs, 0)
  assert.equal(summary.elapsedMs, 0)
})
