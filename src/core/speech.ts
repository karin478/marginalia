const qwenVoices = [
  { id: 'Serena', name: 'Serena · 女' },
  { id: 'Uncle_Fu', name: 'Uncle Fu · 男' },
]
export const engines = {
  qwen06: { name: '千问 0.6B', voices: qwenVoices },
  qwen17: { name: '千问 1.7B', voices: qwenVoices },
  kokoro: {
    name: 'Kokoro',
    voices: [
      { id: 'zf_xiaoxiao', name: '晓晓 · 女' },
      { id: 'zm_yunxi', name: '云希 · 男' },
    ],
  },
  edge: {
    name: 'Edge TTS · 在线',
    voices: [
      { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 女' },
      { id: 'zh-CN-YunxiNeural', name: '云希 · 男' },
      { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 女' },
      { id: 'zh-CN-YunjianNeural', name: '云健 · 男' },
      { id: 'zh-CN-YunxiaNeural', name: '云夏 · 男' },
      { id: 'zh-CN-YunyangNeural', name: '云扬 · 男' },
      { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 东北话 · 女' },
      { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮 · 陕西话 · 女' },
      { id: 'zh-HK-HiuGaaiNeural', name: '晓佳 · 粤语 · 女' },
      { id: 'zh-HK-HiuMaanNeural', name: '晓曼 · 粤语 · 女' },
      { id: 'zh-HK-WanLungNeural', name: '云龙 · 粤语 · 男' },
      { id: 'zh-TW-HsiaoChenNeural', name: '晓臻 · 台湾 · 女' },
      { id: 'zh-TW-HsiaoYuNeural', name: '晓雨 · 台湾 · 女' },
      { id: 'zh-TW-YunJheNeural', name: '云哲 · 台湾 · 男' },
    ],
  },
}
export type Engine = keyof typeof engines
export type VoiceChoice = { engine: Engine; voice: string }
// Online auditions use only these fixed lines. Never convert or rewrite the reader's book.
export const edgePreview = (voice: string) =>
  /^zh-(TW|HK)-/.test(voice)
    ? '海邊的燈塔亮了起來，又一艘小船靠岸了。'
    : '海边的灯塔亮了起来，又一艘小船靠岸了。'
export type SpeechRequest = VoiceChoice & {
  book: string
  text: string
  online: boolean
  timed?: boolean
  preview?: boolean
}
// Milliseconds of media time and a UTF-16 position relative to the unchanged cue.
export type SpeechMark = { offset: number; ms: number }
export type SpeechClip = { audio: Uint8Array; cached: boolean; marks?: SpeechMark[] }
export type Spot = { section: number; start: number }
export type Cue = Spot & { end: number; text: string }
export type SpeechPrefs = VoiceChoice & { rate: number; cursor?: Spot & { seconds: number } }
// Media time is independent of playback speed. Expose useful stops here, with
// every five-hundredths of a step available on the fine-tuning slider.
export const speeds = [
  0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.7, 1.75, 1.8, 1.9, 2,
  2.1, 2.2, 2.25, 2.3, 2.4, 2.5, 2.6, 2.7, 2.75, 2.8, 2.9, 3, 3.25, 3.5, 3.75, 4,
]
export function availableSpeeds(rate: number) {
  return speeds.includes(rate) ? speeds : [...speeds, rate].sort((a, b) => a - b)
}
export const maxSpeechLength = 80
export function speechPrefs(value?: unknown): SpeechPrefs {
  const input = value as Partial<SpeechPrefs> | undefined
  const engine =
    typeof input?.engine === 'string' && Object.hasOwn(engines, input.engine) ? input.engine : 'qwen06'
  const voices = engines[engine].voices
  const voice = voices.find((v) => v.id === input?.voice)?.id ?? voices[0].id
  const r = input?.rate
  const rate = typeof r === 'number' && r >= 0.5 && r <= 4 && Number.isInteger(r * 20) ? r : 1
  const c = input?.cursor
  if (
    c &&
    Number.isSafeInteger(c.section) &&
    c.section >= 0 &&
    Number.isSafeInteger(c.start) &&
    c.start >= 0 &&
    Number.isFinite(c.seconds) &&
    c.seconds >= 0 &&
    c.seconds < 300
  ) {
    return { engine, voice, rate, cursor: { section: c.section, start: c.start, seconds: c.seconds } }
  }
  return { engine, voice, rate }
}

export type VoiceDefaults = { engine: Engine; voices: Partial<Record<Engine, string>>; rate: number }
export function saveChoice(prev: VoiceDefaults, choice: VoiceChoice & { rate: number }): VoiceDefaults {
  const { engine, voice, rate } = speechPrefs(choice)
  return { engine, rate, voices: { ...prev.voices, [engine]: voice } }
}
export function listeningDefaults(settings: Record<string, unknown>): VoiceDefaults {
  const stored = settings['listen.defaults'] as Partial<VoiceDefaults> | undefined
  let prefs: VoiceDefaults = { engine: 'qwen06', voices: {}, rate: 1 }
  if (stored && typeof stored.engine === 'string' && Object.hasOwn(engines, stored.engine)) {
    const voices: VoiceDefaults['voices'] = {}
    for (const key of Object.keys(engines) as Engine[]) {
      const match = engines[key].voices.find((v) => v.id === stored.voices?.[key])
      if (match) voices[key] = match.id
    }
    return { engine: stored.engine, voices, rate: speechPrefs(stored).rate }
  }
  // Existing book-specific saves are returned in write order during the migration.
  for (const [key, record] of Object.entries(settings)) {
    if (!/^listen\.[a-f0-9]{64}$/.test(key) || !record || typeof record !== 'object') continue
    const engine = (record as Partial<VoiceChoice>).engine
    if (typeof engine === 'string' && Object.hasOwn(engines, engine))
      prefs = saveChoice(prefs, speechPrefs(record))
  }
  return prefs
}
export function resumeSpeech(d: VoiceDefaults, saved: unknown) {
  const local = speechPrefs(saved)
  const choice = speechPrefs({ engine: d.engine, voice: d.voices[d.engine], rate: d.rate })
  if (local.cursor)
    choice.cursor = {
      ...local.cursor,
      seconds: local.engine === choice.engine && local.voice === choice.voice ? local.cursor.seconds : 0,
    }
  return choice
}

// Keep UTF-16 offsets into the untouched book. Prefer complete sentences, then
// clauses and word boundaries. Effective chunk size also limits Kokoro's phonemes.
export function splitSpeech(text: string) {
  const parts: { start: number; end: number }[] = []
  for (const line of text.matchAll(/[^\r\n]+/gu)) {
    let start = line.index
    const stop = start + line[0].length
    while (start < stop) {
      let end = Math.min(stop, start + maxSpeechLength)
      if (end < stop) {
        if (/[\uDC00-\uDFFF]/.test(text[end])) end--
        const piece = text.slice(start, end)
        const last = (pattern: RegExp) => {
          let offset = 0
          for (const m of piece.matchAll(pattern)) offset = m.index + m[0].length
          return offset
        }
        const boundary = last(/[。！？!?…]+[”’」』）】"]*|\.(?=\s)/gu) || last(/[，、,：:；;]\s*|\s+/gu)
        if (boundary) end = start + boundary
      }
      const raw = text.slice(start, end)
      const clean = raw.trim()
      if (/[\p{L}\p{N}]/u.test(clean)) {
        const offset = start + raw.length - raw.trimStart().length
        parts.push({ start: offset, end: offset + clean.length })
      }
      start = end
    }
  }
  return parts
}
type Readable = {
  sections: { text: string; auxiliary?: boolean }[]
  known: Set<number>
  load: (section: number) => Promise<unknown>
  pdf?: unknown
}

export class MissingPageText extends Error {
  constructor(readonly section: number) {
    super('第 ' + (section + 1) + ' 页没有可读文字，请先识别该页或跳过。')
  }
}

export class SpeechText {
  private recent = new Map<number, { text: string; parts: ReturnType<typeof splitSpeech> }>()
  constructor(private volume: Readable) {}
  async at(
    spot: Spot,
    step: -1 | 0 | 1 = 0,
    signal?: AbortSignal,
    withinSection = false,
  ): Promise<Cue | null> {
    let s = spot.section
    const v = this.volume
    while (s >= 0 && s < v.sections.length) {
      signal?.throwIfAborted()
      if (s !== spot.section && v.sections[s].auxiliary) {
        s += step < 0 ? -1 : 1
        continue
      }
      if (!v.known.has(s)) await v.load(s)
      signal?.throwIfAborted()
      const text = v.sections[s].text
      let segment = this.recent.get(s)
      if (segment?.text !== text) {
        if (this.recent.size >= 4) this.recent.delete(this.recent.keys().next().value!)
        segment = { text, parts: splitSpeech(text) }
        this.recent.set(s, segment)
      }
      const { parts } = segment
      if (!parts.length && v.pdf) throw new MissingPageText(s)
      if (parts.length) {
        let index = step < 0 ? parts.length - 1 : 0
        if (s === spot.section) {
          let lo = 0,
            hi = parts.length - 1
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (parts[mid].end > spot.start) hi = mid
            else lo = mid + 1
          }
          index = lo + step
        }
        const part = parts[index]
        if (part) return { section: s, ...part, text: text.slice(part.start, part.end) }
      }
      if (withinSection) break
      s += step < 0 ? -1 : 1
    }
    return null
  }
}

// Approximate only when a clip lacks local alignment (for example after changing
// reading mode mid-clip). Keep pauses on the previous word, never split a scalar.
export function estimatedMarks(text: string, duration: number): SpeechMark[] {
  const positions: SpeechMark[] = []
  let weight = 0
  for (const m of text.matchAll(/[A-Za-z]+(?:['-][A-Za-z]+)*|./gu)) {
    const c = m[0]
    if (/[\p{L}\p{N}]/u.test(c)) {
      positions.push({ offset: m.index, ms: weight })
      weight += Math.max(1, c.length / 3)
    } else if (/[。！？?!…]/.test(c)) weight += 1.8
    else if (/[，,:：；、;\s]/.test(c)) weight += 0.7
  }
  return positions.map(({ offset, ms }) => ({
    offset,
    ms: Math.round((duration * 1000 * ms) / Math.max(1, weight)),
  }))
}

export function speechOffset(text: string, seconds: number, duration: number, marks?: SpeechMark[]) {
  const list = marks?.length ? marks : estimatedMarks(text, duration)
  let lo = 0,
    hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (list[mid].ms <= seconds * 1000) lo = mid + 1
    else hi = mid
  }
  return list[Math.max(0, lo - 1)]?.offset ?? 0
}

export function speechTime(text: string, offset: number, duration: number, marks?: SpeechMark[]) {
  if (offset <= 0) return 0
  const list = marks?.length ? marks : estimatedMarks(text, duration)
  const position = list.find((m) => m.offset >= offset) ?? list.at(-1)
  return (position?.ms ?? 0) / 1000
}
