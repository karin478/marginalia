import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, readFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { VisionPipe } from '../src/main/vision'

test('one offline Vision process handles framed images in order, rejects corrupt geometry and recovers', async (t) => {
  const folders = new FixtureFolders()
  const root = folders.make('reader-vision-')
  const file = join(root, 'vision')
  const starts = join(root, 'starts')
  writeFileSync(
    file,
    '#!/usr/bin/env node\n' +
      'require("node:fs").appendFileSync(' +
      JSON.stringify(starts) +
      ',"1")\n' +
      'let data=Buffer.alloc(0);process.stdin.on("data",chunk=>{data=Buffer.concat([data,chunk]);' +
      'while(data.length>=4 && data.length>=data.readUInt32BE()+4){let size=data.readUInt32BE();' +
      'let s=data.subarray(4,size+4).toString();data=data.subarray(size+4);if(s==="stall")continue;' +
      'console.log(JSON.stringify(s==="blank"?[]:[{text:s,box:[0,0,1,s==="bad"?10:1]}]))}})',
    { mode: 0o700 },
  )
  const v = new VisionPipe(file)
  t.after(() => {
    v.close()
    folders.clean()
  })
  const scan = (s: string) => v.recognize(Buffer.from(s))
  const first = scan('灯塔\n两行')
  const second = scan('海边')
  assert.equal((await first)[0].text, '灯塔\n两行')
  assert.equal((await second)[0].text, '海边')
  assert.deepEqual(await scan('blank'), [])
  assert.equal(readFileSync(starts, 'utf8'), '1')
  await assert.rejects(scan('bad'), /识别/)
  assert.equal((await scan('重试'))[0].text, '重试')
  const last = scan('stall')
  const pending = scan('new')
  v.close()
  const stopped = await Promise.allSettled([last, pending])
  assert.deepEqual(
    stopped.map((s) => s.status),
    ['rejected', 'rejected'],
  )
  await assert.rejects(scan(''), /图片/)
})
test(
  'the bundled native Vision helper returns separate results for invalid image frames and continues reading',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { execFileSync } = await import('node:child_process')
    const frame = Buffer.from([0, 0, 0, 2, 10, 10])
    const out = execFileSync('dist/vision', ['--pipe'], {
      input: Buffer.concat([frame, frame]),
      timeout: 10000,
    }).toString()
    assert.deepEqual(out.trim().split('\n'), ['null', 'null'])
  },
)

test('local line verification only runs for unusually wide Chinese captions and falls back to Vision if unavailable', async () => {
  const { verifyCaptions } = await import('../src/main/vision')
  const png = Buffer.alloc(24)
  png.set(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  png.writeUInt32BE(1600, 16)
  png.writeUInt32BE(2000, 20)
  const source: import('../src/core/pdf-layout').ScanLine[] = [
    { text: '港口灯塔', box: [0.1, 0.1, 0.4125, 0.15] },
    { text: '另一行字', box: [0.1, 0.2, 0.35, 0.25] },
    { text: '12 个月', box: [0.1, 0.3, 0.8, 0.32] },
    { text: 'Hello', box: [0.1, 0.35, 0.42, 0.4] },
  ]
  let n = 0
  const alt = { ...source[0], text: '港口的灯塔' }
  const verify = async (input: Uint8Array) => {
    n++
    const bytes = Buffer.from(input),
      nl = bytes.indexOf(10)
    assert.deepEqual(JSON.parse(bytes.subarray(0, nl).toString()), source.slice(0, 1))
    assert.deepEqual(bytes.subarray(nl + 1), png)
    return [alt]
  }
  const result = await verifyCaptions(source, png, verify)
  assert.equal(result[0].text, '港口的灯塔')
  assert.equal(n, 1)
  assert.equal(source[0].text, '港口灯塔')
  assert.deepEqual(result.slice(1), source.slice(1))
  assert.deepEqual(await verifyCaptions(source.slice(1), png, verify), source.slice(1))
  assert.deepEqual(await verifyCaptions(source, Buffer.of(1), verify), source)
  assert.equal(n, 1)
  assert.deepEqual(
    await verifyCaptions(source, png, async () => {
      throw Error('no local model')
    }),
    source,
  )
  assert.deepEqual(await verifyCaptions(source, png, async () => [source[1]]), source)
  assert.deepEqual(
    await verifyCaptions(source, png, async () => [{ ...source[0], text: '完全不同的字' }]),
    source,
  )
})
