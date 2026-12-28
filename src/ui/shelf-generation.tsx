import React, { useEffect, useState } from 'react'
import type { GuideActivity } from '../core/guide'
import type { Bridge } from '../core/bridge'
import type { Book } from '../core/types'

type Props = {
  api: Pick<Bridge, 'onGuide' | 'onGuideProgress' | 'guideActivity'>
  books: Book[]
  open: (book: Book) => void
}

// Book changes can arrive while a snapshot is in transit. Fetch counters only;
// a visit to the shelf should not load this book, its chapters or its notebook.
export function ShelfGeneration({ api, books, open }: Props): React.ReactElement | null {
  const [activity, setActivity] = useState<GuideActivity | null>(null)
  useEffect(() => {
    let version = 0
    const read = () => {
      const ticket = ++version
      void api
        .guideActivity()
        .then((state) => {
          if (ticket === version) setActivity(state)
        })
        .catch(() => {
          if (ticket === version) setActivity(null)
        })
    }
    const unsubscribe = api.onGuideProgress((state) => {
      version++
      setActivity(state)
    })
    const changed = api.onGuide(read)
    read()
    return () => {
      version++
      unsubscribe()
      changed()
    }
  }, [api])
  if (!activity) return null
  const book = books.find((b) => b.id === activity.book && !b.archived)
  if (!book) return null
  const { progress: p } = activity
  const whole = !!p.batches
  const n = whole ? (p.reviewed ?? 0) : p.done
  const total = p.batches || p.total
  const stage = activity.stage === 'analysis' ? '分析中' : activity.stage === 'review' ? '审校中' : '生成中'
  const state = stage + ' · ' + n + ' / ' + total + (whole ? ' 批' : ' 章')
  return (
    <button
      className="shelf-generation"
      aria-label={'返回正在生成的《' + book.title + '》'}
      title={'后台' + state + '　' + book.title + '，点此打开'}
      onClick={() => open(book)}
    >
      <span className="ellip">{book.title}</span>
      <span className="row">
        <i
          aria-hidden="true"
          style={{ '--done': Math.round((n / Math.max(1, total)) * 100) + '%' } as React.CSSProperties}
        />
        {state}
      </span>
    </button>
  )
}
