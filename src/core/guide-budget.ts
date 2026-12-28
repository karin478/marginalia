import type { GuideChapter } from './guide'

// Largest remainders keep the sum exact when a weight changes or a chapter is skipped.
export function distribute(scores: number[], total: number) {
  const size = scores.reduce((s, n) => s + n, 0)
  if (!size || !Number.isSafeInteger(total) || total < 1) return scores.map(() => 0)
  const exact = scores.map((s) => (s * total) / size)
  const amounts = exact.map(Math.floor)
  const left = total - amounts.reduce((s, n) => s + n, 0)
  const order = exact.map((x, i) => ({ i, f: x - amounts[i] })).sort((a, b) => b.f - a.f)
  for (const item of order.slice(0, left)) amounts[item.i]++
  // A positive but short chapter must not silently turn into an explicit skip.
  const included = order.filter(({ i }) => scores[i] > 0)
  if (total >= included.length) {
    const empty = included.filter(({ i }) => !amounts[i])
    let needed = empty.length
    for (const { i } of empty) amounts[i] = 1
    if (needed) {
      for (const { i } of included.sort((a, b) => amounts[b.i] - amounts[a.i])) {
        const take = Math.min(needed, amounts[i] - 1)
        amounts[i] -= take
        needed -= take
        if (!needed) break
      }
    }
  }
  return amounts
}

export function allocateBudgets(chapters: GuideChapter[], total: number) {
  return distribute(
    chapters.map(({ source, plan }) => source.chars * (plan?.weight ?? 3)),
    Math.round(total),
  )
}
