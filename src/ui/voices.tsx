import { useEffect, useRef, useState } from 'react'
import { Check, Play, Square, Search } from 'lucide-react'
import { engines, edgePreview } from '../core/speech'
import { api, Icon, Modal } from './components'
import { errText } from '../core/types'

export const region = (id: string) =>
  id.startsWith('zh-HK')
    ? '粤语'
    : id.startsWith('zh-TW')
      ? '台湾'
      : id.includes('liaoning')
        ? '东北话'
        : id.includes('shaanxi')
          ? '陕西话'
          : '普通话'
export function Voices({
  selected,
  book,
  busy,
  close,
  select,
}: {
  selected: string
  book: string
  busy: boolean
  close: () => void
  select: (id: string) => void
}) {
  const [filter, search] = useState('')
  const [playing, show] = useState('')
  const [notice, report] = useState('')
  const [recent, history] = useState<string[]>([])
  const current = useRef<{ id: string; player?: HTMLAudioElement; url?: string }>({ id: '' })
  function stop() {
    const { player, url } = current.current
    current.current = { id: '' }
    if (player) {
      player.onended = null
      player.onerror = null
      player.pause()
    }
    if (url) URL.revokeObjectURL(url)
    show('')
  }
  useEffect(() => {
    void api.settings().then((s) => history(Array.isArray(s.recentVoices) ? s.recentVoices : []))
    return stop
  }, [])
  const play = async (id: string, name: string) => {
    const prior = current.current.id
    stop()
    report('')
    if (prior === id) return
    const handle = (current.current = { id } as typeof current.current)
    show(id)
    try {
      const clip = await api.speech({
        book,
        engine: 'edge',
        voice: id,
        text: edgePreview(id),
        online: true,
        preview: true,
      })
      if (current.current !== handle) return
      if (!clip?.audio.length) throw Error('服务没有返回音频，请稍后再试。')
      handle.url = URL.createObjectURL(new Blob([new Uint8Array(clip.audio)], { type: 'audio/mpeg' }))
      handle.player = new Audio(handle.url)
      handle.player.onended = stop
      handle.player.onerror = () => {
        stop()
        report(name + ' 暂时无法试听。')
      }
      await handle.player.play()
    } catch (e) {
      if (current.current === handle) {
        stop()
        report(name + ' · ' + errText(e))
      }
    }
  }
  const match = filter.trim().toLowerCase()
  const list = engines.edge.voices.filter((v) => (v.id + v.name + region(v.id)).toLowerCase().includes(match))
  const groups = ['最近使用', '普通话', '东北话', '陕西话', '粤语', '台湾']
  return (
    <Modal title="Edge 中文音色" close={close}>
      <label className="voice-find row">
        <Search size={16} />
        <input autoFocus placeholder="搜索音色、地区或性别" onChange={(e) => search(e.target.value)} />
      </label>
      <p className="muted">
        {busy
          ? '正在朗读时，点选音色会直接续播。暂停后可听固定样句。'
          : '在线试听仅向微软发送固定样句，不含书稿。'}
      </p>
      {notice && (
        <p role="alert" className="listen-error">
          {notice}
        </p>
      )}
      <div className="edge-directory">
        {!list.length && <p>没有匹配的声音。</p>}
        {groups.map((key) => {
          const items = list.filter((v) => (recent.includes(v.id) ? groups[0] : region(v.id)) === key)
          if (!items.length) return null
          if (key === groups[0]) items.sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id))
          return (
            <section key={key}>
              <h4>{key}</h4>
              {items.map((v) => {
                const [name] = v.name.split(' · ')
                const gender = v.name.endsWith('女') ? '女声' : '男声'
                return (
                  <div key={v.id} className="row voice-row">
                    <button
                      className="row"
                      aria-label={'选用 ' + name}
                      aria-pressed={v.id === selected}
                      onClick={() => {
                        stop()
                        select(v.id)
                        close()
                      }}
                    >
                      <span>{name}</span>
                      <small>
                        {region(v.id)} · {gender}
                        {v.id === 'zh-TW-YunJheNeural' && (
                          <span
                            className="voice-advisory"
                            title="微软有时无法合成这条声音，尤其是短句。可以先试听。"
                          >
                            {' '}
                            · 偶有无声
                          </span>
                        )}
                      </small>
                      {v.id === selected && <Check size={16} />}
                    </button>
                    <Icon
                      className="preview-voice"
                      name={playing === v.id ? '停止试听' : '在线听样句 ' + name}
                      disabled={busy || (!!playing && playing !== v.id)}
                      onClick={() => void play(v.id, name)}
                    >
                      {playing === v.id ? <Square /> : <Play />}
                    </Icon>
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
