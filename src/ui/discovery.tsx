import { useEffect, useMemo, useRef, useState } from 'react'
import { api, Modal } from './components'
import type { AgentConfig, Passage, Section } from '../core/types'
import { errText, providerName, uid } from '../core/types'
import { requestDefaults } from '../core/models'
import { discoveryResults, parsePlan, planPrompt, seedWords, scriptHint } from '../core/discovery'

type Props = {
  title: string
  question: string
  sections: Section[]
  limit: number
  agent: AgentConfig
  clipped: boolean
  chapter?: boolean
  take: (p: Passage[], q: string) => void
  close: () => void
}
export function Discovery({ title, question, sections, limit, agent, clipped, chapter, take, close }: Props) {
  const [q, query] = useState(question)
  const [raw, edit] = useState(seedWords(question).join('，'))
  const [terms, search] = useState(raw)
  const [hints, suggest] = useState<number[]>([])
  const [selected, choose] = useState<Passage[]>([])
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const stop = useRef<() => void>(() => {})
  const clue = scriptHint(sections)
  const prompt = useMemo(() => planPrompt(title, q, sections), [title, q, sections])
  const results = useMemo(
    () => discoveryResults(sections, { keywords: terms.split(/[,，、\n]+/), sections: hints }),
    [sections, terms, hints],
  )
  useEffect(() => () => stop.current(), [])
  useEffect(() => {
    const timer = setTimeout(() => search(raw), 160)
    return () => clearTimeout(timer)
  }, [raw])
  function plan() {
    if (busy || !q.trim()) return
    setBusy(true)
    fail('')
    const id = uid()
    let reply = '',
      done = false
    function finish(message?: string) {
      if (done) return
      done = true
      off()
      setBusy(false)
      if (message) {
        fail(message)
        return
      }
      try {
        const plan = parsePlan(reply, sections.length)
        edit(plan.keywords.join('，'))
        search(plan.keywords.join('，'))
        suggest(plan.sections)
      } catch (e) {
        fail(errText(e))
      }
    }
    const off = api.onReply((e) => {
      if (e.id !== id || done) return
      reply = e.replace ?? reply + (e.delta ?? '')
      if (e.done) finish(e.error)
    })
    stop.current = () => {
      if (!done) {
        done = true
        off()
        void api.stop(id)
      }
    }
    void api
      .ask({ id, provider: agent.provider, ...requestDefaults(agent), prompt })
      .catch((e) => finish(errText(e)))
  }
  const key = (p: Passage) => p.section + '-' + p.start + '-' + p.end
  return (
    <Modal
      title={'找原文' + (clipped ? ' · 只查读过的部分' : chapter ? ' · 只查本章' : '')}
      close={close}
      wide
    >
      <div className="discover row">
        <input
          value={q}
          data-focus="1"
          placeholder="还记得大意吗？"
          disabled={busy}
          maxLength={6000}
          onChange={(e) => {
            query(e.target.value)
            edit(seedWords(e.target.value).join('，'))
            suggest([])
          }}
        />
        {busy ? (
          <button
            className="outline"
            onClick={() => {
              stop.current()
              setBusy(false)
            }}
          >
            停止扩展
          </button>
        ) : (
          <button className="secondary" disabled={!q.trim()} onClick={plan}>
            让 {providerName[agent.provider]} 扩展检索词
          </button>
        )}
      </div>
      <details className="plan-info">
        <summary>扩展会单独调用一次模型，发送书名、问题、目录节选和语言提示。查看发送内容</summary>
        <pre className="preview">{prompt}</pre>
      </details>
      <div className="discover row">
        <input
          value={raw}
          placeholder="用逗号分隔关键词"
          maxLength={500}
          onChange={(e) => {
            edit(e.target.value)
            suggest([])
          }}
        />
        <span className="muted">本机检索 · 最多 8 个词</span>
      </div>
      {clue && <p className="hint">{clue}</p>}
      {error && <p className="warn hint">{error}</p>}
      {!!selected.length && (
        <div className="discovery-picked">
          {selected.map((r) => (
            <button
              key={key(r)}
              className="ellip"
              title={'移除 · ' + r.text}
              aria-label={'移除已选原文 ' + r.title}
              onClick={() => choose(selected.filter((x) => key(x) !== key(r)))}
            >
              {r.title} · {r.text.slice(0, 22)} ×
            </button>
          ))}
        </div>
      )}
      <div className="cross-results discovery-list">
        {!results.length && (
          <p className="hint">
            {busy
              ? '正在寻找相关表达…'
              : !raw.trim()
                ? '试试人物名、概念或记得的几个词。'
                : '已载入的正文里没有找到。试试更短的词，或让模型给出相关表达。'}
          </p>
        )}
        {results.map((r) => {
          const checked = selected.some((x) => key(x) === key(r))
          return (
            <button
              className="cross-result discovery-match"
              key={key(r)}
              disabled={!checked && selected.length >= limit}
              aria-pressed={checked}
              onClick={() => choose(checked ? selected.filter((x) => key(x) !== key(r)) : [...selected, r])}
            >
              <strong>
                {checked ? '✓ ' : ''}
                {r.title} · {r.basis}
                {r.ocr ? ' · OCR' : ''}
              </strong>
              <p>{r.text}</p>
            </button>
          )
        })}
      </div>
      <div className="actions">
        <small>
          已选 {selected.length} / {limit}
        </small>
        {selected.length > 0 && (
          <button className="subtle" onClick={() => choose([])}>
            清空
          </button>
        )}
        <button className="primary" disabled={busy || !selected.length} onClick={() => take(selected, q)}>
          加入提问
        </button>
      </div>
    </Modal>
  )
}
