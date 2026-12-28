import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marked } from 'marked'
import { conversationMarkdown } from '../src/core/conversation-md'
import type { Turn } from '../src/core/types'

const book = { id: 'a'.repeat(64), title: '航海杂记' }
const turn = (answer: string): Turn => ({
  created: 1,
  provider: 'claude',
  question: '如何计算？',
  answer,
  refs: [{ section: 0, start: 5, end: 9, title: '引言', text: '观察海岸' }],
})

test('导出对话保留围栏、行内及缩进代码的字面值，正文链接和 HTML 仍然失效，数字引用清晰', () => {
  const inline = '``a < b && arr[i] > 0 && value === `c&d` ``'
  const code = [
    '````ts',
    'const html = "<img src=\'https://invalid.example/track\'>";',
    'if (a < b && arr[i] > 0) print("&lt; &#91; ![[example]] [1]");',
    '// ``` https://example.invalid/a?x=1&b=2',
    '````',
  ].join('\n')
  const tilde = '~~~html\r\n<div role="note">a & b</div>\r\n~~~'
  const indent = '    if (p[0] < 3 && q > 2) return "a@invalid.example";'
  const answer = ['正文 <img src=x> [外部](https://bad.invalid/x) [1]。', inline, code, tilde, indent].join(
    '\n\n',
  )
  for (const mode of ['text', 'links', 'evidence'] as const) {
    const output = conversationMarkdown(book, [turn(answer)], mode)
    for (const sample of [inline, code, tilde, indent]) assert.ok(output.includes(sample), sample)
    assert.match(output, /正文 &lt;img src=x&gt;.*\[1\]。/)
    const html = marked.parse(output, { async: false })
    assert.doesNotMatch(html, /<img\b|href="(?!yebian:)/i)
    assert.match(html, /<pre><code/)
    if (mode !== 'text') assert.match(html, /href="yebian:/)
  }
})

test('一轮被截断的代码不能吞掉后续阅读链接和下一轮对谈', () => {
  const code = 'const check = a < b && arr[i];'
  for (const prefix of ['```js\n', '> ```js\n> ', '- 演示\n\n  ```js\n  ', '> 1. ~~~js\n>    ']) {
    const output = conversationMarkdown(book, [turn(prefix + code), turn('下一个回答 [1]。')])
    assert(output.includes(code))
    const html = marked.parse(output, { async: false })
    assert.match(html, /<\/code><\/pre>[\s\S]*href="yebian:[\s\S]*<h2>2 ·/)
    assert.equal((html.match(/href="yebian:/g) ?? []).length, 2)
  }
})

test('代码示例嵌套在引用、列表及表格中也不能激活正文外链或远程图片', () => {
  const unsafe =
    '<img src="https://invalid.example/p"> [外链](https://invalid.example) ![图](https://invalid.example)'
  const samples = [
    '> ```html\n> ' + unsafe + '\n> ```',
    '- 演示\n\n  ```html\n  ' + unsafe + '\n  ```',
    '| 甲 | 乙 |\n|---|---|\n| `a|' + unsafe + '` | x |',
    '文字 \\ `x < y && arr[i]`。\n\n' + unsafe,
  ]
  for (const sample of samples) {
    const md = conversationMarkdown(book, [turn(sample)])
    const html = marked.parse(md, { async: false })
    assert.doesNotMatch(html, /<img\b|href="(?!yebian:)/i)
    assert.match(html, /href="yebian:/)
  }
})
