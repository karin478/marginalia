import { pageAt, type PageTarget } from './editions'
import { matchPage } from './pdf-align'
import { clamp, type ReadingView } from './types'
type Location = Pick<ReadingView, 'section' | 'start' | 'end' | 'progress'>
export type SourceAnchor = { page: number; line: string; exact: boolean }
export function sourceAnchor(
  text: string,
  view: Location,
  pages: PageTarget[] | undefined,
  count: number,
  cursor?: number,
  selectionEnd?: number,
): SourceAnchor {
  const x = clamp(cursor ?? view.start, 0, Math.max(text.length - 1, 0))
  const index = pageAt(pages, view.section, x)
  if (!index || index > count || !pages)
    return { page: clamp(1 + Math.floor(count * view.progress), 1, count), line: '', exact: false }
  const from = pages[index - 1],
    next = pages[index]
  if (
    from.start == null ||
    from.section !== view.section ||
    (next?.section === view.section && next.start == null)
  )
    return { page: index, line: '', exact: false }
  const lo = from.start,
    hi = next && next.section === view.section ? next.start! : text.length
  if (hi <= lo || x < lo || x >= hi) return { page: index, line: '', exact: false }
  const lineStart = Math.max(lo, text.lastIndexOf('\n', Math.max(x - 1, 0)) + 1)
  const rest = text.slice(x, hi)
  const single = selectionEnd && selectionEnd > x
  let line = single
    ? text.slice(x, Math.min(selectionEnd, hi, x + 360)).trim()
    : text
        .slice(
          Math.max(lineStart, x - 70),
          x + Math.min(96, rest.indexOf('\n') === -1 ? rest.length : rest.indexOf('\n')),
        )
        .trim()
  if (!single && !line) line = rest.trimStart().split('\n', 1)[0].slice(0, 120).trim()
  return { page: index, line, exact: true }
}
export function uniqueLine(text: string, line: string) {
  const key = line.replace(/\s/gu, '')
  if (!key || key.length > 450 || text.length > 300000 || !/\p{L}/u.test(key)) return null
  const minimum = /\p{Script=Han}/u.test(key) ? 2 : 4
  if ((key.match(/\p{L}/gu)?.length ?? 0) < minimum) return null
  // Use just this snippet as the search term. Surrounding text elsewhere in
  // the reflowed edition must never break a tie between identical PDF lines.
  return matchPage(text, line).toPage(0, line.length)
}
