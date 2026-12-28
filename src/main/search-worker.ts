import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { Queries } from './queries'
const sql = new DatabaseSync(workerData.database, { readOnly: true })
sql.exec('PRAGMA query_only=ON;PRAGMA busy_timeout=2000')
const index = !!sql
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='library_trigrams'")
  .get()
type Request = { id: number; query: string; exclude?: string; cancelled: Int32Array }
parentPort!.on('message', ({ id, query, exclude, cancelled }: Request) => {
  try {
    const db = new Queries(sql, index, () => Atomics.load(cancelled, 0) !== 0)
    const result = exclude === undefined ? db.search(query) : db.excerpts(exclude, query)
    parentPort!.postMessage({ id, result })
  } catch {
    parentPort!.postMessage({ id, error: true })
  }
})
