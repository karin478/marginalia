import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { addMaterial, addTurn, child, here, newSpace, requestFor } from '../src/core/learning'
import { LearningStore } from '../src/core/learning-store'
import { branch, newMap, writeMap } from '../src/core/mindmap'
import type { AgentEvent } from '../src/core/types'
import type { JournalControl } from '../src/ui/journal'
import type { JournalItem } from '../src/core/journal'

const choice = { provider: 'claude', model: '' } as const
test('a material excerpt remains stable through substantial answers and an explicitly confirmed branch', () => {
  const s = newSpace('船'),
    n = here(s)
  addMaterial(s, n, { title: '长材料', text: '船'.repeat(240000) })
  const initial = requestFor(s, n, '第一问').materialExcerpt
  assert.ok(initial)
  for (let i = 0; i < 3; i++) {
    const t = addTurn(n, '问题' + i, choice)
    t.state = 'done'
    t.answer = '答'.repeat(2501)
    const result = requestFor(s, n, '下一问' + i)
    assert.ok(result.materialExcerpt === initial, '材料不应因一段已发送的历史改变')
    assert.ok(result.prompt.includes(t.answer) && result.prompt.length <= 160000)
  }
  const from = { at: n.turns.at(-1)!.id, quote: '答答' }
  const preview = requestFor(s, n, '分支首问', from)
  const node = child(s, n.id, from, '分支首问')
  assert.ok(preview.materialExcerpt)
  assert.ok(preview.prompt === requestFor(s, node, '分支首问').prompt)
  const answer = addTurn(node, '分支首问', choice)
  answer.state = 'done'
  answer.answer = '答'.repeat(2001)
  assert.ok(requestFor(s, node, '继续').materialExcerpt === preview.materialExcerpt)
  answer.answer = '长'.repeat(120000)
  assert.ok(requestFor(s, node, '继续').materialExcerpt === undefined)
})
test('material that fits with actual history is never shortened just to stabilize an excerpt', () => {
  const s = newSpace('材料'),
    n = here(s)
  addMaterial(s, n, { title: '原文', text: '证'.repeat(135000) })
  const t = addTurn(n, '首问', choice)
  t.state = 'done'
  t.answer = '已回答'.repeat(2000)
  const r = requestFor(s, n, '继续问')
  assert.equal(r.trimmed, false)
  assert.ok(r.prompt.includes('证'.repeat(135000)))
})
test('cancel sends the exact provider request id and stale text and errors cannot affect either turn', async () => {
  const stopped: string[] = [],
    asked: string[] = []
  const listeners = new Set<(e: AgentEvent) => void>()
  const send = (ev: AgentEvent) => {
    for (const receive of listeners) receive(ev)
  }
  const store = new LearningStore({
    learning: async () => [],
    saveLearning: async (_s, rev) => rev + 1,
    onReply: (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    ask: async (r) => {
      asked.push(r.id)
    },
    stop: async (id) => {
      stopped.push(id)
    },
  })
  const s = newSpace('测试'),
    n = here(s)
  await store.send(s, n, '首问', choice)
  send({ id: asked[0], delta: '第一段', done: true })
  await store.send(s, n, '停止这轮', choice)
  send({ id: asked[1], delta: '收到一半' })
  store.cancel(n.turns[1])
  await store.send(s, n, '下一轮', choice)
  send({ id: asked[1], replace: '迟到的正文' })
  send({ id: asked[1], error: '迟到的错误', done: true })
  assert.deepEqual(stopped, [asked[1]])
  assert.equal(n.turns[1].error, '已停止生成。')
  assert.equal(n.turns[1].answer, '收到一半')
  assert.equal(n.turns[2].state, 'pending')
  assert.equal(n.turns[2].answer, '')
  send({ id: asked[2], delta: '正常完成', done: true })
  await store.flush()
  assert.equal(n.turns[2].answer, '正常完成')
  assert.equal(n.turns[2].state, 'done')
})

test('undo from node text keeps the editor focused so backspace does not delete the leaf', async () => {
  const dom = new JSDOM('<!doctype html><main></main>', {
    pretendToBeVisual: true,
    url: 'https://test.invalid',
  })
  const w = dom.window,
    doc = w.document
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: w.localStorage })
  Object.assign(globalThis, {
    window: w,
    document: doc,
    IS_REACT_ACT_ENVIRONMENT: true,
    Element: w.Element,
    HTMLElement: w.HTMLElement,
    requestAnimationFrame: w.requestAnimationFrame.bind(w),
    cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: w.getComputedStyle.bind(w),
  })
  Object.assign(w, { reader: {} })
  const { createRoot } = await import('react-dom/client')
  const { MindEditor } = await import('../src/ui/mind-editor')
  const { Quoting } = await import('../src/ui/connected')
  const root = createRoot(doc.querySelector('main')!)
  const map = newMap('船')
  const item = {
    id: '测试',
    name: '船',
    content: writeMap(branch(map, map.mindData[0][0].id, '甲板')),
  } as JournalItem
  const j = { save() {}, data: { body: '' } } as unknown as JournalControl
  const key = async (name: string, metaKey = false, shiftKey = false) =>
    act(async () => {
      doc.activeElement!.dispatchEvent(
        new w.KeyboardEvent('keydown', { key: name, metaKey, shiftKey, bubbles: true, cancelable: true }),
      )
    })
  try {
    const value = {
      insert: { current: null },
      carrying: { current: null },
      marks: [],
    } as unknown as React.ContextType<typeof Quoting>
    await act(async () =>
      root.render(
        createElement(Quoting.Provider, { value }, createElement(MindEditor, { item, j, close: () => {} })),
      ),
    )
    await act(async () => doc.querySelector<HTMLButtonElement>('.map-node:not(.map-root)')!.click())
    const field = doc.querySelector<HTMLInputElement>('[aria-label="节点文字"]')!
    await act(async () => {
      field.focus()
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(field, '甲板上的水手')
      field.dispatchEvent(new w.Event('input', { bubbles: true }))
    })
    assert.equal(doc.querySelector('.map-node:not(.map-root)')?.textContent, '甲板上的水手')
    await key('z', true)
    assert.equal(field.value, '甲板')
    await key('Backspace')
    assert.equal(doc.querySelectorAll('.map-node').length, 2)
    assert.ok(doc.activeElement === field)
    await key('z', true, true)
    assert.equal(field.value, '甲板上的水手')
    assert.ok(doc.activeElement === field)
  } finally {
    await act(async () => root.unmount())
    w.close()
  }
})

test('a range dragged into a neighbor is clipped to the answer where the selection began', async () => {
  const { answerSelection } = await import('../src/ui/learning-editing')
  const dom = new JSDOM('<div>上轮</div><article>  灯塔<span>和蓝船 </span></article><div>下一问</div>')
  const doc = dom.window.document,
    sel = dom.window.getSelection()!
  const root = doc.querySelector('article')!
  const before = doc.querySelector('div')!.firstChild!,
    after = doc.querySelector('div:last-child')!.firstChild!
  const text = root.querySelector('span')!.firstChild!
  sel.setBaseAndExtent(text, 1, after, 3)
  const down = answerSelection(root, sel)
  assert.equal(down?.quote, '蓝船')
  assert.equal(down?.offset, 5)
  assert.equal(sel.focusNode, after, 'must not modify the visible browser selection')
  sel.setBaseAndExtent(text, 1, before, 0)
  const up = answerSelection(root, sel)
  assert.equal(up?.quote, '灯塔和')
  assert.equal(up?.offset, 2)
  sel.setBaseAndExtent(before, 0, text, 1)
  assert.equal(answerSelection(root, sel), undefined)
  sel.setBaseAndExtent(root.firstChild!, 0, before, 0)
  assert.equal(answerSelection(root, sel), undefined)
  dom.window.close()
})

test('re-editing respects unsent references even with an empty question, including changed snapshots', async () => {
  const { refillQuestion } = await import('../src/ui/learning-editing')
  const ref = { name: '笔记', space: 'a', node: 'b', text: '新版摘录' }
  const buffer = { draft: '', refs: [ref] }
  const old = { question: '之前的问题', refs: [{ ...ref, text: '旧版摘录' }] }
  let prompts = 0
  const cancel = () => {
    prompts++
    return false
  }
  assert.equal(refillQuestion(buffer, old, cancel), false)
  assert.equal(buffer.draft, '')
  assert.equal(buffer.refs[0].text, '新版摘录')
  assert.equal(refillQuestion(buffer, { question: '另一个问题', refs: [] }, cancel), false)
  assert.equal(prompts, 2)
  assert.equal(
    refillQuestion(buffer, old, () => true),
    true,
  )
  assert.equal(buffer.draft, old.question)
  assert.equal(buffer.refs[0].text, '旧版摘录')
  assert.ok(buffer.refs !== old.refs)
  assert.equal(refillQuestion(buffer, old, cancel), true)
  assert.equal(prompts, 2)
})

test('oversize paste is prevented before truncation, accounting for selected text and newlines', async () => {
  const { guardQuestionPaste } = await import('../src/ui/learning-editing')
  let blocked = 0,
    notice = ''
  const paste = (data: string, start = 0, end = 0) =>
    guardQuestionPaste(
      {
        currentTarget: { value: '原稿', selectionStart: start, selectionEnd: end },
        clipboardData: { getData: () => data },
        preventDefault: () => {
          blocked++
        },
      },
      (text) => {
        notice = text
      },
    )
  paste('甲'.repeat(23001))
  assert.equal(blocked, 1)
  assert.match(notice, /添加材料/)
  paste('甲'.repeat(23000), 0, 2)
  paste('甲'.repeat(22997) + '\r\n')
  assert.equal(blocked, 1)
  paste('甲'.repeat(22999))
  assert.equal(blocked, 2)
})
