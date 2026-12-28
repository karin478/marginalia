import type { GuideChapter } from './guide'
import { distribute } from './guide-budget'
import { guideChapterTitle } from './guide-source'

// A convenience filter only. Keep introductions like 导言/绪论 and narrative prologues in scope.
export function isGuidePreface(title: string) {
  const name = guideChapterTitle(title).replace(/\s+/gu, '')
  return /^(?:(?:内容|作者|图书|本书|编者|译者)?简介|(?:第?[零〇一二两三四五六七八九十百\d]+版|新版|原版|增订版|再版|初版|修订版|重印)?(?:作者|编者|译者|译本|原著|原书|推荐|中译本|中文版|自|代|原|译)?(?:序言?|前言|序文)(?:[一二三四五六七八九十\d]+)?|preface|foreword|abouttheauthor)(?:$|[（(【\[:：—·-])/iu.test(
    name,
  )
}

// A divider containing real text is still selectable. Do not spend a trial
// or the next chapter on the introduction that was saved with the divider.
function recommended({ source: { title } }: GuideChapter) {
  const name = guideChapterTitle(title)
  return (
    !isGuidePreface(title) &&
    !/^(?:目录|目次|出版说明|版权(?:页|信息|声明)?|封面|扉页|插图目录|献词|contents|table of contents|copyright(?: page)?|title page|cover)$/iu.test(
      name,
    ) &&
    !/ · 卷首导语$/u.test(title) &&
    !(/ · 导语$/u.test(title) && !/^(?:第.+[章回]|chapter\s)/iu.test(name))
  )
}

export function nextGuideChapter(chapters: GuideChapter[]) {
  const last = chapters.findLastIndex((c) => !!c.rounds)
  return last < 0 ? undefined : chapters.slice(last + 1).find(recommended)
}

export function guideTarget(
  chapters: GuideChapter[],
  selection?: string[],
  percent = 20,
  weights?: number[],
) {
  const scope = selection && new Set(selection)
  const pending = chapters.filter(
    (c, i) => !c.rounds && (!scope || scope.has(c.source.id)) && (weights?.[i] ?? c.plan?.weight) !== 0,
  )
  return Math.max(
    pending.length,
    Math.round((pending.reduce((n, c) => n + c.source.chars, 0) * percent) / 100),
  )
}

// The target applies only to the current unwritten batch. Never take space back from a finished chapter.
export function guideBatch(
  chapters: GuideChapter[],
  selection: string[] | undefined,
  weights: number[],
  target: number,
) {
  const scope = selection && new Set(selection)
  const scores = chapters.map((c, i) =>
    !c.rounds && (!scope || scope.has(c.source.id)) ? c.source.chars * weights[i] : 0,
  )
  return distribute(scores, target).map((n, i) => (chapters[i].rounds ? (chapters[i].plan?.budget ?? 0) : n))
}

// Only propose a starting point. The reader always controls the final selection.
export function firstGuideChapter(chapters: GuideChapter[]) {
  const substantive = chapters.filter(recommended)
  const first = substantive.find(({ source: { title } }) =>
    /^(?:第\s*(?:0*1|一|壹)\s*[章回]|chapter\s+(?:0*1|i|one)\b)/iu.test(guideChapterTitle(title)),
  )
  return (first ?? substantive[0] ?? chapters[0])?.source.id
}
function matchKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s/gu, '')
}
export function guideMatches(c: GuideChapter, term: string, includePlan = true) {
  const needle = matchKey(term)
  if (!needle || matchKey(c.source.title).includes(needle)) return true
  return !!(
    includePlan &&
    c.plan?.topics.some(
      (t) => matchKey(t.title).includes(needle) || t.rounds.some((x) => matchKey(x).includes(needle)),
    )
  )
}

// A chapter that the reader excluded from the pending budget can be filled
// in independently. Preserve other edits only when their inputs still agree.
export type PlanDraft = {
  key: string
  scope: string
  pending: (string | null)[]
  style: string
  target: string
  weights: number[]
  ratio?: number
}
export function keepPlanEdits(local: PlanDraft | undefined, saved: PlanDraft): PlanDraft | undefined {
  if (!local || local.scope !== saved.scope) return
  if (local.key === saved.key) return local
  if (local.pending.length !== saved.pending.length) return
  const filled: number[] = []
  for (const [i, row] of saved.pending.entries()) {
    if (local.pending[i] === row) continue
    if (row !== null || local.weights[i] !== 0) return
    filled.push(i)
  }
  if (!filled.length) return
  const weights = [...local.weights]
  for (const i of filled) weights[i] = saved.weights[i]
  return { ...local, key: saved.key, pending: saved.pending, weights }
}
