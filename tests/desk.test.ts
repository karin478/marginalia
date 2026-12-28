import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deskRecord } from '../src/main/records'
import {
  addRows,
  newDesk,
  readSoFar,
  expandRow,
  compareNote,
  matrixNote,
  applyCells,
  cellPassage,
  castPrompt,
  matrixPrompt,
  parseCast,
  visibleAt,
} from '../src/core/desk'
import { passage } from '../src/core/reading'
const book = 'b'.repeat(64),
  extra = 'c'.repeat(64)
const sections = [
  { title: '序', text: '很早以前。\n小婉站在旧桥上。\n她也叫婉儿。\n更远的地方。\n婉儿来过。' },
  { title: '重逢', text: '花开了。小婉从未离开。后来的秘密。婉儿回来了。' },
  { title: '尾声', text: '两人结了婚。' },
]
const p = passage(sections, 0, 6, 13),
  q = passage(sections, 0, 14, 20)
test('collect text only, across sources, deduplicate identical spans, cap at six and keep related cells in order', () => {
  let d = addRows(newDesk(), [p, p, { ...p, source: extra }, q])
  assert.equal(d.rows.length, 3)
  assert.ok(deskRecord.safeParse(d).success)
  assert.throws(() => addRows(d, [{ ...p, image: 'data:' }]))
  assert.throws(() =>
    addRows(d, [...Array.from({ length: 6 }, (_, section) => ({ ...q, section: section + 2 }))]),
  )
  assert.ok(!deskRecord.safeParse({ ...d, rows: [{ id: 'xx', p: { ...p, start: -2 } }] }).success)
  assert.ok(!deskRecord.safeParse({ ...d, rows: [...d.rows, d.rows[0]] }).success)
  assert.ok(
    !deskRecord.safeParse({
      ...d,
      cells: [{ row: 'missing', col: d.cols[0].id, text: '?', locked: false, kind: 'own' }],
    }).success,
  )
  const note = compareNote({ ...d, comment: '一人两名。' }, book)
  assert.equal((note.match(/yebian:\/\//g) ?? []).length, 3)
  assert.ok(note.includes(extra) && note.includes(book) && note.includes('一人两名。'))
  assert.deepEqual(expandRow(p, sections[0].text, 1), { before: '很早以前。\n', after: '。\n她也叫婉儿。' })
  assert.equal(expandRow(p, 'other', 1), null)
})
test('person timeline clips all text including context at the read edge and reports missing pages', () => {
  const view = { section: 1, end: 11 }
  const result = readSoFar(sections, '小婉、婉儿', view)
  assert.equal(result.hits.length, 4)
  assert.ok(result.hits[0].text.includes('小婉'))
  assert.ok(!JSON.stringify(result).includes('秘密'))
  assert.ok(!JSON.stringify(result).includes('结了婚'))
  assert.equal(readSoFar(sections, '小婉、婉儿', { section: 0, end: 10 }).hits.length, 1)
  assert.equal(readSoFar(sections, '小婉', undefined).hits.length, 0)
  assert.equal(readSoFar(sections, '小婉', view, new Set([1])).pending, 1)
  assert.ok(!visibleAt(view, { section: 1, end: 6 }))
  assert.ok(!visibleAt(view, undefined))
  assert.ok(visibleAt(view, { section: 2, end: 0 }))
  const ask = castPrompt('小婉', result.hits)
  assert.ok(!ask.includes('秘密') && !ask.includes('结了婚'))
  const items = parseCast(
    result.hits,
    JSON.stringify([
      { ref: 1, quote: '小婉站在旧桥上', text: '旧桥', kind: 'fact' },
      { ref: 1, quote: '她后来', text: '流浪', kind: 'guess' },
      { ref: 2, quote: '婉儿', text: '小名', kind: 'guess' },
    ]),
  )
  assert.deepEqual(
    items.map((i) => i.kind),
    ['fact', 'guess'],
  )
  assert.ok(!JSON.stringify(items).includes('流浪'))
})
test('validate evidence by row and column, distinguish inference, retain manual edits, link exact substring', () => {
  let d = addRows(newDesk(), [p, q])
  const col = d.cols[0].id,
    row = d.rows[0].id
  const jobs = [
    { row, col },
    { row: d.rows[1].id, col },
  ]
  assert.ok(matrixPrompt(d, jobs).includes(p.text))
  const reply = JSON.stringify([
    { job: 1, text: '桥|边', quote: '旧桥', kind: 'guess' },
    { job: 2, text: '臆测', quote: '没有写过', kind: 'fact' },
    { job: 9, text: '乱填', quote: '旧桥', kind: 'fact' },
  ])
  const { desk, skipped } = applyCells(d, jobs, reply)
  assert.equal(desk.cells.length, 1)
  assert.equal(skipped, 1)
  const cell = desk.cells[0]
  assert.equal(cell.kind, 'guess')
  const exact = cellPassage(p, cell.quote)
  assert.equal(exact.text, '旧桥')
  assert.equal(sections[0].text.slice(exact.start, exact.end), '旧桥')
  const md = matrixNote(desk, book)
  assert.ok(
    md.includes('推断') &&
      md.includes('桥\\|边') &&
      md.includes('start=' + exact.start + '&end=' + exact.end),
  )
  const manual = { ...desk, cells: [{ ...cell, text: '已改', kind: 'own' as const, locked: true }] }
  assert.equal(applyCells(manual, jobs, reply).desk.cells[0].text, '已改')
  assert.ok(!deskRecord.safeParse({ ...desk, cells: [{ ...cell, quote: '伪造证据' }] }).success)
  assert.throws(() => applyCells(d, jobs, '乱码'))
})

test('exclude a false name match across reopen and reject malformed stored offsets', () => {
  const valid = { id: 'p1', names: '小婉、婉儿', note: '', at: { section: 1, end: 20 }, excluded: ['0-6'] }
  const desk = { ...newDesk(), people: [valid] }
  assert.deepEqual(deskRecord.parse(desk), desk)
  assert.ok(!deskRecord.safeParse({ ...desk, people: [{ ...valid, excluded: ['../../'] }] }).success)
})
test('in-flight matrix results merge by the original job, preserving renamed columns and even unlocked edits', () => {
  const d = addRows(newDesk(), [p, q])
  const jobs = d.rows.flatMap(({ id: row }) => d.cols.map(({ id: col }) => ({ row, col })))
  const reply = JSON.stringify(
    jobs.map((_, i) => ({
      job: i + 1,
      quote: i < 4 ? '旧桥' : '婉儿',
      text: String(i + 1),
      kind: 'fact',
    })),
  )
  const live = {
    ...d,
    comment: '正在改',
    cols: d.cols.map((c, i) => (i === 1 ? { ...c, name: '新问题' } : c)),
    rows: d.rows.slice(0, 1),
    cells: [{ ...jobs[0], kind: 'own' as const, text: '手动改过又解锁', locked: false }],
  }
  const { desk, skipped } = applyCells(live, jobs, reply, d)
  assert.deepEqual(
    desk.cells.map((c) => c.text),
    ['手动改过又解锁', '3', '4'],
  )
  assert.equal(desk.comment, '正在改')
  assert.equal(skipped, 6)
})
test('a missing quote marks only the failed job and does not flag a changed cell', () => {
  const d = addRows(newDesk(), [p])
  const jobs = d.cols.map(({ id: col }) => ({ row: d.rows[0].id, col }))
  const live = { ...d, cells: [{ ...jobs[0], text: '人工', locked: true, kind: 'own' as const }] }
  const out = applyCells(live, jobs, '[{"job":3,"quote":"旧桥","kind":"fact","text":"可核实"}]', d)
  assert.deepEqual(out.missing, [jobs[1], jobs[3]])
})
