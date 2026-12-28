import type { GuideFocus, GuideMark } from '../core/guide'
import { guideRefs, type GuideLeaf } from '../core/guide-pages'
import { anchor } from '../core/provenance'
import type { Passage, Section } from '../core/types'

// The browser's Range.toString() also collects disclosure titles and actions.
// Keep stable part keys and UTF-16 offsets, independent of wrapping and the directory.
type Fragment = { el: HTMLElement; from: number; to: number }
const parts = (root: HTMLElement, original: boolean) =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-guide-text]')).filter(
    (el) => el.dataset.guideText!.startsWith('x:') === original,
  )
function slice(f: Fragment) {
  return f.el.textContent!.slice(f.from, f.to)
}

export function selectedFocus(
  root: HTMLElement,
  range: Range,
  pages: GuideLeaf[],
  sections: Section[],
): GuideFocus | undefined {
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return
  const fragments: Fragment[] = []
  const refs: Passage[] = []
  let original: Passage | undefined
  const common = range.commonAncestorContainer
  const excerpt = (common instanceof HTMLElement ? common : common.parentElement)?.closest<HTMLElement>(
    '[data-guide-excerpt]',
  )
  let origin: GuideFocus | undefined
  for (const el of parts(excerpt ?? root, !!excerpt)) {
    if (!range.intersectsNode(el)) continue
    const node = el.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) continue
    const from =
      range.startContainer === node
        ? range.startOffset
        : range.startContainer === el && range.startOffset
          ? el.textContent!.length
          : 0
    const to =
      range.endContainer === node
        ? range.endOffset
        : range.endContainer === el && !range.endOffset
          ? 0
          : el.textContent!.length
    const fragment = { el, from, to }
    if (!slice(fragment).trim()) continue
    const owner = el.closest<HTMLElement>('[data-guide-index]')
    const page = owner && pages[Number(owner.dataset.guideIndex)]
    if (!page) continue
    origin ??= page.focus
    const block = el.closest<HTMLElement>('[data-guide-block]')
    const cited = block ? page.round.blocks[Number(block.dataset.guideBlock)].refs : page.focus.refs
    if (excerpt) original = cited[Number(excerpt.dataset.guideExcerpt)]
    else refs.push(...cited)
    fragments.push(fragment)
  }
  if (!origin) return
  const first = fragments[0],
    last = fragments.at(-1)!
  const raw = fragments.map(slice).join(excerpt ? '' : '\n')
  const text = raw.trim()
  if (original) {
    // The preview contains context on both sides. Anchor the selected characters, not the whole cited quote.
    const source = sections[original.section]?.text
    const start = Number(first.el.dataset.guideStart) + first.from + (raw.length - raw.trimStart().length)
    const end = start + text.length
    if (source && Number.isInteger(start) && source.slice(start, end) === text)
      refs.push(
        original.start === start && original.end === end && original.text === text
          ? original
          : anchor({ ...original, text, start, end }, source),
      )
  }
  return {
    ...origin,
    key: 's:' + JSON.stringify([first.el.dataset.guideText, first.from, last.el.dataset.guideText, last.to]),
    title: original ? '原书 · ' + original.title : origin.title,
    text,
    refs: guideRefs(refs),
  }
}

type Target = Pick<GuideFocus, 'key' | 'text'>
function findRanges(root: HTMLElement) {
  const sources = [false, true].map((original) => {
    const elements = parts(root, original)
    const indices = new Map(elements.map((el, i) => [el.dataset.guideText, i]))
    return { elements, indices }
  })
  return (mark: Target): Range[] => {
    let offsets: unknown
    try {
      offsets = JSON.parse(mark.key.slice(2))
    } catch {
      return []
    }
    if (!Array.isArray(offsets)) return []
    const [a, from, b, to] = offsets
    const original = typeof a === 'string' && a.startsWith('x:')
    const { elements, indices } = sources[Number(original)]
    const first = indices.get(a),
      last = indices.get(b)
    if (
      first === undefined ||
      last === undefined ||
      first > last ||
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      to < 0 ||
      from > elements[first].textContent!.length ||
      to > elements[last].textContent!.length
    )
      return []
    const fragments = elements.slice(first, last + 1).map((el, i) => ({
      el,
      from: i === 0 ? from : 0,
      to: i + first === last ? to : el.textContent!.length,
    }))
    // A rewritten section can reuse an ordinal. Never paint a new passage with a stale highlight.
    if (
      fragments
        .map(slice)
        .join(original ? '' : '\n')
        .trim() !== mark.text
    )
      return []
    const ranges: Range[] = []
    for (const f of fragments) {
      if (!f.el.firstChild || f.to <= f.from) continue
      const range = document.createRange()
      range.setStart(f.el.firstChild, f.from)
      range.setEnd(f.el.firstChild, f.to)
      ranges.push(range)
    }
    return ranges
  }
}

export function showGuideSelections(root: HTMLElement, marks: GuideMark[]) {
  if (!globalThis.CSS?.highlights) return
  const selected = marks.filter((m) => m.key.startsWith('s:'))
  if (!selected.length) return
  const paint = () => {
    const find = findRanges(root)
    const highlights = new Highlight()
    for (const mark of selected) for (const range of find(mark)) highlights.add(range)
    CSS.highlights.set('guide-selection', highlights)
  }
  paint()
  // An excerpt only mounts while its disclosure is open. Reconnect saved ranges to its new text nodes.
  let observer: MutationObserver | undefined
  if (selected.some((m) => m.key.startsWith('s:["x:'))) {
    observer = new window.MutationObserver((changes) => {
      if (
        changes.some(({ target }) => target instanceof HTMLElement && target.classList.contains('gp-source'))
      )
        paint()
    })
    observer.observe(root, { subtree: true, childList: true })
  }
  return () => {
    observer?.disconnect()
    CSS.highlights.delete('guide-selection')
  }
}

// A text snapshot is deliberately kept off the DOM. Keys alone can be reused after a rewrite.
export const pieceTargets = new WeakMap<HTMLElement, Target>()

export function jumpToPart(root: HTMLElement, target: Target) {
  let el: HTMLElement | null | undefined
  const ranges: Range[] = []
  if (target.key.startsWith('s:')) {
    ranges.push(...findRanges(root)(target))
    el = ranges[0]?.startContainer.parentElement
  } else {
    el = Array.from(root.querySelectorAll<HTMLElement>('.gp-piece')).find((node) => {
      const part = pieceTargets.get(node)
      return part?.key === target.key && part.text === target.text
    })
  }
  if (!el) return
  const top = (ranges[0]?.getBoundingClientRect() ?? el.getBoundingClientRect()).top
  const start = el.closest<HTMLElement>('[data-guide-index]')?.offsetTop ?? 0
  root.scrollTop = Math.max(
    start,
    root.scrollTop + top - root.getBoundingClientRect().top - root.clientHeight * 0.23,
  )
  el.dataset.guideTarget = ''
  if (ranges.length && globalThis.CSS?.highlights)
    CSS.highlights.set('guide-target', new Highlight(...ranges))
  const clear = () => {
    delete el.dataset.guideTarget
    globalThis.CSS?.highlights?.delete('guide-target')
  }
  const timer = window.setTimeout(clear, 3500)
  return () => {
    window.clearTimeout(timer)
    clear()
  }
}
