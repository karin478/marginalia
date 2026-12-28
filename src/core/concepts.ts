import { learningUrl, type Topic } from './learning'

// One concept of the knowledge map, as `kmap query next` ranks it. The rules
// about what comes next live in that tool. Here we only explain and link them.
export type ConceptStep = {
  id: string
  label: string
  status: string
  summary: string
  unlocks: number
  studied: string | null
  missing: string[]
  left: number
  talks: string[]
}
export type ConceptGoal = {
  goal: string
  ready: ConceptStep[]
  waiting: ConceptStep[]
  done: ConceptStep[]
}
export type ConceptMap = { incomplete: boolean; goals: ConceptGoal[] }
export const conceptLimit = 200

export const isKnown = (step: ConceptStep) => step.status === 'learned' || step.status === 'known'
export function reason(step: ConceptStep) {
  if (isKnown(step)) return '会了'
  if (step.missing.length) return '先学 ' + step.missing.join('、')
  if (step.left) return '下面还有 ' + step.left + ' 个没学完'
  if (step.status === 'learning') return '学过，还没说会了'
  return step.unlocks ? '学完能解锁 ' + step.unlocks + ' 个' : '前置都会了'
}
export function firstQuestion(step: ConceptStep, goal: string) {
  return step.status === 'learning'
    ? '我学过「' + step.label + '」，但还没完全弄懂。先用两三句话帮我回顾，再问我一个问题检验一下。'
    : '用大白话给我讲讲「' + step.label + '」：它是什么，为什么重要，对「' + goal + '」有什么帮助？'
}
const all = (g: ConceptGoal) => [...g.ready, ...g.waiting, ...g.done]
// Opened from the map, or already recorded there as a conversation about it.
export function conceptsOf(map: ConceptMap | undefined, space: string, topic: Topic) {
  const url = learningUrl(space, topic.id)
  const found = new Map<string, ConceptStep>()
  for (const step of map?.goals.flatMap(all) ?? [])
    if (!found.has(step.id) && (step.id === topic.concept || step.talks.includes(url)))
      found.set(step.id, step)
  return [...found.values()]
}
export function opened(before: ConceptMap | undefined, after: ConceptMap) {
  if (!before) return []
  const ready = new Set(before.goals.flatMap((g) => g.ready.map((s) => s.id)))
  return [...new Set(after.goals.flatMap((g) => g.ready.filter((s) => !ready.has(s.id)).map((s) => s.label)))]
}
