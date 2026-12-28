import type { Guide, GuideMark, GuideSource, GuideTurn } from '../core/guide'
import { safeMarkdown } from './text'

export type NoteFilter = 'all' | 'marks' | 'threads'
type NoteTurn = {
  turn: GuideTurn
  depth: number
  branch: string
  matched: boolean
  answerMatch: boolean
}
export type NoteThread = {
  kind: 'thread'
  entry: GuideTurn
  turns: NoteTurn[]
  target: GuideTurn
  canResume: boolean
}
type NoteRow = NoteThread | { kind: 'mark'; entry: GuideMark }
type Group = { chapter: GuideSource; rows: NoteRow[] }

export function guideNotesView(
  g: Pick<Guide, 'chapters' | 'marks' | 'turns'>,
  kind: NoteFilter,
  query: string,
) {
  const q = query.trim().toLowerCase()
  const matches = (value: string) => !!q && value.toLowerCase().includes(q)
  const groups = new Map<string, Group>(
    g.chapters.map(({ source }) => [source.id, { chapter: source, rows: [] }]),
  )
  const inFocus = (entry: GuideMark) =>
    matches(entry.title) || matches(entry.text) || matches(groups.get(entry.chapter)?.chapter.title ?? '')
  if (kind !== 'threads') {
    for (const entry of g.marks) {
      if (!q || inFocus(entry)) groups.get(entry.chapter)?.rows.push({ kind: 'mark', entry })
    }
  }

  // Branch numbers and ancestry depend on the saved parent IDs, never on a search result or the rewritten book.
  const turns = [...g.turns].sort((a, b) => a.created - b.created)
  const ids = new Set(turns.map((t) => t.id))
  const children = new Map<string, GuideTurn[]>()
  for (const turn of turns) {
    if (!turn.parent) continue
    const siblings = children.get(turn.parent) ?? []
    siblings.push(turn)
    children.set(turn.parent, siblings)
  }
  const seen = new Set<string>()
  let threads = 0
  function visit(entry: GuideTurn) {
    if (seen.has(entry.id)) return
    threads++
    const stack = [{ turn: entry, depth: 0, branch: '' }]
    const all: NoteTurn[] = []
    while (stack.length) {
      const current = stack.pop()!
      const { turn, depth, branch } = current
      if (seen.has(turn.id)) continue
      seen.add(turn.id)
      const answerMatch = kind !== 'marks' && matches(turn.answer)
      const matched = kind !== 'marks' && (answerMatch || matches(turn.question))
      all.push({ ...current, matched, answerMatch })
      const replies = children.get(turn.id) ?? []
      for (let i = replies.length - 1; i >= 0; i--) {
        stack.push({
          turn: replies[i],
          depth: depth + 1,
          branch: replies.length === 1 ? branch : (branch ? branch + '.' : '') + (i + 1),
        })
      }
    }
    if (kind === 'marks') return
    // Replies share the original focus. A title hit must not outweigh a direct hit on a specific reply.
    const direct = q ? all.filter((item) => item.matched) : all
    const hits = direct.length ? direct : inFocus(entry) ? all : []
    if (!hits.length) return
    const visible = new Set(hits.map((item) => item.turn.id))
    const target = hits.reduce((a, b) => (a.turn.created > b.turn.created ? a : b)).turn
    // Walk up once so a hit deep in a branch keeps its entire path, without pulling in unrelated replies.
    for (let i = all.length - 1; i > 0; i--) {
      const { turn } = all[i]
      if (visible.has(turn.id) && turn.parent) visible.add(turn.parent)
    }
    groups.get(entry.chapter)?.rows.push({
      kind: 'thread',
      entry,
      turns: all.filter((item) => visible.has(item.turn.id)),
      target,
      canResume: !entry.parent,
    })
  }
  for (const turn of turns) if (!turn.parent || !ids.has(turn.parent)) visit(turn)
  // Corrupt parent cycles cannot be resumed, but should not erase the reader's saved answers.
  for (const turn of turns) if (!seen.has(turn.id)) visit(turn)

  const result: Group[] = []
  for (const { source, rounds } of g.chapters) {
    const group = groups.get(source.id)!
    if (!group.rows.length) continue
    const order = new Map(rounds?.map((round, i) => [round.id, i]))
    for (const { entry } of group.rows) if (!order.has(entry.round)) order.set(entry.round, order.size)
    group.rows.sort(
      ({ entry: a }, { entry: b }) => order.get(a.round)! - order.get(b.round)! || a.created - b.created,
    )
    result.push(group)
  }
  return { groups: result, threads }
}

// Use the answer renderer's validated buttons. Raw Markdown also contains brackets in code, URLs and formulas.
export function guideEvidence({ answer, refs }: Pick<GuideTurn, 'answer' | 'refs'>) {
  const template = document.createElement('template')
  template.innerHTML = safeMarkdown(answer, refs.length)
  const numbers = new Set(
    [...template.content.querySelectorAll<HTMLElement>('button[data-cite]')].map((el) =>
      Number(el.dataset.cite),
    ),
  )
  const numbered = refs.map((passage, i) => ({ passage, n: i + 1 }))
  return {
    cited: numbered.filter((r) => numbers.has(r.n)),
    retrieved: numbered.filter((r) => !numbers.has(r.n)),
  }
}
