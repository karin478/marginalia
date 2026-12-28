import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import type { GuideDeepSeekStatus } from '../core/guide'
import { chapterPromptLimit } from '../core/types'

// Do not accept modifiers such as :online that may enable tools or change routing.
export const deepSeekModelID = /^deepseek\/[A-Za-z0-9][A-Za-z0-9._-]{0,109}$/
const endpoint = 'https://openrouter.ai/api/v1/chat/completions'
const maxResponse = 1024 * 1024
type Options = { readConfig?: () => string; fetch?: typeof globalThis.fetch; timeoutMs?: number }

function configFile() {
  const name = join(homedir(), '.claude', 'services', 'book-translate', '.env')
  const info = statSync(name)
  if (!info.isFile() || info.size > 128 * 1024) throw Error()
  return readFileSync(name, 'utf8')
}

// Never include a path, upstream response, credential or request body in errors
// crossing the main-process boundary.
class GuideRequestError extends Error {}
// A limit or an empty completion can be specific to the current chapter.
// Transport, account, unknown API and payment errors stop new requests.
export class GuideResponseError extends GuideRequestError {}
export class GuideMaterialLimitError extends GuideResponseError {}
function providerError(status: unknown) {
  switch (status) {
    case 401:
    case 403:
      return new GuideRequestError('OpenRouter 授权失败，请检查翻译配置中的密钥和模型权限。')
    case 402:
      return new GuideRequestError('OpenRouter 余额不足，请检查可用额度。')
    case 429:
      return new GuideRequestError('OpenRouter 请求受限，请稍后重试。')
    case 400:
      return new GuideRequestError('OpenRouter 未接受请求，请检查模型和本批材料长度。')
    case 413:
      return new GuideMaterialLimitError('本批材料超过 OpenRouter 请求大小限制。')
    case 404:
      return new GuideRequestError('OpenRouter 没有可用的目标模型，请检查翻译配置。')
    default:
      return new GuideRequestError('DeepSeek 服务暂时未能完成请求，请稍后重试。')
  }
}

async function boundedBody(response: Response, signal: AbortSignal) {
  if (!response.ok || signal.aborted || Number(response.headers.get('content-length')) > maxResponse) {
    void response.body?.cancel().catch(() => {})
    if (!response.ok) throw providerError(response.status)
    throw new GuideMaterialLimitError('DeepSeek 返回的数据过大。')
  }
  if (!response.body) throw new GuideRequestError('DeepSeek 没有返回内容。')
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0,
    text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxResponse) throw new GuideMaterialLimitError('DeepSeek 返回的数据过大。')
      text += decoder.decode(value, { stream: true })
    }
  } catch (e) {
    cancel()
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export class GuideDeepSeek {
  private active = new Map<string, AbortController>()
  constructor(private options: Options = {}) {}

  private config(): GuideDeepSeekStatus & { key?: string } {
    try {
      // Treat the translator's .env as data. In particular, never forward its
      // optional endpoint, plugins, prompts, fallback routes or other variables.
      const values = parseEnv((this.options.readConfig ?? configFile)())
      const model = values.DEFAULT_MODEL ?? ''
      const key = values.OPENROUTER_API_KEY ?? ''
      if (!deepSeekModelID.test(model) || (key && model.slice('deepseek/'.length).includes(key)))
        return { model: '', ready: false, message: '请在 book-translate 配置中指定 DeepSeek 模型。' }
      if (!/^[a-zA-Z0-9._~+\/=-]{1,512}$/.test(key))
        return { model, ready: false, message: '请检查 book-translate 的 OpenRouter 密钥。' }
      return { model, key, ready: true }
    } catch {
      return { model: '', ready: false, message: '无法读取本机 book-translate 配置。' }
    }
  }
  status(): GuideDeepSeekStatus {
    const { model, ready, message } = this.config()
    return message ? { model, ready, message } : { model, ready }
  }
  cancel(id: string) {
    this.active.get(id)?.abort()
  }
  async run(
    id: string,
    prompt: string,
    expectedModel: string,
  ): Promise<{ output: string; actualModel: string }> {
    if (!id || this.active.has(id)) throw Error('请求标识重复或无效。')
    if (prompt.length > chapterPromptLimit) throw new GuideMaterialLimitError('问题或材料为空或过长。')
    if (!prompt.trim()) throw Error('问题或材料为空或过长。')
    // Re-read before each billable request. A model change needs a new opt-in.
    const { model, key, message } = this.config()
    if (!key) throw Error(message)
    if (expectedModel !== model) throw Error('DeepSeek 模型已变化，请重新确认模型后继续。')
    const controller = new AbortController()
    const { signal } = controller
    this.active.set(id, controller)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.options.timeoutMs ?? 480000)
    const stop = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(Error()), { once: true })
    })
    try {
      const data = await Promise.race([this.complete(prompt, model, key, signal), stop])
      if (signal.aborted) throw Error()
      return data
    } catch (e) {
      if (signal.aborted) throw Error(timedOut ? 'DeepSeek 请求超时，请稍后重试。' : '已停止 DeepSeek 请求。')
      if (e instanceof GuideRequestError) throw e
      throw Error('OpenRouter 连接或响应异常，请检查网络后重试。')
    } finally {
      clearTimeout(timer)
      this.active.delete(id)
    }
  }
  private async complete(prompt: string, model: string, key: string, signal: AbortSignal) {
    const send = this.options.fetch ?? globalThis.fetch
    const response = await send(endpoint, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        reasoning: { enabled: false },
        max_tokens: 32768,
      }),
    })
    const data = JSON.parse(await boundedBody(response, signal))
    const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined
    if (data?.error || choice?.error) throw providerError(data?.error?.code ?? choice?.error?.code)
    if (data?.model !== model)
      throw new GuideRequestError('OpenRouter 返回的模型不符合已确认的模型，已停止。')
    if (choice?.finish_reason === 'length')
      throw new GuideMaterialLimitError('DeepSeek 回答超过输出上限，请缩小本章讲解篇幅。')
    const content = choice?.message?.content
    if (choice?.finish_reason === 'content_filter') throw new GuideResponseError('本次回答被模型服务过滤。')
    if (
      choice?.finish_reason === 'stop' &&
      (content === null || (typeof content === 'string' && !content.trim()))
    )
      throw new GuideResponseError('DeepSeek 没有返回完整有效的文字回答。')
    if (
      choice?.finish_reason !== 'stop' ||
      typeof content !== 'string' ||
      content.includes(key) ||
      content.trim() === prompt.trim()
    )
      throw new GuideRequestError('DeepSeek 没有返回完整有效的文字回答。')
    if (content.length > 150000) throw new GuideMaterialLimitError('DeepSeek 回答过长，已停止。')
    return { output: content.trim(), actualModel: model }
  }
}
