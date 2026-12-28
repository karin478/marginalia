import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
import { SpeechWorker } from '../src/main/speech-worker'
import { audibleWindow } from '../src/ui/listening'
import { engines, edgePreview, type Engine } from '../src/core/speech'

test('reports missing dependencies rather than downloading or silently changing engines', async (t) => {
  const worker = new SpeechWorker(resolve('tools/tts/speech.py'), resolve('tests/no-such-runtime'))
  t.after(() => worker.stop())
  await assert.rejects(worker.speak({ engine: 'kokoro', voice: 'zf_xiaoxiao', text: '你好' }), /组件/)
})
test(
  'live Chinese audiobook engines produce decodable speech using a fixed fictional passage',
  {
    skip: !process.env.READER_SPEECH_LIVE,
    timeout: 480_000,
  },
  async (t) => {
    const worker = new SpeechWorker(resolve(process.env.READER_SPEECH_SCRIPT || 'tools/tts/speech.py'))
    t.after(() => worker.stop())
    for (const engine of Object.keys(engines) as Engine[]) {
      if (engine === 'edge' && process.env.READER_SPEECH_LIVE !== 'edge') continue
      for (const voice of engines[engine].voices) {
        const start = Date.now()
        // Exercise the same fixed regional sample as the app's audition UI for all Edge voices.
        // Ordinary short playback is covered independently in listen.spec.ts.
        const clip = await worker.speak({
          engine,
          voice: voice.id,
          ...(engine === 'edge'
            ? { text: edgePreview(voice.id), preview: true }
            : { text: '海边的灯塔亮了起来。' }),
        })
        const pcm = execFileSync(
          'ffmpeg',
          ['-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'],
          { input: clip, maxBuffer: 4_000_000 },
        )
        assert.ok(pcm.length > 32_000 && pcm.length < 32_000 * 15)
        assert.ok(pcm.some((byte) => byte > 80))
        const bounds = audibleWindow(
          Float32Array.from(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2), (n) => n / 32768),
          16000,
        )
        assert.ok(bounds && bounds.end > bounds.begin)
        console.log(
          engine,
          voice.id,
          Math.round(pcm.length / 32) / 1000,
          's of audio in',
          (Date.now() - start) / 1000,
          's, exterior padding skipped (ms)',
          Math.round(bounds.begin * 1000 + pcm.length / 32 - bounds.end * 1000),
        )
      }
    }
  },
)
test(
  'installed local aligner returns UTF-16 positions with real gaps for two parts of the same utterance',
  { skip: !process.env.READER_SPEECH_LIVE, timeout: 160000 },
  async (t) => {
    const worker = new SpeechWorker(resolve(process.env.READER_SPEECH_SCRIPT || 'tools/tts/speech.py'))
    t.after(() => worker.stop())
    const text = '海边的灯塔亮了起来。又一艘小船靠岸了。'
    const audio = await worker.speak({ engine: 'kokoro', voice: 'zf_xiaoxiao', text })
    const marks = await worker.align(text, audio)
    assert.equal(marks.length, 17)
    assert.equal(marks[9].offset, text.indexOf('又'))
    assert.ok(marks[9].ms > 1000 && marks[9].ms < 3000)
    assert.ok(marks.every((m, i) => i === 0 || (m.offset > marks[i - 1].offset && m.ms >= marks[i - 1].ms)))
    const emoji = await worker.align('🌊' + text, audio)
    assert.equal(emoji[0].offset, 2)
    assert.equal(emoji[9].offset, text.indexOf('又') + 2)
  },
)

test('a missing optional clock is not repeatedly loaded for every paragraph', async (t) => {
  const folders = new FixtureFolders()
  const runtime = folders.make('yebian-alignment-')
  const script = join(runtime, 'script')
  const bin = join(runtime, 'qwen/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(script, '')
  writeFileSync(join(bin, 'python'), '#!/bin/sh\necho attempt >> calls\necho \'{"error":"load"}\'\n', {
    mode: 0o700,
  })
  const worker = new SpeechWorker(script, runtime)
  t.after(() => {
    worker.stop()
    folders.clean()
  })
  for (let i = 0; i < 3; i++) {
    worker.warmAlignment()
    await assert.rejects(worker.align('雾。', new Uint8Array([1])))
  }
  const calls = () => readFileSync(join(runtime, 'calls'), 'utf8').trim().split('\n').length
  assert.equal(calls(), 1)
  worker.stop()
  await assert.rejects(worker.align('雾。', new Uint8Array([1])))
  assert.equal(calls(), 2)
})

test('repositioning drains stale output and keeps one local model process hot', async (t) => {
  const folders = new FixtureFolders()
  const runtime = folders.make('yebian-warm-')
  const bin = join(runtime, 'qwen/bin')
  mkdirSync(bin, { recursive: true })
  const script = join(runtime, 'script')
  writeFileSync(script, '')
  const body = Buffer.alloc(150, 33).toString('base64')
  writeFileSync(
    join(bin, 'python'),
    '#!/bin/sh\necho boot >> calls\nwhile read -r line;do sleep 0.18; echo \'{"mp3":"' + body + '"}\';done\n',
    { mode: 0o700 },
  )
  const worker = new SpeechWorker(script, runtime)
  t.after(() => {
    worker.stop()
    folders.clean()
  })
  const request = { engine: 'qwen06', voice: 'Serena', text: '示例。' } as const
  const loading = assert.rejects(worker.speak(request), /已停止/)
  for (let i = 0; i < 100 && !existsSync(join(runtime, 'calls')); i++)
    await new Promise((r) => setTimeout(r, 10))
  worker.cancel()
  const another = assert.rejects(worker.speak(request), /已停止/)
  worker.cancel()
  const current = await worker.speak({ ...request, voice: 'Uncle_Fu' })
  await Promise.all([loading, another])
  assert.equal(current.length, 150)
  assert.equal(readFileSync(join(runtime, 'calls'), 'utf8'), 'boot\n')
})
test('a sample can play alongside book prefetch and an unavailable Edge voice never silently changes', async (t) => {
  const folders = new FixtureFolders()
  const runtime = folders.make('edge-sample-')
  const script = join(runtime, 'worker')
  const bin = join(runtime, 'voices/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(script, '')
  const body = Buffer.alloc(173, 17).toString('base64')
  writeFileSync(
    join(bin, 'python'),
    '#!/bin/sh\nwhile read -r line;do case "$line" in *YunJhe*) echo \'{"error":"noaudio"}\';; *) sleep .08;echo \'{"mp3":"' +
      body +
      '"}\';;esac;done\n',
    { mode: 0o700 },
  )
  const worker = new SpeechWorker(script, runtime)
  t.after(() => {
    worker.stop()
    folders.clean()
  })
  const req = { engine: 'edge', voice: 'zh-CN-XiaoxiaoNeural', text: '船缓缓靠岸了。' } as const
  const sample = { ...req, preview: true }
  const pair = await Promise.all([worker.speak(req), worker.speak(sample)])
  assert.deepEqual(
    pair.map((b) => b.length),
    [173, 173],
  )
  await assert.rejects(worker.speak({ ...sample, voice: 'zh-TW-YunJheNeural' }), /未返回音频/)
})

test('an aligner that closes input before reporting a load failure is only started once', async (t) => {
  const folders = new FixtureFolders()
  const runtime = folders.make('yebian-align-early-exit-')
  const script = join(runtime, 'script'),
    bin = join(runtime, 'qwen/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(script, '')
  writeFileSync(
    join(bin, 'python'),
    '#!/bin/sh\nexec 0<&-\necho attempt >> calls\nsleep 0.22\necho \'{"error":"load"}\'\n',
    { mode: 0o700 },
  )
  const worker = new SpeechWorker(script, runtime)
  t.after(() => {
    worker.stop()
    folders.clean()
  })
  worker.warmAlignment()
  const started = join(runtime, 'calls')
  for (let i = 0; i < 200 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(existsSync(started))
  await assert.rejects(worker.align('雾。', new Uint8Array(65536)), /加载失败|没有可用的语音对齐/)
  worker.warmAlignment()
  await assert.rejects(worker.align('云。', new Uint8Array(65536)), /没有可用的语音对齐/)
  assert.equal(readFileSync(started, 'utf8').trim(), 'attempt')
})
