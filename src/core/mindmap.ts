// Markmind's rich format stores ALL nodes in a single list nested in mindData.
// A syntactically valid single-level list can be treated as an empty map by the plugin.
export type MindNode = {
  id: string
  pid?: string
  text: string
  isRoot?: boolean
  main?: boolean
  isExpand: boolean
  x: number
  y: number
  stroke: string
  style: Record<string, unknown>
  layout: null | { layoutName: string; direct: string }
  [key: string]: unknown
}
export type MindMap = { mindData: [MindNode[]]; [key: string]: unknown }
const colors = ['#3b9985', '#5e89c6', '#d88d51', '#9d79bd', '#cd6674', '#67a9b5', '#799b4b']
export function newMap(title: string): MindMap {
  return {
    theme: '',
    mindData: [
      [
        {
          id: 'n00',
          text: title,
          isRoot: true,
          main: true,
          x: 4000,
          y: 4000,
          isExpand: true,
          layout: { layoutName: 'mindmap2', direct: 'right' },
          stroke: '',
          style: {},
        },
      ],
    ],
    induceData: [],
    wireFrameData: [],
    relateLinkData: [],
    calloutData: [],
    opt: { background: 'transparent', fontFamily: '', fontSize: 16 },
    scrollLeft: 3482,
    scrollTop: 3476,
    transformOrigin: [5354, 4120],
  }
}
export function verifyMap(candidate: unknown): asserts candidate is MindMap {
  const groups = (candidate as MindMap)?.mindData
  const invalid = () => Error('思维导图结构不完整，已保留原文件。')
  if (
    !Array.isArray(groups) ||
    groups.length !== 1 ||
    !Array.isArray(groups[0]) ||
    !groups[0].length ||
    groups[0].length > 3000
  )
    throw invalid()
  const nodes = groups[0]
  const ids = new Map<string, MindNode>()
  for (const n of nodes) {
    if (
      !n ||
      typeof n.id !== 'string' ||
      !n.id ||
      ids.has(n.id) ||
      typeof n.text !== 'string' ||
      n.text.length > 10000 ||
      !Number.isFinite(n.x) ||
      !Number.isFinite(n.y)
    )
      throw invalid()
    ids.set(n.id, n)
  }
  const roots = nodes.filter((n) => n.isRoot === true)
  if (
    roots.length !== 1 ||
    !roots[0].main ||
    !roots[0].layout ||
    roots[0].pid ||
    !roots[0].text.trim() ||
    /[\r\n]/.test(roots[0].text)
  )
    throw invalid()
  for (const n of nodes) {
    const chain = new Set()
    let node = n
    while (node !== roots[0]) {
      if (chain.has(node.id) || chain.size > 64) throw invalid()
      chain.add(node.id)
      const next = node.pid && ids.get(node.pid)
      if (!next) throw invalid()
      node = next
    }
  }
}
export function readMap(body: string): MindMap {
  if (body.length > 4_000_000) throw Error('思维导图过大。')
  const match =
    /^---\n\s*mindmap-plugin:\s*rich\s*\n---\n\s*# ([^\n]+)\n\s*\x60\x60\x60[ \t]*json[ \t]*\n([\s\S]+?)\n\x60\x60\x60\s*$/.exec(
      body.replace(/\r\n/g, '\n'),
    )
  if (!match) throw Error('请选择 Markmind rich 格式，已保留原文件。')
  const map: unknown = JSON.parse(match[2])
  verifyMap(map)
  return map
}
export function writeMap(map: MindMap) {
  verifyMap(map)
  const title = map.mindData[0].find((n) => n.isRoot)!.text
  return (
    '---\n\nmindmap-plugin: rich\n\n---\n# ' +
    title +
    '\n\n\x60\x60\x60 json\n' +
    JSON.stringify(map) +
    '\n\x60\x60\x60\n'
  )
}
export const mapDirections = ['right', 'both', 'left', 'down', 'outline'] as const
export type Direction = (typeof mapDirections)[number]
export function mapDirection(map: MindMap): Direction {
  if (mapDirections.includes(map.yebianLayout as Direction)) return map.yebianLayout as Direction
  return map.mindData[0].find((n) => n.isRoot)?.layout?.direct === 'left' ? 'left' : 'right'
}
function offset(node: MindNode) {
  const value = node.yebianOffset
  return Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6)
    ? (value as [number, number])
    : [0, 0]
}
export type Placed = { item: MindNode; left: number; top: number; count: number }
export function layoutMap(map: MindMap, expanded = false, stack = false) {
  const source = map.mindData[0],
    root = source.find((n) => n.isRoot)!
  const direction = stack ? 'outline' : mapDirection(map)
  const children = new Map<string, MindNode[]>()
  for (const node of source)
    if (node.pid) {
      if (!children.has(node.pid)) children.set(node.pid, [])
      children.get(node.pid)!.push(node)
    }
  const visible = (n: MindNode) => (expanded || n.isExpand !== false ? (children.get(n.id) ?? []) : [])
  const all = visible(root)
  const nodes: Placed[] = [{ item: root, left: -71, top: -24, count: children.get(root.id)?.length ?? 0 }]
  // The root stays at (0,0). Reflowing one side never shifts the other side or the viewport.
  const side = (list: MindNode[], sign: number) => {
    const start = nodes.length
    let row = 0
    const place = (n: MindNode, depth: number, dx: number, dy: number) => {
      const [x, y] = offset(n)
      dx += x
      dy += y
      const kids = visible(n)
      const before = row
      const point = { item: n, left: dx - 71, top: dy - 24, count: children.get(n.id)?.length ?? 0 }
      nodes.push(point)
      if (!kids.length || direction === 'outline') row++
      for (const kid of kids) place(kid, depth + 1, dx, dy)
      const middle = (before + row - 1) / 2
      if (direction === 'outline') {
        point.left += depth * 57
        point.top += (before + 1) * 72
      } else if (direction === 'down') {
        point.left += middle * 168
        point.top += depth * 102
      } else {
        point.left += sign * depth * 190
        point.top += middle * 78
      }
    }
    for (const n of list) place(n, 1, 0, 0)
    for (let i = start; i < nodes.length; i++) {
      if (direction === 'down') nodes[i].left -= (row - 1) * 84
      else if (direction !== 'outline') nodes[i].top -= (row - 1) * 39
    }
  }
  if (direction === 'both') {
    side(
      all.filter((_, i) => !(i % 2)),
      1,
    )
    side(
      all.filter((_, i) => i % 2 === 1),
      -1,
    )
  } else side(all, direction === 'left' ? -1 : 1)
  const xs = nodes.map((n) => n.left),
    ys = nodes.map((n) => n.top)
  const left = Math.min(...xs) - 24,
    top = Math.min(...ys) - 22
  return {
    nodes,
    left,
    top,
    width: Math.max(...xs) + 142 + 24 - left,
    height: Math.max(...ys) + 48 + 22 - top,
    direction,
  }
}
function arrange(before: MindMap, nodes: MindNode[]): MindMap {
  const data: MindMap = { ...before, mindData: [nodes] }
  verifyMap(data)
  const placed = layoutMap(data, true).nodes
  const positions = new Map(placed.map((n) => [n.item.id, n]))
  const center = placed[0]
  return {
    ...data,
    mindData: [
      nodes.map((n) => {
        const pt = positions.get(n.id)!
        return { ...n, x: 4000 + Math.round((pt.left - center.left) * 1.37), y: 4000 + pt.top - center.top }
      }),
    ],
  }
}
export function branch(map: MindMap, parent: string, text = '新分支') {
  const nodes = map.mindData[0],
    p = nodes.find((n) => n.id === parent)
  if (!p) throw Error('请选择父节点。')
  if (nodes.length >= 3000) throw Error('节点过多，请另建一张思维导图。')
  const ids = new Set(nodes.map((n) => n.id))
  let count = 1
  const key = () => 'n' + String(count).padStart(2, '0')
  while (ids.has(key())) count++
  const color = p.isRoot ? colors[nodes.filter((n) => n.pid === parent).length % colors.length] : p.stroke
  return arrange(map, [
    ...nodes.map((n) => (n.id === parent ? { ...n, isExpand: true } : n)),
    { id: key(), stroke: color, style: {}, x: 0, y: 0, layout: null, isExpand: true, pid: parent, text },
  ])
}
export function changeNode(
  map: MindMap,
  id: string,
  delta: Partial<Pick<MindNode, 'text' | 'isExpand'>>,
): MindMap {
  const changed: MindMap = {
    ...map,
    mindData: [map.mindData[0].map((n) => (n.id === id ? { ...n, ...delta } : n))],
  }
  verifyMap(changed)
  return changed
}
export function removeBranch(map: MindMap, id: string) {
  const nodes = map.mindData[0]
  if (nodes.find((n) => n.id === id)?.isRoot) throw Error('不能移除中心节点。')
  const removed = new Set([id])
  let size = 0
  while (size !== removed.size) {
    size = removed.size
    for (const n of nodes) if (n.pid && removed.has(n.pid)) removed.add(n.id)
  }
  return arrange(
    map,
    nodes.filter((n) => !removed.has(n.id)),
  )
}

function movable(map: MindMap, id: string) {
  const node = map.mindData[0].find((n) => n.id === id)
  if (!node || node.isRoot) throw Error('请选择中心节点以外的分支。')
  return node
}
function resetPosition(n: MindNode): MindNode {
  const copy = { ...n }
  delete copy.yebianOffset
  return copy
}
export function shiftBranch(map: MindMap, id: string, dx: number, dy: number): MindMap {
  const [x, y] = offset(movable(map, id))
  const pos = [x + dx, y + dy]
  if (pos.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6)) throw Error('拖动距离太远，请先整理布局。')
  return arrange(
    map,
    map.mindData[0].map((n) => (n.id === id ? { ...n, yebianOffset: pos } : n)),
  )
}
export function moveBranch(map: MindMap, id: string, parent: string): MindMap {
  movable(map, id)
  const nodes = map.mindData[0],
    index = new Map(nodes.map((n) => [n.id, n]))
  const p = index.get(parent)
  if (!p) throw Error('找不到目标节点。')
  for (
    let ancestor: MindNode | undefined = p;
    ancestor;
    ancestor = ancestor.pid ? index.get(ancestor.pid) : undefined
  ) {
    if (ancestor.id === id) throw Error('不能把分支移到自己或自己的下级。')
  }
  const next = nodes.map((n) =>
    n.id === id ? { ...resetPosition(n), pid: parent } : n.id === parent ? { ...n, isExpand: true } : n,
  )
  return arrange(map, next)
}
export function orderBranch(map: MindMap, id: string, delta: -1 | 1) {
  const n = movable(map, id)
  const nodes = [...map.mindData[0]]
  const from = nodes.indexOf(n)
  for (let to = from + delta; to >= 0 && to < nodes.length; to += delta) {
    if (nodes[to].pid !== n.pid) continue
    nodes[from] = nodes[to]
    nodes[to] = n
    return arrange(map, nodes)
  }
  return map
}
export function reflowMap(map: MindMap, direction: Direction) {
  return arrange(
    { ...map, yebianLayout: direction },
    map.mindData[0].map((n) => {
      const node = resetPosition(n)
      if (node.isRoot && node.layout && (direction === 'left' || direction === 'right'))
        node.layout = { ...node.layout, direct: direction }
      return node
    }),
  )
}
