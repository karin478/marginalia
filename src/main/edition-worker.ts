// Normalize only the translated copy. The external command may use EbookLib
// to reconstruct a book, which drops the TOC title and copies IDs into both
// halves of parallel text. Keep the original fragment as the link target.
import { parentPort, workerData } from 'node:worker_threads'
import { constants, openAsBlob } from 'node:fs'
import { copyFile, open } from 'node:fs/promises'
import { basename } from 'node:path'
import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom'
import { BlobReader, TextReader, TextWriter, ZipReader, ZipWriter, type FileEntry } from '@zip.js/zip.js'
import type { TranslationMode } from '../core/types'

type Job = { input: string; output: string; mode: TranslationMode }
const xml = 'http://www.w3.org/XML/1998/namespace'
const dc = 'http://purl.org/dc/elements/1.1/'
const chinese = (el: Element) => {
  if (/^zh\b/i.test(el.getAttribute('lang') || el.getAttributeNS(xml, 'lang') || '')) return false
  el.setAttribute('lang', 'zh-Hans')
  el.setAttributeNS(xml, 'xml:lang', 'zh-Hans')
  return true
}

function repair(source: string, job: Job) {
  // Do not load external definitions. Restrict changes to well-formed XML.
  if (/<!ENTITY\b/i.test(source)) return
  let doc
  try {
    doc = new DOMParser({
      onError(level) {
        if (level !== 'warning') throw Error('Invalid XML')
      },
    }).parseFromString(source, 'application/xml')
  } catch {
    // Older books may use HTML entities or unclosed elements. The original
    // entry is still readable as HTML. Only skip this optional XML repair.
    return
  }
  const root = doc.documentElement
  if (!root || !['package', 'html'].includes(root.localName || '')) return
  const opf = root.localName === 'package'
  const ids = new Set<string>()
  let changed = false
  for (const node of Array.from(doc.getElementsByTagName('*'))) {
    const id = node.getAttribute('id')
    if (id) {
      if (ids.has(id) && (!opf || node.localName === 'identifier')) {
        node.removeAttribute('id')
        changed = true
      }
      ids.add(id)
    }
    if (!opf && node.hasAttribute('data-bt-dim')) {
      // dim_zh appends these declarations to the existing style. Never
      // promote untrusted data-bt-orig-style text to active inline CSS.
      const current = node.getAttribute('style') || ''
      const original = node.getAttribute('data-bt-orig-style') || ''
      const suffix = /font-size:\s*0\.\d+em;\s*color:\s*#[0-9a-f]{3};\s*opacity:\s*0\.\d+;?\s*$/i
      const kept = current.replace(suffix, '').trim()
      if (kept) node.setAttribute('style', kept === original + ';' ? original : kept)
      else node.removeAttribute('style')
      node.removeAttribute('data-bt-dim')
      node.removeAttribute('data-bt-orig-style')
      node.setAttribute('data-yebian-translation', '1')
      chinese(node)
      changed = true
    }
  }
  if (opf) {
    const languages = Array.from(doc.getElementsByTagNameNS(dc, 'language'))
    if (languages.length && !languages.some((n) => /^zh\b/i.test(n.textContent?.trim() || ''))) {
      const language = languages[0]
      if (job.mode === 'bilingual') {
        const zh = language.cloneNode(false) as Element
        zh.removeAttribute('id')
        zh.textContent = 'zh-Hans'
        language.parentNode!.insertBefore(zh, language.nextSibling)
      } else language.textContent = 'zh-Hans'
      changed = true
    }
    const label = /^《(.+)》[（(](?:中文|双语)/.exec(basename(job.input))?.[1]
    const title = doc.getElementsByTagNameNS(dc, 'title').item(0)
    if (label && title && /[\u3400-\u9fff]/.test(label)) {
      const localized = label + (job.mode === 'bilingual' ? ' · 双语' : ' · 中文')
      if (title.textContent !== localized) {
        title.textContent = localized
        changed = true
      }
    }
  } else {
    if (job.mode === 'chinese' && chinese(root)) changed = true
    for (const nav of Array.from(doc.getElementsByTagNameNS('*', 'nav'))) {
      if (
        nav.getAttribute('role') !== 'doc-toc' &&
        !nav.getAttribute('epub:type')?.split(/\s+/).includes('toc')
      )
        continue
      const heading = Array.from(nav.getElementsByTagName('*')).find((e) =>
        /^h[1-6]$/.test(e.localName || ''),
      )
      for (const field of [doc.getElementsByTagNameNS('*', 'title').item(0), heading]) {
        if (field && !field.textContent?.trim() && !field.getElementsByTagName('*').length) {
          field.textContent = '目录'
          changed = true
        }
      }
    }
  }
  if (changed) return new XMLSerializer().serializeToString(doc)
}

async function normalize(job: Job) {
  const archive = new ZipReader(new BlobReader(await openAsBlob(job.input)), { useWebWorkers: false })
  let file: Awaited<ReturnType<typeof open>> | undefined
  try {
    const entries = (await archive.getEntries()).filter(
      (f): f is FileEntry => !f.directory && f.filename !== 'mimetype',
    )
    let writer: ZipWriter<unknown> | undefined
    let at = 0
    // Copy compressed image/font data directly without buffering a whole book.
    const copyUntil = async (end: number) => {
      while (at < end) {
        const entry = entries[at++]
        if (entry.encrypted) throw Error('Encrypted translation')
        const pipe = new TransformStream<Uint8Array, Uint8Array>()
        await Promise.all([
          entry.getData(pipe.writable, { passThrough: true }),
          writer!.add(entry.filename, pipe.readable, {
            passThrough: true,
            compressionMethod: entry.compressionMethod,
            signature: entry.signature,
            uncompressedSize: entry.uncompressedSize,
          }),
        ])
      }
    }
    for (const [i, entry] of entries.entries()) {
      if (!/\.(?:opf|x?html?)$/i.test(entry.filename) || entry.uncompressedSize > 16_000_000) continue
      const input = await entry.getData(new TextWriter(), { checkSignature: true })
      if (!/^\s*(?:<\?xml[^>]+>\s*)?(?:<!DOCTYPE[^>]+>\s*)?<(?:\w+:)?(?:package|html)\b/i.test(input))
        continue
      const fixed = repair(input, job)
      if (!fixed) continue
      if (!writer) {
        file = await open(job.output, 'wx', 0o600)
        writer = new ZipWriter(new WritableStream<Uint8Array>({ write: (chunk) => file!.writeFile(chunk) }), {
          useWebWorkers: false,
          extendedTimestamp: false,
        })
        await writer.add('mimetype', new TextReader('application/epub+zip'), {
          level: 0,
          dataDescriptor: false,
        })
      }
      await copyUntil(i)
      await writer.add(entry.filename, new TextReader(fixed))
      at = i + 1
    }
    if (!writer) return await copyFile(job.input, job.output, constants.COPYFILE_EXCL)
    await copyUntil(entries.length)
    await writer.close()
  } finally {
    await file?.close()
    await archive.close()
  }
}

normalize(workerData).then(
  () => parentPort!.postMessage(true),
  () => parentPort!.postMessage(false),
)
