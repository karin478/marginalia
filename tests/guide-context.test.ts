import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideContext, guideNotes, toggleGuideMark, finishGuide } from '../src/core/guide-context'
import type { Guide, GuideFocus, GuideTurn } from '../src/core/guide'
import { roundFocus } from '../src/core/guide-pages'

const sections = [
  '在日常行动中，片面的态度带来补偿。',
  '这里写的是与本题无关的其他故事。',
  '补偿（compensation）是平衡、调节或补充。',
].map((text, section) => ({ text, section, title: ['引子', '旁支', '定义'][section] }))
const ref = { ...sections[0], start: 0, end: sections[0].text.length }
const focus: GuideFocus = {
  chapter: 'c1',
  round: 'c1-r1',
  key: 'c1:r',
  title: '偏向',
  text: '示例中的小明总在分析。',
  refs: [ref],
}
const turn: GuideTurn = {
  ...focus,
  id: 'q1',
  created: 2,
  question: '这是原文吗？',
  answer: '作者没有写小明。',
  model: 'test',
  context: '第一版',
}
function fixture(): Guide {
  return {
    book: 'a'.repeat(64),
    title: '书名',
    choice: { provider: 'codex', model: '' },
    updated: 1,
    chapters: sections.map((s, i) => ({
      source: { id: 'c' + (i + 1), first: i, last: i, from: 0, title: s.title, chars: s.text.length },
      plan: {
        summary: '这一章的概括',
        weight: 3,
        topics: [{ title: '主题', rounds: ['标题'] }],
        budget: 160,
      },
      rounds: [
        {
          id: 'c' + (i + 1) + '-r1',
          title: '讲解' + i,
          topic: '主题',
          blocks: [
            {
              title: '原理',
              text: i === 0 ? '为什么会有补偿' : '其他内容',
              refs: [{ ...s, start: 0, end: s.text.length }],
            },
          ],
          concepts: [{ name: '补偿', meaning: '平衡', kind: 'new' }],
        },
      ],
    })),
    marks: [{ ...focus, text: '私人的其他笔记', created: 1 }],
    turns: [{ ...turn }, { ...turn, id: 'q2', answer: '不相干的私事' }],
  }
}
test('提问以焦点、当前轮次与原文为主，主动查到跨章定义，避免夹带不相关的笔记和分支', () => {
  const g = fixture()
  const ctx = guideContext(g, sections, focus, '这里的补偿是什么意思？')
  assert.equal(ctx.refs[0].text, ref.text)
  assert(ctx.refs.some((p) => p.section === 2))
  assert.match(ctx.prompt, /小明总在分析/)
  assert.match(ctx.prompt, /为什么会有补偿/)
  assert.doesNotMatch(ctx.prompt, /不相干的私事|私人的其他笔记|作者没有写小明/)
})
test('指代紧跟所属对话，旧回答不作作者证据，允许明确回顾笔记', () => {
  const g = fixture()
  const { prompt } = guideContext(g, sections, focus, '再举个例子', 'q1')
  assert.match(prompt, /作者没有写小明/)
  assert.doesNotMatch(prompt, /不相干的私事/)
  assert.match(guideContext(g, sections, focus, '我之前标记过什么？').prompt, /私人的其他笔记/)
  assert.throws(() => guideContext(g, sections, focus, '继续', 'missing'))
})
test('讲解不受问答与标记影响，重写后保留所选内容和问答，导出有出处', () => {
  const g = fixture()
  const before = JSON.stringify(g.chapters)
  toggleGuideMark(g, focus)
  assert.equal(g.marks.length, 2)
  assert.equal(JSON.stringify(g.chapters), before)
  g.chapters[0].rounds![0].blocks[0].text = '后来的新稿'
  const md = guideNotes(g)
  assert.match(md, /小明总在分析/)
  assert.match(md, /这是原文吗？/)
  assert.match(md, /作者没有写小明/)
  assert.match(md, /yebian:\/\/read/)
  assert.doesNotMatch(md, /后来的新稿/)
  toggleGuideMark(g, focus)
  assert.equal(g.marks.length, 1)
  finishGuide(g)
  assert.equal(g.chapters[0].rounds![0].concepts[0].kind, 'new')
  assert.equal(g.chapters[1].rounds![0].concepts[0].kind, 'known')
})
test('长历史不丢本轮问题及原文，定位失效不伪造证据', () => {
  const g = fixture()
  g.turns[0].answer = '文'.repeat(200000)
  const ctx = guideContext(g, sections, focus, '那具体呢？', 'q1')
  assert(ctx.prompt.length <= 60000)
  assert(ctx.prompt.includes('那具体呢？'))
  const stale = guideContext(
    g,
    sections.map((s) => ({ ...s, text: '原文已经变化' })),
    focus,
    '查证这句话',
  )
  assert(!stale.refs.some((r) => r.text === ref.text))
})

test('作者、文中人物的提问和否定授权不附带任何个人记录，主动回顾区分标记与问答', () => {
  const g = fixture()
  for (const q of [
    '作者之前提到的补偿是什么意思？',
    '他之前问什么？',
    '我想问作者的笔记里写的是什么？',
    '不要看我的笔记，只解释书里这段',
    '我不想引用我之前问过的问题',
  ]) {
    assert.doesNotMatch(
      guideContext(g, sections, focus, q).prompt,
      /私人的其他笔记|不相干的私事|作者没有写小明/,
      q,
    )
  }
  const marks = guideContext(g, sections, focus, '我之前标记过什么？').prompt
  assert.match(marks, /私人的其他笔记/)
  assert.doesNotMatch(marks, /作者没有写小明|不相干的私事/)
  const qa = guideContext(g, sections, focus, '我们上次讨论过什么？').prompt
  assert.match(qa, /作者没有写小明/)
  assert.doesNotMatch(qa, /私人的其他笔记/)
})

test('限定概念查笔记时不夹带其他笔记，未匹配不随意采样，保留长笔记的命中上下文', () => {
  const g = fixture()
  g.marks.push({ ...focus, text: '甲'.repeat(800) + '补偿可用于解释行为。' + '乙'.repeat(800), created: 3 })
  g.turns.push({ ...turn, id: 'q3', question: '补偿是什么？', answer: '这个回答与主题相关', created: 4 })
  const query = (q: string) => guideContext(g, sections, focus, q).prompt
  assert.match(query('我之前标过关于补偿的内容吗？'), /补偿可用于解释行为/)
  assert.doesNotMatch(query('我之前标过关于补偿的内容吗？'), /私人的其他笔记|这个回答与主题相关|不相干的私事/)
  assert.match(query('我之前问过补偿吗？'), /这个回答与主题相关/)
  assert.doesNotMatch(query('我之前问过补偿吗？'), /作者没有写小明|私人的其他笔记|不相干的私事/)
  assert.doesNotMatch(
    query('我之前问过自动化吗？'),
    /作者没有写小明|私人的其他笔记|不相干的私事|这个回答与主题相关/,
  )
})

test('口语回顾能找回标记和问答，但不会用不相干的笔记代替未命中的主题', () => {
  const g = fixture()
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '总结一下我的笔记',
    '帮我整理我的笔记',
    '请梳理一下我的笔记',
    '回顾一下我在这本书里的笔记',
  ]) {
    assert.equal(notes(q).length, 3, q)
    assert.match(notes(q).join(''), /私人的其他笔记/)
    assert.match(notes(q).join(''), /作者没有写小明/)
  }
  for (const q of [
    '整理我的笔记中关于航海的部分',
    '我之前问过自动化吗？',
    '总结一下我的笔记中关于「磁极」的内容',
  ])
    assert.deepEqual(notes(q), [], q)
})

test('区分笔记调用、引语及否定，保留引号内的检索词', () => {
  const g = fixture()
  g.turns.push({ ...turn, id: 'quote', question: '不用之用是什么？', answer: '引语对应的答案。', created: 4 })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '我之前问过‘不用之用’吗？',
    '我上次问过「不用之用」吗？',
    '不用剧透，查一下我之前问过“ 不用之用 ”吗？',
  ]) {
    assert.equal(notes(q).length, 1, q)
    assert.match(notes(q)[0], /引语对应的答案/)
  }
  for (const q of [
    '不要参考我的笔记',
    '请勿查看我的笔记',
    '别调取我的标记',
    '忽略我之前的问答',
    '不要看我的笔记里关于「不用之用」的部分',
    '作者说“我之前问过什么”，是什么意思？',
    '“我的笔记”',
  ]) {
    assert.deepEqual(notes(q), [], q)
  }
})

test('概览型笔记请求不会把“有”、分章方式或长度要求当成检索词或拒绝', () => {
  const g = fixture()
  g.marks.push({ ...focus, text: '我有一条标记。', created: 4 })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '我的笔记有哪些？',
    '按章节总结我的笔记',
    '总结我之前做的笔记',
    '总结我的笔记不要太长',
    '请按照章节整理我之前写下的笔记，别太长。',
    '帮我列出我的笔记里都有哪些内容。',
  ]) {
    const result = notes(q)
    assert.equal(result.length, 4, q)
    assert.match(result[0], /我有一条标记/)
  }
  assert.equal(notes('我之前的标记有哪些？').length, 2)
  assert.equal(notes('我的问答有哪些？').length, 2)
})

test('明确的笔记主题未匹配，不用范围词、输出格式、标签或其他命中代替主题', () => {
  const g = fixture()
  g.marks.push({ ...focus, created: 4, text: '我在书中有一个小问题，里面提到补偿。' })
  g.turns.push({ ...turn, id: 'later', created: 5, question: '补偿是什么？', answer: '这是私人旧回答。' })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '整理我的笔记中关于航海的部分',
    '总结我的笔记里关于磁极的内容，不要太长',
    '我的笔记有哪些和航海有关？',
    '总结我之前做的笔记，主题是自动化',
    '我之前问过自动化吗？',
    '我之前问过「我问」吗？',
    '总结关于磁极的笔记，我的笔记中有吗？也提一下补偿',
    '我之前问过「补偿」和「磁极」的联系吗？',
    '我的笔记中关于「」的部分',
    '我的笔记中关于中和的部分',
    '我做笔记',
    '我写笔记',
  ])
    assert.deepEqual(notes(q), [], q)
  assert.equal(notes('我之前标过关于补偿的内容吗？').length, 1)
  assert.equal(notes('我的笔记里关于补偿的内容有哪些？').length, 2)
})

test('明确拒绝优先，否定跨标点也不会通过同一对谈回传私人回答', () => {
  const g = fixture()
  g.turns[0].answer = '旧回答中含有私人的摘录。'
  g.marks.push({ ...focus, created: 4, text: '补偿的私人标记' })
  for (const q of [
    '不要参考我的笔记',
    '别用我之前做的笔记',
    '请不要读取我的笔记，尤其是“补偿”',
    '我的笔记，请勿引用。只讲补偿。',
    '我的笔记，不要看。',
    '不要联网，也别再查我的笔记',
    '禁止引用我的笔记，不要太长',
    '不允许使用我之前写下的笔记',
    '我之前做的笔记不要调用',
    '整理我的笔记，但不要提取我的记录',
    '只总结我的笔记中关于磁极的部分。',
  ]) {
    const ctx = guideContext(g, sections, focus, q, 'q1')
    assert.doesNotMatch(ctx.prompt, /私人|不相干的私事/, q)
  }
  assert.match(guideContext(g, sections, focus, '接着讲', 'q1').prompt, /旧回答中含有私人的摘录/)
})

test('顺带提到和补充不算首次正式讲解，重写或补写前章后能按书序还原', () => {
  const g = fixture()
  const concepts = g.chapters.map((c) => c.rounds![0].concepts[0])
  concepts[0].kind = 'mentioned'
  assert.deepEqual([...finishGuide(g)], [2])
  assert.deepEqual(
    concepts.map((c) => c.kind),
    ['mentioned', 'new', 'known'],
  )
  concepts[0].name = 'Ａ  Ｂ'
  concepts[1].name = 'aＢ'
  concepts[2].name = 'a b'
  concepts[0].kind = 'extra'
  concepts[2].kind = 'new'
  assert.deepEqual([...finishGuide(g)], [2])
  assert.deepEqual(
    concepts.map((c) => c.kind),
    ['extra', 'new', 'known'],
  )
  concepts[0].kind = 'new'
  assert.deepEqual([...finishGuide(g)], [1])
  assert.deepEqual(
    concepts.map((c) => c.kind),
    ['new', 'known', 'known'],
  )
  concepts[0].name = '另一概念'
  assert.deepEqual([...finishGuide(g)], [1])
  assert.deepEqual(
    concepts.map((c) => c.kind),
    ['new', 'new', 'known'],
  )
  assert.equal(finishGuide(g).size, 0)
})

test('仅接受原书顺序完整的索引；单章共享的同一阅读分节不误取隔壁章节', () => {
  const g = fixture()
  assert.throws(() => guideContext(g, sections.slice(1), focus, '解释补偿'), /索引/)
  assert.throws(() => guideContext(g, sections.slice(0, -1), focus, '解释补偿'), /索引/)
  const merged = [{ ...sections[0], text: sections[0].text + '下一章的谜底在这里。' }]
  g.chapters = [g.chapters[0]]
  g.chapters[0].source.to = sections[0].text.length
  assert.doesNotMatch(guideContext(g, merged, focus, '换个例子').prompt, /下一章的谜底/)
})

test('重新进入旧问答时沿用原焦点与当时的主题，不混进新稿和另一话题', () => {
  const g = fixture()
  const old = g.chapters[0]
  old.rounds![0].topic = '当时的主题'
  old.rounds![0].blocks[0].text = '当时这一轮的具体解释'
  g.turns[0].context = guideContext(g, sections, focus, '我之前标记过什么？').prompt
  old.rounds![0].topic = '刚生成的新主题'
  old.rounds![0].blocks[0].text = '新稿的讲解'
  old.plan!.summary = '重写后的章主旨'
  const { prompt } = guideContext(
    g,
    sections,
    { ...focus, text: '现在才选中的焦点' },
    '那这个例子怎么理解？',
    'q1',
  )
  assert.match(prompt, /当时的主题/)
  assert.match(prompt, /当时这一轮的具体解释/)
  assert.match(prompt, /小明总在分析/)
  assert.doesNotMatch(
    prompt,
    /刚生成的新主题|新稿的讲解|重写后的章主旨|私人的其他笔记|现在才选中的焦点|不相干的私事/,
  )
})

test('同一长分节的术语定位到定义的标题附近；不被前文的相似词覆盖', () => {
  const g = fixture()
  const entries = sections.map((e) => ({ ...e }))
  entries[0].text += '\n过度补偿（overcompensation）是一个例子。'.repeat(600)
  entries[2].text =
    '1.其他术语\n' + '容易混淆的过度补偿。'.repeat(800) + '\n10.补偿（compensation）\n定义须以这段为准。\n'
  const ctx = guideContext(g, entries, focus, '这里的补偿和他后面讲的是一个意思吗？')
  assert.equal(ctx.refs[0].text, ref.text)
  const def = ctx.refs.find((p) => p.text.includes('定义须以这段为准'))
  assert.ok(def)
  assert.equal(def.section, 2)
  assert.equal(entries[def.section].text.slice(def.start, def.end), def.text)
  assert.ok(def.start > 5000)
})

test('极长选文和带转义符的历史不会破坏问答材料或切断最后的关键句', () => {
  const g = fixture()
  const long = '“原文”\n"'.repeat(20000) + '讨论结尾要保留的转折。'
  g.chapters[0].rounds![0].blocks[0].text = long
  const prompt = guideContext(g, sections, { ...focus, text: long }, '你说的最后一句是什么意思？').prompt
  assert.match(prompt, /讨论结尾要保留的转折/)
  assert.ok(prompt.length <= 60000)
  assert.equal(prompt.trim().split('\n').at(-1), '你说的最后一句是什么意思？')
  assert.ok(JSON.parse(prompt.split('\n')[1]))
  assert.ok(prompt.isWellFormed())
})

test('选词后可直接追问指代；普通澄清不等于请求回顾所有问答', () => {
  const g = fixture()
  const ctx = guideContext(g, sections, { ...focus, text: '补偿' }, '这个词怎么解释？')
  assert.ok(ctx.refs.some((p) => p.text.includes('平衡、调节或补充')))
  assert.doesNotMatch(guideContext(g, sections, focus, '我问的是？').prompt, /不相干的私事|作者没有写小明/)
  assert.match(guideContext(g, sections, focus, '我之前 mark 过哪些？').prompt, /私人的其他笔记/)
})

test('原书节号按当前卷定位，可以指定其他卷和中文或阿拉伯数字章号，避免相似数字误命中', () => {
  const g = fixture()
  const rows = sections.map((s, i) => ({
    ...s,
    text:
      s.text +
      '\n2350 先出现的相似节号\n' +
      '甲乙丙丁。'.repeat(2200) +
      '\n235' +
      ['异卷', '本卷', '指定章节'][i] +
      '的具体文字。',
  }))
  g.chapters[0].source.title = '上卷 · 第二章'
  g.chapters[1].source.title = '下卷 · 第二章'
  g.chapters[2].source.title = '下卷 · 第十一章'
  const here = {
    ...focus,
    chapter: 'c2',
    round: 'c2-r1',
    refs: [{ ...sections[1], start: 0, end: sections[1].text.length }],
  }
  for (const [q, expected] of [
    ['第 235 节是什么意思？', 1],
    ['第2章的 §235 呢？', 1],
    ['上卷第二章第235节呢？', 0],
    ['第 11 章第235节呢？', 2],
  ] as const) {
    const matched = guideContext(g, rows, here, q).refs.filter((p) => p.text.includes('的具体文字'))
    assert.equal(matched.length, 1, q)
    assert.equal(matched[0].section, expected, q)
    assert.equal(matched[0].start, rows[expected].text.lastIndexOf('235'), q)
  }
  assert.ok(guideContext(g, rows, here, '请比较第 11 章的内容').refs.some((r) => r.section === 2))
})

test('单字主题不能被当成无筛选的授权，回顾上次提问仍可辨认', () => {
  const g = fixture()
  g.marks.push({ ...focus, text: '爱是关系中的选择。', created: 6 })
  const prompt = guideContext(g, sections, focus, '我之前标记过关于「爱」的句子吗？').prompt
  assert.match(prompt, /爱是关系中的选择/)
  assert.doesNotMatch(prompt, /私人的其他笔记|作者没有写小明/)
  const previous = guideContext(g, sections, focus, '我上次问的是什么问题？').prompt
  assert.match(previous, /作者没有写小明/)
  assert.doesNotMatch(previous, /私人的其他笔记/)
})

test('选择性阅读的目录、跨章提问、主动回顾和术语检索只使用范围内材料', () => {
  const g = fixture()
  g.selection = ['c1', 'c3']
  g.chapters[1].source.title = '第二章 隐藏章名'
  g.chapters[1].plan!.summary = '隐藏计划'
  g.chapters[2].source.title = '第三章 定义'
  g.marks.push({ ...focus, chapter: 'c2', text: '隐藏的标记', created: 6 })
  const entries = sections.map((e, i) =>
    i === 1 ? { ...e, title: '隐藏术语索引', text: '补偿（隐藏释义）\n235 隐藏的正文。' } : e,
  )
  const hidden = { ...entries[1], start: 0, end: entries[1].text.length }
  const here = { ...focus, refs: [hidden, ref] }
  for (const q of ['请梳理全书', '补偿是什么意思？', '我之前标记过什么？', '第二章第235节是什么？']) {
    const result = guideContext(g, entries, here, q)
    assert.doesNotMatch(result.prompt, /隐藏|旁支/)
    assert.match(result.prompt, /已选章节|所选章节/)
    assert.ok(result.refs.every((p) => p.section !== 1))
    assert.equal(result.refs[0].text, ref.text)
  }
  assert.match(guideContext(g, entries, here, '补偿是什么？').prompt, /平衡、调节或补充/)
  assert.match(guideContext(g, entries, here, '请比较第三章的内容').prompt, /平衡、调节或补充/)
  assert.match(guideContext(g, entries, here, '我之前标记过什么？').prompt, /私人的其他笔记/)
  assert.throws(() => guideContext(g, entries, { ...focus, chapter: 'c2' }, '解释一下'), /选择|范围|选中/)
  g.turns.push({ ...turn, id: 'outside', chapter: 'c2', answer: '隐藏回答' })
  assert.throws(() => guideContext(g, entries, focus, '继续', 'outside'), /选择|范围|选中|找不到/)
})

test('同一 EPUB 分节内非连续选章保留精确坐标，定义、旧整节引文和上下文均不越界', () => {
  const g = fixture()
  const parts = [
    '🌊隐藏前言。',
    '第一章 片面的态度带来补偿。\n',
    '第二章 隐藏宝物。\n补偿（隐藏的释义）\n',
    '第三章 术语\n235 核心定义。\n补偿（compensation）选中释义。',
    '隐藏结尾。',
  ]
  const text = parts.join('')
  const entries = [{ section: 0, title: '隐藏的文件标题', text }]
  const positions = parts.map((p) => text.indexOf(p))
  for (const [i, c] of g.chapters.entries()) {
    Object.assign(c.source, {
      first: 0,
      last: 0,
      from: positions[i + 1],
      to: positions[i + 2],
      title: ['第一章 初见', '第二章 隐藏章', '第三章 定义'][i],
    })
    c.rounds![0].blocks[0].refs = []
  }
  g.selection = ['c1', 'c3']
  const pin = { ...entries[0], start: positions[1] + 4, end: positions[2] - 1, text: parts[1].slice(4, -1) }
  const old = { ...entries[0], start: 0, end: text.length }
  const here = { ...focus, refs: [pin, old] }
  g.turns[0].refs = [old]
  g.turns[0].context =
    '旧材料\n' + JSON.stringify({ 目录: '第二章 隐藏的标题', 全书脉络: '隐藏旧方案', 本轮讲解: '当时的讲解' })
  for (const [q, parent] of [
    ['概括全书', undefined],
    ['作者在哪里用到补偿？', undefined],
    ['第三章第235节是什么？', undefined],
    ['继续说说补偿', 'q1'],
  ] as const) {
    const result = guideContext(g, entries, here, q, parent)
    assert.doesNotMatch(result.prompt, /隐藏/, q)
    assert.ok(result.refs.length > 0)
    for (const r of result.refs) {
      assert.equal(r.section, 0)
      assert.ok(
        [1, 3].some((i) => r.start >= positions[i] && r.end <= positions[i + 1]),
        JSON.stringify(r),
      )
      assert.equal(text.slice(r.start, r.end), r.text)
    }
    if (q.includes('235')) assert.ok(result.refs.some((r) => r.start === text.indexOf('235')))
    if (q.includes('补偿')) assert.ok(result.refs.some((r) => r.start === text.indexOf('补偿（compensation')))
    if (parent) assert.match(result.prompt, /当时的讲解/)
  }
  g.turns[0].chapter = 'c3'
  g.turns[0].round = 'c3-r1'
  const resumed = guideContext(g, entries, here, '举个例子', 'q1')
  assert.equal(resumed.refs[0].start, positions[3])
  assert.doesNotMatch(resumed.prompt, /隐藏/)
})

test('同卷同名章节被排除时，不将另一卷的章节误当成所问章节', () => {
  const g = fixture()
  g.selection = ['c1', 'c3']
  g.chapters[0].source.title = '上卷 · 第一章'
  g.chapters[1].source.title = '上卷 · 第二章'
  g.chapters[2].source.title = '下卷 · 第二章'
  const entries = sections.map((s, i) => ({
    ...s,
    text: s.text + '\n235 ' + (i === 2 ? '下卷内容' : '上卷内容'),
  }))
  const a = guideContext(g, entries, focus, '第二章第235节讲什么？')
  assert.ok(a.refs.every((p) => p.section === 0))
  assert.match(a.prompt, /所问章节不在本次范围内/)
  const b = guideContext(g, entries, focus, '下卷第二章第235节讲什么？')
  assert.ok(b.refs.some((p) => p.section === 2 && p.start === entries[2].text.indexOf('235')))
})

test('原文预览沿用已选章名，跨边界选文不会作为问答或个人标记发给模型', () => {
  const g = fixture()
  g.selection = ['c1']
  const rows = sections.map((x) => ({ ...x }))
  rows[0].text = '隐藏段落。' + ref.text + '隐藏结尾。'
  rows[0].title = '隐藏的节标题'
  const start = rows[0].text.indexOf(ref.text)
  Object.assign(g.chapters[0].source, { from: start, to: start + ref.text.length })
  const key = 's:["x:c1:c1-r1:r:b0:0:original",0,"x:c1:c1-r1:r:b0:0:original",6]'
  const pick = (at: number, len: number) => {
    const text = rows[0].text.slice(at, at + len)
    return {
      ...focus,
      title: '原书 · ' + rows[0].title,
      key,
      text,
      refs: [{ ...rows[0], text, start: at, end: at + len }],
    }
  }
  const inside = pick(start, 6)
  const outside = pick(0, start + 5)
  const good = guideContext(g, rows, inside, '这段怎么理解？')
  assert.doesNotMatch(good.prompt, /隐藏/)
  assert.match(good.prompt, /原书 · 引子/)
  assert.equal(good.refs[0].start, start)
  assert.equal(good.refs[0].text, inside.text)
  assert.throws(() => guideContext(g, rows, outside, '解释选文'), /范围|已选/)
  g.marks = [
    { ...inside, created: 4 },
    { ...outside, created: 5 },
  ]
  const recalled = guideContext(g, rows, focus, '我之前标记过什么？').prompt
  assert.doesNotMatch(recalled, /隐藏/)
  assert.match(recalled, /标记.*原书 · 引子/)
})

test('选择性阅读的跨章检索保留合并章节与原书分节号，术语顺序只计入已选章', () => {
  const g = fixture()
  g.selection = ['c2', 'c3']
  g.chapters[1].source.last = 2
  g.chapters[2].source.first = 3
  g.chapters[2].source.last = 3
  const rows = [
    ...sections.slice(0, 2),
    { section: 2, title: '另一页', text: '具体含义见下一章。' },
    { ...sections[2], section: 3 },
  ]
  const here = {
    ...focus,
    chapter: 'c2',
    round: 'c2-r1',
    refs: [{ ...rows[2], start: 0, end: rows[2].text.length }],
  }
  const { refs } = guideContext(g, rows, here, '请总结全书，补偿是什么？')
  assert.equal(refs[0].section, 2)
  assert.ok(refs.some((p) => p.section === 3 && p.text.includes('平衡')))
  assert.ok(refs.every((p) => p.section !== 0))
  finishGuide(g)
  assert.equal(g.chapters[1].rounds![0].concepts[0].kind, 'new')
  assert.equal(g.chapters[2].rounds![0].concepts[0].kind, 'known')
})

test('缩小目录后保留书库中的问答，但不会把曾跨到范围以外的旧回答再次作为依据', () => {
  const g = fixture()
  g.selection = ['c1']
  g.turns[0].refs = [ref, { ...sections[1], start: 0, end: sections[1].text.length }]
  g.turns[0].answer = '这是旧的跨章回答，引用了未选择的旁支。'
  g.turns[1].answer = '这是当前小节的回答。'
  for (const q of ['再讲一下', '我之前问过什么？']) {
    const { prompt } = guideContext(g, sections, focus, q, 'q1')
    assert.doesNotMatch(prompt, /旧的跨章回答|旁支/)
  }
  assert.match(guideContext(g, sections, focus, '接着说', 'q2').prompt, /当前小节的回答/)
  const fresh = guideContext(g, sections, focus, '我之前问过什么？').prompt
  assert.doesNotMatch(fresh, /旧的跨章回答|旁支/)
  assert.match(fresh, /当前小节的回答/)
  assert.match(guideNotes(g), /旧的跨章回答/)
  assert.match(guideNotes(g), /当前小节的回答/)
})

test('已选择的长原文首处证据被截断后仍能追问，不跨越原章节或泄漏其他笔记', () => {
  const g = fixture()
  g.selection = ['c1']
  const start = 5
  const selected = '开始' + '海'.repeat(1997) + '🌊' + '浪'.repeat(511) + '结尾'
  const rows = sections.map((x) => ({ ...x }))
  rows[0].text = '隐藏开头。' + selected + '隐藏末尾。'
  g.chapters[0].source.from = start
  g.chapters[0].source.to = start + selected.length
  g.chapters[0].rounds![0].blocks[0].refs = []
  const here = {
    ...focus,
    key: 's:["x:original",0,"x:original",2514]',
    text: selected,
    refs: [{ ...rows[0], text: selected, start, end: start + selected.length }],
  }
  const result = guideContext(g, rows, here, '这段的起承转合是什么？')
  assert.ok(result.refs[0].text.length <= 2000)
  g.turns[0] = { ...turn, ...here, context: result.prompt, refs: result.refs }
  const follow = guideContext(g, rows, here, '再举个例子', 'q1')
  assert.match(follow.prompt, /结尾/)
  assert.doesNotMatch(follow.prompt, /隐藏开头|隐藏末尾|私人的其他笔记/)
  assert.ok(follow.prompt.isWellFormed())
  g.chapters[0].source.to = start + selected.length - 1
  assert.throws(() => guideContext(g, rows, here, '再说说', 'q1'), /范围|找不到/)
})

test('旧标记在同一轮被重写后仍以原来的焦点和出处提问，不混入新版内容', () => {
  const g = fixture()
  g.selection = ['c1', 'c2']
  const marked = { ...focus, key: 'c1:c1-r1:r:b0:0', text: '很早以前保存的旧稿重点' }
  toggleGuideMark(g, marked)
  const updated = g.chapters[0].rounds![0]
  updated.topic = '新稿的另一个主题'
  updated.blocks = [
    {
      title: '新稿',
      text: '新稿的另一种说法',
      refs: [{ ...sections[1], start: 0, end: sections[1].text.length }],
    },
  ]
  const { refs, prompt } = guideContext(g, sections, marked, '谈谈这里')
  assert.match(prompt, /很早以前保存的旧稿重点/)
  assert.doesNotMatch(prompt, /新稿的另|不相干的私事|私人的其他笔记|与本题无关的其他故事/)
  assert.deepEqual(
    refs.map((r) => r.text),
    [ref.text],
  )
})

test('同一小节和重叠引文只发送一次，保留首处选文坐标及其前后文', () => {
  const g = fixture()
  const section = sections[0]
  const pin = (start: number, end: number) => ({
    ...section,
    start,
    end,
    text: section.text.slice(start, end),
  })
  const first = pin(5, 12)
  const c = g.chapters[0]
  c.rounds![0].blocks[0].refs = [first, pin(3, 10), pin(8, 15)]
  const target = roundFocus(c, c.rounds![0])
  const { prompt, refs } = guideContext(g, sections, target, '这里的意思？')
  assert.equal(refs[0].text, first.text)
  assert.equal(refs[0].start, first.start)
  assert.equal(refs[0].end, first.end)
  assert.equal(
    refs
      .toSorted((a, b) => a.start - b.start)
      .map((r) => r.text)
      .join(''),
    section.text,
  )
  assert.equal(prompt.split(first.text).length, 2)
  assert.equal(prompt.split('为什么会有补偿').length, 2)
})

test('问答中的选文和已编号的原书原文一致时不重复附送选文', () => {
  const g = fixture()
  g.selection = ['c1']
  const original = { ...focus, key: 's:["x:original",0,"x:original",15]', text: ref.text }
  const { prompt, refs } = guideContext(g, sections, original, '这个是什么意思？')
  assert.equal(refs[0].text, ref.text)
  assert.equal(prompt.split(ref.text).length, 2)
})

test('针对材料的否定优先于命中的概念或引号，否定其他行为不阻止明确的笔记回顾', () => {
  const g = fixture()
  g.marks.push({ ...focus, created: 4, text: '只属于标记的补偿' })
  g.turns.push({ ...turn, id: 'later', created: 5, question: '补偿', answer: '只属于对谈的解释' })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记.join(' ')
  assert.equal(notes('我的笔记不要看，只说补偿。'), '')
  assert.equal(notes('我的笔记里关于「补偿」的条目请勿引用。'), '')
  assert.doesNotMatch(notes('回顾我关于补偿的标记，不要看我的问答。'), /只属于对谈的解释/)
  assert.match(notes('不要剧透，整理一下我的笔记。'), /私人的其他笔记/)
  assert.match(notes('不用联网帮我回顾我的笔记'), /私人的其他笔记/)
})

test('同章号不同编，指定本编或其他编后只使用正确的章节', () => {
  const g = fixture()
  g.chapters[0].source.title = '第一编 · 第一章'
  g.chapters[1].source.title = '第二编 · 第一章'
  g.chapters[2].source.title = '第二编 · 第二章'
  const rows = sections.map((s, i) => ({
    ...s,
    text: s.text + '近文'.repeat(500) + '\n235 仅第' + i + '节所含内容。',
  }))
  const here = { ...focus, chapter: 'c3', round: 'c3-r1', refs: [] }
  for (const [q, expected] of [
    ['第一章第235节说了什么？', 1],
    ['第一编第一章第235节呢？', 0],
  ] as const) {
    const refs = guideContext(g, rows, here, q).refs.filter((r) => r.text.includes('所含内容'))
    assert.deepEqual(
      refs.map((r) => r.section),
      [expected],
      q,
    )
  }
})

test('篇、编、卷的第一章重名，按指名或当前卷定位，明确指定范围外卷不借用同名章', () => {
  for (const [a, b] of [
    ['第一篇', '第二篇'],
    ['上篇', '下篇'],
    ['第一卷', '第二卷'],
    ['第一编', '第二編'],
    ['第一册', '第二冊'],
  ]) {
    const g = fixture()
    const titles = [a + ' 起航 · 第一章 天气', b + ' 返航 · 第１章 天气', b + ' 返航 · 第二章']
    const rows = sections.map((s, i) => ({
      ...s,
      text: s.text + '云'.repeat(650) + '\n235 仅第' + i + '章内可见。',
    }))
    g.chapters.forEach((c, i) => (c.source.title = titles[i]))
    const here = { ...focus, chapter: 'c3', round: 'c3-r1', refs: [] }
    for (const selection of [undefined, ['c2', 'c3']]) {
      g.selection = selection
      for (const q of [b + '第一章第235节说什么？', '第一章第235节说什么？', b + '第1章讲什么？']) {
        const answer = guideContext(g, rows, here, q)
        assert.doesNotMatch(answer.prompt, /所问章节不在本次范围内/, q)
        assert.ok(
          answer.refs.some((r) => r.section === 1 && r.text.includes('仅第1章内可见')),
          q,
        )
        assert.ok(!answer.refs.some((r) => r.section === 0), q)
      }
    }
    assert.match(guideContext(g, rows, here, a + '第一章呢？').prompt, /所问章节不在本次范围内/, a)
  }
})
test('同号章节没有唯一的卷归属时要求澄清，不能默认采第一章', () => {
  const g = fixture()
  for (const [a, b] of [
    ['第一篇', '第二篇'],
    ['上卷', '上卷'],
    ['', ''],
  ]) {
    g.chapters[0].source.title = a + ' · 第一章'
    g.chapters[1].source.title = b + ' · 第一章'
    const here = { ...focus, chapter: 'c3', round: 'c3-r1', refs: [] }
    assert.throws(() => guideContext(g, sections, here, '第一章讲了什么？'), /明确|同号|分卷|指定|区分/)
  }
})

test('普通提问与追问只读取必要的历史引文，显式请求回顾时才检查其他记录', () => {
  const g = fixture()
  g.selection = ['c1']
  let unrelated = 0
  for (const item of [g.marks[0], g.turns[1]]) {
    item.key = 's:["x:original",0,"x:original",40]'
    item.text = ref.text
    Object.defineProperty(item, 'refs', {
      get() {
        unrelated++
        return [ref]
      },
    })
  }
  guideContext(g, sections, focus, '这里为什么？')
  guideContext(g, sections, focus, '再解释一下', 'q1')
  guideContext(g, sections, focus, '不要参考我的笔记')
  assert.equal(unrelated, 0)
  guideContext(g, sections, focus, '整理一下我的笔记')
  assert.ok(unrelated >= 2)
})

test('勾选全部已识别章节仍须过滤旧问答引用的范围外前言', () => {
  const g = fixture()
  g.selection = ['c1']
  g.chapters = [g.chapters[0]]
  const rows = [{ ...sections[0], text: '不应外发的前言。' + ref.text }]
  g.chapters[0].source.from = rows[0].text.indexOf(ref.text)
  g.turns[0].refs = [{ ...rows[0], start: 0, end: rows[0].text.length }]
  g.turns[0].answer = '旧回答泄漏前言内容。'
  for (const parent of ['q1', undefined])
    assert.doesNotMatch(
      guideContext(g, rows, focus, '我之前问过什么？', parent).prompt,
      /旧回答泄漏前言内容|不应外发的前言/,
    )
  assert.match(guideNotes(g), /旧回答泄漏前言内容/)
})

test('“区别”不是拒绝回顾的命令，笔记本不授权附带笔记', () => {
  const g = fixture()
  g.turns.push({ ...turn, id: 'compare', question: '补偿的含义？', answer: '只属于这条问答。', created: 4 })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记.join(' ')
  assert.match(notes('我之前问过补偿的区别吗？'), /只属于这条问答/)
  assert.doesNotMatch(notes('我把补偿写在我的笔记本里，有什么用？'), /只属于这条问答/)
  assert.doesNotMatch(notes('请不要调用我之前问过补偿的记录。'), /只属于这条问答/)
})
test('短节完整补齐首条引用前后的事实，不改变编号，也不越过同一文件的选章边界', () => {
  const g = fixture()
  g.selection = ['c1']
  const rows = sections.map((x) => ({ ...x }))
  const hidden = '本章外的文字。'
  const focal = 'It was not a regular noon signal.'
  const before = 'A small harbor. '.repeat(27)
  const piece = before + focal + ' The lighthouse was fogged up.'.repeat(24) + ' Log time: 14:25.'
  rows[0].text = hidden + piece + hidden
  const start = hidden.length + before.length
  const pin = { ...rows[0], text: focal, start, end: start + focal.length }
  g.chapters[0].source.from = hidden.length
  g.chapters[0].source.to = hidden.length + piece.length
  g.chapters[0].rounds![0].blocks[0].refs = [pin]
  const ctx = guideContext(g, rows, { ...focus, refs: [pin] }, '具体在几点发生？')
  assert.deepEqual(ctx.refs[0], pin)
  assert.doesNotMatch(ctx.prompt, /本章外的文字|私人的其他笔记/)
  assert.match(ctx.prompt, /14:25/)
  assert.equal(
    [...ctx.refs]
      .sort((a, b) => a.start - b.start)
      .map((p) => p.text)
      .join(''),
    piece,
  )
})

test('明确要求回顾笔记时，能不能、输出长度和当前段落的指代不应当作拒绝或主题', () => {
  const g = fixture()
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q).prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '能不能总结我的笔记',
    '总结我的笔记，不要超过200字',
    '能不能帮我总结一下我的笔记？不要超过 ２００ 个字。',
    '请回顾我的笔记，别超过两百字。',
    '结合我的笔记解释这段',
    '看看我的笔记',
    '请结合我的笔记解释一下这段原文。',
  ]) {
    assert.equal(notes(q).length, 3, q)
    assert.match(notes(q).join(''), /私人的其他笔记/)
  }
})
test('不把含糊提及当授权，不把否定当礼貌提问，明确主题须命中同一条笔记', () => {
  const g = fixture()
  g.marks.push({ ...focus, created: 7, text: '补偿的私人标记' })
  const notes = (q: string) =>
    JSON.parse(guideContext(g, sections, focus, q, 'q1').prompt.split('\n')[1]).主动回顾的笔记 as string[]
  for (const q of [
    '我的笔记',
    '我的笔记呢',
    '我有我的笔记',
    '我的笔记的问题',
    '作者说“看看我的笔记”，这段是什么意思？',
    '能不能解释什么是笔记？',
    '能不能看看我的笔记里关于磁极的内容？',
    '请结合我的笔记解释磁极',
    '总结我的笔记里关于航海的部分，不要超过 200 字',
    '总结我的笔记里关于「磁极」的内容，也看看补偿。',
    '能不能总结我的笔记，别查阅私人标记',
    '能不能不要参考我的笔记',
    '不能总结我的笔记',
    '请勿结合我的笔记解释这段。',
    '不要超过200字，也不要参考我的笔记。',
    '我的笔记，请不要使用，只讲解原文。',
    '能不能不看我的笔记解释「补偿」？',
  ])
    assert.deepEqual(notes(q), [], q)
  for (const q of [
    '我的笔记，请不要使用',
    '能不能不要看看我的笔记',
    '总结我的笔记里关于磁极的部分，不要超过200字',
  ])
    assert.doesNotMatch(guideContext(g, sections, focus, q, 'q1').prompt, /私人的其他笔记|作者没有写小明/, q)
  for (const q of [
    '能不能看看我的笔记里关于补偿的内容？',
    '结合我的笔记解释补偿',
    '总结我的笔记里关于补偿的部分，不能超过 200 字。',
  ])
    assert.deepEqual(
      notes(q).map((text) => text.includes('私人标记')),
      [true],
      q,
    )
})

test('明确拒绝带引号的个人资料也不外发旧对话，其他引号命中不覆盖另一个指定主题', () => {
  const g = fixture()
  g.marks.push({ ...focus, created: 7, text: '补偿的私人标记' })
  for (const q of [
    '不要参考“我的笔记”，只讲书里原文。',
    '请勿引用「我之前的问答」。',
    '看看我的笔记中关于磁极的内容，顺带提一下「补偿」。',
    '结合我的笔记解释磁极和「补偿」。',
  ])
    assert.doesNotMatch(guideContext(g, sections, focus, q, 'q1').prompt, /补偿的私人标记|作者没有写小明/, q)
  assert.match(
    guideContext(g, sections, focus, '能不能看看我的笔记中关于「补偿」的内容？').prompt,
    /补偿的私人标记/,
  )
})

test('章号后的“中部分”“中编者”不是卷名，远处提及另一卷也不改变定位', () => {
  const g = fixture()
  g.chapters[2].source.title = '第三章 书中的中部'
  const entries = sections.map((s, i) => ({ ...s, text: s.text + '\n235 这里是第' + i + '份资料。' }))
  for (const q of [
    '第三章中部分观点怎么理解？',
    '第三章中编者的意思是什么？',
    '第三章第235节与下卷的关系？',
    '上卷提到的第三章第235节是什么？',
  ]) {
    const ctx = guideContext(g, entries, focus, q)
    assert.ok(
      ctx.refs.some((r) => r.section === 2),
      q,
    )
  }
  g.chapters[2].source.title = '第三章 中部地形'
  assert.throws(() => guideContext(g, entries, focus, '中部第三章第235节是什么？'), /分卷|指定|找不到/)
})
test('压平目录的同号章节先按当前选章定位，显式卷名优先，其他章节仍需澄清', () => {
  const g = fixture()
  const entries = sections.map((s, i) => ({ ...s, text: s.text + '\n235 标识' + i + '。' }))
  const here = {
    ...focus,
    chapter: 'c2',
    round: 'c2-r1',
    refs: [{ ...sections[1], start: 0, end: sections[1].text.length }],
  }
  g.chapters[0].source.title = '第一章 正文'
  g.chapters[1].source.title = '第１章 正文'
  g.chapters[2].source.title = '第二章 结尾'
  for (const selection of [undefined, ['c2', 'c3']]) {
    g.selection = selection
    for (const q of ['第一章讲什么？', '第一章第235节是什么？']) {
      const ctx = guideContext(g, entries, here, q)
      assert.ok(
        ctx.refs.some((r) => r.section === 1 && r.text.includes('标识1')),
        q,
      )
      assert.ok(!ctx.refs.some((r) => r.section === 0), q)
    }
    assert.throws(
      () => guideContext(g, entries, { ...focus, chapter: 'c3', round: 'c3-r1', refs: [] }, '第一章讲什么？'),
      /同号|分卷/,
    )
  }
  g.chapters[0].source.title = '上卷 · 第一章'
  g.chapters[1].source.title = '下卷 · 第一章'
  assert.match(guideContext(g, entries, here, '上卷 · 第一章第235节').prompt, /所问章节不在本次范围内/)
  assert.match(guideContext(g, entries, here, '上卷的第一章第235节').prompt, /所问章节不在本次范围内/)
})
