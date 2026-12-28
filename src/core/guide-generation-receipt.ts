import type { Guide, GuideCheckpoint, GuideRound } from './guide'
import type { Passage } from './types'

type Job = {
  offset: number
  startBatch: number
  steps: { target: number; batch: Passage[] }[]
  task: Pick<GuideRound, 'title' | 'topic'>[]
}
type Packet = { identities: string[] }
export type ReceiptStep = { blocks: number; keys: string[] }
const checksum = /^[a-f0-9]{64}$/

// The body survives longer than the optional draft cache (including in
// backups). Keep the request digests in memory only. Never copy a prompt or
// unpublished source into a receipt.
export function receiptStep(
  parts: ReceiptStep[],
  stamp: GuideCheckpoint['stamp'],
  packet: Packet,
  count: number,
) {
  if (!stamp) return
  try {
    const keys = packet.identities.map((k) => stamp(k))
    if (keys.every((k) => checksum.test(k))) parts.push({ blocks: count, keys })
  } catch {
    // An unavailable checksum never invalidates a freshly verified answer.
  }
}

function content(rounds: GuideRound[]) {
  return rounds.map((r) => [
    r.id,
    r.topic,
    r.title,
    r.topicIntro,
    r.blocks.map((b) => [
      b.title,
      b.text,
      b.extra,
      b.refs.map((x) => [x.section, x.title, x.start, x.end, x.text, x.ocr, x.prefix, x.suffix]),
    ]),
    // finishGuide updates these labels as earlier chapters arrive.
    r.concepts.map((c) => [c.name, c.meaning, c.kind === 'known' ? 'new' : c.kind]),
  ])
}
export function receipt(
  guide: Guide,
  index: number,
  job: Job,
  rounds: GuideRound[],
  parts: ReceiptStep[],
  stamp: GuideCheckpoint['stamp'],
) {
  if (!stamp || parts.length !== job.steps.length) return
  try {
    const { choice } = guide
    const c = guide.chapters[index].source
    const key = stamp(
      JSON.stringify([
        guide.book,
        choice.provider,
        choice.model,
        choice.effort,
        index,
        c.id,
        c.title,
        c.first,
        c.from,
        c.last,
        c.to,
        job.startBatch,
        job.offset,
        parts,
        content(rounds),
      ]),
    )
    if (checksum.test(key)) return 'v1.' + parts.map((x) => x.blocks).join(',') + '.' + key
  } catch {
    // A bad or unavailable digest never certifies a persisted prefix.
  }
}

// A checksum is not a trust boundary. Independently validate the published
// anchors against this exact edition's permitted source range.
function exact(ref: Passage, batch: Passage[]) {
  if (ref.note || ref.image || ref.source || !ref.text.trim() || ref.end - ref.start !== ref.text.length)
    return false
  return batch.some(
    (p) =>
      p.section === ref.section &&
      p.title === ref.title &&
      !!p.ocr === !!ref.ocr &&
      ref.start >= p.start &&
      ref.end <= p.end &&
      p.text.slice(ref.start - p.start, ref.end - p.start) === ref.text,
  )
}
function included(round: GuideRound, batch: Passage[]) {
  return (
    round.blocks.length >= 1 &&
    round.blocks.length <= 18 &&
    round.blocks.some((b) => !b.extra && b.refs.length) &&
    round.blocks.every(
      (b) =>
        b.title.length <= 180 &&
        b.text.trim() &&
        b.text.length <= 4000 &&
        (b.extra || b.refs.length > 0) &&
        b.refs.length <= 8 &&
        b.refs.every((r) => exact(r, batch)),
    )
  )
}

export function readPublished(
  guide: Guide,
  index: number,
  job: Job,
  stamp: GuideCheckpoint['stamp'],
  build: (piece: number, previous: GuideRound[]) => Packet,
  offTarget: (actual: number, target: number) => boolean,
) {
  const c = guide.chapters[index]
  const partial = c.partial
  const saved = partial?.receipts?.[String(job.startBatch)]
  if (!stamp || !partial || !saved || saved.length > 72 + 4 * job.steps.length) return
  const [version, sizes, digest, ...extra] = saved.split('.')
  if (version !== 'v1' || !sizes || !checksum.test(digest) || extra.length) return
  const counts = sizes.split(',').map(Number)
  const multiple = job.steps.length > 1
  if (
    counts.length !== job.steps.length ||
    counts.some((n) => !Number.isInteger(n) || n < 1 || n > 18 * job.task.length)
  )
    return
  const rounds = partial.rounds.slice(job.offset, job.offset + job.task.length)
  if (
    rounds.length !== job.task.length ||
    rounds.some(
      (r, i) =>
        r.id !== c.source.id + '-r' + (job.offset + i + 1) ||
        r.title !== job.task[i].title ||
        r.topic !== job.task[i].topic ||
        (r.topicIntro?.length ?? 0) > 600 ||
        r.concepts.length > 36 * job.steps.length ||
        r.concepts.some(
          (t) => !t.name.trim() || !t.meaning.trim() || t.name.length > 100 || t.meaning.length > 260,
        ),
    )
  )
    return
  const parts: ReceiptStep[] = []
  const previous: GuideRound[] = []
  let offset = 0
  for (const [i, step] of job.steps.entries()) {
    const current = multiple
      ? [{ ...rounds[0], blocks: rounds[0].blocks.slice(offset, offset + counts[i]) }]
      : rounds
    if (current.some((r) => !included(r, step.batch))) return
    const blocks = current.flatMap((r) => r.blocks)
    if (blocks.length !== counts[i]) return
    const chars = blocks.reduce((n, b) => n + Array.from(b.text.replace(/\s/gu, '')).length, 0)
    if (offTarget(chars, step.target)) return
    receiptStep(parts, stamp, build(i, previous), blocks.length)
    if (multiple) {
      offset += counts[i]
      if (!i) previous.push(current[0])
      else previous[0].blocks.push(...blocks)
    }
  }
  if (multiple && offset !== rounds[0].blocks.length) return
  if (receipt(guide, index, job, rounds, parts, stamp) !== saved) return
  return { rounds: structuredClone(rounds), receipt: saved }
}
