import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CircleCheck, Map as MapIcon, MessagesSquare, Plus } from 'lucide-react'
import { conceptsOf, isKnown, opened, reason, type ConceptMap, type ConceptStep } from '../core/concepts'
import { learningUrl, parseLearningUrl } from '../core/learning'
import { errText } from '../core/types'
import { api, Modal } from './components'
import { learning, type BaseControls, type StudyControls } from './learning-state'

export function useConcepts(toast: (message: string) => void) {
  const [map, set] = useState<ConceptMap>()
  const [busy, work] = useState('')
  const turn = useRef(0)
  // A read that fails keeps the last good map. With none, nothing is shown.
  const refresh = () => {
    const mine = ++turn.current
    void api.conceptMap().then(
      (next) => {
        if (next && mine === turn.current) set(next)
      },
      () => {},
    )
  }
  useEffect(() => {
    refresh()
    return () => {
      turn.current++
    }
  }, [])
  const learned = async (step: ConceptStep, url: string) => {
    if (busy) return
    work(step.id)
    const mine = ++turn.current
    try {
      const next = await api.conceptLearned(step.id, url)
      if (mine !== turn.current) refresh()
      else if (next) set(next)
      const names = next ? opened(map, next) : []
      toast('「' + step.label + '」已标为会了。' + (names.length ? '现在可以学：' + names.join('、') : ''))
    } catch (e) {
      toast(errText(e))
    }
    work('')
  }
  return { map: map?.goals.length ? map : undefined, busy, refresh, learned }
}
export type Concepts = ReturnType<typeof useConcepts>

// A concept may already have its own conversation, whether the map recorded it
// or it was started from here and not finished yet.
export function conversation(step: ConceptStep) {
  const urls = new Set(step.talks.filter((url) => parseLearningUrl(url)))
  for (const space of learning.spaces)
    for (const node of space.nodes)
      if (node.concept === step.id || urls.has(learningUrl(space.id, node.id))) return { space, node }
}

const perGoal = 3
export function NextSteps({ concepts, study, dialog }: BaseControls) {
  if (!concepts.map) return null
  return (
    <section className="learn-recents learn-next" aria-label="下一步学什么">
      <div className="row spread">
        <strong>下一步学什么</strong>
        <button className="learn-btn" onClick={() => dialog('concepts')}>
          完整地图
        </button>
      </div>
      {concepts.map.goals.map((g) => (
        <div key={g.goal} role="group" aria-label={g.goal}>
          <p className="row spread">
            <span className="ellip">{g.goal}</span>
            <small>
              会了 {g.done.length} / {g.ready.length + g.waiting.length + g.done.length}
            </small>
          </p>
          {g.ready.slice(0, perGoal).map((step) => {
            const past = conversation(step)
            return (
              <button
                key={step.id}
                className="row"
                title={step.summary}
                aria-label={past ? '回到 ' + step.label + ' 的对谈' : '开始学 ' + step.label}
                onClick={() => study(step, g.goal)}
              >
                {past ? <MessagesSquare /> : <Plus />}
                <span className="ellip">{step.label}</span>
                <small>{past ? '接着聊' : reason(step)}</small>
              </button>
            )
          })}
          {!g.ready.length && !g.waiting.length && <p className="hint">这个目标里的概念都会了。</p>}
        </div>
      ))}
    </section>
  )
}

export function ConceptDialog({ base, c }: { base: BaseControls; c?: StudyControls }) {
  const { concepts, study, dialog } = base
  const goals = concepts.map?.goals ?? []
  const mine = c && conceptsOf(concepts.map, c.s.id, c.n)[0]
  const [picked, pick] = useState(
    () =>
      goals.find((g) => [...g.ready, ...g.waiting, ...g.done].some((x) => x.id === mine?.id))?.goal ??
      goals[0]?.goal,
  )
  useEffect(() => concepts.refresh(), [])
  const g = goals.find((x) => x.goal === picked) ?? goals[0]
  const row = (step: ConceptStep) => {
    const past = conversation(step)
    return (
      <div key={step.id} className="learn-next-row" data-current={step.id === mine?.id || undefined}>
        <span>
          <strong>{step.label}</strong>
          <small>{reason(step)}</small>
          <p>{step.summary}</p>
        </span>
        {past ? (
          <button
            className="learn-btn"
            aria-label={'回到 ' + step.label + ' 的对谈'}
            onClick={() => study(step, g.goal)}
          >
            <MessagesSquare />
            回到对谈
          </button>
        ) : c ? (
          <>
            <button
              className="learn-btn"
              aria-label={'把 ' + step.label + ' 加到这张画布'}
              onClick={() => study(step, g.goal, true)}
            >
              加到这张画布
            </button>
            <button
              className="learn-btn"
              aria-label={'为 ' + step.label + ' 开新画布'}
              onClick={() => study(step, g.goal)}
            >
              开新画布
            </button>
          </>
        ) : (
          <button
            className="learn-btn"
            aria-label={'开始学 ' + step.label}
            onClick={() => study(step, g.goal)}
          >
            开始学
            <ChevronRight />
          </button>
        )}
      </div>
    )
  }
  return (
    <Modal title="知识地图" close={() => dialog()} wide>
      {goals.length > 1 && (
        <div className="learn-options learn-next-goals">
          {goals.map((x) => (
            <button key={x.goal} aria-pressed={x === g} onClick={() => pick(x.goal)}>
              {x.goal}
            </button>
          ))}
        </div>
      )}
      {concepts.map?.incomplete && <p className="hint">有些概念笔记没能读取，下面的清单可能不全。</p>}
      {g && (
        <div className="learn-list learn-next-list" key={g.goal}>
          {(
            [
              ['现在可以学', g.ready],
              ['还差前置', g.waiting],
            ] as const
          ).map(
            ([name, steps]) =>
              steps.length > 0 && (
                <div key={name} role="group" aria-label={name}>
                  <h3>
                    {name} <small>{steps.length}</small>
                  </h3>
                  {steps.map(row)}
                </div>
              ),
          )}
          {g.done.length > 0 && (
            <div role="group" aria-label="已经会了">
              <h3>
                已经会了 <small>{g.done.length}</small>
              </h3>
              <p className="learn-next-done">
                {g.done.map((step) =>
                  conversation(step) ? (
                    <button
                      key={step.id}
                      className="learn-btn"
                      title={step.summary}
                      aria-label={'回到 ' + step.label + ' 的对谈'}
                      onClick={() => study(step, g.goal)}
                    >
                      <CircleCheck />
                      {step.label}
                    </button>
                  ) : (
                    <span key={step.id} title={step.summary}>
                      <CircleCheck />
                      {step.label}
                    </span>
                  ),
                )}
              </p>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

// 弄懂 closes a question here. Only this separate click tells the map 会了.
export function ConceptLinks({ c }: { c: StudyControls }) {
  const { concepts, s, n } = c
  const steps = conceptsOf(concepts.map, s.id, n)
  if (!steps.length) return null
  return (
    <div className="row learn-concepts">
      {steps.map((step) => (
        <span key={step.id} className="row">
          <button
            className="learn-btn"
            title={step.summary}
            aria-label={'在知识地图中查看 ' + step.label}
            onClick={() => c.dialog('concepts')}
          >
            <MapIcon />
            知识地图 · {step.label}
            {isKnown(step) && ' · 会了'}
          </button>
          {n.done && !isKnown(step) && (
            <button
              className="learn-btn learn-known"
              aria-label={'标为会了 ' + step.label}
              title="写回知识地图，解锁后面的概念"
              disabled={!!concepts.busy}
              onClick={() => void concepts.learned(step, learningUrl(s.id, n.id))}
            >
              <CircleCheck />
              标为会了
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
