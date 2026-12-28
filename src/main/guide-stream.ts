import type { Guide, GuideChapter, GuideRound } from '../core/guide'
import { isDeepStrictEqual } from 'node:util'
import { countGuideBatches, replayGuideSlices, type GuideSlice } from '../core/guide-generation'
import { guidePassages } from '../core/guide-source'
import type { IndexEntry } from '../core/types'
import type { GuideBatchCache } from './guide-batch-cache'

type Replay = ReturnType<typeof replayGuideSlices>

function lengthOf(rounds: GuideRound[]) {
  let n = 0
  for (const r of rounds) for (const b of r.blocks) n += Array.from(b.text.replace(/\s/gu, '')).length
  return n
}

// The cache may contain later reviewed batches behind a gap. Keep them
// available to the job but only advance a chapter's readable prefix.
export class GuideStream {
  readonly total: number
  private pending = new Map<number, GuideSlice>()
  private drafts: Set<number>
  private prefix: GuideRound[] = []
  private receipts: Record<string, string> = {}
  private seen = new Set<number>()
  done = 0
  chars = 0
  constructor(replay: Replay) {
    this.total = replay.total
    this.drafts = new Set(replay.draftBatches)
    for (const s of replay.slices) this.take(s)
  }
  take(slice: GuideSlice) {
    if (this.seen.has(slice.batch)) return false
    this.seen.add(slice.batch)
    const n = slice.batches ?? 1
    for (let i = 0; i < n; i++) this.drafts.delete(slice.batch + i)
    this.done += n
    this.pending.set(slice.offset, slice)
    while (this.pending.has(this.prefix.length)) {
      const next = this.pending.get(this.prefix.length)!
      this.pending.delete(this.prefix.length)
      // Match the persisted JSON shape on the first read as well as on reopen.
      for (const round of next.rounds) if (round.topicIntro === undefined) delete round.topicIntro
      if (next.receipt) this.receipts[next.batch] = next.receipt
      this.prefix.push(...next.rounds)
      this.chars += lengthOf(next.rounds)
    }
    return true
  }
  covers(prior: GuideRound[]) {
    return (
      prior.length <= this.prefix.length &&
      prior.every((r, i) => {
        const next = this.prefix[i]
        return (
          r.id === next.id &&
          r.title === next.title &&
          r.topic === next.topic &&
          r.topicIntro === next.topicIntro &&
          isDeepStrictEqual(r.blocks, next.blocks) &&
          r.concepts.length === next.concepts.length &&
          r.concepts.every(
            (entry, k) => entry.name === next.concepts[k].name && entry.meaning === next.concepts[k].meaning,
          )
        )
      })
    )
  }
  // Never replace a visible passage with a shorter version if checkpoints
  // were evicted, the edition changed or a previous backup had no cache.
  apply(c: GuideChapter) {
    const prior = c.partial
    if (c.rounds) return false
    if (!this.done && !this.drafts.size) {
      if (!prior || prior.rounds.length) return false
      delete c.partial
      return true
    }
    if (prior) {
      if (prior.rounds.length > this.prefix.length) return false
      if (
        prior.rounds.length === this.prefix.length &&
        prior.done === this.done &&
        prior.total === this.total &&
        (prior.drafts ?? 0) === this.drafts.size &&
        isDeepStrictEqual(prior.receipts ?? {}, this.receipts)
      )
        return false
      if (!this.covers(prior.rounds)) return false
    }
    c.partial = {
      rounds: this.prefix.slice(),
      done: this.done,
      total: this.total,
      ...(this.drafts.size ? { drafts: this.drafts.size } : {}),
      ...(Object.keys(this.receipts).length ? { receipts: { ...this.receipts } } : {}),
    }
    return true
  }
}

export function previewChapter(
  guide: Guide,
  index: number,
  entries: IndexEntry[],
  cache: GuideBatchCache,
  cold = false,
) {
  const c = guide.chapters[index]
  if (c.rounds || !c.plan?.weight || !c.plan.budget || !guide.overview) return
  try {
    const refs = guidePassages(c.source, entries)
    if (cold && !c.partial)
      return new GuideStream({
        slices: [],
        drafts: 0,
        draftBatches: [],
        total: countGuideBatches(guide, index, refs),
      })
    return new GuideStream(
      replayGuideSlices(
        guide,
        index,
        refs,
        cache.forChapter('writing', index, () => {}),
      ),
    )
  } catch {
    // Incomplete indexing or a malformed plan is still reported by the real
    // writer, and must not prevent access to other readable chapters.
    return
  }
}
