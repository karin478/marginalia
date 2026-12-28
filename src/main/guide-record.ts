import { z } from 'zod'
import { id, index, key, long, ratio, short } from './records'
import { levels } from '../core/types'
import { guideMaxConcurrency } from '../core/guide'
import { modelID } from '../core/models'
import { deepSeekModelID } from './guide-deepseek'

const choice = z.union([
  z.strictObject({
    provider: z.enum(['claude', 'codex']),
    model: z.union([z.literal(''), z.string().regex(modelID)]),
    effort: z.enum(levels).optional(),
  }),
  z.strictObject({ provider: z.literal('deepseek'), model: z.string().regex(deepSeekModelID) }),
])
const concurrency = z.number().int().min(0).max(guideMaxConcurrency).optional()
const selection = z
  .array(key)
  .min(1)
  .max(5000)
  .refine((ids) => new Set(ids).size === ids.length)
const source = z.strictObject({
  id: key,
  title: short,
  first: index,
  last: index,
  from: index,
  to: index.optional(),
  chars: index.positive(),
})
const topics = z.array(z.object({ title: short, rounds: z.array(short), part: index.optional() }))
const depth = z.literal([5, 10, 20]).optional()
const plan = z.object({
  summary: short,
  approach: short.optional(),
  weight: z.number().min(0).max(5),
  budget: index,
  topics,
  layout: z.literal('stream').optional(),
  depth,
  fullTopics: topics.optional(),
})
const refs = z
  .array(
    z.object({
      section: index,
      title: short,
      text: long,
      start: index,
      end: index,
      ocr: z.boolean().optional(),
      prefix: short.optional(),
      suffix: short.optional(),
    }),
  )
  .max(120)
const blocks = z.array(z.object({ title: short, text: long, extra: z.boolean().optional(), refs })).min(1)
const pieces = z.array(
  z.object({
    id: key,
    topic: short,
    topicIntro: short.optional(),
    title: short,
    blocks,
    concepts: z.array(
      z.object({ name: short, meaning: short, kind: z.enum(['new', 'known', 'mentioned', 'extra']) }),
    ),
  }),
)
export const guidePosition = z.object({ chapter: key, round: key, offset: ratio })
const focus = z.object({
  chapter: key,
  round: key,
  key: z.string().min(1).max(500),
  title: short,
  text: long,
  refs,
})
const chapter = z.object({
  source,
  plan: plan.optional(),
  rounds: pieces.min(1).optional(),
  partial: z
    .object({
      rounds: pieces,
      done: index,
      total: index.positive(),
      drafts: index.optional(),
      receipts: z.record(z.string().regex(/^(0|[1-9]\d{0,7})$/), z.string().max(4096)).optional(),
    })
    .optional(),
  expansions: z.record(key, blocks).optional(),
  skipped: long.optional(),
  error: short.optional(),
})
function validPreview(c: z.infer<typeof chapter>) {
  const p = c.partial
  if (p) {
    if (
      c.rounds ||
      !c.plan?.budget ||
      !c.plan.weight ||
      p.done + (p.drafts ?? 0) > p.total ||
      (!p.done && p.rounds.length)
    )
      return false
    // A published prefix is the only version exposed to the reader. A
    // later, out-of-order result may advance done but cannot create a gap.
    if (p.rounds.length > c.plan.topics.reduce((n, t) => n + t.rounds.length, 0)) return false
    if (!p.rounds.every((r, i) => r.id === c.source.id + '-r' + (i + 1))) return false
    if (
      p.receipts &&
      (Object.keys(p.receipts).length > p.rounds.length ||
        Object.keys(p.receipts).some((k) => Number(k) >= p.total))
    )
      return false
  }
  if (c.expansions) {
    const available = new Set((p?.rounds ?? c.rounds ?? []).map((r) => r.id))
    if (!Object.keys(c.expansions).every((k) => available.has(k))) return false
  }
  return true
}
const total = index.positive().max(10000000)
export const guideRecord = z
  .object({
    book: id,
    title: short,
    updated: index,
    choice,
    concurrency,
    selection: selection.optional(),
    previousSelection: selection.optional(),
    styleSource: z.enum(['trial', 'book', 'custom']).optional(),
    preparing: z.boolean().optional(),
    position: guidePosition.optional(),
    overview: z.object({ style: short, summary: long, glossary: z.array(short) }).optional(),
    chapters: z.array(chapter).min(1).max(5000),
    marks: z.array(focus.extend({ created: index })),
    turns: z.array(
      focus.extend({
        created: index,
        id: key,
        question: long,
        answer: long,
        model: short,
        context: long,
        parent: key.optional(),
      }),
    ),
  })
  .refine((g) => {
    const ids = g.selection && new Set(g.selection)
    if (ids && g.chapters.filter((c) => ids.has(c.source.id)).length !== ids.size) return false
    if (g.previousSelection) {
      if (!ids || !g.preparing || !g.overview || g.previousSelection.length >= ids.size) return false
      const previous = new Set(g.previousSelection)
      if (g.previousSelection.some((id) => !ids.has(id))) return false
      if (g.chapters.some((c) => (previous.has(c.source.id) ? !c.plan : !!(c.rounds || c.partial))))
        return false
    }
    return g.chapters.every(
      (c, i) =>
        c.source.id === 'c' + (i + 1) &&
        c.source.first <= c.source.last &&
        (c.source.first !== c.source.last || c.source.to === undefined || c.source.to > c.source.from) &&
        (!i ||
          g.chapters[i - 1].source.last < c.source.first ||
          (g.chapters[i - 1].source.last === c.source.first &&
            (g.chapters[i - 1].source.to ?? Infinity) <= c.source.from)) &&
        (!(c.rounds || c.partial) || (c.plan && (!ids || ids.has(c.source.id)))) &&
        validPreview(c) &&
        (!g.overview || g.preparing || (ids && !ids.has(c.source.id)) || c.plan),
    )
  })
export const guideCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['get', 'pause', 'sync', 'stopAnswer']) }),
  z.strictObject({
    type: z.literal('analyze'),
    concurrency,
    sources: z.array(source).min(1).max(5000),
    selection: selection.optional(),
    choice,
  }),
  z.strictObject({
    type: z.enum(['write', 'savePlan']),
    concurrency,
    depth,
    weights: z.array(index.max(5)).max(5000),
    only: key.optional(),
    total,
    choice,
    style: short.trim().min(1).max(500),
  }),
  z.strictObject({ type: z.literal('rewrite'), index, budget: total, choice, concurrency }),
  z.strictObject({ type: z.literal('prioritize'), index }),
  z.strictObject({ type: z.literal('expand'), index, round: key.optional(), choice }),
  z.strictObject({ type: z.literal('settings'), choice, concurrency }),
  z.strictObject({ type: z.literal('mark'), focus }),
  z.strictObject({
    type: z.literal('ask'),
    focus,
    question: z.string().trim().min(1).max(6000),
    parent: key.optional(),
    choice,
  }),
])
