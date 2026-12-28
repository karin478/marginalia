import type { GuideChapter, GuideSource } from './guide'
import type { Chapter, IndexEntry, Passage } from './types'
import type { Toc, Volume, chapterRange } from '../ui/volume'

export const chapterName = (c: GuideChapter, i: number) => {
  const title = Array.from(
    c.source.title
      .normalize('NFC')
      .replace(/[^\p{L}\p{N} ·，：！？《》、。-]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  )
    .slice(0, 40)
    .join('')
  return String(i + 1).padStart(2, '0') + ' ' + (title || '正文') + '.md'
}

// Offsets belong to the indexed original, including whitespace and UTF-16 surrogate pairs.
export function guidePassages(chapter: Chapter, entries: IndexEntry[]): Passage[] {
  const { first, last, from, to } = chapter
  if (first < 0 || !Number.isInteger(first) || !Number.isInteger(last) || last < first)
    throw Error('原文章节范围无效。')
  const result: Passage[] = []
  let bySection: Map<number, IndexEntry> | undefined
  for (let i = first; i <= last; i++) {
    const row =
      entries[i]?.section === i
        ? entries[i]
        : (bySection ??= new Map(entries.map((e) => [e.section, e]))).get(i)
    if (!row) throw Error('原文尚未完整索引，请稍后再试。')
    const start = i === first ? from : 0
    const end = i === last && to != null ? to : row.text.length
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > row.text.length ||
      end < start ||
      [start, end].some((p) => /[\uDC00-\uDFFF]/u.test(row.text.charAt(p)))
    )
      throw Error('章节与当前原文位置不一致，请核对本书目录。')
    const text = row.text.slice(start, end)
    if (text.trim()) result.push({ ...row, start, end, text })
  }
  return result
}
const heading = /^(?:第\s*[零〇一二两三四五六七八九十百千万\d]+\s*[章回]|chapter\s+(?:[\dIVXLC]+|[a-z]+)\b)/i
export const guideVolumeLabel =
  /(?:第\s*[零〇一二两三四五六七八九十百千万\d０-９]+\s*|[上中下])[卷部篇册冊编編]/u
const volumeName = new RegExp('^(?:' + guideVolumeLabel.source + '|分卷|part\\b|volume\\b)', 'iu')

// Keep the full label for display and links, but inspect the chapter's own
// heading when a volume prefix was added to disambiguate repeated numbers.
export function guideChapterTitle(title: string) {
  const name = title.normalize('NFKC').trim()
  const split = name.indexOf('·')
  return split > 0 && volumeName.test(name) ? name.slice(split + 1).trim() : name
}
const boilerplate =
  /^(?:封面|扉页|插图|版权(?:页|信息|声明)?|书名页|目录|目錄|参考文献|注释|原序|(?:\d+年)?译(?:者|本)?(?:序|后记)|尾注|索引|title page|notes|index|copyright|bibliography|table of contents)$/i
const numberedSection =
  /^(?:第\s*[零〇一二两三四五六七八九十百千万\d]+\s*(?:小?[节節])|§\s*\d|\d+\.\d+|section\s+\d)/i
const generated = /^第\s*\d+\s*[节页](?:\s*·.*)?$/

// Descend past a single wrapper, or a volume containing chapters. Keep a chapter's
// own nested topics together and preserve the subsequent boundary even for back matter.
type Boundary = Toc & { divider?: boolean; volume?: string }
function chaptersOnly(items: Toc[]) {
  // Only direct children identify a wrapper. An unnumbered chapter with
  // numbered subsections must stay together even if it is the sole root.
  const withChapters = new Set<Toc>()
  const withSections = new Set<Toc>()
  const stack: Toc[] = []
  for (const t of items) {
    while (stack.length && stack.at(-1)!.depth >= t.depth) stack.pop()
    const parent = stack.at(-1)
    if (parent) {
      if (heading.test(t.title) || volumeName.test(t.title)) withChapters.add(parent)
      if (numberedSection.test(t.title)) withSections.add(parent)
    }
    stack.push(t)
  }
  const roots = items.filter((t) => t.depth === 0).length
  const kept: Boundary[] = []
  const volumes = items.filter((t) => volumeName.test(t.title)).length
  const parents: Toc[] = []
  let inside = Infinity
  for (const [i, t] of items.entries()) {
    if (t.depth > inside) continue
    while (parents.length && parents.at(-1)!.depth >= t.depth) parents.pop()
    const children = items[i + 1]?.depth > t.depth
    const wrapper =
      withChapters.has(t) ||
      (!withSections.has(t) && (volumeName.test(t.title) || (roots === 1 && t.depth === 0)))
    if (children && !heading.test(t.title) && wrapper) {
      if (volumeName.test(t.title)) parents.push(t)
      kept.push({ ...t, divider: true })
      inside = Infinity
      continue
    }
    inside = t.depth
    // Some converters flatten the TOC, leaving a numbered section beside
    // the chapter that owns it. It is not a new chapter boundary.
    const previous = kept.at(-1)
    if (numberedSection.test(t.title) && previous?.depth === t.depth && heading.test(previous.title)) continue
    kept.push({ ...t, volume: volumes > 1 ? parents.at(-1)?.title : undefined })
  }
  return kept
}

// For plain text, outlines are often absent or a single spine contains multiple
// chapters. An unlabelled PDF should be grouped by text length, not one job per page.
function detect(entries: IndexEntry[]) {
  const markers: Toc[] = []
  const namedChapters = entries.some((e) => heading.test(e.title))
  let chars = 0
  for (const { section, title, text } of entries) {
    const add = (name: string, start = 0) => {
      markers.push({ section, title: name, start, depth: 0 })
      chars = 0
    }
    const headings = [
      ...text.matchAll(
        /^[ \t]*(?:#{1,6}[ \t]+)?((?:第[ \t]*[零〇一二两三四五六七八九十百千万\d]+[ \t]*[章回]|chapter[ \t]+\w+)(?:[ \t　.：:、—-][^\n\r]{0,112})?)[ \t]*\r?$/gimu,
      ),
    ]
    const label = title.trim()
    // The TXT reader preserves historical section numbers and can split prose like
    // “第一回铃响时，…”. Only merge it in this derived outline, never re-index the book.
    if (
      markers.length &&
      !headings.length &&
      heading.test(label) &&
      text.trimStart().startsWith(label) &&
      /[，。！？]/u.test(label) &&
      text.trimStart().split(/\r?\n/, 1)[0].length > label.length
    ) {
      chars += text.length
      continue
    }
    if (namedChapters && numberedSection.test(label) && !headings.length) continue
    if (
      (!headings.length || headings[0].index! > 0) &&
      label &&
      !generated.test(label) &&
      !/^第\s*\d+\s*页/.test(label)
    )
      add(label)
    else if (!markers.length || (chars >= 24000 && !markers.some((m) => heading.test(m.title))))
      add('正文 ' + (markers.length + 1))
    for (const h of headings) add(h[1].trim(), h.index)
    chars += text.length
  }
  return markers
}

export async function guideChapters(v: Volume, resolve: typeof chapterRange): Promise<GuideSource[]> {
  const pending = new Set(v.toc.filter((t) => t.anchor && t.start == null).map((t) => t.section))
  for (const section of pending) await v.load(section, true)
  const items = chaptersOnly(v.toc)
  const entries = v.sections.map((s, section) => ({ ...s, section }))
  const outline: Boundary[] = items.some((t) => !t.divider && !boilerplate.test(t.title))
    ? items
    : detect(entries)
  const anchors: Boundary[] = []
  for (const t of outline) {
    if (t.section < 0 || t.section >= entries.length) continue
    const prev = anchors.at(-1),
      start = t.start ?? 0
    if (prev && t.section < prev.section) continue
    if (prev && t.section === prev.section && (prev.start ?? 0) >= start) {
      if (
        (prev.start ?? 0) === start &&
        (prev.divider || heading.test(t.title) || prev.title.startsWith('正文 '))
      )
        anchors.pop()
      else continue
    }
    anchors.push({ ...t, start, depth: 0, anchor: String(start) })
  }
  const sources: GuideSource[] = []
  for (const [i, item] of anchors.entries()) {
    if (boilerplate.test(item.title.trim())) continue
    const range = await resolve(v, anchors, i)
    const passages = guidePassages(range, entries)
    if (item.divider) {
      const compact = (s: string) => s.normalize('NFKC').replace(/\s/gu, '').replace(/^#+/, '')
      if (compact(passages.map((p) => p.text).join('')) === compact(range.title)) continue
      range.title += volumeName.test(item.title) ? ' · 卷首导语' : ' · 导语'
    }
    if (
      !items.length &&
      anchors.length > 1 &&
      i === 0 &&
      passages.length === 1 &&
      passages[0].text.trim() === range.title.trim()
    )
      continue
    if (item.volume) range.title = item.volume + ' · ' + range.title
    const chars = passages.reduce((n, r) => n + Array.from(r.text.replace(/\s/gu, '')).length, 0)
    if (chars) sources.push({ ...range, id: 'c' + (sources.length + 1), chars })
  }
  if (!sources.length) throw Error('没有可用于拆书的正文文字。请先核对目录或完成文字识别。')
  return sources
}
