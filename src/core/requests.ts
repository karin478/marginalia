import { uid, errText, defaultEffort, type Thread, type Turn } from './types'
import type { Bridge } from './bridge'
export type Prepared = { turn: Turn; prompt: string; frozen?: boolean; rebuilt?: boolean }
type Run = {
  book: string
  id: string
  tid: string
  turn: Turn
  job: Prepared
  thread?: Thread
  unsaved?: Thread
  saving?: boolean
  error?: string
}
type Client = Pick<Bridge, 'onReply' | 'ask' | 'saveThread'>

// One request per book, independent of the open reader. Only complete turns enter the library.
export class Conversations {
  private jobs = new Map<string, Run>()
  private listeners = new Set<() => void>()
  private revision = 0
  constructor(private api: Client) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  version = () => this.revision
  get = (book: string) => this.jobs.get(book)
  list = () => [...this.jobs.values()]
  private notify() {
    this.revision++
    for (const fn of this.listeners) fn()
  }
  dismiss(book: string, id: string) {
    const run = this.get(book)
    if (run?.id === id && !run.unsaved && (run.error || run.thread)) {
      this.jobs.delete(book)
      this.notify()
    }
  }
  async retrySave(book: string) {
    const run = this.get(book)
    if (!run?.unsaved || run.saving) return
    const thread = run.unsaved
    this.jobs.set(book, { ...run, saving: true })
    this.notify()
    try {
      await this.api.saveThread(thread)
      this.jobs.set(book, { ...run, error: undefined, unsaved: undefined, thread })
    } catch (e) {
      this.jobs.set(book, { ...run, error: '保存失败，' + errText(e) })
    }
    this.notify()
  }
  discard(book: string, id: string) {
    const run = this.get(book)
    if (run?.id === id && run.unsaved && !run.saving) {
      this.jobs.delete(book)
      this.notify()
    }
  }
  start(book: string, thread: Thread | undefined, job: Prepared, provider = job.turn.provider) {
    if (this.get(book)) return
    const tid = thread?.id || uid(),
      id = uid()
    const model = provider === job.turn.provider ? job.turn.model : ''
    const effort =
      provider === job.turn.provider ? (job.turn.effort ?? defaultEffort(provider)) : defaultEffort(provider)
    let turn: Turn = {
      ...job.turn,
      ...(thread && thread.book !== book ? { edition: book } : {}),
      prompt: job.prompt,
      provider,
      model,
      actualModel: undefined,
      effort,
      created: Date.now(),
      answer: '',
    }
    const update = (out: Partial<Run> = {}) => {
      this.jobs.set(book, { book, id, tid, turn, job, ...out })
      this.notify()
    }
    update()
    let done = false
    let flush: ReturnType<typeof setTimeout> | undefined
    const finish = async (error?: string) => {
      if (done) return
      done = true
      if (flush) {
        clearTimeout(flush)
        update()
      }
      off()
      if (error || !turn.answer.trim()) {
        update({ error: error || '没有收到回答，请稍后重试。' })
        return
      }
      const result = {
        id: tid,
        book: thread?.book ?? book,
        title: thread?.title ?? turn.question.slice(0, 38),
        created: thread?.created ?? turn.created,
        turns: [...(thread?.turns ?? []), turn],
      }
      try {
        await this.api.saveThread(result)
        update({ thread: result })
      } catch (e) {
        update({ error: '保存失败，' + errText(e), unsaved: result })
      }
    }
    const off = this.api.onReply((e) => {
      if (e.id !== id || done) return
      if (e.sent !== undefined) {
        turn = {
          ...turn,
          prompt: e.sent,
          refs: e.references ?? turn.refs,
          continued: e.continued,
          fetched: e.fetched,
        }
        update()
        return
      }
      if (e.done) {
        if (e.actualModel) turn = { ...turn, actualModel: e.actualModel }
        void finish(e.error)
        return
      }
      const first = !turn.answer
      turn = { ...turn, answer: e.replace ?? turn.answer + (e.delta ?? '') }
      if (first) update()
      else
        flush ??= setTimeout(() => {
          flush = undefined
          update()
        }, 40)
    })
    const scope = turn.mode === 'free' ? 'free' : turn.scope
    const session =
      provider === 'claude' &&
      !turn.web &&
      !job.frozen &&
      !turn.comparison &&
      !turn.laterId &&
      !turn.reply &&
      (scope === 'free' || scope === 'book' || scope === 'nearby') &&
      !turn.refs.some((r) => r.image || r.source || r.note)
        ? ({
            book,
            thread: tid,
            previous: thread?.turns.at(-1)?.created,
            created: turn.created,
            scope,
            mode: turn.mode ?? 'strict',
            refs: turn.refs,
            position:
              scope !== 'free' && turn.view
                ? { section: turn.view.section, start: turn.view.start }
                : undefined,
          } satisfies import('./types').DialogSession)
        : undefined
    void this.api
      .ask({
        session,
        id,
        provider,
        model: model ?? '',
        effort,
        prompt: job.prompt,
        ...(turn.web ? { web: true } : {}),
        image: turn.refs.find((r) => r.image)?.image,
      })
      .catch((e) => finish(errText(e)))
  }
}
