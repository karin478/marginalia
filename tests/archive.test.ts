import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BookFile } from '../src/ui/book-file'

test('book archive access is lazy, bounded, coalesced and preserves the source even when a caller transfers a buffer', async () => {
  const block = 512 * 1024
  const bytes = new Uint8Array(12 * block + 7).map((_, i) => i % 251)
  const requests: [number, number][] = []
  const file = new BookFile(bytes.length, async (a, b) => {
    requests.push([a, b])
    return bytes.slice(a, b)
  })
  assert.equal(requests.length, 0)
  const [a, b] = await Promise.all([
    file.readUint8Array(block - 4, 10),
    file.slice(block + 1, block + 6).arrayBuffer(),
  ])
  assert.deepEqual(a, bytes.slice(block - 4, block + 6))
  assert.deepEqual(new Uint8Array(b), bytes.slice(block + 1, block + 6))
  assert.equal(requests.length, 2)
  a.fill(255)
  assert.equal((await file.readUint8Array(block, 1))[0], bytes[block])
  assert.deepEqual(new Uint8Array(await file.slice(-5).arrayBuffer()), bytes.slice(-5))
  assert.deepEqual(await file.readUint8Array(bytes.length - 3, 5), bytes.slice(-3))
  assert.equal((await file.slice(2, 1).arrayBuffer()).byteLength, 0)
  for (let n = 2; n <= 11; n++) await file.readUint8Array(n * block, 2)
  await file.readUint8Array(0, 1)
  assert.equal(requests.filter(([from]) => from === 0).length, 2)
  assert.ok(requests.every(([a, b]) => b - a <= block && b <= bytes.length))
  file.close()
  await assert.rejects(file.readUint8Array(1, 1))
})
test('invalid archive reads are rejected, truncated blocks are discarded and may be retried', async () => {
  let n = 0
  const f = new BookFile(100_000_000, async (a, b) => new Uint8Array(b - a - (n++ === 0 ? 1 : 0)))
  for (const [a, b] of [
    [-1, 1],
    [1, -1],
    [NaN, 2],
    [1, 3.1],
    [0, 99_000_000],
  ])
    await assert.rejects(f.readUint8Array(a, b))
  assert.equal(n, 0)
  await assert.rejects(f.readUint8Array(2, 2))
  assert.equal((await f.readUint8Array(2, 2)).length, 2)
  assert.equal(n, 2)
})
