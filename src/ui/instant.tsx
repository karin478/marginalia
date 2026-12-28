import { lensNames, type Lens } from '../core/inquiry'
import { AnswerSize, useFloating } from './floating'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Copy, NotebookPen, RotateCw, X } from 'lucide-react'
import {
  type Passage,
  type Section,
  type Turn,
  type Provider,
  uid,
  errText,
  providerName,
  bookMode,
} from '../core/types'
import { makePrompt, surroundings } from '../core/reading'
import { requestDefaults } from '../core/models'
import { api, Icon, type Global, writeClipboard } from './components'
import type { SelectionInfo } from './stage'
import { Answer } from './answer'

type Props = {
  custom?: import('./inquiry').InquiryJob
  selection: SelectionInfo
  sections: Section[]
  title: string
  g: Global
  close: () => void
  append: (t: Turn) => boolean
  follow: (refs: Passage[], reply?: import('../core/types').QuotedReply) => void
  locate: (r: Passage) => void
}
export function Instant({ custom, selection, sections, title, g, close, append, follow, locate }: Props) {
  const [lens, choose] = useState<Lens>(custom?.lens ?? bookMode(g.agent.mode))
  const [tries, retry] = useState(0)
  const floating = useFloating(
    custom ? 'analysis' : 'explain',
    selection,
    custom ? 530 : 434,
    custom ? 680 : 524,
  )
  const { root } = floating
  const [state, set] = useState<{ provider: Provider; answer: string; error?: string; done?: boolean }>({
    provider: 'claude',
    answer: '',
  })
  const [job] = useState(() => {
    if (custom) return custom
    const pins = [selection.passage, ...(selection.continuations ?? [])]
    const refs = pins
      .slice(0, 6)
      .map((p) => ({ ...p, text: p.text.slice(0, 1700), end: p.start + Math.min(p.text.length, 1700) }))
    refs.push(...surroundings(sections, refs, 250, refs.slice(0, 2)).slice(0, 4))
    const question =
      '请简明解释前 ' +
      Math.min(6, pins.length) +
      ' 段选文，后附片段仅供理解上下文。先用「一般含义」讲通用知识或常见含义，再用「在这段话里」解释它在这本书、这段话中的意思和作用，标明出处。不要猜测未提供的情节。控制在 250 字内。'
    const withLens = (l: Lens) => ({
      prompt: makePrompt({
        title,
        question:
          l === 'strict'
            ? '仅依据这几段原文，说明选文在这里的含义、作用和依据。证据不足时明确说明，不补充书外知识。'
            : question,
        mode: l,
        scope: 'selection',
        refs,
        history: [],
      }),
    })
    return { refs, pins, withLens }
  })
  useEffect(() => {
    let active = true,
      id = '',
      answer = '',
      running = false,
      off = () => {}
    const send = (provider: Provider) => {
      if (!active) return
      const task = uid()
      id = task
      running = true
      answer = ''
      set({ provider, answer })
      const finish = (error?: string) => {
        if (!active || id !== task || !running) return
        running = false
        off()
        if ((error || !answer.trim()) && provider === 'claude') {
          send('codex')
          return
        }
        set({
          provider,
          answer,
          error: error || (!answer.trim() ? '没有收到解释，请重试。' : undefined),
          done: true,
        })
      }
      off = api.onReply((e) => {
        if (e.id !== task || !active || !running) return
        if (e.done) return finish(e.error)
        answer = e.replace ?? answer + (e.delta ?? '')
        set({ provider, answer })
      })
      let request
      try {
        request = job.withLens(lens)
      } catch (e) {
        off()
        running = false
        set({ provider, answer, error: errText(e), done: true })
        return
      }
      void api
        .ask({
          id,
          provider,
          ...requestDefaults(g.agent, provider),
          prompt: request.prompt,
          longSelection: custom?.longSelection,
        })
        .catch((e) => finish(errText(e)))
    }
    queueMicrotask(() => send('claude'))
    return () => {
      active = false
      off()
      if (running) void api.stop(id).catch(() => {})
    }
  }, [tries, job, lens])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.diagram-dialog'))
        close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.diagram-dialog[open]')) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [close])
  return (
    <section {...floating.frame} aria-label="选文速读" className="instant">
      {floating.handles}
      <header className="row" {...floating.head}>
        {floating.grip}
        <strong className="ellip">{selection.passage.text.slice(0, 65)}</strong>
        <span>{providerName[state.provider]}</span>
        <AnswerSize g={g} />
        {floating.enlarge}
        <Icon name="关闭解释" onClick={close}>
          <X />
        </Icon>
      </header>
      <div className="instant-text" style={{ fontSize: g.answerSize }}>
        {custom?.question && (
          <details className="quick-question">
            <summary>
              <span className="ellip">提问 · {custom.question}</span>
            </summary>
            <p>{custom.question}</p>
          </details>
        )}
        {state.answer ? (
          <Answer
            turn={{ refs: job.refs, answer: state.answer }}
            locate={(r) => {
              close()
              locate(r)
            }}
          />
        ) : (
          !state.done && (
            <div className="muted">
              {state.provider === 'claude' ? '正在解释选文…' : 'Claude 暂不可用，正在用 Codex 解释…'}
            </div>
          )
        )}
        {state.error && <p role="alert">{state.error}</p>}
      </div>
      <footer className="row">
        <button
          className="row"
          aria-label="到对谈继续"
          title={'把选文和已完成的回答带到对谈，发送给 ' + providerName[g.agent.provider] + '。'}
          onClick={() => {
            close()
            const answer = state.done && !state.error ? state.answer.trim() : ''
            follow(
              job.pins,
              answer
                ? {
                    provider: state.provider,
                    quote: answer.length > 4000 ? answer.slice(0, 3999) + '…' : answer,
                  }
                : undefined,
            )
          }}
        >
          到 {providerName[g.agent.provider]} 对谈继续 <ArrowUpRight size={14} />
        </button>
        <select
          className="instant-lens"
          title="更换方式会重新提问。两种方式都不搜索网页。"
          aria-label="更换回答方式并重新提问"
          value={lens}
          onChange={(e) => choose(e.target.value as Lens)}
        >
          {(Object.keys(lensNames) as Lens[]).map((l) => (
            <option key={l} value={l}>
              {lensNames[l]}
              {l !== lens ? ' · 重答' : ''}
            </option>
          ))}
        </select>
        {state.error ? (
          <Icon name="重试解释" onClick={() => retry((t) => t + 1)}>
            <RotateCw />
          </Icon>
        ) : (
          state.done && (
            <>
              <Icon name="复制解释" onClick={() => void writeClipboard(state.answer, g)}>
                <Copy />
              </Icon>
              <Icon
                name="写入本书笔记"
                onClick={() => {
                  const accepted = append({
                    provider: state.provider,
                    answer: state.answer,
                    question: custom?.question ?? selection.passage.text.slice(0, 120),
                    mode: lens,
                    refs: job.refs,
                    created: Date.now(),
                  })
                  if (accepted) close()
                }}
              >
                <NotebookPen />
              </Icon>
            </>
          )
        )}
      </footer>
    </section>
  )
}
