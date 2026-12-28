import { Worker } from 'node:worker_threads'
import { join, resolve } from 'node:path'
import type { Passage, ShelfHit } from '../core/types'
type Job = {
  id: number
  query: string
  exclude?: string
  cancelled: Int32Array
  resolve: (hits: Passage[]) => void
  reject: (reason: Error) => void
}
export class ShelfSearch {
  private serial = 0
  private worker?: Worker
  private pending: Job[] = []
  private active?: Job
  constructor(
    private root: string,
    private file = resolve('dist/search-worker.cjs'),
  ) {}
  private dispatch() {
    if (this.active || !this.pending.length) return
    if (!this.worker) {
      const worker = (this.worker = new Worker(this.file, {
        workerData: { database: join(this.root, 'Library.sqlite') },
        execArgv: [],
      }))
      const fail = () => {
        if (worker !== this.worker) return
        this.worker = undefined
        this.active?.reject(Error('书架检索暂时不可用，请重试。'))
        this.active = undefined
        this.dispatch()
      }
      worker.on('error', fail).on('exit', fail)
      worker.on('message', ({ id, error, result }) => {
        if (worker !== this.worker || this.active?.id !== id) return
        if (error) this.active!.reject(Error('未能检索书架，请稍后重试。'))
        else this.active!.resolve(result)
        this.active = undefined
        this.dispatch()
      })
    }
    const job = (this.active = this.pending.shift()!)
    this.worker.postMessage({ id: job.id, query: job.query, exclude: job.exclude, cancelled: job.cancelled })
  }
  private get(query: string, exclude?: string) {
    return new Promise<Passage[]>((resolve, reject) => {
      // The UI can only display the newest query in each search field.
      // A synchronous SQLite worker cannot receive a "stop" message mid-scan.
      if (this.active && this.active.exclude === exclude) {
        Atomics.store(this.active.cancelled, 0, 1)
        this.active.resolve([])
      }
      this.pending = this.pending.filter((job) => {
        if (job.exclude !== exclude) return true
        job.resolve([])
        return false
      })
      const cancelled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
      this.pending.push({ id: ++this.serial, query, exclude, resolve, reject, cancelled })
      this.dispatch()
    })
  }
  search(query: string) {
    return this.get(query) as Promise<ShelfHit[]>
  }
  excerpts(exclude: string, query: string) {
    return this.get(query, exclude)
  }
  close() {
    this.active?.resolve([])
    for (const job of this.pending) job.resolve([])
    this.active = undefined
    this.pending = []
    void this.worker?.terminate()
    this.worker = undefined
  }
}
