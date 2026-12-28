import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AudioLines,
  BookOpen,
  Ellipsis,
  LoaderCircle,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  X,
} from 'lucide-react'
import {
  engines,
  listeningDefaults,
  saveChoice,
  resumeSpeech,
  availableSpeeds,
  SpeechText,
  type Cue,
  type Engine,
  type Spot,
} from '../core/speech'
import { errText } from '../core/types'
import { api, Icon, Modal, useLive } from './components'
import { Voices, region } from './voices'
import { Listening, type ListenState } from './listening'
import type { Volume } from './volume'
import './listen.css'

type Props = {
  book: string
  volume: Volume
  request?: Spot
  timed: boolean
  track: (spot: Spot) => void | boolean
  here: () => Spot
  follow: (cue?: Cue) => void
  blocked: (spot: Spot) => void
  close: () => void
  warn: (message: string) => void
}
const stamp = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
function WaitTime() {
  const [elapsed, update] = useState(0)
  useEffect(() => {
    const since = Date.now()
    const timer = window.setInterval(() => update(Math.floor((Date.now() - since) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return elapsed > 0 ? <span className="listen-elapsed">已等待 {elapsed} 秒</span> : null
}
export function Listen(props: Props) {
  const { book, volume, request, close } = props
  const live = useLive(props)
  const audio = useRef<HTMLAudioElement>(null)
  const player = useRef<Listening | null>(null)
  const [voicesOpen, toggleVoices] = useState(false)
  const [state, show] = useState<ListenState>()
  const [menu, openMenu] = useState<'options' | 'clear' | 'voices'>()
  const [remember, check] = useState(false)
  const [allowed, showPermission] = useState(false)
  const permission = useRef(false)
  const recent = useRef<string[]>([])
  const defaults = useRef(listeningDefaults({}))
  const keepDefaults = (choice: { engine: Engine; voice: string; rate: number }) => {
    defaults.current = saveChoice(defaults.current, choice)
    void api
      .setting('listen.defaults', defaults.current)
      .catch(() => live.current.warn('默认音色和倍速未保存'))
  }
  const keyEdge = 'edgeTrust.' + book
  const trust = (on: boolean) => {
    permission.current = on
    showPermission(on)
    void api.setting(keyEdge, on).catch(() => props.warn('本书的 Edge 授权未保存'))
  }
  useLayoutEffect(() => {
    let active = true
    const key = 'listen.' + book
    const start = (saved?: unknown) => {
      if (!active || !audio.current) return
      const deck = new Listening(
        book,
        new SpeechText(volume),
        resumeSpeech(defaults.current, saved),
        api,
        audio.current,
        {
          show,
          authorized: () => permission.current,
          follow: (cue) => live.current.follow(cue),
          here: () => live.current.here(),
          timed: () => live.current.timed,
          track: (spot) => live.current.track(spot),
          blocked: (spot) => live.current.blocked(spot),
          save: (value) => {
            void api.setting(key, value).catch(() => live.current.warn('听书进度保存失败'))
          },
        },
      )
      player.current = deck
      if (live.current.request) deck.from(live.current.request)
    }
    void api.settings().then(
      (s) => {
        if (!active) return
        permission.current = s[keyEdge] === true
        showPermission(permission.current)
        recent.current = Array.isArray(s.recentVoices) ? s.recentVoices : []
        defaults.current = listeningDefaults(s)
        if (!s['listen.defaults'] && Object.keys(defaults.current.voices).length) {
          void api
            .setting('listen.defaults', defaults.current)
            .catch(() => live.current.warn('默认音色和倍速未保存'))
        }
        start(s[key])
      },
      (e) => {
        if (active) live.current.warn(errText(e))
        start()
      },
    )
    const stop = () => {
      active = false
      player.current?.dispose()
      player.current = null
    }
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [book, volume])
  useLayoutEffect(() => {
    if (request) player.current?.from(request)
  }, [request])
  const deck = player.current
  useEffect(() => {
    if (!props.timed || !deck || state?.phase !== 'playing') return
    let frame = 0
    const tick = () => {
      deck.sync()
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [props.timed, deck, state?.phase])
  const controls = () => {
    if (!state || !deck) return null
    const { prefs, phase, cue, seconds, duration, cached, message } = state
    const { engine, voice, rate, cursor } = prefs
    const edge = engine === 'edge'
    const waiting = phase === 'loading' || phase === 'preparing'
    const playing = phase === 'playing'
    const status =
      phase === 'loading'
        ? edge
          ? '正在准备'
          : '正在准备语音'
        : phase === 'preparing'
          ? message
          : playing
            ? '正在朗读'
            : phase === 'ended'
              ? '本书已播完'
              : phase === 'error'
                ? '无法朗读'
                : phase === 'consent'
                  ? '等待同意'
                  : phase === 'paused'
                    ? '已暂停'
                    : cursor
                      ? '继续上次'
                      : '准备就绪'
    const hint = edge ? '在线 · 未缓存段落需发给微软' : '本地 · 点击正文可从该段开始'
    const detail =
      phase === 'preparing'
        ? '完成后可直接播放'
        : message && phase !== 'ended'
          ? message
          : (cue?.text ??
            (cursor
              ? '上次听到 ' + (volume.sections[cursor.section]?.title || '第 ' + (cursor.section + 1) + ' 节')
              : ''))
    const cancel = () => {
      check(false)
      deck.consent(false)
    }
    const selectEngine = (key: Engine) => {
      const next = defaults.current.voices[key] ?? engines[key].voices[0].id
      deck.select(key, next)
      keepDefaults({ engine: key, voice: next, rate })
    }
    const changeSpeed = (value: number) => {
      deck.rate(value)
      keepDefaults({ engine, voice, rate: value })
    }
    const selectVoice = (id: string) => {
      if (edge) {
        recent.current = [id, ...recent.current.filter((v) => v !== id)].slice(0, 3)
        void api.setting('recentVoices', recent.current)
      }
      deck.select(engine, id)
      keepDefaults({ engine, voice: id, rate })
    }
    return (
      <>
        <div className="listen-line row">
          <span className="listen-status row" role="status">
            {waiting ? <LoaderCircle className="listen-spin" /> : <AudioLines />}
            {status}
            {cached && duration > 0 ? ' · 缓存' : ''}
          </span>
          {phase === 'loading' && <WaitTime />}
          <span
            className={'listen-caption ellip' + (phase === 'error' ? ' listen-error' : '')}
            title={detail || hint}
          >
            {detail || hint}
          </span>
          {edge && detail && <span className="listen-online">微软在线</span>}
          <Icon name="关闭听书" onClick={close}>
            <X />
          </Icon>
        </div>
        <div className="listen-controls">
          <div className="listen-transport row">
            <Icon name="上一段" disabled={waiting} onClick={() => deck.move(-1)}>
              <SkipBack />
            </Icon>
            <Icon
              className="listen-toggle"
              name={waiting ? '停止准备' : playing ? '暂停朗读' : '播放朗读'}
              onClick={() => deck.toggle()}
            >
              {waiting ? <Square /> : playing ? <Pause /> : <Play />}
            </Icon>
            <Icon name="下一段" disabled={waiting} onClick={() => deck.move(1)}>
              <SkipForward />
            </Icon>
          </div>
          <div className="listen-position row">
            <span>{stamp(seconds)}</span>
            <input
              type="range"
              aria-label="本段进度"
              min={0}
              max={duration || 1}
              step={0.05}
              value={duration ? Math.min(seconds, duration) : 0}
              disabled={!duration}
              onChange={(e) => deck.seek(+e.target.value)}
            />
            <span>{duration ? stamp(duration) : '–:––'}</span>
          </div>
          <div className="listen-settings row" data-expanded={voicesOpen}>
            <button
              type="button"
              className="voice-compact"
              aria-expanded={voicesOpen}
              onClick={() => toggleVoices(!voicesOpen)}
            >
              声音
            </button>
            <select
              className="listen-engine"
              aria-label="朗读引擎"
              value={engine}
              onChange={(e) => selectEngine(e.target.value as Engine)}
            >
              {Object.entries(engines).map(([key, item]) => (
                <option key={key} value={key}>
                  {item.name}
                </option>
              ))}
            </select>
            <select
              className="listen-voice"
              aria-label="朗读音色"
              value={voice}
              onChange={(e) => selectVoice(e.target.value)}
            >
              {edge
                ? ['普通话', '东北话', '陕西话', '粤语', '台湾'].map((key) => (
                    <optgroup key={key} label={key}>
                      {engines.edge.voices
                        .filter((v) => region(v.id) === key)
                        .map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                    </optgroup>
                  ))
                : engines[engine].voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
            </select>
            {edge && (
              <Icon className="voice-directory-open" name="浏览 Edge 音色" onClick={() => openMenu('voices')}>
                <AudioLines />
              </Icon>
            )}
            <select
              className="listen-speed"
              aria-label="朗读倍速"
              value={rate}
              onChange={(e) => changeSpeed(+e.target.value)}
            >
              {availableSpeeds(rate).map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </div>
          <div className="listen-extras row">
            <Icon className="listen-here" name="从本页听" onClick={() => deck.from()}>
              <BookOpen />
              <span>从本页听</span>
            </Icon>
            <Icon name="听书选项" onClick={() => openMenu('options')}>
              <Ellipsis />
            </Icon>
          </div>
        </div>
        {phase === 'consent' && (
          <Modal title="使用 Edge TTS" close={cancel}>
            <p>
              这是微软的在线朗读服务。继续后，页边会逐段发送当前正文，提前准备下一段，最多预读两段。不会发送整本文件、笔记或对谈。
            </p>
            <blockquote className="excerpt green">{cue?.text}</blockquote>
            <p className="muted">默认仅限本次听书。已缓存的音频可离线播放。记住后可在「听书选项」撤销。</p>
            <label className="row trust-edge">
              <input type="checkbox" checked={remember} onChange={(e) => check(e.target.checked)} />
              记住本书的 Edge 授权
            </label>
            <div className="actions">
              <button className="secondary" data-focus="1" onClick={cancel}>
                取消
              </button>
              <button
                className="primary"
                onClick={() => {
                  if (remember) trust(true)
                  check(false)
                  deck.consent(true)
                }}
              >
                同意并播放
              </button>
            </div>
          </Modal>
        )}
        {menu === 'voices' && (
          <Voices
            book={book}
            selected={voice}
            busy={playing || waiting}
            select={selectVoice}
            close={() => openMenu(undefined)}
          />
        )}
        {menu === 'options' && (
          <Modal title="听书选项" close={() => openMenu(undefined)}>
            <div className="rate-controls">
              <div className="row spread">
                <strong>朗读倍速</strong>
                <output>{rate.toFixed(2)}×</output>
                <button className="subtle" onClick={() => changeSpeed(1)}>
                  恢复原速
                </button>
              </div>
              <div className="row">
                <button
                  aria-label="减慢 0.05 倍"
                  disabled={rate <= 0.5}
                  onClick={() => changeSpeed(Math.round(rate * 20 - 1) / 20)}
                >
                  −
                </button>
                <input
                  type="range"
                  min="0.5"
                  max="4"
                  step="0.05"
                  value={rate}
                  aria-label="精调朗读倍速"
                  aria-valuetext={rate + ' 倍'}
                  onChange={(e) => changeSpeed(+e.target.value)}
                />
                <button
                  aria-label="加快 0.05 倍"
                  disabled={rate >= 4}
                  onClick={() => changeSpeed(Math.round(rate * 20 + 1) / 20)}
                >
                  +
                </button>
              </div>
              <div className="row rate-stops">
                {[0.5, 1, 1.25, 1.5, 2, 2.5, 3, 4].map((n) => (
                  <button key={n} aria-pressed={rate === n} onClick={() => changeSpeed(n)}>
                    {n}×
                  </button>
                ))}
              </div>
            </div>
            <p>自动沿用上次的引擎、音色和倍速。每本书单独记住进度与 Edge 授权。</p>
            <p>
              {edge
                ? 'Edge TTS 通过第三方客户端连接微软，免密钥，可能受网络和服务限制。仅在播放时按需请求。'
                : '本机合成，首次加载模型可能需要几十秒。可以先生成当前分节的音频，减少连续播放时的等待。'}
            </p>
            <p className="muted">
              音频仅保存在这台 Mac 上。全部书籍共用 2 GB 缓存，空间不足时先移除最久未播放的片段。
            </p>
            <div className="actions">
              {allowed && (
                <button
                  className="subtle"
                  onClick={() => {
                    trust(false)
                    deck.revoke()
                    openMenu(undefined)
                  }}
                >
                  撤销本书的 Edge 授权
                </button>
              )}
              <button className="subtle" onClick={() => openMenu('clear')}>
                清除本书缓存
              </button>
              {!edge && (
                <button
                  className="primary"
                  disabled={waiting}
                  onClick={() => {
                    openMenu(undefined)
                    void deck.prepare()
                  }}
                >
                  预生成本节
                </button>
              )}
            </div>
          </Modal>
        )}
        {menu === 'clear' && (
          <Modal title="清除本书的听书缓存？" close={() => openMenu(undefined)}>
            <p>将停止朗读并移除这本书所有音色的缓存音频。书籍、笔记和听书进度都会保留。</p>
            <div className="actions">
              <button className="secondary" data-focus="1" onClick={() => openMenu(undefined)}>
                取消
              </button>
              <button
                className="primary"
                onClick={() => {
                  openMenu(undefined)
                  void deck.clear()
                }}
              >
                清除音频
              </button>
            </div>
          </Modal>
        )}
      </>
    )
  }
  return (
    <section className="listen" aria-label="听书控制">
      <audio ref={audio} />
      <div className="listen-inner">{controls()}</div>
    </section>
  )
}
