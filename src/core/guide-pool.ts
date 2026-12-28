import { guideMaxConcurrency } from './guide'

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > guideMaxConcurrency) throw Error('无效的拆书并发数。')
}

// At most 'limit' workers pull from the source. Never leave a sibling running
// after a failure has escaped to the caller, even if it is still being reviewed.
export async function mapGuideParts<T, R>(
  items: readonly T[],
  concurrency: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  checkLimit(concurrency)
  const results = new Array<R>(items.length)
  let next = 0
  let failed: { reason: unknown } | undefined
  const work = async () => {
    while (!failed && next < items.length) {
      const i = next++
      try {
        results[i] = await run(items[i], i)
      } catch (reason) {
        failed ??= { reason }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, work))
  if (failed) throw failed.reason
  return results
}

type Priority = 'normal' | 'review' | 'reader'
type Waiting = {
  chapter: number
  priority: Priority
  since: number
  start: () => Promise<void>
  reject: (error: Error) => void
}

// One per generation, shared by every chapter, analysis batch, writer and reviewer.
// Pick the least occupied chapter first. A lone long chapter can still fill all slots.
export class GuideRequestPool {
  private queue: Waiting[] = []
  private byChapter = new Map<number, number>()
  private active = 0
  private pending = false
  private stopped?: Error

  private target: number
  private foreground?: number
  private dispatched = 0
  private nextReserved = 0
  private samples = new Map<Priority, number[]>()
  private successes = 0
  private stalls = 0
  private cooldown = 0
  constructor(
    limit: number,
    private readonly adaptive = false,
    private readonly now: () => number = Date.now,
  ) {
    checkLimit(limit)
    this.target = limit
  }
  get limit() {
    return Math.max(this.target, this.active)
  }
  prioritize(chapter: number) {
    this.foreground = chapter
  }

  // Timing a queued request would mistake local contention for model latency.
  // Compare only like stages and ignore tiny requests, including local replies.
  private observe(kind: Priority, elapsed: number, success: boolean) {
    if (!this.adaptive || this.stopped || kind === 'reader' || elapsed < 1000) return
    if (!success) {
      this.successes = 0
      return
    }
    const history = this.samples.get(kind) ?? []
    const median = history.slice().sort((a, b) => a - b)[Math.floor(history.length / 2)]
    const slow = history.length >= 3 && elapsed > Math.max(30000, 2.25 * median)
    history.push(elapsed)
    if (history.length > 9) history.shift()
    this.samples.set(kind, history)
    if (this.cooldown > 0) {
      this.cooldown--
      return
    }
    if (slow) {
      this.successes = 0
      if (++this.stalls >= 2 && this.target > 2) {
        this.target--
        this.stalls = 0
        this.cooldown = 2 * this.target
      }
      return
    }
    this.stalls = 0
    if (!this.queue.length || this.target === guideMaxConcurrency) {
      this.successes = 0
      return
    }
    if (++this.successes >= 2 * this.target) {
      this.target++
      this.successes = 0
      this.cooldown = 2
    }
  }

  private take() {
    // Bounded priority: a steady supply of reviews may not starve other chapters.
    const rank = (item: Waiting, load: number) => {
      // With four active chapters there may already be 16 old calls. Reserve
      // one slot per wave for them, leaving room for a fresh review or jump.
      if (this.dispatched >= this.nextReserved && this.dispatched - item.since >= 2 * guideMaxConcurrency)
        return 8
      if (item.priority === 'reader') return 6
      const focused = item.chapter === this.foreground && load === 0
      return (focused ? 3 : 0) + (item.priority === 'review' ? 1 : 0)
    }
    let first = 0,
      best = -1,
      occupied = Infinity
    for (const [i, item] of this.queue.entries()) {
      const load = this.byChapter.get(item.chapter) ?? 0
      const score = rank(item, load)
      if (score > best || (score === best && load < occupied)) {
        first = i
        best = score
        occupied = load
      }
      if (score === 8) break
    }
    if (best === 8) this.nextReserved = this.dispatched + Math.max(2, this.target)
    this.dispatched++
    return this.queue.splice(first, 1)[0]
  }

  run<T>(chapter: number, task: () => Promise<T>, priority: Priority = 'normal'): Promise<T> {
    if (this.stopped) return Promise.reject(this.stopped)
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        chapter,
        priority,
        since: this.dispatched,
        reject,
        start: async () => {
          const start = this.now()
          let ok = false
          try {
            resolve(await task())
            ok = true
          } catch (e) {
            reject(e)
          } finally {
            this.observe(priority, this.now() - start, ok)
            this.active--
            const left = this.byChapter.get(chapter)! - 1
            if (left) this.byChapter.set(chapter, left)
            else this.byChapter.delete(chapter)
            this.schedule(true)
          }
        },
      })
      this.schedule()
    })
  }

  stop(reason: string) {
    this.stopped ??= Error(reason)
    for (const item of this.queue.splice(0)) item.reject(this.stopped)
  }

  private schedule(refill = false) {
    if (this.pending || !this.queue.length || this.active >= this.target) return
    this.pending = true
    // Group the first wave across chapters. On refill let the reply pass through
    // validation and abort sibling retries before sending any queued material.
    const defer = refill ? setImmediate : queueMicrotask
    defer(() => {
      this.pending = false
      while (this.queue.length && this.active < this.target) {
        const item = this.take()
        this.active++
        this.byChapter.set(item.chapter, (this.byChapter.get(item.chapter) ?? 0) + 1)
        void item.start()
      }
    })
  }
}
