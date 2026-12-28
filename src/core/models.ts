import {
  defaultEffort,
  levels,
  selectProvider,
  type AgentConfig,
  type Effort,
  type ModelChoice,
  type Provider,
} from './types'

export const modelID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,96}$/
export const levelNames: Record<Effort, string> = {
  auto: '自动',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
  ultra: '超高',
}
export function supportedLevels(p: Provider) {
  return levels.filter((x) => x !== 'auto' && (p === 'codex' || (x !== 'ultra' && x !== 'minimal')))
}
const aliases = ['opus', 'sonnet', 'haiku', 'default']
export function offlineModels(p: Provider): ModelChoice[] {
  return p === 'codex'
    ? []
    : aliases.map((id) => ({
        id,
        label: id === 'default' ? '账号默认' : id[0].toUpperCase() + id.slice(1),
        levels: supportedLevels('claude'),
      }))
}
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' ? (x as Record<string, unknown>) : {}
export function catalogFrom(p: Provider, raw: unknown): ModelChoice[] {
  const items = record(raw).models
  if (!Array.isArray(items)) return []
  const found = new Map<string, ModelChoice>()
  for (const item of items.slice(0, 250)) {
    const m = record(item)
    const claude = p === 'claude'
    if (!claude && m.visibility !== 'list') continue
    const id = claude ? m.value : m.slug
    if (typeof id !== 'string' || !modelID.test(id) || found.has(id)) continue
    const name = claude ? m.displayName : m.display_name
    const clean =
      typeof name === 'string'
        ? name
            .replace(/[\p{C}]/gu, '')
            .trim()
            .slice(0, 70)
        : ''
    const version =
      claude &&
      typeof m.description === 'string' &&
      m.description.match(/\b(Opus|Sonnet|Haiku|Fable)\s+\d+(?:\.\d+)?\b/i)?.[0]
    const label = claude && id === 'default' ? '账号默认' : version || clean || id
    const actual = claude ? m.supportedEffortLevels : m.supported_reasoning_levels
    const allowed = supportedLevels(p)
    const values = Array.isArray(actual)
      ? actual.map((v) => (typeof v === 'string' ? v : record(v).effort))
      : allowed
    found.set(id, {
      id,
      label,
      levels: m.supportsEffort === false ? [] : allowed.filter((x) => values.includes(x)),
    })
  }
  return [...found.values()]
}
export function modelName(p: Provider, model: string) {
  return model || (p === 'claude' ? 'opus' : '')
}
export function displayModel(p: Provider, model: string, options: ModelChoice[] = []) {
  const id = modelName(p, model)
  return options.find((x) => x.id === id)?.label || id || 'Codex 默认'
}
export function effortOptions(p: Provider, model: string, options: ModelChoice[]): Effort[] {
  const match = options.find((x) => x.id === modelName(p, model))
  const known =
    match?.levels ??
    (p === 'codex' && !model && options.length
      ? supportedLevels(p).filter((k) => options.every((m) => m.levels.includes(k)))
      : supportedLevels(p).filter((k) => k !== 'minimal'))
  return ['auto', ...known]
}
export function chooseModel(a: AgentConfig, model: string, options: ModelChoice[]): AgentConfig {
  const p = a.provider
  const key = (name: string) => p + ':' + modelName(p, name)
  const current = a.effort ?? defaultEffort(p)
  const remembered = { ...a.modelEfforts, [key(a.model)]: current }
  const available = effortOptions(p, model, options)
  const effort =
    [remembered[key(model)], current, defaultEffort(p)].find((x) => available.includes(x)) ?? 'auto'
  return { ...a, model, effort, modelEfforts: remembered }
}
export function requestDefaults(a: AgentConfig, provider: Provider = a.provider) {
  const config = selectProvider(a, provider)
  return { model: config.model.trim(), effort: config.effort ?? defaultEffort(provider) }
}
