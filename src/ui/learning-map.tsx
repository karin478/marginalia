import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import {
  Check,
  CircleDashed,
  CircleDot,
  CircleAlert,
  CirclePause,
  Crosshair,
  Focus,
  GripVertical,
  Link2,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  Network,
  Plus,
  Scan,
  StickyNote,
  UnfoldVertical,
  Waypoints,
  X,
  Workflow,
} from 'lucide-react'
import {
  ancestry,
  blankName,
  branches,
  nameLimit,
  untouched,
  type StudyTurn,
  type Topic,
  type XY,
} from '../core/learning'
import {
  arrangeCanvas,
  focusBranch,
  layoutTree,
  nodeH,
  nodeW,
  related,
  type Placement,
} from '../core/learning-graph'
import { clamp, uid } from '../core/types'
import { Icon } from './components'
import { useCanvasTools, linkShape, RootForm, LinkForm } from './learning-canvas'
import { learning, pending, status as topicStatus, type StudyControls } from './learning-state'

type Props = { c: StudyControls }
const family = (i: number) => 'var(--branch-' + (i < 0 ? 'root' : i % 6) + ')'
type Pose = XY & { zoom: number }
const cameras = new Map<string, Pose>()
const minZoom = 0.16,
  maxZoom = 2.2
const manual = (target: { x: number; y: number }) => ({
  x: clamp(target.x, -9999999, 9999999),
  y: clamp(target.y, -9999999, 9999999),
})
function track(a: XY, b: XY, vertical: boolean) {
  const x = a.x + nodeW / 2,
    y = a.y + nodeH / 2,
    r = b.x + nodeW / 2,
    t = b.y + nodeH / 2
  if (
    (vertical && Math.abs(t - y) > nodeH) ||
    (!vertical && Math.abs(r - x) < nodeW && Math.abs(t - y) > nodeH)
  ) {
    const sign = Math.sign(t - y)
    const mid = (y + t) / 2
    return (
      'M' +
      x +
      ',' +
      (y + (sign * nodeH) / 2) +
      ' C' +
      x +
      ',' +
      mid +
      ' ' +
      r +
      ',' +
      mid +
      ' ' +
      r +
      ',' +
      (t - (sign * nodeH) / 2)
    )
  }
  const sign = Math.sign(r - x)
  const mid = (x + r) / 2
  return (
    'M' +
    (x + (sign * nodeW) / 2) +
    ',' +
    y +
    ' C' +
    mid +
    ',' +
    y +
    ' ' +
    mid +
    ',' +
    t +
    ' ' +
    (r - (sign * nodeW) / 2) +
    ',' +
    t
  )
}
// Interrupted turns share the persisted error state with actual provider failures.
export function interruption(t?: StudyTurn) {
  if (t?.state !== 'error') return
  if (t.error === '已停止生成。') return '已停止'
  if (t.error === '上次回答被中断，问题已保留。') return '已中断'
  return '生成失败'
}
function status(node: Topic) {
  return (!node.done && !pending(node) && interruption(node.turns.at(-1))) || topicStatus(node)
}
export function Marker({ node }: { node: Topic }) {
  const label = status(node)
  const Glyph = node.done
    ? Check
    : pending(node)
      ? LoaderCircle
      : label === '生成失败'
        ? CircleAlert
        : label === '已停止' || label === '已中断'
          ? CirclePause
          : node.turns.length
            ? CircleDot
            : CircleDashed
  return (
    <i className={'learn-marker ' + (node.done ? 'checked' : pending(node) ? 'spinning' : '')} title={label}>
      <Glyph />
    </i>
  )
}
export function ProgressButton({ c, node }: { c: StudyControls; node: Topic }) {
  const hint = node.done ? '重新打开' : '标为弄懂'
  return (
    <button
      type="button"
      className="learn-state"
      aria-label={hint + ' ' + node.name}
      aria-pressed={node.done}
      title={pending(node) ? '回答中' : hint + ' · ' + node.name}
      disabled={!!pending(node)}
      onClick={() => c.toggleDone(node)}
    >
      <Marker node={node} />
      {!node.done && !pending(node) && <Check className="learn-tick" />}
    </button>
  )
}
export function FocusPane({ c, side }: { c: StudyControls; side: 'left' | 'right' }) {
  return (
    <Icon
      name={c.single ? '恢复分屏' : side === 'left' ? '放大左侧视图' : '专注对谈'}
      onClick={() => c.expand(c.single ? '' : side)}
    >
      {c.single ? <Minimize2 /> : <Maximize2 />}
    </Icon>
  )
}
function fold(c: StudyControls, node: Topic) {
  if (!node.fold && node !== c.n && focusBranch(c.s, node.id).has(c.n.id)) c.go(node)
  node.fold = !node.fold
  c.save()
}
function Progress({ c }: Props) {
  return (
    <span className="learn-progress">
      {c.s.nodes.filter((n) => n.done).length} / {c.s.nodes.length} 已弄懂
    </span>
  )
}
// Text typed into a card is kept as it is typed. Escape restores the old title.
function CardTitle({
  c,
  node,
  close,
  cancel,
}: {
  c: StudyControls
  node: Topic
  close: (entered: boolean) => void
  cancel: () => void
}) {
  const [before] = useState(node.name)
  const [text, set] = useState(before === blankName ? '' : before)
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    box.current?.focus({ preventScroll: true })
    box.current?.select()
  }, [])
  return (
    <textarea
      ref={box}
      className="learn-retitle"
      aria-label="问题标题"
      placeholder="输入卡片名称…"
      rows={1}
      maxLength={nameLimit}
      value={text}
      onChange={(e) => {
        const value = e.target.value.replace(/\s*\n\s*/g, ' ')
        set(value)
        node.name = value.trim() || before
        c.save(true)
      }}
      onBlur={() => {
        // Switching to another app is not the end of editing.
        if (document.hasFocus()) close(false)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          close(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (node.name !== before) {
            node.name = before
            c.save()
          }
          cancel()
        }
      }}
    />
  )
}

export function MindMap({ c }: Props) {
  const { s, n } = c
  const viewport = useRef<HTMLDivElement>(null)
  const [size, measure] = useState({ w: 0, h: 0 })
  const [layout, resetLayout] = useState(0)
  const [focus, setFocus] = useState<Topic>()
  const [editing, edit] = useState<{ node: Topic; fresh?: boolean }>()
  const [moving, move] = useState<{ set: (xy: XY) => void; start: XY; origin: XY; pan: boolean }>()
  const root = focus && focusBranch(s, focus.id).has(n.id) ? focus : undefined
  const roots = s.nodes.filter((t) => !t.parent)
  const vertical = !s.free && c.prefs.vertical
  const key = s.id + '-' + (root?.id ?? 'all') + '-' + (s.free ? 'free' : vertical ? 'vertical' : 'auto')
  const [cam, pose] = useState<Pose>(() => cameras.get(key) ?? { x: 0, y: 0, zoom: 1 })
  const activePath = new Set(ancestry(s, n.id).map((a) => a.id))
  const kids = branches(s)
  const points = layoutTree(s, s.free, root, vertical)
  const cards = s.free && !focus ? s.cards : []
  const lookup = new Map(points.map((p) => [p.node.id, p]))
  const active = lookup.get(n.id)
  const tools = useCanvasTools(c, viewport, cam, lookup)
  const change = (p: Pose) => {
    cameras.set(key, p)
    pose(p)
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => measure({ w: e.contentRect.width, h: e.contentRect.height }))
    observer.observe(viewport.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (focus && root !== focus) setFocus(undefined)
  }, [focus, root])
  function center(on: XY = active ?? points[0], zoom = cam.zoom) {
    return {
      x: (size.w - nodeW * zoom) / 2 - on.x * zoom,
      y: (size.h - nodeH * zoom) / 2 - on.y * zoom,
      zoom,
    }
  }
  function fit(full = false) {
    let x = Infinity,
      y = Infinity,
      x2 = -Infinity,
      y2 = -Infinity
    const include = (p: XY, w: number, h: number) => {
      x = Math.min(p.x, x)
      y = Math.min(p.y, y)
      x2 = Math.max(p.x + w, x2)
      y2 = Math.max(p.y + h, y2)
    }
    for (const p of points) include(p, nodeW, nodeH)
    for (const p of cards) include(p, 192, 132)
    const ideal = Math.min((size.w - 68) / (x2 - x), (size.h - 68) / (y2 - y))
    const zoom = clamp(ideal, full ? minZoom : 0.72, points.length === 1 ? 1 : 1.04)
    if (ideal < zoom - 0.01 && !full && active)
      return reveal({ x: 32 - x * zoom, y: (size.h - (y2 + y) * zoom) / 2, zoom }, active)
    return { x: (size.w - (x2 + x) * zoom) / 2, y: (size.h - (y2 + y) * zoom) / 2, zoom }
  }
  function reveal(p: Pose, a: Placement) {
    const left = a.x * p.zoom,
      top = a.y * p.zoom
    return {
      ...p,
      x: clamp(p.x, 24 - left, size.w - 30 - left - nodeW * p.zoom),
      y: clamp(p.y, 24 - top, size.h - 30 - top - nodeH * p.zoom),
    }
  }
  const last = useRef({ key: '', count: 0, w: 0, h: 0, node: '' })
  useLayoutEffect(() => {
    if (!size.w || !size.h || !active) return
    const old = last.current
    const previous = cameras.get(key)
    if (!previous || old.key !== key) {
      change(previous ? reveal(previous, active) : fit())
    } else if (!s.free && (points.length !== old.count || size.w !== old.w || size.h !== old.h)) {
      change(fit())
    } else if (old.node !== n.id || old.w !== size.w || old.h !== size.h) change(reveal(cam, active))
    last.current = { key, count: points.length, ...size, node: n.id }
  }, [size.w, size.h, key, n.id, points.length, layout])
  function zoom(factor: number, x = size.w / 2, y = size.h / 2) {
    const z = clamp(cam.zoom * factor, minZoom, maxZoom)
    change({ zoom: z, x: x + ((cam.x - x) * z) / cam.zoom, y: y + ((cam.y - y) * z) / cam.zoom })
  }
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = (e) => {
    if ((e.target as Element).closest('textarea')) return
    e.preventDefault()
    const b = viewport.current!.getBoundingClientRect()
    if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.008), e.clientX - b.left, e.clientY - b.top)
    else
      change({
        ...cam,
        x: cam.x - (e.shiftKey ? e.deltaY : e.deltaX),
        y: cam.y - (e.shiftKey ? 0 : e.deltaY),
      })
  }
  useEffect(() => {
    const el = viewport.current!,
      listener = (e: WheelEvent) => wheel.current(e)
    el.addEventListener('wheel', listener, { passive: false })
    return () => el.removeEventListener('wheel', listener)
  }, [])
  function start(e: PointerEvent, origin: XY, set: (p: XY) => void, pan = false) {
    if (e.button !== 0 && !(pan && e.button === 1)) return
    e.preventDefault()
    e.stopPropagation()
    viewport.current!.setPointerCapture(e.pointerId)
    move({ set, origin, pan, start: { x: e.clientX, y: e.clientY } })
  }
  function navigate(e: React.KeyboardEvent, node: Topic) {
    if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return
    if (e.key === 'F2') {
      e.preventDefault()
      c.go(node)
      edit({ node })
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const siblings = (node.parent && kids.get(node.parent)) || roots
    const index = siblings.indexOf(node)
    const target =
      e.key === (vertical ? 'ArrowDown' : 'ArrowRight')
        ? kids.get(node.id)?.[0]
        : e.key === (vertical ? 'ArrowUp' : 'ArrowLeft')
          ? lookup.get(node.parent ?? '')?.node
          : siblings[index + (e.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -1 : 1)]
    if (target) {
      c.go(target)
      requestAnimationFrame(() =>
        viewport.current
          ?.querySelector<HTMLButtonElement>('.learn-label[aria-current=true]')
          ?.focus({ preventScroll: true }),
      )
    }
  }
  function add(parent: Topic) {
    const node = c.addCard(parent)
    if (node) edit({ node, fresh: true })
  }
  function remove(node: Topic) {
    edit(undefined)
    if (focus === node) setFocus(undefined)
    c.removeCard(node)
  }
  function titled(node: Topic, entered: boolean) {
    const fresh = editing?.fresh
    edit(undefined)
    if (!entered) return
    requestAnimationFrame(() =>
      (fresh
        ? document.querySelector<HTMLElement>('.learn-compose textarea')
        : viewport.current?.querySelector<HTMLElement>('[data-node="' + node.id + '"] .learn-label')
      )?.focus({ preventScroll: true }),
    )
  }
  function note(at?: XY) {
    if (!s.free) return
    if (focus) setFocus(undefined)
    const id = uid()
    const p = at ?? { x: size.w * 0.68, y: size.h * 0.15 }
    const other = manual({ x: (p.x - cam.x) / cam.zoom - 40, y: (p.y - cam.y) / cam.zoom })
    s.cards.push({ id, ...other, body: '' })
    c.save()
    requestAnimationFrame(() =>
      viewport.current?.querySelector<HTMLTextAreaElement>('[data-note="' + id + '"] textarea')?.focus(),
    )
  }
  const lines = s.links.flatMap((link) => {
    if (link.space !== s.id) return []
    const a = lookup.get(link.from),
      b = lookup.get(link.to)
    return a && b ? [{ link, a, b, ...linkShape(a, b) }] : []
  })
  const badges = related(learning.spaces, s, n)
  const toggleFree = () => {
    if (!s.free) arrangeCanvas(s, vertical, true)
    s.free = !s.free
    setFocus(undefined)
    c.save()
  }
  return (
    <>
      <div className="learn-bar">
        <div className="row learn-heading">
          <Network />
          <strong>{s.free ? '自由画布' : '思维导图'}</strong>
        </div>
        <Progress c={c} />
        <span style={{ flex: 1 }} />
        <Icon
          name={focus ? '查看全图' : '只看当前分支'}
          aria-pressed={!!focus}
          disabled={!focus && !n.parent && roots.length === 1}
          onClick={() => setFocus(focus ? undefined : n)}
        >
          <Focus />
        </Icon>
        {s.free && (
          <button
            className="learn-btn learn-add-topic"
            aria-label="新建独立问题"
            title="新建独立问题 · 也可以双击画布空白处"
            onClick={() => tools.beginRoot()}
          >
            <Plus />
            <span>独立问题</span>
          </button>
        )}
        <button
          className="learn-btn learn-canvas-mode"
          aria-label={s.free ? '回到自动布局' : '自由画布'}
          title={s.free ? '回到自动布局' : '自由画布 · 新建独立问题、拖动和连线'}
          onClick={toggleFree}
        >
          {s.free ? <Network /> : <Waypoints />}
          <span>{s.free ? '切换到自动布局' : '自由画布'}</span>
        </button>
        {!s.free ? (
          <Icon name={vertical ? '横向导图' : '纵向导图'} onClick={() => c.setPrefs({ vertical: !vertical })}>
            <Workflow />
          </Icon>
        ) : (
          <Icon name="添加便签" onClick={() => note()}>
            <StickyNote />
          </Icon>
        )}
        <FocusPane c={c} side="left" />
      </div>
      <div
        ref={viewport}
        className={'learn-map' + (moving ? ' moving' : '') + (tools.wire ? ' connecting' : '')}
        onClickCapture={tools.capture}
        onPointerUp={tools.end}
        onPointerCancel={tools.clear}
        style={{ backgroundPosition: cam.x + 'px ' + cam.y + 'px' }}
        onPointerDownCapture={(e) => {
          tools.resetClick()
          const target = e.target as Element
          if (target.closest('textarea')) return
          if (
            e.button !== 1 &&
            !(e.shiftKey && e.button === 0) &&
            target.closest('button,.learn-node,.learn-card')
          )
            return
          start(e, cam, (a) => change({ ...a, zoom: cam.zoom }), true)
        }}
        onPointerMove={(e) => {
          if (!moving) tools.move(e)
          if (!moving || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const scale = moving.pan ? 1 : cam.zoom
          moving.set(
            manual({
              x: moving.origin.x + (e.clientX - moving.start.x) / scale,
              y: moving.origin.y + (e.clientY - moving.start.y) / scale,
            }),
          )
          if (!moving.pan) c.save(true)
        }}
        onLostPointerCapture={() => {
          if (moving && !moving.pan) c.save()
          move(undefined)
        }}
        onDoubleClick={(e) => {
          if (!s.free || (e.target as Element).closest('.learn-node,.learn-card,button')) return
          const b = e.currentTarget.getBoundingClientRect()
          if (e.altKey) note({ x: e.clientX - b.left, y: e.clientY - b.top })
          else tools.beginRoot(e.clientX - b.left, e.clientY - b.top)
        }}
      >
        <div
          className="learn-world"
          style={{ transform: 'translate(' + cam.x + 'px,' + cam.y + 'px) scale(' + cam.zoom + ')' }}
        >
          <svg className="learn-wires" aria-hidden="true">
            {points.map((p) => {
              const from = p.node.parent && lookup.get(p.node.parent)
              const lit = activePath.has(p.node.id)
              return (
                from && (
                  <path
                    key={p.node.id}
                    d={track(from, p, vertical)}
                    stroke={family(p.family)}
                    style={{ strokeWidth: lit ? 2.45 : 1.7, opacity: lit ? 0.95 : 0.63 }}
                  />
                )
              )
            })}
            {lines.map(({ link, d }) => (
              <path key={link.id} stroke="var(--accent)" strokeDasharray="5 6" d={d}>
                <title>{link.label}</title>
              </path>
            ))}
            {tools.line}
          </svg>
          {s.free &&
            lines.map(({ link, a, b, x, y }) => (
              <button
                type="button"
                className="learn-link-chip"
                key={link.id}
                style={{ left: x, top: y }}
                aria-label={'编辑连线 ' + a.node.name + ' 与 ' + b.node.name}
                title={link.label + ' · 点击编辑连线'}
                onClick={() => tools.showLink(link)}
              >
                <Link2 />
                <span className="ellip">{link.label}</span>
              </button>
            ))}
          {points.map((p) => {
            const node = p.node
            const count = kids.get(node.id)?.length
            const active = n === node
            return (
              <div
                key={node.id}
                data-node={node.id}
                data-connecting={
                  tools.wire?.from === node ? 'source' : tools.wire?.target === node ? 'target' : undefined
                }
                className={
                  'learn-node' +
                  (!p.depth ? ' root' : '') +
                  (active ? ' current' : '') +
                  (node.done ? ' done' : '') +
                  (s.free ? ' free' : '') +
                  (editing?.node === node ? ' editing' : '')
                }
                style={
                  {
                    left: p.x,
                    top: p.y,
                    width: nodeW,
                    [editing?.node === node ? 'minHeight' : 'height']: nodeH,
                    '--branch': family(p.family),
                  } as CSSProperties
                }
              >
                {s.free && (
                  <Icon
                    name={'移动 ' + node.name}
                    className="learn-grip"
                    onPointerDown={(e) => start(e, p, (a) => (node.xy = a))}
                    onKeyDown={(e) => {
                      if (e.key.startsWith('Arrow')) {
                        e.preventDefault()
                        node.xy = manual({
                          x: p.x + (e.key === 'ArrowRight' ? 12 : e.key === 'ArrowLeft' ? -12 : 0),
                          y: p.y + (e.key === 'ArrowDown' ? 12 : e.key === 'ArrowUp' ? -12 : 0),
                        })
                        c.save()
                      }
                    }}
                  >
                    <GripVertical />
                  </Icon>
                )}
                <ProgressButton c={c} node={node} />
                {editing?.node === node ? (
                  <CardTitle
                    c={c}
                    node={node}
                    close={(entered) => titled(node, entered)}
                    cancel={() => {
                      if (editing.fresh && untouched(learning.spaces, s, node)) remove(node)
                      else titled(node, true)
                    }}
                  />
                ) : (
                  <button
                    className="learn-label"
                    onDoubleClick={() => edit({ node })}
                    onPointerDown={(e) => tools.beginMove(e, p)}
                    onKeyDown={(e) => navigate(e, node)}
                    title={node.name + ' · ' + status(node)}
                    aria-label={'切换到 ' + node.name}
                    aria-current={active ? 'true' : undefined}
                    data-unread={node.unread}
                    onClick={() => {
                      c.go(node)
                      if (c.single) c.expand('')
                    }}
                    onFocus={(e) => {
                      if (e.currentTarget.matches(':focus-visible')) change(reveal(cam, p))
                    }}
                  >
                    <span>{node.name}</span>
                  </button>
                )}
                {editing?.node !== node && untouched(learning.spaces, s, node) && (
                  <Icon
                    className="learn-drop"
                    name={'删除空卡片 ' + node.name}
                    onClick={() => {
                      if (node.name === blankName || window.confirm('删除这张还没有对谈的卡片？'))
                        remove(node)
                    }}
                  >
                    <X />
                  </Icon>
                )}
                {!!count && (
                  <Icon
                    className="learn-fold"
                    name={(node.fold ? '展开 ' : '折叠 ') + node.name}
                    onClick={() => fold(c, node)}
                  >
                    {node.fold ? <span>{count}</span> : <Minus />}
                  </Icon>
                )}
                {!node.done && (
                  <Icon
                    className="learn-plus"
                    name={'从 ' + node.name + ' 新开分支'}
                    // Leaving the title first would move the button from under the pointer.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(node)}
                  >
                    <Plus />
                  </Icon>
                )}
                {s.free && tools.port(p)}
              </div>
            )
          })}
          {cards.map((card) => (
            <div
              key={card.id}
              className="learn-card"
              data-note={card.id}
              style={{ left: card.x, top: card.y }}
            >
              <div
                className="row"
                onPointerDown={(e) => {
                  if (!(e.target as Element).closest('button'))
                    start(e, { x: card.x, y: card.y }, (a) => Object.assign(card, a))
                }}
              >
                <GripVertical />
                便签
                <Icon
                  name="移除便签"
                  onClick={() => {
                    if (card.body.trim() && !window.confirm('移除这张便签？')) return
                    s.cards = s.cards.filter((k) => k !== card)
                    c.save()
                  }}
                >
                  <X />
                </Icon>
              </div>
              <textarea
                aria-label="画布便签"
                maxLength={8000}
                value={card.body}
                placeholder="在这里写想法…"
                onChange={(e) => {
                  card.body = e.target.value
                  c.save(true)
                }}
              />
            </div>
          ))}
        </div>
        {s.free && badges.some((b) => b.space !== s) && (
          <div className="learn-portals row">
            {badges
              .filter((b) => b.space !== s)
              .map((b) => (
                <button
                  key={b.id}
                  className="learn-btn"
                  title={b.label + ' · ' + b.space.nodes[0].name}
                  onClick={() => c.open(b.space, b.node)}
                >
                  <Link2 />
                  {b.node.name}
                </button>
              ))}
          </div>
        )}
        {focus && (
          <button className="learn-btn learn-focus" onClick={() => setFocus(undefined)}>
            返回全图
          </button>
        )}
      </div>
      <div className="learn-map-bottom row">
        {s.free ? (
          <div className="row learn-canvas-guide">
            {tools.wire ? (
              <button className="learn-btn" onClick={tools.clear} aria-label="取消连线">
                <X />
                选择另一节点 · Esc 取消
              </button>
            ) : (
              <>
                <Link2 />
                <span>拖动节点下方连线</span>
                <span>双击空白处新建问题</span>
              </>
            )}
          </div>
        ) : (
          <div className="row learn-legend" data-status={status(n)}>
            <span>
              <CircleDot />
              探索中
            </span>
            <span>
              <CircleDashed />
              待探索
            </span>
            <span className="learn-paused-key">
              <CirclePause />
              已停止
            </span>
            <span className="learn-failed-key">
              <CircleAlert />
              失败
            </span>
            <span>
              <Check />
              已弄懂
            </span>
          </div>
        )}
        <span style={{ flex: 1 }} />
        {s.free && (
          <Icon
            name="重新排列画布节点"
            onClick={() => {
              if (!window.confirm('把所有问题排回树形位置？便签、关联和对谈会保留。')) return
              arrangeCanvas(s, vertical)
              cameras.delete(key)
              resetLayout(layout + 1)
              c.save()
            }}
          >
            <UnfoldVertical />
          </Icon>
        )}
        <Icon name="缩小导图" onClick={() => zoom(1 / 1.16)}>
          <Minus />
        </Icon>
        <button className="learn-scale" title="恢复 100%" onClick={() => zoom(1 / cam.zoom)}>
          {Math.round(cam.zoom * 100)}%
        </button>
        <Icon name="放大导图" onClick={() => zoom(1.16)}>
          <Plus />
        </Icon>
        <Icon name="定位当前问题" onClick={() => change(center(active, Math.max(cam.zoom, 0.85)))}>
          <Crosshair />
        </Icon>
        <Icon name="适合窗口" onClick={() => change(fit(true))}>
          <Scan />
        </Icon>
        {badges.length > 0 && (
          <Icon name="画布关联" onClick={() => c.dialog('links')}>
            <Link2 />
          </Icon>
        )}
      </div>
      {tools.create && (
        <RootForm
          onCreate={(text) => c.newRoot(text, tools.create!)}
          close={() => tools.showCreate(undefined)}
        />
      )}
      {tools.edit && <LinkForm c={c} link={tools.edit} close={() => tools.showLink(undefined)} />}
    </>
  )
}
