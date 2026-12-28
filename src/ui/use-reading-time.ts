import { useEffect } from 'react'
import { api } from './components'
import { ReadingClock } from '../core/activity'
export function useReadingTime(id?: string) {
  useEffect(() => {
    if (!id) return
    const active = () => document.hasFocus() && document.visibilityState === 'visible'
    const clock = new ReadingClock(Date.now(), active())
    let seconds = 0
    const touch = () => {
      seconds += clock.step(Date.now(), 'activity')
    }
    const flush = () => {
      seconds += clock.step(Date.now(), 'flush')
      if (seconds > 0) void api.tick(id, seconds)
      seconds = 0
    }
    const visibility = () => {
      seconds += clock.step(Date.now(), active() ? 'focus' : 'blur')
      flush()
    }
    const timer = setInterval(flush, 15000)
    const events = ['keydown', 'pointerdown', 'wheel', 'mousemove']
    for (const event of events) window.addEventListener(event, touch, { passive: true })
    for (const event of ['focus', 'blur']) window.addEventListener(event, visibility)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', flush)
    return () => {
      clearInterval(timer)
      flush()
      for (const event of events) window.removeEventListener(event, touch)
      for (const event of ['focus', 'blur']) window.removeEventListener(event, visibility)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', flush)
    }
  }, [id])
}
