import { z } from 'zod'
import { relocate } from './provenance'
import type { GuideRound } from './guide'
import type { Passage } from './types'
import { segments } from './reading'

type Row = { id: number; n: number; text: string; ocr?: boolean }

// 'n' still identifies the larger old source, for saved quote-based drafts.
// An id identifies a single local span even when that text occurs twice.
// No model computes offsets. Keep every character in the material sent for review.
export function evidenceTable(batch: Passage[]) {
  const sources: Row[] = []
  const spans: Passage[] = []
  for (const [i, p] of batch.entries()) {
    const pieces = segments(p.text, 160)
    if (pieces.length > 1 && pieces.at(-1)!.text.length < 16) {
      const last = pieces.pop()!
      pieces.at(-1)!.text += last.text
    }
    for (const piece of pieces) {
      const start = p.start + piece.start
      const { text } = piece
      spans.push({ ...p, text, start, end: start + text.length })
      sources.push({ id: spans.length, n: i + 1, text, ...(p.ocr ? { ocr: true } : {}) })
    }
  }
  return { spans, sources, materials: JSON.stringify({ sources }) }
}

// The plan already knows both headings. Avoid asking a model to repeat them
// and never allow a returned heading to alter the approved order.
export function withHeadings(value: unknown, task: Pick<GuideRound, 'title' | 'topic'>[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('rounds' in value) ||
    !Array.isArray(value.rounds) ||
    value.rounds.length !== task.length
  )
    return value
  return {
    ...value,
    rounds: value.rounds.map((r: unknown, i: number) =>
      r && typeof r === 'object' ? { ...r, ...task[i] } : r,
    ),
  }
}

const line = (max: number) => z.string().trim().min(1).max(max)
const title = line(180)
const concepts = z
  .array(
    z.object({
      name: line(100),
      meaning: line(260),
      kind: z.enum(['new', 'known', 'mentioned', 'extra']).default('new'),
    }),
  )
  .max(36)
export const chapter = z.object({
  rounds: z
    .array(
      z.object({
        topic: title,
        title,
        topicIntro: z.string().trim().max(600).optional(),
        blocks: z
          .array(
            z.object({
              title: z.string().trim().max(180).default(''),
              text: line(4000),
              extra: z.boolean().optional(),
              refs: z
                .array(
                  z.union([
                    z.object({ n: z.number().int().positive(), quote: line(300) }),
                    z.number().int().positive(),
                  ]),
                )
                .max(8)
                .default([]),
            }),
          )
          .min(1)
          .max(18),
        concepts: concepts.default([]),
      }),
    )
    .min(1)
    .max(24),
  skipped: z.string().trim().max(600).optional(),
})
export type Draft = z.infer<typeof chapter>

type Position = { round: number; block: number }
type Ref = Draft['rounds'][number]['blocks'][number]['refs'][number]
const position = z.number().int().positive()
const ids = z.array(position).max(8)
const repairProofs = z.strictObject({
  proofs: z
    .array(z.strictObject({ round: position, block: position, refs: ids.min(1) }))
    .min(1)
    .max(432),
})
const coordinates = ({ round, block }: Position) => round + '/' + block

// Send back only the paragraphs that failed. A repair cannot edit their prose,
// add a missing paragraph, move a reference to another paragraph or mark a
// statement as the reader's own aside to avoid supplying evidence.
export class MissingEvidence extends Error {
  constructor(
    message: string,
    private draft: Draft,
    private failed: Position[],
  ) {
    super(message)
  }
  prompt(materials: string) {
    const rows = this.failed.map(({ round, block }) => ({
      round,
      block,
      text: this.draft.rounds[round - 1].blocks[block - 1].text,
    }))
    return [
      '逐段对照本批原文，核实以下段落的完整含义和限制条件。仅为确有依据的段落补齐出处。若找不到依据则返回空数组，不可猜测。',
      '按原来的 round 与 block 编号逐项返回 {"proofs":[{"round":1,"block":1,"refs":[3]}]}。refs 只填 sources 的 id，至多八项。不修改正文。不返回其他段落或说明。',
      JSON.stringify({ rows }),
      materials,
    ].join('\n')
  }
  apply(v: unknown) {
    const { proofs } = repairProofs.parse(v)
    const remaining = new Set(this.failed.map(coordinates))
    const result = structuredClone(this.draft)
    for (const proof of proofs) {
      if (!remaining.delete(coordinates(proof))) throw Error('补引文的段落位置无效。')
      result.rounds[proof.round - 1].blocks[proof.block - 1].refs = proof.refs
    }
    if (remaining.size) throw Error('仍缺少原文出处。')
    return result
  }
}

function evidence(ref: Ref, batch: Passage[], spans?: Passage[]) {
  if (typeof ref === 'number') {
    const span = spans?.[ref - 1]
    if (!span?.text.trim()) throw Error('原文编号无效，请引用本批 sources 的 id。')
    return span
  }
  const { n, quote } = ref
  const p = batch[n - 1]
  if (!p || quote.replace(/\s/gu, '').length < Math.min(4, p.text.replace(/\s/gu, '').length))
    throw Error('引文编号或长度有误，请从本批对应的原文中选句。')
  const hit = relocate({ ...p, start: -1, end: -1, text: quote }, p.text)
  if (!hit) throw Error('引文在材料 ' + n + ' 中缺失或重复，请截取较长的连续原句，勿改写。')
  return { ...p, start: p.start + hit.start, end: p.start + hit.end, text: p.text.slice(hit.start, hit.end) }
}

export function verifiedDraft(draft: Draft, batch: Passage[], count: number, spans?: Passage[]) {
  if (draft.rounds.length !== count) throw Error('请按提纲顺序恰好写 ' + count + ' 轮。')
  const failures: Position[] = []
  let reason = ''
  const rounds = draft.rounds.map((round, ri) => {
    const blocks = round.blocks.map((block, bi) => {
      const refs: Passage[] = []
      try {
        for (const ref of block.refs) {
          const hit = evidence(ref, batch, spans)
          if (!refs.some((r) => r.section === hit.section && r.start === hit.start && r.end === hit.end))
            refs.push(hit)
        }
        if (!block.extra && !refs.length) throw Error('作者观点缺少原文出处，请补充 refs。')
      } catch (e) {
        const message =
          '第' + (ri + 1) + '轮第' + (bi + 1) + '段，' + (e instanceof Error ? e.message : '引文有误。')
        if (!spans) throw Error(message)
        reason ||= message
        failures.push({ round: ri + 1, block: bi + 1 })
      }
      return { ...block, refs }
    })
    if (!blocks.some((b) => !b.extra)) throw Error('每轮至少需要一段有出处的原文讲解。')
    return { ...round, blocks }
  })
  if (failures.length) throw new MissingEvidence(reason, draft, failures)
  return { rounds, skipped: draft.skipped }
}

const correction = z.strictObject({
  ok: z.literal(false),
  patches: z
    .array(
      z.union([
        z.strictObject({
          round: position,
          block: position,
          title: z.string().trim().max(180).optional(),
          text: line(4000),
          refs: ids,
          extra: z.boolean().optional(),
        }),
        z
          .strictObject({
            round: position,
            concepts: concepts.optional(),
            topicIntro: z.string().trim().max(600).optional(),
          })
          .refine((v) => v.concepts !== undefined || v.topicIntro !== undefined),
      ]),
    )
    .min(1)
    .max(456),
})
const approval = z.strictObject({ ok: z.literal(true) })

// Addresses are one-based within this draft. Apply all replacements to a
// private copy, then send it back through the normal size and provenance checks.
export function reviewedDraft(writer: Draft, value: unknown) {
  if (value && typeof value === 'object' && 'ok' in value) {
    if (value.ok === true) {
      approval.parse(value)
      return writer
    }
    if ('patches' in value) {
      const { patches } = correction.parse(value)
      const revised = structuredClone(writer)
      const used = new Set<string>()
      for (const patch of patches) {
        const round = revised.rounds[patch.round - 1]
        const id = patch.round + '/' + ('block' in patch ? patch.block : 'meta')
        if (!round || used.has(id)) throw Error('审校修改位置越界或重复。')
        used.add(id)
        if ('block' in patch) {
          const entry = round.blocks[patch.block - 1]
          if (!entry) throw Error('审校段落不存在。')
          entry.text = patch.text
          entry.refs = patch.refs
          if (patch.title !== undefined) entry.title = patch.title
          if (patch.extra !== undefined) entry.extra = patch.extra
        } else {
          if (patch.concepts) round.concepts = patch.concepts
          if (patch.topicIntro !== undefined) round.topicIntro = patch.topicIntro
        }
      }
      return revised
    }
    // A compatible full replacement is useful for large structural edits.
    if (value.ok === false && 'rounds' in value) return value
  }
  throw Error('请按约定返回审校结果。')
}

const combined = z.strictObject({
  reviews: z.array(z.object({ id: z.literal([1, 2]) }).passthrough()).length(2),
})

// The outer envelope must account for both independent verdicts. Internal
// payloads are validated separately so one bad correction cannot cost both.
export function pairedVerdicts(value: unknown) {
  const { reviews } = combined.parse(value)
  if (reviews[0].id === reviews[1].id) throw Error('合审编号重复。')
  const result: unknown[] = []
  for (const { id, ...verdict } of reviews) result[id - 1] = verdict
  return result
}
