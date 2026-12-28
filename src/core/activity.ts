import type { Day } from './types'
export function localDate(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
const shift = (d: Date, offset: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, 12)
export function calendar(records: Day[], now: Date, goal = 0, focus = now) {
  const today = localDate(now)
  const seconds = new Map<string, number>()
  let total = 0
  for (const d of records) {
    if (d.seconds <= 0 || d.day > today) continue
    total += d.seconds
    seconds.set(d.day, (seconds.get(d.day) ?? 0) + d.seconds)
  }
  const keys = [...seconds.keys()].sort()
  let previous = '',
    current = 0,
    best = 0,
    goals = 0
  for (const day of keys) {
    const [y, m, d] = day.split('-').map(Number)
    current = previous === localDate(new Date(y, m - 1, d - 1, 12)) ? current + 1 : 1
    if (goal && seconds.get(day)! >= goal * 60) goals++
    previous = day
    best = Math.max(best, current)
  }
  if (previous < localDate(shift(now, -1))) current = 0
  const info = (date: Date) => {
    const day = localDate(date)
    const amount = seconds.get(day) ?? 0
    return { day, seconds: amount, date, future: day > today, met: goal > 0 && amount >= goal * 60 }
  }
  const week = Array.from({ length: 7 }, (_, i) => info(shift(now, i - 6)))
  const month = Array.from(
    { length: new Date(focus.getFullYear(), focus.getMonth() + 1, 0).getDate() },
    (_, i) => info(new Date(focus.getFullYear(), focus.getMonth(), i + 1, 12)),
  )
  return { today, total, week, month, days: keys.length, current, best, goals }
}

export class ReadingClock {
  private remainder = 0
  private activeUntil: number
  constructor(
    private previous: number,
    private visible: boolean,
  ) {
    this.activeUntil = previous + 120000
  }
  step(now: number, event: 'blur' | 'focus' | 'flush' | 'activity') {
    const delta = now - this.previous
    if (this.visible && delta >= 0 && delta < 60000)
      this.remainder += Math.max(0, Math.min(now, this.activeUntil) - this.previous)
    this.previous = now
    if (event === 'blur') this.visible = false
    if (event === 'focus') this.visible = true
    if (event === 'activity' || event === 'focus') this.activeUntil = now + 120000
    const seconds = Math.floor(this.remainder / 1000)
    this.remainder -= seconds * 1000
    return seconds
  }
}
