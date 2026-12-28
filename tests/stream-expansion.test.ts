import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import type { Guide, GuideChoice, GuideRound } from '../src/core/guide'
import { expandGuide } from '../src/core/guide-depth'
const text = '清晨，灯塔发出两声短笛，汽船转向岸边。远处雾带仍未散去。'
const passage = { text, section: 0, start: 60, end: 60 + text.length, title: '第一章' }
const quote = '灯塔发出两声短笛'
const anchor = { ...passage, text: quote, start: 63, end: 63 + quote.length }
function book(choice: GuideChoice, n = 2): Guide {
  const rounds: GuideRound[] = Array.from({ length: n }, (_, i) => ({
    id: 'c1-r' + (i + 1),
    topic: '听见',
    title: '航线' + i,
    blocks: [{ title: '', text: '船靠岸。', refs: [anchor] }],
    concepts: [],
  }))
  return {
    book: 'a'.repeat(64),
    title: '试验',
    choice,
    updated: 1,
    selection: ['c1'],
    chapters: [
      { source: { id: 'c1', title: '起雾', first: 0, last: 0, from: 60, chars: text.length }, rounds },
    ],
    turns: [],
    marks: [
      { chapter: 'c1', round: 'c1-r1', key: 'k', text: '这是笔记机密', title: '笔记', refs: [], created: 1 },
    ],
  }
}
const unit = (id: string) => ({ id, title: '短笛的作用', text: '两声短笛给出了可听见的信号。', sources: [1] })
const writing = (p: string) =>
  JSON.stringify({ items: JSON.parse(p.split('\n').at(-1)!).units.map((u: { id: string }) => unit(u.id)) })
for (const provider of ['claude', 'codex', 'deepseek'] as const) {
  test(
    provider + ' deepens just a reviewed partial section from local anchors; editor corrects in place',
    async () => {
      const b = book({ provider, model: 'fake' })
      const c = b.chapters[0]
      c.partial = { rounds: c.rounds!, done: 1, total: 2 }
      delete c.rounds
      const before = structuredClone(b),
        prompts: string[] = []
      const out = await expandGuide(
        b,
        0,
        'c1-r2',
        [passage],
        async (p) => {
          prompts.push(p)
          assert(!p.includes('笔记机密') && !p.includes('c1-r1'))
          assert(p.includes('灯塔发出两声短笛'))
          return p.startsWith('页边·深入展开')
            ? writing(p)
            : JSON.stringify({
                ok: false,
                changes: [{ ...unit('c1-r2'), text: '听见两声短笛，汽船才转向。' }],
              })
        },
        3,
      )
      assert.deepEqual(Object.keys(out), ['c1-r2'])
      assert.equal(out['c1-r2'][0].text, '听见两声短笛，汽船才转向。')
      assert.deepEqual(out['c1-r2'][0].refs, [anchor])
      assert.equal(prompts.length, 2)
      assert(prompts[1].startsWith('页边·独立审校'))
      assert.deepEqual(b, before)
    },
  )
}
test('chapter expansion is bounded and keeps previously expanded rounds untouched', async () => {
  const b = book({ provider: 'claude', model: '' }, 18)
  b.chapters[0].expansions = { 'c1-r1': [b.chapters[0].rounds![0].blocks[0]] }
  let active = 0,
    peak = 0,
    calls = 0
  const pieces: string[] = []
  const out = await expandGuide(
    b,
    0,
    undefined,
    [passage],
    async (p) => {
      calls++
      peak = Math.max(++active, peak)
      await tick()
      active--
      return p.startsWith('页边·深入展开') ? writing(p) : '{"ok":true}'
    },
    2,
    (r) => pieces.push(...Object.keys(r)),
  )
  assert.equal(peak, 2)
  assert(calls < 34)
  assert.equal(out['c1-r1'], undefined)
  assert.equal(Object.keys(out).length, 17)
  assert.deepEqual(pieces.sort(), Object.keys(out).sort())
})
test('unread, stale, unselected, duplicate or invalid sources are rejected; provider outages never retried', async () => {
  const b = book({ provider: 'codex', model: '' })
  let sent = 0
  const offline = async () => {
    sent++
    throw Error('offline')
  }
  await assert.rejects(expandGuide(b, 0, 'c1-r9', [passage], offline, 2))
  await assert.rejects(expandGuide(b, 0, 'c1-r1', [{ ...passage, text: '原文变了' }], offline, 2))
  await assert.rejects(expandGuide({ ...b, selection: [] }, 0, 'c1-r1', [passage], offline, 2))
  assert.equal(sent, 0)
  await assert.rejects(expandGuide(b, 0, 'c1-r1', [passage], offline, 2), /offline/)
  assert.equal(sent, 1)
  await assert.rejects(
    expandGuide(
      b,
      0,
      'c1-r1',
      [passage],
      async () => JSON.stringify({ items: [{ ...unit('c1-r1'), sources: [88] }] }),
      2,
    ),
    /核对/,
  )
  await assert.rejects(
    expandGuide(
      b,
      0,
      'c1-r1',
      [passage],
      async (p) =>
        p.startsWith('页边·深入展开') ? writing(p) : JSON.stringify({ ok: false, changes: [unit('c1-r2')] }),
      2,
    ),
    /核对/,
  )
  await assert.rejects(
    expandGuide(
      b,
      0,
      undefined,
      [passage],
      async () => JSON.stringify({ items: [unit('c1-r2'), unit('c1-r2')] }),
      2,
    ),
    /核对/,
  )
})
