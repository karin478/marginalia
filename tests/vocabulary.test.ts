import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wordContext, clozeWord, vocabularyTsv } from '../src/core/vocabulary'
import type { Mark, Book } from '../src/core/types'
import { noteParts, noteSources } from '../src/core/annotations'
import { toMarkdown } from '../src/core/reading'

function collect(text: string, term: string): Mark {
  const start = text.lastIndexOf(term)
  const selection = { section: 3, title: '一', text: term, start, end: start + term.length }
  const context = wordContext(selection, { text, title: '一', ocr: true })
  return {
    ...selection,
    kind: 'word',
    id: 'id',
    book: 'a'.repeat(64),
    color: 'green',
    created: 3,
    body: '读者猜测的意思',
    context,
  }
}
test('Chinese and English context preserves exact occurrence, decimals and closing punctuation', () => {
  const n = collect('另一个词。“潮声很轻，像叹息。”下一句。', '叹息')
  assert.equal(n.context?.text, '“潮声很轻，像叹息。”')
  assert.equal(collect('另一个词。“潮声很轻，像叹息。”下一句。', '另一个词').context?.text, '另一个词。')
  assert.equal(n.context?.ocr, true)
  assert.equal(clozeWord(n), '“潮声很轻，像______。”')
  const e = collect('Rain. The boat drew 2.5 metres of water. Gone.', 'drew')
  assert.equal(e.context?.text, 'The boat drew 2.5 metres of water.')
  assert.equal(clozeWord(e), 'The boat ______ 2.5 metres of water.')
  assert.equal(
    clozeWord(collect('One light overtook another light.', 'light')),
    'One light overtook another ______.',
  )
})
test('context extraction stays near the word, handles hard linebreaks, guards stale locations and surrogate pairs', () => {
  const text = '🙂'.repeat(320) + 'dawn' + '🍀'.repeat(320)
  const n = collect(text, 'dawn')
  const c = n.context!
  assert.ok(c.text.length <= 540)
  assert.equal(c.text, text.slice(c.start, c.end))
  assert.equal(c.text.isWellFormed(), true)
  assert.equal(collect('past\nA pale dawn\nnext', 'pale').context?.text, 'A pale dawn')
  assert.equal(wordContext(n, { text: 'unrelated page', title: '一' }), undefined)
  assert.equal(clozeWord(collect('dawn', 'dawn')), null)
})
test('the quotation and personal definition stay distinct for the model, highlights and Markdown', () => {
  const n = collect('The ferry cast off at noon.', 'cast off')
  const refs = noteSources(n)
  assert.equal(refs.length, 2)
  assert.equal(refs[0].note, n.body)
  assert.equal(refs[0].noteType, '读者笔记')
  assert.equal(refs[1].text, n.context?.text)
  assert.equal(refs[1].note, undefined)
  assert.equal(noteParts(n).length, 1)
  const md = toMarkdown({ title: '海港', author: '', format: 'TXT' }, [n])
  for (const term of ['生词', '> The ferry cast off at noon.', '读者猜测的意思', 'yebian://read/'])
    assert.ok(md.includes(term))
})
test('vocabulary TSV has five plain UTF-8 fields, neutralizes formulas and preserves source links', () => {
  const m = collect('A calm night.', 'calm')
  m.body = ' \n=cmd\t\rtest'
  const text = vocabularyTsv([{ title: '港口\n笔记', id: m.book } as Book], [m, { ...m, kind: 'note' }])
  const row = text.trimEnd().split('\n')
  assert.equal(row.length, 1)
  const cols = row[0].split('\t')
  assert.deepEqual(cols.slice(0, 4), ['calm', 'A calm night.', "'=cmd test", '港口 笔记'])
  assert.match(cols[4], /^yebian:\/\/read\/a{64}\?section=4&start=2&end=6$/)
})
