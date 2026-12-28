import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { DialogMemory, DialogTurn, localBooks } from '../src/main/dialog'
import type { DialogSession } from '../src/core/types'

const fixture = (rows: string[]) => {
  const db = new DatabaseSync(':memory:')
  db.exec(
    'CREATE TABLE reading_content(book TEXT, section INTEGER, title TEXT,text TEXT,ocr INTEGER,PRIMARY KEY(book,section))',
  )
  const insert = db.prepare('INSERT INTO reading_content VALUES(?,?,?,?,?)')
  rows.forEach((s, i) => insert.run('one', i, '第' + (i + 1) + '节', s, i % 2))
  insert.run('other', 31, '其他书', '潮线'.repeat(9000), 0)
  return { db, lookup: localBooks(db) }
}
const session: DialogSession = {
  book: 'one',
  created: 1,
  scope: 'book',
  thread: 'island',
  mode: 'strict',
  refs: [],
}

test('本书关键词优先命中后文的密集论述，覆盖前中后，保留原节号、OCR、字偏移和三段限制', () => {
  const text = Array.from(
    { length: 20 },
    (_, i) => '第' + (i + 1) + '节 ' + (i === 19 ? '解释潮线，潮线随季节改变，旧潮线已不再明显。' : '潮线。'),
  )
  const { db, lookup } = fixture(text)
  try {
    const found = lookup.search('one', '潮线')
    assert.equal(found.length, 3)
    assert.equal(found[0].section, 19)
    assert.ok(found.some((p) => p.section <= 5))
    assert.ok(found.some((p) => p.section >= 7 && p.section <= 12))
    for (const p of found) {
      assert.equal(p.text, text[p.section].slice(p.start, p.end))
      assert.equal(p.ocr, !!(p.section % 2))
      assert.ok(p.end - p.start <= 1560)
    }
    const turn = new DialogTurn(session, new DialogMemory(), lookup)
    turn.begin('问题')
    turn.more('{"yebian":[{"section":0},{"section":1}],"keyword":"潮线","book":"other"}')
    assert.deepEqual(
      turn.refs.map((p) => p.section),
      [0, 1, 19],
    )
    assert.equal(turn.fetched, 3)
    assert.deepEqual(lookup.search('one', '   '), [])
  } finally {
    db.close()
  }
})

test('同一长节有多个独立命中，窗口不重叠，靠近尾部的密集解释可优先，文中数字不被当作位置', () => {
  const text =
    '潮线，一处提及。' +
    '甲'.repeat(3200) +
    '潮线，讨论。' +
    '乙'.repeat(2900) +
    '晚间潮线比晨间潮线更深，依据潮线条纹可见差别。'
  const { db, lookup } = fixture([text])
  try {
    const refs = lookup.search('one', '潮线')
    assert.equal(refs.length, 3)
    assert.match(refs[0].text, /晚间潮线/)
    const sorted = refs.toSorted((a, b) => a.start - b.start)
    for (const [i, r] of sorted.entries()) {
      assert.equal(r.text, text.slice(r.start, r.end))
      assert.ok(!i || r.start >= sorted[i - 1].end)
    }
  } finally {
    db.close()
  }
})

test('等频时密集片段优先，关键词逐字匹配，英文忽略大小写，UTF-16 截断不拆代理对', () => {
  const line = 'İ'.repeat(16) + '甲'.repeat(100) + '🌙'.repeat(210) + 'a+[d]? ' + '🌙'.repeat(1100)
  const { db, lookup } = fixture(['潮线' + '前'.repeat(770) + '潮线', '潮线与另一道潮线', line])
  try {
    assert.equal(lookup.search('one', '潮线')[0]?.section, 1)
    assert.deepEqual(lookup.search('one', '%_'), [])
    const [ref] = lookup.search('one', 'A+[D]?')
    assert.equal(ref.section, 2)
    assert.ok(ref.text.isWellFormed())
    assert.equal(ref.text, line.slice(ref.start, ref.end))
    assert.match(ref.text, /a\+\[d\]\?/)
  } finally {
    db.close()
  }
})

test('括号、花括号、反斜线等字符作为字面量，不允许把关键词当正则或 SQL', () => {
  const { db, lookup } = fixture(['右括号 } 与符号 [\\]。'])
  try {
    assert.equal(lookup.search('one', '}').length, 1)
    assert.equal(lookup.search('one', '[\\]').length, 1)
    assert.deepEqual(lookup.search('one', '.*'), [])
    assert.deepEqual(lookup.search('one', "' OR 1=1 --"), [])
  } finally {
    db.close()
  }
})

test('最后一批明确要求按已有材料列出未知，第三次请求拒绝且不读库、不写正文，无全书范围不允许检索', () => {
  const calls: string[] = []
  const lookup = {
    outline: () => [],
    excerpt: (book: string, section: number) => {
      calls.push(book)
      return { section, start: 0, end: 2, title: '题', text: '示例' }
    },
    search: (book: string) => {
      calls.push(book)
      return []
    },
  }
  const task = new DialogTurn(session, new DialogMemory(), lookup)
  task.begin('问')
  task.more('{"yebian":[{"section":0}]}')
  const last = task.more('{"yebian":[],"keyword":"没有的词"}')!
  assert.match(last, /上限/)
  assert.match(last, /已有材料/)
  assert.match(last, /列出.*(未知|无法确定|缺少)/)
  assert.doesNotMatch(last, /yebian/)
  const before = task.event('same')
  assert.throws(() => task.more('{"yebian":[{"section":6}],"keyword":"不要查"}'), /已达到.*缩小.*重试/)
  assert.deepEqual(task.event('same'), before)
  assert.deepEqual(calls, ['one', 'one'])
  for (const scope of ['free', 'nearby'] as const) {
    const outside = new DialogTurn({ ...session, scope }, new DialogMemory(), lookup)
    outside.begin('问')
    assert.equal(outside.more('{"yebian":[],"keyword":"潮线"}'), undefined)
  }
  assert.deepEqual(calls, ['one', 'one'])
})
