import { useState, useEffect, useMemo, useRef } from 'react'
import type { AgentConfig, Book, Passage } from '../core/types'
import { uid, errText, providerName, defaultEffort } from '../core/types'
import {
  studyPrompt,
  studyPlan,
  studyDigest,
  verifiedFindings,
  askForEvidence,
  type StudyRange,
  type Study,
} from '../core/study'
import { api, Modal } from './components'
import type { Volume } from './volume'

type StudyProps = {
  book: Pick<Book, 'id' | 'title'>
  v: Volume
  agent: AgentConfig
  question: string
  initial: () => StudyRange
  take: (hits: Passage[], q: string) => void
  previewPins: boolean
  revision: number
}
const key = (p: Passage) => p.section + '-' + p.start + '-' + p.end
export function StudyWorkbench({
  book,
  v,
  agent,
  question,
  initial,
  take,
  previewPins,
  revision,
}: StudyProps) {
  const [shown, show] = useState(false)
  const [state, assign] = useState<Study | null>(null)
  const [old, keep] = useState<Study | null>(null)
  const [draft, edit] = useState(question.slice(0, 1200))
  const [target, range] = useState(initial)
  const [busy, running] = useState(false)
  const [error, fail] = useState('')
  const [loaded, ready] = useState(false)
  const [detail, expand] = useState(false)
  const [n, see] = useState(0)
  const [selected, choose] = useState<Passage[]>([])
  const controller = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void api.study(book.id).then((task) => {
      if (alive.current) {
        assign(task)
        keep(task)
        ready(true)
      }
    })
    return () => {
      alive.current = false
      controller.current?.abort()
    }
  }, [book.id])
  const active = state?.range ?? target
  const q = state?.question ?? draft
  const provider = state?.provider ?? agent.provider
  const model = state?.model ?? agent.model
  const effort = (state ? state.effort : agent.effort) ?? defaultEffort(provider)
  const plan = useMemo(
    () => (shown || busy ? studyPlan(v.sections, active) : { parts: [], characters: 0, skipped: 0 }),
    [active, v, revision, shown, busy],
  )
  const remaining = plan.parts.length - (state?.next ?? 0)
  const title = v.pdf ? '页' : '节'
  const validRange =
    Number.isInteger(active.first) &&
    Number.isInteger(active.last) &&
    active.first >= 0 &&
    active.last >= active.first &&
    active.last < v.sections.length
  const indexed =
    validRange &&
    (active.spans
      ? active.spans.every((s) => v.known.has(s.section))
      : v.sections.slice(active.first, active.last + 1).every((_, i) => v.known.has(active.first + i)))
  const allowed =
    loaded &&
    !busy &&
    !!q.trim() &&
    remaining > 0 &&
    remaining <= 100 &&
    indexed &&
    (!state || plan.parts.length === state.total)
  const status = state
    ? '已完成 ' + state.next + ' / ' + state.total
    : '预计调用 ' + plan.parts.length + ' 次'
  const run = async () => {
    if (!allowed) return
    running(true)
    fail('')
    expand(false)
    const abort = (controller.current = new AbortController())
    try {
      const digest = await studyDigest(plan)
      if (abort.signal.aborted) return
      if (state && digest !== state.digest) throw Error('正文或识别结果有变化。请用当前文本重新开始研读。')
      let job: Study = state ?? {
        range: target,
        provider,
        model,
        effort,
        question: q.trim(),
        total: plan.parts.length,
        next: 0,
        hits: [],
        rejected: 0,
        digest,
      }
      if (!state) {
        await api.saveStudy(book.id, job)
        if (!alive.current) return
        assign(job)
        keep(job)
      }
      for (let i = job.next; i < plan.parts.length && !abort.signal.aborted; i++) {
        see(i)
        const refs = plan.parts[i]
        const prompt = studyPrompt(book.title, job.question, refs)
        const reply = await askForEvidence(api, { provider, model, effort, prompt, id: uid() }, abort.signal)
        if (abort.signal.aborted) break
        const { hits, rejected } = verifiedFindings(refs, reply)
        job = { ...job, hits: [...job.hits, ...hits], rejected: job.rejected + rejected, next: i + 1 }
        await api.saveStudy(book.id, job)
        if (!alive.current) return
        assign(job)
        keep(job)
      }
    } catch (e) {
      if (alive.current) fail(errText(e))
    } finally {
      if (alive.current) running(false)
    }
  }
  const setTarget = (value: StudyRange) => {
    range(value)
    see(0)
    fail('')
  }
  const current = plan.parts[n]
  return (
    <>
      <button
        className="study-open"
        aria-label="分段研读"
        title="逐批查找可核对的引文"
        disabled={!loaded}
        onClick={() => {
          if (!state) {
            setTarget(initial())
            edit(question.slice(0, 1200))
          }
          show(true)
        }}
      >
        研读{state && <i className={busy ? 'reading' : ''} />}
      </button>
      {shown && (
        <Modal title="分段研读" close={() => show(false)} wide>
          <section className="study">
            {state ? (
              <h3>{q}</h3>
            ) : (
              <textarea
                data-focus="1"
                rows={2}
                value={draft}
                maxLength={1200}
                onChange={(e) => edit(e.target.value)}
                placeholder="想沿着什么问题读？例如，作者怎样一步步推翻最初的假设？"
              />
            )}
            {!state && (
              <div className="row study-range">
                <button className="secondary" onClick={() => setTarget(initial())}>
                  {initial().title}
                </button>
                <button
                  className="outline"
                  onClick={() =>
                    setTarget({ first: 0, last: v.sections.length - 1, from: 0, title: '整本书' })
                  }
                >
                  整本书
                </button>
                <span>第</span>
                <input
                  aria-label="从第几节开始"
                  type="number"
                  min={1}
                  max={v.sections.length}
                  value={active.first + 1 || ''}
                  onChange={(e) =>
                    setTarget({ first: +e.target.value - 1, last: active.last, from: 0, title: '自选范围' })
                  }
                />
                <span>至</span>
                <input
                  aria-label="读到第几节"
                  type="number"
                  min={1}
                  max={v.sections.length}
                  value={active.last + 1 || ''}
                  onChange={(e) =>
                    setTarget({ first: active.first, last: +e.target.value - 1, from: 0, title: '自选范围' })
                  }
                />
                <span>
                  {title}，共 {v.sections.length} {title}
                </span>
              </div>
            )}
            <div className="study-summary">
              <div className="spread row">
                <b>
                  {providerName[provider]}
                  {model ? ' · ' + model : ''} · {effort} · {status}
                </b>
                <span>
                  {active.title} · {plan.characters.toLocaleString()} 字符
                </span>
              </div>
              {state && <progress value={state.next} max={state.total} />}
              {!state || state.next < state.total ? (
                <p>
                  {active.spans
                    ? '逐批发送书名、问题和你选中的原文，不含段落之间的文字、旧回答或笔记。'
                    : '按顺序发送书名、问题及所选范围内的全部可提取文字。'}
                  每批单独使用账号额度。可收起继续读，离开本书会暂停。
                </p>
              ) : (
                <p>研读已完成。选择原句放回对谈，确认后再发送问题。</p>
              )}
              {plan.skipped > 0 && <p>跳过 {plan.skipped} 个没有可提取文字的分节或页面。</p>}
              {active.spans && !plan.characters ? (
                <p className="warn">
                  仅支持本书中能定位的纯文字选文。图片、其他书和带批注的材料请用普通问答，或另选研读范围。
                </p>
              ) : !validRange ? (
                <p className="warn">请填写书中有效的起止位置。</p>
              ) : !indexed ? (
                <p>书籍仍在索引，完成后可开始。</p>
              ) : remaining > 100 ? (
                <p className="warn">本次超过 100 批。请缩小范围，分次研读。</p>
              ) : !plan.parts.length ? (
                <p>范围内没有可用文字。</p>
              ) : null}
              {state && (
                <p>
                  已核对 {state.hits.length} 条 · {state.rejected} 条未匹配。只核对字句，相关性需自行判断。
                </p>
              )}
              {!state && old && <p>确认开始时，会替换上次研读的进度和摘句。已有对谈和笔记保留。</p>}
            </div>
            {!!plan.parts.length && (
              <div className="row study-sent">
                <select aria-label="选择发送批次" value={n} onChange={(e) => see(+e.target.value)}>
                  {plan.parts.map((part, i) => (
                    <option key={i} value={i}>
                      第 {i + 1} 批 · {part[0].section + 1} 至 {part.at(-1)!.section + 1} {title}
                    </option>
                  ))}
                </select>
                <button onClick={() => expand(!detail)}>
                  {detail ? '收起发送内容' : '查看这一批的内容'}
                </button>
              </div>
            )}
            {detail && current && (
              <pre className="study-preview preview">{studyPrompt(book.title, q, current)}</pre>
            )}
            {error && <p className="warn hint">{error}</p>}
            {state && state.hits.length > 0 && (
              <div className="study-results">
                {state.hits.map((r) => {
                  const checked = selected.some((p) => key(p) === key(r))
                  return (
                    <button
                      key={key(r)}
                      className="study-hit cross-result"
                      aria-pressed={checked}
                      disabled={selected.length >= 6 && !checked}
                      onClick={() =>
                        choose(checked ? selected.filter((p) => key(p) !== key(r)) : [...selected, r])
                      }
                    >
                      <strong>
                        {checked ? '✓ ' : ''}
                        {r.title}
                        {r.ocr ? ' · OCR' : ''}
                      </strong>
                      <p>{r.text}</p>
                    </button>
                  )
                })}
              </div>
            )}
            {state?.hits.length ? (
              <div className="hint">
                已选 {selected.length} / 6{previewPins ? ' · 会替换输入框中原来的选文' : ''}
              </div>
            ) : null}
            <div className="actions">
              {busy ? (
                <>
                  <button className="outline" onClick={() => controller.current?.abort()}>
                    暂停研读
                  </button>
                  <button className="primary" onClick={() => show(false)}>
                    收起，继续阅读
                  </button>
                </>
              ) : (
                <>
                  {state ? (
                    <button
                      className="subtle"
                      onClick={() => {
                        assign(null)
                        setTarget(initial())
                        edit(question.slice(0, 1200))
                        choose([])
                        expand(false)
                      }}
                    >
                      研究新问题
                    </button>
                  ) : (
                    old && (
                      <button
                        className="subtle"
                        onClick={() => {
                          assign(old)
                          see(0)
                          fail('')
                        }}
                      >
                        返回上次研读
                      </button>
                    )
                  )}
                  {(!state || state.next < state.total) && (
                    <button
                      className={state?.hits.length ? 'outline' : 'primary'}
                      disabled={!allowed}
                      onClick={() => void run()}
                    >
                      {state ? '继续研读 ' : '确认研读 '}
                      {Math.max(0, remaining)} 批
                    </button>
                  )}
                  {!!state?.hits.length && (
                    <button
                      className="primary"
                      disabled={!selected.length}
                      onClick={() => {
                        take(selected, q)
                        show(false)
                        choose([])
                      }}
                    >
                      用选中证据提问
                    </button>
                  )}
                </>
              )}
            </div>
          </section>
        </Modal>
      )}
    </>
  )
}
