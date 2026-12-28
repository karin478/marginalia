import { GFM, parser } from '@lezer/markdown'
import type { Passage, Turn } from './types'
// Keep ordinary emphasis, lists and numeric source labels. External HTML and
// arbitrary Markdown destinations do not belong in exported model replies.
export function literal(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/(?<!!)\[\d{1,3}\](?![ \t]*[:(])|[\[\]]/g, (token) =>
      token === '[' ? '&#91;' : token === ']' ? '&#93;' : token,
    )
    .replace(/\b(https?|ftp):\/\//gi, '$1&#58;//')
    .replace(/\b(www)\./gi, '$1&#46;')
    .replace(/@(?=[a-z0-9-]+\.)/gi, '&#64;')
}
export const line = (s: string) => literal(s).replace(/\s+/g, ' ').trim()
export const block = (s: string) =>
  literal(s)
    .split(/\r\n?|\n/)
    .map((l) => '> ' + l)
    .join('\n')
// Journal excerpts have synthetic zero coordinates. There is no source page.
export const isJournal = (p: Pick<Passage, 'noteType'>) => p.noteType === '读者长笔记'
export function evidenceBlocks(p: Passage) {
  const parts: string[] = []
  if (!p.image && p.text) parts.push(block(p.text))
  if (p.note) {
    if (!isJournal(p)) parts.push('**' + line(p.noteType || '笔记') + '**')
    parts.push(block(p.note))
  }
  return parts
}
export function warning(t: Turn) {
  if (t.method === 'one-match')
    return t.onlyTerm
      ? '检索只命中「' + line(t.onlyTerm) + '」，请核对相关性。'
      : '检索只命中一个词，请核对相关性。'
  if (t.method === 'no-match') return '没有命中问题关键词。回答依据抽样材料。'
  if (t.method === 'overview') return '回答依据分散抽样的材料。'
  return ''
}

const markdown = parser.configure(GFM)

// Markdown does not decode entities inside code. Escape only the surrounding
// prose and keep the structural quote markers enclosing a quoted code block.
export function answerText(text: string) {
  if (!/[`~]|^(?: {4}|\t)/m.test(text)) return literal(text)
  let at = 0,
    output = '',
    closing = ''
  const cursor = markdown.parse(text).cursor()
  while (cursor.next()) {
    if (cursor.name === 'FencedCode' && cursor.to === text.length) {
      const marks = cursor.node.getChildren('CodeMark')
      if (marks.length === 1) {
        const { from, to } = marks[0]
        const indent = text.slice(text.lastIndexOf('\n', from - 1) + 1, from).replace(/[^> \t]/g, ' ')
        closing = '\n' + indent + text.slice(from, to)
      }
    }
    if (cursor.from < at || !['CodeText', 'InlineCode', 'QuoteMark'].includes(cursor.name)) continue
    output += literal(text.slice(at, cursor.from)) + text.slice(cursor.from, cursor.to)
    at = cursor.to
  }
  return output + literal(text.slice(at)) + closing
}
