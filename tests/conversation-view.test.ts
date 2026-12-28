import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Turn } from '../src/core/types'

test('choosing turns, preview, cancellation, export failure and retry all preserve the inspected transcript', async () => {
  const dom = new JSDOM('<!doctype html><main></main>')
  const doc = dom.window.document
  const writes: string[] = []
  let closed = false
  Object.assign(dom.window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true
    },
    close(this: HTMLDialogElement) {
      this.open = false
    },
  })
  Object.assign(dom.window, {
    reader: {
      exportMd: async (_title: string, md: string) => {
        writes.push(md)
        if (writes.length === 2) throw Error('磁盘空间不足')
        return writes.length > 2
      },
    },
  })
  Object.assign(globalThis, { window: dom.window, document: doc, IS_REACT_ACT_ENVIRONMENT: true })
  const { ConversationExport } = await import('../src/ui/conversation-export')
  const root = createRoot(doc.querySelector('main')!)
  const turns: Turn[] = ['第一个隐私问题', '第二个公开问题'].map((question, i) => ({
    question,
    answer: '回答文字 ' + i + '。[1]',
    provider: 'codex',
    created: i + 1,
    prompt: '内部提示',
    refs: [{ section: 2, title: '第 3 页', text: '附加原文', start: 0, end: 4, note: '读者笔记' }],
  }))
  const click = async (name: string) => {
    const button = Array.from(doc.querySelectorAll('button')).find((x) => x.textContent === name)
    assert.ok(button, name)
    await act(async () => button.click())
  }
  try {
    await act(async () =>
      root.render(
        createElement(ConversationExport, {
          book: { title: '阅读', id: 'a'.repeat(64) },
          turns,
          toast: () => {},
          close: () => {
            closed = true
          },
        }),
      ),
    )
    await click('取消全选')
    assert.equal(doc.querySelector<HTMLButtonElement>('button.primary')?.disabled, true)
    const inputs = doc.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    assert.equal(inputs.length, 2)
    await act(async () => inputs[1].click())
    await click('预览文件')
    const value = doc.querySelector('pre')!.textContent!
    assert.ok(value.includes('第二个公开问题') && value.includes('yebian://'))
    assert.doesNotMatch(value, /隐私|附加原文|读者笔记|内部提示/)
    await click('保存 Markdown')
    assert.ok(!closed)
    await click('保存 Markdown')
    assert.match(doc.body.textContent!, /磁盘空间不足/)
    assert.ok(!closed)
    await click('保存 Markdown')
    assert.ok(closed)
    assert.deepEqual(writes, [value, value, value])
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})
