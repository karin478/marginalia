import { chapterPromptLimit, uid, type AgentChoice } from './types'
export type XY = { x: number; y: number }
export type MaterialInput = { title: string; text: string; url?: string }
export type Material = MaterialInput & { id: string }
export type Origin = { at?: string; snapshot?: boolean; quote?: string; source?: string; offset?: number }
export type Reference = { space: string; node: string; name: string; text: string; trimmed?: boolean }
export type BranchDraft = { origin: Origin; draft: string; refs: Reference[] }
export type StudyTurn = AgentChoice & {
  id: string
  focus?: Origin
  question: string
  answer: string
  created: number
  actualModel?: string
  state: 'pending' | 'done' | 'error'
  error?: string
  refs: Reference[]
  material?: string
  trimmed?: boolean
}
export type Topic = {
  id: string
  parent?: string
  origin?: Origin
  name: string
  turns: StudyTurn[]
  forkDrafts?: BranchDraft[]
  draft: string
  refs: Reference[]
  done: boolean
  unread?: boolean
  fold: boolean
  insight: string
  material?: string
  // The knowledge map concept this question set out to understand.
  concept?: string
  xy?: XY
  position?: number
}
export type Relation = { id: string; from: string; space: string; to: string; label: string }
export type Annotation = XY & { id: string; body: string }
export type Space = {
  id: string
  rev: number
  modified: number
  active: string
  nodes: Topic[]
  materials: Material[]
  links: Relation[]
  cards: Annotation[]
  view: 'map'
  free: boolean
  archived?: boolean
}
export type LearningStart = {
  material?: MaterialInput
  space?: string
  node?: string
  initialQuestion?: string
  concept?: string
}
export const topicTitle = (q: string) =>
  Array.from(
    q
      .replace(/^#+\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[？?。]$/, ''),
  )
    .slice(0, 42)
    .join('') || '新问题'
export const nameLimit = 400
export const blankName = '新卡片'
const freshTopic = (name: string): Topic => ({
  id: uid(),
  name: topicTitle(name),
  turns: [],
  draft: '',
  refs: [],
  done: false,
  fold: false,
  insight: '',
})
export function newSpace(name: string): Space {
  const root = freshTopic(name)
  return {
    id: uid(),
    active: root.id,
    nodes: [root],
    rev: 0,
    modified: Date.now(),
    materials: [],
    links: [],
    cards: [],
    view: 'map',
    free: false,
  }
}
// A canvas connection is only a visual relation. Only child() sets an origin.
export function addRoot(s: Space, question: string, xy: XY) {
  const title = question.trim()
  if (!title || title.length > 23000) throw Error('请填写独立问题，最多 23,000 字。')
  if (![xy.x, xy.y].every((v) => Number.isFinite(v) && Math.abs(v) <= 10000000))
    throw Error('请在画布内选择位置。')
  const root = freshTopic(title)
  root.xy = { ...xy }
  root.draft = title
  s.nodes.push(root)
  s.active = root.id
  return root
}
export const byID = (s: Space, id: string) => s.nodes.find((n) => n.id === id)
export function here(s: Space) {
  return byID(s, s.active)!
}
export function ancestry(s: Space, id: string) {
  const index = new Map(s.nodes.map((n) => [n.id, n]))
  const chain: Topic[] = []
  let next: string | undefined = id
  while (next) {
    const n = index.get(next)
    if (!n || chain.length >= s.nodes.length) throw Error('问题路径无效')
    chain.push(n)
    next = n.parent
  }
  return chain.reverse()
}
export function pointTo(s: Space, id: string) {
  const path = ancestry(s, id)
  if (!path.length) throw Error('找不到这个问题')
  path.slice(0, -1).forEach((n) => (n.fold = false))
  s.active = id
}
export function branches(s: Space) {
  const tree = new Map<string, Topic[]>()
  for (const n of s.nodes) {
    if (!n.parent) continue
    if (!tree.has(n.parent)) tree.set(n.parent, [])
    tree.get(n.parent)!.push(n)
  }
  return tree
}
export function visibleTree(s: Space, root?: Topic, all = false) {
  const tree = branches(s)
  const roots = root ? [root] : s.nodes.filter((node) => !node.parent)
  const stack = roots.map((node) => ({ node, depth: 0 })).reverse()
  const result: typeof stack = []
  while (stack.length) {
    const item = stack.pop()!
    result.push(item)
    if (item.node.fold && !all) continue
    const kids = tree.get(item.node.id) ?? []
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth: item.depth + 1 })
  }
  return result
}
export function addMaterial(s: Space, n: Topic, m: MaterialInput) {
  if (!m.text.trim() || m.text.length > 2000000) throw Error('请选择有文字且不超过 200 万字的材料。')
  let stored = s.materials.find((t) => t.title === m.title && t.text === m.text && t.url === m.url)
  if (!stored) {
    stored = { ...m, title: m.title.trim().slice(0, 400) || '参考材料', id: uid() }
    s.materials.push(stored)
  }
  n.material = stored.id
  return stored
}
export function lastOrigin(n: Topic): Origin {
  return { at: n.turns.findLast((t) => t.state === 'done')?.id }
}
// Drafts are keyed by the exact selection, without changing the tree or the
// topic's ordinary composer. Returning to a topic never arms a branch.
export const anchorKey = (o: Origin) => JSON.stringify([o.at, o.source, !!o.snapshot, o.offset, o.quote])
export function branchInput(n: Topic, origin: Origin): BranchDraft {
  const key = anchorKey(origin)
  return (
    n.forkDrafts?.find((d) => anchorKey(d.origin) === key) ?? { origin: { ...origin }, draft: '', refs: [] }
  )
}
export function discardBranch(n: Topic, input: BranchDraft) {
  if (!n.forkDrafts) return
  const i = n.forkDrafts.indexOf(input)
  if (i >= 0) n.forkDrafts.splice(i, 1)
  if (!n.forkDrafts.length) delete n.forkDrafts
}
export function rememberBranch(n: Topic, input: BranchDraft) {
  if (!input.draft.trim() && !input.refs.length) return discardBranch(n, input)
  const list = (n.forkDrafts ??= [])
  if (list.includes(input)) return
  const key = anchorKey(input.origin)
  const i = list.findIndex((d) => anchorKey(d.origin) === key)
  if (i < 0) list.push(input)
  else list[i] = input
}
function through(n: Topic, origin?: Origin) {
  if (!origin) return n.turns
  if (!origin.at) return []
  const i = n.turns.findIndex((t) => t.id === origin.at && t.state === 'done')
  if (i < 0) throw Error('原回答不可用，请重新选择分叉位置。')
  return n.turns.slice(0, i + 1)
}
export function forkMaterial(parent: Topic, origin: Origin) {
  const end = through(parent, origin).at(-1)
  if (origin.source) return origin.source
  if (origin.snapshot) return end?.material
  if (end && end.id !== lastOrigin(parent).at) return end.material
  return parent.material
}
// Only an explicit user submission of the branch composer calls this operation.
// Replies, generated Markdown, machine-readable lists and ordinary sends never invoke it.
export function child(s: Space, id: string, origin: Origin, question: string) {
  if (!question.trim() || question.length > 23000) throw Error('请先选择上级问题并填写首问。')
  return attach(s, id, origin, question)
}
// The reader names the card on the map and asks in its own conversation.
export const blankCard = (s: Space, id: string, origin: Origin) => attach(s, id, origin, blankName)
function attach(s: Space, id: string, origin: Origin, name: string) {
  const parent = byID(s, id)
  if (!parent) throw Error('请先选择上级问题。')
  const n = freshTopic(name)
  n.parent = parent.id
  n.origin = { ...origin }
  n.material = forkMaterial(parent, origin)
  s.nodes.push(n)
  pointTo(s, n.id)
  return n
}
// Nothing but a title: no question, draft, note, branch or connection to lose.
export function untouched(spaces: Space[], s: Space, n: Topic) {
  return (
    !!n.parent &&
    !n.done &&
    !n.turns.length &&
    !n.draft.trim() &&
    !n.refs.length &&
    !n.forkDrafts?.length &&
    !n.insight.trim() &&
    !s.nodes.some((k) => k.parent === n.id) &&
    !spaces.some((owner) =>
      owner.links.some((l) => (owner === s && l.from === n.id) || (l.space === s.id && l.to === n.id)),
    )
  )
}
export function removeCard(spaces: Space[], s: Space, n: Topic) {
  if (!untouched(spaces, s, n)) throw Error('这张卡片已有内容，没有删除。')
  if (s.active === n.id) pointTo(s, n.parent!)
  s.nodes = s.nodes.filter((k) => k !== n)
}
export function addTurn(
  n: Topic,
  question: string,
  choice: AgentChoice,
  draft?: BranchDraft,
  focus?: Origin,
): StudyTurn {
  const turn: StudyTurn = {
    id: uid(),
    created: Date.now(),
    question,
    ...(focus?.quote ? { focus: { ...focus } } : {}),
    answer: '',
    state: 'pending',
    refs: (draft ?? n).refs,
    material: n.material,
    ...choice,
  }
  n.turns.push(turn)
  if (draft) discardBranch(n, draft)
  else {
    n.refs = []
    n.draft = ''
  }
  return turn
}
export function history(s: Space, n: Topic, from?: Origin) {
  const chain = ancestry(s, n.id)
  return chain.map((node, i) => {
    const origin = chain[i + 1]?.origin || from
    return { node, origin, turns: through(node, origin).filter((t) => t.state === 'done') }
  })
}
function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text
  const head = Math.floor(limit * 0.68)
  return text.slice(0, head) + '\n…（节选）…\n' + text.slice(-(limit - head - 16))
}
export function requestFor(
  s: Space,
  n: Topic,
  question: string,
  from?: Origin,
  visibleRefs?: Reference[],
  selection?: Origin,
) {
  const material = s.materials.find((m) => m.id === (from ? forkMaterial(n, from) : n.material))
  const path = history(s, n, from)
  // The branch's quote remains in the path. Only the current selection needs
  // to be reserved verbatim alongside the question when following up.
  const selected = !from && selection?.quote
  const focus = from?.quote || (!from && !selected ? n.origin?.quote : undefined)
  // A title the reader wrote is part of the first question. One made from the
  // question itself would only repeat it, and later turns carry it as history.
  const title =
    !from && !path.at(-1)!.turns.length && n.name !== blankName && n.name !== topicTitle(question)
      ? '\n当前卡片\n' + n.name
      : ''
  const tail =
    (selected ? '\n本轮选文\n' + selected : focus ? '\n分叉选文\n' + focus : '') +
    title +
    '\n本轮问题\n' +
    question
  if (tail.length > 40000) throw Error('选文与问题太长，请缩短后再发送。')
  const references = visibleRefs ?? (from ? branchInput(n, from).refs : n.refs)
  let trimmed = references.some((ref) => ref.trimmed)
  const data = path.flatMap(({ node, origin, turns }) => {
    const parts = turns.map(
      (t) =>
        '「' +
        node.name +
        '」\n' +
        (t.focus?.quote ? '当时选文：' + t.focus.quote + '\n' : '') +
        '读者：' +
        t.question +
        '\n回答：' +
        t.answer,
    )
    if (origin?.quote && origin.quote !== focus) parts.push('从「' + node.name + '」选中：' + origin.quote)
    return parts
  })
  const refs = references.map((r) => '「' + r.name + '」\n' + r.text).join('\n\n')
  const src = material ? '「' + material.title + '」\n' + material.text : ''
  const budget = chapterPromptLimit - tail.length - 256
  const historySize = data.reduce((count, r) => count + r.length + 2, 0)
  const materialHeading = src ? '\n参考材料\n' : ''
  const referencesHeading = refs ? '\n本轮主动引用\n' : ''
  // Reserve only the history we have. If either input fits in its half,
  // return the unused space to the other before excerpting it.
  const historyAllowance = Math.min(50000, Math.floor(budget * 0.4))
  const reserved = Math.min(historySize, historyAllowance)
  const available = budget - reserved - materialHeading.length - referencesHeading.length
  const share = (str: string, other: string, stable = false) => {
    const cap = available - Math.min(other.length, Math.ceil(available / 2))
    // Only for an already oversized standalone material, leave room for
    // subsequent turns up front. Never trim a text that actually fits.
    const stableCap = Math.floor((budget - historyAllowance - materialHeading.length) / 2048) * 2048
    const result = excerpt(str, stable && str.length > cap ? Math.min(cap, stableCap) : cap)
    if (result !== str) trimmed = true
    return result
  }
  const onlyMaterial = !selection && !references.length
  const included = share(src, refs, onlyMaterial)
  const inputs = materialHeading + included + referencesHeading + share(refs, src)
  let left = budget - inputs.length
  const first = data.shift() || ''
  const rest = historySize - first.length - 2
  const start = excerpt(first, Math.min(left, Math.max(left - rest - 2, 5000, Math.floor(left * 0.25))))
  if (first !== start) trimmed = true
  left -= start.length + 2
  const recent: string[] = []
  let omitted = false
  for (let i = data.length - 1; i >= 0; i--) {
    const item = data[i]
    if (item.length + 2 > left) {
      if (left > 120) recent.push(excerpt(item, left - 2))
      trimmed = true
      omitted = true
      break
    }
    recent.push(item)
    left -= item.length + 2
  }
  const messages = [start, omitted ? '…（中间记录有节选）…' : '', ...recent.reverse()]
    .filter(Boolean)
    .join('\n\n')
  const context = inputs + (messages ? '\n沿途对谈\n' + messages : '')
  // Only the reader's words are sent. The headings just keep the parts apart.
  const bare = !context && !selected && !focus && !title
  const prompt = bare ? question : (context + tail).slice(1)
  if (prompt.length > chapterPromptLimit) throw Error('内容超过发送长度，请缩小材料范围。')
  const materialExcerpt =
    onlyMaterial && included !== src && first === start && !omitted ? included : undefined
  return { prompt, trimmed, path, material, materialExcerpt }
}
export const learningUrl = (space: string, node: string) => 'yebian://learn/' + space + '/' + node
const learningLink =
  /^yebian:\/\/learn\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/
export function parseLearningUrl(url: string) {
  const m = typeof url === 'string' && url.length === 88 && learningLink.exec(url)
  return m ? { space: m[1], node: m[2] } : null
}
