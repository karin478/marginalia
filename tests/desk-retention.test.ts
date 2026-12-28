import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { newDesk } from '../src/core/desk'
import { defaultAgent, type AgentEvent, type AgentRequest, type Passage } from '../src/core/types'
import type { Volume } from '../src/ui/volume'

const w = new JSDOM('<main/>', { pretendToBeVisual: true, url: 'https://test.invalid' }).window
const doc = w.document
Object.assign(globalThis, {
  window: w,
  document: doc,
  IS_REACT_ACT_ENVIRONMENT: true,
  innerWidth: 1000,
  innerHeight: 850,
})
require.extensions['.css'] = () => {}
let stored = newDesk(),
  root: Root,
  ctrl: ReturnType<typeof import('../src/ui/desk').useDesk>,
  section = 1
const requests: string[] = [],
  stopped: string[] = []
const listeners = new Set<(e: AgentEvent) => void>()
Object.assign(w, {
  reader: {
    desk: async () => structuredClone(stored),
    saveDesk: async (_book: string, d: typeof stored) => {
      stored = structuredClone(d)
    },
    ask: async (req: AgentRequest) => {
      requests.push(req.id)
    },
    stop: async (id: string) => {
      stopped.push(id)
    },
    onReply: (fn: (e: AgentEvent) => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  },
})
const sections = ['旧桥落雨。', '旧桥亮灯。', '旧桥通车。'].map((text, i) => ({
  text,
  title: '章' + (i + 1),
}))
const v = { sections, known: new Set([0, 1, 2]) } as Volume
const pin: Passage = { ...sections[0], section: 0, start: 0, end: sections[0].text.length }
const edge = { section: 1, end: sections[1].text.length }
const open = async (tab: 'people' | 'matrix') => act(async () => ctrl.open(tab))
const click = async (name: string) =>
  act(async () => {
    const button = [...doc.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
    )
    assert.ok(button && !button.disabled, name)
    button.click()
  })
const field = () => doc.querySelector<HTMLTextAreaElement>('[aria-label="我的判断"]')!
const edit = async (note: string, input = field()) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, note)
    input.dispatchEvent(new w.Event('input', { bubbles: true }))
  })
const answer = async (list: unknown[]) =>
  act(async () => {
    assert.equal(requests.length, 1)
    for (const fn of listeners) fn({ id: requests[0], delta: JSON.stringify(list), done: true })
  })
beforeEach(async () => {
  stored = newDesk()
  section = 1
  requests.length = stopped.length = 0
  const { createRoot } = await import('react-dom/client')
  const { ReadingDesk, useDesk } = await import('../src/ui/desk')
  function Host({ book }: { book: string }) {
    ctrl = useDesk(book, () => {})
    return ctrl.tab
      ? createElement(ReadingDesk, {
          ctrl,
          book,
          v,
          agent: defaultAgent,
          revision: 0,
          marks: [],
          view: {
            format: 'TXT',
            section,
            total: 3,
            start: 0,
            end: sections[section].text.length,
            progress: 0,
          },
          jump: (p) => {
            section = p.section
          },
          append: () => false,
          send: () => {},
        })
      : null
  }
  root = createRoot(doc.querySelector('main')!)
  mount = async (book: string) => act(async () => root.render(createElement(Host, { book })))
  await mount('fixture')
})
let mount: (book: string) => Promise<void>
afterEach(async () => act(async () => root.unmount()))

test('undo of a table edit keeps both the saved profile and a newer draft, and profile removal can be undone', async () => {
  await act(async () => ctrl.collect([pin]))
  await act(async () => ctrl.find('旧桥', edge))
  await edit('桥上的灯')
  await click('记入人物簿')
  await act(async () => ctrl.find('新桥', edge))
  await edit('雨')
  await click('撤销上次精读修改')
  assert.equal(stored.people[0]?.note, '桥上的灯')
  assert.equal(stored.castDrafts?.[0]?.note, '雨')
  assert.equal(stored.rows.length, 0)
  await click('打开条目 旧桥')
  await click('移除条目')
  assert.equal(stored.people.length, 0)
  await click('撤销上次精读修改')
  assert.equal(stored.people[0]?.note, '桥上的灯')
  assert.equal(stored.castDrafts?.[0]?.note, '雨')
})
test('opening a profile resumes its pending edit and saves just one judgement', async () => {
  await act(async () => ctrl.find('旧桥', edge))
  await edit('旧稿')
  await click('记入人物簿')
  await edit('正在修改')
  await click('新查一个条目')
  await click('打开条目 旧桥')
  assert.equal(field().value, '正在修改')
  await edit('新稿')
  assert.equal(stored.castDrafts?.length, 1)
  await click('更新条目')
  assert.equal(stored.castDrafts, undefined)
  assert.equal(stored.people[0].note, '新稿')
})
test('looking up a source during a matrix request keeps the task and explicit stop still aborts it', async () => {
  await act(async () => ctrl.collect([pin]))
  await open('matrix')
  await click('试填前三段')
  await click('对读')
  await open('matrix')
  await act(async () => doc.querySelector<HTMLButtonElement>('.desk-matrix tbody th button')!.click())
  assert.equal(ctrl.tab, undefined)
  assert.deepEqual(stopped, [])
  await open('matrix')
  await edit('我的判断', doc.querySelector<HTMLTextAreaElement>('.desk-matrix textarea')!)
  await answer([
    { job: 1, text: '桥边', quote: '旧桥', kind: 'fact' },
    { job: 2, text: '下雨', quote: '落雨', kind: 'fact' },
  ])
  assert.equal(stored.cells[0]?.text, '我的判断')
  assert.equal(stored.cells[1]?.text, '下雨')
  await click('补齐空格')
  await click('停止')
  assert.deepEqual(stopped, [requests[1]])
})
test('switching books while checking a source stops the original task and ignores a late reply', async () => {
  await act(async () => ctrl.collect([pin]))
  await open('matrix')
  await click('试填前三段')
  await act(async () => ctrl.open(undefined))
  assert.equal(stopped.length, 0)
  stored = newDesk()
  await mount('next')
  assert.deepEqual(stopped, requests)
  await answer([{ job: 1, text: '桥边', quote: '旧桥', kind: 'fact' }])
  assert.equal(stored.cells.length, 0)
  assert.equal(ctrl.data!.rows.length, 0)
})
test('old conflicting copies remain independent even when switching directly from one draft to another', async () => {
  const entry = { id: 'old', names: '旧桥', note: '原先记录', at: edge }
  stored = {
    ...newDesk(),
    people: [entry],
    castDrafts: [
      { ...entry, note: '最新的修改' },
      { ...entry, note: '旧的修改', names: '旧桥别名' },
    ],
  }
  await mount('legacy')
  await open('people')
  await click('打开条目 旧桥')
  assert.equal(field().value, '最新的修改')
  await click('恢复草稿 旧桥别名')
  await edit('旧稿继续写')
  assert.equal(stored.castDrafts?.length, 2)
  await click('记入人物簿')
  assert.deepEqual(
    stored.people.map((p) => p.note),
    ['旧稿继续写', '原先记录'],
  )
  assert.deepEqual(
    stored.castDrafts?.map((p) => p.note),
    ['最新的修改'],
  )
})
test('editing an earlier profile never reveals or discards a pending judgement from later in the book', async () => {
  const entry = { id: 'old', names: '旧桥', note: '先前记录', at: edge }
  stored = {
    ...newDesk(),
    people: [entry],
    castDrafts: [{ ...entry, at: { section: 2, end: 5 }, note: '未来的推断' }],
  }
  await mount('legacy')
  await open('people')
  await click('打开条目 旧桥')
  assert.equal(field().value, '先前记录')
  assert.doesNotMatch(doc.body.innerHTML, /未来的推断/)
  await edit('新记录')
  await click('更新条目')
  assert.equal(stored.castDrafts?.[0].note, '未来的推断')
  assert.equal(stored.castDrafts?.[0].id, undefined)
})
test('an earlier citation hides future judgements with a way back, later mentions retain dated findings', async () => {
  await act(async () => ctrl.find('旧桥', edge))
  await edit('尚未通车')
  await click('分析变化')
  await answer([
    { ref: 1, quote: '旧桥', text: '早期发现', kind: 'fact' },
    { ref: 2, quote: '亮灯', text: '晚期发现', kind: 'fact' },
  ])
  await act(async () => doc.querySelector<HTMLButtonElement>('.desk-findings button')!.click())
  assert.equal(section, 0)
  await open('people')
  assert.doesNotMatch(doc.body.textContent!, /尚未通车|晚期发现|旧桥/)
  await click('返回分析处')
  assert.equal(section, 1)
  await open('people')
  assert.equal(field().value, '尚未通车')
  assert.equal(doc.querySelectorAll('.desk-findings button').length, 2)
  await act(async () => ctrl.open(undefined))
  section = 2
  await open('people')
  assert.match(doc.querySelector('.desk-findings')?.textContent ?? '', /截至.*章2.*晚期发现/)
  await edit('第三章的补充')
  await act(async () => doc.querySelector<HTMLButtonElement>('.desk-findings button')!.click())
  await open('people')
  assert.doesNotMatch(doc.body.textContent!, /第三章的补充|晚期发现|旧桥/)
  await click('返回分析处')
  assert.equal(section, 2)
  await open('people')
  assert.equal(field().value, '第三章的补充')
  assert.equal(doc.querySelectorAll('.desk-findings button').length, 2)
  assert.equal(requests.length, 1)
})
test('a failed analysis remains visible after the book panel is reopened', async () => {
  await act(async () => ctrl.find('旧桥', edge))
  await click('分析变化')
  await act(async () => ctrl.open(undefined))
  await answer([])
  await open('people')
  assert.match(doc.body.textContent!, /未获得可逐字核对的出处/)
})
