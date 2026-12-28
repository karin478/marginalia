import type { SpeechRequest, SpeechClip } from './speech'
import type { ScanLine } from './pdf-layout'
import type { Desk } from './desk'
import type { Study } from './study'
import type {
  LaterQuestion,
  LaterSummary,
  AgentEvent,
  AgentChoice,
  DesktopRequest,
  AgentRequest,
  Provider,
  ModelChoice,
  Book,
  Day,
  Dialogue,
  ShelfChanges,
  IndexEntry,
  Mark,
  ShelfHit,
  Passage,
  Status,
  ScanOptions,
  ScanProgress,
  Thread,
} from './types'
import type { Journal, JournalPatch, JournalSummary } from './journal'
import type { ConceptMap } from './concepts'
export type Imported = { books: Book[]; errors: string[] }
export interface Bridge {
  guide(book: string, command: import('./guide').GuideCommand): Promise<import('./guide').GuideState>
  guideDeepSeek(): Promise<import('./guide').GuideDeepSeekStatus>
  guideActivity(): Promise<import('./guide').GuideActivity | null>
  guideBooks(): Promise<string[]>
  guidePosition(book: string, position: import('./guide').GuidePosition): Promise<void>
  revealGuide(book: string): Promise<void>
  onGuide(fn: (book: string) => void): () => void
  onGuideProgress(fn: (event: import('./guide').GuideActivity) => void): () => void
  learning(): Promise<import('./learning').Space[]>
  saveLearning(space: import('./learning').Space, revision: number): Promise<number>
  saveLearningNote(name: string, markdown: string): Promise<string>
  speech(req: SpeechRequest): Promise<SpeechClip | null>
  stopSpeech(release?: boolean): Promise<void>
  clearSpeech(book: string): Promise<void>
  list(): Promise<Book[]>
  reading(signal: import('../main/reading-link').ReadingSignal | null): Promise<void>
  desktop(req: DesktopRequest): Promise<void>
  choose(): Promise<Imported>
  folder(): Promise<Imported>
  organize(ids: string[], patch: ShelfChanges): Promise<number>
  drop(files: File[]): Promise<Imported>
  ebookRange(id: string, begin: number, end: number): Promise<Uint8Array>
  pdfRange(id: string, begin: number, end: number): Promise<Uint8Array>
  bytes(id: string): Promise<Uint8Array>
  describe(id: string, p: Partial<Book>): Promise<Book>
  change(id: string, p: Partial<Book>): Promise<Book>
  pair(pdf: string, epub: string, link: boolean): Promise<Book>
  journal(id: string): Promise<Journal>
  notebookAction(
    id: string,
    action: 'merge' | 'choose' | 'open' | 'create',
    revision?: string,
  ): Promise<Journal>
  journals(): Promise<JournalSummary[]>
  saveJournal(id: string, patch: JournalPatch, version?: number): Promise<number>
  exportBoard(id: string, page?: string): Promise<boolean>
  marks(id?: string): Promise<Mark[]>
  saveMark(m: Mark): Promise<void>
  removeMark(book: string, id: string): Promise<void>
  later(): Promise<LaterSummary[]>
  defer(item: LaterQuestion): Promise<void>
  deferred(book: string, id: string): Promise<LaterQuestion | null>
  removeLater(book: string, id: string): Promise<void>
  dialogues(q: string, limit?: number, offset?: number): Promise<Dialogue[]>
  threads(id: string): Promise<Thread[]>
  saveThread(t: Thread): Promise<void>
  removeThread(book: string, id: string): Promise<void>
  index(id: string, entries: IndexEntry[]): Promise<void>
  content(id: string): Promise<IndexEntry[]>
  search(query: string): Promise<ShelfHit[]>
  excerpts(exclude: string, q: string): Promise<Passage[]>
  tick(id: string, n: number): Promise<void>
  days(): Promise<Day[]>
  desk(book: string): Promise<Desk | null>
  saveDesk(book: string, data: Desk): Promise<void>
  study(book: string): Promise<Study | null>
  saveStudy(book: string, state: Study | null): Promise<void>
  settings(): Promise<Record<string, any>>
  setting(k: string, value: unknown): Promise<void>
  conceptMap(): Promise<ConceptMap | null>
  conceptLearned(id: string, talk: string): Promise<ConceptMap | null>
  exportVocabulary(text: string): Promise<boolean>
  exportMd(title: string, markdown: string, kind?: 'map'): Promise<boolean>
  pdfPages(id: string, count: number): Promise<IndexEntry[]>
  pdfLayer(id: string, section: number): Promise<ScanLine[] | undefined>
  ocr(id: string, section: number, image: Uint8Array): Promise<ScanLine[]>
  scanReady(): Promise<boolean>
  translatorReady(): Promise<boolean>
  deepseekReady(): Promise<boolean>
  resumable(options: ScanOptions): Promise<boolean>
  scanBook(options: ScanOptions, acceptCost?: boolean): Promise<Book | null>
  cancelScan(source: string, preserve?: boolean): Promise<boolean>
  onScan(fn: (event: ScanProgress) => void): () => void
  attachScan(id: string): Promise<Book | null>
  exportScan(id: string): Promise<boolean>
  backup(): Promise<string>
  revealBackup(): Promise<void>
  restore(): Promise<{ books: number; notes: number; threads: number } | null>
  status(): Promise<Status>
  modelCatalog(provider: Provider, refresh?: boolean): Promise<ModelChoice[]>
  ask(req: AgentRequest): Promise<void>
  warm(choice: AgentChoice | null): Promise<void>
  stop(id: string): Promise<void>
  onReply(fn: (e: AgentEvent) => void): () => void
  onCommand(fn: (cmd: string) => void): () => void
  onImport(fn: (items: Imported) => void): () => void
  ready(): Promise<void>
}
declare global {
  interface Window {
    reader: Bridge
  }
}
