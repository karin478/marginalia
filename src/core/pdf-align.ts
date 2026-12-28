import type { ScanLine } from './pdf-layout'

// The selectable layer follows the image. The original-language EPUB may
// omit page furniture, fold a line break or move a margin note. Only map
// text that can be placed unambiguously, never an estimated fraction.
type Span = { start: number; end: number }
function keys(text: string) {
  const offsets: number[] = []
  let value = ''
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i)!)
    if (!/\s/u.test(char)) {
      const folded = char.normalize('NFKC')
      value += folded
      for (let j = 0; j < folded.length; j++) offsets.push(i)
    }
    i += char.length
  }
  function lower(pos: number) {
    let lo = 0,
      hi = offsets.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (offsets[mid] < pos) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  function span(i: number, j: number): Span {
    const char = String.fromCodePoint(text.codePointAt(offsets[j - 1])!)
    return { start: offsets[i], end: offsets[j - 1] + char.length }
  }
  return { value, lower, span }
}
type Keys = ReturnType<typeof keys>
function ranked(a: Keys, b: Keys, start: number, end: number) {
  const from = a.lower(start),
    to = a.lower(end)
  if (to <= from) return null
  const s = a.value.slice(from, to)
  let at = b.value.indexOf(s)
  if (at === -1) return null
  let best = -1,
    score = -1,
    duplicates = false
  let checked = 0
  while (at !== -1) {
    if (++checked > 200) return null
    let weight = 0
    for (let i = 1; i <= 48 && from >= i && at >= i && a.value[from - i] === b.value[at - i]; i++) weight++
    for (let i = 0; i < 48 && to + i < a.value.length && a.value[to + i] === b.value[at + s.length + i]; i++)
      weight++
    if (weight === score) duplicates = true
    if (weight > score) {
      score = weight
      best = at
      duplicates = false
    }
    at = b.value.indexOf(s, at + 1)
  }
  return { score, span: duplicates ? null : b.span(best, best + s.length) }
}
function lookup(a: Keys, b: Keys, start: number, end: number): Span | null {
  return ranked(a, b, start, end)?.span ?? null
}
export function matchPage(visual: string, original: string) {
  const a = keys(visual),
    b = keys(original)
  return {
    toBook: (start: number, end: number) => lookup(a, b, start, end),
    rank: (start: number, end: number) => ranked(a, b, start, end),
    toPage: (start: number, end: number) => lookup(b, a, start, end),
  }
}

// On long lines a single misread character can break the mapping between a
// quote and the printed page. Accept a substitution only if the original
// edition has one near-exact occurrence, never for digits, headings or
// uncertain matches. The cached transcription and original page stay intact.
export function alignScannedLines(lines: ScanLine[], original: string): ScanLine[] {
  const page = keys(original).value
  return lines.map((row) => {
    const raw = row.text
    if (raw.length < 12 || raw.length > 256) return row
    const k = keys(raw),
      line = k.value
    if (line.length < 12 || page.includes(line)) return row
    const locations = new Set<number>()
    // One mismatch always leaves at least one of the two anchors intact.
    for (const offset of [0, line.length - 6]) {
      const anchor = line.slice(offset, offset + 6)
      let pos = page.indexOf(anchor)
      while (pos >= 0) {
        const at = pos - offset
        if (at >= 0 && at + line.length <= page.length) locations.add(at)
        if (locations.size > 40) return row
        pos = page.indexOf(anchor, pos + 1)
      }
    }
    let correction: string | undefined
    for (const at of locations) {
      let diff = -1
      for (let p = 0; p < line.length; p++) {
        if (line[p] === page[at + p]) continue
        if (diff !== -1) {
          diff = -2
          break
        }
        diff = p
      }
      if (diff < 0) continue
      const next = page[at + diff]
      const pair = line[diff] + next
      if (!/^[\u3400-\u9fff]{2}$/u.test(pair) || /[零〇一二三四五六七八九十百千万亿两]/u.test(pair))
        return row
      const edit = k.span(diff, diff + 1)
      if (correction || raw.slice(edit.start, edit.end) !== line[diff]) return row
      correction = raw.slice(0, edit.start) + next + raw.slice(edit.end)
    }
    return correction ? { ...row, text: correction } : row
  })
}
