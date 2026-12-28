import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Writable, Readable } from 'node:stream'
import type { ScanLine } from '../core/pdf-layout'
import { scanLines } from './pdf-pages'

type Pending = { bytes: Uint8Array; resolve: (lines: ScanLine[]) => void; reject: (e: Error) => void }
type Process = ChildProcessByStdio<Writable, Readable, null>

// One native Vision request at a time. The renderer only encodes a visible
// scan at the head of its queue. Keep a hard cap here as well.
export class VisionPipe {
  private child?: Process
  private timer?: ReturnType<typeof setTimeout>
  private active?: Pending
  private queue: Pending[] = []
  constructor(
    private path: string,
    private args = ['--pipe'],
    private env?: NodeJS.ProcessEnv,
  ) {}
  recognize(bytes: Uint8Array) {
    return new Promise<ScanLine[]>((resolve, reject) => {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 40_000_000)
        return reject(Error('图片大小不适合识别'))
      if (this.queue.length >= 3) return reject(Error('正在识别其他页面，请稍后重试。'))
      this.queue.push({ bytes, resolve, reject })
      this.next()
    })
  }
  private next() {
    if (this.active || !this.queue.length) return
    clearTimeout(this.timer)
    this.active = this.queue.shift()!
    const child = this.child ?? this.start()
    const header = Buffer.alloc(4)
    header.writeUInt32BE(this.active.bytes.byteLength)
    this.timer = setTimeout(() => this.fail(child), 90000)
    child.stdin.write(header)
    child.stdin.write(this.active.bytes)
  }
  private start() {
    const child = (this.child = spawn(this.path, this.args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: this.env,
    }))
    const broken = () => this.fail(child)
    child.once('error', broken).once('close', broken)
    child.stdin.on('error', broken)
    child.stdout.on('error', broken)
    createInterface({ input: child.stdout }).on('line', (s) => {
      if (this.child !== child || !this.active) return
      try {
        if (s.length > 2_000_000) throw Error()
        const data = JSON.parse(s)
        if (data === null) this.active.reject(Error('本页图片未能识别，请重试。'))
        else this.active.resolve(scanLines(data))
      } catch {
        return broken()
      }
      this.active = undefined
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.close(), 120000)
      this.timer.unref()
      this.next()
    })
    return child
  }
  private fail(child: Process) {
    if (child !== this.child) return
    clearTimeout(this.timer)
    this.child = undefined
    this.active?.reject(Error('本地文字识别失败，请重试。'))
    this.active = undefined
    child.kill()
    this.next()
  }
  close() {
    for (const job of this.queue.splice(0)) job.reject(Error('已停止识别'))
    if (this.child) this.fail(this.child)
  }
}

// A missed glyph is particularly noticeable when dragging over a short title.
// Only re-read lines with more room than the detected number of Han glyphs.
// The optional local proofreader may insert omitted glyphs, never move boxes,
// delete a word, replace the line or hold up an ordinary page of prose.
export async function verifyCaptions(
  source: ScanLine[],
  bytes: Uint8Array,
  read: (data: Uint8Array) => Promise<ScanLine[]>,
) {
  if (!source.length || source.length > 12 || bytes.length < 24) return source
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!png.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))) return source
  const w = png.readUInt32BE(16),
    h = png.readUInt32BE(20)
  if (!w || !h || w * h > 20_000_000) return source
  const picks = source.filter(({ box: [x, y, a, b], text }) => {
    if (!/^[\u3400-\u9fff]{3,18}$/u.test(text)) return false
    const extra = ((a - x) * w) / ((b - y) * h) - text.length
    return extra > 0.58 && extra <= 2.8
  })
  if (!picks.length) return source
  const alternatives = await read(Buffer.concat([Buffer.from(JSON.stringify(picks) + '\n'), png])).catch(
    () => [],
  )
  if (alternatives.length !== picks.length) return source
  return source.map((row) => {
    const i = picks.indexOf(row)
    if (i < 0) return row
    const { text, box } = alternatives[i]
    const extra = text.length - row.text.length
    if (extra < 1 || extra > 2 || box.some((x, j) => x !== row.box[j]) || !/^[\u3400-\u9fff]+$/u.test(text))
      return row
    let at = 0
    for (const c of text) if (c === row.text[at]) at++
    return at === row.text.length ? { ...row, text } : row
  })
}

export function pageVision(helper: string, assets: string, kit: string) {
  const primary = new VisionPipe(helper)
  const root = join(kit, 'mineru')
  const python = join(root, '.venv/bin/python')
  const home = join(root, 'home')
  const weights = join(home, 'models/MinerU-4_models_onnx/OCR/paddleocr')
  const proof = join(assets, 'proof.py')
  const secondary = [
    python,
    proof,
    join(weights, 'ch_PP-OCRv6_small_rec_infer.onnx'),
    join(weights, 'ch_PP-OCRv6_small_rec_inference.yml'),
  ].every((x) => existsSync(x))
    ? new VisionPipe(python, ['-I', '-B', '-u', proof, '--live', weights], {
        PATH: '/usr/bin:/bin',
        HOME: home,
        LANG: 'en_US.UTF-8',
        HF_HUB_OFFLINE: '1',
        DO_NOT_TRACK: '1',
        MINERU_TELEMETRY_DISABLED: '1',
      })
    : undefined
  return {
    async recognize(bytes: Uint8Array) {
      const lines = await primary.recognize(bytes)
      return secondary ? verifyCaptions(lines, bytes, (data) => secondary.recognize(data)) : lines
    },
    close() {
      primary.close()
      secondary?.close()
    },
  }
}
