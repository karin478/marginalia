import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { ShelfGeneration } from '../src/ui/shelf-generation'
import type { GuideActivity } from '../src/core/guide'
import type { Book } from '../src/core/types'
test('a late initial reading cannot override live background progress, a finished job clears the shortcut', async () => {
  const dom = new JSDOM('<div id="mount"></div>')
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const root = createRoot(document.getElementById('mount')!)
  let event!: (a: GuideActivity) => void,
    changed!: (id: string) => void,
    latest!: (a: GuideActivity | null) => void
  let opened = '',
    closed = 0
  const api = {
    guideActivity: () =>
      new Promise<GuideActivity | null>((r) => {
        latest = r
      }),
    onGuideProgress: (fn: typeof event) => {
      event = fn
      return () => {
        closed++
      }
    },
    onGuide: (fn: typeof changed) => {
      changed = fn
      return () => {
        closed++
      }
    },
  }
  const books = [
    { id: 'one', title: '第一册' },
    { id: 'two', title: '第二册' },
  ] as Book[]
  const load = () => document.querySelector('button')
  const state: GuideActivity = {
    book: 'two',
    stage: 'writing',
    active: [1],
    progress: { done: 0, total: 6, steps: [], reviewed: 11, batches: 86, chars: 45925 },
  }
  try {
    await act(async () =>
      root.render(
        React.createElement(ShelfGeneration, {
          books,
          api,
          open: (b) => {
            opened = b.id
          },
        }),
      ),
    )
    assert(!load())
    await act(async () => {
      event(state)
      latest(null)
    })
    assert.match(load()!.textContent!, /11 \/ 86 批/)
    assert.match(load()!.textContent!, /第二册/)
    await act(async () => load()!.click())
    assert.equal(opened, 'two')
    await act(async () => {
      changed('two')
      latest(null)
    })
    assert(!load())
    await act(async () => event({ ...state, stage: 'analysis', progress: { done: 1, total: 4, steps: [] } }))
    assert.match(load()!.textContent!, /1 \/ 4 章/)
    await act(async () => event({ ...state, book: 'missing' }))
    assert(!load())
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
  assert.equal(closed, 2)
})
