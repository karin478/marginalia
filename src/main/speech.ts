import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { id } from './records'
import {
  engines,
  edgePreview,
  maxSpeechLength,
  type SpeechRequest,
  type SpeechClip,
  type SpeechMark,
  type VoiceChoice,
} from '../core/speech'

export interface Synthesizer {
  speak(req: VoiceChoice & { text: string; preview?: boolean }): Promise<Buffer>
  align?(text: string, audio: Uint8Array): Promise<SpeechMark[]>
  warmAlignment?(): void
  stop(): void
  cancel?(): void
}
const request = z
  .strictObject({
    book: id,
    engine: z.enum(['qwen06', 'qwen17', 'kokoro', 'edge']),
    voice: z.string().max(50),
    text: z.string().max(maxSpeechLength).trim().min(1),
    online: z.boolean(),
    timed: z.boolean().optional(),
    preview: z.boolean().optional(),
  })
  .refine((r) => !r.preview || (r.engine === 'edge' && r.text === edgePreview(r.voice) && !r.timed))
  .refine((r) => engines[r.engine].voices.some((v) => v.id === r.voice))

const alignment = z
  .array(
    z.strictObject({
      offset: z.number().int().nonnegative(),
      ms: z.number().int().min(0).max(300000),
    }),
  )
  .min(1)
  .max(maxSpeechLength)
function validateMarks(value: unknown, text: string) {
  const result = alignment.safeParse(value)
  if (!result.success) return
  const marks = result.data
  if (
    marks.some(
      ({ offset, ms }, i) =>
        offset >= text.length ||
        /[\uDC00-\uDFFF]/.test(text[offset]) ||
        (i > 0 && (marks[i - 1].offset >= offset || marks[i - 1].ms > ms)),
    )
  )
    return
  return marks
}

// This database is disposable and deliberately not included in library exports.
export class SpeechService {
  private db?: DatabaseSync
  private epoch = 0
  private total = 0
  constructor(
    private root: string,
    private synth: Synthesizer,
    private limit = 2 * 1024 ** 3,
  ) {}
  private open() {
    if (this.db) return this.db
    const folder = join(this.root, 'Speech')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(join(folder, 'clips.sqlite'))
    db.exec(`PRAGMA auto_vacuum=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS clips(k TEXT PRIMARY KEY, book TEXT NOT NULL, touched INTEGER NOT NULL, bytes INTEGER NOT NULL, audio BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS word_times(k TEXT PRIMARY KEY REFERENCES clips(k) ON DELETE CASCADE, marks TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_age ON clips(touched);
      CREATE INDEX IF NOT EXISTS by_book ON clips(book);`)
    this.db = db
    this.total = Number(db.prepare('SELECT sum(bytes) AS n FROM clips').get()?.n)
    return db
  }
  async clip(input: SpeechRequest): Promise<SpeechClip | null> {
    const parsed = request.safeParse(input)
    if (!parsed.success) throw Error('朗读参数无效，请重新选择音色。')
    const { book, engine, voice, text, online, timed } = parsed.data
    // Only Qwen changed its narrator. An existing Edge clip must still play offline.
    const revision = engine.startsWith('qwen') ? 2 : 1
    const k = createHash('sha256')
      .update(JSON.stringify([revision, book, engine, voice, text]))
      .digest('hex')
    const db = this.open()
    const epoch = this.epoch
    const row = db.prepare('SELECT audio,marks FROM clips LEFT JOIN word_times USING(k) WHERE k=?').get(k)
    if (row) {
      db.prepare('UPDATE clips SET touched=? WHERE k=?').run(Date.now(), k)
      const audio = row.audio as Uint8Array
      let marks
      if (typeof row.marks === 'string') {
        try {
          marks = validateMarks(JSON.parse(row.marks), text)
        } catch {}
      }
      if (!marks && timed) marks = await this.measure(k, text, audio, epoch)
      return { audio, cached: true, marks }
    }
    if (engine === 'edge' && !online) return null
    if (timed) this.synth.warmAlignment?.()
    const audio = await this.synth.speak({
      engine,
      voice,
      text,
      ...(parsed.data.preview ? { preview: true } : {}),
    })
    if (epoch !== this.epoch) throw Error('已停止朗读')
    if (!audio.length || audio.length > 4_000_000) throw Error('音频无效，请重试。')
    if (audio.length <= this.limit) {
      db.exec('BEGIN')
      let size = this.total
      try {
        while (size + audio.length > this.limit) {
          const first = db.prepare('SELECT k,bytes FROM clips ORDER BY touched,rowid LIMIT 1').get()
          if (!first) break
          db.prepare('DELETE FROM clips WHERE k=?').run(first.k)
          size -= Number(first.bytes)
        }
        const inserted = db
          .prepare('INSERT OR IGNORE INTO clips VALUES(?,?,?,?,?)')
          .run(k, book, Date.now(), audio.length, audio)
        db.exec('COMMIT')
        this.total = size + (inserted.changes ? audio.length : 0)
      } catch {
        db.exec('ROLLBACK')
        throw Error('听书缓存写入失败，请检查磁盘空间。')
      }
    }
    const marks = timed ? await this.measure(k, text, audio, epoch) : undefined
    return { audio, cached: false, marks }
  }
  private async measure(k: string, text: string, audio: Uint8Array, epoch: number) {
    if (!this.synth.align) return
    let marks: SpeechMark[] | undefined
    try {
      marks = validateMarks(await this.synth.align(text, audio), text)
    } catch {
      /* A missing local aligner must not make the book unplayable. */
    }
    if (epoch !== this.epoch) throw Error('已停止朗读')
    if (marks && this.db && audio.length <= this.limit) {
      // A concurrent cache insertion may evict the clip while MLX is running.
      this.db
        .prepare('INSERT OR REPLACE INTO word_times(k,marks) SELECT k,? FROM clips WHERE k=?')
        .run(JSON.stringify(marks), k)
    }
    return marks
  }
  clear(book: string) {
    id.parse(book)
    this.stop()
    const db = this.open()
    db.prepare('DELETE FROM clips WHERE book=?').run(book)
    this.total = Number(db.prepare('SELECT sum(bytes) AS n FROM clips').get()?.n)
  }
  stop(release = true) {
    this.epoch++
    if (!release && this.synth.cancel) this.synth.cancel()
    else this.synth.stop()
  }
  close() {
    this.stop()
    this.db?.close()
    this.db = undefined
  }
}
