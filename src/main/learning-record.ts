import { z } from 'zod'
import { levels } from '../core/types'
import { parseReaderUrl } from '../core/links'
import { anchorKey, type Space } from '../core/learning'
import { conceptLimit } from '../core/concepts'

const id = z.uuid()
const name = z.string().trim().min(1).max(400)
const text = z.string().max(2000000)
const xy = { x: z.number().min(-10000000).max(10000000), y: z.number().min(-10000000).max(10000000) }
const refs = z
  .array(
    z.strictObject({
      space: id,
      node: id,
      name,
      text: z.string().max(40000),
      trimmed: z.boolean().optional(),
    }),
  )
  .max(25)
const origin = z.strictObject({
  at: id.optional(),
  snapshot: z.boolean().optional(),
  source: id.optional(),
  quote: z.string().max(16000).optional(),
  offset: z.int().nonnegative().optional(),
})
const turn = z.strictObject({
  id,
  focus: origin.extend({ quote: z.string().min(1).max(16000) }).optional(),
  created: z.int().nonnegative(),
  question: z.string().min(1).max(23000),
  answer: text,
  provider: z.enum(['codex', 'claude']),
  effort: z.enum(levels).optional(),
  model: z.string().max(200),
  actualModel: z.string().max(500).optional(),
  web: z.boolean().optional(),
  state: z.enum(['done', 'pending', 'error']),
  error: z.string().max(4000).optional(),
  refs,
  material: id.optional(),
  trimmed: z.boolean().optional(),
})
const topic = z.strictObject({
  id,
  parent: id.optional(),
  origin: origin.optional(),
  name,
  turns: z.array(turn),
  forkDrafts: z.array(z.strictObject({ origin, draft: z.string().max(23000), refs })).optional(),
  draft: z.string().max(23000),
  refs,
  done: z.boolean(),
  unread: z.boolean().optional(),
  fold: z.boolean(),
  insight: text,
  material: id.optional(),
  concept: z.string().min(1).max(conceptLimit).optional(),
  xy: z.strictObject(xy).optional(),
  position: z.number().nonnegative().optional(),
})
const record = z.strictObject({
  id,
  rev: z.int().nonnegative(),
  active: id,
  modified: z.int().nonnegative(),
  // Up to 0.26 a canvas could be saved in an outline or a two-page view.
  view: z.enum(['map', 'outline', 'compare']).transform(() => 'map' as const),
  nodes: z.array(topic).min(1).max(100000),
  materials: z.array(
    z.strictObject({
      id,
      title: name,
      text,
      url: z
        .string()
        .refine((s) => !!parseReaderUrl(s))
        .optional(),
    }),
  ),
  links: z.array(z.strictObject({ id, from: id, space: id, to: id, label: z.string().max(64) })),
  cards: z.array(z.strictObject({ ...xy, id, body: z.string().max(8000) })),
  free: z.boolean(),
  archived: z.boolean().optional(),
})
// Each root is independent. A child must follow its parent in insertion order,
// which rules out cycles and lets us validate every fork against that parent's completed turns.
function valid(s: Space) {
  const materials = new Set(s.materials.map((m) => m.id))
  const topics = new Set<string>(),
    turns = new Map<string, string>()
  if (materials.size !== s.materials.length) return false
  for (const n of s.nodes) {
    if (topics.has(n.id) || !!n.parent !== !!n.origin) return false
    if (n.parent && !topics.has(n.parent)) return false
    if (n.origin?.at && turns.get(n.origin.at) !== n.parent) return false
    if (n.origin?.source && !materials.has(n.origin.source)) return false
    if (n.material && !materials.has(n.material)) return false
    for (const t of n.turns) {
      if (turns.has(t.id) || (t.material && !materials.has(t.material))) return false
      if (t.focus) {
        const { at, source } = t.focus
        if (!at && !source) return false
        if (at && turns.get(at) !== n.id) return false
        if (source && !materials.has(source)) return false
      }
      turns.set(t.id, t.state === 'done' ? n.id : '')
    }
    if (n.forkDrafts) {
      const seen = new Set<string>()
      for (const d of n.forkDrafts) {
        if (d.origin.at && turns.get(d.origin.at) !== n.id) return false
        if (d.origin.source && !materials.has(d.origin.source)) return false
        const key = anchorKey(d.origin)
        if (seen.has(key)) return false
        seen.add(key)
      }
    }
    topics.add(n.id)
  }
  return (
    topics.has(s.active) &&
    s.links.every((l) => topics.has(l.from) && (l.space !== s.id || (l.to !== l.from && topics.has(l.to)))) &&
    new Set(s.links.map((l) => l.id)).size === s.links.length &&
    new Set(s.cards.map((c) => c.id)).size === s.cards.length
  )
}
export const learningRecord = record.refine(valid, '学习空间引用无效，未覆盖原记录。')
