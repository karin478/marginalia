type Resolve = (uri: string) => Promise<string | null>
const svgNS = 'http://www.w3.org/2000/svg'
const stripExternal = (css: string) =>
  css.replace(/@import[^;]*(?:;|$)/gi, '').replace(/url\((?!\s*['"]?#)[^)]*\)/gi, 'none')
export async function rasterSource(svg: Element, resolve: Resolve) {
  const copy = svg.cloneNode(true) as Element
  const dangerous = new Set([
    'script',
    'foreignobject',
    'iframe',
    'object',
    'embed',
    'animate',
    'animatetransform',
    'animatemotion',
    'set',
    'audio',
    'video',
    'handler',
  ])
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    const name = node.localName.toLowerCase()
    if (dangerous.has(name) || node.namespaceURI !== svgNS) {
      node.remove()
      continue
    }
    if (name === 'style') node.textContent = stripExternal(node.textContent ?? '')
    for (const attr of [...node.attributes]) {
      const key = attr.localName.toLowerCase(),
        value = attr.value.trim()
      if (key.startsWith('on') || key === 'base' || key === 'src') node.removeAttributeNode(attr)
      else if (key === 'href' && !value.startsWith('#')) {
        let safe: string | null = null
        if (name === 'image') {
          if (/^data:image\/(png|gif|webp|jpeg);base64,/i.test(value)) safe = value
          else if (!/^[a-z][\w+.-]*:|^\/\//i.test(value)) safe = await resolve(value)
        }
        if (!safe) node.removeAttributeNode(attr)
        else attr.value = safe
      } else if (key === 'style' || value.includes('url(')) attr.value = stripExternal(value)
    }
  }
  const view = copy.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
  if (view && view.length === 4 && view[2] > 0 && view[3] > 0) {
    copy.setAttribute('width', String(Math.min(4096, Math.round(view[2]))))
    copy.setAttribute('height', String(Math.min(4096, Math.round(view[3]))))
  }
  const data = new window.XMLSerializer().serializeToString(copy)
  const text = Array.from(copy.querySelectorAll('text'))
    .map((el) => el.textContent?.trim())
    .filter(Boolean)
    .join('\n')
  return { data, text }
}
export async function imageDocument(
  doc: Document,
  render: boolean,
  resolve: Resolve,
  url: (i: number, s: string) => string,
) {
  let result = doc
  const graphics = [...doc.querySelectorAll('svg')].filter((s) => !s.parentElement?.closest('svg'))
  for (const [i, svg] of graphics.entries()) {
    const { data, text } = await rasterSource(svg, render ? resolve : async () => null)
    if (svg.isSameNode(doc.documentElement)) result = document.implementation.createHTMLDocument('')
    const figure = result.createElement('figure')
    if (render) {
      const img = result.createElement('img')
      img.setAttribute('src', url(i, data))
      img.setAttribute('alt', '书中图页')
      figure.append(img)
    }
    if (text) {
      const cap = result.createElement('figcaption')
      cap.textContent = text
      figure.append(cap)
    }
    if (svg.isSameNode(doc.documentElement)) result.body.append(figure)
    else svg.replaceWith(figure)
  }
  return result
}
export function rasterURL(blob: Blob): Promise<string | null> {
  if (!blob || blob.size > 20_000_000) return Promise.resolve(null)
  const reader = new FileReader()
  return new Promise((r) => {
    reader.onerror = () => r(null)
    reader.onload = () => r(typeof reader.result === 'string' ? reader.result : null)
    reader.readAsDataURL(blob)
  })
}
