import { useLayoutEffect, useRef, useState } from 'react'
import {
  Excalidraw,
  convertToExcalidrawElements,
  viewportCoordsToSceneCoords,
  CaptureUpdateAction,
  serializeAsJSON,
  hashElementsVersion,
  loadFromBlob,
} from '@excalidraw/excalidraw'
import { readCard, type Card } from '../core/connected'
import { Tray, BackToSource, useQuoteTarget } from './connected'
import type { ExcalidrawProps, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { drawingLimit, validDrawing, type JournalItem } from '../core/journal'
import { AttachmentName } from './item-name'
import type { JournalControl } from './journal'
import { api } from './components'
import { errText } from '../core/types'

export default function Board({
  control,
  item,
  close,
  dark,
}: {
  control: JournalControl
  item: JournalItem
  close: () => void
  dark: boolean
}) {
  const dialog = useRef<HTMLElement>(null)
  const save = (content: string) => control.editItem(item.id, { content })
  const [initial, show] = useState(() => item.content || '')
  const [version, remount] = useState(0)
  const [pending, replace] = useState('')
  const [warning, warn] = useState('')
  const [scene] = useState(() => ({ key: '', restored: !initial, dirty: false, invalid: false }))
  const [editing, setEditing] = useState(false)
  const editor = useRef<ExcalidrawImperativeAPI | null>(null)
  const [picked, viewCard] = useState<Card | null>(null)
  // Excalidraw restores initialData asynchronously. Only focus once per explicit backlink.
  const destination = useRef(control.destination)
  const frame = useRef(0)
  const locate = () => {
    const api = editor.current,
      id = destination.current?.target
    if (!api || !id || frame.current) return
    const hit = api.getSceneElements().find((e) => e.id === id && readCard(e.customData?.yebian))
    if (!hit) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      if (api !== editor.current || id !== destination.current?.target) return
      destination.current = undefined
      api.updateScene({
        appState: { selectedElementIds: { [id]: true } },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      api.scrollToContent(hit, { animate: false, fitToContent: true, maxZoom: 1.15 })
    })
  }
  useLayoutEffect(() => {
    destination.current = control.destination
    locate()
    return () => {
      cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [control.destination])
  const { target, follow } = useQuoteTarget((cards, event) => {
    const a = editor.current,
      box = dialog.current?.querySelector('.board-surface')?.getBoundingClientRect()
    if (!a || !box) return warn('请等白板载入后再试。')
    const st = a.getAppState(),
      center = viewportCoordsToSceneCoords(
        {
          clientX: event?.clientX ?? box.left + box.width / 2,
          clientY: event?.clientY ?? box.top + box.height / 2,
        },
        st,
      )
    const result = [...a.getSceneElements()]
    const selectedElementIds: Record<string, true> = {}
    let y = center.y - 56
    for (const card of cards) {
      const attr = card.page ? '第 ' + card.page + ' 页' : card.title || card.book
      const clipped = Array.from(card.text.trim().replace(/\s+/gu, ' '))
      const label =
        clipped.slice(0, 100).join('') +
        (clipped.length > 100 ? '…' : '') +
        '\n\n— ' +
        Array.from(attr).slice(0, 21).join('')
      const x = center.x - 110
      const elements = convertToExcalidrawElements([
        {
          type: 'rectangle',
          x,
          y,
          width: 220,
          height: 109,
          backgroundColor: '#dbf1e8',
          fillStyle: 'solid',
          strokeColor: '#397762',
          strokeWidth: 1,
          roughness: 0,
          label: { text: label, fontSize: 15, fontFamily: 2, strokeColor: '#1e473b' },
        },
      ])
      const rectangle = elements.find((el) => el.type === 'rectangle')!
      Object.assign(rectangle, { customData: { yebian: card } })
      selectedElementIds[rectangle.id] = true
      result.push(...elements)
      y += rectangle.height + 20
    }
    scene.dirty = true
    a.updateScene({
      elements: result,
      appState: { selectedElementIds },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
    viewCard(cards[0])
  })
  const protect = () => {
    const field = dialog.current?.querySelector('textarea')
    if (field instanceof HTMLTextAreaElement && document.activeElement === field) {
      // Excalidraw commits the live editor on blur. Keep the window until
      // its onChange and the journal write have both settled.
      field.blur()
      return true
    }
    return scene.dirty
  }
  const changed: NonNullable<ExcalidrawProps['onChange']> = (elements, state, files) => {
    if (!scene.restored && elements.length === 0) return
    scene.restored = true
    if (destination.current) locate()
    const parent = elements.find(
      (el) => !el.isDeleted && state.selectedElementIds[el.id] && el.customData?.yebian,
    )
    const chosen = readCard(parent?.customData?.yebian)
    if (chosen?.url !== picked?.url || chosen?.text !== picked?.text) viewCard(chosen)
    const key = [hashElementsVersion(elements), state.viewBackgroundColor, Object.keys(files).length].join(
      '-',
    )
    if (
      state.newElement ||
      state.resizingElement ||
      state.editingTextElement ||
      (state.cursorButton === 'down' && key !== scene.key)
    ) {
      scene.dirty = true
      setEditing(true)
      return
    }
    setEditing(false)
    if (key === scene.key || (!scene.key && (!elements.length || (!!initial && !scene.dirty)))) {
      scene.key = key
      scene.dirty = false
      if (scene.invalid) warn('')
      scene.invalid = false
      return
    }
    const drawing = serializeAsJSON(elements, state, files, 'local')
    if (!validDrawing(drawing)) {
      scene.dirty = true
      scene.invalid = true
      warn('白板过大或包含外部嵌入内容。请移除后再保存。')
      return
    }
    scene.key = key
    scene.dirty = false
    scene.invalid = false
    warn('')
    if (drawing !== item.content) save(drawing)
  }
  useLayoutEffect(() => {
    control.boardGuard.current = protect
    return () => {
      control.boardGuard.current = null
    }
  }, [])
  const upload = async (file: File) => {
    try {
      if (file.size > drawingLimit) throw Error('白板文件超过 24 MB。')
      const data = await file.text()
      if (!validDrawing(data)) throw Error('请选择本机 .excalidraw 文件，暂不支持网页嵌入。')
      const restored = await loadFromBlob(file, null, null)
      const valid = serializeAsJSON(restored.elements, restored.appState, restored.files ?? {}, 'local')
      if (!validDrawing(valid)) throw Error('未能安全读取白板内容。')
      replace(valid)
      warn('')
    } catch (e) {
      warn(errText(e))
    }
  }
  const done = () => {
    if (control.busy) return
    if (!scene.invalid && protect()) return
    if (!scene.invalid && !control.error) close()
    else if (window.confirm('白板尚未保存，仍要关闭吗？')) close()
  }
  return (
    <section
      className="board-window"
      {...target}
      ref={dialog}
      aria-label="本书白板"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="row">
        <AttachmentName item={item} commit={(name) => control.editItem(item.id, { name })} />
        <Tray />
        <small>Excalidraw</small>
        <span className="ellip" role="status">
          {control.error ||
            warning ||
            (editing ? '编辑中，结束后自动保存' : control.busy ? '正在保存…' : '已保存到本机')}
        </span>
        {control.error && (
          <button disabled={control.busy} onClick={control.retry}>
            重试保存
          </button>
        )}
        <label className="board-load">
          导入
          <input
            aria-label="导入白板"
            type="file"
            accept=".excalidraw,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void upload(file)
              e.target.value = ''
            }}
          />
        </label>
        <button
          disabled={!item.content || control.busy || editing || scene.invalid}
          onClick={() => void api.exportBoard(control.data!.book, item.id).catch((e) => warn(errText(e)))}
        >
          导出白板
        </button>
        <button className="primary" aria-label="完成白板" disabled={control.busy} onClick={done}>
          完成
        </button>
      </header>
      {pending && (
        <div className="row board-confirm">
          <span>用导入的白板替换本书当前白板？</span>
          <button onClick={() => replace('')}>取消</button>
          <button
            className="primary"
            onClick={() => {
              scene.key = ''
              scene.dirty = false
              scene.invalid = false
              scene.restored = false
              remount((v) => v + 1)
              show(pending)
              replace('')
              save(pending)
            }}
          >
            导入并替换
          </button>
        </div>
      )}
      {picked && <BackToSource card={picked} name="定位白板原文" visit={() => follow(picked)} />}
      <div
        className="board-surface"
        onDoubleClickCapture={(e) => {
          const a = editor.current
          if (!a || !(e.target instanceof HTMLCanvasElement)) return
          const { x, y } = viewportCoordsToSceneCoords(e, a.getAppState())
          const hit = [...a.getSceneElements()]
            .reverse()
            .find(
              (el) =>
                el.customData?.yebian &&
                x >= el.x &&
                x <= el.x + el.width &&
                y >= el.y &&
                y <= el.y + el.height,
            )
          const card = readCard(hit?.customData?.yebian)
          if (card) {
            e.preventDefault()
            e.stopPropagation()
            follow(card)
          }
        }}
      >
        <Excalidraw
          key={version}
          excalidrawAPI={(api) => {
            editor.current = api
          }}
          initialData={() => (initial ? { ...JSON.parse(initial), scrollToContent: true } : null)}
          autoFocus={true}
          langCode="zh-CN"
          theme={dark ? 'dark' : 'light'}
          name={item.name}
          handleKeyboardGlobally={false}
          onChange={changed}
          aiEnabled={false}
          validateEmbeddable={false}
          onLinkOpen={(_, e) => e.preventDefault()}
          UIOptions={{
            canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false },
          }}
        />
      </div>
    </section>
  )
}
