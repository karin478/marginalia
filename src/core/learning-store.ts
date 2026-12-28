import type { Bridge } from './bridge'
import {
  addTurn,
  type BranchDraft,
  type Origin,
  type Space,
  type Topic,
  type StudyTurn,
  newSpace,
  requestFor,
} from './learning'
import { errText, type AgentChoice } from './types'

type LearningClient = Pick<Bridge, 'learning' | 'saveLearning' | 'ask' | 'onReply' | 'stop'>
// This store lives outside the panels. Closing a panel or jumping to a different
// thread cannot reroute the remaining tokens or leave an invisible unsaved editor.
export class LearningStore {
  spaces: Space[] = []
  private failures = new Map<Space, string>()
  private dirty = new Set<Space>()
  private saving?: Promise<void>
  private writing?: Space
  private scheduled?: ReturnType<typeof setTimeout>
  private version = 0
  private listeners = new Set<() => void>()
  private visible?: Topic
  private jobs = new Map<string, () => void>()
  private loading?: Promise<void>
  constructor(private api: LearningClient) {}
  subscribe = (f: () => void) => {
    this.listeners.add(f)
    return () => {
      this.listeners.delete(f)
    }
  }
  snapshot = () => this.version
  private publish() {
    this.version++
    for (const f of this.listeners) f()
  }
  get active() {
    return this.jobs.size
  }
  get unread() {
    return this.spaces.reduce(
      (total, s) => (s.archived ? total : total + s.nodes.filter((n) => n.unread).length),
      0,
    )
  }
  present(space?: Space, n?: Topic) {
    this.visible = n
    if (n?.unread && space) {
      n.unread = undefined
      this.change(space)
    }
  }
  get pending() {
    return this.dirty.size > 0 || !!this.saving || this.failures.size > 0
  }
  get error() {
    return Array.from(this.failures, ([s, message]) => '「' + s.nodes[0].name + '」' + message).join('；')
  }
  load() {
    return (this.loading ??= this.api
      .learning()
      .then((spaces) => {
        this.spaces = spaces.sort((a, b) => b.modified - a.modified)
        this.recover(spaces)
        this.publish()
      })
      .catch((e) => {
        this.loading = undefined
        throw e
      }))
  }
  private recover(spaces: Space[]) {
    for (const s of spaces) {
      let changed = false
      for (const n of s.nodes)
        for (const t of n.turns) {
          if (t.state === 'pending') {
            t.state = 'error'
            t.error = '上次回答被中断，问题已保留。'
            changed = true
          }
        }
      if (changed) this.change(s)
    }
  }
  interrupt() {
    for (const stop of [...this.jobs.values()]) stop()
    return this.flush()
  }
  async refresh() {
    if (!this.loading) return
    await this.loading
    const spaces = await this.api.learning()
    const unseen = spaces.filter((s) => !this.spaces.some((prev) => prev.id === s.id))
    this.spaces.push(...unseen)
    this.recover(unseen)
    this.publish()
  }
  create(name: string) {
    const s = newSpace(name)
    this.spaces.unshift(s)
    this.change(s)
    return s
  }
  change(s: Space, wait = false) {
    s.modified = Date.now()
    this.dirty.add(s)
    this.publish()
    clearTimeout(this.scheduled)
    if (wait) this.scheduled = setTimeout(() => void this.drain(), 240)
    else void this.drain()
  }
  // Only retry failed spaces on an explicit flush or when edited again.
  flush(): Promise<boolean> {
    for (const s of this.failures.keys()) if (s !== this.writing) this.dirty.add(s)
    return this.drain()
  }
  async saved(s: Space) {
    await this.drain()
    return !this.failures.has(s)
  }
  private async drain() {
    clearTimeout(this.scheduled)
    while (this.saving || this.dirty.size) {
      this.saving ??= this.write().finally(() => {
        this.saving = undefined
        this.publish()
      })
      await this.saving
    }
    return !this.failures.size
  }
  private async write() {
    for (const s of this.dirty) {
      this.dirty.delete(s)
      this.writing = s
      try {
        s.rev = await this.api.saveLearning(structuredClone(s), s.rev)
        this.failures.delete(s)
      } catch (e) {
        this.failures.set(s, errText(e))
      } finally {
        this.writing = undefined
      }
    }
  }
  cancel(t: StudyTurn) {
    this.jobs.get(t.id)?.()
  }
  async send(s: Space, n: Topic, question: string, choice: AgentChoice, draft?: BranchDraft, focus?: Origin) {
    if (n.done || n.turns.some((t) => t.state === 'pending')) throw Error('当前问题已完成或正在回答。')
    if (!question.trim() || question.length > 23000) throw Error('请输入问题，最多 23,000 字。')
    const { prompt, trimmed } = requestFor(s, n, question, undefined, draft?.refs, focus)
    const t = addTurn(n, question, choice, draft, focus)
    t.trimmed = trimmed
    let started = false,
      finished = false
    let notify: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: string) => {
      if (finished) return
      finished = true
      clearTimeout(notify)
      off()
      this.jobs.delete(t.id)
      const issue = error || (!t.answer.trim() ? '没有收到回答，请重试。' : '')
      t.state = issue ? 'error' : 'done'
      if (issue) t.error = issue.slice(0, 3500)
      else if (this.visible !== n) n.unread = true
      this.change(s)
    }
    const off = this.api.onReply((e) => {
      if (e.id !== t.id || finished) return
      if (e.actualModel) t.actualModel = e.actualModel.slice(0, 500)
      if (e.replace != null || e.delta) {
        t.answer = e.replace ?? t.answer + e.delta
        if (t.answer.length > 1900000) {
          t.answer = t.answer.slice(0, 1900000)
          finish('回答内容过长，已保留前段。')
          void this.api.stop(t.id).catch(() => {})
          return
        }
      }
      if (e.done) finish(e.error)
      else
        notify ??= setTimeout(() => {
          notify = undefined
          this.publish()
        }, 48)
    })
    this.jobs.set(t.id, () => {
      finish('已停止生成。')
      if (started) void this.api.stop(t.id).catch(() => {})
    })
    this.change(s)
    if (!(await this.saved(s))) {
      finish('未能保存问题，本次没有发送。')
      return
    }
    if (finished) return
    started = true
    // Each call is isolated. Never let a provider-side resumed session add a
    // sibling's messages or a later turn beyond a fixed fork point.
    try {
      void this.api
        .ask({ ...choice, id: t.id, prompt, longSelection: true, plain: true })
        .catch((e) => finish(errText(e)))
    } catch (e) {
      finish(errText(e))
    }
  }
}
