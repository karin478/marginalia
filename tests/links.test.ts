import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readerUrl, parseReaderUrl } from '../src/core/links'
import { toMarkdown } from '../src/core/reading'
import type { Mark, Turn } from '../src/core/types'
const book = 'ae'.repeat(32),
  other = 'bc'.repeat(32)
const ref = { section: 2, start: 184, end: 195 }
test('stable book addresses refer only to existing IDs and UTF-16 positions', () => {
  const url = readerUrl(book, ref)
  assert.equal(url, 'yebian://read/' + book + '?section=3&start=184&end=195')
  assert.deepEqual(parseReaderUrl(url), { book, ...ref })
  for (const value of [
    url + '&send=now',
    url.replace('section=3', 'section=0'),
    url.replace('yebian', 'file'),
    url.replace('read', 'do'),
    url.replace(book, '../../profile'),
    url.replace('=184', '=-1'),
    url.replace('=184', '=299'),
    url.replace('=184', '=100000000000000000000'),
    url.replace('read', 'me:pass@read'),
    url + '#agent',
    url.replace('195', '1.9'),
    url.replace(book, 'AA'),
  ])
    assert.equal(parseReaderUrl(value), null)
  assert.equal(readerUrl('../file', ref), '')
})
test('export can return to the note and each original book, blocks active markup in copied source text', () => {
  const mark: Mark = {
    id: '1',
    book,
    ...ref,
    body: '我的想法',
    created: 1,
    text: '<img src="https://remote/">\n![track](https://img/)\n![[attach]]',
    color: 'green',
    kind: 'note',
    title: '这一章',
  }
  const turn: Turn = {
    provider: 'codex',
    question: '有哪些联系？',
    answer: '见 [1]。',
    created: 1,
    refs: [{ ...mark, source: other, sourceTitle: '参照书' }],
  }
  const md = toMarkdown({ id: book, title: '例子', format: 'EPUB', author: '作者' }, [mark], [turn])
  assert.ok(md.includes('[回到原文](' + readerUrl(book, ref) + ')'))
  assert.ok(md.includes(readerUrl(other, ref)))
  assert.ok(!md.includes('<img') && !md.includes('![track]') && !md.includes('![[attach]]'))
  assert.ok(!md.includes('/Users/'))
})
