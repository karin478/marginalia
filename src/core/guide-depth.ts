import type { GuideDepth, GuideOutline, GuidePlan } from './guide'

type Section = { topic: string; round: string }
const label = (s: string) => (s.length <= 180 ? s : s.slice(0, 177).replace(/[\uD800-\uDBFF]$/, '') + '…')
function join(a: string, b: string) {
  if (a === b) return label(a)
  const side = (s: string) => (s.length > 82 ? s.slice(0, 81).replace(/[\uD800-\uDBFF]$/, '') + '…' : s)
  return side(a) + ' · ' + side(b)
}
// Keep neighboring sections together within their actual source part. Never
// let reslicing after a depth change feed an outline to a different passage.
function coalesce(topics: GuideOutline[], depth: 5 | 10) {
  const parts = new Map<number, Section[]>()
  for (const topic of topics) {
    const key = topic.part ?? 0
    const lines = parts.get(key) ?? []
    for (const round of topic.rounds) lines.push({ topic: topic.title, round })
    parts.set(key, lines)
  }
  const titles: string[][] = []
  const next: GuideOutline[] = []
  for (const [part, lines] of parts) {
    const count = Math.ceil((lines.length * depth) / 20)
    let start = 0
    for (let n = 1; n <= count; n++) {
      const target = Math.max(start + 1, Math.round((n * lines.length) / count))
      let end = target
      if (n < count && lines[target - 1].topic === lines[target].topic) {
        for (const boundary of [target - 1, target + 1]) {
          if (boundary <= start || boundary > lines.length - count + n) continue
          if (lines[boundary - 1].topic !== lines[boundary].topic) {
            end = boundary
            break
          }
        }
      }
      const batch = lines.slice(start, end)
      const left = batch[0],
        right = batch[batch.length - 1]
      const topic = join(left.topic, right.topic)
      const heading = left === right ? left.round : join(left.round, right.round)
      const prev = next.at(-1)
      if (prev && prev.part === part && prev.title === topic) prev.rounds.push(heading)
      else next.push({ part, title: topic, rounds: [heading] })
      titles.push(batch.map((x) => x.round))
      start = end
    }
  }
  return { topics: next, titles }
}
export function guideTopicsAtDepth(plan: GuidePlan, depth: GuideDepth): GuideOutline[] {
  const source = plan.fullTopics ?? plan.topics
  if (depth === 20) return source
  return coalesce(source, depth).topics
}
export function setGuideDepth(plan: GuidePlan, depth: GuideDepth) {
  const source = plan.fullTopics ?? plan.topics
  plan.topics = guideTopicsAtDepth(plan, depth)
  plan.depth = depth
  if (depth !== 20) plan.fullTopics = source
  else delete plan.fullTopics
}
export function guideCoverage(plan: GuidePlan, offset: number, count: number): string[][] | undefined {
  if (!plan.fullTopics || !plan.depth || plan.depth === 20) return
  return coalesce(plan.fullTopics, plan.depth).titles.slice(offset, offset + count)
}

export { expandGuide } from './guide-expansion'
