import type { Mark, Book, Passage } from './types'
export function notePassage(n: Mark, book?: Book): Passage {
  return {
    section: n.section,
    start: n.start,
    end: n.end,
    text: n.text,
    title: n.title,
    ocr: n.ocr,
    prefix: n.prefix,
    suffix: n.suffix,
    ...(n.body.trim() ? { note: n.body, noteType: n.kind === 'answer' ? '保存的 AI 回答' : '读者笔记' } : {}),
    ...(book ? { source: book.id, sourceTitle: book.title } : {}),
  }
}
// A reader's note may span pages. For a saved answer, related references
// are provenance, never extra parts of the highlighted passage.
export function noteParts(mark: Mark): Mark[] {
  if (mark.kind === 'word' || mark.kind === 'answer' || mark.kind === 'bookmark' || !mark.related?.length)
    return [mark]
  return [
    mark,
    ...mark.related
      .filter((p) => !p.source && p.end > p.start)
      .map((p) => ({ ...mark, ...p, related: undefined })),
  ]
}
export function noteSources(mark: Mark) {
  if (mark.kind === 'word' && mark.context && mark.context.text !== mark.text)
    return [notePassage(mark), mark.context]
  return noteParts(mark).map((part, i) => notePassage(i ? { ...part, body: '' } : part))
}
export const noteText = (n: Mark) =>
  noteParts(n)
    .map((p) => p.text)
    .join('\n')
