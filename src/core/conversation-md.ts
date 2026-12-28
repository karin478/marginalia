import { answerText, line, block, warning, evidenceBlocks, isJournal } from './export-text'
import { independent, type Turn, type Book, providerName } from './types'
import { locationLabel, materialScope, viewLabel } from './reading'
import { backlink } from './links'
import { verifiedPassages, quoteChecks } from './provenance'

export type TranscriptMode = 'text' | 'links' | 'evidence'

export function conversationMarkdown(
  book: Pick<Book, 'id' | 'title'>,
  turns: Turn[],
  mode: TranscriptMode = 'links',
) {
  const chosen = turns.filter((t) => !t.error && t.answer.trim())
  if (!chosen.length) return ''
  const md = [book.id === independent ? '# 自由对话' : '# 《' + line(book.title) + '》阅读对谈']
  for (const [index, t] of chosen.entries()) {
    md.push('## ' + (index + 1) + ' · ' + line(t.question))
    if (mode === 'evidence' && t.reply)
      md.push('待核对的 ' + providerName[t.reply.provider] + ' 回答', block(t.reply.quote))
    md.push(
      '**' +
        providerName[t.provider] +
        '**' +
        (t.scope ? ' · ' + materialScope(t) : '') +
        (mode === 'text'
          ? ''
          : [t.model, t.effort]
              .filter(Boolean)
              .map((x) => ' · ' + line(x!))
              .join('')),
      answerText(t.answer),
    )
    const caution = warning(t)
    if (caution) md.push('> ' + caution)
    if (mode === 'text') continue
    if (t.view) {
      const link = backlink(t.edition ?? book.id, t.view).replace('[回到原文]', '[回到提问位置]')
      md.push('提问时 · ' + line(viewLabel(t.view)) + (link ? ' · ' + link : ''))
    }
    const checks = quoteChecks(t.answer, t.refs)
    for (const [i, ref] of t.refs.entries()) {
      const targets = verifiedPassages(i + 1, checks)
      const location = (ref.sourceTitle ? '《' + line(ref.sourceTitle) + '》 · ' : '') + locationLabel(ref)
      const link = (isJournal(ref) ? [] : targets.length ? targets : [ref])
        .map((p, ix) => {
          const link = backlink(ref.source ?? ref.edition ?? t.edition ?? book.id, p)
          return targets.length > 1 ? link.replace('[回到原文]', '[引文 ' + (ix + 1) + ']') : link
        })
        .filter(Boolean)
        .join(' · ')
      md.push(
        '[' +
          (i + 1) +
          '] ' +
          location +
          (ref.ocr ? ' · OCR' : '') +
          (ref.image ? ' · 附图保存在页边' : '') +
          (link ? ' · ' + link : ''),
      )
      if (mode === 'evidence') md.push(...evidenceBlocks(ref))
    }
  }
  return md.join('\n\n') + '\n'
}
