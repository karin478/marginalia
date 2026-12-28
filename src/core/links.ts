import type { Passage } from './types'

type Spot = Pick<Passage, 'section' | 'start' | 'end'>
const syntax = /^yebian:\/\/read\/([a-f0-9]{64})\?section=([1-9]\d{0,6})&start=(\d{1,9})&end=(\d{1,9})$/
export function parseReaderUrl(url: string): (Spot & { book: string }) | null {
  if (typeof url !== 'string' || url.length > 180) return null
  const match = syntax.exec(url)
  if (!match || Number(match[4]) < Number(match[3])) return null
  return { book: match[1], section: Number(match[2]) - 1, start: Number(match[3]), end: Number(match[4]) }
}
export function readerUrl(book: string, point: Spot) {
  const url =
    'yebian://read/' +
    book +
    '?section=' +
    (point.section + 1) +
    '&start=' +
    point.start +
    '&end=' +
    point.end
  return parseReaderUrl(url) ? url : ''
}
export function backlink(book: string, p: Spot) {
  const link = readerUrl(book, p)
  return link ? '[回到原文](' + link + ')' : ''
}
