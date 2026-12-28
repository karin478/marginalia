import {
  engines,
  estimatedMarks,
  speechOffset,
  speechTime,
  type SpeechMark,
  speechPrefs,
  MissingPageText,
  type SpeechClip,
  type SpeechPrefs,
  type Spot,
  type Cue,
  type Engine,
  type SpeechText,
} from '../core/speech'
import type { Bridge } from '../core/bridge'
import { errText } from '../core/types'

type Transport = Pick<Bridge, 'speech' | 'stopSpeech' | 'clearSpeech'>
type View = {
  show: (state: ListenState) => void
  follow: (cue?: Cue) => void
  blocked?: (spot: Spot) => void
  save: (prefs: SpeechPrefs) => void
  here: () => Spot
  authorized?: () => boolean
  timed?: () => boolean
  track?: (spot: Spot) => void | boolean
}
export type ListenState = {
  phase: 'idle' | 'loading' | 'playing' | 'paused' | 'error' | 'ended' | 'consent' | 'preparing'
  prefs: SpeechPrefs
  cue?: Cue
  seconds: number
  duration: number
  cached: boolean
  message: string
}
type Window = { begin: number; end: number }
// Inspect the original media timeline, including cached MP3s. Never alter
// interior pauses, word timestamps or the cached bytes.
export function audibleWindow(data: Float32Array, sampleRate: number): Window | undefined {
  let first = 0,
    last = data.length - 1
  const quiet = (n: number) => Math.abs(n) < 0.002
  while (first < data.length && quiet(data[first])) first++
  while (last > first && quiet(data[last])) last--
  if (last - first < sampleRate * 0.06) return
  return {
    begin: Math.max(0, first / sampleRate - 0.055),
    end: Math.min(data.length / sampleRate, (last + 1) / sampleRate + 0.105),
  }
}
let decoder: OfflineAudioContext | undefined
async function detectWindow(bytes: Uint8Array) {
  try {
    decoder ??= new OfflineAudioContext(1, 1, 16000)
    const media = await decoder.decodeAudioData(new Uint8Array(bytes).buffer)
    if (media.numberOfChannels === 1) return audibleWindow(media.getChannelData(0), media.sampleRate)
  } catch {
    /* Native media playback can still decode the stream. */
  }
}
type Item = { cue: Cue; clip: SpeechClip | null; window?: Window } | { error: unknown; cue?: Cue } | null

type Upcoming = { ready: Promise<Item>; cue?: Cue; current?: boolean }

// One consumer, one sequential producer. A new location invalidates both, even
// if the former worker or a lazy EPUB section finishes loading after the jump.
export class Listening {
  state: ListenState
  private session = new AbortController()
  private ahead: Upcoming[] = []
  private online = false
  private url = ''
  private marks?: SpeechMark[]
  private lastOffset = -1
  private consentStart?: Spot
  private boundary?: ReturnType<typeof setTimeout>
  private until = 0
  private scheduleEnd() {
    clearTimeout(this.boundary)
    const a = this.audio
    if (!this.until || a.paused || this.state.phase !== 'playing' || !this.url) return
    const rest = (this.until - a.currentTime) / Math.max(0.5, a.playbackRate)
    if (rest <= 0.005) {
      this.move(1)
      return
    }
    this.boundary = setTimeout(() => this.scheduleEnd(), Math.max(12, rest * 1000))
  }
  private disposed = false
  private lastSave = 0
  constructor(
    private book: string,
    private text: SpeechText,
    prefs: SpeechPrefs,
    private api: Transport,
    private audio: HTMLAudioElement,
    private view: View,
  ) {
    this.state = {
      prefs,
      phase: 'idle',
      seconds: prefs.cursor?.seconds ?? 0,
      duration: 0,
      cached: false,
      message: '',
    }
    this.show({})
  }
  private show(delta: Partial<ListenState>) {
    if (this.disposed) return
    this.state = { ...this.state, ...delta }
    this.view.show(this.state)
  }
  private save(seconds = this.state.seconds) {
    const { prefs, cue } = this.state
    const cursor = cue ? { section: cue.section, start: cue.start, seconds } : prefs.cursor
    const next = speechPrefs({ ...prefs, cursor })
    this.show({ prefs: next })
    this.view.save(next)
    this.lastSave = Date.now()
  }
  // currentTime is in media seconds, including when seeking or changing speed.
  // A render frame normally does no layout work. Ask the stage only on a new word.
  sync(force = false) {
    const { cue, duration } = this.state
    if (this.disposed || !this.url || !cue || !duration || !this.view.track || !this.view.timed?.()) return
    const offset = speechOffset(cue.text, this.audio.currentTime, duration, this.marks)
    if (!force && offset === this.lastOffset) return
    if (this.view.track({ section: cue.section, start: cue.start + offset }) !== false)
      this.lastOffset = offset
  }
  private release() {
    clearTimeout(this.boundary)
    this.until = 0
    this.lastOffset = -1
    this.marks = undefined
    this.consentStart = undefined
    const a = this.audio
    a.onended = a.onseeked = a.ontimeupdate = a.onloadedmetadata = a.onerror = null
    a.pause()
    if (this.url) {
      a.removeAttribute('src')
      a.load()
      URL.revokeObjectURL(this.url)
      this.url = ''
    }
  }
  private reset(release = false) {
    this.session.abort()
    this.session = new AbortController()
    this.ahead = []
    this.release()
    void this.api.stopSpeech(release)
    return this.session.signal
  }
  private async clip(cue: Cue) {
    const { engine, voice } = this.state.prefs
    return this.api.speech({
      book: this.book,
      engine,
      voice,
      text: cue.text,
      timed: this.view.timed?.() ?? false,
      online: engine === 'edge' && (this.online || this.view.authorized?.() === true),
    })
  }
  private async read(
    spot: Spot,
    step: -1 | 0 | 1,
    signal: AbortSignal,
    onCue: (cue: Cue) => void,
  ): Promise<Item> {
    let cue: Cue | null = null
    try {
      cue = await this.text.at(spot, step, signal)
      if (!cue || signal.aborted) return null
      onCue(cue)
      const clip = await this.clip(cue)
      return { cue, clip, window: clip && !signal.aborted ? await detectWindow(clip.audio) : undefined }
    } catch (error) {
      return { error, cue: cue ?? undefined }
    }
  }
  private fill(signal: AbortSignal) {
    if (signal.aborted || this.state.phase !== 'playing' || !this.state.cue) return
    const limit = 2
    if (this.ahead.length >= limit) return
    const previous = this.ahead.at(-1)
    const current = this.state.cue
    const task: Upcoming = {
      ready: (async () => {
        let start = current
        if (previous) {
          const last = await previous.ready
          if (!last || 'error' in last || !last.clip || signal.aborted) return null
          start = last.cue
        }
        return this.read(start, 1, signal, (cue) => {
          task.cue = cue
          if (task.current) this.show({ cue })
        })
      })(),
    }
    this.ahead.push(task)
    void task.ready.then((item) => {
      if (item && !('error' in item) && item.clip && this.ahead.at(-1) === task) this.fill(signal)
    })
  }
  private fail(error: unknown) {
    this.reset()
    if (error instanceof MissingPageText) {
      const cursor = { section: error.section, start: 0, seconds: 0 }
      this.view.follow()
      this.show({ cue: undefined, seconds: 0, prefs: { ...this.state.prefs, cursor } })
      this.view.blocked?.(cursor)
      this.save()
    }
    this.show({ phase: 'error', message: errText(error), duration: 0 })
  }
  private async play(signal: AbortSignal) {
    try {
      this.audio.playbackRate = this.state.prefs.rate
      await this.audio.play()
      if (signal.aborted || this.audio.paused) return
      this.show({ phase: 'playing' })
      this.sync(true)
      this.fill(signal)
      this.scheduleEnd()
    } catch (error) {
      if (!signal.aborted && (error as Error).name !== 'AbortError')
        this.fail('音频无法播放，请清除本书听书缓存后重试。')
    }
  }
  private async consume(pending: Promise<Item>, signal: AbortSignal, seconds = 0, start?: Spot) {
    this.release()
    this.consentStart = start
    this.show({ phase: 'loading', seconds, duration: 0, cached: false, message: '' })
    const item = await pending
    if (signal.aborted) return
    if (!item) {
      this.reset()
      this.view.follow()
      const { engine, voice, rate } = this.state.prefs
      this.show({
        phase: 'ended',
        cue: undefined,
        prefs: { engine, voice, rate },
        seconds: 0,
        message: '本书已播完',
      })
      this.save()
      return
    }
    if ('error' in item) {
      if (item.cue) this.show({ cue: item.cue })
      this.fail(item.error)
      return
    }
    const { cue, clip } = item
    this.show({ cue })
    if (!clip) {
      if (this.state.prefs.engine !== 'edge') return this.fail('本机未能生成语音，请重试或选择其他本地引擎。')
      this.consentStart = start
      this.show({ phase: 'consent' })
      return
    }
    this.show({ cached: clip.cached })
    this.view.follow(cue)
    this.save(seconds)
    const a = this.audio
    const src = URL.createObjectURL(new Blob([new Uint8Array(clip.audio)], { type: 'audio/mpeg' }))
    this.url = src
    this.marks = clip.marks
    a.onloadedmetadata = () => {
      if (signal.aborted || this.url !== src) return
      if (!this.marks?.length) this.marks = estimatedMarks(cue.text, a.duration)
      const fromPage = start && start.section === cue.section && start.start > cue.start
      const target = fromPage
        ? speechTime(cue.text, start.start - cue.start, a.duration, this.marks)
        : seconds
      const window = item.window
      const begin = window && window.begin < a.duration ? window.begin : 0
      if (window && window.end < a.duration - 0.035) this.until = window.end
      a.currentTime = target > begin && target < a.duration - (fromPage ? 0 : 0.08) ? target : begin
      this.consentStart = undefined
      this.scheduleEnd()
      this.show({ duration: a.duration, seconds: a.currentTime })
      this.sync(true)
      if (fromPage) this.save()
    }
    a.onseeked = () => {
      if (!signal.aborted && this.url === src) {
        this.sync()
        this.scheduleEnd()
      }
    }
    a.ontimeupdate = () => {
      if (signal.aborted || this.url !== src) return
      this.show({ seconds: a.currentTime })
      this.sync()
      if (this.state.phase === 'playing' && Date.now() - this.lastSave > 3000) this.save()
    }
    a.onerror = () => {
      if (!signal.aborted && this.url === src) this.fail('音频读取失败，请清除本书听书缓存后重试。')
    }
    a.onended = () => {
      if (!signal.aborted && this.url === src) this.move(1)
    }
    a.src = src
    await this.play(signal)
  }
  from(spot?: Spot, seconds = 0, start?: Spot) {
    if (!spot) {
      spot = this.view.here()
      if (this.view.timed?.()) start = spot
    }
    const signal = this.reset()
    this.show({ cue: undefined })
    void this.consume(
      this.read(spot, 0, signal, (cue) => this.show({ cue })),
      signal,
      seconds,
      start,
    )
  }
  move(dir: -1 | 1) {
    if (this.state.phase === 'loading' || this.state.phase === 'preparing') return
    const here = this.state.cue ?? this.state.prefs.cursor ?? this.view.here()
    if (dir === 1 && this.ahead.length) {
      const task = this.ahead.shift()!
      task.current = true
      if (task.cue) this.show({ cue: task.cue })
      void this.consume(task.ready, this.session.signal)
      return
    }
    const signal = this.reset()
    const show = (cue: Cue) => this.show({ cue })
    const step = this.read(here, dir, signal, show)
    void this.consume(
      dir === 1 ? step : step.then((item) => item ?? this.read(here, 0, signal, show)),
      signal,
    )
  }
  toggle() {
    const s = this.state
    if (s.phase === 'preparing' || s.phase === 'loading') {
      this.reset(true)
      this.show({ phase: 'paused', message: '已停止准备' })
      this.save()
    } else if (s.phase === 'playing') {
      this.audio.pause()
      clearTimeout(this.boundary)
      this.show({ phase: 'paused', seconds: this.audio.currentTime })
      this.save()
    } else if (this.url && s.phase === 'paused') {
      this.show({ phase: 'loading' })
      void this.play(this.session.signal)
    } else if (s.phase === 'ended') {
      this.from({ section: 0, start: 0 })
    } else {
      this.from(s.cue ?? s.prefs.cursor, s.seconds, this.consentStart)
    }
  }
  consent(allow: boolean) {
    if (this.state.phase !== 'consent') return
    this.online = allow
    if (allow) this.from(this.state.cue, this.state.seconds, this.consentStart)
    else this.show({ phase: 'paused' })
  }
  revoke() {
    this.online = false
    if (this.state.prefs.engine !== 'edge') return
    const seconds = this.audio.currentTime || this.state.seconds
    this.reset(true)
    this.show({ phase: 'paused', duration: 0, seconds, cached: false, message: '已撤销本书的 Edge 授权' })
    this.save(seconds)
  }
  select(engine: Engine, voice = engines[engine].voices[0].id) {
    const { prefs, cue, phase, duration } = this.state
    if (engine === prefs.engine && voice === prefs.voice) return
    const resume = phase === 'playing' || phase === 'loading'
    const anchor =
      cue && duration && this.url
        ? {
            section: cue.section,
            start: cue.start + speechOffset(cue.text, this.audio.currentTime, duration, this.marks),
          }
        : this.consentStart
    const spot = cue ?? prefs.cursor ?? anchor
    if (engine !== prefs.engine) this.online = false
    const signal = this.reset(engine !== prefs.engine)
    this.consentStart = anchor
    this.show({
      prefs: speechPrefs({
        ...prefs,
        engine,
        voice,
        cursor: prefs.cursor ? { ...prefs.cursor, seconds: 0 } : undefined,
      }),
      phase: cue ? 'paused' : 'idle',
      seconds: 0,
      duration: 0,
      cached: false,
      message: '',
    })
    this.save(0)
    if (resume) {
      const here = spot ?? this.view.here()
      void this.consume(
        this.read(here, 0, signal, (cue) => this.show({ cue })),
        signal,
        0,
        anchor,
      )
    }
  }
  rate(rate: number) {
    const prefs = speechPrefs({ ...this.state.prefs, rate })
    this.audio.playbackRate = prefs.rate
    this.scheduleEnd()
    this.show({ prefs })
    this.save()
  }
  seek(seconds: number) {
    if (!this.url || !Number.isFinite(seconds)) return
    seconds = Math.max(0, Math.min(this.state.duration, seconds))
    this.audio.currentTime = seconds
    this.sync(true)
    this.show({ seconds })
    this.save()
  }
  async prepare() {
    if (this.state.prefs.engine === 'edge') return
    if (this.state.phase === 'playing') this.toggle()
    const signal = this.reset()
    const { section } = this.view.here()
    this.show({ phase: 'preparing', duration: 0, message: '正在准备本节' })
    let count = 0
    try {
      let cue = await this.text.at({ section, start: 0 }, 0, signal, true)
      while (cue && cue.section === section && !signal.aborted) {
        await this.clip(cue)
        if (signal.aborted) return
        this.show({ message: '本节已准备 ' + ++count + ' 段' })
        cue = await this.text.at(cue, 1, signal, true)
      }
      if (!signal.aborted)
        this.show({
          phase: 'paused',
          message: count ? '本节已准备好，共 ' + count + ' 段' : '本节没有可读文字',
        })
    } catch (error) {
      if (!signal.aborted) this.fail(error)
    }
  }
  async clear() {
    if (this.state.phase === 'playing') this.toggle()
    const signal = this.reset(true)
    this.online = false
    this.show({ phase: 'idle', cached: false, duration: 0, message: '' })
    try {
      await this.api.clearSpeech(this.book)
      if (!signal.aborted) this.show({ message: '本书听书缓存已清除' })
    } catch (error) {
      if (!signal.aborted) this.fail(error)
    }
  }
  dispose() {
    if (this.disposed) return
    if (this.state.phase === 'playing') this.save(this.audio.currentTime)
    this.disposed = true
    this.reset(true)
    this.view.follow()
  }
}
