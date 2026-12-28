import { z } from 'zod'
import { isFigure } from './figure'
export const id = z.string().regex(/^[a-f0-9]{64}$/)
export const short = z.string().max(4096)
export const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
export const long = z.string().max(4_000_000)
export const index = z.number().int().nonnegative()
const scanInput = z.strictObject({
  source: id,
  profile: z.enum(['smart', 'proof', 'detailed']).optional(),
  translation: z.enum(['chinese', 'bilingual']).optional(),
  language: z.enum(['zh', 'zh-Hant', 'en']),
  target: z.literal('zh-Hans').optional(),
  paired: z.boolean(),
})
const validTarget = (value: z.infer<typeof scanInput>) =>
  (value.target === undefined || value.language === 'en') &&
  (!value.translation || (!value.target && !value.paired))
export const scanOptions = scanInput.refine(validTarget)
const scanPages = z.array(index.positive()).max(10000)
const reportFields = {
  pages: index.positive().max(10000),
  variants: index,
  plates: index,
  retained: index.optional(),
  cost: z.number().nonnegative().optional(),
  translationModel: z
    .string()
    .regex(/^deepseek\/[a-zA-Z0-9._:-]{1,110}$/)
    .optional(),
  coverage: z.number().min(0).max(100).optional(),
  review: scanPages,
  alerts: scanPages,
}
const validPages = (r: import('../core/types').ScanReport) =>
  r.plates <= r.pages && [...r.review, ...r.alerts].every((n) => n <= r.pages)
export const scanReport = z.strictObject(reportFields).refine(validPages)
export const scanEdition = scanInput.extend(reportFields).refine(validTarget).refine(validPages)
import { validDrawing, drawingLimit, validItem } from '../core/journal'
const drawing = z.string().max(drawingLimit).refine(validDrawing, '白板数据无效，或含有不支持的嵌入内容。')
export const journalRow = z.strictObject({ book: id, body: long, drawing, modified: index })
export const journalItem = z
  .strictObject({
    id: key,
    kind: z.enum(['map', 'board']),
    name: short,
    file: short,
    content: z.string().max(drawingLimit),
  })
  .refine(validItem, '无效的笔记附件。请检查图表结构或文件名。')
export const journalPatch = z
  .strictObject({ body: long.optional(), drawing: drawing.optional(), item: journalItem.optional() })
  .refine((v) => v.body !== undefined || v.drawing !== undefined || v.item !== undefined)
export const ratio = z.number().min(0).max(1)
export const place = z.object({ start: index, section: index })
export const passage = place.extend({
  sourcePage: index.positive().optional(),
  edition: id.optional(),
  pinned: z.literal(true).optional(),
  coverage: z.enum(['page', 'screen']).optional(),
  image: z.string().refine(isFigure).optional(),
  title: short,
  end: index,
  text: long,
  ocr: z.boolean().optional(),
  prefix: short.optional(),
  suffix: short.optional(),
  note: long.optional(),
  noteType: short.optional(),
  source: id.optional(),
  sourceTitle: short.optional(),
})
export const replyRecord = z.object({
  provider: z.enum(['claude', 'codex']),
  quote: z.string().trim().min(1).max(4000),
})
export const deferredRecord = z
  .object({
    book: id,
    id: key,
    created: index,
    reply: replyRecord.optional(),
    question: z.string().trim().min(1).max(6000),
    refs: z.array(passage).min(1).max(12),
  })
  .refine(
    (q) =>
      q.refs.filter((r) => r.image).length <= 1 &&
      q.refs.every((r) => r.start <= r.end && (r.text.trim() || r.note?.trim() || r.image)) &&
      q.refs.reduce((n, r) => n + r.text.length + (r.note?.length ?? 0), 0) <= 12000,
  )

const deskSpan = passage
  .pick({
    section: true,
    start: true,
    end: true,
    title: true,
    edition: true,
    source: true,
    sourceTitle: true,
    ocr: true,
    sourcePage: true,
    text: true,
  })
  .extend({ text: z.string().min(1).max(60000) })
  .strict()
  .refine((p) => p.end > p.start && p.end < 1e9 && p.section < 9999999)
const person = z.strictObject({
  id: key,
  names: z.string().min(1).max(200),
  excluded: z
    .array(z.string().regex(/^\d{1,8}-\d{1,10}$/))
    .max(1200)
    .optional(),
  note: z.string().max(4000),
  at: z.strictObject({ section: index, end: index }),
})
export const deskRecord = z
  .strictObject({
    rows: z.array(z.strictObject({ id: key, p: deskSpan })).max(6),
    cols: z
      .array(z.strictObject({ id: key, name: z.string().max(48) }))
      .min(1)
      .max(8),
    cells: z
      .array(
        z.strictObject({
          row: key,
          col: key,
          kind: z.enum(['own', 'fact', 'guess']),
          text: z.string().max(2000),
          quote: z.string().min(1).max(400).optional(),
          locked: z.boolean(),
        }),
      )
      .max(48),
    comment: z.string().max(30000),
    people: z.array(person).max(80),
    // A name can be temporarily blank when renaming an existing entry.
    castDrafts: z
      .array(person.extend({ id: key.optional(), names: z.string().max(200) }))
      .max(80)
      .optional(),
  })
  .refine((d) => {
    const unique = (list: string[]) => new Set(list).size === list.length
    return (
      [d.rows, d.cols, d.people].every((items) => unique(items.map((r) => r.id))) &&
      unique(d.cells.map((c) => c.row + ':' + c.col)) &&
      d.cells.every(
        (c) =>
          d.cols.some((col) => col.id === c.col) &&
          d.rows.some(
            (r) =>
              r.id === c.row && ((c.kind === 'own' && !c.quote) || (!!c.quote && r.p.text.includes(c.quote))),
          ),
      )
    )
  }, '精读内容无效，未覆盖原稿。')
