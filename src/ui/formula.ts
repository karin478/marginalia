import { renderToString } from 'katex'

const mathNamespace = 'http://www.w3.org/1998/Math/MathML'
const allowed = new Set(
  'math mrow mn mi mo ms mtext mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup mmultiscripts munder mover munderover mtable mtr mtd mspace mprescripts none'.split(
    ' ',
  ),
)
const local = (e: Element) => e.localName.toLowerCase().split(':').at(-1)!

// Both EPUB math and KaTeX output are rebuilt with the same structural
// allowlist. Never keep embedded HTML, link attributes or annotation text.
export function passiveMath(source: Element) {
  const build = (el: Element, depth = 0): Element | null => {
    if (depth > 70) return null
    const name = local(el)
    if (name === 'semantics') return el.firstElementChild ? build(el.firstElementChild, depth + 1) : null
    if (!allowed.has(name)) return null
    const next = document.createElementNS(mathNamespace, name)
    if (name === 'math' && el.getAttribute('display') === 'block') next.setAttribute('display', 'block')
    for (const part of el.childNodes) {
      if (part.nodeType === 3) {
        if (part.nodeValue?.trim() || name === 'mtext')
          next.append(document.createTextNode(part.nodeValue ?? ''))
      } else if (part.nodeType === 1) {
        const content = build(part as Element, depth + 1)
        if (content) next.append(content)
      }
    }
    return next
  }
  const math = build(source)
  if (!math) return null
  const frame = document.createElement('span')
  frame.className = math.getAttribute('display') === 'block' ? 'equation display' : 'equation'
  frame.append(math)
  return frame
}

export function shieldFormulas(raw: string) {
  const formulas: { original: string; tex: string; block: boolean }[] = []
  // Ignore inline and fenced code, and currency (space before closing dollar).
  const delimited =
    /\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|\x60[^\x60\n]*\x60|\\\[([\s\S]{1,2400}?)\\\]|\\\((.{1,1600}?)\\\)|\$\$([\s\S]{1,2400}?)\$\$|(?<![\\$])\$(?!\s|\$)([^$\n\x60]{1,1200}?)(?<!\s)\$(?![\d$])/g
  const text = raw.replace(delimited, (original, bracket, round, block, inline) => {
    const tex = bracket ?? round ?? block ?? inline
    if (!tex || formulas.length >= 80) return original
    if (inline && /^\d[\d,. ]*$/.test(tex)) return original
    const i = formulas.push({ original, tex, block: !!(block || bracket) }) - 1
    return '\ue104' + i + '\ue105'
  })
  const render = (i: number, verbatim: boolean) => {
    const spec = formulas[i]
    if (!spec) return null
    if (!verbatim)
      try {
        const body = renderToString(spec.tex, {
          output: 'mathml',
          displayMode: spec.block,
          trust: false,
          strict: 'error',
          throwOnError: true,
          maxSize: 15,
          maxExpand: 200,
        })
        const src = new DOMParser().parseFromString(body, 'text/html').querySelector('math')
        if (src) {
          const math = passiveMath(src)
          if (math) return math
        }
      } catch {
        // Streaming or unsupported TeX remains literal until it can be parsed.
      }
    return document.createTextNode(spec.original)
  }
  return { text, render }
}
