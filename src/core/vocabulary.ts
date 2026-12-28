import { readerUrl } from './links'
import type { Mark, Book, Passage, Section } from './types'

const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' })
// Segment just the neighbourhood of an exact UTF-16 selection. Never guess a
// different occurrence or attach additional pages if text extraction changed.
export function wordContext(r: Passage, section: Section): Passage | undefined {
  const { text } = section
  if (!r.text.trim() || r.start < 0 || r.end > text.length || text.slice(r.start, r.end) !== r.text) return
  let left = Math.max(0, r.start - 256)
  let right = Math.min(text.length, r.end + 256)
  if (/[\uDC00-\uDFFF]/.test(text.charAt(left))) left++
  if (/[\uD800-\uDBFF]/.test(text.charAt(right - 1))) right--
  const nearby = text.slice(left, right)
  const segments = sentences.segment(nearby)
  const first = segments.containing(r.start - left)
  const last = segments.containing(r.end - left - 1)
  if (!first || !last) return
  let start = Math.min(r.start, left + first.index + first.segment.length - first.segment.trimStart().length)
  let end = Math.max(r.end, left + last.index + last.segment.trimEnd().length)
  // ICU may group an opening quotation mark with the previous full stop.
  const opening = /[“‘「『《【（]/u
  while (start > left && opening.test(text.charAt(start - 1))) start--
  while (end > r.end && opening.test(text.charAt(end - 1))) end--
  return {
    title: section.title,
    section: r.section,
    start,
    end,
    text: text.slice(start, end),
    ...(section.ocr ? { ocr: true } : {}),
  }
}
export function clozeWord(word: Mark) {
  const c = word.context
  if (!c || c.section !== word.section || c.text === word.text || c.start > word.start || word.end > c.end)
    return null
  const at = word.start - c.start
  const until = word.end - c.start
  if (c.text.slice(at, until) !== word.text) return null
  return c.text.slice(0, at) + '______' + c.text.slice(until)
}
export function wordQuestion(n: Mark) {
  return '在这句话里，“' + n.text + '”是什么意思？请结合原句说明它的用法，区分原文和我的理解。'
}
function field(value: string) {
  const plain = value.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  return /^[=+@\-#"]/.test(plain) ? "'" + plain : plain
}
export function vocabularyTsv(books: Book[], words: Mark[]) {
  const titles = new Map(books.filter((b) => !b.archived).map((b) => [b.id, b.title]))
  return words
    .filter((n) => n.kind === 'word' && titles.has(n.book))
    .map(
      (n) =>
        [n.text, n.context?.text ?? n.text, n.body, titles.get(n.book)!, readerUrl(n.book, n)]
          .map(field)
          .join('\t') + '\n',
    )
    .join('')
}
