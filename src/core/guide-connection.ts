import { z } from 'zod'

const index = z.number().int().nonnegative()
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const ref = z.strictObject({ section: index, start: index, end: index }).refine((p) => p.start < p.end)
export const guideSignal = z.strictObject({
  chapter: key,
  chapterTitle: z.string().max(4096),
  chapterIndex: index,
  round: key,
  roundTitle: z.string().max(4096),
  roundIndex: index,
  offset: z.number().min(0).max(1),
  file: z
    .string()
    .max(100)
    .regex(/^\d{2,} [\p{L}\p{N} ·，：！？《》、。-]+\.md$/u),
  text: z.string().max(1800),
  selection: z.boolean().optional(),
  refs: z.array(ref).max(4),
})
export type GuideSignal = z.infer<typeof guideSignal>
