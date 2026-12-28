import type { Book } from '../core/types'
import { editionParent } from '../core/editions'

// A grouped card keeps its original identity for edits and cover art. The last
// opened version and the most recent saved position can belong to different files.
export function editionCards(books: Book[]) {
  const lookup = new Map(books.filter((b) => !b.archived).map((b) => [b.id, b]))
  const grouped = new Map<string, Book[]>()
  for (const b of lookup.values()) {
    let root = b
    const seen = new Set<string>()
    while (editionParent(root) && lookup.has(editionParent(root)!) && !seen.has(root.id)) {
      seen.add(root.id)
      root = lookup.get(editionParent(root)!)!
    }
    const group = grouped.get(root.id) ?? [root]
    if (b.id !== root.id) group.push(b)
    grouped.set(root.id, group)
  }
  const recent = new Map<string, Book>(),
    saved = new Map<string, number>()
  for (const group of grouped.values()) {
    const opened = group.reduce((a, b) => (a.opened >= b.opened ? a : b))
    const position = group.reduce((a, b) => ((a.point.stamp ?? 0) >= (b.point.stamp ?? 0) ? a : b))
    const point = position.point.stamp ? position : opened
    for (const b of group) {
      recent.set(b.id, opened)
      if (point.point.stamp || point.opened) saved.set(b.id, point.point.progress)
    }
  }
  const family = new Map<string, Book[]>()
  for (const group of grouped.values()) for (const item of group) family.set(item.id, group)
  return {
    lookup,
    grouped,
    family: (b: Book) => family.get(b.id) ?? [b],
    finished: (b: Book) => family.get(b.id)?.every((item) => item.finished) ?? b.finished,
    agent: (b: Book, guided: Set<string>) => {
      const established = family.get(b.id)?.filter((item) => guided.has(item.id))
      return established?.length
        ? established.reduce((x, y) => (x.opened >= y.opened ? x : y))
        : (recent.get(b.id) ?? b)
    },
    reading: (b: Book) => recent.get(b.id) ?? b,
    progress: (b: Book) => saved.get(b.id) ?? b.point.progress,
  }
}

export function indexStatus(issue: string) {
  if (!issue) return ''
  const partial = /^未能索引第 ([\d、]+) ([页节])(?:等 (\d+) 处)?/u.exec(issue)
  return partial ? (partial[3] ?? partial[1].split('、').length) + ' ' + partial[2] + '未索引' : '打开失败'
}
