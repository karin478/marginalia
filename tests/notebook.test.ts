import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tagList, notePassage, notebookMd } from '../src/core/notebook'
import { makePrompt, evidence } from '../src/core/reading'
import type { Book, Mark } from '../src/core/types'
const book = { title: '街角', author: '林', format: 'EPUB', id: 'a'.repeat(64) } as Book
const mark: Mark = {
  id: 'n1',
  book: book.id,
  section: 1,
  title: '路',
  text: '树下有一张长椅。',
  start: 8,
  end: 16,
  kind: 'note',
  color: 'green',
  body: '作者把街道比作客厅。',
  created: 10,
  tags: ['隐喻', '人物'],
}
test('stable optional tags, deduplicated, clean labels work for Chinese and English', () => {
  assert.deepEqual(tagList('#隐喻，读 城, 人物； #隐喻 、#POV,  POV,#'), ['隐喻', '读 城', '人物', 'POV'])
  assert.equal(tagList(Array.from({ length: 30 }, (_, i) => String(i)).join(',')).length, 12)
})
test('question on one note includes the actual user thought in a separate field, without labels or unrelated history', () => {
  const p = notePassage(mark)
  assert.equal(p.note, mark.body)
  assert.ok(!('tags' in p) && !('id' in p) && !('body' in p))
  const prompt = makePrompt({
    title: book.title,
    question: '我的说法准确吗？',
    scope: 'selection',
    refs: [p],
    mode: 'strict',
    history: [],
  })
  assert.ok(prompt.includes('"读者笔记":"' + mark.body + '"'))
  assert.ok(prompt.includes('"材料":"' + mark.text + '"'))
  assert.ok(!prompt.includes('隐喻'))
  const saved = notePassage({ ...mark, kind: 'answer' }, book)
  assert.equal(saved.noteType, '保存的 AI 回答')
  assert.equal(saved.source, book.id)
  assert.equal(saved.sourceTitle, '街角')
  const refs = evidence({
    scope: 'selection',
    question: '说法',
    pins: [p, { ...p, note: '不同的观点' }],
    offset: 0,
    section: 0,
    sections: [],
  })
  assert.equal(refs.length, 2)
})
test('a topic notebook includes only chosen notes, all original links of saved answers and never archived titles', () => {
  const other = { ...book, id: 'b'.repeat(64), title: '桥头' }
  const hidden = { ...book, id: 'c'.repeat(64), title: '归档', archived: true }
  const md = notebookMd(
    [book, other, hidden],
    [
      mark,
      { ...mark, book: other.id, kind: 'answer', related: [notePassage(mark, book)], body: '有前提 [1]' },
      { ...mark, book: hidden.id, body: '不该出现' },
    ],
    '隐喻',
  )
  assert.ok(md.includes('街角') && md.includes('桥头'))
  assert.ok(md.includes('#隐喻') && md.includes('有前提'))
  assert.ok(md.includes('yebian://read/' + book.id))
  assert.ok(md.includes('yebian://read/' + other.id))
  assert.ok(!md.includes('归档') && !md.includes('不该出现'))
})
test('multi-page notes include every local fragment once and never reuse saved answer sources as highlights', async () => {
  const { noteParts, noteSources } = await import('../src/core/annotations')
  const related = [{ title: '续页', section: 2, start: 0, end: 2, text: '旁边' }]
  const both = { ...mark, related }
  const parts = noteParts(both)
  assert.equal(parts.length, 2)
  assert.equal(parts[1].section, 2)
  assert.equal(noteParts({ ...both, kind: 'answer' }).length, 1)
  assert.equal(noteParts({ ...both, related: [{ ...related[0], source: 'another' }] }).length, 1)
  const refs = noteSources(both)
  assert.equal(refs.length, 2)
  assert.equal(refs[0].note, mark.body)
  assert.equal(refs[1].note, undefined)
  assert.equal(refs[1].text, '旁边')
  assert.ok(!('tags' in refs[0]))
  const found = evidence({
    scope: 'notes',
    section: 1,
    offset: 0,
    sections: [],
    question: '旁边',
    pins: [],
    notes: [both],
  })
  assert.ok(found.some((r) => r.section === 2 && r.note === mark.body))
})
