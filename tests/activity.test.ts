import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { calendar, ReadingClock } from '../src/core/activity'
const dates = ['2024-12-29', '2024-12-30', '2024-12-31', '2025-01-01', '2025-01-03']
const records = [
  ...dates.map((day) => ({ book: 'a', day, seconds: 60 })),
  { book: 'b', day: dates[4], seconds: 110 },
]
test('daily reading counts across books, year boundaries, missed days, leap days and goal settings', () => {
  const report = calendar(records, new Date(2025, 0, 3, 23, 57), 2)
  assert.equal(report.today, '2025-01-03')
  assert.equal(report.total, 410)
  assert.equal(report.current, 1)
  assert.equal(report.best, 4)
  assert.equal(report.goals, 1)
  assert.equal(report.days, 5)
  assert.equal(report.week.at(-1)?.seconds, 170)
  assert.equal(report.week[5].seconds, 0)
  assert.equal(report.month.length, 31)
  assert.equal(report.month[3].future, true)
  assert.equal(calendar(records, new Date(2025, 0, 2), 0).current, 4)
  assert.equal(calendar(records, new Date(2025, 0, 5), 0).current, 0)
  assert.equal(calendar([], new Date(2024, 1, 29), 0).month[28].day, '2024-02-29')
})
test('the clock preserves small fractions, stops on blur, excludes idle minutes and does not double count repeated events', () => {
  const clock = new ReadingClock(0, true)
  assert.equal(clock.step(1200, 'flush'), 1)
  assert.equal(clock.step(2950, 'blur'), 1)
  assert.equal(clock.step(10000, 'flush'), 0)
  assert.equal(clock.step(50000, 'focus'), 0)
  assert.equal(clock.step(50100, 'flush'), 1)
  let observed = 0
  for (let i = 1; i <= 12; i++) observed += clock.step(50100 + i * 15000, 'flush')
  assert.equal(observed, 119)
  assert.equal(clock.step(230101, 'activity'), 0)
  assert.equal(clock.step(231101, 'flush'), 1)
  assert.equal(clock.step(831101, 'flush'), 0)
})
