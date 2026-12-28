import type { Passage } from '../core/types'
import type { SelectionInfo } from './stage'

// Continuous PDFs can show several pages while reporting one approximate
// position. A single visible glyph on any page keeps the whole selection.
export function readingRanges(
  screen: Pick<Passage, 'section' | 'start' | 'end'>,
  selected?: Pick<SelectionInfo, 'passage' | 'continuations'>,
  locate?: (p: Passage) => Range | null,
) {
  const parts = selected ? [selected.passage, ...(selected.continuations ?? [])].slice(0, 6) : []
  const selection = parts.some((p) => {
    const range = locate?.(p)
    const clip = range?.startContainer.parentElement?.closest('.paper.turning .sheet, .paper')
    if (!range || !clip) return p.section === screen.section && p.start < screen.end && p.end > screen.start
    const box = clip.getBoundingClientRect()
    for (const r of range.getClientRects()) {
      if (
        Math.min(box.bottom, r.bottom) > Math.max(box.top, r.top) &&
        Math.min(box.right, r.right) > Math.max(box.left, r.left)
      )
        return true
    }
    return false
  })
  const ranges = selection
    ? parts.map(({ section, start, end, ocr, text }) => ({
        section,
        start,
        end,
        ...(ocr && { quote: text.slice(0, 1800).toWellFormed() }),
      }))
    : [screen]
  return { selection, ranges }
}
