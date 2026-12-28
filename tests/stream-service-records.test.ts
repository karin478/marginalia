import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideRecord, guideCommand } from '../src/main/guide-record'
import { guideDocuments } from '../src/main/guide-files'
import type { Guide } from '../src/core/guide'
import type { Book } from '../src/core/types'

const ref = { section: 0, start: 0, end: 7, text: '风过远处的岩穴', title: '岩穴' }
const first = {
  id: 'c1-r1',
  topic: '风向',
  title: '追踪风声',
  blocks: [{ title: '耳听', text: '已核对的开篇', refs: [ref] }],
  concepts: [{ name: '风向标', meaning: '用来观测风向', kind: 'new' as const }],
}
const choice = { provider: 'claude' as const, model: 'fixture', effort: 'medium' as const }
const guide: Guide = {
  book: 'a'.repeat(64),
  title: '风洞',
  choice,
  selection: ['c1'],
  updated: 1,
  overview: { summary: '风声', glossary: [], style: '故事线' },
  chapters: [
    {
      source: { id: 'c1', title: '风向', first: 0, last: 0, from: 0, chars: 80 },
      plan: {
        summary: '分析风的作用',
        weight: 3,
        budget: 270,
        topics: [{ title: '风向', rounds: ['追踪风声', '余音'] }],
        layout: 'stream',
        depth: 10,
        fullTopics: [{ title: '风向', rounds: ['追踪风声', '风洞', '余音'] }],
      },
      partial: { rounds: [first], done: 1, total: 3, drafts: 1 },
      expansions: { 'c1-r1': [{ title: '展开', text: '额外的已审讲解', refs: [ref] }] },
      error: '不可导出的错误详情',
    },
  ],
  position: { chapter: 'c1', round: 'c1-r1', offset: 0.2 },
  marks: [],
  turns: [],
}

test('已审小节、深度与追加段落能保留，不把未完成章节当成整章', () => {
  const parsed = guideRecord.parse(guide)
  assert.deepEqual(parsed, guide)
  const c = guide.chapters[0]
  for (const entry of [
    { ...c, rounds: [first] },
    { ...c, partial: { ...c.partial, done: 4 } },
    { ...c, partial: { ...c.partial, drafts: 3 } },
    { ...c, partial: { ...c.partial, rounds: [{ ...first, id: 'c1-r2' }] } },
    { ...c, partial: { ...c.partial, rounds: [first, first] } },
    { ...c, partial: { ...c.partial, done: 0 } },
    { ...c, expansions: { 'c1-r2': c.expansions!['c1-r1'] } },
    { ...c, plan: { ...c.plan, depth: 15 } },
  ])
    assert(!guideRecord.safeParse({ ...guide, chapters: [entry] }).success)
  assert(!guideRecord.safeParse({ ...guide, selection: ['c2'] }).success)
  const { partial, ...base } = c
  const whole = { ...base, rounds: [first] }
  assert(guideRecord.safeParse({ ...guide, chapters: [whole] }).success)
})

test('新增指令拒绝裸提示词、非法深度与负序号', () => {
  const update = { type: 'write', weights: [3], total: 300, style: '按论点', choice, depth: 5 }
  for (const cmd of [
    update,
    { ...update, type: 'savePlan', depth: 20 },
    { type: 'prioritize', index: 0 },
    { type: 'expand', index: 0, choice },
    { type: 'expand', index: 0, round: 'c1-r1', choice },
  ]) {
    assert.deepEqual(guideCommand.parse(cmd), cmd)
    assert(!guideCommand.safeParse({ ...cmd, prompt: '任意文字' }).success)
  }
  for (const cmd of [
    { ...update, depth: 2 },
    { type: 'prioritize', index: -1 },
    { type: 'expand', index: 0, choice, round: '../私密' },
  ])
    assert(!guideCommand.safeParse(cmd).success)
})

test('桌面分章显示已审小节与追加段落，进度、原书链接及重试标识与完整章分开', () => {
  const book = { id: guide.book, title: guide.title, format: 'TXT' } as Book
  const docs = [...guideDocuments(book, guide, 0, [])]
  const get = (name: string) => docs.find((d) => d.name === name)?.content ?? ''
  const chapter = get('01 风向.md')
  assert.match(chapter, /已核对的开篇/)
  assert.equal(chapter.match(/额外的已审讲解/g)?.length, 1)
  assert.match(chapter, /yebian:\/\/read/)
  assert.match(get('目录.md'), /已可读|部分可读/)
  assert.match(get('目录.md'), /待重试/)
  assert.match(get('目录.md'), /#round-1/)
  assert.match(get('概念索引.md'), /风向标/)
  assert.match(get('讲解进度.md'), /已生成 0 \/ 1 章/)
  assert.match(get('讲解进度.md'), /追踪风声/)
  assert.doesNotMatch(JSON.stringify(docs), /不可导出的错误详情/)
  assert.equal(guide.chapters[0].rounds, undefined)
  assert.equal(guide.chapters[0].partial!.rounds[0].blocks.length, 1)
})

test('一次同步多章的部分进度，只更新涉及的讲解文件，目录和索引各生成一次', () => {
  const book = { id: guide.book, title: guide.title, format: 'TXT' } as Book
  const g = structuredClone(guide)
  for (const id of ['c2', 'c3']) {
    g.selection!.push(id)
    const chapter = structuredClone(g.chapters[0])
    chapter.source.id = id
    chapter.partial!.rounds[0].id = id + '-r1'
    g.chapters.push(chapter)
  }
  const docs = [...guideDocuments(book, g, new Set([0, 2]), [])]
  assert.deepEqual(
    docs.filter((d) => /^\d\d /.test(d.name)).map((d) => d.name),
    ['01 风向.md', '03 风向.md'],
  )
  assert.equal(docs.filter((d) => d.name === '目录.md').length, 1)
  assert.equal(docs.filter((d) => d.name === '概念索引.md').length, 1)
  assert(!docs.some((d) => d.folder === '原文'))
  assert.match(docs.find((d) => d.name === '目录.md')!.content, /02%20/)
})
