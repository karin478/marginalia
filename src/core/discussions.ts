import type { Passage, ReadingView, Thread, Turn } from './types'

export type Discussion = {
  thread: string
  turn: number
  entry: Turn
  ref: Passage
  origin: 'passage' | 'position'
}

export function questionAnchor(v: ReadingView): Passage {
  return { section: v.section, start: v.start, end: v.start, text: '', title: '提问位置' }
}

// Index a turn once per section. Keep the original reading spot distinct
// from sources, and leave unrelated book-wide retrieval samples out.
export function discussionsBySection(
  threads: Thread[],
  project?: (r: Passage, t: Turn, owner: string) => Passage | undefined,
) {
  const sections = new Map<number, Discussion[]>()
  for (const thread of threads)
    thread.turns.forEach((entry, turn) => {
      if (entry.error) return
      const seen = new Set<number>()
      const refs = entry.refs
      const body = entry.answer.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60]*\x60/g, '')
      const focus =
        entry.scope === 'selection' || entry.scope === 'nearby' || entry.scope === 'screen' ? [refs[0]] : []
      const cited = Array.from(body.matchAll(/\[(\d{1,3})\]/g), (m) => refs[+m[1] - 1])
      const add = (ref: Passage | undefined, origin: Discussion['origin']) => {
        if (!ref || (ref.source && ref.source !== thread.book)) return
        if (project) ref = project(ref, entry, thread.book)
        if (!ref || seen.has(ref.section)) return
        seen.add(ref.section)
        if (!sections.has(ref.section)) sections.set(ref.section, [])
        sections.get(ref.section)!.push({ thread: thread.id, turn, entry, ref, origin })
      }
      for (const ref of [...focus, ...cited]) add(ref, 'passage')
      if (entry.view) add(questionAnchor(entry.view), 'position')
    })
  for (const list of sections.values()) list.sort((a, b) => b.entry.created - a.entry.created)
  return sections
}
