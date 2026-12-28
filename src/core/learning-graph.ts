import {
  byID,
  ancestry,
  visibleTree,
  branches,
  learningUrl,
  type Reference,
  type Space,
  type Topic,
  type XY,
} from './learning'
import { uid, providerName, clamp } from './types'
export type Placement = XY & { node: Topic; depth: number; family: number }
export const nodeW = 166,
  nodeH = 52
// Iterative postorder places parents midway between their outer children.
// Only the view reads manual coordinates. Neither tree order nor dialogue anchors change.
export function layoutTree(s: Space, free: boolean, root?: Topic, vertical = false, all = false) {
  const kids = branches(s)
  const items = visibleTree(s, root, all)
  const lanes = new Map<string, number>(),
    families = new Map<string, number>()
  let lane = 0,
    group = -1
  for (const { node, depth } of items) {
    if (depth === 0 && lane > 0) lane += 0.7
    if (depth === 1) {
      group++
      if (group > 0) lane += 0.22
    }
    families.set(node.id, depth === 0 ? -1 : group)
    if ((!all && node.fold) || !kids.has(node.id)) lanes.set(node.id, lane++)
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const n = items[i].node
    if (lanes.has(n.id)) continue
    const children = kids.get(n.id)!
    lanes.set(n.id, (lanes.get(children[0].id)! + lanes.get(children.at(-1)!.id)!) / 2)
  }
  return items.map(({ node, depth }): Placement => {
    const order = lanes.get(node.id)!
    const xy =
      free && node.xy
        ? node.xy
        : vertical
          ? { x: order * 199, y: depth * 112 }
          : { x: depth * 238, y: order * 78 }
    return { node, depth, family: families.get(node.id)!, ...xy }
  })
}
export function focusBranch(s: Space, root: string) {
  const n = byID(s, root)
  return new Set(n ? visibleTree(s, n, true).map((k) => k.node.id) : [])
}
export function related(spaces: Space[], s: Space, n: Topic) {
  const out: { owner: Space; space: Space; node: Topic; label: string; id: string }[] = []
  for (const owner of spaces)
    for (const edge of owner.links) {
      const from = owner === s && edge.from === n.id
      if (!from && (edge.space !== s.id || edge.to !== n.id)) continue
      const space = from ? spaces.find((x) => x.id === edge.space) : owner
      const node = space && byID(space, from ? edge.to : edge.from)
      if (space && node) out.push({ owner, space, node, label: edge.label, id: edge.id })
    }
  return out
}
export function relate(spaces: Space[], s: Space, n: Topic, to: Space, target: Topic, label: string) {
  if (s === to && n === target) throw Error('请选择另一个问题。')
  if (related(spaces, s, n).some((l) => l.space === to && l.node === target))
    throw Error('这两个问题已经关联。')
  s.links.push({
    id: uid(),
    from: n.id,
    space: to.id,
    to: target.id,
    label: label.trim().slice(0, 64) || '相关',
  })
}
export const rootTitle = (s: Space, n?: Topic) => (n ? ancestry(s, n.id)[0].name : s.nodes[0].name)
export function refOf(s: Space, n: Topic): Reference {
  const texts = n.turns
    .filter((t) => t.state === 'done')
    .map(
      (t) =>
        (t.focus?.quote ? '选文：' + t.focus.quote + '\n' : '') +
        '我问：' +
        t.question +
        '\n回答：' +
        t.answer,
    )
  if (n.insight.trim()) texts.push('我的笔记：' + n.insight)
  let text = texts.join('\n\n')
  if (!text) throw Error('「' + n.name + '」还没有完整回答或笔记。')
  const trimmed = text.length > 40000
  if (trimmed) text = text.slice(0, 6000) + '\n…（长对谈节选）…\n' + text.slice(-33500)
  return {
    space: s.id,
    node: n.id,
    trimmed,
    name: n.parent ? rootTitle(s, n) + ' / ' + n.name : n.name,
    text,
  }
}
export function summaryAsk(refs: Reference[]) {
  return (
    '根据主动引用的 ' +
    refs.length +
    ' 条对谈，提炼值得留下的学习笔记。请用简体中文，标明每个观点来自哪个问题，保留我的原话与 Agent 解释的区别。列出核心结论、共同点与分歧、尚未解决的问题，不要把推测写成事实。'
  )
}
const escaped = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/([\\[\]*_`])/g, '\\$1')
export function sessionMarkdown(s: Space, selected: Topic[], date = new Date(), spaces: Space[] = [s]) {
  const today = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
  const lines = [
    '---',
    'type: session',
    'topic: 学习记录',
    'created: ' + today,
    'updated: ' + today,
    'status: pending-distill',
    'tags: [页边, 学习对谈]',
    '---',
    '',
    '# ' + escaped(rootTitle(s, selected[0])),
    '',
    '以下是从页边选取的讨论记录，保留提问、回答和个人笔记。',
    '',
  ]
  for (const n of selected) {
    lines.push('## ' + escaped(n.name), '', '[回到页边对谈](' + learningUrl(s.id, n.id) + ')', '')
    if (n.parent) {
      const parent = byID(s, n.parent)!
      lines.push('从 [' + escaped(parent.name) + '](' + learningUrl(s.id, parent.id) + ') 分出。', '')
    }
    lines.push('进度　' + (n.done ? '已弄懂' : n.turns.length ? '探索中' : '待探索'), '')
    const link = (label: string, space: string, node: string) =>
      lines.push('关联　[' + escaped(label) + '](' + learningUrl(space, node) + ')', '')
    for (const l of s.links) if (l.from === n.id) link(l.label, l.space, l.to)
    for (const owner of spaces)
      for (const l of owner.links) if (l.space === s.id && l.to === n.id) link(l.label, owner.id, l.from)
    if (n.origin?.quote) lines.push('> ' + n.origin.quote.replaceAll('\n', '\n> '), '')
    const sources = new Set([
      n.material,
      n.origin?.source,
      ...n.turns.flatMap((t) => [t.material, t.focus?.source]),
    ])
    for (const m of s.materials.filter((m) => sources.has(m.id)))
      lines.push('材料　' + (m.url ? '[' + escaped(m.title) + '](' + m.url + ')' : escaped(m.title)), '')
    if (n.insight.trim()) lines.push('### 我的笔记', '', n.insight, '')
    for (const t of n.turns) {
      if (t.focus?.quote) lines.push('> ' + t.focus.quote.replaceAll('\n', '\n> '), '')
      lines.push('**我：**', '', t.question, '')
      for (const r of t.refs)
        lines.push('引用　[' + escaped(r.name) + '](' + learningUrl(r.space, r.node) + ')', '')
      if (t.state === 'done') lines.push('**' + providerName[t.provider] + '：**', '', t.answer, '')
      else lines.push('（本轮回答未完成）', '')
    }
  }
  return lines.join('\n')
}

// Freeze the layout before adding more branches, including currently hidden
// ones. Switching back to a manual canvas retains existing placements.
export function arrangeCanvas(s: Space, vertical: boolean, keep = false) {
  const items = layoutTree(s, keep, undefined, vertical, true)
  const placed = items.filter(({ node }) => keep && node.xy)
  const obstacles = placed.length > 0 || s.cards.length > 0
  for (const item of items) {
    if (keep && item.node.xy) continue
    const xy = obstacles ? freeSlot(s, item, placed) : { x: item.x, y: item.y }
    item.node.xy = xy
    if (obstacles) placed.push({ ...item, ...xy })
  }
}

// New free-canvas topics start beside the clicked parent. Existing positions and
// sticky notes are obstacles, never layout inputs that change the conversation.
export function placeBranch(s: Space, n: Topic) {
  if (!s.free || !n.parent || n.xy) return
  const items = layoutTree(s, true, undefined, false, true)
  const parent = items.find((p) => p.node.id === n.parent)
  if (!parent) return
  const x = parent.x > 9999600 ? parent.x - 238 : parent.x + 238
  n.xy = freeSlot(
    s,
    { x, y: parent.y },
    items.filter((p) => p.node !== n),
  )
}
export function rootPosition(s: Space, at: XY) {
  return freeSlot(s, at, layoutTree(s, true, undefined, false, true))
}
function freeSlot(s: Space, at: XY, items: Placement[]): XY {
  const x = clamp(at.x, -9999999, 9999999)
  const base = clamp(at.y, -9999999, 9999999)
  const blocks = [
    ...items.map(({ x, y }) => ({ x, y, w: nodeW, h: nodeH })),
    ...s.cards.map(({ x, y }) => ({ x, y, w: 192, h: 132 })),
  ]
  const blocked = new Set<number>()
  for (const b of blocks) {
    if (x + nodeW + 24 <= b.x || b.x + b.w + 24 <= x) continue
    const first = Math.floor((b.y - base - nodeH - 16) / 78)
    const last = Math.ceil((b.y - base + b.h + 16) / 78)
    for (let k = first + 1; k < last; k++) blocked.add(k)
  }
  for (let i = 0; i < blocked.size * 2 + 2; i++) {
    const row = Math.ceil(i / 2) * (i % 2 === 0 ? -1 : 1)
    const y = base + 78 * row
    if (!blocked.has(row) && Math.abs(y) < 10000000) return { x, y }
  }
  throw Error('这个位置附近没有空位，请换个位置。')
}
