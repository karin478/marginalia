import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { ArrowLeftRight, Link2, Unlink } from 'lucide-react'
import { type Topic, type XY, type Relation } from '../core/learning'
import { nodeH, nodeW, relate, type Placement } from '../core/learning-graph'
import { errText, clamp } from '../core/types'
import { learning, type StudyControls } from './learning-state'
import { Icon, Modal } from './components'
import { guardQuestionPaste, questionLimit } from './learning-editing'

type Pose = XY & { zoom: number }
type Props = { c: StudyControls; close: () => void }
export function RootForm({ onCreate, close }: { onCreate: (question: string) => void; close: () => void }) {
  const [text, change] = useState('')
  const [error, warn] = useState('')
  const create = () => {
    if (!text.trim()) return
    try {
      onCreate(text)
      close()
    } catch (e) {
      warn(errText(e))
    }
  }
  return (
    <Modal title="新建独立问题" close={close}>
      <textarea
        data-focus
        className="learn-field learn-new-root"
        aria-label="独立问题"
        maxLength={questionLimit}
        onPaste={(e) => guardQuestionPaste(e, warn)}
        placeholder="输入一个新主题或问题…"
        value={text}
        onChange={(e) => {
          warn('')
          change(e.target.value)
        }}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.nativeEvent.keyCode !== 229
          ) {
            e.preventDefault()
            create()
          }
        }}
      />
      <p className="hint">保留在这张画布上，单独开始一条对谈。首问会放进输入框，等你发送。</p>
      {error && <p className="learn-trouble">{error}</p>}
      <div className="actions">
        <button className="subtle" onClick={close}>
          取消
        </button>
        <button className="primary" onClick={create} disabled={!text.trim()}>
          创建独立问题
        </button>
      </div>
    </Modal>
  )
}

export function LinkForm({ c, link, close }: Props & { link: Relation }) {
  const [text, change] = useState(link.label)
  const commit = () => {
    link.label = text.trim() || '相关'
    c.save()
    close()
  }
  const ends = [link.from, link.to].map((id) => c.s.nodes.find((n) => n.id === id)!)
  return (
    <Modal title="编辑连线" close={close}>
      <div className="row learn-link-ends">
        <span className="ellip" title={ends[0].name}>
          {ends[0].name}
        </span>
        <ArrowLeftRight />
        <span className="ellip" title={ends[1].name}>
          {ends[1].name}
        </span>
      </div>
      <input
        data-focus
        className="learn-field"
        aria-label="连线名称"
        maxLength={64}
        placeholder="例如「对比」「原因」"
        value={text}
        onFocus={(e) => e.target.select()}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit()
        }}
      />
      <p className="hint">虚线方便在两个问题之间跳转，不会改变各自的上级或对谈记录。</p>
      <div className="actions">
        <button
          className="subtle"
          onClick={() => {
            c.s.links = c.s.links.filter((x) => x !== link)
            c.save()
            close()
          }}
        >
          <Unlink />
          解除连线
        </button>
        <button className="primary" onClick={commit}>
          保存连线
        </button>
      </div>
    </Modal>
  )
}
export function linkShape(a: XY, b: XY) {
  const x = a.x + nodeW / 2,
    y = a.y + nodeH / 2,
    r = b.x + nodeW / 2,
    t = b.y + nodeH / 2
  const mx = (x + r) / 2,
    my = (y + t) / 2
  const upright = Math.abs(r - x) < nodeW
  const cx = mx + (upright ? (Math.abs(t - y) < nodeH * 3 ? 226 : 86) : 0)
  const cy = my - (upright ? 0 : Math.abs(t - y) < nodeH ? 106 : 60)
  return {
    x: (mx + cx) / 2,
    y: (my + cy) / 2,
    d: 'M' + x + ' ' + y + ' Q ' + cx + ' ' + cy + ' ' + r + ' ' + t,
  }
}

type Wire = { from: Topic; at?: XY; target?: Topic }
type Gesture = {
  kind: 'move' | 'link'
  point: Placement
  origin: XY
  id: number
  dragged: boolean
}
export function useCanvasTools(
  c: StudyControls,
  viewport: RefObject<HTMLDivElement | null>,
  cam: Pose,
  lookup: Map<string, Placement>,
) {
  const { s } = c
  const [wire, preview] = useState<Wire>()
  const [create, showCreate] = useState<XY>()
  const [edit, showLink] = useState<Relation>()
  const gesture = useRef<Gesture | undefined>(undefined)
  const suppressClick = useRef(false)
  const clear = () => {
    gesture.current = undefined
    preview(undefined)
  }
  useEffect(() => {
    if (!wire) return
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return
      e.preventDefault()
      e.stopPropagation()
      clear()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [!!wire])
  useEffect(() => clear(), [s.free, c.n.id])
  const local = (x: number, y: number) => ({ x: (x - cam.x) / cam.zoom, y: (y - cam.y) / cam.zoom })
  function beginRoot(x?: number, y?: number) {
    if (!s.free) return
    clear()
    const box = viewport.current!.getBoundingClientRect()
    const p = local(x ?? box.width * 0.5, y ?? box.height * 0.5)
    showCreate({ x: p.x - nodeW / 2, y: p.y - nodeH / 2 })
  }
  function finish(from: Topic, to?: Topic) {
    clear()
    if (!to || to === from) return
    try {
      relate(learning.spaces, s, from, s, to, '相关')
      c.save()
    } catch (e) {
      c.g.toast(errText(e))
    }
  }
  function hit(el: Element | null) {
    const target = el?.closest<HTMLElement>('.learn-node')
    if (!target || !viewport.current?.contains(target)) return
    return lookup.get(target.dataset.node ?? '')?.node
  }
  function begin(e: PointerEvent, p: Placement, kind: Gesture['kind']) {
    if (!s.free || e.button !== 0 || wire || e.shiftKey) return
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = {
      kind,
      point: p,
      id: e.pointerId,
      origin: { x: e.clientX, y: e.clientY },
      dragged: false,
    }
  }
  function move(e: PointerEvent) {
    const g = gesture.current
    if (g && g.id !== e.pointerId) return
    if (g) {
      const dx = e.clientX - g.origin.x,
        dy = e.clientY - g.origin.y
      if (!g.dragged && Math.hypot(dx, dy) < 4) return
      g.dragged = true
      if (g.kind === 'move') {
        g.point.node.xy = {
          x: clamp(g.point.x + dx / cam.zoom, -9999999, 9999999),
          y: clamp(g.point.y + dy / cam.zoom, -9999999, 9999999),
        }
        c.save(true)
        return
      }
    }
    const from = g?.point.node ?? wire?.from
    if (!from) return
    const b = viewport.current!.getBoundingClientRect()
    preview({
      from,
      at: local(e.clientX - b.left, e.clientY - b.top),
      target: hit(document.elementFromPoint(e.clientX, e.clientY)),
    })
  }
  function end(e: PointerEvent) {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    gesture.current = undefined
    if (!g.dragged) return
    suppressClick.current = true
    if (g.kind === 'link') finish(g.point.node, hit(document.elementFromPoint(e.clientX, e.clientY)))
    else c.save()
  }
  function capture(e: MouseEvent) {
    if (suppressClick.current && e.detail) {
      suppressClick.current = false
      e.stopPropagation()
      return
    }
    if (!wire) return
    const node = hit(e.target as Element)
    if (node) {
      e.stopPropagation()
      finish(wire.from, node)
    } else clear()
  }
  function port(p: Placement) {
    return (
      <Icon
        className="learn-port"
        name={'从 ' + p.node.name + ' 连线'}
        title="拖到另一节点，或点一下再选目标"
        aria-pressed={wire?.from === p.node}
        onPointerDown={(e) => begin(e, p, 'link')}
        onClick={() => preview({ from: p.node })}
      >
        <Link2 />
      </Icon>
    )
  }
  const start = wire && lookup.get(wire.from.id)
  const line = start && wire?.at && (
    <path
      className="learn-rubber"
      d={'M ' + (start.x + nodeW / 2) + ' ' + (start.y + nodeH) + ' L ' + wire.at.x + ' ' + wire.at.y}
    />
  )
  return {
    wire,
    create,
    showCreate,
    edit,
    showLink,
    beginRoot,
    port,
    line,
    clear,
    move,
    end,
    capture,
    resetClick: () => {
      suppressClick.current = false
    },
    beginMove: (e: PointerEvent, p: Placement) => begin(e, p, 'move'),
  }
}
