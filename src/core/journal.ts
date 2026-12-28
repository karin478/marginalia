import { parser } from '@lezer/markdown'
import { newMap, writeMap, readMap, changeNode } from './mindmap'
import { uid } from './types'
export type JournalItem = { id: string; kind: 'board' | 'map'; name: string; file: string; content: string }
export type NoteLink = {
  version?: number
  attachments?: string[]
  state: 'ready' | 'linked' | 'pending' | 'blocked' | 'conflict' | 'missing' | 'local' | 'offline'
  path?: string
  message?: string
  revision?: string
  external?: string
  attachment?: string
}
export type Journal = {
  link?: NoteLink
  book: string
  body: string
  drawing: string
  modified: number
  items?: JournalItem[]
}
export type JournalPatch = Partial<Pick<Journal, 'body' | 'drawing'>> & { item?: JournalItem }
export type JournalSummary = Omit<Journal, 'drawing' | 'items'> & { hasDrawing: boolean }
export const drawingLimit = 24 * 1024 * 1024
export function validDrawing(value: string) {
  if (value === '') return true
  if (typeof value !== 'string' || value.length > drawingLimit) return false
  try {
    const data = JSON.parse(value)
    return (
      data?.type === 'excalidraw' &&
      Array.isArray(data.elements) &&
      data.elements.length <= 30000 &&
      data.elements.every(
        (el: any) => el && typeof el.type === 'string' && !['iframe', 'embeddable'].includes(el.type),
      ) &&
      Object.values(data.files ?? {}).every(
        (item: any) =>
          typeof item?.dataURL === 'string' &&
          /^data:image\/(?:jpeg|png|gif|webp|svg\+xml|avif);base64,/i.test(item.dataURL),
      )
    )
  } catch {
    return false
  }
}

export const itemTitle = (s: string) =>
  Array.from(
    s
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*#^[\]{}\x60.]/g, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  )
    .slice(0, 30)
    .join('')
export function newItem(
  kind: JournalItem['kind'],
  book: string,
  label: string,
  id = uid() as string,
): JournalItem {
  const name = itemTitle(label) || (kind === 'map' ? '思维导图' : '白板')
  const suffix = ' · ' + name + ' · ' + id.slice(0, 12) + (kind === 'board' ? '.excalidraw' : '.md')
  const prefix = Array.from(itemTitle(book) || '页边')
  while (new TextEncoder().encode(prefix.join('') + suffix).length > 247 && prefix.length > 1) prefix.pop()
  const file = prefix.join('') + suffix
  return { id, kind, name, file, content: kind === 'map' ? writeMap(newMap(name)) : '' }
}
export function validItem(page: JournalItem) {
  const ext = page.kind === 'board' ? '.excalidraw' : '.md'
  const stem = page.file.slice(0, -ext.length)
  if (
    page.name !== itemTitle(page.name) ||
    !page.name ||
    !['board', 'map'].includes(page.kind) ||
    !/^[a-z0-9_-]{12,64}$/i.test(page.id) ||
    /[\x00-\x1f\x7f<>:"/\\|?*#^[\]{}\x60.]/.test(stem) ||
    !stem.endsWith(' · ' + page.id.slice(0, 12)) ||
    !page.file.endsWith(ext) ||
    new TextEncoder().encode(page.file).length > 247
  )
    return false
  if (page.kind === 'board') return validDrawing(page.content)
  try {
    readMap(page.content)
    return true
  } catch {
    return false
  }
}
export const itemLink = (item: JournalItem) => (item.kind === 'map' ? item.file.slice(0, -3) : item.file)
export const embed = (item: JournalItem) => '![[' + itemLink(item) + '|' + item.name + ']]'
export function itemAt(body: string, at: number, items: JournalItem[]) {
  const start = body.lastIndexOf('![[', at)
  if (start < 0) return
  const end = body.indexOf(']]', start + 3)
  if (end < at - 1 || end === -1) return
  const file = body.slice(start + 3, end).split('|')[0]
  return items.find((item) => itemLink(item) === file || item.file === file)?.id
}
export function addItem(journal: Journal, item: JournalItem, offset: number): JournalPatch {
  const before = journal.body.slice(0, offset),
    after = journal.body.slice(offset)
  return {
    body:
      before +
      (before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '') +
      embed(item) +
      (after.startsWith('\n') ? '\n' : '\n\n') +
      after,
    item,
  }
}
export function applyPatch(old: Journal, { item, ...patch }: JournalPatch): Journal {
  if (!item) return { ...old, ...patch }
  const items = old.items ?? []
  const next = items.find((n) => n.id === item.id)
    ? items.map((n) => (n.id === item.id ? item : n))
    : [...items, item]
  return {
    ...old,
    ...patch,
    items: next,
    drawing: next.find((n) => n.kind === 'board')?.content ?? patch.drawing ?? old.drawing,
  }
}

// Insert only on explicit "写入本书笔记" or "摘到本书笔记". A hand-edited body bypasses this helper.
export function addExcerpt(body: string, content: string, kind: 'quote' | 'discussion' | 'plain') {
  let end = body.length
  const heads: { at: number; title: string }[] = []
  if (kind !== 'plain') {
    let fence = ''
    for (const m of body.matchAll(/^(?: {0,3})(\x60{3,}|~{3,}|#{1,2}[ \t]+)(.*)$/gm)) {
      const prefix = m[1]
      if (fence) {
        if (prefix[0] === fence[0] && prefix.length >= fence.length && !m[2].trim()) fence = ''
      } else if (prefix.startsWith('#')) {
        heads.push({ at: m.index!, title: prefix.startsWith('##') ? m[2].trim() : '' })
      } else fence = prefix
    }
    const wanted = kind === 'quote' ? '边读边想' : '讨论'
    const pos = heads.findIndex((h) => h.title === wanted)
    if (pos >= 0) end = heads[pos + 1]?.at ?? end
    else {
      const anchor = heads.findIndex((h) => h.title === '边读边想')
      const fallback = heads.find((h) => ['讨论', '我的原子笔记', '阅读状态'].includes(h.title))
      end = kind === 'discussion' && anchor >= 0 ? (heads[anchor + 1]?.at ?? end) : (fallback?.at ?? end)
      content = '## ' + wanted + '\n\n' + content
    }
  }
  const before = body.slice(0, end)
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  return before + lead + content + '\n\n' + body.slice(end)
}

export function pageEmbed(source: string) {
  const match = /^!\[\[([^\]\n|]{1,260})(?:\|([^\]\n]{1,120}))?\]\]$/.exec(source)
  if (match) return { file: match[1], label: match[2] }
}

// A literal example of an embed in Markdown must not be rewritten or cause a
// vault lookup. Use the same Markdown image nodes as the live editor.
export function* pageEmbeds(body: string) {
  if (!body.includes('![[')) return
  const cursor = parser.parse(body).cursor()
  while (cursor.next()) {
    if (cursor.name !== 'Image' || cursor.to - cursor.from > 386) continue
    const ref = pageEmbed(body.slice(cursor.from, cursor.to))
    if (ref) yield { ...ref, start: cursor.from, end: cursor.to }
  }
}

// A renamed attachment retains its path so other Obsidian notes can still embed it.
export function renamedEmbeds(body: string, item: JournalItem, name: string) {
  let index = 0,
    next = ''
  for (const entry of pageEmbeds(body)) {
    if (entry.file !== item.file && entry.file !== itemLink(item)) continue
    if (entry.label && entry.label !== item.name) continue
    next += body.slice(index, entry.start) + '![[' + entry.file + '|' + name + ']]'
    index = entry.end
  }
  return index ? next + body.slice(index) : body
}
export function renameItem(body: string, item: JournalItem, title: string): JournalPatch {
  const name = itemTitle(title)
  if (!name || name === item.name) return {}
  let content = item.content
  if (item.kind === 'map') {
    const map = readMap(content)
    const root = map.mindData[0].find((n) => n.isRoot)!
    content = writeMap(changeNode(map, root.id, { text: name }))
  }
  return { item: { ...item, name, content }, body: renamedEmbeds(body, item, name) }
}
export function queuePatch(writes: JournalPatch[], patch: JournalPatch) {
  const tail = writes.at(-1)
  if (!tail || (tail.item && patch.item && tail.item.id !== patch.item.id)) writes.push({ ...patch })
  else Object.assign(tail, patch)
}
