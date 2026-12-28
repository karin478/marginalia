import type { GuideChapter, GuideConcept, GuideFocus, GuidePosition, GuideRound } from './guide'
import type { Passage } from './types'
import { relocate } from './provenance'

export const conceptGroup: Record<GuideConcept['kind'], string> = {
  new: '新概念',
  mentioned: '顺带提到',
  known: '前面讲过',
  extra: 'Agent 补充',
}

export function guideRefs(refs: Passage[]) {
  const unique = new Map<string, Passage>()
  for (const ref of refs) {
    unique.set([ref.section, ref.start, ref.end].join('/'), ref)
    if (unique.size === 80) break
  }
  return [...unique.values()]
}

export function roundFocus(chapter: GuideChapter, round: GuideRound): GuideFocus {
  const texts = [round.topicIntro]
  for (const b of round.blocks) texts.push((b.extra ? '【Agent 补充】' : '') + b.title, b.text)
  if (round.concepts.length) {
    texts.push(
      '本节概念',
      ...round.concepts.map((c) => (c.kind === 'extra' ? '【Agent 补充】' : '') + c.name + '　' + c.meaning),
    )
  }
  return {
    chapter: chapter.source.id,
    round: round.id,
    key: chapter.source.id + ':' + round.id + ':r',
    title: round.title,
    text: texts.filter(Boolean).join('\n\n').slice(0, 140000),
    refs: guideRefs(round.blocks.flatMap((b) => b.refs)),
  }
}

export function guideLeaves(chapters: GuideChapter[]) {
  // A chapter may finish out of order. Never use a visible ordinal as the saved position or note key.
  return chapters.flatMap((chapter, chapterIndex) =>
    (chapter.rounds ?? []).map((round, index, list) => ({
      chapter,
      chapterIndex,
      round,
      index,
      focus: roundFocus(chapter, round),
      startsTopic: !index || round.topic !== list[index - 1].topic,
    })),
  )
}
export type GuideLeaf = ReturnType<typeof guideLeaves>[number]

export function guideLeafIndex(pages: GuideLeaf[], position?: GuidePosition) {
  if (!pages.length) return -1
  if (!position) return 0
  const i = pages.findIndex((p) => p.focus.chapter === position.chapter && p.focus.round === position.round)
  // Rewriting can replace the old round. Fall back to the same chapter.
  return i >= 0
    ? i
    : Math.max(
        0,
        pages.findIndex((p) => p.focus.chapter === position.chapter),
      )
}
// An explicit request from the original uses verified offsets. A plain version switch retains the other edition's own place.
export function guideForSource(chapters: GuideChapter[], selection: Passage, sourceText: string) {
  const at = relocate(selection, sourceText)
  if (!at) return
  const c = chapters.find(
    ({ source: s }) =>
      s.first <= at.section &&
      s.last >= at.section &&
      (s.first !== at.section || s.from <= at.start) &&
      (s.last !== at.section || s.to === undefined || s.to > at.start),
  )
  if (!c?.rounds?.length) return
  let best = 0
  let destination: { chapter: string; round: string; offset: number; key?: string; text?: string } = {
    chapter: c.source.id,
    round: c.rounds[0].id,
    offset: 0,
  }
  for (const round of c.rounds)
    for (const [i, block] of round.blocks.entries())
      for (const pin of block.refs) {
        if (pin.section !== at.section) continue
        const ref = relocate(pin, sourceText)
        if (!ref) continue
        const overlap = Math.min(ref.end, at.end) - Math.max(ref.start, at.start)
        if (overlap <= best) continue
        best = overlap
        destination = {
          chapter: c.source.id,
          round: round.id,
          offset: 0,
          key: c.source.id + ':' + round.id + ':r:b' + i + ':0',
          text: block.text.trim().split(/\n+/)[0].trim(),
        }
      }
  return destination
}

// IPC creates fresh plain records even for a request that only changed a turn.
// Compare the values (including references and provenance), not counts or lengths.
export function equalRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || !a || typeof b !== 'object' || !b) return false
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equalRecord(item, b[i]))
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) =>
        Object.hasOwn(b, k) &&
        equalRecord((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  )
}
export function sameGuideChapters(before: GuideChapter[], after: GuideChapter[]) {
  if (before === after) return before
  let changed = before.length !== after.length
  const result = after.map((chapter, i) => {
    if (equalRecord(before[i], chapter)) return before[i]
    changed = true
    return chapter
  })
  return changed ? result : before
}
