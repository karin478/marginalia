import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { GuideCheckpoint, GuideChoice } from '../core/guide'

const lifetime = 30 * 86400_000
const entryLimit = 512 * 1024
const cacheLimit = 16 * 1024 * 1024
const rowLimit = 1024
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

// Checkpoints are disposable. A failed cache write must never invalidate a
// successful model response or interfere with the library's chapter commits.
function optional<T>(action: () => T) {
  try {
    return action()
  } catch {
    return undefined
  }
}

export class GuideBatchCache {
  // A hint only: configuration, target and source are re-checked on resume.
  // Never send cache keys, source text or draft values to the renderer.
  static counts(db: DatabaseSync, book: string) {
    return (
      optional(() =>
        Object.fromEntries(
          db
            .prepare(
              'SELECT chapter,count(*) AS entries FROM guide_batches WHERE book=? AND chapter>=0 AND saved>=? GROUP BY chapter',
            )
            .all(book, Date.now() - lifetime)
            .map((row) => [Number(row.chapter), Number(row.entries)]),
        ),
      ) ?? {}
    )
  }
  private readonly scope: string
  constructor(
    private db: DatabaseSync,
    private book: string,
    choice: GuideChoice,
    selection: string[],
    private readonly mode: 'write' | 'peek' = 'write',
  ) {
    this.scope = digest(JSON.stringify([1, book, choice.provider, choice.model, choice.effort, selection]))
    if (mode === 'peek') return
    optional(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS guide_batches (
        book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chapter INTEGER NOT NULL, digest TEXT NOT NULL, saved INTEGER NOT NULL,
        checksum TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(book,chapter,digest)
      )`)
      db.prepare('DELETE FROM guide_batches WHERE saved < ?').run(Date.now() - lifetime)
    })
  }

  forChapter(
    stage: 'analysis' | 'writing' | 'rewrite' | 'overview',
    index: number,
    onHit: () => void,
    onDraft: () => void = () => {},
  ): GuideCheckpoint {
    const key = (prompt: string) => digest(this.scope + ':' + stage + ':' + index + ':' + prompt)
    const result: GuideCheckpoint = {
      // Publication receipts only identify the exact readable content and
      // its inputs. They cannot be used to address any private cache row.
      stamp: (input) => digest('published-v1\0' + this.scope + ':' + stage + ':' + index + ':' + input),
      get: (prompt) =>
        optional(() => {
          const hash = key(prompt)
          const row = this.db
            .prepare(
              `SELECT data,checksum FROM guide_batches
            WHERE book=? AND chapter=? AND digest=? AND saved>=? AND octet_length(data)<=?`,
            )
            .get(this.book, index, hash, Date.now() - lifetime, entryLimit)
          if (typeof row?.data !== 'string' || row.checksum !== digest(hash + row.data)) return
          return JSON.parse(row.data)
        }),
      put: (prompt, value) =>
        optional(() => {
          if (this.mode === 'peek' || !value || typeof value !== 'object') return
          const data = JSON.stringify(value)
          if (Buffer.byteLength(data) > entryLimit) return
          const hash = key(prompt)
          this.db
            .prepare(
              `INSERT OR REPLACE INTO guide_batches
            (book,chapter,digest,saved,checksum,data) VALUES(?,?,?,?,?,?)`,
            )
            .run(this.book, index, hash, Date.now(), digest(hash + data), data)
          // Keep the newest results across all books and budget variants.
          // rowid breaks timestamp ties between concurrently completed batches.
          this.db
            .prepare(
              `DELETE FROM guide_batches WHERE rowid IN (
            SELECT rid FROM (
              SELECT rowid AS rid, row_number() OVER newest AS n,
                sum(octet_length(data)) OVER newest AS bytes
              FROM guide_batches WINDOW newest AS (ORDER BY saved DESC,rowid DESC)
            ) WHERE n > ? OR bytes > ?
          )`,
            )
            .run(rowLimit, cacheLimit)
        }),
      hit: () => optional(onHit),
    }
    if (stage === 'writing' || stage === 'rewrite') {
      // Prefix only the input to the digest. The cache stores neither the prompt
      // nor any resolved passage coordinates. The two stores share the size cap.
      const pending = (prompt: string) => 'draft-v1\0' + prompt
      result.drafts = {
        get: (prompt) => result.get(pending(prompt)),
        put: (prompt, value) => result.put(pending(prompt), value),
        hit: () => optional(onDraft),
        forget: (prompt) =>
          this.mode === 'peek'
            ? undefined
            : optional(() =>
                this.db
                  .prepare('DELETE FROM guide_batches WHERE book=? AND chapter=? AND digest=?')
                  .run(this.book, index, key(pending(prompt))),
              ),
      }
    }
    return result
  }

  finish(index: number) {
    if (this.mode === 'peek') return
    optional(() =>
      this.db.prepare('DELETE FROM guide_batches WHERE book=? AND chapter=?').run(this.book, index),
    )
  }
}
