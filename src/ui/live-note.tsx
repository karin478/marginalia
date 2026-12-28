import { useLayoutEffect, useRef, type RefObject } from 'react'
import { EditorState, StateEffect, StateField, Transaction, type Range } from '@codemirror/state'
import {
  EditorView,
  ViewPlugin,
  WidgetType,
  Decoration,
  keymap,
  placeholder,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { itemAt, itemLink, pageEmbed, type JournalItem } from '../core/journal'
import { parseReaderUrl } from '../core/links'
import { safeMarkdown } from './text'
import { shieldFormulas } from './formula'
import { diagrams } from './diagrams'
import { useLive } from './components'

export type NoteEditor = Pick<
  HTMLTextAreaElement,
  | 'focus'
  | 'scrollHeight'
  | 'clientHeight'
  | 'scrollTop'
  | 'selectionStart'
  | 'selectionEnd'
  | 'value'
  | 'setSelectionRange'
>
type Actions = {
  open: (id: string) => void
  follow: (url: string) => void
  change: (body: string) => void
  limit: () => void
}
type Hooks = RefObject<Actions>
const changing = StateEffect.define<boolean>()
const sourceMode = StateEffect.define<boolean>()
const viewing = StateEffect.define<{ from: number; to: number }>()
const attachments = StateEffect.define<JournalItem[]>()
const stopMouse = (e: Event) => e.preventDefault()
const sourceAt = (view: EditorView, node: HTMLElement, offset = 0) => {
  const at = Math.min(view.state.doc.length, view.posAtDOM(node) + offset)
  view.dispatch({ selection: { anchor: at }, scrollIntoView: true })
  view.focus()
}

class Marker extends WidgetType {
  constructor(
    readonly label: string,
    readonly kind: 'bullet' | 'task' | 'formula',
  ) {
    super()
  }
  eq(w: Marker) {
    return w.kind === this.kind && w.label === this.label
  }
  toDOM(view: EditorView) {
    if (this.kind === 'task') {
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.className = 'live-check'
      box.checked = this.label !== '[ ]'
      box.setAttribute('aria-label', box.checked ? '取消完成' : '标记完成')
      box.onmousedown = stopMouse
      box.onclick = (e) => {
        e.stopPropagation()
        const from = view.posAtDOM(box)
        if (view.state.sliceDoc(from, from + 3) === this.label)
          view.dispatch({
            changes: { from: from + 1, to: from + 2, insert: box.checked ? 'x' : ' ' },
            userEvent: 'input.task',
          })
      }
      return box
    }
    const span = document.createElement('span')
    span.className = 'live-' + this.kind
    if (this.kind === 'bullet') {
      span.textContent = '•'
      return span
    }
    const math = shieldFormulas(this.label)
    span.append(math.render(0, false) ?? document.createTextNode(this.label))
    span.onmousedown = stopMouse
    span.onclick = () => sourceAt(view, span, 1)
    return span
  }
}
class Entry extends WidgetType {
  constructor(
    readonly name: string,
    readonly id: string,
    readonly kind: 'map' | 'board' | 'link',
    readonly actions: Hooks,
  ) {
    super()
  }
  eq(w: Entry) {
    return w.id === this.id && w.kind === this.kind && w.name === this.name
  }
  toDOM() {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'live-entry'
    b.textContent = this.name
    b.dataset.kind = this.kind
    if (this.kind === 'link') b.dataset.reader = this.id
    b.title = this.kind === 'link' ? '核对原文' : this.kind === 'map' ? '打开思维导图' : '打开白板'
    b.onmousedown = stopMouse
    b.onclick = (e) => {
      e.stopPropagation()
      if (this.kind === 'link') this.actions.current.follow(this.id)
      else this.actions.current.open(this.id)
    }
    return b
  }
}
// Use the same sanitized, local-only renderer as reading view. Blocks are widgets so
// that selecting their source never serializes rendered HTML back into the note.
class Block extends WidgetType {
  constructor(
    readonly source: string,
    readonly kind: string,
    readonly actions: Hooks,
  ) {
    super()
  }
  eq(w: Block) {
    return w.source === this.source && w.kind === this.kind
  }
  get estimatedHeight() {
    return this.kind === 'FencedCode' ? 146 : 90
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div')
    dom.className = 'live-block answer'
    const html = document.createElement('div')
    html.innerHTML = safeMarkdown(this.source, 0, true)
    dom.append(html)
    const edit = () => {
      const offset = this.kind === 'FencedCode' ? Math.max(0, this.source.indexOf('\n') + 1) : 0
      sourceAt(view, dom, offset)
    }
    dom.onmousedown = (e) => {
      if (!(e.target as Element).closest('button,img')) e.preventDefault()
    }
    dom.onclick = (e) => {
      const node = e.target as Element
      const link = node.closest<HTMLElement>('button[data-reader]')?.dataset.reader
      if (link && parseReaderUrl(link)) return this.actions.current.follow(link)
      if (!node.closest('.book-diagram,button')) edit()
    }
    if (this.kind === 'FencedCode') {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'live-edit-block'
      b.textContent = '编辑代码'
      b.onmousedown = stopMouse
      b.onclick = (e) => {
        e.stopPropagation()
        edit()
      }
      dom.prepend(b)
    }
    if (html.querySelector('code.language-mermaid')) {
      const abort = new AbortController()
      const timer = setTimeout(() => void diagrams(html, abort.signal), 100)
      const refresh = new ResizeObserver(() => view.requestMeasure())
      refresh.observe(dom)
      dispose.set(dom, () => {
        abort.abort()
        clearTimeout(timer)
        refresh.disconnect()
      })
    }
    return dom
  }
  destroy(dom: HTMLElement) {
    dispose.get(dom)?.()
  }
}
const dispose = new WeakMap<HTMLElement, () => void>()
type Scope = { from: number; to: number; active: boolean; items: JournalItem[]; raw: boolean }
type Rendered = Scope & { marks: DecorationSet }
const markerTags: Record<string, string> = {
  StrongEmphasis: 'strong',
  Emphasis: 'em',
  Strikethrough: 'del',
  InlineCode: 'code',
}
function decorate(state: EditorState, scope: Scope, actions: Hooks): Rendered {
  if (scope.raw) return { ...scope, marks: Decoration.none }
  const { doc } = state
  const sel = state.selection.main
  const begin = doc.lineAt(sel.from).from,
    end = doc.lineAt(sel.to).to
  const editing = (a: number, b: number) => scope.active && a <= end && b >= begin
  const out: Range<Decoration>[] = []
  const replace = (from: number, to: number, widget?: WidgetType, block = false) => {
    if (to > from) out.push(Decoration.replace({ widget, block, inclusive: block }).range(from, to))
  }
  const mark = (a: number, b: number, tagName: string, cls?: string) => {
    if (a < b) out.push(Decoration.mark({ tagName, class: cls }).range(a, b))
  }
  const styleLine = (pos: number, cls: string) =>
    out.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from))
  const text = (from: number, to: number) => doc.sliceString(from, to)
  const tree = syntaxTree(state)
  const a = Math.min(scope.from, doc.length),
    b = Math.min(scope.to, doc.length)
  const byFile = new Map(
    scope.items.flatMap(
      (x) =>
        [
          [x.file, x],
          [itemLink(x), x],
        ] as const,
    ),
  )
  const maths: { from: number; to: number }[] = []
  let mathIndex = 0
  const formula = /\$\$[^\n$]{1,2400}?\$\$|(?<![\\$])\$(?![\s$])[^$\n\x60]{1,1200}?(?<!\s)\$(?![\d$])/g
  const start = doc.lineAt(a).from
  for (const m of text(start, doc.lineAt(b).to).matchAll(formula)) {
    const from = start + m.index,
      to = from + m[0].length
    if (editing(from, to) || /^\$\d[\d,. ]*\$$/.test(m[0])) continue
    let code = false
    for (let p = tree.resolveInner(from, 1); p; p = p.parent!) {
      if (['InlineCode', 'CodeBlock', 'FencedCode', 'Table', 'Link', 'Image', 'HTMLBlock'].includes(p.name)) {
        code = true
        break
      }
    }
    if (!code) {
      replace(from, to, new Marker(m[0], 'formula'))
      maths.push({ from, to })
    }
  }
  tree.iterate({
    from: a,
    to: b,
    enter(n) {
      const { from, to, name } = n
      if (name === 'Document') return
      if (name === 'Table' || name === 'FencedCode' || name === 'CodeBlock' || name === 'HorizontalRule') {
        if (
          !editing(from, to) &&
          to - from <= 120000 &&
          doc.lineAt(from).from === from &&
          doc.lineAt(to).to === to
        ) {
          replace(from, to, new Block(text(from, to), name, actions), true)
        }
        return false
      }
      if (name === 'HTMLBlock' || name === 'HTMLTag') return false
      if (
        name === 'Paragraph' ||
        name === 'Blockquote' ||
        name === 'BulletList' ||
        name === 'OrderedList' ||
        name === 'ListItem' ||
        name === 'Task'
      )
        return
      if (/^ATXHeading[1-6]$|^SetextHeading[12]$/.test(name)) styleLine(from, 'live-h live-h' + name.at(-1))
      if (name === 'QuoteMark') styleLine(from, 'live-quote')
      if (editing(from, to)) return
      // Syntax nodes are visited in source order. Only suppress markers inside
      // known equations, never a later word following an unrelated currency sign.
      while (mathIndex < maths.length && maths[mathIndex].to <= from) mathIndex++
      const equation = maths[mathIndex]
      if (equation && from >= equation.from && to <= equation.to) return false
      if (name === 'HeaderMark' || name === 'QuoteMark') {
        let until = to
        if (to < doc.lineAt(from).to && /\s/.test(text(to, to + 1))) until++
        replace(from, until)
        return false
      }
      if (name === 'ListMark') {
        if (/^[*+-]$/.test(text(from, to))) {
          const task = /^\s+\[[ xX]\]/.test(text(to, Math.min(to + 6, doc.lineAt(from).to)))
          replace(
            from,
            task ? Math.min(to + 1, doc.lineAt(from).to) : to,
            task ? undefined : new Marker('', 'bullet'),
          )
        }
        return false
      }
      if (name === 'TaskMarker') {
        replace(from, to, new Marker(text(from, to), 'task'))
        return false
      }
      if (name === 'EmphasisMark' || name === 'CodeMark' || name === 'StrikethroughMark') {
        replace(from, to)
        return false
      }
      if (name === 'Escape') {
        replace(from, from + 1)
        return false
      }
      if (name === 'Image') {
        const match = pageEmbed(text(from, to))
        const item = match ? byFile.get(match.file) : undefined
        if (item) replace(from, to, new Entry(match?.label || item.name, item.id, item.kind, actions))
        return false
      }
      if (name === 'Link' && doc.lineAt(from).to >= to) {
        const url = n.node.getChild('URL')
        const labelEnd = n.node.getChildren('LinkMark')[1]?.from
        if (!url || !labelEnd) return false
        const href = text(url.from, url.to)
        if (parseReaderUrl(href))
          replace(from, to, new Entry(text(from + 1, labelEnd) || '回到原文', href, 'link', actions))
        else {
          replace(from, from + 1)
          mark(from + 1, labelEnd, 'span', 'live-url')
          replace(labelEnd, to)
        }
        return false
      }
      if (markerTags[name]) mark(from, to, markerTags[name])
    },
  })
  return { ...scope, marks: Decoration.set(out, true) }
}

// Keep block decorations in a direct state field (they change line heights) and
// restrict work on very long book notes to a generous margin around the viewport.
function preview(items: JournalItem[], actions: Hooks, raw: boolean) {
  const field = StateField.define<Rendered>({
    create(state) {
      return decorate(state, { from: 0, to: 16000, active: false, items, raw }, actions)
    },
    update(last, tr) {
      let next: Scope = last
      for (const effect of tr.effects) {
        if (effect.is(sourceMode)) next = { ...next, raw: effect.value }
        if (effect.is(changing)) next = { ...next, active: effect.value }
        if (effect.is(viewing)) next = { ...next, ...effect.value }
        if (effect.is(attachments)) next = { ...next, items: effect.value }
      }
      if (next === last && !tr.docChanged && syntaxTree(tr.startState) === syntaxTree(tr.state)) {
        if (!tr.selection || !last.active) return last
        const old = tr.startState.selection.main,
          sel = tr.state.selection.main
        if (
          tr.state.doc.lineAt(sel.from).from === tr.state.doc.lineAt(old.from).from &&
          tr.state.doc.lineAt(sel.to).to === tr.state.doc.lineAt(old.to).to
        )
          return last
      }
      return decorate(tr.state, next, actions)
    },
    provide: (field) => EditorView.decorations.from(field, (v) => v.marks),
  })
  const bounds = ViewPlugin.fromClass(
    class {
      frame = 0
      constructor(readonly view: EditorView) {
        this.refresh()
      }
      update(u: ViewUpdate) {
        if (u.viewportChanged || u.docChanged) this.refresh()
      }
      refresh() {
        if (this.frame) return
        this.frame = requestAnimationFrame(() => {
          this.frame = 0
          const { state, viewport } = this.view
          const prev = state.field(field)
          if (
            (prev.from > 0 && viewport.from < prev.from + 1024) ||
            (prev.to < state.doc.length && viewport.to > prev.to - 1024)
          )
            this.view.dispatch({
              effects: viewing.of({ from: Math.max(0, viewport.from - 5000), to: viewport.to + 7000 }),
            })
        })
      }
      destroy() {
        cancelAnimationFrame(this.frame)
      }
    },
  )
  return [
    field,
    EditorView.domEventHandlers({
      dblclick(event, view) {
        const mode = view.state.field(field)
        if (!mode.raw) return false
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        const id = pos == null ? undefined : itemAt(view.state.sliceDoc(), pos, mode.items)
        if (!id) return false
        actions.current.open(id)
        return true
      },
    }),
    EditorView.focusChangeEffect.of((_, on) => changing.of(on)),
    bounds,
  ]
}
const external = StateEffect.define<null>()
export function LiveNote({
  editor,
  body,
  items,
  source,
  ...options
}: Actions & {
  editor: RefObject<NoteEditor | null>
  body: string
  items: JournalItem[]
  source: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef<EditorView | null>(null)
  const hooks = useLive(options)
  const written = useRef(body)
  const known = useRef(items)
  const raw = useRef(source)
  useLayoutEffect(() => {
    const state = EditorState.create({
      doc: body,
      extensions: [
        history(),
        EditorState.tabSize.of(2),
        EditorView.lineWrapping,
        keymap.of([...historyKeymap, ...defaultKeymap]),
        markdown({ base: markdownLanguage }),
        preview(items, hooks, source),
        EditorView.contentAttributes.of({
          'aria-label': '本书长笔记',
          'aria-multiline': 'true',
          spellcheck: 'false',
          autocapitalize: 'off',
        }),
        placeholder('在这里写整本书的笔记…\n点到哪一行，就编辑哪一行。'),
        EditorState.changeFilter.of((tr) => {
          if (tr.docChanged && tr.newDoc.length > 4000000 && tr.newDoc.length > tr.startState.doc.length) {
            queueMicrotask(() => hooks.current.limit())
            return false
          }
          return true
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((t) => t.effects.some((e) => e.is(external)))) {
            written.current = u.state.sliceDoc()
            hooks.current.change(written.current)
          }
        }),
      ],
    })
    const view = new EditorView({ state, parent: host.current! })
    current.current = view
    editor.current = {
      focus: () => view.focus(),
      get value() {
        return written.current
      },
      get scrollHeight() {
        return view.scrollDOM.scrollHeight
      },
      get clientHeight() {
        return view.scrollDOM.clientHeight
      },
      get scrollTop() {
        return view.scrollDOM.scrollTop
      },
      set scrollTop(value: number) {
        view.scrollDOM.scrollTop = value
      },
      get selectionStart() {
        return view.state.selection.main.from
      },
      get selectionEnd() {
        return view.state.selection.main.to
      },
      setSelectionRange(start, end) {
        const at = (n: number | null) => Math.min(view.state.doc.length, Math.max(0, n ?? 0))
        const anchor = at(start),
          head = at(end)
        view.dispatch({
          selection: { anchor, head },
          effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
        })
      },
    }
    return () => {
      current.current = null
      editor.current = null
      view.destroy()
    }
  }, [])
  useLayoutEffect(() => {
    const view = current.current
    if (!view) return
    if (raw.current !== source) {
      raw.current = source
      view.dispatch({
        effects: [
          // Toolbar activation blurs the editor. Do not retain an old multi-line
          // selection as the active source range while focus is on the toolbar.
          sourceMode.of(source),
          changing.of(view.hasFocus),
          EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest' }),
        ],
      })
    }
    if (known.current !== items) {
      known.current = items
      view.dispatch({ effects: attachments.of(items) })
    }
    if (written.current !== body) {
      const old = view.state.sliceDoc(),
        next = body.replace(/\r\n?/g, '\n')
      written.current = body
      if (next === old) return
      let prefix = 0,
        tail = 0
      while (prefix < old.length && old[prefix] === next[prefix]) prefix++
      while (tail < Math.min(old.length, next.length) - prefix && old.at(-tail - 1) === next.at(-tail - 1))
        tail++
      const to = old.length - tail,
        insert = next.slice(prefix, next.length - tail)
      const caret = view.state.selection.main
      const select =
        caret.empty && caret.head === to && prefix === to ? { anchor: to + insert.length } : undefined
      view.dispatch({
        changes: { from: prefix, to, insert },
        selection: select,
        effects: external.of(null),
        annotations: Transaction.addToHistory.of(false),
      })
    }
  }, [body, items, source])
  return (
    <div
      ref={host}
      className="live-note"
      data-mode={source ? 'source' : 'live'}
      onKeyDown={(e) => e.stopPropagation()}
    />
  )
}
