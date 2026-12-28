import { useEffect, useRef } from 'react'

// Restored ancestors and the comparison pane can request the same diagram
// at once. Share the work and drop obsolete requests when the view changes.
type Receiver = (svg: string) => void
const queue = new Map<string, Set<Receiver>>()
let worker: Worker | undefined
let idle = 0
let working: string | undefined
const recent = new Map<string, string>()
function next() {
  if (working || !queue.size) return
  const [source, receivers] = queue.entries().next().value!
  working = source
  window.clearTimeout(idle)
  let done = false
  const finish = (svg: string) => {
    if (done) return
    done = true
    window.clearTimeout(timer)
    if (!svg) {
      worker?.terminate()
      worker = undefined
    } else if (svg.length < 180_000) {
      if (recent.size >= 18) recent.delete(recent.keys().next().value!)
      recent.set(source, svg)
    }
    working = undefined
    queue.delete(source)
    for (const receive of receivers) receive(svg)
    idle = window.setTimeout(() => {
      worker?.terminate()
      worker = undefined
    }, 45000)
    next()
  }
  const timer = window.setTimeout(() => finish(''), 9500)
  try {
    worker ??= new Worker(new URL('diagram-worker.js', document.baseURI), { type: 'module' })
    worker.onmessage = (e) => finish(e.data)
    worker.onerror = () => finish('')
    worker.postMessage(source)
  } catch {
    finish('')
  }
}
function draw(source: string, signal: AbortSignal) {
  if (signal.aborted || !source || source.length > 32000) return Promise.resolve('')
  const cached = recent.get(source)
  if (cached) return Promise.resolve(cached)
  return new Promise<string>((resolve) => {
    const receivers = queue.get(source) ?? new Set<Receiver>()
    const receive: Receiver = (svg) => {
      signal.removeEventListener('abort', cancel)
      resolve(svg)
    }
    const cancel = () => {
      receivers.delete(receive)
      if (!receivers.size && source !== working) queue.delete(source)
      resolve('')
    }
    signal.addEventListener('abort', cancel, { once: true })
    receivers.add(receive)
    queue.set(source, receivers)
    next()
  })
}
// Zoom this SVG alone. The default width follows the pane, including when docked side by side.
function controls(image: HTMLImageElement, viewport: HTMLElement) {
  const bar = document.createElement('div')
  bar.className = 'diagram-actions'
  const button = (name: string, label: string, action: () => void) => {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.setAttribute('aria-label', name)
    el.title = name
    el.onclick = (e) => {
      e.stopPropagation()
      action()
    }
    bar.append(el)
    return el
  }
  let scale: number | undefined
  const designed = () => Number(image.dataset.width) || image.naturalWidth || viewport.clientWidth || 1
  const lower = button('缩小图表', '−', () => adjust(-1))
  const value = button('图表原始大小', '原图', () => resize(1))
  const upper = button('增大图表', '+', () => adjust(1))
  const fit = button('图表适应宽度', '适宽', () => resize())
  const all = button('显示完整图表', '全图', () => {
    const frame = viewport.closest<HTMLElement>('.book-diagram')
    const host = viewport.closest<HTMLElement>(
      '.instant-text,.turns,.journal-preview,.cm-scroller,.learn-transcript,.learn-paper',
    )
    const zoom = (image.currentCSSZoom || 1) / (host?.currentCSSZoom || 1)
    const bounds = image.getBoundingClientRect()
    const aspect = Number(image.dataset.aspect) || bounds.height / Math.max(1, bounds.width)
    const available = host ? host.clientHeight / zoom - bar.offsetHeight - 38 : window.innerHeight * 0.82
    const height = Math.max(
      30,
      Math.min(available, parseFloat(getComputedStyle(viewport).maxHeight) || available) - 4,
    )
    const width = Math.floor(Math.min(viewport.clientWidth - 2, height / aspect))
    resize(width / designed(), undefined, true)
    viewport.scrollTo(0, 0)
    if (host && frame) {
      const box = frame.getBoundingClientRect(),
        area = host.getBoundingClientRect()
      if (box.bottom > area.bottom || box.top < area.top)
        host.scrollBy(0, (box.top - area.top - 5) / (host.currentCSSZoom || 1))
    }
  })
  function update() {
    const ratio = scale ?? (image.offsetWidth || viewport.clientWidth) / designed()
    lower.disabled = ratio <= 0.0501
    upper.disabled = ratio >= 8
    value.textContent = scale == null ? '原图' : Math.round(scale * 100) + '%'
    fit.setAttribute('aria-pressed', String(scale == null))
  }
  function resize(amount?: number, at?: WheelEvent, whole = false) {
    all.setAttribute('aria-pressed', String(whole))
    const old = image.getBoundingClientRect()
    const visible = viewport.getBoundingClientRect()
    const centerX = at?.clientX ?? visible.left + visible.width / 2,
      centerY = at?.clientY ?? visible.top + visible.height / 2
    const x = (centerX - old.left) / (old.width || 1),
      y = (centerY - old.top) / (old.height || 1)
    scale = amount === undefined ? undefined : Math.max(whole ? 1 / designed() : 0.05, Math.min(8, amount))
    image.style.width = scale == null ? '100%' : Math.min(32000, Math.round(designed() * scale)) + 'px'
    if (scale == null) viewport.scrollTo(0, 0)
    else {
      const box = image.getBoundingClientRect()
      const z = viewport.currentCSSZoom || 1
      viewport.scrollBy((box.left + x * box.width - centerX) / z, (box.top + y * box.height - centerY) / z)
    }
    update()
  }
  function adjust(dir: number, at?: WheelEvent) {
    const ratio = scale ?? image.offsetWidth / designed()
    resize((ratio || 1) * (dir > 0 ? 1.25 : 0.8), at)
  }
  viewport.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      adjust(e.deltaY < 0 ? 1 : -1, e)
    },
    { passive: false },
  )
  image.addEventListener('load', update)
  image.style.width = 'var(--study-diagram-width, 100%)'
  fit.setAttribute('aria-pressed', 'true')
  return { bar, button, zoom: (delta: number) => (delta ? adjust(delta) : resize()) }
}

let expanded: { dialog: HTMLDialogElement; zoom: (delta: number) => void } | undefined
export function zoomOpenDiagram(delta: number) {
  if (!expanded?.dialog.open) return false
  expanded.zoom(delta)
  return true
}
function enlarge(image: HTMLImageElement) {
  const dialog = document.createElement('dialog')
  dialog.className = 'diagram-dialog'
  dialog.setAttribute('aria-label', '放大图表')
  const close = document.createElement('button')
  close.textContent = '关闭'
  close.onclick = () => dialog.close()
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close()
  }
  dialog.onclose = () => {
    if (expanded?.dialog === dialog) expanded = undefined
    dialog.remove()
  }
  const copy = image.cloneNode() as HTMLImageElement
  copy.removeAttribute('tabindex')
  copy.removeAttribute('role')
  copy.removeAttribute('aria-label')
  const container = document.createElement('div')
  container.className = 'diagram-scroll'
  container.append(copy)
  const { bar, zoom } = controls(copy, container)
  expanded = { dialog, zoom }
  bar.append(close)
  dialog.append(bar, container)
  ;(image.closest('.application') ?? document.body).append(dialog)
  dialog.showModal()
}
export async function diagrams(root: HTMLElement, signal: AbortSignal) {
  for (const node of [...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')].slice(0, 20)) {
    if (signal.aborted) return
    const pre = node.parentElement!
    if (pre.previousElementSibling?.classList.contains('book-diagram')) continue
    const svg = await draw((node.textContent ?? '').trim(), signal)
    if (signal.aborted || !root.contains(node)) return
    if (!svg) {
      pre.classList.add('diagram-invalid')
      pre.title = '图表未能绘制，保留原始 Mermaid 代码'
      continue
    }
    const figure = document.createElement('div')
    figure.className = 'book-diagram'
    const image = document.createElement('img')
    image.alt = 'Mermaid 图表'
    // Keep Mermaid's text near its design size without inserting generated SVG in the DOM.
    const box = svg
      .match(/<svg\b[^>]*\bviewBox=["']([^"']+)/i)?.[1]
      ?.trim()
      .split(/[ ,]+/)
      .map(Number)
    if (box && box.length === 4 && Number.isFinite(box[2]) && box[2] > 0) {
      image.dataset.width = String(Math.min(12000, Math.round(box[2])))
      if (Number.isFinite(box[3]) && box[3] > 0) image.dataset.aspect = String(box[3] / box[2])
    }
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    image.tabIndex = 0
    image.setAttribute('role', 'button')
    image.setAttribute('aria-label', '放大 Mermaid 图表')
    image.onload = () => {
      pre.hidden = true
    }
    image.onerror = () => {
      pre.hidden = false
      figure.remove()
    }
    image.onclick = (e) => {
      e.stopPropagation()
      enlarge(image)
    }
    image.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        enlarge(image)
      }
    }
    const scroller = document.createElement('div')
    scroller.className = 'diagram-scroll'
    scroller.append(image)
    const { bar, button } = controls(image, scroller)
    button('放大图表', '展开', () => enlarge(image))
    const source = button('显示图表源码', '源码', () => {})
    source.onclick = (e) => {
      e.stopPropagation()
      pre.hidden = !pre.hidden
      source.setAttribute('aria-label', pre.hidden ? '显示图表源码' : '收起图表源码')
    }
    figure.append(bar, scroller)
    pre.before(figure)
  }
}
export function useDiagrams(html: string) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dom = ref.current
    if (!dom || !html.includes('language-mermaid')) return
    const task = new AbortController()
    const t = setTimeout(() => void diagrams(dom, task.signal), 140)
    return () => {
      clearTimeout(t)
      task.abort()
    }
  }, [html])
  return ref
}
