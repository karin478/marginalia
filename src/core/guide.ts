import type { AgentChoice, Chapter, Passage } from './types'

export type GuideChoice = AgentChoice | { provider: 'deepseek'; model: string; effort?: never }
export const guideMaxConcurrency = 4
export function guideConcurrency(provider: GuideChoice['provider'], requested = 0) {
  if (Number.isInteger(requested) && requested >= 1 && requested <= guideMaxConcurrency) return requested
  return provider === 'deepseek' ? 4 : 3
}
// The cache is a main-process capability, never part of a Guide or an IPC command.
type GuideSlot = {
  get(key: string): unknown
  put(key: string, value: unknown): void
  hit(): void
}
export type GuideCheckpoint = GuideSlot & {
  stamp?: (input: string) => string
  // Pending drafts have their own digest and cannot be returned as an accepted chapter.
  drafts?: GuideSlot & { forget(key: string): void }
}
export type GuideDeepSeekStatus = { model: string; ready: boolean; message?: string }
export type GuideSource = Chapter & { id: string; chars: number }
export type GuideOutline = {
  part?: number
  title: string
  rounds: string[]
}
export type GuideDepth = 5 | 10 | 20
export type GuidePlan = {
  layout?: 'stream'
  depth?: GuideDepth
  fullTopics?: GuideOutline[]
  summary: string
  approach?: string
  weight: number
  topics: GuideOutline[]
  budget: number
}
export type GuideConcept = {
  name: string
  meaning: string
  kind: 'new' | 'mentioned' | 'known' | 'extra'
}
export type GuideBlock = {
  title: string
  text: string
  extra?: boolean
  refs: Passage[]
}
export type GuideRound = {
  id: string
  title: string
  topic: string
  topicIntro?: string
  blocks: GuideBlock[]
  concepts: GuideConcept[]
}
export type GuideChapter = {
  source: GuideSource
  plan?: GuidePlan
  rounds?: GuideRound[]
  // A partial chapter remains pending in the plan. Draft text never enters this object.
  partial?: {
    rounds: GuideRound[]
    done: number
    total: number
    drafts?: number
    receipts?: Record<string, string>
  }
  expansions?: Record<string, GuideBlock[]>
  skipped?: string
  error?: string
}
export type GuideOverview = {
  summary: string
  style: string
  glossary: string[]
}
export type GuidePosition = { chapter: string; round: string; offset: number }
export type GuideFocus = {
  chapter: string
  round: string
  key: string
  title: string
  text: string
  refs: Passage[]
}
export type GuideMark = GuideFocus & { created: number }
export type GuideTurn = GuideFocus & {
  id: string
  created: number
  question: string
  answer: string
  parent?: string
  context: string
  model: string
}
export type Guide = {
  book: string
  title: string
  choice: GuideChoice
  concurrency?: number
  // Keep the full source outline stable as a reader extends the guide. Legacy records include every chapter.
  selection?: string[]
  // During an unfinished expansion this is the scope the saved overview covers.
  previousSelection?: string[]
  preparing?: boolean
  chapters: GuideChapter[]
  overview?: GuideOverview
  styleSource?: 'trial' | 'book' | 'custom'
  position?: GuidePosition
  marks: GuideMark[]
  turns: GuideTurn[]
  updated: number
}

export function readableRounds(c: GuideChapter): GuideRound[] | undefined {
  const list = c.rounds ?? c.partial?.rounds
  if (!list?.length) return
  if (!c.expansions) return list
  return list.map((round) => {
    const more = c.expansions?.[round.id]
    return more?.length ? { ...round, blocks: [...round.blocks, ...more] } : round
  })
}

// Derived view for reading, export and questions only. Always save the underlying guide.
export function readableGuide(g: Guide): Guide {
  if (!g.chapters.some((c) => c.partial || c.expansions)) return g
  return {
    ...g,
    chapters: g.chapters.map((c) => {
      if (!c.partial && !c.expansions) return c
      const { expansions, ...rest } = c
      return { ...rest, rounds: readableRounds(c) }
    }),
  }
}

export function selectedGuideChapters(g: Pick<Guide, 'chapters' | 'selection'>) {
  if (!g.selection) return g.chapters
  const ids = new Set(g.selection)
  return g.chapters.filter((c) => ids.has(c.source.id))
}

export type GuideCommand =
  | { type: 'get' | 'pause' | 'sync' | 'stopAnswer' }
  | { type: 'settings'; choice: GuideChoice; concurrency?: number }
  | {
      type: 'analyze'
      concurrency?: number
      sources: GuideSource[]
      choice: GuideChoice
      selection?: string[]
    }
  | {
      type: 'write' | 'savePlan'
      concurrency?: number
      weights: number[]
      total: number
      choice: GuideChoice
      style: string
      only?: string
      depth?: GuideDepth
    }
  | { type: 'rewrite'; concurrency?: number; index: number; budget: number; choice: GuideChoice }
  | { type: 'prioritize'; index: number }
  | { type: 'expand'; index: number; round?: string; choice: GuideChoice }
  | { type: 'mark'; focus: GuideFocus }
  | { type: 'ask'; question: string; focus: GuideFocus; parent?: string; choice: GuideChoice }
export type GuideStep = { kind: '分析' | '写作' | '审校'; current: number; total: number; completed?: number }
export type GuidePhase = 'analysis' | 'writing' | 'review' | 'retry'
export type GuideDuration = { count: number; ms: number }
export type GuideTiming = Record<GuidePhase | 'queue', GuideDuration> & {
  elapsedMs: number
  firstMs?: number
  oldest?: { stage: GuidePhase; started: number }
}
export type GuideActivity = {
  book: string
  active: number[]
  stage: NonNullable<GuideState['stage']>
  progress: NonNullable<GuideState['progress']>
}
export type GuideState = {
  cached?: Record<number, number>
  lastTiming?: GuideTiming
  progress?: {
    timing?: GuideTiming
    running?: number
    limit?: number
    reused?: number
    resumedDrafts?: number
    started?: number
    lastCompleted?: number
    reviewed?: number
    batches?: number
    chars?: number
    baseChars?: number
    queued?: number[]
    done: number
    total: number
    steps: (GuideStep & { index: number })[]
  }
  guide: Guide | null
  stage?: 'analysis' | 'writing' | 'review'
  active: number[]
  message?: string
  fileError?: string
  expanding?: { index: number; round?: string }
  asking?: { id: string; question: string; focus: GuideFocus; parent?: string }
}
