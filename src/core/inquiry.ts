import { chapterPromptLimit, type Chapter, type Passage, type Section } from './types'
import { makePrompt, passage } from './reading'

export const scopeNames = {
  only: '仅选文',
  nearby: '附近段落',
  page: '本页',
  section: '本节',
  chapter: '本章',
}
export { modeLabel as lensNames } from './types'
export type Lens = import('./types').BookMode
export type Plan = {
  lens?: Lens
  scope: keyof typeof scopeNames
  paragraphs: number
  instruction: string
  diagram: boolean
}
export type Preset = Plan & { name: string }
export const examplePlan: Preset = {
  name: '人性与博弈',
  scope: 'nearby',
  paragraphs: 3,
  diagram: true,
  instruction:
    '用最现实主义的视角分析人物之间的人性与博弈。逐一说明他们想得到什么、手里有哪些筹码、受什么约束，哪些话是试探或掩饰。结合原文区分事实和推断。',
}
export function readPresets(raw: unknown): Preset[] {
  if (!Array.isArray(raw)) return []
  return raw
    .flatMap((p): Preset[] => {
      if (
        typeof p?.name !== 'string' ||
        !p.name.trim() ||
        p.name.length > 48 ||
        typeof p.instruction !== 'string' ||
        !p.instruction.trim() ||
        p.instruction.length > 6000 ||
        typeof p.scope !== 'string' ||
        !Object.hasOwn(scopeNames, p.scope) ||
        !Number.isInteger(p.paragraphs) ||
        p.paragraphs < 1 ||
        p.paragraphs > 10 ||
        typeof p.diagram !== 'boolean'
      )
        return []
      return [
        {
          name: p.name.trim(),
          scope: p.scope,
          paragraphs: p.paragraphs,
          instruction: p.instruction,
          diagram: p.diagram,
          ...(p.lens === 'strict' || p.lens === 'explore' ? { lens: p.lens } : {}),
        },
      ]
    })
    .slice(0, 60)
}

type Item = { section: number; title: string; depth: number; start?: number }
export function chapterIndex(items: Item[], section: number, start: number) {
  const last = items.findLastIndex(
    (x) => x.section < section || (x.section === section && (x.start ?? 0) <= start),
  )
  if (last < 0) return last
  let depth = items[last].depth
  let story = last
  for (let i = last; i >= 0; i--) {
    const entry = items[i]
    if (i !== last && entry.depth >= depth) continue
    if (/^\s*(?:第\s*[\d零〇一二三四五六七八九十百千两]+\s*[章回]|chapter\b)/i.test(entry.title)) return i
    // A collection may list story names directly, with numbered fragments below each one.
    // Avoid expanding an unlabelled single root, or an entire volume, into a chapter prompt.
    if (
      i !== last &&
      story === last &&
      !/^\s*(?:第\s*[\d零〇一二三四五六七八九十百千两]+\s*[卷部篇册]|分卷|上卷|中卷|下卷|part\b|volume\b)/i.test(
        entry.title,
      ) &&
      items.some((other, index) => index !== i && other.depth === entry.depth)
    )
      story = i
    depth = entry.depth
    if (depth === 0) break
  }
  return story
}
export type Span = { section: number; from: number; to: number }
type SelectionContext = { sections: Section[]; pins: Passage[]; plan: Plan; page?: Span; chapter?: Chapter }
export type InquiryContext = { refs: Passage[]; count: number; label: string }
export function inquiryContext({ sections, pins, plan, page, chapter }: SelectionContext): InquiryContext {
  const selected = pins
    .filter((r) => r.text.trim() && !r.image)
    .map(({ text, title, start, end, section, ocr, sourcePage, edition }) => ({
      text,
      title,
      start,
      end,
      section,
      ocr,
      sourcePage,
      edition,
    }))
  if (!selected.length) throw Error('请选择一段文字。')
  const refs: Passage[] = [...selected]
  const first = selected[0],
    last = selected.at(-1)!
  let label: string = scopeNames[plan.scope]
  const add = (i: number, from: number, to: number) => {
    const text = sections[i]?.text
    if (!text || from >= to) return
    let cursor = from
    const push = (a: number, b: number) => {
      const ref = passage(sections, i, a, b)
      if (ref.text.trim()) refs.push(ref)
    }
    for (const pin of selected) {
      if (
        pin.section !== i ||
        pin.start >= to ||
        pin.end <= cursor ||
        text.slice(pin.start, pin.end) !== pin.text
      )
        continue
      if (pin.start > cursor) push(cursor, pin.start)
      cursor = Math.max(pin.end, cursor)
    }
    if (cursor < to) push(cursor, to)
  }
  if (plan.scope === 'page') {
    if (!page || page.section !== first.section || page.from > first.start || page.to < first.end)
      throw Error('本页范围与选文不一致。请先定位原文再选择本页。')
    add(page.section, page.from, page.to)
  } else if (plan.scope === 'chapter' || plan.scope === 'section') {
    if (
      !chapter ||
      chapter.first > first.section ||
      chapter.last < first.section ||
      !sections[chapter.last] ||
      (chapter.first === first.section && chapter.from > first.start) ||
      (chapter.last === first.section && chapter.to != null && chapter.to <= first.start)
    )
      throw Error('没有找到可靠的章节目录，请选择本页或附近段落。')
    label += ' · ' + chapter.title
    for (let i = chapter.first; i <= chapter.last; i++)
      add(
        i,
        i === chapter.first ? chapter.from : 0,
        i === chapter.last ? (chapter.to ?? sections[i].text.length) : sections[i].text.length,
      )
  } else if (plan.scope === 'nearby') {
    const n = plan.paragraphs
    label = '前后各 ' + n + ' 段'
    const parts = (section: number) =>
      Array.from(sections[section].text.matchAll(/[^\n\r]+/gu), (m) => ({
        section,
        from: m.index!,
        to: m.index! + m[0].length,
      })).filter((r) => sections[section].text.slice(r.from, r.to).trim())
    const range: Span[] = []
    for (let i = first.section; i <= last.section; i++) {
      const lines = parts(i)
      const start = i === first.section ? lines.findIndex((r) => r.to > first.start) : 0
      const end = i === last.section ? lines.findLastIndex((r) => r.from < last.end) : lines.length - 1
      if (start < 0 || end < start) continue
      const a = Math.max(0, start - n),
        b = Math.min(lines.length - 1, end + n)
      range.push({ section: i, from: lines[a].from, to: lines[b].to })
      if (i === first.section) {
        for (let j = i - 1, need = n - start; need > 0 && j >= 0 && j >= i - 3; j--) {
          if (sections[j].auxiliary) break
          const p = parts(j).slice(-need)
          if (!p.length) break
          range.unshift({ section: j, from: p[0].from, to: p.at(-1)!.to })
          need -= p.length
        }
      }
      if (i === last.section) {
        for (
          let j = i + 1, need = n - (lines.length - 1 - end);
          need > 0 && j < sections.length && j <= i + 3;
          j++
        ) {
          if (sections[j].auxiliary) break
          const p = parts(j).slice(0, need)
          if (!p.length) break
          range.push({ section: j, from: p[0].from, to: p.at(-1)!.to })
          need -= p.length
        }
      }
    }
    for (const r of range) add(r.section, r.from, r.to)
  }
  return { refs, count: selected.length, label }
}
export function prepareInquiry(title: string, plan: Plan, context: InquiryContext) {
  const { refs, count, label } = context
  const question = plan.instruction.trim()
  if (!question) throw Error('写下你想问的问题。')
  const instruction = [
    question,
    '前 ' +
      count +
      ' 段材料是我划出的原文。所选范围为「' +
      label +
      '」，其余材料是对应的上下文，选文已单列。请以我的问题为准。',
    plan.diagram
      ? '请另外用一个带 mermaid 标记的代码块画关系图，节点用简短中文，连线标明关系或动机，不含外链。'
      : '',
  ]
    .filter(Boolean)
    .join('\n')
  const prompt = makePrompt({
    title,
    question: instruction,
    mode: plan.lens ?? 'explore',
    scope: 'selection',
    selectionCount: count,
    refs,
    history: [],
  })
  const longSelection = plan.scope === 'chapter' || plan.scope === 'section'
  if (prompt.length > (longSelection ? chapterPromptLimit : 60000))
    throw Error('材料过长，无法完整发送。请选择更小的范围。')
  return {
    prompt,
    question,
    refs,
    longSelection,
    lens: plan.lens ?? ('explore' as Lens),
    withLens: (lens: Lens): { prompt: string } => prepareInquiry(title, { ...plan, lens }, context),
    pins: refs.slice(0, count),
  }
}
