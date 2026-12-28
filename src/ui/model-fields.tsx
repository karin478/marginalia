import { useEffect, useState } from 'react'
import type { AgentConfig, Effort, ModelChoice, Provider } from '../core/types'
import {
  chooseModel,
  displayModel,
  effortOptions,
  levelNames,
  modelName,
  offlineModels,
  requestDefaults,
} from '../core/models'
type Props = {
  value: AgentConfig
  change: (next: AgentConfig) => void
  compact?: boolean
  refresh?: number
  custom?: () => void
}
export function ModelFields({ value: a, change, compact, refresh = 0, custom }: Props) {
  const p = a.provider
  const [catalog, set] = useState<{ owner: Provider; list: ModelChoice[] }>()
  useEffect(() => {
    let cancelled = false
    void window.reader
      .modelCatalog(p, refresh > 0)
      .then((list) => {
        if (!cancelled) set({ owner: p, list })
      })
      .catch(() => {
        if (!cancelled) set({ owner: p, list: offlineModels(p) })
      })
    return () => {
      cancelled = true
    }
  }, [p, refresh])
  const list = catalog?.owner === p ? catalog.list : offlineModels(p)
  const id = modelName(p, a.model)
  const options = effortOptions(p, id, list)
  const { effort } = requestDefaults(a)
  const known = list.some((x) => x.id === id)
  const active = displayModel(p, id, list)
  return (
    <div className={compact ? 'model-fields compact' : 'model-fields'}>
      <label>
        {!compact && '模型'}
        <select
          aria-label="选择模型"
          title={'模型 · ' + active}
          value={id}
          onChange={(e) => {
            if (e.target.value === '@custom') {
              custom?.()
              return
            }
            change(chooseModel(a, e.target.value, list))
          }}
        >
          {p === 'codex' && <option value="">Codex 默认</option>}
          {!!id && !known && <option value={id}>{id}</option>}
          {list.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
          {custom && <option value="@custom">自定义模型…</option>}
        </select>
      </label>
      <label>
        {!compact && '推理强度 · Effort'}
        <select
          aria-label="推理强度"
          title={'推理强度 · ' + levelNames[effort] + ' (' + effort + ')'}
          value={effort}
          onChange={(e) => change({ ...a, effort: e.target.value as Effort })}
        >
          {!options.includes(effort) && (
            <option value={effort} disabled>
              {effort} · 不可用
            </option>
          )}
          {options.map((x) => (
            <option key={x} value={x}>
              {levelNames[x]} · {x}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
