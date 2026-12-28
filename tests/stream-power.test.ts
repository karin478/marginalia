import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GenerationPower } from '../src/main/generation-power'
test('a background generation has one temporary assertion, leaves the screen alone, and releases even id zero', () => {
  const calls: (string | number)[] = []
  let next = 0
  const lease = new GenerationPower({
    start: (t) => {
      calls.push(t)
      return next++
    },
    stop: (i) => {
      calls.push(i)
      return true
    },
  })
  lease.update(false)
  for (let i = 0; i < 200; i++) lease.update(true)
  assert.deepEqual(calls, ['prevent-app-suspension'])
  lease.update(false)
  lease.update(false)
  lease.update(true)
  lease.update(false)
  assert.deepEqual(calls, ['prevent-app-suspension', 0, 'prevent-app-suspension', 1])
})
test('system power hints are optional; errors cannot abort an already running write', () => {
  let attempts = 0
  const lease = new GenerationPower({
    start: () => {
      attempts++
      throw Error('not supported')
    },
    stop: () => false,
  })
  lease.update(true)
  lease.update(true)
  lease.update(false)
  assert.equal(attempts, 1)
})
