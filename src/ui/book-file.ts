import { Reader } from '@zip.js/zip.js'

const block = 512 * 1024
const maxBlocks = 8
const maxRecord = 72 * 1024 * 1024

// ZIP wants a random-access Reader. The Palm database loader wants Blob-like
// slices. Both can share the same 4 MiB cache, including concurrent requests.
export class BookFile extends Reader<void> {
  private pages = new Map<number, Promise<Uint8Array>>()
  private closed = false
  constructor(
    size: number,
    private read: (begin: number, end: number) => Promise<Uint8Array>,
  ) {
    super(undefined)
    this.size = size
  }
  private page(begin: number) {
    if (this.closed) throw Error('已关闭此书')
    let p = this.pages.get(begin)
    if (p) this.pages.delete(begin)
    else {
      const end = Math.min(this.size, begin + block)
      p = this.read(begin, end).then((data) => {
        if (data.length !== end - begin) throw Error('书籍文件内容不完整')
        return data
      })
      p.catch(() => {
        if (this.pages.get(begin) === p) this.pages.delete(begin)
      })
    }
    this.pages.set(begin, p)
    if (this.pages.size > maxBlocks) this.pages.delete(this.pages.keys().next().value!)
    return p
  }
  async readUint8Array(index: number, length: number) {
    if (
      this.closed ||
      !Number.isSafeInteger(index) ||
      !Number.isSafeInteger(length) ||
      index < 0 ||
      length < 0 ||
      length > maxRecord
    )
      throw Error('书籍记录大小或位置异常')
    const end = Math.min(this.size, index + length)
    const result = new Uint8Array(Math.max(end - index, 0))
    for (let position = index; position < end;) {
      const start = position - (position % block)
      const chunk = await this.page(start)
      const stop = Math.min(start + chunk.length, end)
      result.set(chunk.subarray(position - start, stop - start), position - index)
      position = stop
    }
    return result
  }
  slice(start = 0, end = this.size) {
    const clamp = (n: number) => (n < 0 ? Math.max(0, n + this.size) : Math.min(n, this.size))
    const from = clamp(start)
    const length = Math.max(0, clamp(end) - from)
    return { arrayBuffer: async () => (await this.readUint8Array(from, length)).buffer }
  }
  close() {
    this.closed = true
    this.pages.clear()
  }
}
