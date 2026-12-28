import { editionTarget, pageAt, relatedEditions, type EditionPosition, type PageTarget } from './editions'
import { seekProgress } from './reading'
import { matchPage } from './pdf-align'
import type { Book, Mark, Passage, Point, Section, Thread, Turn } from './types'

type Edition = { sections: Section[]; pdf?: unknown; originalPages?: PageTarget[] }

export function familyPosition(books: Book[], book: Book) {
  const family = relatedEditions(books, book)
  const newest =
    family.filter((b) => b.point.stamp).sort((a, b) => b.point.stamp! - a.point.stamp!)[0] ??
    family.filter((b) => b.opened && b.point.progress > 0).sort((a, b) => b.opened - a.opened)[0]
  if (newest && newest.id !== book.id) {
    const { section, fraction, progress } = newest.point
    return (
      newest.point.shared ??
      ({
        page: newest.format === 'PDF' ? section + 1 : undefined,
        section,
        fraction,
        progress,
      } as EditionPosition)
    )
  }
}
export function sharedPosition(point: Point, v: Edition, preferred?: number): EditionPosition {
  const { section, start, fraction } = point
  const page = preferred ?? (v.pdf ? section + 1 : pageAt(v.originalPages, section, start))
  const body = v.sections[section]?.text ?? ''
  const a = page && v.originalPages?.[page - 1]
  const pos = a && a.section === section && a.start != null ? Math.max(a.start, start) : start
  const quote = body.slice(pos, pos + 40)
  let progress = point.progress
  if (page && a && v.originalPages?.length) {
    const span = pageSpan(v, page)
    const within =
      span && section === span.section
        ? Math.max(0, Math.min(1, (pos - span.from) / Math.max(1, span.to - span.from)))
        : 0
    progress =
      page === v.originalPages.length && point.fraction === 1
        ? 1
        : (page - 1 + within) / v.originalPages.length
  }
  return {
    page,
    section,
    fraction,
    progress,
    ...(quote.trim()
      ? {
          quote,
          before: body.slice(Math.max(0, pos - 36), pos),
          after: body.slice(pos + quote.length, pos + quote.length + 36),
        }
      : {}),
  }
}

// The progress bar and a seek must use the same scale in a PDF and its reflowed edition.
export function seekEdition(
  v: Edition,
  progress: number,
): PageTarget & { sourcePage?: number; fraction?: number } {
  const pages = v.originalPages
  if (!pages?.length || v.pdf) return seekProgress(v.sections, progress, !!v.pdf)
  const offset = Math.min(pages.length, Math.max(0, progress * pages.length))
  const index = Math.min(pages.length - 1, Math.floor(offset))
  const page = pages[index],
    span = pageSpan(v, index + 1)
  if (!span) return { ...page, sourcePage: index + 1 }
  const start =
    span.from +
    Math.min(Math.max(0, span.to - span.from - 1), Math.floor((offset - index) * (span.to - span.from)))
  return { section: page.section, start, sourcePage: index + 1 }
}
export function pageSpan(v: Edition, page: number) {
  if (v.pdf)
    return v.sections[page - 1]
      ? { section: page - 1, from: 0, to: v.sections[page - 1].text.length }
      : undefined
  const p = v.originalPages?.[page - 1],
    next = v.originalPages?.[page]
  if (!p || !v.sections[p.section] || p.start == null || (next?.section === p.section && next.start == null))
    return
  return {
    section: p.section,
    from: p.start,
    to:
      next?.section === p.section
        ? (next.start ?? v.sections[p.section].text.length)
        : v.sections[p.section].text.length,
  }
}

// Reuse only the folded search text. OCR and subsequent corrections can mutate a Section in place.
const indexCache = new WeakMap<Section, { raw: string; folded: string }>()
function foldedText(s: Section) {
  const prior = indexCache.get(s)
  if (prior?.raw === s.text) return prior.folded
  const folded = s.text.normalize('NFKC').replace(/\s/gu, '')
  indexCache.set(s, { raw: s.text, folded })
  return folded
}

// Keep the original record. This projection belongs only to the open volume.
export function placeQuote<T extends Passage>(quote: T, v: Edition): T | undefined {
  if (!quote.text.trim() || quote.image || quote.source) return
  const span = quote.sourcePage ? pageSpan(v, quote.sourcePage) : undefined
  if (quote.sourcePage && (v.pdf || v.originalPages?.length) && !span) return
  const prefix = quote.prefix ?? '',
    suffix = quote.suffix ?? ''
  const needle = quote.text.normalize('NFKC').replace(/\s/gu, '')
  let hit: T | undefined
  let score = -1,
    matched = 0
  // A printed page can end partway into a later spine item. Only expand
  // beyond its first section when the next page has a resolved boundary.
  const next = span && quote.sourcePage && !v.pdf ? v.originalPages?.[quote.sourcePage] : undefined
  const begin = span?.section ?? 0
  const last =
    next && next.start != null && next.section > begin && v.sections[next.section]
      ? next.section
      : (span?.section ?? v.sections.length - 1)
  for (let i = begin; i <= last; i++) {
    const section = v.sections[i],
      from = i === begin ? (span?.from ?? 0) : 0,
      to = i === begin ? span?.to : i === last ? next?.start : undefined,
      body = section.text.slice(from, to)
    if (!body) continue
    const folded = span ? body.normalize('NFKC').replace(/\s/gu, '') : foldedText(section)
    if (!folded.includes(needle)) continue
    const rank = matchPage(prefix + quote.text + suffix, body).rank(
      prefix.length,
      prefix.length + quote.text.length,
    )
    if (!rank) return
    matched++
    if (rank.score < score) continue
    const part = rank.span
    if (rank.score === score || !part) {
      hit = undefined
      score = rank.score
      continue
    }
    score = rank.score
    const start = part.start + from,
      end = part.end + from
    hit = {
      ...quote,
      section: i,
      title: section.title,
      ocr: section.ocr,
      text: section.text.slice(start, end),
      start,
      end,
      prefix: section.text.slice(Math.max(0, start - 36), start),
      suffix: section.text.slice(end, end + 36),
    }
  }
  return matched > 1 && score < 4 ? undefined : hit
}
export function resolvePosition(
  pos: EditionPosition,
  v: Edition,
): PageTarget & {
  sourcePage?: number
  end?: number
  fraction?: number
  resume?: boolean
  estimated?: boolean
} {
  if (pos.quote) {
    for (const size of [40, 20, 10]) {
      const text = pos.quote.slice(0, size)
      if (text.trim().length < 3) continue
      const target = placeQuote(
        {
          sourcePage: pos.page,
          section: pos.section,
          start: 0,
          end: text.length,
          title: '',
          text,
          prefix: pos.before,
          suffix: pos.quote.slice(text.length) + (pos.after ?? ''),
        },
        v,
      )
      if (target)
        return {
          section: target.section,
          start: target.start,
          end: target.end,
          resume: true,
          sourcePage: pos.page,
        }
    }
  }
  if (
    (!pos.page && v.pdf) ||
    (pos.page && !v.pdf && !v.originalPages?.[pos.page - 1]) ||
    (!pos.page && v.originalPages?.length)
  ) {
    return { ...seekEdition(v, pos.progress), estimated: true }
  }
  const original = editionTarget(pos, v.sections.length, !!v.pdf, v.originalPages)
  return { ...original, sourcePage: pos.page }
}

export function editOriginal(edit: Mark, original: Mark): Mark {
  const next = { ...original }
  for (const field of ['color', 'body', 'tags', 'learned'] as const)
    if (field in edit) Object.assign(next, { [field]: edit[field] })
  return next
}
export function sharedThreads(parts: Thread[][]) {
  return parts
    .flat()
    .sort((a, b) => (b.turns.at(-1)?.created ?? b.created) - (a.turns.at(-1)?.created ?? a.created))
}

// A reflowed selection can run across one or more original page boundaries.
function splitPages<T extends Passage>(r: T, v: Edition): T[] | undefined {
  if (!v.pdf || !r.sourcePage || r.image || r.source || !r.text.trim()) return
  const first = r.sourcePage - 1
  let text = ''
  const pages: number[] = []
  for (let i = first; i < Math.min(first + 24, v.sections.length); i++) {
    const value = v.sections[i]?.text
    if (!value) return
    pages.push(text.length)
    text += value + '\n'
    if (i === first) continue
    if (text.length > r.text.length + v.sections[first].text.length + value.length + 2000) return
    const before = r.prefix ?? ''
    const span = matchPage(before + r.text + (r.suffix ?? ''), text).toBook(
      before.length,
      before.length + r.text.length,
    )
    if (!span || span.start >= pages[1] || span.end <= pages.at(-1)!) continue
    return pages.map((pos, idx) => {
      const section = first + idx,
        s = v.sections[section]
      const start = Math.max(0, span.start - pos),
        end = Math.min(s.text.length, span.end - pos)
      return {
        ...r,
        section,
        sourcePage: section + 1,
        start,
        end,
        title: s.title,
        ocr: s.ocr,
        text: s.text.slice(start, end),
        prefix: s.text.slice(Math.max(0, start - 36), start),
        suffix: s.text.slice(end, end + 36),
      }
    })
  }
}

export function projectMarks(records: Mark[], current: string, books: Book[], v: Edition) {
  const marks: Mark[] = [],
    other: Mark[] = []
  for (const n of records) {
    if (n.book === current) {
      marks.push(n)
      continue
    }
    if (n.kind === 'bookmark') continue
    const isPdf = books.find((b) => b.id === n.book)?.format === 'PDF'
    function project<T extends Passage>(r: T) {
      return placeQuote({ ...r, sourcePage: r.sourcePage ?? (isPdf ? r.section + 1 : undefined) }, v)
    }
    const head = project(n)
    const parts = !head && (n.kind === 'highlight' || n.kind === 'note') ? splitPages(n, v) : undefined
    const located = head ?? parts?.[0]
    const related = n.related?.map((r) => (r.source ? r : project(r)))
    if (!located || related?.some((r) => !r)) {
      other.push(n)
      continue
    }
    const rest = [...(parts?.slice(1) ?? []), ...(related ?? [])]
    marks.push({
      ...located,
      related: rest.length ? (rest as Passage[]) : undefined,
      context: n.context ? project(n.context) : undefined,
    })
  }
  return { marks, other }
}

export function locateTurn(ref: Passage, t: Turn, owner: string, books: Book[]): Passage {
  const edition = ref.edition ?? t.edition ?? owner
  const view = t.view
  const page =
    books.find((b) => b.id === edition)?.format === 'PDF'
      ? ref.section + 1
      : !ref.source &&
          edition === (t.edition ?? owner) &&
          view?.section === ref.section &&
          view.sourcePageEnd == null &&
          ref.start >= view.start &&
          ref.end <= view.end
        ? view.sourcePage
        : undefined
  return { ...ref, edition, sourcePage: ref.sourcePage ?? page }
}

export function discussionPoint(
  ref: Passage,
  t: Turn,
  owner: string,
  current: string,
  books: Book[],
  v: Edition,
): Passage | undefined {
  const r = locateTurn(ref, t, owner, books)
  if (r.source || r.edition === current) return r
  if (!books.some((b) => b.id === r.edition)) return
  const hit = placeQuote(r, v)
  if (hit) return { ...hit, edition: current }
  if (!r.sourcePage) return
  const p = v.pdf ? { section: r.sourcePage - 1, start: 0 } : v.originalPages?.[r.sourcePage - 1]
  if (!p || !v.sections[p.section]) return
  const start = p.start ?? 0
  return {
    section: p.section,
    title: v.sections[p.section].title,
    sourcePage: r.sourcePage,
    text: '',
    start,
    end: start,
  }
}
