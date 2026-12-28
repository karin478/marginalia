import type { GuideTiming, GuidePhase, GuideDuration } from '../core/guide'

const empty = (): GuideDuration => ({ count: 0, ms: 0 })

// One clock per generation, retained only for the open application. No prompt,
// passage, credential, account or model output may enter the timing snapshot.
export class GuideClock {
  private totals = { queue: empty(), analysis: empty(), writing: empty(), review: empty(), retry: empty() }
  private active = new Set<{ stage: GuidePhase; started: number }>()
  private first?: number
  constructor(
    private readonly since: number,
    private readonly now: () => number = Date.now,
  ) {}
  start(stage: GuidePhase, queued: number) {
    const row = { stage, started: this.now() }
    this.active.add(row)
    this.totals.queue.ms += Math.max(0, row.started - queued)
    this.totals.queue.count++
    return () => {
      if (!this.active.delete(row)) return
      this.totals[stage].ms += Math.max(0, this.now() - row.started)
      this.totals[stage].count++
    }
  }
  opened() {
    this.first ??= Math.max(0, this.now() - this.since)
  }
  snapshot(): GuideTiming {
    const oldest = this.active.values().next().value
    const { queue, analysis, writing, review, retry } = this.totals
    return {
      queue: { ...queue },
      analysis: { ...analysis },
      writing: { ...writing },
      review: { ...review },
      retry: { ...retry },
      elapsedMs: Math.max(0, this.now() - this.since),
      ...(this.first != null ? { firstMs: this.first } : {}),
      ...(oldest ? { oldest: { ...oldest } } : {}),
    }
  }
}
