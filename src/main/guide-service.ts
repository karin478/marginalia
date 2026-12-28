import { randomUUID } from 'node:crypto'
import { errText, type AgentEvent, type AgentRequest, type IndexEntry } from '../core/types'
import {
  selectedGuideChapters,
  guideConcurrency,
  guideMaxConcurrency,
  readableRounds,
  readableGuide,
  type GuideActivity,
  type GuideTiming,
  type Guide,
  type GuideChoice,
  type GuideStep,
  type GuideState,
  type GuideCommand,
  type GuideTurn,
  type GuidePosition,
} from '../core/guide'
import { guideTarget, guideBatch } from '../core/guide-scope'
import { expandGuide, setGuideDepth } from '../core/guide-depth'
import { GuideClock } from './guide-clock'
import type { GuideExport } from './guide-files'
import { GuideRequestPool } from '../core/guide-pool'
import { GuideBatchCache } from './guide-batch-cache'
import { previewChapter, type GuideStream } from './guide-stream'
import { GuideDeepSeek, GuideResponseError } from './guide-deepseek'
import { guidePassages } from '../core/guide-source'
import { finishGuide, guideContext, toggleGuideMark } from '../core/guide-context'
import { analyzeChapter, overviewFor, trialStyle, writeChapter } from '../core/guide-generation'
import { guideCommand, guidePosition } from './guide-record'
import { id } from './records'
import type { Library } from './library'
import type { DesktopDiscussion } from './desktop'

type Runner = {
  run(req: AgentRequest, notify: (e: AgentEvent) => void): Promise<void>
  cancel(id: string): void
  runGuide?(req: AgentRequest, notify: (e: AgentEvent) => void): Promise<void>
  cancelGuide?(id: string): void
}
type Job = {
  book: string
  stage: NonNullable<GuideState['stage']>
  active: Set<number>
  queued: Set<number>
  steps: Map<number, GuideStep>
  total: number
  done: number
  reused: number
  resumedDrafts: number
  ids: Set<string>
  paused: boolean
  pool: GuideRequestPool
  started: number
  timing: GuideClock
  lastCompleted?: number
  stats?: { reviewed: number; batches: number; chars: number; baseChars: number }
  priority?: number
  prioritize?: (i: number) => void
  unavailable?: (choice: GuideChoice, error: unknown) => void
}
type Expansion = {
  book: string
  state: NonNullable<GuideState['expanding']>
  ids: Set<string>
  pool: GuideRequestPool
  paused: boolean
}
const detail = (e: unknown) => errText(e).slice(0, 600)
const sameChoice = (a: GuideChoice, b: GuideChoice) =>
  a.provider === b.provider && a.model === b.model && a.effort === b.effort
const preserve = '已审小节和待审稿会保留，请按原方案继续，完成后再调整。'
function localResponseError(choice: GuideChoice, e: unknown) {
  return (
    e instanceof GuideResponseError ||
    (choice.provider !== 'deepseek' &&
      e instanceof Error &&
      (e.message === '回答过长，已停止' || e.message === '问题或上下文过长，请缩小范围后重试'))
  )
}
type Generation = Extract<GuideCommand, { type: 'analyze' | 'write' | 'rewrite' | 'savePlan' }>

// Pending analyses are not part of the approved book yet. Older backups do
// not say which plans were approved, so only published drafts are certain.
function approvedGuide(g: Guide): Guide {
  if (!g.preparing) return g
  if (g.previousSelection) return { ...g, selection: g.previousSelection }
  return {
    ...g,
    selection: selectedGuideChapters(g)
      .filter((c) => readableRounds(c))
      .map((c) => c.source.id),
    overview: g.overview && { style: g.overview.style, summary: '', glossary: [] },
  }
}

export class GuideService {
  private job?: Job
  private expansion?: Expansion
  private replies = new Map<string, NonNullable<GuideState['asking']>>()
  private messages = new Map<string, string>()
  private warnings = new Map<string, string>()
  private lastTiming = new Map<string, GuideTiming>()
  private recovered = new Map<string, string>()
  private closed = false
  constructor(
    private db: Library,
    private runner: Runner,
    private files: Pick<DesktopDiscussion, 'syncGuide'>,
    private notify: (book: string, activity?: GuideActivity) => void,
    private deep: Pick<GuideDeepSeek, 'status' | 'run' | 'cancel'> = new GuideDeepSeek(),
  ) {}
  deepSeekStatus() {
    return this.deep.status()
  }
  currentActivity(): GuideActivity | null {
    return this.job && !this.closed ? this.activity(this.job) : null
  }
  private validateModel(choice: GuideChoice) {
    if (choice.provider !== 'deepseek') return
    const { ready, model, message } = this.deep.status()
    if (!ready) throw Error(message || '请检查翻译服务的 DeepSeek 配置。')
    if (model !== choice.model) throw Error('翻译服务的 DeepSeek 模型已变化，请重新选择 DeepSeek。')
  }
  private cancel(key: string, generating = false) {
    this.deep.cancel(key)
    if (generating && this.runner.cancelGuide) this.runner.cancelGuide(key)
    else this.runner.cancel(key)
  }
  // Progress notifications carry counters only. A committed chapter still causes
  // a normal refresh, but a long book is not reloaded on every start or finish.
  private activity(job: Job): GuideActivity {
    return {
      book: job.book,
      stage: job.stage,
      active: [...job.active],
      progress: {
        done: job.done,
        started: job.started,
        timing: job.timing.snapshot(),
        ...(job.lastCompleted ? { lastCompleted: job.lastCompleted } : {}),
        ...job.stats,
        queued: [...job.queued],
        total: job.total,
        running: job.ids.size,
        reused: job.reused,
        ...(job.resumedDrafts ? { resumedDrafts: job.resumedDrafts } : {}),
        limit: job.pool.limit,
        steps: Array.from(job.steps, ([index, step]) => ({ index, ...step })),
      },
    }
  }
  // Upgrade a legacy paused chapter without contacting a model or exposing
  // unverified text. The cache is read-only here, even its expiry is untouched.
  private recover(g: Guide, cached: Record<number, number>, indexed?: IndexEntry[]) {
    if (!g.overview || this.job?.book === g.book) return
    const pending = new Set(Object.keys(cached).map(Number))
    for (const [i, c] of g.chapters.entries()) if (c.partial?.drafts || c.partial?.done) pending.add(i)
    if (!pending.size) return
    // Marks, reading positions and answers never change a writing request.
    // Plan edits and generation explicitly invalidate this small memo below.
    const fingerprint = JSON.stringify([g.choice, g.selection, cached])
    if (this.recovered.get(g.book) === fingerprint) return
    const approved = approvedGuide(g)
    const selected = selectedGuideChapters(approved)
    const ids = selected.map((c) => c.source.id)
    const indexes = [...pending].filter(
      (i) => selected.includes(g.chapters[i]) && !g.chapters[i].rounds && g.chapters[i].plan?.budget,
    )
    if (!indexes.length) return
    const book = this.db.get(g.book)
    if (book.archived) return
    const entries = indexed ?? this.db.content(g.book)
    if (!book.count || entries.length !== book.count || entries.some((e, i) => e.section !== i)) return
    const cache = new GuideBatchCache(this.db.sql, g.book, g.choice, ids, 'peek')
    let updated = false
    for (const i of indexes) {
      const stream = previewChapter(approved, i, entries, cache)
      if (stream?.apply(g.chapters[i])) updated = true
    }
    if (updated) {
      finishGuide(readableGuide(g))
      this.commit(g, false)
    }
    this.recovered.set(g.book, fingerprint)
  }
  state(book: string): GuideState {
    if (this.closed) return { guide: null, active: [], message: '已停止生成。' }
    const running = this.job?.book === book ? this.activity(this.job) : undefined
    const guide = this.db.guide(book)
    const cached = running ? undefined : GuideBatchCache.counts(this.db.sql, book)
    if (guide && cached) this.recover(guide, cached)
    return {
      guide,
      stage: running?.stage,
      lastTiming: running ? undefined : this.lastTiming.get(book),
      active: running?.active ?? [],
      progress: running?.progress,
      cached,
      message: this.messages.get(book),
      fileError: this.warnings.get(book),
      asking: this.replies.get(book),
      expanding: this.expansion?.book === book ? this.expansion.state : undefined,
    }
  }
  private read(book: string) {
    const g = this.db.guide(book)
    if (!g) throw Error('请先为此书生成拆书方案。')
    return g
  }
  // Scrolling only updates a small position row. Don't serialize the book or its private conversations per move.
  private navigation?: Guide
  async position(book: string, value: GuidePosition) {
    id.parse(book)
    if (this.closed) return
    if (this.db.get(book).archived) throw Error('请先从回收站恢复这本书。')
    const p = guidePosition.parse(value)
    if (this.navigation?.book !== book) this.navigation = { ...this.read(book), marks: [], turns: [] }
    const g = this.navigation
    if (
      !g.chapters.some((c) => c.source.id === p.chapter && readableRounds(c)?.some((r) => r.id === p.round))
    )
      return
    this.db.saveGuidePosition(book, p)
    await this.publish({ ...g, position: p }, 'progress')
  }
  private commit(g: Guide, announce = true) {
    if (this.closed) throw Error('已停止生成')
    g.updated = Date.now()
    this.db.saveGuide(g)
    this.navigation = { ...g, marks: [], turns: [] }
    if (announce) this.notify(g.book)
  }
  private async publish(g: Guide, action: GuideExport = 'all') {
    try {
      await this.files.syncGuide(g, action)
      if (action === 'all') this.warnings.delete(g.book)
    } catch (e) {
      const warning = '书库已保存，文件夹尚未同步。' + detail(e)
      if (this.warnings.get(g.book) === warning) return
      this.warnings.set(g.book, warning)
      if (!this.closed) this.notify(g.book)
    }
  }
  private pause() {
    const expansion = this.expansion
    if (expansion) {
      expansion.paused = true
      if (expansion.pool !== this.job?.pool) expansion.pool.stop('已暂停')
      for (const token of expansion.ids) if (!this.job?.ids.has(token)) this.cancel(token, true)
    }
    if (!this.job) return
    this.job.paused = true
    this.job.queued.clear()
    this.job.pool.stop('已暂停')
    for (const key of this.job.ids) this.cancel(key, true)
  }
  shutdown() {
    this.closed = true
    this.stopActive()
  }
  stopActive() {
    this.pause()
    for (const key of this.replies.values()) this.cancel(key.id)
    this.replies.clear()
  }
  private async request(token: string, choice: GuideChoice, prompt: string, generating = false) {
    if (choice.provider === 'deepseek') return this.deep.run(token, prompt, choice.model)
    let output = '',
      error = '',
      actualModel = ''
    const run = generating && this.runner.runGuide ? this.runner.runGuide : this.runner.run
    await run.call(this.runner, { ...choice, id: token, prompt, longSelection: true }, (e) => {
      if (e.replace !== undefined) output = e.replace
      if (e.delta) output += e.delta
      if (e.error) error = e.error
      if (e.actualModel) actualModel = e.actualModel
    })
    if (error) throw Error(error)
    if (!output.trim()) throw new GuideResponseError('没有收到模型回答。')
    return { output, actualModel }
  }
  async command(book: string, input: GuideCommand): Promise<GuideState> {
    id.parse(book)
    if (this.closed) throw Error('已停止生成。')
    const cmd = guideCommand.parse(input)
    if (cmd.type === 'get') return this.state(book)
    if (cmd.type === 'pause') {
      if (this.job?.book === book || this.expansion?.book === book) this.pause()
    } else if (cmd.type === 'stopAnswer') {
      const token = this.replies.get(book)?.id
      if (token) {
        this.replies.delete(book)
        this.cancel(token)
      }
    } else if (this.db.get(book).archived) throw Error('请先从回收站恢复这本书。')
    else if (cmd.type === 'prioritize') {
      const job = this.job
      if (
        !job ||
        job.book !== book ||
        job.paused ||
        !job.prioritize ||
        (!job.active.has(cmd.index) && !job.queued.has(cmd.index))
      )
        throw Error('本章不在当前生成队列。')
      job.prioritize(cmd.index)
    } else if (cmd.type === 'expand') await this.expand(book, cmd)
    else if (
      cmd.type === 'analyze' ||
      cmd.type === 'write' ||
      cmd.type === 'savePlan' ||
      cmd.type === 'rewrite'
    ) {
      await this.generate(book, cmd)
    } else {
      const g = this.read(book)
      if (cmd.type === 'settings') {
        if (this.job?.book === book || this.replies.has(book) || this.expansion?.book === book)
          throw Error('本书正在生成或回答，请稍后保存模型设置。')
        this.recover(g, GuideBatchCache.counts(this.db.sql, book))
        if (!sameChoice(g.choice, cmd.choice) && g.chapters.some((c) => c.partial)) throw Error(preserve)
        this.validateModel(cmd.choice)
        g.choice = cmd.choice
        g.concurrency = cmd.concurrency
        this.commit(g, false)
      } else if (cmd.type === 'mark') {
        if (!g.chapters.some((c) => c.source.id === cmd.focus.chapter)) throw Error('找不到标记对应的章节。')
        toggleGuideMark(g, cmd.focus)
        // Synchronous mark: the sole window already receives the result of this command.
        this.commit(g, false)
      } else if (cmd.type === 'sync') await this.publish(g)
      else if (cmd.type === 'ask') {
        this.validateModel(cmd.choice)
        if (this.replies.has(book)) throw Error('请等本书上一条提问完成。')
        const previous = cmd.parent ? g.turns.find((t) => t.id === cmd.parent) : undefined
        const focus = previous
          ? {
              key: previous.key,
              title: previous.title,
              text: previous.text,
              refs: previous.refs,
              round: previous.round,
              chapter: previous.chapter,
            }
          : cmd.focus
        const approved = readableGuide(approvedGuide(g))
        if (!selectedGuideChapters(approved).some((c) => c.source.id === focus.chapter && c.rounds))
          throw Error('请从当前书籍提问。')
        const entries = this.db.content(book)
        if (entries.length !== this.db.get(book).count || entries.some((e, i) => e.section !== i))
          throw Error('原文索引正在更新，请稍后再问。')
        const { prompt, refs } = guideContext(
          approved,
          entries,
          focus,
          cmd.question,
          cmd.parent,
          cmd.choice.provider,
        )
        const token = randomUUID()
        this.replies.set(book, { id: token, question: cmd.question, focus, parent: cmd.parent })
        this.notify(book)
        try {
          const { output, actualModel } = await this.request(token, cmd.choice, prompt)
          if (this.replies.get(book)?.id !== token || this.closed) throw Error('已停止回答。')
          const turn: GuideTurn = {
            ...focus,
            refs,
            id: token,
            question: cmd.question,
            answer: output,
            context: prompt,
            parent: cmd.parent,
            model: actualModel || cmd.choice.model || cmd.choice.provider,
            created: Date.now(),
          }
          const fresh = this.read(book)
          fresh.turns.push(turn)
          this.commit(fresh, false)
        } finally {
          if (this.replies.get(book)?.id === token) this.replies.delete(book)
          if (!this.closed) this.notify(book)
        }
      }
    }
    return this.state(book)
  }

  private async expand(book: string, cmd: Extract<GuideCommand, { type: 'expand' }>) {
    const job = this.job
    if (this.expansion) throw Error('请等上一处深入展开完成。')
    if (job && (job.book !== book || !job.prioritize || job.stage !== 'writing' || job.paused))
      throw Error('请等当前拆书任务完成。')
    const g = approvedGuide(this.read(book))
    const c = g.chapters[cmd.index]
    if (!c || !selectedGuideChapters(g).includes(c)) throw Error('请从已选章节展开。')
    this.validateModel(cmd.choice)
    const entries = this.db.content(book)
    if (entries.length !== this.db.get(book).count || entries.some((e, i) => e.section !== i))
      throw Error('原文索引正在更新，请稍后再试。')
    const refs = guidePassages(c.source, entries)
    const pool =
      job?.pool ?? new GuideRequestPool(guideConcurrency(cmd.choice.provider, g.concurrency), !g.concurrency)
    const active: Expansion = {
      book,
      ids: new Set(),
      paused: false,
      pool,
      state: { index: cmd.index, ...(cmd.round ? { round: cmd.round } : {}) },
    }
    this.expansion = active
    this.notify(book)
    let updated = false,
      offline = ''
    const check = () => {
      if (this.closed || active.paused || this.expansion !== active) throw Error('已暂停展开。')
      if (this.db.get(book).archived) throw Error('书籍已移至回收站。')
    }
    const activity = () => {
      if (job && this.job === job && !this.closed) this.notify(book, this.activity(job))
    }
    try {
      await expandGuide(
        { ...g, choice: cmd.choice },
        cmd.index,
        cmd.round,
        refs,
        (prompt) =>
          pool.run(
            cmd.index,
            async () => {
              check()
              if (offline) throw Error(offline)
              const token = randomUUID()
              active.ids.add(token)
              job?.ids.add(token)
              activity()
              try {
                const { output } = await this.request(token, cmd.choice, prompt, true)
                check()
                return output
              } catch (e) {
                if (!localResponseError(cmd.choice, e) && !active.paused && !this.closed) {
                  offline = detail(e) || '模型服务不可用。'
                  if (job && this.job === job) job.unavailable?.(cmd.choice, e)
                }
                throw e
              } finally {
                active.ids.delete(token)
                job?.ids.delete(token)
                activity()
              }
            },
            'reader',
          ),
        pool.limit,
        (added) => {
          check()
          const latest = this.read(book)
          const target = latest.chapters[cmd.index]
          const current = target?.rounds ?? target?.partial?.rounds
          if (
            !current ||
            target.source.id !== c.source.id ||
            Object.keys(added).some((id) => !current.some((r) => r.id === id))
          )
            throw Error('小节已经变化，请重新展开。')
          target.expansions = { ...added, ...target.expansions }
          this.commit(latest)
          updated = true
        },
      )
    } finally {
      this.expansion = undefined
      if (!this.closed) {
        this.notify(book)
        if (updated) await this.publish(this.read(book), cmd.index)
      }
    }
  }

  private async generate(book: string, cmd: Generation) {
    if (this.expansion) throw Error('请等深入展开完成。')
    if (this.job)
      throw Error(this.job.book === book ? '本书正在生成。' : '正在为另一本书拆书，请先等待完成或暂停。')
    const source = this.db.get(book)
    const entries = this.db.content(book)
    if (!source.count || entries.length !== source.count || entries.some((e, i) => e.section !== i))
      throw Error('尚未完整提取原文，请等索引完成。')
    const analysis = cmd.type === 'analyze'
    const old = this.db.guide(book)
    const cached = GuideBatchCache.counts(this.db.sql, book)
    if (old) this.recover(old, cached, entries)
    let changingLegacyStyle = false
    const initial: Guide = old ?? {
      book,
      title: source.title,
      choice: cmd.choice,
      updated: Date.now(),
      chapters: [],
      turns: [],
      marks: [],
    }
    if (analysis) {
      const chapters = cmd.sources.map((s, i) => {
        const prev = cmd.sources[i - 1]
        if (
          s.id !== 'c' + (i + 1) ||
          s.last >= entries.length ||
          (prev &&
            (s.first < prev.last ||
              (s.first === prev.last && s.from < (prev.to ?? entries[prev.last].text.length))))
        )
          throw Error('章节范围重复或越界。')
        const rows = guidePassages(s, entries)
        if (!rows.length) throw Error('未找到章节原文，请先检查文字识别。')
        const chars = rows.reduce((n, r) => n + Array.from(r.text.replace(/\s/gu, '')).length, 0)
        return { source: { ...s, chars } }
      })
      if (old && chapters.length !== old.chapters.length) throw Error('目录已变更，无法安全延续拆书。')
      const selection = cmd.selection ?? old?.selection ?? chapters.map((c) => c.source.id)
      const ids = new Set(selection)
      if (chapters.filter((c) => ids.has(c.source.id)).length !== selection.length)
        throw Error('选择的章节不在本书中。')
      if (old?.chapters.some((c) => readableRounds(c) && !ids.has(c.source.id)))
        throw Error('已完成的章节会保留，请选择要添加的章节。')
      if (old?.chapters.some((c) => c.partial)) {
        const approved = selectedGuideChapters(approvedGuide(old))
        if (approved.length !== ids.size || approved.some((c) => !ids.has(c.source.id))) throw Error(preserve)
      }
      const prior = old && selectedGuideChapters(old)
      const shrinking = prior?.some((c) => !ids.has(c.source.id))
      const previous = old?.preparing ? old.previousSelection : prior?.map((c) => c.source.id)
      const retained = previous?.filter((id) => ids.has(id))
      initial.selection = chapters.filter((c) => ids.has(c.source.id)).map((c) => c.source.id)
      initial.chapters = chapters.map(({ source }, i) => {
        const prev = old?.chapters[i]
        if (!prev) return { source }
        if (!ids.has(source.id) && !prev.partial?.rounds.length) delete prev.partial
        if (
          prev.source.title === source.title &&
          prev.source.first === source.first &&
          prev.source.last === source.last &&
          prev.source.from === source.from &&
          prev.source.to === source.to &&
          prev.source.chars === source.chars
        )
          return prev
        throw Error('章节原文或目录已变更，无法安全延续拆书。')
      })
      if (initial.overview && previous?.every((id) => ids.has(id))) {
        if (previous.length === ids.size) {
          if (!initial.preparing) throw Error('所选章节已有拆书方案。')
          // Reverting an extension is a local operation, even when the last
          // model is offline. Keep newly analysed plans for a later extension.
          delete initial.preparing
          delete initial.previousSelection
          this.messages.delete(book)
          this.commit(initial)
          await this.publish(initial)
          return
        }
        initial.previousSelection = previous
      } else if (shrinking) {
        // A previous summary can mention material the reader has since excluded.
        if (
          initial.overview &&
          (initial.styleSource === 'custom' ||
            retained?.length ||
            initial.chapters.some((c) => readableRounds(c)))
        ) {
          const style =
            initial.styleSource === 'custom' ? initial.overview.style : '根据已选原文，讲清本章的重要内容。'
          initial.overview = { style, summary: '', glossary: [] }
          if (initial.styleSource !== 'custom') initial.styleSource = 'trial'
        } else {
          delete initial.overview
          delete initial.styleSource
        }
        // Removing chapters never approves others. A mixed change keeps only
        // the intersection available until its new overview is complete.
        if (retained?.length && retained.length < ids.size) initial.previousSelection = retained
        else delete initial.previousSelection
      }
      // A strict subset of the approved book is already writable, even if
      // refreshing its summary fails. previousSelection must be a strict subset.
      if (shrinking && initial.overview && retained?.length === ids.size) delete initial.preparing
      else initial.preparing = true
    } else {
      const approved = approvedGuide(initial)
      const selected = new Set(selectedGuideChapters(approved))
      if (!initial.overview || !selected.size || [...selected].some((c) => !c.plan))
        throw Error('请先完成所选章节分析。')
      if (cmd.type === 'write' || cmd.type === 'savePlan') {
        const { chapters } = initial
        const hasDraft = chapters.some((c) => c.rounds)
        const pending = chapters.filter((c, i) => !c.rounds && selected.has(c) && cmd.weights[i])
        if (cmd.type === 'savePlan' && (cmd.only || (hasDraft && !pending.length)))
          throw Error('已开始阅读，请用「调整本章详略」修改单章。')
        if (
          cmd.weights.length !== chapters.length ||
          chapters.some((c, i) => !selected.has(c) && cmd.weights[i] !== 0) ||
          !pending.length ||
          cmd.total < pending.length ||
          (cmd.only && !pending.some((c) => c.source.id === cmd.only))
        )
          throw Error('请在分析范围内选择待写章节，并检查目标字数。')
        const newStyle = initial.overview.style !== cmd.style
        changingLegacyStyle = cmd.type === 'write' && cmd.depth === undefined && newStyle
        const newModel = !sameChoice(initial.choice, cmd.choice)
        const legacy = chapters.some(
          (c, i) => !c.rounds && !c.plan?.layout && selected.has(c) && (!!c.partial || !!cached[i]),
        )
        if (newStyle) initial.styleSource = 'custom'
        initial.overview.style = cmd.style
        // Removing a completed chapter and re-running largest remainders can
        // move a character between two unrelated budgets. Even one character
        // changes a request's cache identity. Preserve the approved allocation.
        const sameAllocation =
          pending.reduce((n, c) => n + c.plan!.budget, 0) === cmd.total &&
          chapters.every(
            (c, i) =>
              !selected.has(c) ||
              !!c.rounds ||
              (c.plan!.weight === cmd.weights[i] && !!cmd.weights[i] === !!c.plan!.budget),
          )
        const budgets = sameAllocation
          ? chapters.map((c) => c.plan?.budget ?? 0)
          : guideBatch(chapters, approved.selection, cmd.weights, cmd.total)
        chapters.forEach((c, i) => {
          if (!selected.has(c) || c.rounds) return
          const plan = c.plan!
          const depthChange = cmd.depth !== undefined && cmd.depth !== (plan.depth ?? 20)
          if (
            c.partial?.rounds.length &&
            (!cmd.weights[i] ||
              depthChange ||
              (!changingLegacyStyle &&
                (newStyle || newModel || cmd.weights[i] !== plan.weight || budgets[i] !== plan.budget)))
          )
            throw Error('已审小节会保留，请按原方案继续，完成后再调整本章。')
          if (cmd.depth !== undefined && (!legacy || depthChange)) {
            if (depthChange || !plan.depth) setGuideDepth(plan, cmd.depth)
            plan.layout = 'stream'
          }
          if (
            !c.partial?.rounds.length &&
            (!cmd.weights[i] || depthChange || newStyle || newModel || budgets[i] !== plan.budget)
          )
            delete c.partial
          plan.weight = cmd.weights[i]
          plan.budget = budgets[i]
          if (!cmd.only || cmd.only === c.source.id || !cmd.weights[i]) delete c.error
        })
      } else if (cmd.type === 'rewrite') {
        const target = initial.chapters[cmd.index]
        if (!selected.has(target)) throw Error('本章还未加入拆书范围。')
        if (
          initial.chapters.some((c) => c !== target && c.partial) &&
          (!sameChoice(initial.choice, cmd.choice) || !target.plan?.weight || !target.plan.budget)
        )
          throw Error(preserve)
      }
    }
    if (cmd.type !== 'savePlan') this.validateModel(cmd.choice)
    const inScope = new Set(selectedGuideChapters(analysis ? initial : approvedGuide(initial)))
    initial.choice = cmd.choice
    if (cmd.concurrency !== undefined) initial.concurrency = cmd.concurrency
    if (cmd.type === 'savePlan') {
      this.messages.delete(book)
      this.recovered.delete(book)
      this.commit(initial)
      await this.publish(initial)
      return
    }
    const queue = initial.chapters
      .map((_, i) => i)
      .filter((i) => {
        const c = initial.chapters[i]
        if (!inScope.has(c)) return false
        return cmd.type === 'analyze'
          ? !c.plan
          : cmd.type === 'rewrite'
            ? cmd.index === i
            : !c.rounds && !!c.plan?.budget && (!cmd.only || cmd.only === c.source.id)
      })
    const limit = guideConcurrency(cmd.choice.provider, initial.concurrency)
    // Adaptive execution starts at the configured limit, but needs enough
    // candidates to grow even when a short chapter has just one request.
    const candidates = initial.concurrency ? limit : guideMaxConcurrency
    const cache = new GuideBatchCache(
      this.db.sql,
      book,
      cmd.choice,
      [...inScope].map((c) => c.source.id),
    )
    const started = Date.now()
    const job: Job = {
      book,
      pool: new GuideRequestPool(limit, !initial.concurrency),
      started,
      timing: new GuideClock(started),
      priority: queue[0],
      stage: analysis ? 'analysis' : 'writing',
      active: new Set(),
      queued: new Set(queue),
      steps: new Map(),
      total: queue.length,
      done: 0,
      reused: 0,
      resumedDrafts: 0,
      ids: new Set(),
      paused: false,
    }
    const streams = new Map<number, GuideStream>()
    if (cmd.type === 'write') {
      const planned = approvedGuide(initial)
      let baseChars = 0,
        batches = 0,
        reviewed = 0
      for (const i of queue) {
        const stream = previewChapter(planned, i, entries, cache, !cached[i])
        const visible = initial.chapters[i].partial?.rounds
        if (visible?.length && !changingLegacyStyle && !stream?.covers(visible))
          throw Error('为保留已读小节，已停止覆盖。请核对原书、模型与拆书方案，或明确选择重写本章。')
        if (!stream) continue
        stream.apply(initial.chapters[i])
        streams.set(i, stream)
        baseChars += stream.chars
        batches += stream.total
        reviewed += stream.done
      }
      if (streams.size === queue.length) job.stats = { batches, reviewed, baseChars, chars: baseChars }
    }
    this.recovered.delete(book)
    this.job = job
    const progress = () => {
      if (!this.closed && this.job === job) this.notify(book, this.activity(job))
    }
    const onDraft = () => {
      job.resumedDrafts++
      progress()
    }
    const hit = () => {
      job.reused++
      progress()
    }
    this.messages.delete(book)
    const check = () => {
      if (job.paused || this.closed) throw Error('已暂停')
      if (this.db.get(book).archived) {
        this.pause()
        throw Error('书籍已移至回收站。')
      }
    }
    let unavailable = ''
    job.unavailable = (choice, error) => {
      if (choice.provider !== cmd.choice.provider || job.paused || this.closed || unavailable) return
      unavailable = detail(error) || '模型服务不可用。'
      job.queued.clear()
      job.pool.stop(unavailable)
    }
    const ask =
      (chapter: number) =>
      (prompt: string, signal?: AbortSignal, retry = false) => {
        const queued = Date.now()
        const review = /^页边·(?:独立审校|补引文)/.test(prompt)
        return job.pool.run(
          chapter,
          async () => {
            check()
            // The chapter may have failed local validation while this request was waiting.
            signal?.throwIfAborted()
            const key = randomUUID()
            job.ids.add(key)
            const end = job.timing.start(
              retry ? 'retry' : analysis ? 'analysis' : review ? 'review' : 'writing',
              queued,
            )
            try {
              const pending = this.request(key, cmd.choice, prompt, true)
              progress()
              const { output } = await pending
              check()
              return output
            } catch (e) {
              // Only explicit limits and blank completions are local. Match the runner's two fixed
              // messages exactly, never a provider's arbitrary text about time/quotas.
              if (!localResponseError(cmd.choice, e)) job.unavailable?.(cmd.choice, e)
              throw e
            } finally {
              end()
              job.ids.delete(key)
              progress()
            }
          },
          review ? 'review' : 'normal',
        )
      }
    // DesktopDiscussion already orders revisions. Let model workers move on as
    // soon as SQLite commits, but bound outstanding full-book snapshots on slow disks.
    const changedChapters = new Set<number>()
    const writes = new Set<Promise<void>>()
    const publishChapter = async (g: Guide, indices: Iterable<number>) => {
      const task = Promise.all(
        Array.from(indices, (i) => {
          changedChapters.delete(i)
          return this.publish(g, i)
        }),
      ).then(() => {})
      writes.add(task)
      void task.then(() => writes.delete(task))
      if (writes.size >= 8) await Promise.race(writes)
    }
    // A joint review may approve two slices in one turn. Coalesce those
    // notifications, then flush once even when the next model request stalls.
    // While the disk writer is busy, retain indices only. Reading the newest
    // commit at dispatch also keeps intervening expansions and positions intact.
    let flushing: Promise<void> | undefined
    const publishSlices = (indices: Set<number>) => {
      for (const i of indices) changedChapters.add(i)
      if (flushing) return
      flushing = (async () => {
        try {
          do {
            await new Promise<void>((ready) => setImmediate(ready))
            if (this.closed || !changedChapters.size) return
            const current = this.read(book)
            const batch = new Set(changedChapters)
            changedChapters.clear()
            await this.publish(current, batch)
          } while (changedChapters.size)
        } catch (e) {
          if (!this.closed) {
            this.warnings.set(book, '书库已保存，文件夹尚未同步。' + detail(e))
            this.notify(book)
          }
        } finally {
          flushing = undefined
        }
      })()
    }
    // Queue the chapter the reader jumps to without interrupting an active
    // request. Extra candidates share the same pool and are memory-bounded.
    const work = async (single = false) => {
      while (!job.paused && !unavailable && job.queued.size) {
        const i =
          job.priority !== undefined && job.queued.has(job.priority)
            ? job.priority
            : job.queued.values().next().value!
        job.queued.delete(i)
        job.active.add(i)
        progress()
        try {
          check()
          const saved = this.read(book)
          const snapshot = analysis ? saved : approvedGuide(saved)
          const chapter = snapshot.chapters[i]
          const refs = guidePassages(chapter.source, entries)
          const report = (step: GuideStep) => {
            job.steps.set(i, step)
            progress()
          }
          if (analysis) {
            const plan = await analyzeChapter(
              snapshot,
              i,
              refs,
              ask(i),
              report,
              candidates,
              cache.forChapter('analysis', i, hit),
            )
            check()
            const latest = this.read(book)
            latest.chapters[i] = { source: chapter.source, plan }
            this.commit(latest)
            cache.finish(i)
            await publishChapter(latest, [i])
          } else {
            if (cmd.type === 'rewrite') {
              chapter.plan!.budget = cmd.budget
              if (!chapter.plan!.weight) chapter.plan!.weight = 3
            }
            const stream = streams.get(i)
            const result = await writeChapter(
              snapshot,
              i,
              refs,
              ask(i),
              report,
              candidates,
              cache.forChapter(cmd.type === 'rewrite' ? 'rewrite' : 'writing', i, hit, onDraft),
              cmd.type === 'rewrite'
                ? undefined
                : {
                    isPriority: () => job.priority === i,
                    onSlice: (slice) => {
                      if (!stream) return
                      const previous = stream.chars
                      if (!stream.take(slice)) return
                      check()
                      if (job.stats) {
                        job.stats.chars += stream.chars - previous
                        job.stats.reviewed += slice.batches ?? 1
                      }
                      if (stream.chars > previous) job.timing.opened()
                      job.lastCompleted = Date.now()
                      progress()
                      if (stream.done === stream.total) return
                      const latest = this.read(book)
                      const c = latest.chapters[i]
                      if (!stream.apply(c)) return
                      const changed = finishGuide(readableGuide(latest))
                      this.commit(latest)
                      changed.add(i)
                      publishSlices(changed)
                    },
                  },
            )
            check()
            const latest = this.read(book)
            const c = latest.chapters[i]
            if (cmd.type === 'rewrite') {
              c.plan!.budget = cmd.budget
              if (!c.plan!.weight) c.plan!.weight = 3
            }
            c.rounds = result.rounds
            delete c.partial
            if (cmd.type === 'rewrite' && c.expansions) {
              const ids = new Set(c.rounds.map((r) => r.id))
              for (const key of Object.keys(c.expansions)) if (!ids.has(key)) delete c.expansions[key]
            }
            c.skipped = result.skipped
            delete c.error
            if (
              latest.position?.chapter === c.source.id &&
              !c.rounds.some((r) => r.id === latest.position!.round)
            ) {
              latest.position = { chapter: c.source.id, round: c.rounds[0].id, offset: 0 }
            }
            // A later chapter may have landed first. Make both its labels and its
            // local document consistent before a pause or provider outage.
            const changed = finishGuide(readableGuide(latest))
            changed.add(i)
            this.commit(latest)
            cache.finish(i)
            await publishChapter(latest, changed)
          }
          job.done++
        } catch (e) {
          if (!this.closed && (!job.paused || (cmd.type === 'write' && !this.db.get(book).archived))) {
            const latest = this.read(book)
            const part = cmd.type === 'write' && previewChapter(approvedGuide(latest), i, entries, cache)
            const updated = part && part.apply(latest.chapters[i])
            if (!job.paused) latest.chapters[i].error = detail(e)
            if (updated || !job.paused) {
              const changed = finishGuide(readableGuide(latest))
              changed.add(i)
              this.commit(latest)
              await publishChapter(latest, changed)
            } else if (latest.chapters[i].partial?.rounds.length) await publishChapter(latest, [i])
          }
        } finally {
          job.steps.delete(i)
          streams.delete(i)
          job.active.delete(i)
          if (job.priority === i) job.priority = undefined
          progress()
        }
        if (single) return
      }
    }
    const front = new Set<Promise<void>>()
    if (cmd.type === 'write') {
      job.prioritize = (i) => {
        job.priority = i
        job.pool.prioritize(i)
        if (front.size < guideMaxConcurrency && job.queued.has(i)) {
          const task = work(true).catch((error) => job.unavailable?.(cmd.choice, error))
          front.add(task)
          void task.then(() => front.delete(task))
        }
        progress()
      }
    }
    try {
      this.commit(initial)
      // DesktopDiscussion serializes revisions. Queue the initial snapshot first,
      // but let model requests run during the export, including on slow disks.
      const firstExport = this.publish(initial)
      let overview: Guide['overview']
      try {
        const settled = await Promise.allSettled(
          Array.from({ length: Math.min(queue.length, candidates) }, () => work()),
        )
        await Promise.all(front)
        for (const r of settled) if (r.status === 'rejected') throw r.reason
        check()
        if (analysis && !unavailable) {
          const snapshot = this.read(book)
          if (selectedGuideChapters(snapshot).every((c) => c.plan))
            overview = await overviewFor(snapshot, ask(-1), candidates, cache.forChapter('overview', -1, hit))
        }
      } finally {
        // Even a paused or failed overview must wait for the already committed
        // chapters. Never publish the next revision ahead of these writes.
        await Promise.all([firstExport, flushing, ...writes])
      }
      check()
      const current = this.read(book)
      if (unavailable) {
        await this.publish(current)
        throw Error('模型调用中断，已停止后续章节。' + unavailable)
      }
      if (analysis) {
        if (!overview) {
          await this.publish(current)
          throw Error('部分章节分析失败，可继续分析未完成的章节。')
        }
        const latest = current
        if (latest.overview?.style && !trialStyle(latest)) overview.style = latest.overview.style
        if (latest.styleSource !== 'custom') {
          latest.styleSource = selectedGuideChapters(latest).length === 1 ? 'trial' : 'book'
        }
        latest.overview = overview
        delete latest.preparing
        delete latest.previousSelection
        const total = guideTarget(latest.chapters, latest.selection)
        const included = new Set(selectedGuideChapters(latest))
        const weights = latest.chapters.map((c) => (included.has(c) ? c.plan!.weight : 0))
        // When expanding a previous plan whose only remaining chapters were skipped,
        // leave those chapters skipped until the reader changes their weights.
        const budgets = guideBatch(latest.chapters, latest.selection, weights, total)
        latest.chapters.forEach((c, i) => {
          if (!c.rounds && included.has(c)) c.plan!.budget = budgets[i]
        })
        this.commit(latest)
        cache.finish(-1)
        await this.publish(latest)
      } else {
        job.stage = 'review'
        finishGuide(readableGuide(current))
        this.commit(current)
        await this.publish(current)
        if (queue.some((i) => current.chapters[i].error))
          throw Error('部分章节未完成，请查看拆书方案。已有内容保留。')
      }
    } catch (e) {
      this.messages.set(
        book,
        job.paused ? '已暂停。已完成章节会保留，继续时会复用本机已核对的相同批次。' : detail(e),
      )
    } finally {
      if (!this.closed) this.lastTiming.set(book, job.timing.snapshot())
      this.job = undefined
      if (!this.closed) this.notify(book)
    }
  }
}
