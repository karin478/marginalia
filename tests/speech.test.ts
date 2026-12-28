import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import {
  engines,
  splitSpeech,
  speechPrefs,
  SpeechText,
  type SpeechRequest,
  type VoiceChoice,
} from '../src/core/speech'
import { SpeechService, type Synthesizer } from '../src/main/speech'

const folders = new FixtureFolders()
afterEach(() => folders.clean())
const book = '3'.repeat(64)
const local = { engine: 'qwen06', voice: 'Serena' } as const
const edge = { engine: 'edge', voice: 'zh-CN-XiaoxiaoNeural' } as const
const sample: SpeechRequest = { book, ...local, text: '米拉摇响了铜铃。', online: false }
test('exactly four engines with working voice defaults, safe preferences and a per-book resume point', () => {
  assert.deepEqual(Object.keys(engines), ['qwen06', 'qwen17', 'kokoro', 'edge'])
  assert.deepEqual(speechPrefs(undefined), { ...local, rate: 1 })
  for (const engine of Object.keys(engines) as VoiceChoice['engine'][]) {
    const voices = engines[engine].voices
    assert.ok(voices.length >= 2)
    const valid = { engine, voice: voices[1].id, rate: 1.25, cursor: { section: 4, start: 53, seconds: 2.5 } }
    assert.deepEqual(speechPrefs(valid), valid)
  }
  assert.deepEqual(
    speechPrefs({ engine: 'toString', voice: 'bad', rate: Infinity, cursor: { section: -1, start: 3 } }),
    { ...local, rate: 1 },
  )
  assert.equal(speechPrefs({ engine: 'edge', voice: 'Serena', online: true }).voice, edge.voice)
  assert.equal('online' in speechPrefs({ ...edge, online: true }), false)
})
test('sentence ranges preserve original UTF-16 positions and trailing quotes across titles, decimals and long paragraphs', () => {
  const text =
    ' 第一章　起雾\n\n“还要多久？”米拉问。\r\n  价格为 3.14 元。船来了！  \n' +
    '潮水涨了，'.repeat(52) +
    '𠮷子看海。'
  const parts = splitSpeech(text)
  const lines = parts.map((x) => text.slice(x.start, x.end))
  assert.equal(lines[0], '第一章　起雾')
  assert.ok(lines.some((t) => t.includes('多久？”')))
  assert.ok(lines.some((t) => t.includes('3.14 元。')))
  assert.equal(lines.join('').replace(/\s/g, ''), text.replace(/\s/g, ''))
  assert.deepEqual(splitSpeech(' \n。——\n\n'), [])
  for (const s of [text, '𠮷'.repeat(235), 'ABC'.repeat(62), '早。'.repeat(130)]) {
    const p = splitSpeech(s)
    assert.ok(p.length > 1)
    for (const { start, end } of p) {
      assert.ok(end > start && end - start <= 80)
      assert.ok(s.slice(start, end).isWellFormed())
    }
  }
})
test('read from the containing line, step both ways, load lazily and do not skip a blank scanned page', async () => {
  const sections = [{ text: '起雾\n在码头等船。' }, { text: '' }, { text: '归航\n小船回来了。' }]
  const loaded: number[] = []
  const volume = {
    sections,
    known: new Set([0]),
    load: async (i: number) => {
      loaded.push(i)
      volume.known.add(i)
    },
  }
  const src = new SpeechText(volume)
  const start = await src.at({ section: 0, start: 4 })
  assert.equal(start?.text, '在码头等船。')
  assert.deepEqual(loaded, [])
  const next = await src.at(start!, 1)
  assert.equal(next?.section, 2)
  assert.equal(next?.text, '归航')
  assert.deepEqual(loaded, [1, 2])
  assert.deepEqual(await src.at(next!, -1), start)
  assert.equal(await src.at({ section: 0, start: 0 }, -1), null)
  assert.equal(await src.at({ section: 2, start: 3 }, 1), null)
  sections[0].text = '改后的文字。'
  assert.equal((await src.at({ section: 0, start: 0 }))?.text, '改后的文字。')
  const scan = new SpeechText({ ...volume, pdf: true })
  await assert.rejects(scan.at({ section: 0, start: 0 }, 1), /第 2 页.*识别/)
})
function fixture(limit = 1024 * 1024) {
  const root = folders.make('reader-speech-')
  const calls: unknown[] = []
  const worker: Synthesizer = {
    async speak(request) {
      calls.push(request)
      return Buffer.alloc(1200, 71)
    },
    stop() {},
  }
  const service = new SpeechService(root, worker, limit)
  return { root, calls, service, worker }
}
test('private cache survives restart, partitions by book, voice, engine and text, and can be cleared per book', async (t) => {
  const { root, service, worker, calls } = fixture()
  assert.equal(existsSync(join(root, 'Speech')), false)
  assert.equal((await service.clip(sample))?.cached, false)
  assert.deepEqual(calls, [{ ...local, text: sample.text }])
  service.close()
  const fresh = new SpeechService(root, worker)
  t.after(() => fresh.close())
  assert.equal((await fresh.clip(sample))?.cached, true)
  const second = { ...sample, book: 'a'.repeat(64) }
  for (const patch of [{ engine: 'qwen17' }, { voice: 'Uncle_Fu' }, { text: '另一段。' }, second]) {
    assert.equal((await fresh.clip({ ...sample, ...patch } as SpeechRequest))?.cached, false)
  }
  assert.equal(calls.length, 5)
  assert.equal(readFileSync(join(root, 'Speech', 'clips.sqlite')).includes(sample.text), false)
  fresh.clear(book)
  assert.equal((await fresh.clip(second))?.cached, true)
  assert.equal((await fresh.clip(sample))?.cached, false)
})
test('Edge never sends on cache miss without consent, cache hit can replay offline, invalid data never enters worker', async (t) => {
  const { service, calls } = fixture()
  t.after(() => service.close())
  const req = { ...sample, ...edge }
  assert.equal(await service.clip(req), null)
  for (const x of [
    { book: '../' },
    { voice: '../../' },
    { engine: 'invalid' },
    { online: 'true' },
    { text: ' ' },
    { text: '字'.repeat(81) },
    { note: 'not a book' },
  ]) {
    await assert.rejects(service.clip({ ...req, ...x } as SpeechRequest))
  }
  assert.equal(calls.length, 0)
  assert.equal((await service.clip({ ...req, online: true }))?.cached, false)
  assert.deepEqual(calls, [{ ...edge, text: req.text }])
  assert.equal((await service.clip(req))?.cached, true)
  assert.equal(await service.clip({ ...req, text: '下文' }), null)
  assert.equal(calls.length, 1)
})
test('failed and cancelled requests never poison the cache, including late completion after stop', async (t) => {
  const { service, worker } = fixture()
  t.after(() => service.close())
  let finish!: (bytes: Buffer) => void
  worker.speak = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const pending = service.clip(sample)
  service.stop()
  finish(Buffer.alloc(1200))
  await assert.rejects(pending, /停止/)
  worker.speak = async () => {
    throw Error('offline')
  }
  await assert.rejects(service.clip(sample), /offline/)
  worker.speak = async () => Buffer.alloc(0)
  await assert.rejects(service.clip(sample))
  worker.speak = async () => Buffer.alloc(1200)
  assert.equal((await service.clip(sample))?.cached, false)
})
test('the cache evicts older audio when its byte limit is reached', async (t) => {
  const { service } = fixture(2100)
  t.after(() => service.close())
  await service.clip(sample)
  const second = { ...sample, text: '第二段。' }
  await service.clip(second)
  assert.equal((await service.clip(second))?.cached, true)
  assert.equal((await service.clip(sample))?.cached, false)
})
test('malformed stored engine ids cannot be coerced into an online engine', () => {
  assert.deepEqual(speechPrefs({ engine: ['edge'], voice: 'zh-CN-YunxiNeural' }), { ...local, rate: 1 })
})
test('section preparation stops at the last local cue without loading later sections or scanned pages', async () => {
  const seen: number[] = []
  const src = new SpeechText({
    sections: [{ text: '本页。' }, { text: '' }],
    known: new Set([0]),
    pdf: true,
    load: async (i) => {
      seen.push(i)
    },
  })
  assert.equal(await src.at({ section: 0, start: 0 }, 1, undefined, true), null)
  assert.deepEqual(seen, [])
})

test('local time marks are added to cached audio once, never send cached Edge back to the network, expire on clear', async (t) => {
  const { service, worker, calls, root } = fixture()
  const marks = [
    { offset: 0, ms: 80 },
    { offset: 1, ms: 200 },
    { offset: 2, ms: 520 },
  ]
  let timed = 0
  worker.align = async (text, bytes) => {
    assert.equal(text, sample.text)
    assert.equal(bytes.length, 1200)
    timed++
    return marks
  }
  const req = { ...sample, ...edge }
  assert.equal(await service.clip({ ...req, timed: true }), null)
  assert.equal(timed, 0)
  assert.equal((await service.clip({ ...req, online: true }))?.cached, false)
  assert.equal(timed, 0)
  assert.deepEqual((await service.clip({ ...req, timed: true }))?.marks, marks)
  assert.equal(calls.length, 1)
  assert.equal(timed, 1)
  service.close()
  const next = new SpeechService(root, worker)
  t.after(() => next.close())
  assert.deepEqual((await next.clip({ ...req, timed: true }))?.marks, marks)
  assert.equal(timed, 1)
  next.clear(book)
  assert.equal(await next.clip({ ...req, timed: true }), null)
  await next.clip({ ...req, online: true, timed: true })
  assert.equal(timed, 2)
})
test('unavailable time marks preserve playable audio, cancelled alignment never resurrects cleared clips', async (t) => {
  const { service, worker } = fixture()
  t.after(() => service.close())
  worker.align = async () => {
    throw Error('missing alignment weights')
  }
  const result = await service.clip({ ...sample, timed: true })
  assert.ok(result?.audio.length)
  assert.equal(result?.marks, undefined)
  let finish!: () => void
  const started = Promise.withResolvers<void>()
  worker.align = async () => {
    started.resolve()
    return new Promise((res) => {
      finish = () => res([{ offset: 0, ms: 100 }])
    })
  }
  const pending = service.clip({ ...sample, timed: true })
  await started.promise
  service.clear(book)
  finish()
  await assert.rejects(pending, /停止/)
  assert.equal((await service.clip(sample))?.cached, false)
})
test('old Qwen audio is never mixed with the new voice but previous offline Edge and Kokoro still replay', async (t) => {
  const { root, service, calls } = fixture()
  const { createHash } = await import('node:crypto')
  const { DatabaseSync } = await import('node:sqlite')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(root, 'Speech'))
  const db = new DatabaseSync(join(root, 'Speech', 'clips.sqlite'))
  db.exec(
    'CREATE TABLE clips(k TEXT PRIMARY KEY,book TEXT NOT NULL,touched INTEGER NOT NULL,bytes INTEGER NOT NULL,audio BLOB NOT NULL)',
  )
  const variants = [
    local,
    { ...local, engine: 'qwen17' as const },
    edge,
    { engine: 'kokoro' as const, voice: 'zm_yunxi' },
  ]
  for (const { engine, voice } of variants) {
    const k = createHash('sha256')
      .update(JSON.stringify([1, book, engine, voice, sample.text]))
      .digest('hex')
    db.prepare('INSERT INTO clips VALUES(?,?,?,?,?)').run(k, book, 1, 250, Buffer.alloc(250))
  }
  db.close()
  t.after(() => service.close())
  for (const variant of variants)
    assert.equal((await service.clip({ ...sample, ...variant }))?.cached, !variant.engine.startsWith('qwen'))
  assert.equal(calls.length, 2)
})

test('fallback timing never lands inside a surrogate pair, respects real pauses and is monotone', async () => {
  const { speechOffset, speechTime } = await import('../src/core/speech')
  const text = '雾散了，𠮷子走上了码头。'
  const marks = [
    { offset: 0, ms: 80 },
    { offset: 1, ms: 400 },
    { offset: 2, ms: 680 },
    { offset: 4, ms: 2200 },
    { offset: 6, ms: 2500 },
  ]
  assert.equal(speechOffset(text, 2.199, 4, marks), 2)
  assert.equal(speechOffset(text, 2.2, 4, marks), 4)
  assert.equal(speechTime(text, 3, 4, marks), 2.2)
  assert.equal(speechTime(text, 6, 4, marks), 2.5)
  let last = -1
  for (let i = 0; i <= 100; i++) {
    const offset = speechOffset(text, i / 10, 10)
    assert.ok(offset >= last && offset < text.length && !/[\uDC00-\uDFFF]/.test(text[offset]))
    last = offset
  }
  assert.ok(last >= 10)
})

test('eviction while measuring a word clock still returns the playable in-memory clip', async (t) => {
  const { service, worker } = fixture(1250)
  t.after(() => service.close())
  const measuring = Promise.withResolvers<void>()
  const wait = Promise.withResolvers<{ ms: number; offset: number }[]>()
  worker.align = () => {
    measuring.resolve()
    return wait.promise
  }
  const pending = service.clip({ ...sample, timed: true })
  await measuring.promise
  await service.clip({ ...sample, text: '潮声。' })
  wait.resolve([{ offset: 0, ms: 60 }])
  const clip = await pending
  assert.equal(clip?.audio.length, 1200)
  assert.equal(clip?.marks?.[0].ms, 60)
  assert.equal((await service.clip(sample))?.cached, false)
})
test('malformed clocks are discarded without replacing the audio or relying on a network retry', async (t) => {
  const { service, worker, calls } = fixture()
  t.after(() => service.close())
  for (const marks of [
    [{ offset: 1, ms: 5 }],
    [
      { offset: 0, ms: 100 },
      { offset: 2, ms: 0 },
    ],
    [
      { offset: 2, ms: 10 },
      { offset: 2, ms: 80 },
    ],
    [{ offset: 3, ms: 0 }],
  ]) {
    worker.align = async () => marks
    const clip = await service.clip({ ...sample, text: '𠮷子', timed: true })
    assert.equal(clip?.marks, undefined)
    assert.equal(clip?.audio.length, 1200)
  }
  assert.equal(calls.length, 1)
})
test('Edge exposes the entire Chinese service catalog including regional variants', () =>
  assert.deepEqual(engines.edge.voices.map((v) => v.id).sort(), [
    'zh-CN-XiaoxiaoNeural',
    'zh-CN-XiaoyiNeural',
    'zh-CN-YunjianNeural',
    'zh-CN-YunxiNeural',
    'zh-CN-YunxiaNeural',
    'zh-CN-YunyangNeural',
    'zh-CN-liaoning-XiaobeiNeural',
    'zh-CN-shaanxi-XiaoniNeural',
    'zh-HK-HiuGaaiNeural',
    'zh-HK-HiuMaanNeural',
    'zh-HK-WanLungNeural',
    'zh-TW-HsiaoChenNeural',
    'zh-TW-HsiaoYuNeural',
    'zh-TW-YunJheNeural',
  ]))
test('continuous playback skips linked reference scans and scanner metadata but explicit links work', async () => {
  const v = {
    sections: [
      { text: '你好。' },
      { text: '重复目录。', auxiliary: true },
      { text: '结束。' },
      { text: '扫描页。', auxiliary: true },
    ],
    known: new Set([0, 2]),
    load: async (n: number) => {
      v.known.add(n)
    },
  }
  const say = new SpeechText(v)
  assert.equal((await say.at({ section: 0, start: 0 }, 1))?.section, 2)
  assert.equal(await say.at({ section: 2, start: 0 }, 1), null)
  assert.equal(v.known.has(1), false)
  assert.equal((await say.at({ section: 1, start: 0 }))?.text, '重复目录。')
})

test('online audition is restricted to fixed phrases in the matching regional script and no book input', async (t) => {
  const { service, calls } = fixture()
  t.after(() => service.close())
  for (const voice of engines.edge.voices.map((v) => v.id)) {
    const traditional = voice.startsWith('zh-HK') || voice.startsWith('zh-TW')
    const text = traditional
      ? '海邊的燈塔亮了起來，又一艘小船靠岸了。'
      : '海边的灯塔亮了起来，又一艘小船靠岸了。'
    const req = { ...sample, ...edge, voice, preview: true, online: true, text }
    await assert.rejects(service.clip({ ...req, text: sample.text }))
    await assert.rejects(service.clip({ ...req, text: text + '补充' }))
    assert.equal((await service.clip(req))?.cached, false)
    assert.deepEqual(calls.at(-1), { engine: 'edge', voice, preview: true, text })
  }
  assert.equal(calls.length, 14)
})

test('fine rates remain exact and cross-book voice defaults never contain text, position or permission', async () => {
  const { saveChoice, listeningDefaults, resumeSpeech, speeds } = await import('../src/core/speech')
  const cursor = { section: 2, start: 12, seconds: 4.7 }
  for (let h = 10; h <= 80; h++) assert.equal(speechPrefs({ ...local, rate: h / 20 }).rate, h / 20)
  for (const rate of [4.1, 0.2, 1.02, NaN, '2', -1]) assert.equal(speechPrefs({ ...local, rate }).rate, 1)
  for (const rate of [0.5, 0.75, 1, 1.1, 1.25, 1.75, 2, 2.25, 2.5, 3, 3.5, 4])
    assert.ok(speeds.includes(rate))
  const older = { ...local, voice: 'Uncle_Fu', rate: 1.75, cursor }
  const last = { ...edge, voice: 'zh-HK-HiuMaanNeural', rate: 2.55, cursor, online: true }
  const profiles = listeningDefaults({
    ['listen.' + 'a'.repeat(64)]: older,
    ['listen.' + 'b'.repeat(64)]: last,
  })
  assert.equal(profiles.engine, 'edge')
  assert.equal(profiles.voices.qwen06, 'Uncle_Fu')
  assert.equal(profiles.rate, 2.55)
  assert.equal(JSON.stringify(profiles).includes('cursor'), false)
  assert.equal(JSON.stringify(profiles).includes('online'), false)
  assert.deepEqual(resumeSpeech(profiles, undefined), { ...edge, voice: last.voice, rate: 2.55 })
  assert.deepEqual(resumeSpeech(profiles, older), {
    ...edge,
    voice: last.voice,
    rate: 2.55,
    cursor: { ...cursor, seconds: 0 },
  })
  assert.deepEqual(resumeSpeech(profiles, last), { ...edge, voice: last.voice, rate: 2.55, cursor })
  const changed = saveChoice(profiles, { ...local, voice: 'Uncle_Fu', rate: 2.05 })
  assert.equal(changed.voices.edge, last.voice)
  assert.deepEqual(resumeSpeech(listeningDefaults({ 'listen.defaults': changed }), older), {
    ...older,
    rate: 2.05,
  })
  assert.equal(
    listeningDefaults({ 'listen.defaults': { engine: '__proto__', rate: 8, voices: { edge: 'none' } } })
      .engine,
    'qwen06',
  )
})
