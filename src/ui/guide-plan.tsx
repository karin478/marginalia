import { useLayoutEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  BookOpenText,
  ChevronRight,
  CircleCheck,
  Pause,
  RefreshCw,
  SlidersHorizontal,
  ListChecks,
  BookMarked,
  Search,
  X,
} from 'lucide-react'
import type {
  GuideSource,
  GuideState,
  GuideCommand,
  GuideChoice,
  GuideChapter,
  GuideDeepSeekStatus,
  GuideDepth,
} from '../core/guide'
import { guideConcurrency, guideMaxConcurrency, readableRounds } from '../core/guide'
import { guideTopicsAtDepth } from '../core/guide-depth'
import { canPrioritize, streamInfo, StreamMeter, GuideTimingDetails } from './guide-stream'
import type { AgentConfig } from '../core/types'
import { selectProvider, providerName } from '../core/types'
import { requestDefaults, displayModel, levelNames } from '../core/models'
import {
  firstGuideChapter,
  keepPlanEdits,
  type PlanDraft as SavedPlan,
  guideMatches,
  guideBatch,
  guideTarget,
  isGuidePreface,
  nextGuideChapter,
} from '../core/guide-scope'
import { ModelFields } from './model-fields'

export const qty = (n: number) => n.toLocaleString('zh-CN')
export type GuideConfig = {
  cli: AgentConfig
  useDeepSeek?: boolean
  deep?: GuideDeepSeekStatus
  concurrency?: number
}
export const engineName = (config: GuideConfig) =>
  config.useDeepSeek ? 'DeepSeek' : providerName[config.cli.provider]
export const choiceFor = (config: GuideConfig): GuideChoice =>
  config.useDeepSeek
    ? { provider: 'deepseek', model: config.deep?.model ?? '' }
    : { provider: config.cli.provider, ...requestDefaults(config.cli) }
export const modelReady = (config: GuideConfig, saved?: GuideChoice) =>
  saved?.provider === 'deepseek'
    ? !!config.useDeepSeek && !!config.deep?.ready && config.deep.model === saved.model
    : !config.useDeepSeek || !!config.deep?.ready
type ModelProps = { agent: GuideConfig; set: (a: GuideConfig) => void; locked?: GuideChoice }
export function GuideModel({ agent, set, locked }: ModelProps) {
  const { cli, deep, useDeepSeek, concurrency = 0 } = agent
  const { model, effort } = requestDefaults(cli)
  const automatic = guideConcurrency(choiceFor(agent).provider)
  const limit = concurrency || automatic
  const useTranslation = () => set({ cli, useDeepSeek: true, concurrency })
  return (
    <div className="guide-model">
      {locked ? (
        <div className="guide-locked-model">
          <b>{engineName(agent)}</b> ·{' '}
          {useDeepSeek
            ? locked.model || '翻译模型'
            : displayModel(cli.provider, model) + ' · ' + levelNames[effort]}
          {useDeepSeek && deep && !modelReady(agent, locked) && (
            <button className="guide-link" onClick={useTranslation}>
              重新读取
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="guide-engines row" role="group" aria-label="拆书模型">
            {(['codex', 'claude'] as const).map((p) => (
              <button
                key={p}
                aria-pressed={!useDeepSeek && p === cli.provider}
                onClick={() => set({ cli: selectProvider(cli, p), concurrency })}
              >
                {providerName[p]}
              </button>
            ))}
            <button aria-pressed={!!useDeepSeek} onClick={useTranslation}>
              DeepSeek
            </button>
          </div>
          {useDeepSeek ? (
            <div className="guide-translation">
              {!deep ? (
                '正在读取翻译配置…'
              ) : deep.ready ? (
                <>
                  <div>沿用翻译模型 · OpenRouter · 推理关闭</div>
                  <div title={deep.model}>{deep.model.replace(/^deepseek\//, '')}</div>
                </>
              ) : (
                <div className="warn guide-offline">
                  <button className="guide-link" onClick={useTranslation}>
                    重新读取
                  </button>
                  <strong>DeepSeek 尚未就绪</strong>
                  <p>{deep.message}</p>
                  <details>
                    <summary>查看配置方法</summary>
                    <p>
                      沿用本机 book-translate 服务。检查其 .env 文件中的 DEFAULT_MODEL 和
                      OPENROUTER_API_KEY，模型名以 deepseek/ 开头。保存后重新读取。
                    </p>
                  </details>
                </div>
              )}
            </div>
          ) : (
            <details>
              <summary>
                模型与推理强度　{displayModel(cli.provider, model)} · {levelNames[effort]}
              </summary>
              <ModelFields value={cli} change={(a) => set({ cli: a, concurrency })} />
            </details>
          )}
        </>
      )}
      <div className="guide-parallel" role="group" aria-label="拆书并发">
        <div className="row">
          <span>并发</span>
          <div className="guide-lanes">
            {Array.from({ length: guideMaxConcurrency + 1 }, (_, n) => (
              <button
                key={n}
                aria-pressed={concurrency === n}
                aria-label={n ? n + ' 路' : undefined}
                onClick={() => set({ ...agent, concurrency: n })}
              >
                {n || '自动 · ' + automatic + ' 路'}
              </button>
            ))}
          </div>
        </div>
        <small>
          {!concurrency
            ? '根据运行情况自动调整，最多 ' + guideMaxConcurrency + ' 路。'
            : limit === 1
              ? '长章会分批，各批按顺序处理。'
              : '长章会分批，最多同时发出 ' + limit + ' 个请求。'}
        </small>
      </div>
    </div>
  )
}
export function GuideRunning({ progress }: Pick<GuideState, 'progress'>) {
  if (progress?.running == null || !progress.limit) return null
  const { running, limit } = progress
  return (
    <span className="guide-running row" aria-label="并发请求" title="正在运行的请求数 / 并发上限">
      <span className="guide-slots" aria-hidden="true">
        {Array.from({ length: limit }, (_, i) => (
          <i key={i} data-running={i < running || undefined} />
        ))}
      </span>
      并发 {running} / {limit} 路
    </span>
  )
}

function Synopsis({ text, main = false }: { text: string; main?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const long = text.length > (main ? 125 : 88)
  if (!text) return null
  return (
    <div className="guide-synopsis" data-folded={(long && !expanded) || undefined}>
      <p className={main ? 'guide-summary' : undefined}>{text}</p>
      {long && (
        <button className="guide-link row" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开'}
          {main ? '总览' : '章要点'}
          <ChevronRight />
        </button>
      )}
    </div>
  )
}

export type PlanDraft = SavedPlan & { depth?: GuideDepth }
const depths = [
  [5, '快速导读'],
  [10, '标准阅读'],
  [20, '深度精讲'],
] as const
type Props = {
  draft: { current: PlanDraft | undefined }
  title: string
  author: string
  sources: GuideSource[]
  state: GuideState
  config: GuideConfig
  configure: (c: GuideConfig) => void
  send: (cmd: GuideCommand) => void
  read: (index?: number) => void
  adjust: (i: number) => void
  pending: boolean
  suggestion?: string
  choosing: boolean
  choose: (b: boolean) => void
  extending: boolean
}
const weightNames = ['略过', '精简', '简读', '标准', '重点', '精讲']
export function GuidePlanPage({
  draft,
  title,
  author,
  sources,
  state,
  config,
  configure,
  send,
  read,
  adjust,
  pending,
  choosing,
  suggestion,
  choose,
  extending,
}: Props) {
  const g = state.guide
  const busy = !!state.stage || pending || !!state.expanding
  const chapters: GuideChapter[] = g?.chapters ?? sources.map((source) => ({ source }))
  const stored = new Set(g?.selection ?? chapters.map((c) => c.source.id))
  const [previous, remember] = useState<Set<string>>()
  const [picked, setPicked] = useState(() => {
    if (!g?.preparing && choosing && suggestion) return new Set([...stored, suggestion])
    const first = !g && firstGuideChapter(chapters)
    return first ? new Set([first]) : stored
  })
  const [term, search] = useState('')
  const overview = !g?.preparing && !choosing ? g?.overview : undefined
  const plan = !!overview
  const scope = plan || (busy && g?.preparing) ? stored : picked
  const chosen = chapters.filter((c) => scope.has(c.source.id))
  const included = Array.from(scope)
  const stream = useMemo(() => streamInfo(chapters, g?.selection), [chapters, g?.selection])
  const locked = stream.saved
  const canRead = stream.first >= 0
  const available = chapters.filter((c) => c.rounds).length
  const all = chapters.length
  const complete = chapters.filter((c) => c.rounds || c.partial?.rounds.length).map((c) => c.source.id)
  const todo = chosen.filter((c) => !c.rounds)
  const rawCount = chapters.reduce((n, c) => n + c.source.chars, 0)
  const chars = todo.reduce((n, c) => n + c.source.chars, 0)
  const allPicked = chosen.length === all
  const filter = busy ? '' : term.trim()
  const matching = filter
    ? new Set(
        chapters
          .filter((c) => (!plan || scope.has(c.source.id)) && guideMatches(c, filter, plan))
          .map((c) => c.source.id),
      )
    : undefined
  const hiddenCount = matching ? todo.filter((c) => !matching.has(c.source.id)).length : 0
  const planned = todo.reduce((n, c) => n + (c.plan?.budget ?? 0), 0)
  const same = scope.size === stored.size && included.every((id) => stored.has(id))
  // A trip to the book doesn't erase edits. Once a chapter is committed, use
  // its newly apportioned budget without remounting the list or its open topics.
  const key = JSON.stringify([
    g?.book,
    g?.overview?.style,
    g?.selection,
    chapters.map((c) => c.plan?.depth),
    chapters.map((c) =>
      c.rounds ? [c.source.id, true] : [c.source.id, false, c.plan?.budget, c.plan?.weight],
    ),
  ])
  const [memory, save] = useState<PlanDraft | undefined>(() => draft.current)
  const fields = useMemo<PlanDraft>(() => {
    const weights = chapters.map((c) => (stored.has(c.source.id) ? (c.plan?.weight ?? 3) : 0))
    const target = String(planned || guideTarget(chapters, included))
    const depth = todo.find((c) => c.plan?.weight)?.plan?.depth ?? 20
    const ratio = Number(target) === guideTarget(chapters, included, depth, weights) ? depth : undefined
    return {
      key,
      weights,
      target,
      ratio,
      depth,
      style: g?.overview?.style ?? '',
      scope: JSON.stringify([g?.book, g?.overview?.style, g?.selection, chapters.map((c) => c.source.id)]),
      pending: chapters.map((c) => (c.rounds ? null : JSON.stringify([c.plan?.budget, c.plan?.weight]))),
    }
  }, [key])
  const kept = useMemo<PlanDraft | undefined>(
    () => (locked ? undefined : keepPlanEdits(memory, fields)),
    [memory, fields, locked],
  )
  const { style, target, weights, ratio, depth } = kept ?? fields
  const mode = depth && !locked ? { depth } : {}
  const previews = useMemo(
    () =>
      chapters.map((c) =>
        c.plan && !c.rounds && mode.depth && c.plan.depth !== mode.depth
          ? { ...c, plan: { ...c.plan, topics: guideTopicsAtDepth(c.plan, mode.depth) } }
          : c,
      ),
    [chapters, mode.depth],
  )
  const edit = (change: Partial<PlanDraft>) =>
    save((current) => ({ ...(keepPlanEdits(current, fields) ?? fields), ...change }))
  useLayoutEffect(() => {
    if (plan && !busy) {
      draft.current = kept
      if (kept !== memory) save(kept)
    }
  }, [memory, kept, draft, busy, plan])
  const count = chapters.filter((c, i) => !c.rounds && scope.has(c.source.id) && weights[i]).length
  const goal = Number(target)
  const baseCount = guideTarget(chapters, included, 100, weights)
  const sendCount = plan ? count : todo.length
  const sendChars = plan ? baseCount : chars
  const proportion = baseCount ? Math.round((goal * 100) / baseCount) : 0
  const invalid = !count
    ? '请为至少一章选择讲解详略。'
    : !Number.isInteger(goal)
      ? '目标字数请填整数。'
      : goal < count
        ? '目标至少 ' + qty(count) + ' 字，每个待写章节至少留 1 字。'
        : goal > 10000000
          ? '目标不能超过 1,000 万字。'
          : !style.trim()
            ? '请填写本次讲解方式。'
            : ''
  const valid = !invalid
  const originalAllocation =
    plan && valid && goal === planned && weights.every((w, i) => w === fields.weights[i])
  const allocated = originalAllocation
    ? chapters.map((c) => c.plan?.budget ?? 0)
    : guideBatch(chapters, included, weights, valid ? goal : 0)
  const choice = locked && g ? g.choice : choiceFor(config)
  const canSend = modelReady(config, choice)
  const concurrency = config.concurrency ?? 0
  const modelChanged =
    g?.choice.provider !== choice.provider ||
    g?.choice.model !== choice.model ||
    g?.choice.effort !== choice.effort ||
    (g?.concurrency ?? 0) !== concurrency
  const edited =
    !!overview &&
    (style.trim() !== overview.style ||
      goal !== planned ||
      depth !== fields.depth ||
      chapters.some((c, i) => stored.has(c.source.id) && c.plan?.weight !== weights[i]) ||
      modelChanged)
  const progress = state.progress
  const preparing = state.stage === 'analysis' || !plan
  const written = useMemo(
    () =>
      chapters.map((c) =>
        (readableRounds(c) ?? []).reduce(
          (sum, r) => sum + r.blocks.reduce((n, p) => n + Array.from(p.text.replace(/\s/gu, '')).length, 0),
          0,
        ),
      ),
    [chapters],
  )
  const actual = written.reduce((sum, n) => sum + n, 0)
  const heading = plan
    ? '拆书方案'
    : busy
      ? '正在分析原书'
      : choosing
        ? available
          ? '添加章节'
          : '调整范围'
        : g
          ? '继续分析'
          : '生成 Agent 版'
  const firstPending = nextGuideChapter(chapters)
  const trialId = !available && chars >= 45000 && todo.length > 1 ? firstGuideChapter(chosen) : undefined
  const hasPrefaces = chapters.some((c) => !c.rounds && isGuidePreface(c.source.title))
  const write = (only?: string) =>
    send({ type: 'write', weights, total: goal, style, choice, only, concurrency, ...mode })
  const pick = (ids: Set<string>) => {
    remember(undefined)
    setPicked(ids)
  }
  const chooseOnly = (id: string) => {
    if (todo.length === 1 && picked.has(id)) return
    remember(picked)
    setPicked(new Set([...complete, id]))
  }
  const toggle = (id: string) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    pick(next)
  }
  const analyzeLabel = available
    ? '分析新增 ' + todo.length + ' 章'
    : g?.preparing && same
      ? '继续分析'
      : allPicked
        ? '分析本书'
        : '分析所选 ' + todo.length + ' 章'
  const generateLabel = locked
    ? '继续生成'
    : available
      ? extending
        ? '生成新增 ' + count + ' 章'
        : '继续生成'
      : allPicked && count === all
        ? '生成全书'
        : '生成所选 ' + count + ' 章'
  const canEdit = !!todo.length
  const targetName = available || locked ? '待写目标字数' : allPicked ? '全书目标字数' : '所选目标字数'
  const undo = g?.preparing && g.previousSelection
  const analyze = (selection = chosen.map((c) => c.source.id)) =>
    send({
      type: 'analyze',
      sources: chapters.map((c) => c.source),
      selection,
      choice,
      concurrency,
    })
  return (
    <div className="guide-planner" data-phase={plan ? 'plan' : 'scope'}>
      <main>
        <aside className="guide-settings">
          <div className="guide-config">
            {!plan && !busy && <img className="guide-art" src="./folio.webp" alt="" draggable={false} />}
            <div className="guide-book-label row">
              <BookOpenText /> {heading}
            </div>
            <h1>{title}</h1>
            {author && <p className="muted guide-byline">{author}</p>}
            <div className="guide-meta">
              全书 {all} 章　原文 {qty(rawCount)} 字
            </div>
            {(!!available || canRead) && (
              <div className="guide-meta">
                {canRead ? '已审小节和成稿' : '已写 ' + available + ' 章'}　讲解正文 {qty(actual)} 字
              </div>
            )}
            <GuideTimingDetails progress={progress} last={state.lastTiming} />
            {overview ? (
              <>
                <Synopsis text={overview.summary} main />
                {canEdit &&
                  (locked || busy ? (
                    <div className="guide-plan-brief">
                      <span>
                        {locked ? '原方案' : '本次'} · {count} 章
                      </span>
                      <span>目标 {qty(goal)} 字</span>
                    </div>
                  ) : (
                    <div className="guide-fields">
                      <label>
                        讲解方式
                        <textarea
                          rows={2}
                          aria-label="讲解方式"
                          maxLength={500}
                          value={style}
                          onChange={(e) => edit({ style: e.target.value })}
                          disabled={busy}
                        />
                      </label>
                      <label>
                        {targetName}
                        <input
                          type="number"
                          aria-label={targetName}
                          aria-invalid={!valid}
                          aria-describedby={invalid ? 'guide-budget-issue' : undefined}
                          value={target}
                          min={count}
                          max={10000000}
                          onChange={(e) => {
                            edit({ target: e.target.value, ratio: undefined })
                          }}
                          disabled={busy}
                        />
                      </label>
                      <div className="guide-ratios guide-presets" role="group" aria-label="阅读深度">
                        {depths.map(([p, name]) => (
                          <button
                            key={p}
                            aria-label={p + '%'}
                            title={name + ' · ' + p + '%'}
                            aria-pressed={ratio === p}
                            onClick={() => {
                              edit({
                                depth: p,
                                ratio: p,
                                target: String(guideTarget(chapters, included, p, weights)),
                              })
                            }}
                          >
                            <span>{name}</span>
                            <b>{p}%</b>
                          </button>
                        ))}
                        {ratio === undefined && valid && (
                          <span className="guide-custom">自定义 · 约 {proportion}%</span>
                        )}
                      </div>
                      {overview.glossary.length > 0 && (
                        <details>
                          <summary>术语 · {overview.glossary.length}</summary>
                          {overview.glossary.map((w, i) => (
                            <div key={i}>{w}</div>
                          ))}
                        </details>
                      )}
                    </div>
                  ))}
              </>
            ) : (
              <>
                {!busy && (
                  <p className="guide-summary">
                    {available
                      ? '已完成的讲解和笔记会保留。'
                      : chars >= 45000 && todo.length === 1
                        ? '长章会分批分析。先看方案，确认后再写作。'
                        : !g && all > 1 && todo.length === 1
                          ? '先试读这一章，读完可以继续加章。'
                          : '先看方案，确认后再写作。分析后可调整详略。'}
                  </p>
                )}
                <div className="guide-estimate" aria-live="polite">
                  <div>
                    {available ? '本次新增' : '已选'} <b>{todo.length}</b> 章　原文 {qty(chars)} 字
                  </div>
                  <small>
                    {todo.length
                      ? '预计讲解约 ' + qty(guideTarget(chapters, included)) + ' 字，分析后可调整深度'
                      : '从右侧目录选择要读的章节'}
                  </small>
                </div>
              </>
            )}
            {!busy && <GuideModel agent={config} set={configure} locked={locked ? choice : undefined} />}
            {!busy && plan && !canEdit && (
              <p className="guide-privacy">
                提问、重写和加章会使用这里的设置。保存不会改动已有讲解或调用模型。
              </p>
            )}
          </div>
          <div className="guide-submit">
            {!busy && locked && <StreamMeter info={stream} />}
            {plan && !busy && canEdit && invalid && (
              <small className="warn" role="alert" id="guide-budget-issue">
                {invalid}
              </small>
            )}
            {busy ? (
              <div className="guide-busy" role="status">
                {progress && (
                  <>
                    <div className="guide-activity row spread">
                      <strong>{engineName(config)}</strong>
                      <GuideRunning progress={progress} />
                    </div>
                    {progress.batches && !preparing ? (
                      <StreamMeter info={stream} progress={progress} />
                    ) : (
                      <>
                        <div className="row spread guide-summary-progress">
                          <span>
                            {state.stage === 'review'
                              ? '正在统一概念与目录'
                              : preparing && progress.done === progress.total
                                ? '正在整理方案'
                                : preparing
                                  ? '逐章分析'
                                  : '写作与审校'}
                          </span>
                          {progress.total > 1 && (
                            <span>
                              已完成 {progress.done} / {progress.total} 章
                            </span>
                          )}
                        </div>
                        {progress.total > 1 && (
                          <progress aria-label="拆书进度" value={progress.done} max={progress.total} />
                        )}
                      </>
                    )}
                    {!!progress.reused && <small>已复用本机核对过的 {progress.reused} 批内容</small>}
                    {!!progress.resumedDrafts && (
                      <small>已恢复 {progress.resumedDrafts} 份初稿，继续审校</small>
                    )}
                  </>
                )}
                {state.expanding && (
                  <div className="guide-expanding">
                    正在展开「{chapters[state.expanding.index]?.source.title}」
                  </div>
                )}
                <button
                  className="outline"
                  disabled={!state.stage && !state.expanding}
                  onClick={() => send({ type: 'pause' })}
                >
                  <Pause /> {state.expanding && !state.stage ? '暂停展开' : '暂停'}
                </button>
              </div>
            ) : (
              <>
                {config.useDeepSeek && !!config.deep && !canSend ? (
                  <small className="warn" role="status">
                    {locked
                      ? '请恢复原翻译模型后重新读取，已保存的内容仍会保留。'
                      : '请重新读取翻译配置，或改用 Codex、Claude。'}
                  </small>
                ) : (
                  sendChars >= 45000 &&
                  sendCount > 0 && (
                    <div className="guide-scale">
                      <strong>
                        本次 {sendCount} 章 · {qty(sendChars)} 字
                      </strong>
                      <span>分批{plan ? '写作与审校' : '分析'}，可随时暂停</span>
                    </div>
                  )
                )}
                {!plan ? (
                  choosing && same && !!g?.overview && !g.preparing ? (
                    <button className="primary" onClick={() => choose(false)}>
                      返回拆书方案
                      <ArrowRight />
                    </button>
                  ) : (
                    <button className="primary" disabled={!canSend || !todo.length} onClick={() => analyze()}>
                      {analyzeLabel}
                      {allPicked && !available && !g?.preparing && todo.length > 1 && (
                        <span aria-hidden="true"> · {todo.length} 章</span>
                      )}
                      <ArrowRight />
                    </button>
                  )
                ) : (
                  canEdit && (
                    <button className="primary" disabled={!valid || !canSend} onClick={() => write()}>
                      {generateLabel}
                      {available > 0 && !extending && <span aria-hidden="true"> · {count} 章</span>}
                      <ArrowRight />
                    </button>
                  )
                )}
                {plan && !canEdit && modelChanged && (
                  <button
                    className="primary"
                    disabled={!canSend || !!state.asking}
                    onClick={() => send({ type: 'settings', choice, concurrency })}
                  >
                    保存本书模型设置
                  </button>
                )}
                {plan && canEdit && edited && (
                  <button
                    className="secondary"
                    disabled={!valid || !canSend}
                    onClick={() =>
                      send({ type: 'savePlan', weights, total: goal, style, choice, concurrency, ...mode })
                    }
                  >
                    仅保存方案
                  </button>
                )}
                {plan && !allPicked && !!available && !locked && (
                  <button
                    className="secondary"
                    onClick={() => {
                      pick(stored)
                      choose(true)
                    }}
                  >
                    <ListChecks /> 添加章节
                  </button>
                )}
                {!!choosing && !!g?.overview && !g.preparing && !same && (
                  <button className="secondary" onClick={() => choose(false)}>
                    取消调整
                  </button>
                )}
                {undo && (
                  <button className="secondary" onClick={() => analyze(undo)}>
                    撤回加选
                  </button>
                )}
                {canEdit && (
                  <p className="guide-privacy">
                    {plan ? '写作和独立审校只发送待写章节的原文及相关方案。' : '只发送所选章节的原文。'}
                    {engineName(config)}
                    {config.useDeepSeek ? ' 通过 OpenRouter 按量计费。' : ' 每次调用使用模型额度。'}
                  </p>
                )}
              </>
            )}
            {(canRead || (!!available && busy)) && (
              <button
                className={canRead && busy ? 'primary' : 'secondary'}
                onClick={() => read(canRead ? stream.first : undefined)}
              >
                {canRead ? '阅读已审小节' : '阅读已完成章节'}
                <ArrowRight />
              </button>
            )}
          </div>
        </aside>
        <div className="guide-toc" role="region" aria-label="选章与提纲">
          <div className="guide-toc-head">
            <div className="row spread">
              <h2>{plan ? '讲解目录' : '原书目录'}</h2>
              {!busy && all > 1 && (
                <div className="guide-find">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="查找章节"
                    value={term}
                    placeholder={plan ? '查找章节或主题' : '查找章节'}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        search('')
                      }
                    }}
                  />
                  {!!term && (
                    <button aria-label="清除章节搜索" onClick={() => search('')}>
                      <X />
                    </button>
                  )}
                </div>
              )}
              <span className="guide-toc-qty">{plan ? '目标字数' : '原文字数'}</span>
            </div>
            {!plan && !busy && (
              <div className="guide-range-tools row">
                <button
                  disabled={busy || allPicked}
                  onClick={() => pick(new Set(chapters.map((c) => c.source.id)))}
                >
                  {available ? '全选剩余' : '全选'}
                </button>
                <button disabled={busy || !todo.length} onClick={() => pick(new Set(complete))}>
                  清空
                </button>
                {hasPrefaces && (
                  <button
                    disabled={busy || !todo.some((c) => isGuidePreface(c.source.title))}
                    onClick={() =>
                      pick(
                        new Set(
                          chosen
                            .filter((c) => c.rounds || !isGuidePreface(c.source.title))
                            .map((c) => c.source.id),
                        ),
                      )
                    }
                  >
                    去掉简介和序
                  </button>
                )}
                {previous ? (
                  <button className="guide-undo" onClick={() => pick(previous)}>
                    撤销只选
                  </button>
                ) : (
                  trialId &&
                  !filter && (
                    <button
                      className="guide-undo"
                      disabled={busy}
                      title={chapters.find((c) => c.source.id === trialId)?.source.title}
                      onClick={() => chooseOnly(trialId)}
                    >
                      {allPicked ? '先试第一章' : '先试所选首章'}
                    </button>
                  )
                )}
                {!!available && firstPending && (
                  <button
                    disabled={busy}
                    title={firstPending.source.title}
                    onClick={() => chooseOnly(firstPending.source.id)}
                  >
                    只加下一章
                  </button>
                )}
              </div>
            )}
            {plan && (
              <div className="guide-range-tools row">
                <span>
                  {allPicked ? '全书 ' + all + ' 章' : '已选 ' + chosen.length + ' / ' + all + ' 章'}
                  {available ? ' · 已写 ' + available + ' 章' : ''}
                </span>
                {canEdit && !busy && !locked && (!available || allPicked) && (
                  <button
                    onClick={() => {
                      pick(stored)
                      choose(true)
                    }}
                  >
                    调整范围
                  </button>
                )}
              </div>
            )}
            {!!matching && (
              <div className="guide-find-info" role="status">
                找到 {matching.size} 章{hiddenCount > 0 ? ' · 另有 ' + hiddenCount + ' 章已选' : ''}
                。搜索不会改变选章范围。
              </div>
            )}
          </div>
          {!!matching && !matching.size && (
            <div className="guide-nothing">
              <p>没有匹配的章节</p>
              <button className="guide-link" onClick={() => search('')}>
                显示全部章节
              </button>
            </div>
          )}
          {previews.map((c, i) => {
            const id = c.source.id
            const checked = scope.has(id)
            if ((plan && !checked) || (matching && !matching.has(id))) return null
            const active = state.active.includes(i)
            const prioritizable = canPrioritize(state, i)
            const isPartial = !!c.partial?.rounds.length
            const status = active
              ? plan
                ? '写作 / 审校'
                : '分析中'
              : c.rounds
                ? '已写 ' + qty(written[i]) + ' 字'
                : isPartial
                  ? c.partial!.rounds.length + ' 节可读'
                  : checked && c.plan && !plan
                    ? '已分析'
                    : undefined
            const n = c.plan?.topics.reduce((s, t) => s + t.rounds.length, 0)
            return (
              <section
                key={id}
                data-busy={active || undefined}
                data-ready={!!c.rounds || undefined}
                className={plan ? undefined : 'guide-pick-row'}
                data-selected={!plan ? checked : undefined}
              >
                <div className="guide-ch-row">
                  {!plan && (
                    <label className="guide-pick-label">
                      <input
                        type="checkbox"
                        aria-label={'选择 ' + c.source.title}
                        checked={checked}
                        disabled={busy || !!c.rounds || isPartial}
                        onChange={() => toggle(id)}
                      />
                      <span>{c.source.title}</span>
                    </label>
                  )}
                  {plan && (
                    <div>
                      {status && (
                        <small className="row">
                          {active ? <RefreshCw /> : <CircleCheck />}
                          {status}
                        </small>
                      )}
                      <h3>{c.source.title}</h3>
                      {c.plan && <Synopsis text={c.plan.summary} />}
                    </div>
                  )}
                  {!plan && status && (
                    <small className="row">
                      {active ? <RefreshCw /> : <CircleCheck />}
                      {status}
                    </small>
                  )}
                  {!plan && !c.rounds && !isPartial && !busy && all > 1 && (
                    <button
                      className="guide-only"
                      aria-label={'只选 ' + c.source.title}
                      aria-disabled={todo.length === 1 && picked.has(id)}
                      onClick={() => chooseOnly(id)}
                    >
                      {todo.length === 1 && picked.has(id)
                        ? '本次仅此章'
                        : available
                          ? '只加本章'
                          : '只选本章'}
                    </button>
                  )}
                  {plan && !c.rounds && (
                    <select
                      disabled={busy || locked}
                      aria-label={c.source.title + ' 详略'}
                      value={weights[i]}
                      onChange={(e) => {
                        const next = weights.map((v, j) => (j === i ? Number(e.target.value) : v))
                        edit({
                          weights: next,
                          target: ratio ? String(guideTarget(chapters, included, ratio, next)) : target,
                        })
                      }}
                    >
                      {weightNames.map((name, j) => (
                        <option key={j} value={j}>
                          {name}
                        </option>
                      ))}
                    </select>
                  )}
                  {plan && !!c.rounds && (
                    <button
                      className="guide-tune row"
                      disabled={busy || locked}
                      onClick={() => adjust(i)}
                      title="单独调整本章篇幅"
                    >
                      <SlidersHorizontal />
                      {weightNames[c.plan?.weight ?? 3]}
                    </button>
                  )}
                  <strong>{qty(plan ? allocated[i] : c.source.chars)}</strong>
                </div>
                {progress?.steps
                  .filter((step) => step.index === i)
                  .map(({ index, kind, current, completed = Math.max(0, current - 1), total }) => (
                    <div key={index} className="guide-part">
                      <div className="row spread">
                        <span>本章进度</span>
                        <b>{kind}中</b>
                      </div>
                      {total > 1 && (
                        <div className="guide-batches row">
                          <progress aria-label="分批进度" value={completed} max={total} />
                          <span>
                            已完成 {completed} / {total} 批
                          </span>
                        </div>
                      )}
                    </div>
                  ))}

                {!busy && checked && !c.partial && !!state.cached?.[i] && (
                  <small className="guide-checkpoint">
                    本机已保存 {state.cached[i]} 项中间结果。继续时复用配置和内容相同的部分。
                  </small>
                )}
                {c.error &&
                  checked &&
                  (c.error.includes('引文') ? (
                    <details className="warn guide-ch-error">
                      <summary>
                        <ChevronRight />
                        引文待复核{isPartial ? '，已审小节仍可阅读' : '，继续生成时重试'}
                      </summary>
                      <p>{c.error}</p>
                    </details>
                  ) : (
                    <p className="warn guide-ch-error">
                      <b>{c.source.title} · 未完成</b>
                      {c.error}
                    </p>
                  ))}
                {plan && c.plan && (
                  <div className="guide-plan-actions">
                    <details>
                      <summary>
                        <ChevronRight />
                        {c.plan.topics.length} 个主题 · {n} 小节　原文 {qty(c.source.chars)} 字
                      </summary>
                      {c.plan.topics.map((t, j) => (
                        <div key={j}>
                          <b>{t.title}</b>
                          <ol>
                            {t.rounds.map((r, k) => (
                              <li key={k}>{r}</li>
                            ))}
                          </ol>
                        </div>
                      ))}
                    </details>
                    {(!!c.rounds || isPartial) && (
                      <button
                        className="guide-only guide-read-part"
                        aria-label={'阅读 ' + c.source.title}
                        onClick={() => read(i)}
                      >
                        <BookOpenText />
                        {isPartial ? '读前 ' + c.partial!.rounds.length + ' 节' : '阅读本章'}
                      </button>
                    )}
                    {prioritizable && (
                      <button
                        className="guide-only"
                        aria-label={'优先生成 ' + c.source.title}
                        onClick={() => send({ type: 'prioritize', index: i })}
                      >
                        优先生成
                      </button>
                    )}
                    {!busy && !c.rounds && !!weights[i] && count > 1 && (
                      <button
                        className="guide-only"
                        disabled={!valid || !canSend}
                        aria-label={'只生成 ' + c.source.title}
                        onClick={() => write(id)}
                      >
                        <BookMarked />
                        只生成本章
                      </button>
                    )}
                    {!busy && !locked && !c.rounds && !weights[i] && !!available && (
                      <button className="guide-only" onClick={() => adjust(i)}>
                        补写本章
                      </button>
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </main>
    </div>
  )
}
