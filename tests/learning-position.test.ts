import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { newSpace, here } from '../src/core/learning'
import { defaultAgent } from '../src/core/types'
import type { StudyControls } from '../src/ui/learning-state'

test('late diagrams do not replace a saved local position with the temporary bottom of a short layout', async () => {
  const dom = new JSDOM('<!doctype html><main></main>', {
    pretendToBeVisual: true,
    url: 'https://test.invalid',
  })
  const w = dom.window,
    doc = w.document
  const observers = new Set<() => void>()
  class Observer {
    constructor(private cb: () => void) {}
    observe() {
      observers.add(this.cb)
    }
    disconnect() {
      observers.delete(this.cb)
    }
  }
  const store = w.localStorage
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store })
  Object.assign(globalThis, {
    window: w,
    document: doc,
    IS_REACT_ACT_ENVIRONMENT: true,
    Element: w.Element,
    HTMLElement: w.HTMLElement,
    Node: w.Node,
    innerHeight: 900,
    innerWidth: 1200,
    requestAnimationFrame: w.requestAnimationFrame.bind(w),
    cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
    ResizeObserver: Observer,
    getComputedStyle: w.getComputedStyle.bind(w),
  })
  Object.assign(w, { reader: {} })
  let top = 0,
    height = 500
  Object.defineProperties(w.HTMLElement.prototype, {
    scrollTop: {
      configurable: true,
      get() {
        return this.matches('.learn-transcript') ? top : 0
      },
      set(v: number) {
        if (this.matches('.learn-transcript')) top = Math.min(v, height - 240)
      },
    },
    clientHeight: {
      configurable: true,
      get() {
        return 240
      },
    },
    scrollHeight: {
      configurable: true,
      get() {
        return height
      },
    },
  })
  const { createRoot } = await import('react-dom/client')
  const { Thread } = await import('../src/ui/learning-thread')
  const { learningPrefs } = await import('../src/ui/learning-state')
  const root = createRoot(doc.querySelector('main')!)
  const s = newSpace('图后的一段'),
    n = here(s)
  n.position = 780
  const c = {
    s,
    n,
    input: n,
    prefs: learningPrefs(),
    g: { agent: defaultAgent },
    single: '',
    concepts: {},
  } as unknown as StudyControls
  const scroll = async () =>
    act(async () => {
      doc.querySelector('.learn-transcript')!.dispatchEvent(new w.Event('scroll'))
    })
  const resize = async () =>
    act(async () => {
      for (const observer of observers) observer()
    })
  try {
    for (let i = 0; i < 3; i++) {
      height = 500
      await act(async () => root.render(createElement(Thread, { c, key: 'visit' + i })))
      assert.equal(top, 260)
      await scroll()
      w.dispatchEvent(new w.Event('pagehide'))
      assert.equal(n.position, 780)
      height = 1800
      await resize()
      assert.equal(top, 780)
    }
    height = 500
    await act(async () => root.render(createElement(Thread, { c, key: 'manual' })))
    top = 80
    await scroll()
    height = 1800
    await resize()
    assert.equal(top, 80, 'an intentional scroll must take precedence')
    w.dispatchEvent(new w.Event('pagehide'))
    assert.equal(n.position, 80)
  } finally {
    await act(async () => root.unmount())
    w.close()
  }
})
