import type { Passage } from '../core/types'
import { quoteChecks, citedPassage } from '../core/provenance'
import createPurify from 'dompurify'
import { passiveMath, shieldFormulas } from './formula'
import { marked } from 'marked'
import { parseReaderUrl } from '../core/links'
const blocks = new Set(
  'p div section main article header footer h1 h2 h3 h4 h5 h6 address figure figcaption blockquote aside li dd dt ul ol dl pre table tr th td hr br'.split(
    ' ',
  ),
)
const allowed = new Set([
  ...blocks,
  ...'a em i small strong b u del s q cite sup sub mark ruby rt rp bdi bdo kbd code var samp abbr span time img caption tbody thead tfoot'.split(
    ' ',
  ),
])
const skip = new Set(
  'head script style link meta frame iframe noscript object embed applet template form input button textarea video audio canvas base source'.split(
    ' ',
  ),
)

// Only create known elements in the app document. No ebook attributes become
// executable URLs, IDs, classes or CSS, even before we fetch embedded images.
export function cleanDocument(doc: Document) {
  const root = document.createElement('div')
  const copy = (src: Node, dst: HTMLElement, depth: number, pre = false) => {
    if (depth > 100) return
    if (src.nodeType === 3) {
      let str = src.nodeValue || ''
      if (!pre) {
        if (!str.trim() && /[\r\n]/.test(str)) {
          const inline = (n: Node | null) =>
            !!n &&
            (n.nodeType === 3 || (n.nodeType === 1 && !blocks.has((n as Element).localName.toLowerCase())))
          if (!inline(src.previousSibling) || !inline(src.nextSibling)) return
        }
        str = str.replace(/[\t\r\n ]+/g, ' ')
      }
      if (str) dst.append(document.createTextNode(str))
      return
    }
    if (src.nodeType !== 1) return
    const old = src as Element
    let name = old.localName.toLowerCase().split(':').pop()!
    if (skip.has(name) || old.hasAttribute('hidden')) return
    if (name === 'math') {
      const math = passiveMath(old)
      if (math) dst.append(math)
      return
    }
    if (name === 'image') name = 'img'
    let el = dst
    if (allowed.has(name)) {
      el = document.createElement(name)
      if (name === 'code' && old.classList.contains('language-mermaid')) el.className = 'language-mermaid'
      if (
        /^(p|h[1-6])$/.test(name) &&
        (old.getAttribute('data-yebian-translation') === '1' || old.hasAttribute('data-bt-dim'))
      )
        el.dataset.translation = '1'
      if (name === 'aside' && old.classList.contains('sidenote')) el.dataset.marginNote = '1'
      const id = old.getAttribute('id') || old.getAttribute('name')
      if (id) el.dataset.anchor = id
      const semantics = [old.getAttribute('epub:type'), old.getAttribute('role')].join(' ').split(/\s+/)
      if (semantics.some((s) => /^(doc-)?(footnote|endnote|rearnote)$/.test(s))) el.dataset.noteBody = '1'
      if (semantics.some((s) => /^(doc-)?backlink$/.test(s))) el.dataset.noteBack = '1'
      const dir = old.getAttribute('dir')
      if (dir === 'rtl' || dir === 'ltr') el.dir = dir
      if (name === 'img') {
        const path =
          old.getAttribute('src') || old.getAttribute('href') || old.getAttribute('xlink:href') || ''
        if (
          !path ||
          (/^(?:\/\/|[a-z][\w+.-]*:)/i.test(path.trim()) &&
            !/^(blob:|data:image\/(?:jpeg|png|webp|gif);base64,)/.test(path))
        )
          return
        el.dataset.asset = path
        el.setAttribute('alt', old.getAttribute('alt') || '书中插图')
      }
      if (name === 'a') {
        const href = old.getAttribute('href') || ''
        if (
          (href && !/^(?:\/\/|[a-z][\w+.-]*:)/i.test(href.trim())) ||
          /^(?:kindle:pos:|filepos:)/i.test(href)
        ) {
          el.dataset.jump = href
          if (
            semantics.some((s) => s === 'doc-noteref' || s === 'noteref') ||
            (href.includes('#') &&
              (old.closest('sup') || old.querySelector('sup') || /#(?:fn|note|endnote)[_-]?\d+$/i.test(href)))
          )
            el.dataset.noteRef = '1'
          el.tabIndex = 0
          el.setAttribute('role', 'link')
        }
      }
      if (name === 'td' || name === 'th')
        for (const attr of ['colspan', 'rowspan']) {
          const size = Number(old.getAttribute(attr))
          if (size > 1 && size <= 100) el.setAttribute(attr, String(size))
        }
      dst.append(el)
    }
    for (const child of src.childNodes) copy(child, el, depth + 1, pre || name === 'pre')
  }
  for (const n of (doc.body ?? doc.documentElement).childNodes) copy(n, root, 0)
  return root
}
export function textMap(root: HTMLElement) {
  const runs: { node: Text; start: number; end: number }[] = []
  let text = '',
    separator = false
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const t = n as Text
      if (!t.length) return
      if (separator && text && !text.endsWith('\n')) text += '\n'
      separator = false
      const start = text.length
      text += t.data
      runs.push({ node: t, start, end: text.length })
    } else {
      const block = blocks.has((n as Element).localName)
      if (block) separator = true
      for (const c of n.childNodes) walk(c)
      if (block) separator = true
    }
  }
  walk(root)
  const range = (start: number, end: number) => {
    if (!runs.length) return null
    const a = runs.find((x) => x.end > start) ?? runs.at(-1)!
    const b = runs.find((x) => x.end >= end) ?? runs.at(-1)!
    const r = document.createRange()
    r.setStart(a.node, Math.min(a.node.length, Math.max(0, start - a.start)))
    r.setEnd(b.node, Math.min(b.node.length, Math.max(0, end - b.start)))
    return r
  }
  const location = (n: Node, offset: number) => {
    const exact = runs.find((x) => x.node === n)
    if (exact) return exact.start + offset
    const point = document.createRange()
    point.setStart(n, offset)
    point.collapse(true)
    return runs.find((r) => point.comparePoint(r.node, 0) >= 0)?.start ?? text.length
  }
  const offsets = (r: Range): [number, number] => [
    location(r.startContainer, r.startOffset),
    location(r.endContainer, r.endOffset),
  ]
  return { text, range, offsets, location, runs, tables: !!root.querySelector('table') }
}
export type TextMap = ReturnType<typeof textMap>
export function elementPassage(
  map: TextMap,
  node: Element,
  section: number,
  title: string,
  excludeReturn = false,
): Passage | null {
  const r = document.createRange()
  r.selectNodeContents(node)
  let [start, end] = map.offsets(r)
  if (excludeReturn) {
    for (const link of node.querySelectorAll('[data-note-back]')) {
      const a = map.location(link, 0)
      const b = a + (link.textContent?.length ?? 0)
      if (!map.text.slice(start, a).trim()) start = b
      else if (!map.text.slice(b, end).trim()) end = a
    }
  }
  const original = map.text.slice(start, end)
  const text = original.trim()
  if (!text) return null
  start += original.length - original.trimStart().length
  return { section, title, start, end: start + text.length, text }
}
export function noteTarget(root: HTMLElement, id: string, section: number, title: string) {
  const anchor = [...root.querySelectorAll<HTMLElement>('[data-anchor]')].find(
    (el) => el.dataset.anchor === id,
  )
  if (!anchor) return null
  const block = anchor.closest('[data-note-body]') ?? anchor.closest('aside,li,p,dd,blockquote') ?? anchor
  const found = elementPassage(textMap(root), block, section, title, true)
  return found && found.text.length <= 6000 ? found : null
}
function markdownContent(raw: string, total: number, journal = false) {
  const internal = new WeakMap<Node, string>()
  const purify = createPurify(window)
  purify.addHook('uponSanitizeAttribute', (node, data) => {
    if (journal && node.nodeName === 'A' && data.attrName === 'href' && parseReaderUrl(data.attrValue)) {
      internal.set(node, data.attrValue)
    }
    if (node.nodeName === 'CODE' && data.attrName === 'class' && data.attrValue === 'language-mermaid')
      data.forceKeepAttr = true
  })
  const formula = shieldFormulas(raw)
  const html = marked.parse(formula.text, { async: false, breaks: true })
  const root = document.createElement('div')
  root.append(
    purify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: (
        (journal ? 'a ' : '') +
        'p span b strong em i code pre h1 h2 h3 h4 h5 h6 hr br ul ol li blockquote del table tr td th thead tbody'
      ).split(' '),
      ALLOWED_ATTR: [],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    }) ?? '',
  )
  // Only an already validated book range may turn into a button. No link
  // attributes, raw buttons or external URLs survive the sanitizer.
  if (journal)
    for (const link of root.querySelectorAll('a')) {
      const url = internal.get(link)
      if (!url) {
        link.replaceWith(...link.childNodes)
        continue
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.reader = url
      button.textContent = link.textContent || '回到原文'
      button.title = '核对原文'
      link.replaceWith(button)
    }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  // Measure the same sanitized text the reader sees, across inline emphasis.
  // Code examples and formula placeholders cannot be source markers.
  let prose = ''
  let block: Element | null = null
  for (const n of nodes) {
    const verbatim = !!n.parentElement?.closest('code,pre')
    const parent = n.parentElement?.closest('p,li,td,th,blockquote,h1,h2,h3,h4,h5,h6') ?? null
    if (parent !== block) prose += '\uFFFC'
    block = parent
    const offset = prose.length
    prose += verbatim ? '\uFFFC' : n.data
    const matches = n.data.matchAll(/\[(\d{1,3})\]|\ue104(\d{1,3})\ue105/g)
    const frag = document.createDocumentFragment()
    let last = 0
    for (const m of matches) {
      if (m[2] !== undefined) {
        const elem = formula.render(+m[2], verbatim)
        if (elem) {
          frag.append(n.data.slice(last, m.index), elem)
          last = m.index! + m[0].length
        }
        continue
      }
      if (verbatim || +m[1] < 1 || +m[1] > total) continue
      const b = document.createElement('button')
      b.dataset.cite = m[1]
      b.dataset.at = String(offset + m.index!)
      b.textContent = m[1]
      b.setAttribute('aria-label', '查看引文 ' + m[1])
      frag.append(n.data.slice(last, m.index), b)
      last = m.index! + m[0].length
    }
    if (last) {
      frag.append(n.data.slice(last))
      n.replaceWith(frag)
    }
  }
  return { html: root.innerHTML, prose }
}
export function safeMarkdown(raw: string, total: number, journal = false) {
  return markdownContent(raw, total, journal).html
}
export function renderAnswer(raw: string, refs: Passage[]) {
  const { html, prose } = markdownContent(raw, refs.length)
  const checks = quoteChecks(prose, refs)
  const invalid = [
    ...new Set(
      Array.from(prose.matchAll(/\[(\d+)\]/g), (m) => +m[1]).filter((n) => n < 1 || n > refs.length),
    ),
  ]
  const resolve = (target: Element) => {
    const b = target.closest<HTMLElement>('button[data-cite][data-at]')
    if (!b) return
    return citedPassage(Number(b.dataset.cite), refs, checks, Number(b.dataset.at))
  }
  return { html, checks, invalid, resolve }
}
export function plainRoot(text: string) {
  const root = document.createElement('div')
  for (const line of text.split('\n')) {
    const p = document.createElement('p')
    p.textContent = line
    root.append(p)
  }
  return root
}
