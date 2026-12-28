import type { Passage } from './types'
import { readerUrl, parseReaderUrl } from './links'
import { readMap } from './mindmap'
import type { JournalItem } from './journal'

export type Card = { url: string; text: string; title: string; book: string; page?: number }
export function cardFor(book: string, title: string, p: Passage): Card {
  return {
    url: readerUrl(p.source ?? p.edition ?? book, p),
    book: (p.sourceTitle ?? title).slice(0, 240),
    text: p.text,
    title: p.title.slice(0, 240),
    ...(p.sourcePage ? { page: p.sourcePage } : {}),
  }
}
export function readCard(x: unknown): Card | null {
  const c = x as Card
  if (
    !c ||
    !parseReaderUrl(c.url) ||
    typeof c.title !== 'string' ||
    typeof c.text !== 'string' ||
    !c.text.trim() ||
    c.text.length > 60000 ||
    typeof c.book !== 'string'
  )
    return null
  return {
    url: c.url,
    text: c.text,
    title: c.title.slice(0, 240),
    book: c.book.slice(0, 240),
    ...(c.page && Number.isSafeInteger(c.page) && c.page > 0 ? { page: c.page } : {}),
  }
}
export function sourceFor(c: Card, active: string): Passage | undefined {
  const at = parseReaderUrl(c.url)
  if (!at) return
  const { book, ...loc } = at
  return {
    ...loc,
    edition: book !== active ? book : undefined,
    text: c.text,
    title: c.title,
    sourcePage: c.page,
  }
}
export type RefNote = {
  url: string
  index: number
  preview: string
  quote?: string
  item?: string
  target?: string
  page?: number
}
const address = /yebian:\/\/read\/[a-f0-9]{64}\?section=\d+&start=\d+&end=\d+(?![0-9a-zA-Z&])/g
export function linkedNotes(body: string, family: string[]): RefNote[] {
  if (!body.includes('yebian://read/')) return []
  const result: RefNote[] = []
  let fence = '',
    quote = '',
    prior = '',
    index = 0
  for (const m of body.matchAll(/[^\n]+/g)) {
    const line = m[0],
      value = line.trim()
    if (value.startsWith('~~~') || value.startsWith('\x60\x60\x60')) {
      if (!fence) fence = value.slice(0, 3)
      else if (value.startsWith(fence)) fence = ''
      quote = ''
      continue
    }
    if (fence || !value) continue
    if (value.startsWith('>')) {
      if (!quote) index = m.index
      quote = (quote ? quote + '\n' : '') + value.replace(/^>\s?/, '')
      prior = quote.slice(-175)
      continue
    }
    if (value.includes('yebian://read/')) {
      for (const found of value.matchAll(address)) {
        const loc = parseReaderUrl(found[0])
        if (!loc || !family.includes(loc.book) || loc.end <= loc.start) continue
        const comment = value
          .replace(/\[([^\]]*)\]\(yebian:\/\/read\/[^)]+\)/g, (_, s) => (s === '回到原文' ? '' : s))
          .replace(address, '')
          .trim()
        const next =
          body
            .slice(m.index + line.length, m.index + line.length + 350)
            .trim()
            .split(/\n/)[0] ?? ''
        const idea = next && !/^(#|>|!\[|---|\[回到原文)/.test(next) && !next.includes('yebian:') ? next : ''
        const preview = [comment, idea, prior].filter(Boolean).join(' · ').slice(0, 220) || '本书笔记'
        result.push({ url: found[0], preview, index: quote ? index : m.index, quote: quote || undefined })
      }
    }
    quote = ''
    prior = value.startsWith('#') ? '' : value.slice(-160)
  }
  return result
}
export function attachmentNotes(items: JournalItem[], family: string[]) {
  const results: RefNote[] = []
  for (const item of items) {
    if (!item.content.includes('"yebian"')) continue
    const visit = (x: unknown, name: string, key: unknown) => {
      const card = readCard(x)
      if (!card || !family.includes(parseReaderUrl(card.url)!.book)) return
      const type = item.kind === 'board' ? '白板' : '导图'
      results.push({
        item: item.id,
        target: typeof key === 'string' && key.length <= 128 ? key : undefined,
        index: 0,
        preview: type + ' · ' + item.name + ' · ' + (name || card.text).slice(0, 110),
        quote: card.text,
        url: card.url,
        page: card.page,
      })
    }
    try {
      if (item.kind === 'map') {
        for (const n of readMap(item.content).mindData[0]) visit(n.yebian, n.text, n.id)
      } else
        for (const n of JSON.parse(item.content).elements)
          if (!n.isDeleted) visit(n.customData?.yebian, '', n.id)
    } catch {
      continue
    }
  }
  return results
}
