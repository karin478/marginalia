import { useEffect, useState, type ReactNode } from 'react'
import type { GuideChapter, GuideState } from '../core/guide'

const count = (n: number) => n.toLocaleString('zh-CN')

export function streamInfo(chapters: GuideChapter[], selection?: string[]) {
  const scope = selection ? new Set(selection) : undefined
  let incompleteTotal = false
  let reviewed = 0,
    batches = 0,
    drafts = 0,
    rounds = 0
  let first = -1
  for (const [index, c] of chapters.entries()) {
    if (scope && !scope.has(c.source.id)) continue
    if (!c.partial) {
      if (!c.rounds && c.plan?.weight && c.plan.budget) incompleteTotal = true
      continue
    }
    reviewed += c.partial.done
    batches += c.partial.total
    drafts += c.partial.drafts ?? 0
    rounds += c.partial.rounds.length
    if (first < 0 && c.partial.rounds.length) first = index
  }
  return {
    reviewed,
    batches,
    drafts,
    rounds,
    first,
    incompleteTotal,
    saved: !!(reviewed || drafts || rounds),
  }
}

// Rewriting replaces one complete chapter exclusively. The service only
// enables queue controls and parallel expansion for a batched write.
export function writingBatches(state?: GuideState) {
  return state?.stage === 'writing' && !!state.progress?.batches
}

export function canPrioritize(state: GuideState, index: number) {
  return writingBatches(state) && (state.active.includes(index) || !!state.progress?.queued?.includes(index))
}
type Progress = NonNullable<GuideState['progress']>
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60
    ? seconds + ' 秒'
    : seconds < 3600
      ? Math.floor(seconds / 60) + ' 分钟'
      : Math.floor(seconds / 3600) + ' 小时 ' + Math.floor((seconds % 3600) / 60) + ' 分钟'
}

function Timing({ progress, showChars }: { progress: Progress; showChars: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])
  const last = progress.lastCompleted
  if (!progress.started) return null
  const seconds = Math.floor((now - progress.started) / 1000)
  const fresh = (progress.chars ?? 0) - (progress.baseChars ?? 0)
  const rate =
    seconds >= 30 && fresh > 0 && (!progress.reused || progress.baseChars !== undefined)
      ? Math.round((fresh * 60) / seconds)
      : 0
  return (
    <div className="guide-stream-time">
      {showChars && progress.chars != null && <span>{count(progress.chars)} 字</span>}
      <span>已用 {elapsed(now - progress.started)}</span>
      {rate > 0 && <span title="本轮新开放的正文，不计开始前已能阅读的内容">约 {count(rate)} 字/分</span>}
      {last && <span>{now - last < 15000 ? '刚刚通过审校' : elapsed(now - last) + ' 前通过审校'}</span>}
    </div>
  )
}

export function StreamMeter({
  info,
  progress,
  action,
}: {
  action?: ReactNode
  info: ReturnType<typeof streamInfo>
  progress?: Progress
}) {
  const active = !!progress?.batches
  const reviewed = active ? (progress.reviewed ?? 0) : info.reviewed
  const total = active ? progress.batches! : info.batches
  const known = active || !info.incompleteTotal
  if (!total) return null
  return (
    <div className="guide-stream">
      <div className="row spread">
        <strong>
          已审 {reviewed}
          {known ? ' / ' + total : ''} 批
        </strong>
        {action ??
          (active && progress.chars != null ? (
            <span>{count(progress.chars)} 字</span>
          ) : (
            <span>{count(info.rounds)} 节可读</span>
          ))}
      </div>
      {known && <progress aria-label="写作审校进度" value={reviewed} max={total} />}
      {!active && (!action || info.drafts > 0) && (
        <div className="guide-stream-note">
          {info.drafts > 0 && <span>已保存 {info.drafts} 份草稿。</span>}
          {!action && '沿用原方案续写，可调整并发。'}
        </div>
      )}
      {active && <Timing progress={progress} showChars={!!action} />}
    </div>
  )
}

const phases = { queue: '排队', analysis: '分析', writing: '写作', review: '审校', retry: '纠错' }
const duration = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 1) return '不足 1 秒'
  if (s < 60) return s + ' 秒'
  if (s < 3600) return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒'
  return elapsed(ms)
}

export function GuideTimingDetails({
  progress,
  last,
}: {
  progress?: Progress
  last?: GuideState['lastTiming']
}) {
  const current = progress?.timing
  const data = current ?? last
  const [now, setNow] = useState(Date.now)
  const running = !!current
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(id)
  }, [running])
  if (!data || !data.queue.count) return null
  const rows = (Object.keys(phases) as (keyof typeof phases)[]).filter((key) => data[key].count)
  const oldest = data.oldest
  const total =
    running && progress?.started ? Math.max(data.elapsedMs, now - progress.started) : data.elapsedMs
  return (
    <details className="guide-clock">
      <summary>
        {current ? '本轮耗时' : '上轮耗时'} {duration(total)}
        <span>{oldest ? phases[oldest.stage] + '中' : count(data.queue.count) + ' 次请求'}</span>
      </summary>
      {oldest && (
        <p>
          最久的一项正在{phases[oldest.stage]}，已用 {duration(now - oldest.started)}。
        </p>
      )}
      {data.firstMs != null && <p>新内容首次可读　{duration(data.firstMs)}</p>}
      <table aria-label="每次请求的平均耗时">
        <thead>
          <tr>
            <th>阶段</th>
            <th>次数</th>
            <th>平均用时</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((key) => (
            <tr key={key}>
              <th scope="row">{phases[key]}</th>
              <td>{count(data[key].count)}</td>
              <td>{duration(data[key].ms / data[key].count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>排队计到请求发出。其余按已结束的请求计算，重试和补引文归入纠错。各路并行，耗时会重叠。</p>
    </details>
  )
}
