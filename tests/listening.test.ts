import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import {
  SpeechText,
  speechPrefs,
  type SpeechRequest,
  type SpeechPrefs,
  type Cue,
  type SpeechClip,
} from '../src/core/speech'
import { Listening, audibleWindow } from '../src/ui/listening'
function setup(overrides: Partial<SpeechPrefs> = {}) {
  const clips: SpeechRequest[] = []
  const saved: SpeechPrefs[] = []
  const spots: (Cue | undefined)[] = []
  const audio = {
    currentTime: 0,
    duration: 10,
    paused: true,
    playbackRate: 1,
    src: '',
    play() {
      this.paused = false
      return Promise.resolve()
    },
    pause() {
      this.paused = true
    },
    load() {},
    removeAttribute() {
      this.src = ''
    },
    onended: null as (() => void) | null,
    ontimeupdate: null as (() => void) | null,
    onloadedmetadata: null as (() => void) | null,
  }
  let stops = 0
  const port = {
    async speech(req: SpeechRequest): Promise<SpeechClip | null> {
      clips.push(req)
      return req.engine === 'edge' && !req.online
        ? null
        : { audio: new Uint8Array([255, 245, 76]), cached: false }
    },
    async stopSpeech() {
      stops++
    },
    async clearSpeech() {},
  }
  const source = new SpeechText({
    sections: [{ text: '第一段。\n第二段。\n第三段。\n第四段。' }, { text: '下一章。' }],
    known: new Set([0, 1]),
    load: async () => {},
  })
  const deck = new Listening(
    'book',
    source,
    speechPrefs(overrides),
    port,
    audio as unknown as HTMLAudioElement,
    {
      show() {},
      follow(cue) {
        spots.push(cue)
      },
      save(p) {
        saved.push(p)
      },
      here() {
        return { section: 0, start: 0 }
      },
    },
  )
  return { deck, port, clips, audio, saved, spots, stops: () => stops }
}
test('local playback stays ahead, reuses the prefetched clip, follows only audible text and remembers pause offset', async (t) => {
  const { deck, clips, spots, saved, audio } = setup()
  t.after(() => deck.dispose())
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'playing')
  assert.equal(spots.at(-1)?.text, '第一段。')
  assert.deepEqual(
    clips.map((x) => x.text),
    ['第一段。', '第二段。', '第三段。'],
  )
  audio.onended!()
  await tick()
  assert.deepEqual(
    clips.map((x) => x.text),
    ['第一段。', '第二段。', '第三段。', '第四段。'],
  )
  assert.equal(spots.at(-1)?.text, '第二段。')
  audio.currentTime = 2.3
  deck.toggle()
  deck.rate(1.5)
  assert.equal(audio.paused, true)
  assert.equal(saved.at(-1)?.cursor?.seconds, 2.3)
  deck.toggle()
  await tick()
  assert.equal(audio.playbackRate, 1.5)
  assert.equal(audio.currentTime, 2.3)
  assert.equal(clips.length, 4)
})
test('do not auto-send to Edge on selection, limit consent to the open session, and keep the next two segments warm', async (t) => {
  const { deck, clips, spots, audio, saved } = setup()
  t.after(() => deck.dispose())
  deck.select('edge', 'zh-CN-YunxiNeural')
  assert.equal(clips.length, 0)
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'consent')
  assert.equal(
    clips.some((r) => r.online),
    false,
  )
  deck.consent(false)
  assert.equal(audio.paused, true)
  deck.toggle()
  await tick()
  deck.consent(true)
  await tick()
  assert.deepEqual(
    clips.filter((r) => r.online).map((x) => x.text),
    ['第一段。', '第二段。', '第三段。'],
  )
  assert.equal(spots.at(-1)?.text, '第一段。')
  deck.select('qwen17', 'Serena')
  deck.select('edge', 'zh-CN-XiaoxiaoNeural')
  await tick()
  assert.equal(deck.state.phase, 'consent')
  assert.equal(
    saved.some((x) => 'online' in x),
    false,
  )
})
test('cancel and skip a loading sentence, ignore delayed results and release the worker on close', async () => {
  const { deck, port, audio, spots, stops } = setup()
  let finish!: (clip: SpeechClip) => void
  const normal = port.speech
  port.speech = () =>
    new Promise((r) => {
      finish = r
    })
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'loading')
  deck.toggle()
  assert.equal(audio.paused, true)
  port.speech = normal
  deck.move(1)
  await tick()
  finish({ cached: true, audio: new Uint8Array([1]) })
  await tick()
  assert.equal(spots.at(-1)?.text, '第二段。')
  deck.dispose()
  assert.equal(audio.paused, true)
  assert.equal(audio.src, '')
  assert.ok(stops() >= 2)
})
test('prepare the current section offline, leave playback and reading position untouched, never batch Edge', async (t) => {
  const { deck, clips, audio, spots } = setup()
  t.after(() => deck.dispose())
  deck.prepare()
  await tick()
  assert.deepEqual(
    clips.map((x) => x.text),
    ['第一段。', '第二段。', '第三段。', '第四段。'],
  )
  assert.equal(
    clips.some((r) => r.online),
    false,
  )
  assert.equal(audio.paused, true)
  assert.equal(spots.filter(Boolean).length, 0)
  deck.select('edge', 'zh-CN-XiaoxiaoNeural')
  deck.prepare()
  await tick()
  assert.equal(clips.length, 4)
})
test('saved time applies only to the saved cue and paused changes do not autoplay, failures stay retryable', async (t) => {
  const { deck, port, audio, clips, saved } = setup({ cursor: { section: 1, start: 0, seconds: 3 } })
  t.after(() => deck.dispose())
  deck.toggle()
  await tick()
  audio.onloadedmetadata!()
  assert.equal(audio.currentTime, 3)
  assert.equal(clips[0].text, '下一章。')
  deck.toggle()
  deck.select('kokoro', 'zm_yunxi')
  assert.equal(deck.state.phase, 'paused')
  assert.equal(saved.at(-1)?.cursor?.seconds, 0)
  const normal = port.speech
  port.speech = async () => {
    throw Error('测试错误')
  }
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'error')
  assert.equal(audio.paused, true)
  port.speech = normal
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'playing')
  audio.onended!()
  await tick()
  assert.equal(deck.state.phase, 'ended')
  assert.equal(saved.at(-1)?.cursor, undefined)
})
test('while waiting for the next cue, cancel and resume targets that next cue, not the one just heard', async (t) => {
  const { deck, port, audio, saved } = setup()
  t.after(() => deck.dispose())
  const normal = port.speech
  port.speech = async (req) => (req.text === '第二段。' ? new Promise(() => {}) : normal(req))
  deck.toggle()
  await tick()
  audio.onended!()
  await tick()
  assert.equal(deck.state.phase, 'loading')
  assert.equal(deck.state.cue?.text, '第二段。')
  deck.toggle()
  assert.equal(saved.at(-1)?.cursor?.start, 5)
  port.speech = normal
  deck.toggle()
  await tick()
  assert.equal(deck.state.cue?.text, '第二段。')
  assert.equal(deck.state.phase, 'playing')
})
test('rapid next clicks while a clip is being loaded do not trigger overlapping audio', async (t) => {
  const { deck, port, spots } = setup()
  t.after(() => deck.dispose())
  const normal = port.speech
  let done!: (clip: SpeechClip) => void
  port.speech = async (req) =>
    req.text === '第二段。'
      ? new Promise((r) => {
          done = r
        })
      : normal(req)
  deck.toggle()
  await tick()
  deck.move(1)
  deck.move(1)
  done({ cached: true, audio: new Uint8Array([1]) })
  await tick()
  assert.deepEqual(
    spots.map((s) => s?.text),
    ['第一段。', '第二段。'],
  )
  assert.equal(deck.state.cue?.text, '第二段。')
})
test('a cached Edge clip never carries consent over to the first uncached paragraph', async (t) => {
  const { deck, port, audio, clips } = setup({ engine: 'edge' })
  t.after(() => deck.dispose())
  const normal = port.speech
  port.speech = async (req) =>
    req.text === '第一段。' ? { cached: true, audio: new Uint8Array([1]) } : normal(req)
  deck.toggle()
  await tick()
  assert.equal(deck.state.cached, true)
  assert.equal(deck.state.phase, 'playing')
  audio.onended!()
  await tick()
  assert.equal(deck.state.phase, 'consent')
  assert.equal(deck.state.cue?.text, '第二段。')
  assert.ok(clips.every((r) => !r.online))
})
test('a blank PDF discovered in advance interrupts only on arrival and retry resumes there after OCR', async (t) => {
  const { port, audio, clips } = setup()
  const sections = [{ text: '第一页。' }, { text: '' }, { text: '第三页。' }]
  const src = new SpeechText({ sections, known: new Set([0, 1, 2]), pdf: true, load: async () => {} })
  const locations: number[] = []
  const deck = new Listening('book', src, speechPrefs(), port, audio as unknown as HTMLAudioElement, {
    show() {},
    here() {
      return { section: 0, start: 0 }
    },
    follow() {},
    save() {},
    blocked(spot) {
      locations.push(spot.section)
    },
  })
  t.after(() => deck.dispose())
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'playing')
  assert.deepEqual(locations, [])
  audio.onended!()
  await tick()
  assert.equal(deck.state.phase, 'error')
  assert.deepEqual(locations, [1])
  assert.equal(deck.state.prefs.cursor?.section, 1)
  sections[1].text = '第二页已识别。'
  deck.toggle()
  await tick()
  assert.equal(deck.state.cue?.text, '第二页已识别。')
  assert.deepEqual(
    clips.map((c) => c.text),
    ['第一页。', '第二页已识别。', '第三页。'],
  )
})
test('settings and cached time never retain book text, permission or an invalid offset after a seek', async (t) => {
  const { deck, saved, audio } = setup()
  t.after(() => deck.dispose())
  deck.toggle()
  await tick()
  audio.onloadedmetadata!()
  deck.seek(-4)
  assert.equal(audio.currentTime, 0)
  deck.seek(4.25)
  assert.equal(saved.at(-1)?.cursor?.seconds, 4.25)
  assert.equal(JSON.stringify(saved).includes('第一段。'), false)
  deck.seek(50)
  assert.equal(audio.currentTime, audio.duration)
})
test('a missing local result never opens an Edge permission request', async (t) => {
  const { port, deck } = setup()
  t.after(() => deck.dispose())
  port.speech = async () => null
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'error')
  assert.ok(!deck.state.message.includes('Edge'))
})

test('an actual word clock follows mid-clip at 2x, on backwards seek, and on resuming a saved word', async (t) => {
  const { audio, port } = setup()
  const played: number[] = []
  const text = new SpeechText({
    sections: [{ text: '标题\n灯亮了，船靠岸。' }],
    known: new Set([0]),
    load: async () => {},
  })
  const offsets = [0, 1, 2, 4, 5, 6]
  const starts = [0, 160, 440, 3000, 3600, 3900]
  port.speech = async (req) => {
    assert.equal(req.timed, true)
    return {
      cached: true,
      audio: new Uint8Array([1]),
      marks: offsets.map((offset, i) => ({ offset, ms: starts[i] })),
    }
  }
  const deck = new Listening(
    'book',
    text,
    speechPrefs({ cursor: { section: 0, start: 3, seconds: 3.7 } }),
    port,
    audio as unknown as HTMLAudioElement,
    {
      here() {
        return { section: 0, start: 0 }
      },
      show() {},
      save() {},
      follow() {},
      timed() {
        return true
      },
      track(spot) {
        played.push(spot.start)
      },
    },
  )
  t.after(() => deck.dispose())
  deck.toggle()
  await tick()
  assert.equal(deck.state.phase, 'playing')
  audio.onloadedmetadata!()
  assert.equal(played.at(-1), 8)
  deck.rate(2)
  deck.seek(2.99)
  assert.equal(played.at(-1), 5)
  audio.currentTime = 3
  audio.ontimeupdate!()
  assert.equal(played.at(-1), 7)
  deck.toggle()
  deck.seek(0.17)
  assert.equal(played.at(-1), 4)
  const prior = played.length
  deck.dispose()
  deck.sync()
  assert.equal(played.length, prior)
})

test('start on this page uses the first visible word even after Edge confirmation', async (t) => {
  const { audio, port } = setup()
  const followed: number[] = []
  const text = new SpeechText({
    sections: [{ text: '灯亮了，船靠岸。' }],
    known: new Set([0]),
    load: async () => {},
  })
  port.speech = async (req) =>
    req.online
      ? {
          cached: false,
          audio: new Uint8Array([1]),
          marks: [
            { offset: 0, ms: 0 },
            { offset: 4, ms: 3150 },
            { offset: 5, ms: 3420 },
          ],
        }
      : null
  const deck = new Listening(
    'book',
    text,
    speechPrefs({ engine: 'edge' }),
    port,
    audio as unknown as HTMLAudioElement,
    {
      here() {
        return { section: 0, start: 4 }
      },
      show() {},
      save() {},
      follow() {},
      timed() {
        return true
      },
      track(spot) {
        followed.push(spot.start)
      },
    },
  )
  t.after(() => deck.dispose())
  deck.from()
  await tick()
  assert.equal(deck.state.phase, 'consent')
  deck.consent(true)
  await tick()
  audio.onloadedmetadata!()
  assert.equal(audio.currentTime, 3.15)
  assert.equal(followed.at(-1), 4)
  assert.equal(deck.state.prefs.cursor?.seconds, 3.15)
})

test('switches in flight keep the spoken word, speed and play intent, invalidating stale voices', async (t) => {
  const { deck, port, audio, clips } = setup({ rate: 1.5 })
  t.after(() => deck.dispose())
  const orig = port.speech
  port.speech = async (req) => ({
    ...(await orig(req))!,
    marks: [
      { offset: 0, ms: 0 },
      { offset: 1, ms: req.voice === 'Uncle_Fu' ? 1800 : 3100 },
      { offset: 2, ms: 6000 },
    ],
  })
  deck.toggle()
  await tick()
  audio.onloadedmetadata!()
  audio.currentTime = 3.5
  deck.select('kokoro')
  deck.select('qwen17', 'Uncle_Fu')
  await tick()
  assert.equal(deck.state.phase, 'playing')
  audio.onloadedmetadata!()
  assert.equal(audio.playbackRate, 1.5)
  assert.equal(audio.currentTime, 1.8)
  assert.equal(deck.state.cue?.text, '第一段。')
  assert.equal(clips.at(-1)?.voice, 'Uncle_Fu')
  deck.toggle()
  deck.select('qwen17', 'Serena')
  await tick()
  assert.equal(audio.paused, true)
  deck.toggle()
  await tick()
  audio.onloadedmetadata!()
  assert.equal(audio.currentTime, 3.1)
})
test('trim only external silence, retain quiet endings and internal pauses', () => {
  const data = new Float32Array(4000)
  data.fill(0.1, 500, 1300)
  data.fill(-0.02, 2100, 2900)
  const w = audibleWindow(data, 1000)!
  assert.ok(w.begin >= 0.4 && w.begin <= 0.48)
  assert.ok(w.end >= 2.975 && w.end <= 3.06)
  assert.equal(audibleWindow(new Float32Array(900), 1000), undefined)
})
