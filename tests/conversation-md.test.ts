import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marked } from 'marked'
import type { Turn } from '../src/core/types'
import { conversationMarkdown } from '../src/core/conversation-md'
const book = { id: 'a'.repeat(64), title: '潮海' }
const source = 'b'.repeat(64)
const question: Turn = {
  created: 4399213,
  question: '黄铜做了什么？',
  answer: '舵手还回了“a brass compass”[1]。',
  provider: 'codex',
  scope: 'selection',
  method: 'one-match',
  onlyTerm: '铜',
  refs: [
    {
      section: 6,
      start: 200,
      end: 230,
      title: '含有剧透的章名',
      source,
      sourceTitle: '别书',
      text: 'A sailor kept a brass compass.',
      noteType: '读者笔记',
      note: '我的未公开解释',
      prefix: '不应输出的前文',
      suffix: '不应输出的后文',
    },
    {
      section: 2,
      start: 0,
      end: 0,
      text: '',
      title: '第 3 页 · 局部图片',
      image: 'data:image/jpeg;base64,ABC',
    },
  ],
  prompt: '自定义提示和未选对话内容',
  reply: { quote: '前一条有待核对的回答', provider: 'claude' },
}
test('a conversation export contains complete chosen turns only and links to the verified quote, not its whole chapter', () => {
  const md = conversationMarkdown(book, [
    { ...question, error: '保存失败', question: '跳过这一轮' },
    question,
  ])
  assert.ok(md.includes('黄铜做了什么') && md.includes('Codex') && md.includes('a brass compass'))
  assert.ok(md.includes('只命中「铜」'))
  assert.ok(md.includes('yebian://read/' + source + '?section=7&start=214&end=229'))
  assert.ok(md.includes('yebian://read/' + book.id + '?section=3&start=0&end=0'))
  assert.match(md, /第 3 页/)
  assert.doesNotMatch(md, /未公开|含有剧透|自定义提示|前一条|A sailor|ABC|跳过这一轮|不应输出|base64/)
  assert.equal(conversationMarkdown(book, []), '')
})
test('plain and evidence modes keep clear boundaries around notes, responses, links and images', () => {
  const plain = conversationMarkdown(book, [question], 'text')
  assert.ok(plain.includes('a brass compass'))
  assert.doesNotMatch(plain, /yebian|别书|含有剧透|未公开|A sailor|待核对|前一条/)
  const full = conversationMarkdown(book, [question], 'evidence')
  assert.match(full, /读者笔记[\s\S]*我的未公开解释/)
  assert.match(full, /A sailor kept/)
  assert.match(full, /Claude[\s\S]*前一条/)
  assert.match(full, /附图/)
  assert.doesNotMatch(full, /自定义提示|不应输出|data:image|ABC|含有剧透/)
})
test('external markdown renders reader links but cannot embed remote images or arbitrary links from any model field', () => {
  const attack =
    '![cover](https://invalid.example/track) <img src="https://invalid.example/b"> [click](https://invalid.example/go) ![[embed]] www.invalid.example/private a@invalid.example'
  const output = conversationMarkdown(
    { ...book, title: attack },
    [
      {
        ...question,
        question: attack,
        answer: attack + ' **文字** [1]',
        refs: [{ ...question.refs[0], note: attack, text: attack }],
      },
    ],
    'evidence',
  )
  const html = marked.parse(output, { async: false })
  assert.doesNotMatch(html, /<img\b|href="(?!yebian:)|<iframe\b/i)
  assert.match(html, /<strong>文字<\/strong>/)
  assert.match(html, /href="yebian:\/\/read\//)
  assert.ok(!output.includes('![[embed]]'))
})

import { toMarkdown } from '../src/core/reading'
test('whole-book export neutralizes links in model output, preserves personal Markdown, and carries retrieval warnings', () => {
  const outside =
    '![a](https://invalid.example/x) <img src=demo> ![[secret]] [label](https://invalid.example/link)'
  const md = toMarkdown(
    { ...book, author: '', format: 'EPUB' },
    [
      {
        book: book.id,
        id: 's1',
        kind: 'answer',
        created: 3,
        title: '第一节',
        section: 0,
        start: 0,
        end: 0,
        text: '',
        body: outside,
        color: 'gold',
      },
      {
        book: book.id,
        id: 's2',
        kind: 'note',
        created: 4,
        title: '第二节',
        section: 1,
        start: 0,
        end: 0,
        text: '',
        body: '[[我自己的笔记]]',
        color: 'gold',
      },
    ],
    [{ ...question, answer: '**我的分析** [1] ' + outside }],
  )
  const html = marked.parse(md, { async: false })
  assert.ok(md.includes('[[我自己的笔记]]'))
  assert.ok(md.includes('**我的分析** [1]'))
  assert.ok(!md.includes('![[secret]]'))
  assert.doesNotMatch(html, /<img\b|href="(?!yebian:)/i)
  assert.ok(md.includes('只命中「铜」'))
})
test('typical reference numbers in a transcript stay legible in Markdown source and a fabricated image stays inactive', () => {
  const md = conversationMarkdown(book, [
    { ...question, answer: '原句 [1][2] 和角标 [2]。![1](https://invalid.example/fake)' },
  ])
  assert.ok(md.includes('原句 [1][2] 和角标 [2]。'))
  assert.doesNotMatch(marked.parse(md, { async: false }), /<img\b|href="(?!yebian:)/i)
})

test('two different verified quotes from one source get separate reading links in mention order', () => {
  const sample = {
    ...question,
    answer: '“a brass compass” [1] 与 “A sailor kept” [1]。还提到 “a brass compass”[1]。',
  }
  const md = conversationMarkdown(book, [sample])
  const targets = [...md.matchAll(/section=7&start=(\d+)&end=(\d+)/g)].map((m) => m[1] + '-' + m[2])
  assert.deepEqual(targets, ['214-229', '200-213'])
  assert.doesNotMatch(md, /不应输出|未公开|隐藏|base64/)
  assert.doesNotMatch(conversationMarkdown(book, [sample], 'text'), /yebian:/)
})

test('a saved conversation preserves precise links when the model emphasized a few words inside a quotation', () => {
  const md = conversationMarkdown(book, [{ ...question, answer: '“a **brass** compass” [1]' }])
  assert.ok(md.includes('section=7&start=214&end=229'))
  assert.doesNotMatch(md, /start=200&end=230/)
})

test('an exported reading link identifies the page at question time separately from the evidence and lists the chosen model', () => {
  const turn: Turn = {
    ...question,
    model: 'gpt-study',
    effort: 'high',
    view: { format: 'PDF', section: 13, total: 80, start: 29, end: 300, progress: 0.17 },
  }
  const linked = conversationMarkdown(book, [turn])
  assert.match(linked, /提问时.*第 14 页.*共 80 页/)
  assert.match(linked, /回到提问位置\]\(yebian:\/\/read\/a{64}\?section=14&start=29&end=300\)/)
  assert.match(linked, /\/b{64}\?section=7/)
  assert.match(linked, /gpt-study · high/)
  assert.doesNotMatch(conversationMarkdown(book, [turn], 'text'), /yebian:|第 14 页|gpt-study|high/)
  assert.doesNotMatch(conversationMarkdown(book, [{ ...turn, view: undefined }]), /回到提问位置/)
})

test('whole-book answer notes and conversation turns preserve the same code and inert HTML as a transcript', () => {
  const answer = [
    '外文 <img src=example>。',
    '`a < b && xs[0]`',
    '',
    '```js',
    'if (a < b && xs[0]) return "<code>"',
    '```',
  ].join('\n')
  const transcript = conversationMarkdown(book, [{ ...question, answer }])
  const full = toMarkdown(
    { ...book, format: 'EPUB', author: '' },
    [
      {
        id: 'n',
        kind: 'answer',
        book: book.id,
        title: '第一节',
        body: answer,
        text: '',
        start: 0,
        end: 0,
        section: 0,
        created: 2,
        color: 'gold',
      },
    ],
    [{ ...question, answer }],
  )
  for (const literal of [
    '&lt;img src=example&gt;',
    '`a < b && xs[0]`',
    'if (a < b && xs[0]) return "<code>"',
  ]) {
    assert.ok(transcript.includes(literal))
    assert.equal(full.split(literal).length, 3, literal)
  }
  assert.doesNotMatch(marked.parse(full, { async: false }), /<img\b/i)
})

const notesTurn: Turn = {
  ...question,
  scope: 'notes',
  refs: [
    {
      section: 0,
      start: 0,
      end: 0,
      title: '本书长笔记',
      text: '',
      noteType: '读者长笔记',
      note: '个人观察\n![外链](https://invalid.example/track)',
    },
    question.refs[0],
    { section: 2, start: 10, end: 14, title: '潮汐表', text: '海边白塔' },
  ],
}

test('链接版标出长笔记且不伪造原文跳转，不带入私人笔记正文', () => {
  const links = conversationMarkdown(book, [notesTurn], 'links')
  assert.match(links, /\[1\] 读者长笔记/)
  assert.doesNotMatch(links, /第 1 节|section=1&|个人观察|未公开解释|海边白塔/)
  assert.equal(links.match(/yebian:\/\/read/g)?.length, 2)
  assert.doesNotMatch(conversationMarkdown(book, [notesTurn], 'text'), /读者长笔记|未公开解释|个人观察/)
})

test('完整对谈、全书和已存回答导出长笔记、带批注选文和纯原文，只有真实原文有回链', () => {
  const volume = { ...book, format: 'EPUB' as const, author: '' }
  const answer = {
    id: 'answer',
    book: book.id,
    kind: 'answer' as const,
    title: '第四节',
    section: 3,
    start: 1,
    end: 2,
    text: '',
    body: '回答',
    color: 'gold' as const,
    created: 3,
    related: notesTurn.refs,
  }
  for (const md of [
    conversationMarkdown(book, [notesTurn], 'evidence'),
    toMarkdown(volume, [], [notesTurn]),
    toMarkdown(volume, [answer]),
  ]) {
    assert.match(md, /\[1\] 读者长笔记[\s\S]*> 个人观察/)
    assert.doesNotMatch(md, /section=1&|第 1 节|^> $/m)
    assert.match(md, /section=7&[\s\S]*> A sailor kept[\s\S]*读者笔记[\s\S]*> 我的未公开解释/)
    assert.match(md, /section=3&start=10&end=14[\s\S]*> 海边白塔/)
    assert.doesNotMatch(marked.parse(md, { async: false }), /<img\b|href="(?!yebian:)/i)
  }
})
