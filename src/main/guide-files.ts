import { line, literal } from '../core/export-text'
import {
  readableRounds,
  selectedGuideChapters,
  type Guide,
  type GuideChapter,
  type GuideConcept,
} from '../core/guide'
import { chapterName, guidePassages } from '../core/guide-source'
import { readerUrl } from '../core/links'
import type { Book, IndexEntry } from '../core/types'

// A stream flush shares the table of contents and concept index across all
// changed chapters. Only a full synchronization needs the original files.
export type GuideExport = 'all' | 'progress' | number | ReadonlySet<number>
type Publication = Pick<Guide, 'chapters' | 'overview' | 'position' | 'selection' | 'preparing'>
type Document = { folder: '' | '原文' | 'Agent版'; name: string; content: string }
const href = (c: GuideChapter, i: number) => chapterName(c, i).replaceAll(' ', '%20')
const localLink = (label: string, dest: string) => '[' + line(label) + '](' + dest + ')'
const conceptKind: Record<GuideConcept['kind'], string> = {
  new: '本节新概念',
  known: '前面讲过',
  mentioned: '顺带提到',
  extra: 'Agent 补充',
}
const notes = (title: string, body: string[]) =>
  '# ' + line(title) + '\n\n' + body.filter(Boolean).join('\n\n') + '\n'

function status(c: GuideChapter, preparing?: boolean) {
  if (c.partial?.rounds.length) return c.error ? '部分可读，待重试' : '部分可读'
  if (c.rounds?.length) return c.error ? '重写待重试' : '已生成'
  if (c.plan?.weight === 0) return '已跳过'
  if (c.error) return '待重试'
  if (preparing) return c.plan ? '已分析' : '待分析'
  return '待生成'
}

function chapterLinks(c: GuideChapter, path: string, state: ReturnType<typeof status> | '未选择') {
  const link = (label: string, j: number) => localLink(label, 'Agent版/' + path + '#round-' + (j + 1))
  const rounds = state === '未选择' ? undefined : c.rounds
  const title = rounds?.length ? link(c.source.title, 0) : line(c.source.title)
  const heading = ['## ' + title, localLink('分章原文', '原文/' + path)]
  if (state !== '已生成') heading.push(state)
  const rows: string[] = []
  let topic = ''
  for (const [j, r] of (rounds ?? []).entries()) {
    if (r.topic !== topic) {
      topic = r.topic
      if (topic) rows.push('- ' + link(topic, j))
    }
    rows.push((topic ? '  - ' : '- ') + link(r.title, j))
  }
  return [heading.join('　'), rows.join('\n')].filter(Boolean).join('\n\n')
}

function progress(book: Book, { chapters, position, preparing }: Publication, selected: Set<GuideChapter>) {
  const i = chapters.findIndex((c) => selected.has(c) && c.source.id === position?.chapter)
  const chapter = chapters[i]
  const j = chapter?.rounds?.findIndex((r) => r.id === position?.round) ?? -1
  const round = chapter?.rounds?.[j]
  let completed = 0
  const counts = {
    未选择: chapters.length - selected.size,
    已跳过: 0,
    待分析: 0,
    已分析: 0,
    待重试: 0,
    待生成: 0,
    重写待重试: 0,
    部分可读: 0,
    '部分可读，待重试': 0,
  }
  for (const c of selected) {
    if (!c.partial && c.rounds?.length) completed++
    const state = status(c, preparing)
    if (state !== '已生成') counts[state]++
  }
  const details = Object.entries(counts)
    .filter(([, n]) => n)
    .map(([label, n]) => label + ' ' + n + ' 章')
  return notes(book.title + ' · 讲解进度', [
    '已生成 ' + completed + ' / ' + (selected.size - counts.已跳过) + ' 章。',
    details.length ? details.join('，') + '。' : '',
    round
      ? '当前读到 ' +
        localLink(
          chapter.source.title + ' · ' + round.title,
          'Agent版/' + href(chapter, i) + '#round-' + (j + 1),
        )
      : '尚未记录讲解阅读位置。',
    '[本书目录](目录.md) · [拆书方案](Agent版/拆书方案.md) · [概念索引](Agent版/概念索引.md)',
  ])
}

function chapterGuide(book: Book, c: GuideChapter, i: number) {
  const lines = [localLink('分章原文', '../原文/' + href(c, i)), line(c.plan?.summary || '')]
  let topic = ''
  for (const [j, r] of (c.rounds ?? []).entries()) {
    lines.push('<a id="round-' + (j + 1) + '"></a>')
    if (r.topic !== topic) {
      topic = r.topic
      if (topic) lines.push('## ' + line(topic), literal(r.topicIntro || ''))
    }
    lines.push('### ' + (j + 1) + '　' + line(r.title))
    for (const b of r.blocks) {
      const heading = [b.extra ? 'Agent 补充' : '', line(b.title)].filter(Boolean).join(' · ')
      lines.push(
        heading ? '#### ' + heading : '',
        literal(b.text),
        b.refs.map((ref, k) => localLink('原文 ' + (k + 1), readerUrl(book.id, ref))).join(' · '),
      )
    }
    if (r.concepts.length)
      lines.push(
        '#### 本节概念',
        r.concepts
          .map((a) => '- **' + line(a.name) + '**　' + line(a.meaning) + '（' + conceptKind[a.kind] + '）')
          .join('\n'),
      )
  }
  if (c.skipped) lines.push('## 未展开的内容', literal(c.skipped))
  return notes(c.source.title, lines)
}
function source(book: Book, c: GuideChapter, entries: IndexEntry[]) {
  const lines = guidePassages(c.source, entries).map((p) => {
    const label = '第 ' + (p.section + 1) + (book.format === 'PDF' ? ' 页' : ' 节') + (p.ocr ? ' · OCR' : '')
    // Indenting the original keeps it literal even if it is itself Markdown or HTML.
    return localLink(label, readerUrl(book.id, p)) + '\n\n    ' + p.text.replace(/\r\n?|\n/g, '\n    ')
  })
  return notes(c.source.title, lines)
}

// Explicitly project only material that can be shared with a desktop client.
// Never serialize reader marks, Q&A, model requests, errors or drafts here.
export function* guideDocuments(
  book: Book,
  guide: Publication,
  action: GuideExport,
  entries: IndexEntry[],
): Generator<Document> {
  // Use only reviewed rounds in files. Preserve the partial marker while
  // projecting the readable blocks so partial chapters never count as done.
  const chapters = guide.chapters.map((c) =>
    c.partial || c.expansions ? { ...c, rounds: readableRounds(c) } : c,
  )
  const { preparing } = guide
  const publication = { ...guide, chapters }
  const selected = new Set(selectedGuideChapters(publication))
  if (action !== 'progress') {
    // During expansion the saved overview and budgets may still describe a previous selection.
    const overview = preparing ? undefined : guide.overview
    const partial = selected.size < chapters.length
    const scope = partial
      ? `全书 ${chapters.length} 章，已选择 ${selected.size} 章，未选择 ${chapters.length - selected.size} 章。`
      : ''
    const heading = partial ? '选章概览' : '全书概览'
    const pending = partial ? '等待所选章节分析完成。' : '等待全书分析。'
    const contents = [
      localLink(heading, 'Agent版/全书概览.md') +
        ' · [拆书方案](Agent版/拆书方案.md) · [概念索引](Agent版/概念索引.md) · [讲解进度](讲解进度.md)',
      scope,
    ]
    const overviewLines = [scope, overview ? literal(overview.summary) : pending]
    let written = 0,
      remaining = 0
    if (!preparing) {
      for (const c of selected) {
        if (!c.plan?.weight) continue
        if (!c.partial && c.rounds?.length) written += c.plan.budget
        else remaining += c.plan.budget
      }
    }
    const total = written + remaining
    const plan = [
      scope,
      overview ? '讲法　' + line(overview.style) : pending,
      total ? '预计讲解正文约 ' + total + ' 字。' : '',
      written && remaining ? `已生成章节预算 ${written} 字，待生成章节预算 ${remaining} 字。` : '',
    ]
    const concepts = new Map<string, { meaning: string; links: Set<string> }>()
    // Original chapter indices belong to file names, actions and saved reading positions.
    // Never renumber this loop when the reader selects only part of the book.
    for (const [i, c] of chapters.entries()) {
      const path = href(c, i)
      const title = c.source.title
      const ready = !!c.rounds?.length
      if (action === 'all')
        yield { folder: '原文', name: chapterName(c, i), content: source(book, c, entries) }
      const state = selected.has(c) ? status(c, preparing) : '未选择'
      contents.push(chapterLinks(c, path, state))
      if (state === '未选择') continue
      if (c.plan) {
        const p = c.plan
        overviewLines.push('## ' + (ready ? localLink(title, path) : line(title)), literal(p.summary))
        plan.push(
          '## ' + line(title),
          '原文 ' +
            c.source.chars +
            ' 字' +
            (preparing ? '' : ' · 权重 ' + p.weight + ' · 计划 ' + (p.weight ? p.budget : 0) + ' 字') +
            ' · ' +
            state,
          literal(p.summary),
        )
        for (const t of p.topics)
          plan.push('### ' + line(t.title), t.rounds.map((r) => '- ' + line(r)).join('\n'))
      } else if (c.error || preparing) plan.push('## ' + line(title), c.error ? '分析待重试' : state)
      for (const [j, r] of (c.rounds ?? []).entries()) {
        for (const a of r.concepts) {
          const key = a.name.trim()
          const item = concepts.get(key) ?? { meaning: a.meaning, links: new Set<string>() }
          item.links.add(localLink(title + ' · ' + r.title, path + '#round-' + (j + 1)))
          concepts.set(key, item)
        }
      }
      if (ready && (action === 'all' || action === i || (typeof action === 'object' && action.has(i))))
        yield { folder: 'Agent版', name: chapterName(c, i), content: chapterGuide(book, c, i) }
    }
    const index = Array.from(
      concepts,
      ([key, item]) => '## ' + line(key) + '\n\n' + line(item.meaning) + '\n\n' + [...item.links].join(' · '),
    )
    if (overview?.glossary.length)
      index.unshift(
        (partial ? '## 选章术语' : '## 全书术语') +
          '\n\n' +
          overview.glossary.map((a) => '- ' + line(a)).join('\n'),
      )
    yield { folder: 'Agent版', name: '拆书方案.md', content: notes(book.title + ' · 拆书方案', plan) }
    yield {
      folder: 'Agent版',
      name: '全书概览.md',
      content: notes(book.title + ' · ' + heading, overviewLines),
    }
    yield { folder: 'Agent版', name: '概念索引.md', content: notes(book.title + ' · 概念索引', index) }
    yield { folder: '', name: '目录.md', content: notes(book.title + ' · 目录', contents) }
  }
  yield { folder: '', name: '讲解进度.md', content: progress(book, publication, selected) }
}
