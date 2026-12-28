import type { Mark, Book } from './types'
import { toMarkdown } from './reading'
export function tagList(input: string) {
  const tags = new Map<string, string>()
  for (const raw of input.split(/[,，、;；\n]+/)) {
    const value = raw
      .trim()
      .replace(/^#+/, '')
      .replace(/[\[\]<>#`]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 34)
    const key = value.toLowerCase()
    if (value && !tags.has(key)) tags.set(key, value)
    if (tags.size >= 12) break
  }
  return [...tags.values()]
}
export { notePassage } from './annotations'
export function notebookMd(books: Book[], marks: Mark[], tag = '') {
  const groups = new Map<string, Mark[]>()
  for (const n of marks) {
    if (tag && !n.tags?.includes(tag)) continue
    const group = groups.get(n.book) ?? []
    group.push(n)
    groups.set(n.book, group)
  }
  const md = ['# 页边阅读笔记' + (tag ? ' · #' + tag : '')]
  for (const b of books) {
    const notes = groups.get(b.id)
    if (!notes?.length || b.archived) continue
    md.push(
      toMarkdown(b, notes)
        .trim()
        .replace(/^(#{1,3}) /gm, '#$1 '),
    )
  }
  return md.join('\n\n') + '\n'
}
