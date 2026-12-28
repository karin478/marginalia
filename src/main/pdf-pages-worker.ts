// Read only the local, explicitly associated conversion. Images are not
// decompressed. Missing, duplicated or reordered page markers fail closed.
import { parentPort, workerData } from 'node:worker_threads'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { DOMParser, type Element, type Node } from '@xmldom/xmldom'
import { Reader, TextWriter, ZipReader } from '@zip.js/zip.js'

type Job = { path: string; id: string; size: number; count: number }
class Source extends Reader<FileHandle> {
  constructor(
    private handle: FileHandle,
    size: number,
  ) {
    super(handle)
    this.size = size
  }
  async readUint8Array(offset: number, length: number) {
    const data = Buffer.alloc(length)
    let at = 0
    while (at < length) {
      const { bytesRead } = await this.handle.read(data, at, length - at, offset + at)
      if (!bytesRead) throw Error('Incomplete archive')
      at += bytesRead
    }
    return data
  }
}
const blocks = new Set(
  'p div section header article h1 h2 h3 h4 h5 h6 blockquote aside li dl dt dd pre table tr th td br figure figcaption'.split(
    ' ',
  ),
)
const skip = new Set(
  'script style link head noscript iframe object embed template button input video audio svg canvas form'.split(
    ' ',
  ),
)
type Page = { text: string; hasImage: boolean; hasBody: boolean }
function unpack(body: Element, pages: Page[], count: number) {
  let separate = false
  const walk = (n: Node, depth: number, heading = false) => {
    if (depth > 120) throw Error('Nested XML')
    if (n.nodeType === 3 || n.nodeType === 4) {
      const str = (n.nodeValue ?? '').replace(/[\t\r\n ]+/g, ' ')
      if (!pages.length || (separate && !str.trim())) return
      const page = pages[pages.length - 1]
      if (separate && page.text) page.text += '\n'
      page.text += str
      if (!heading && str.trim()) page.hasBody = true
      if (page.text.length > 120000) throw Error('Oversized page')
      separate = false
      return
    }
    if (n.nodeType !== 1) return
    const el = n as Element,
      name = el.localName ?? ''
    if (skip.has(name) || el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return
    if (
      el.getAttribute('role') === 'doc-pagebreak' ||
      el.getAttribute('epub:type')?.split(/\s+/).includes('pagebreak')
    ) {
      const p = pages.length + 1
      if (
        p > count ||
        el.getAttribute('id') !== 'p' + String(p).padStart(4, '0') ||
        el.getAttribute('title') !== String(p)
      )
        throw Error('Ambiguous page')
      pages.push({ text: '', hasImage: false, hasBody: false })
      separate = true
      return
    }
    if (name === 'a' && /^(?:查看原页|View original)$/.test(el.textContent?.trim() ?? '')) return
    if (name === 'img' && pages.length) pages[pages.length - 1].hasImage = true
    const block = blocks.has(name)
    if (block) separate = true
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c, depth + 1, heading || /^h[1-6]$/.test(name))
    if (block) separate = true
  }
  walk(body, 0)
}
async function parse(job: Job) {
  const file = await open(job.path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size !== job.size) throw Error('Changed source')
    const digest = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk)
    if (digest.digest('hex') !== job.id) throw Error('Book mismatch')
    const zip = new ZipReader(new Source(file, job.size), { useWebWorkers: false })
    try {
      const entries = await zip.getEntries()
      if (entries.length > 50000) throw Error('Oversized archive')
      const paths = new Map(entries.filter((e) => !e.directory).map((e) => [e.filename, e]))
      let remaining = 64_000_000
      const read = async (p: string) => {
        const entry = paths.get(p)
        if (
          !entry ||
          entry.encrypted ||
          entry.uncompressedSize > 8_000_000 ||
          (remaining -= entry.uncompressedSize) < 0
        )
          throw Error('Unsupported book')
        const text = await entry.getData(new TextWriter(), { checkSignature: true })
        if (/<!ENTITY\b/i.test(text)) throw Error('Unsupported XML')
        return new DOMParser({
          onError(level) {
            if (level !== 'warning') throw Error('Invalid XML')
          },
        }).parseFromString(text, 'application/xml')
      }
      const container = await read('META-INF/container.xml')
      const path = container.getElementsByTagNameNS('*', 'rootfile').item(0)?.getAttribute('full-path')
      if (!path) throw Error('Missing manifest')
      const opf = await read(path)
      const manifest = new Map(
        Array.from(opf.getElementsByTagNameNS('*', 'item')).map((el) => [
          el.getAttribute('id'),
          el.getAttribute('href'),
        ]),
      )
      const pages: Page[] = []
      for (const ref of Array.from(opf.getElementsByTagNameNS('*', 'itemref'))) {
        const href = manifest.get(ref.getAttribute('idref'))
        // Numbered appendix chapters still carry original page markers.
        // Nonlinear refNNNN image duplicates and other extras never do.
        if (ref.getAttribute('linear') === 'no' && !/^c\d{4,}\.xhtml$/.test(href ?? '')) continue
        if (!href || !/^[\w./-]+\.xhtml$/.test(href) || href.includes('..')) throw Error('Missing spine')
        const doc = await read(posix.join(posix.dirname(path), href))
        const body = doc.getElementsByTagNameNS('*', 'body').item(0)
        if (!body) throw Error('Missing body')
        unpack(body, pages, job.count)
      }
      if (pages.length !== job.count) throw Error('Missing page')
      // Some legacy conversions kept only an h1 above a bitmap of the
      // whole index or notes page. Prefer the PDF's own OCR on such pages.
      return pages.map((p) => (p.hasImage && !p.hasBody ? '' : p.text.trim()))
    } finally {
      await zip.close()
    }
  } finally {
    await file.close()
  }
}
parse(workerData).then(
  (pages) => parentPort!.postMessage(pages),
  () => parentPort!.postMessage(null),
)
