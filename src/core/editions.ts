import type { Book, ScanProgress, ScanOptions } from './types'
export type PageTarget = { section: number; start?: number; anchor?: string }
export type EditionPosition = {
  page?: number
  section: number
  fraction: number
  progress: number
  quote?: string
  before?: string
  after?: string
}
export const editionParent = (b: Book) => b.scan?.source ?? b.editionOf
export function relatedEditions(books: Book[], book: Book) {
  const links = new Map(books.map((b) => [b.id, editionParent(b)]))
  const root = (id: string) => {
    const seen = new Set<string>()
    while (links.get(id) && !seen.has(id)) {
      seen.add(id)
      id = links.get(id)!
    }
    return id
  }
  const key = root(book.id)
  return books
    .filter((b) => !b.archived && root(b.id) === key)
    .sort((a, b) => Number(!!editionParent(a)) - Number(!!editionParent(b)) || a.created - b.created)
}
export function editionLabel(book: Book) {
  const s = book.scan
  if (!s && book.editionOf) return 'EPUB · ' + book.title
  if (!s) return book.format + ' · 原书'
  const tail = s.translation
    ? s.translation === 'bilingual'
      ? '双语版'
      : '中文版'
    : s.target
      ? '本机中译'
      : s.paired
        ? '原页对照版'
        : s.profile === 'proof'
          ? '校读版'
          : '通读版'
  return (
    'EPUB · ' +
    tail +
    (!s.translation && !s.target && s.language === 'en'
      ? '（英文）'
      : s.language === 'zh-Hant'
        ? '（繁体）'
        : '')
  )
}
export function pageAt(pages: PageTarget[] | undefined, section: number, start: number) {
  if (!pages?.length) return
  const i = pages.findLastIndex(
    (p) => p.section < section || (p.section === section && p.start != null && p.start <= start),
  )
  return i >= 0 ? i + 1 : undefined
}
export function editionTarget(p: EditionPosition, count: number, pdf: boolean, originalPages?: PageTarget[]) {
  if (p.page && pdf) return { section: Math.max(0, Math.min(p.page - 1, count - 1)) }
  const direct = p.page && originalPages?.[p.page - 1]
  if (direct) return direct
  // An EPUB section number carries no information about the printed page.
  if (!pdf && !p.page && p.section < count) return { section: p.section, fraction: p.fraction }
  const at = Math.max(0, Math.min(count - 0.00001, p.progress * count))
  return { section: Math.floor(at), fraction: at % 1 }
}
export const phases: Record<ScanProgress['phase'], string> = {
  prepare: '读取原书',
  vision: '识别文字',
  layout: '识别插图与表格',
  compare: '整理段落与目录',
  proof: '第二次离线识别',
  translate: '本机翻译英文',
  epub: '排版并检查 EPUB',
  glossary: '生成术语表',
  deepseek: 'DeepSeek 正在翻译',
  qa: '核对译文与费用',
  import: '加入书架',
}
export function conversionValue(p: ScanProgress, options: ScanOptions, epub = false) {
  if (['deepseek', 'qa', 'glossary'].includes(p.phase)) return undefined
  return conversionProgress(p, options, epub)
}
export function conversionProgress(p: ScanProgress, options: ScanOptions, epub = false) {
  const weights: Partial<Record<ScanProgress['phase'], number>> = epub
    ? { prepare: 1 }
    : {
        prepare: 7,
        vision: 47,
        layout: 22,
        ...(options.profile === 'proof' ? { proof: 140 } : {}),
        compare: 6,
        ...(options.target ? { translate: 80 } : {}),
        epub: 5,
      }
  if (options.translation) Object.assign(weights, { glossary: 10, deepseek: 130, qa: 15 })
  weights.import = 3
  let start = 0,
    total = 0,
    passed = false
  for (const [name, n] of Object.entries(weights)) {
    total += n
    if (name === p.phase) passed = true
    else if (!passed) start += n
  }
  const ratio = p.total > 0 ? Math.min(1, p.done / p.total) : 0
  return Math.max(0, Math.min(100, Math.floor((100 * (start + ratio * (weights[p.phase] ?? 0))) / total)))
}
