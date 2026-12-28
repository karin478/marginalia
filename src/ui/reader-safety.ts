import type { Bridge } from '../core/bridge'
import type { Book, Turn, Mark, Prefs } from '../core/types'
import type { Journal } from '../core/journal'
import { toMarkdown } from '../core/reading'
import { sharedThreads } from '../core/work'
import type { Destination } from './volume'
import { readerUrl } from '../core/links'
import { isJournal } from '../core/export-text'
import { renderAnswer, safeMarkdown } from './text'

type Answer = Pick<Turn, 'answer' | 'refs' | 'edition'>
export function pdfViewport(prefs: Partial<Prefs>): Partial<Prefs> {
  const { zoom, fitPage, continuous, pdfText } = prefs
  return Object.fromEntries(
    Object.entries({ zoom, fitPage, continuous, pdfText }).filter(([, v]) => v !== undefined),
  )
}
export function ownsSpace(target: EventTarget | null) {
  return (
    target instanceof Element && !!target.closest('button,summary,[role="button"],[contenteditable="true"]')
  )
}
export type MarkChange = { mark: Mark; remove?: boolean }
export function mergeMarkChanges(records: Mark[], changes: MarkChange[]) {
  if (!changes.length) return records
  const key = (n: Mark) => n.book + '/' + n.id
  const affected = new Set<string>()
  const latest: Mark[] = []
  for (let i = changes.length - 1; i >= 0; i--) {
    const { mark, remove } = changes[i]
    if (affected.has(key(mark))) continue
    affected.add(key(mark))
    if (!remove) latest.push(mark)
  }
  return [...latest, ...records.filter((n) => !affected.has(key(n)))]
}

function citations(html: string) {
  const box = document.createElement('template')
  box.innerHTML = html
  return [...box.content.querySelectorAll<HTMLElement>('button[data-cite]')]
}

// Resolve the same validated, occurrence-specific ranges as the buttons in the original answer.
export function answerForNote(t: Answer, book: string) {
  const rendered = renderAnswer(t.answer, t.refs)
  const missing = new Set(rendered.invalid)
  const links = citations(rendered.html).map((button) => {
    const n = Number(button.dataset.cite)
    const ref = rendered.resolve(button)
    if (ref && isJournal(ref)) return { n, link: '〔读者长笔记 ' + n + '〕' }
    const url = ref && readerUrl(ref.source ?? ref.edition ?? t.edition ?? book, ref)
    if (!url) missing.add(n)
    return { n, link: url ? '[原文 ' + n + '](' + url + ')' : '' }
  })
  let body = t.answer
  if (links.length) {
    // Temporarily number candidate markers by occurrence. The renderer filters out code,
    // formulae, URLs and non-prose, even when they repeat a valid citation number.
    const markers: { at: number; n: number; size: number }[] = []
    const probe = body.replace(/\[(\d{1,3})\]/g, (raw, n, at) => {
      if (+n < 1 || +n > t.refs.length) return raw
      return '[' + markers.push({ at, n: +n, size: raw.length }) + ']'
    })
    const positions =
      markers.length === links.length
        ? markers
        : markers.length > 999
          ? []
          : citations(safeMarkdown(probe, markers.length)).map((el) => markers[Number(el.dataset.cite) - 1])
    if (
      positions.length === links.length &&
      links.every(({ n }, i) => positions[i]?.n === n && (!i || positions[i].at > positions[i - 1].at))
    ) {
      const parts: string[] = []
      let start = 0
      for (let i = 0; i < links.length; i++) {
        if (!links[i].link) continue
        const { at, size } = positions[i]
        parts.push(body.slice(start, at), links[i].link)
        start = at + size
      }
      body = parts.join('') + body.slice(start)
    } else {
      // Preserve unusual Markdown verbatim rather than guessing which source token to rewrite.
      const list = links.map((x) => x.link).filter(Boolean)
      if (list.length) body += '\n\n' + list.join(' · ')
    }
  }
  if (missing.size) body += '\n\n无法定位的原文编号 ' + [...missing].map((n) => '[' + n + ']').join(' ')
  return body
}

// Export uses the active journal draft but fetches all editions' annotations
// together. A delayed or failed sidebar load must not silently omit material.
export async function exportReading(
  api: Pick<Bridge, 'marks' | 'threads' | 'exportMd'>,
  book: Book,
  family: Pick<Book, 'id'>[],
  journal?: Pick<Journal, 'book' | 'body'>,
) {
  if (!journal || journal.book !== book.id) throw Error('本书笔记尚未就绪，请稍后重试。')
  const [records, threads] = await Promise.all([
    Promise.all(family.map((b) => api.marks(b.id))).then((rows) => rows.flat()),
    Promise.all(family.map((b) => api.threads(b.id))).then(sharedThreads),
  ])
  const introduction = journal.body
    ? '# ' + book.title + ' · 本书笔记\n\n' + journal.body + '\n\n---\n\n'
    : ''
  return api.exportMd(
    book.title,
    introduction +
      toMarkdown(
        book,
        records.filter((m) => m.kind !== 'bookmark' || m.book === book.id),
        threads.flatMap((t) => t.turns.map((turn) => ({ ...turn, edition: turn.edition ?? t.book }))),
      ),
  )
}

export async function recognizeRange(
  first: number,
  end: number,
  all: boolean,
  page: (i: number) => Promise<boolean>,
  stopped: () => boolean,
) {
  let count = 0
  const failed: number[] = []
  for (let i = first; i < end && !stopped(); i++) {
    try {
      if (await page(i)) count++
    } catch (e) {
      if (!all) throw e
      failed.push(i + 1)
    }
  }
  return { count, failed }
}

export function stepInPage(
  el: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>,
  dir: number,
) {
  const end = el.scrollHeight - el.clientHeight
  if (dir > 0 ? el.scrollTop >= end - 2 : el.scrollTop <= 2) return false
  el.scrollTop = Math.max(0, Math.min(end, el.scrollTop + dir * Math.max(1, el.clientHeight - 52)))
  return true
}

export type Placement = { target: Destination; top: number; left: number }
export function stillAt(
  place: Placement | undefined,
  target: Destination,
  el: Pick<HTMLElement, 'scrollTop' | 'scrollLeft'> | null,
) {
  return place?.target === target && el?.scrollTop === place.top && el.scrollLeft === place.left
}
