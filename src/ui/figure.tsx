import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Crop, RotateCcw } from 'lucide-react'
import { Modal, Loading } from './components'
import { clamp, errText } from '../core/types'
import type { PdfVolume } from './pdf'

type Point = { x: number; y: number }
type Box = Point & { width: number; height: number }
const full: Box = { x: 0, y: 0, width: 1, height: 1 }

function crop(canvas: HTMLCanvasElement, box: Box) {
  const x = Math.floor(box.x * canvas.width),
    y = Math.floor(box.y * canvas.height)
  const w = Math.min(canvas.width - x, Math.round(box.width * canvas.width))
  const h = Math.min(canvas.height - y, Math.round(box.height * canvas.height))
  if (w < 8 || h < 8) throw Error('框选区域太小。请在图上重新拖动。')
  const out = document.createElement('canvas')
  let scale = Math.min(1, 1900 / Math.max(w, h))
  for (let i = 0; i < 5; i++) {
    out.width = Math.max(1, Math.round(scale * w))
    out.height = Math.max(1, Math.round(scale * h))
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, x, y, w, h, 0, 0, out.width, out.height)
    const image = out.toDataURL('image/jpeg', i < 2 ? 0.91 : 0.83)
    if (image.length <= 1_000_000 && image.startsWith('data:image/jpeg;base64,')) return image
    scale *= 0.79
  }
  throw Error('图片过大，请缩小所选范围。')
}

type Props = {
  src?: string
  pdf?: PdfVolume
  section: number
  rotation: number
  close: () => void
  take: (image: string, cropped: boolean) => void
}
export function FigureEditor({ src, pdf, section, rotation, close, take }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, show] = useState(false)
  const [error, report] = useState('')
  const origin = useRef<Point | null>(null)
  const [box, define] = useState<Box>()
  useEffect(() => {
    let active = true
    const load = async () => {
      let page: HTMLCanvasElement | HTMLImageElement
      if (src) {
        const img = new Image()
        img.src = src
        await img.decode()
        page = img
      } else if (pdf) page = await pdf.figure(section, rotation)
      else throw Error('没有可加载的插图')
      if (!active) return
      const w = page.width,
        h = page.height
      if (!w || !h) throw Error('这张图没有可用的像素')
      const ratio = Math.min(1, 3200 / Math.max(w, h))
      const board = canvas.current!
      board.width = Math.max(1, Math.round(w * ratio))
      board.height = Math.max(1, Math.round(h * ratio))
      board.getContext('2d')!.drawImage(page, 0, 0, board.width, board.height)
      show(true)
    }
    void load().catch(() => {
      if (active) report('无法载入这张图，可以尝试选取书中的文字。')
    })
    return () => {
      active = false
    }
  }, [src, pdf, section, rotation])
  const local = (e: PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
  }
  const drag = (e: PointerEvent) => {
    const a = origin.current
    if (!a) return
    const b = local(e)
    define({
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    })
  }
  const attach = () => {
    try {
      take(crop(canvas.current!, box ?? full), !!box)
    } catch (e) {
      report(errText(e))
    }
  }
  const style = box
    ? {
        left: box.x * 100 + '%',
        top: box.y * 100 + '%',
        width: box.width * 100 + '%',
        height: box.height * 100 + '%',
      }
    : {}
  return (
    <Modal title={pdf ? '第 ' + (section + 1) + ' 页 · 看图提问' : '查看插图'} close={close} wide>
      <p className="hint">拖动框选要问的区域，或加入整张图。图片会先放在输入框里，确认发送后才交给模型。</p>
      {!ready && !error && <Loading text="读取书中图片…" />}
      <div className="figure-holder" hidden={!ready}>
        <div
          className="figure-board"
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            origin.current = local(e)
            report('')
            drag(e)
          }}
          onPointerMove={drag}
          onPointerUp={(e) => {
            drag(e)
            origin.current = null
          }}
          onPointerCancel={() => {
            origin.current = null
          }}
        >
          <canvas ref={canvas} aria-label="书中原图" />
          {box && <i style={style} />}
        </div>
      </div>
      {error && (
        <p className="hint warn" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        {box && (
          <button
            className="subtle row"
            onClick={() => {
              define(undefined)
              report('')
            }}
          >
            <RotateCcw />
            重新选择
          </button>
        )}
        <button className="outline" onClick={close}>
          取消
        </button>
        <button className="primary row" disabled={!ready} onClick={attach}>
          <Crop />
          {box ? '加入框选图片' : '加入整张图片'}
        </button>
      </div>
    </Modal>
  )
}
