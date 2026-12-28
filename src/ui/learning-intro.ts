import { useLayoutEffect, useRef, useState } from 'react'
import type { LearningStart, Space } from '../core/learning'
import { conceptLimit } from '../core/concepts'
import { parseReaderUrl } from '../core/links'
import { uid } from '../core/types'
import { learning, type DraftStart } from './learning-state'

// A book selection and the ordinary start page are independent composers.
// Only edited drafts reach storage. The fallback keeps a draft in this window
// even if the storage quota is exhausted.
const pending = new Map<string, DraftStart>()
const home = 'learning.first'
function read(key: string): DraftStart | undefined {
  if (pending.has(key)) return pending.get(key)
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return
    const { question, material: m, concept: about } = JSON.parse(raw)
    if (typeof question !== 'string' || question.length > 23000) return
    const concept =
      typeof about === 'string' && about && about.length <= conceptLimit ? { concept: about } : {}
    if (!m) return { question, ...concept }
    if (
      typeof m.title !== 'string' ||
      m.title.length > 400 ||
      typeof m.text !== 'string' ||
      m.text.length > 2000000
    )
      return
    if (m.url !== undefined && (typeof m.url !== 'string' || !parseReaderUrl(m.url))) return
    return { question, material: { title: m.title, text: m.text, url: m.url }, ...concept }
  } catch {}
}
function same(a: DraftStart | undefined, b: DraftStart) {
  return (
    a?.question === b.question &&
    a.concept === b.concept &&
    a.material?.title === b.material?.title &&
    a.material?.url === b.material?.url &&
    a.material?.text === b.material?.text
  )
}
export function useIntroDraft(toast: (message: string) => void) {
  const [draft, setDraft] = useState<DraftStart>({ question: '' })
  const [saved, list] = useState<{ id: string; question: string; source?: string }[]>([])
  const key = useRef(home)
  // Only rebuild the small index when switching drafts. No full material
  // copies are kept in React, and storage isn't scanned on each keystroke.
  const index = () => {
    const keys = new Set(pending.keys())
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const id = localStorage.key(i)
        if (id === home || id?.startsWith(home + ':')) keys.add(id)
      }
    } catch {}
    keys.delete(key.current)
    list(
      [...keys].flatMap((id) => {
        const d = read(id)
        if (!d || (!d.question && !d.material)) return []
        const question = (d.question.trim() || d.material?.title || '未命名草稿').slice(0, 100)
        const source = d.material
          ? d.material.title + ' · ' + d.material.text.trim().slice(0, 40)
          : d.concept && '知识地图 · ' + d.concept
        return [{ id, question, source }]
      }),
    )
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const write = (id: string, value: DraftStart) => {
    try {
      if (value.question || value.material) localStorage.setItem(id, JSON.stringify(value))
      else localStorage.removeItem(id)
      pending.delete(id)
    } catch {
      pending.set(id, value)
      toast('首问草稿暂时只保留在当前窗口。请先建画布，再退出应用。')
    }
  }
  const flush = () => {
    clearTimeout(timer.current)
    const value = pending.get(key.current)
    if (value) write(key.current, value)
  }
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])
  const begin = (value: DraftStart) => {
    setDraft(value)
    pending.set(key.current, value)
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 240)
  }
  const resume = (start?: LearningStart) => {
    flush()
    const incoming = start?.material || start?.initialQuestion
    const own = start?.concept ? 'concept:' + start.concept : start?.material?.url || uid()
    key.current = incoming ? home + ':' + own : home
    const saved = read(key.current)
    const initial = {
      question: start?.initialQuestion ?? '',
      material: start?.material,
      ...(start?.concept ? { concept: start.concept } : {}),
    }
    setDraft(saved ?? initial)
    index()
  }
  const restore = (id: string) => {
    flush()
    const next = read(id)
    if (next) {
      key.current = id
      setDraft(next)
    } else toast('这份首问草稿已无法读取。')
    index()
  }
  const consume = (s: Space) => {
    const id = key.current
    flush()
    void learning.saved(s).then((ok) => {
      if (!ok || !same(read(id), draft)) return
      write(id, { question: '' })
      list((items) => items.filter((item) => item.id !== id))
      if (key.current === id) setDraft((now) => (same(now, draft) ? { question: '' } : now))
    })
  }
  return { draft, begin, resume, consume, recovery: { saved, restore } }
}
