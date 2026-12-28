import { constants, createWriteStream } from 'node:fs'
import { open, rm, link, unlink, lstat, copyFile, mkdir, readdir, utimes } from 'node:fs/promises'
import { bookTranslate, inspectEpub, type Translator } from './translate'
import { dirname, extname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import type { Book, ScanOptions, ScanProgress, ScanReport } from '../core/types'
import { conversionValue } from '../core/editions'
import { streamBookLimit, sameEdition } from '../core/types'
import type { Library } from './library'
import { scanOptions, scanEdition, scanReport } from './records'

export type ScanWorker = (job: {
  options: ScanOptions
  dir: string
  input: string
  output: string
  title: string
  author: string
  signal: AbortSignal
  progress: (progress: Omit<ScanProgress, 'source'>) => void
}) => Promise<ScanReport>

// All paths originate here or in a native save dialog. No path, command or
// arbitrary preferences cross the renderer bridge.
async function verifiedCopy(db: Library, b: Book, dest: string, signal?: AbortSignal) {
  const file = await open(join(db.books, b.id), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size !== b.size) throw Error('书库副本有变化，请重新导入原书。')
    const hash = createHash('sha256')
    await pipeline(
      file.createReadStream({ autoClose: false }),
      new Transform({
        transform(buf, _, next) {
          hash.update(buf)
          next(null, buf)
        },
      }),
      createWriteStream(dest, { flags: 'wx', mode: 0o600 }),
      { signal },
    )
    if (hash.digest('hex') !== b.id) throw Error('书库副本校验失败，请重新导入原书。')
  } finally {
    await file.close()
  }
}
export function editionForExport(db: Library, id: string) {
  const book = db.get(id)
  if (book.format !== 'EPUB' || book.archived || !book.scan) throw Error('请选择书架上的 EPUB 识别稿。')
  return book
}
export async function exportEdition(db: Library, id: string, dest: string) {
  const book = editionForExport(db, id)
  if (extname(dest).toLowerCase() !== '.epub') throw Error('请选择 .epub 文件名。')
  const stage = join(dirname(dest), '.marginalia-' + randomUUID())
  try {
    await verifiedCopy(db, book, stage)
    try {
      await link(stage, dest)
    } catch (error) {
      // USB readers formatted as FAT/exFAT do not necessarily support links.
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV'].includes(code)) throw error
      await copyFile(stage, dest, constants.COPYFILE_EXCL)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw Error('已有同名文件，请换个名字导出。')
    throw e
  } finally {
    await unlink(stage).catch(() => {})
  }
}
// Bind only on an explicit file-picker action. A normal import must not
// silently grant a downloaded EPUB access to another book's shared notes.
export async function attachEdition(db: Library, source: string, path: string) {
  const b = db.get(source)
  if (b.archived || b.format !== 'PDF' || extname(path).toLowerCase() !== '.epub')
    throw Error('请先打开原 PDF，再选择页边导出的 EPUB。')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  const stage = join(db.root, '.attach-' + randomUUID() + '.epub')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > streamBookLimit)
      throw Error('请选择不超过 2 GB 的 EPUB 文件。')
    await pipeline(
      file.createReadStream({ start: 0, end: stat.size - 1, autoClose: false }),
      createWriteStream(stage, { mode: 0o600, flags: 'wx' }),
    )
    const parsed = scanEdition.safeParse(await inspectEpub(stage, true))
    if (!parsed.success || parsed.data.translation)
      throw Error('缺少页边的原页记录。请选择新版页边从这本 PDF 转换的 EPUB。')
    const edition = parsed.data
    if (edition.source !== source || (b.count && edition.pages !== b.count))
      throw Error('原文件或页数不匹配。请切换到生成这份 EPUB 的 PDF。')
    if (db.get(source).archived) throw Error('请先恢复原书。')
    return await db.ingest(stage, false, edition)
  } finally {
    await file.close()
    await unlink(stage).catch(() => {})
  }
}
type Active = {
  preserve?: boolean
  source: string
  controller: AbortController
  importing: boolean
  finished: Promise<void>
}
export class ScanService {
  private active?: Active
  constructor(
    private db: Library,
    private run: ScanWorker,
    private notify: (p: ScanProgress) => void,
    private translate: Translator = bookTranslate(),
    private dock?: (fraction: number) => void,
  ) {}
  private cache(options: ScanOptions) {
    return join(
      this.db.root,
      'ConversionResume',
      createHash('sha256')
        .update('v2:' + JSON.stringify(options))
        .digest('hex'),
    )
  }
  async resumable(raw: unknown) {
    const parsed = scanOptions.safeParse(raw)
    if (!parsed.success) return false
    const base = this.cache(parsed.data)
    const valid = await this.validateCache(base).catch(() => false)
    if (!valid) return false
    const age = Date.now() - (await lstat(base)).mtimeMs
    if (age > 7 * 86400000) return false
    return (
      await Promise.all(
        ['work', 'translation'].map((name) =>
          lstat(join(base, name)).then(
            (s) => s.isDirectory(),
            () => false,
          ),
        ),
      )
    ).some(Boolean)
  }
  private async validateCache(dir: string) {
    for (const path of [dirname(dir), dir, join(dir, 'work'), join(dir, 'translation')]) {
      const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
      if (st && !st.isDirectory()) throw Error('转换目录无效，请检查书库。')
      if (!st && (path === dir || path === dirname(dir))) return false
    }
    return true
  }
  private async cleanStage(dir: string) {
    // All jobs live in private, per-source and per-option folders. Keep
    // resumable artifacts in place even if the app dies before finally.
    for (const entry of await readdir(dir)) {
      if (entry === 'work' || entry === 'translation') continue
      await rm(join(dir, entry), { recursive: true, force: true, maxRetries: 2 })
    }
  }
  private async expire() {
    const root = join(this.db.root, 'ConversionResume')
    await mkdir(root, { mode: 0o700, recursive: true })
    if (!(await lstat(root)).isDirectory()) throw Error('转换目录无效，请检查书库。')
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue
      const path = join(root, entry.name)
      const st = await lstat(path)
      if (Date.now() - st.mtimeMs > 7 * 86400000) await rm(path, { recursive: true, force: true })
    }
  }
  cancel(id: string, preserve = false) {
    const active = this.active
    if (!active || active.source !== id || active.importing) return false
    active.preserve = preserve
    active.controller.abort()
    return true
  }
  stop() {
    if (!this.active) return
    this.cancel(this.active.source, true)
    return this.active.finished
  }
  async start(raw: unknown, acceptCost = false): Promise<Book | null> {
    const parsed = scanOptions.safeParse(raw)
    if (!parsed.success) throw Error('转换选项无效。')
    if (this.active) throw Error('正在转换一本书，请稍后再试。')
    const options = parsed.data
    const { source } = options
    const b = this.db.get(source)
    if (b.archived || (b.format !== 'PDF' && !(b.format === 'EPUB' && options.translation)))
      throw Error('请选择书架上的 PDF 或可翻译的 EPUB。')
    if (options.translation && acceptCost !== true)
      throw Error('使用 DeepSeek 在线翻译可能产生费用，请先确认。')
    const existing = this.db
      .list()
      .find((x) => x.format === 'EPUB' && !x.archived && sameEdition(x.scan, options))
    if (existing) return existing
    const controller = new AbortController()
    const signal = controller.signal
    let finish!: () => void
    const task: Active = {
      source,
      controller,
      importing: false,
      finished: new Promise((resolve) => {
        finish = resolve
      }),
    }
    this.active = task
    const progress = (p: Omit<ScanProgress, 'source'>) => {
      if (signal.aborted || task !== this.active) return
      const event = { ...p, source }
      const value = conversionValue(event, options, b.format === 'EPUB')
      this.dock?.(value === undefined ? 2 : value / 100)
      this.notify(event)
    }
    let dir: string | undefined
    const cache = this.cache(options)
    let succeeded = false
    try {
      progress({ phase: 'prepare', done: 0, total: b.count })
      await this.expire()
      if (!(await this.validateCache(cache))) await mkdir(cache, { mode: 0o700 })
      await this.cleanStage(cache)
      const now = new Date()
      await utimes(cache, now, now)
      dir = cache
      const output = join(dir, 'reading.epub')
      const pdf = b.format === 'PDF'
      const input = join(dir, pdf ? 'source.pdf' : 'original.epub')
      await verifiedCopy(this.db, b, input, signal)
      signal.throwIfAborted()
      let report: ScanReport = {
        pages: Math.max(1, Math.min(10000, b.count)),
        variants: 0,
        review: [],
        alerts: [],
        plates: 0,
      }
      const checkSource = () => {
        signal.throwIfAborted()
        if (this.db.get(source).archived) throw Error('原书已移到回收站，转换已停止。')
      }
      const verify = async (file: string) => {
        const st = await lstat(file)
        if (!st.isFile() || st.isSymbolicLink() || !st.size) throw Error('转换未生成可用的电子书。')
        checkSource()
      }
      let final = output
      if (pdf) {
        const { translation, ...local } = options
        // A translated PDF always has a reusable, inspectable local EPUB first.
        const reused =
          translation &&
          this.db.list().find((x) => x.format === 'EPUB' && !x.archived && sameEdition(x.scan, local))
        if (reused?.scan) {
          await verifiedCopy(this.db, reused, output, signal)
          const { pages, variants, plates, review, alerts } = reused.scan
          report = { pages, variants, plates, review, alerts }
        } else {
          report = scanReport.parse(
            await this.run({
              options: local,
              dir,
              input,
              output,
              title: b.title,
              author: b.author,
              signal,
              progress,
            }),
          )
          if (b.count && b.count !== report.pages) throw Error('页数与原 PDF 不符，未导入。')
          await verify(output)
          if (translation) await this.db.ingest(output, false, { ...local, ...report })
        }
      }
      checkSource()
      if (options.translation) {
        final = join(dir, 'translated.epub')
        const stats = await this.translate({
          input: pdf ? output : input,
          output: final,
          dir,
          signal,
          progress,
          mode: options.translation,
        })
        report = scanReport.parse({ ...report, ...stats })
      }
      await verify(final)
      task.importing = true
      progress({ phase: 'import', done: report.pages, total: report.pages })
      const saved = await this.db.ingest(final, false, { ...options, ...report })
      succeeded = true
      return saved
    } catch (e) {
      if (signal.aborted) return null
      throw e
    } finally {
      try {
        if (dir) {
          if (!succeeded && (!signal.aborted || task.preserve) && (await this.resumable(options))) {
            await this.cleanStage(dir)
            const now = new Date()
            await utimes(dir, now, now)
          } else await rm(dir, { recursive: true, force: true, maxRetries: 2 })
        }
      } finally {
        this.active = undefined
        finish()
        this.dock?.(-1)
      }
    }
  }
}
