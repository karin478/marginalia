import type { Passage } from './types'

export function anchor<T extends Passage>(r: T, text: string): T & Passage {
  if (text.slice(r.start, r.end) !== r.text) return r
  return {
    ...r,
    prefix: text.slice(Math.max(0, r.start - 36), r.start),
    suffix: text.slice(r.end, r.end + 36),
  }
}
const compact = (s: string) => s.replace(/\s/gu, '')
function occurrences(needle: string, text: string) {
  const key = compact(needle)
  const matches: { start: number; end: number }[] = []
  if (!key) return matches
  const normalized = compact(text)
  if (!normalized.includes(key)) return matches
  const offsets: number[] = []
  for (let i = 0; i < text.length; i++) if (!/\s/u.test(text[i])) offsets.push(i)
  for (let at = normalized.indexOf(key); at !== -1; at = normalized.indexOf(key, at + 1)) {
    matches.push({ start: offsets[at], end: offsets[at + key.length - 1] + 1 })
  }
  return matches
}
function contextLength(a: string, b: string) {
  let n = 0
  for (; n < Math.min(a.length, b.length) && a[n] === b[n]; n++) {}
  return n
}
const reverse = (s: string) => compact(s).split('').reverse().join('')
export function relocate<T extends Passage>(r: T, text: string): T | null {
  if (!r.text || text.slice(r.start, r.end) === r.text) return r
  const candidates = occurrences(r.text, text)
  if (!candidates.length) return null
  if (candidates.length > 1 && !r.prefix && !r.suffix) return null
  const scored = candidates.map((c) => ({
    ...c,
    score:
      contextLength(reverse(r.prefix ?? ''), reverse(text.slice(Math.max(0, c.start - 72), c.start))) +
      contextLength(compact(r.suffix ?? ''), compact(text.slice(c.end, c.end + 72))),
  }))
  scored.sort((a, b) => b.score - a.score)
  if (scored.length > 1 && (scored[0].score === scored[1].score || scored[0].score < 2)) return null
  const { start, end } = scored[0]
  return anchor({ ...r, start, end, text: text.slice(start, end) }, text)
}
export type QuoteCheck = {
  quote: string
  status: 'match' | 'mismatch' | 'absent' | 'image'
  source?: number
  ref?: Passage
  // UTF-16 positions in this answer, not in the book. A shared [1] may occur many times.
  at: number[]
}
export function quoteChecks(answer: string, refs: Passage[]): QuoteCheck[] {
  const source = answer.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60]*\x60/g, (m) =>
    '\uFFFC'.repeat(m.length),
  )
  const checks = new Map<string, QuoteCheck>()
  for (const m of source.matchAll(
    /“([^”]{6,640})”|「([^」]{6,640})」|『([^』]{6,640})』|"([^"\n]{8,640})"/gu,
  )) {
    const quote = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim().replace(/\*\*([^*]+)\*\*/g, '$1')
    if (compact(quote).length < 6 || quote.includes('\uFFFC')) continue
    const end = m.index! + m[0].length
    const suffix = source.slice(end, end + 80).match(/^[，。、：,.:\s*]*((?:\[\d+\]\s*)+)/)?.[0] ?? ''
    const markers = [...suffix.matchAll(/\[(\d+)\]/g)]
    const cited = markers.map((x) => +x[1])
    const at = markers.map((x) => end + x.index!)
    const key = JSON.stringify([quote, cited])
    const previous = checks.get(key)
    if (previous) {
      previous.at.push(...at)
      continue
    }
    if (checks.size >= 24) break
    const indexes = [...new Set([...cited, ...refs.map((_, i) => i + 1)])]
    let result: QuoteCheck = { quote, status: 'absent', at }
    for (const n of indexes) {
      const r = refs[n - 1]
      if (!r) continue
      const matched = occurrences(quote, r.text)[0]
      if (!matched) continue
      const ref: Passage = {
        ...r,
        text: r.text.slice(matched.start, matched.end),
        start: r.start + matched.start,
        end: r.start + matched.end,
        prefix: undefined,
        suffix: undefined,
      }
      result = {
        quote,
        status: cited.length && !cited.includes(n) ? 'mismatch' : 'match',
        source: n,
        ref,
        at,
      }
      break
    }
    // The only image sent with this question is available for manual review.
    // Never declare a visual match, or use it to conceal an unrelated text mismatch.
    if (result.status === 'absent') {
      const n = (cited.length ? cited : refs.length === 1 ? [1] : []).find((n) => refs[n - 1]?.image)
      if (n) result = { quote, status: 'image', source: n, ref: refs[n - 1], at }
    }
    checks.set(key, result)
  }
  return [...checks.values()]
}

export function verifiedPassages(n: number, checks: QuoteCheck[]): Passage[] {
  const hits = new Map<string, Passage>()
  for (const c of checks)
    if (c.status === 'match' && c.source === n && c.ref) hits.set(c.ref.start + '-' + c.ref.end, c.ref)
  return [...hits.values()]
}

export function citedPassage(
  n: number,
  refs: Passage[],
  checks: QuoteCheck[],
  at?: number,
): Passage | undefined {
  if (at !== undefined) {
    const adjacent = checks.find((c) => c.at.includes(at))
    if (adjacent) return adjacent.status === 'match' && adjacent.source === n ? adjacent.ref : refs[n - 1]
  }
  const hits = verifiedPassages(n, checks)
  if (at !== undefined && hits.length !== 1) return refs[n - 1]
  return hits[0] ?? refs[n - 1]
}
