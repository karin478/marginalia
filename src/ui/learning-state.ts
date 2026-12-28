import type { MaterialInput, Space, Topic, Origin, XY } from '../core/learning'
import { clamp, type Book } from '../core/types'
import type { ConceptStep } from '../core/concepts'
import type { Global } from './components'
import type { Concepts } from './learning-next'
export { learning } from './components'
export const accents = { blue: '钴蓝', violet: '鸢尾紫', clay: '赤陶', slate: '石墨' }
export const studyDefaults = {
  proportional: true,
  zoom: 100,
  size: 16,
  width: 86,
  leading: 1.85,
  gap: 0.65,
  face: 'sans' as const,
}
export type LearningPrefs = {
  proportional: boolean
  zoom: number
  size: number
  width: number
  leading: number
  gap: number
  face: 'sans' | 'serif'
  theme: 'light' | 'dark' | 'auto'
  accent: keyof typeof accents
  stacked: boolean
  ratio: number
  height: number
  vertical: boolean
  side: boolean
  last?: string
}
export function learningPrefs(raw?: Partial<LearningPrefs>): LearningPrefs {
  const ratio = (n: unknown, d: number) =>
    typeof n === 'number' && Number.isFinite(n) ? clamp(n, 0.16, 0.78) : d
  const number = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback
  return {
    proportional: raw?.proportional !== false,
    zoom: number(raw?.zoom, 60, 250, studyDefaults.zoom),
    size: number(raw?.size, 12, 40, studyDefaults.size),
    width: number(raw?.width, 25, 100, studyDefaults.width),
    leading: number(raw?.leading, 1.2, 2.7, studyDefaults.leading),
    gap: number(raw?.gap, 0, 2, studyDefaults.gap),
    face: raw?.face === 'serif' ? 'serif' : studyDefaults.face,
    theme: raw?.theme === 'light' || raw?.theme === 'dark' ? raw.theme : 'auto',
    accent: raw?.accent && Object.hasOwn(accents, raw.accent) ? raw.accent : 'blue',
    stacked: raw?.stacked === true,
    vertical: raw?.vertical === true,
    side: raw?.side !== false,
    ratio: ratio(raw?.ratio, 0.54),
    height: ratio(raw?.height, 0.43),
    last: typeof raw?.last === 'string' ? raw.last : undefined,
  }
}
export type Dialog =
  | 'canvas'
  | 'spaces'
  | 'archived'
  | 'concepts'
  | 'unread'
  | 'model'
  | 'look'
  | 'material'
  | 'links'
  | 'refs'
  | 'drafts'
  | 'notes'
  | 'export'
  | 'context'
  | 'rename'
  | 'compare'
  | 'confirm'
export type BaseControls = {
  g: Global
  books: Book[]
  prefs: LearningPrefs
  setPrefs: (patch: Partial<LearningPrefs>) => void
  dialog: (panel?: Dialog) => void
  open: (s: Space, n?: Topic) => void
  fresh: () => void
  original: (url: string) => void
  concepts: Concepts
  // Opens the concept's own conversation, or prepares its first question unsent.
  study: (step: ConceptStep, goal: string, here?: boolean) => void
}
export type StudyControls = BaseControls & {
  s: Space
  n: Topic
  input: Pick<Topic, 'draft' | 'refs'>
  approvedExcerpt: boolean
  saveInput: (debounce?: boolean) => void
  save: (debounce?: boolean) => void
  go: (n: Topic) => void
  arm: (n: Topic, origin?: Origin, followup?: boolean) => void
  mode: (branch: boolean) => void
  fork?: Origin
  focus?: Origin
  omitFocus: () => void
  anchored: boolean
  toggleDone: (node: Topic) => void
  addCard: (parent: Topic) => Topic | undefined
  removeCard: (n: Topic) => void
  newRoot: (question: string, at: XY, concept?: string) => void
  disarm: () => void
  source: boolean
  showSource: (open: boolean) => void
  send: (confirmed?: boolean) => void
  park: () => void
  single: 'left' | 'right' | ''
  expand: (side: 'left' | 'right' | '') => void
  opposite?: { space: Space; node: Topic }
  compare: (space?: Space, node?: Topic) => void
  web: boolean
  useWeb: (enabled: boolean) => void
}
export type DraftStart = { question: string; material?: MaterialInput; concept?: string }
export const completed = (n: Topic) => n.turns.filter((t) => t.state === 'done').length
export const pending = (n: Topic) => n.turns.find((t) => t.state === 'pending')
export function status(n: Topic) {
  return n.done
    ? '已弄懂'
    : pending(n)
      ? '回答中'
      : n.turns.at(-1)?.state === 'error'
        ? '有中断'
        : n.turns.length
          ? '探索中'
          : '待探索'
}
export function nextTopic(s: Space, n: Topic) {
  const i = s.nodes.indexOf(n)
  const rest = [...s.nodes.slice(i + 1), ...s.nodes.slice(0, i)]
  return rest.find((m) => m.parent === n.parent && !m.done) || rest.find((m) => !m.done)
}
