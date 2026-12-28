export type Format = 'EPUB' | 'MOBI' | 'AZW3' | 'PDF' | 'TXT' | 'MD'
// PDF and EPUB are streamed via bounded range requests, never read whole over IPC.
export const streamBookLimit = 2_000_000_000
export function bookLimit(format: Format) {
  return format === 'PDF' || format === 'EPUB' ? streamBookLimit : 768 * 1024 * 1024
}
export type ScanProfile = 'smart' | 'proof' | 'detailed'
export type TranslationMode = 'chinese' | 'bilingual'
export type ScanOptions = {
  profile?: ScanProfile
  translation?: TranslationMode
  source: string
  language: 'zh' | 'zh-Hant' | 'en'
  target?: 'zh-Hans'
  paired: boolean
}
export function sameEdition(a: ScanOptions | undefined, b: ScanOptions) {
  return (
    a?.source === b.source &&
    a.language === b.language &&
    a.target === b.target &&
    a.paired === b.paired &&
    a.translation === b.translation &&
    (a.profile ?? 'detailed') === (b.profile ?? 'detailed')
  )
}
export type ScanReport = {
  pages: number
  variants: number
  plates: number
  retained?: number
  cost?: number
  coverage?: number
  translationModel?: string
  review: number[]
  alerts: number[]
}
export type ScanProgress = {
  source: string
  phase:
    | 'prepare'
    | 'vision'
    | 'layout'
    | 'proof'
    | 'glossary'
    | 'deepseek'
    | 'qa'
    | 'compare'
    | 'translate'
    | 'epub'
    | 'import'
  done: number
  total: number
}
export type Point = {
  section: number
  start: number
  fraction: number
  progress: number
  shared?: import('./editions').EditionPosition
  stamp?: number
}
export type Book = {
  id: string
  title: string
  author: string
  format: Format
  size: number
  created: number
  opened: number
  point: Point
  favorite: boolean
  archived: boolean
  collection: string
  finished: boolean
  count: number
  indexed: number
  cover: string
  current: string
  problem: string
  seconds: number
  custom?: boolean
  sample?: boolean
  editionOf?: string
  scan?: ScanOptions & ScanReport
  prefs?: Partial<Prefs>
}
export type ShelfChanges = Partial<Pick<Book, 'collection' | 'favorite' | 'finished' | 'archived'>>
export type Chapter = { first: number; last: number; from: number; to?: number; title: string }
export type Section = { title: string; text: string; ocr?: boolean; auxiliary?: boolean }
export type IndexEntry = Section & { section: number }
export type Passage = IndexEntry & {
  sourcePage?: number
  edition?: string
  pinned?: true
  coverage?: 'page' | 'screen'
  image?: string
  start: number
  end: number
  prefix?: string
  suffix?: string
  note?: string
  noteType?: string
  source?: string
  sourceTitle?: string
}
export type Color = 'gold' | 'green' | 'blue' | 'rose' | 'line'
export type Mark = Passage & {
  tags?: string[]
  context?: Passage
  learned?: boolean
  related?: Passage[]
  id: string
  book: string
  body: string
  created: number
  color: Color
  kind: 'note' | 'highlight' | 'bookmark' | 'answer' | 'word'
}
export type ReadingView = {
  format: Format
  section: number
  total: number
  start: number
  end: number
  progress: number
  page?: number
  pages?: number
  sourcePage?: number
  sourcePageEnd?: number
}
export type Scope = 'screen' | 'selection' | 'nearby' | 'chapter' | 'book' | 'read' | 'notes'
export type Provider = 'claude' | 'codex'
export type DesktopRequest = {
  book: string | null
  target: Provider | 'finder'
  position: Pick<ReadingView, 'section' | 'start' | 'end'> | null
}
export const levels = ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
export type Effort = (typeof levels)[number]
export type ModelChoice = { id: string; label: string; levels: Effort[] }
export function defaultEffort(provider: Provider): Effort {
  return provider === 'claude' ? 'max' : 'medium'
}
export const modeLabel = { strict: '仅限本书', explore: '开放讨论' }
export type BookMode = keyof typeof modeLabel
// Keep legacy conversations readable. Only the shelf can start a book-free chat.
export type Mode = BookMode | 'coach' | 'free'
export const bookMode = (mode: unknown): BookMode => (mode === 'explore' ? 'explore' : 'strict')
export type QuotedReply = { provider: Provider; quote: string }
export type LaterQuestion = {
  reply?: QuotedReply
  book: string
  id: string
  question: string
  created: number
  refs: Passage[]
}
export type LaterSummary = Omit<LaterQuestion, 'refs' | 'reply'> & {
  section: number
  start: number
  count: number
  title: string
}
export type RetrievalMethod = 'ranked' | 'complete' | 'overview' | 'no-match' | 'one-match'
export type Turn = {
  web?: boolean
  edition?: string
  view?: ReadingView
  method?: RetrievalMethod
  onlyTerm?: string
  reply?: QuotedReply
  laterId?: string
  question: string
  answer: string
  provider: Provider
  refs: Passage[]
  created: number
  scope?: Scope
  mode?: Mode
  model?: string
  actualModel?: string
  effort?: Effort
  error?: string
  prompt?: string
  continued?: boolean
  fetched?: number
  comparison?: boolean
}
// A conversation namespace with no corresponding book or reading position.
export const independent = '@free'
export function isIndependentTurn(t: Turn) {
  return t.mode === 'free' && !t.refs.length && !t.view && !t.laterId && !t.fetched && !t.scope
}
export type Thread = { id: string; book: string; title: string; created: number; turns: Turn[] }
export type Dialogue = {
  book: string
  id: string
  turn: number
  question: string
  answer: string
  created: number
  provider: Provider
}
export type Day = { day: string; seconds: number; book: string }
export const themeIds = [
  'light',
  'paper',
  'mint',
  'fog',
  'rose',
  'lilac',
  'dark',
  'ocean',
  'pine',
  'coffee',
  'black',
  'auto',
] as const
export type Theme = (typeof themeIds)[number]
export const isNight = (theme: Theme) => ['dark', 'ocean', 'pine', 'coffee', 'black'].includes(theme)
export type Prefs = {
  font: string
  size: number
  leading: number
  width: number
  widthPercent?: number
  theme: Theme
  flow: 'scroll' | 'page'
  indent: boolean
  justify: boolean
  gap: number
  zoom: number
  fitPage?: boolean
  continuous?: boolean
  pdfText: boolean
}
export type AgentConfig = {
  provider: Provider
  model: string
  mode: Mode
  instruction: string
  alwaysPreview?: boolean
  sharePosition?: boolean
  liveReading?: boolean
  models?: Partial<Record<Provider, string>>
  effort?: Effort
  efforts?: Partial<Record<Provider, Effort>>
  modelEfforts?: Record<string, Effort>
}
export function selectProvider(a: AgentConfig, provider: Provider): AgentConfig {
  if (a.provider === provider) return a
  return {
    ...a,
    provider,
    model: a.models?.[provider] ?? '',
    effort: a.efforts?.[provider] ?? defaultEffort(provider),
    efforts: { ...a.efforts, [a.provider]: a.effort ?? defaultEffort(a.provider) },
    models: { ...a.models, [a.provider]: a.model.trim() },
  }
}
export type DialogSession = {
  book: string
  thread: string
  previous?: number
  created: number
  scope: 'nearby' | 'book' | 'free'
  mode: Mode
  refs: Passage[]
  position?: Pick<ReadingView, 'section' | 'start'>
}
export type AgentEvent = {
  sent?: string
  references?: Passage[]
  continued?: boolean
  fetched?: number
  id: string
  delta?: string
  replace?: string
  error?: string
  done?: boolean
  actualModel?: string
}
export type AgentChoice = Pick<AgentRequest, 'provider' | 'model' | 'effort' | 'web'>
export type AgentStatus = { available: boolean; loggedIn: boolean; version: string }
export const chapterPromptLimit = 160000
export type AgentRequest = {
  // Send only the reader's words, without the built-in reading role.
  plain?: boolean
  web?: boolean
  longSelection?: boolean
  session?: DialogSession
  id: string
  provider: Provider
  model: string
  effort?: Effort
  prompt: string
  image?: string
}
export type ShelfHit = Passage & { book: string; preview?: string }
export type Context = {
  web?: boolean
  selectionCount?: number
  view?: ReadingView
  method?: RetrievalMethod
  reply?: QuotedReply
  title: string
  question: string
  refs: Passage[]
  scope: Scope
  history: Turn[]
  mode: Mode
  instruction?: string
}
export type Status = Record<Provider, AgentStatus>
export const scopeLabel: Record<Scope, string> = {
  selection: '仅选文',
  screen: '仅本屏',
  nearby: '当前位置附近',
  chapter: '本章',
  book: '全书检索',
  read: '读到这里',
  notes: '我的笔记',
}
export const providerName: Record<Provider, string> = { claude: 'Claude', codex: 'Codex' }
export const modeHelp: Record<BookMode | 'free', string> = {
  free: '不附书名、位置、原文或笔记，只接续本次自由对话。',
  strict: '只用所附材料中的本书原文回答，证据不足时说明缺什么。',
  explore: '可以补充书外背景，分清原书观点、推断和外部知识，不搜索网页。',
}
export const defaultPrefs: Prefs = {
  font: 'serif',
  size: 20,
  leading: 1.95,
  width: 700,
  widthPercent: undefined,
  theme: 'light',
  flow: 'scroll',
  indent: false,
  justify: true,
  gap: 0.85,
  zoom: 1,
  continuous: true,
  pdfText: false,
}
// The old slider stopped at 1100 px. Keep narrower custom columns in pixels
// until the reader next adjusts the slider. The old maximum now fills the pane.
export function pageWidthPercent(p: Pick<Prefs, 'width' | 'widthPercent'>) {
  return p.widthPercent ?? (p.width === 1100 ? 100 : undefined)
}
export const defaultAgent: AgentConfig = { provider: 'codex', model: '', mode: 'strict', instruction: '' }
export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))
export const uid = () => crypto.randomUUID()
export const errText = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
export const blankPoint: Point = { section: 0, start: 0, fraction: 0, progress: 0 }
