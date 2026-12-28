import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapterPromptLimit } from '../src/core/types'
import { GuideDeepSeek, GuideResponseError, deepSeekModelID } from '../src/main/guide-deepseek'

const model = 'deepseek/local-fixture-chat'
const key = 'local-fixture-never-send'
const prompt = '页边·逐章写作\n私有片段，仅供断言'
const env = [
  'export DEFAULT_MODEL="' + model + '" # 注释',
  'OPENROUTER_API_KEY="' + key + '"',
  'OPENROUTER_API_BASE=https://invalid.example/',
  'BBM_EXTRA_BODY=\'{"reasoning":{"enabled":true},"tools":["外部工具"],"model":"wrong","user":"外部配置"}\'',
  'UNRELATED=不应上传',
].join('\n')
const response = (content = '模型回答', actual = model, reason = 'stop') =>
  Response.json({
    model: actual,
    choices: [{ finish_reason: reason, message: { role: 'assistant', content, reasoning: '仅供模型使用' } }],
  })
const config = () => env
const noFetch: typeof fetch = async () => {
  throw Error('不应访问网络')
}
const safe = (e: unknown) => {
  assert.ok(e instanceof Error)
  assert.doesNotMatch(
    e.message + ' ' + e.stack + JSON.stringify(e),
    /local-fixture-never-send|私有片段|不应上传|配置报错细节|远端异常细节/,
  )
  return true
}
test('uses only the selected DeepSeek slug, disables reasoning and sends a single long prompt to the fixed endpoint', async () => {
  let sends = 0
  const long = prompt + '字'.repeat(chapterPromptLimit - prompt.length)
  const out = '雨过天晴。'.repeat(2500)
  const wire: typeof fetch = async (url, init) => {
    sends++
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.cache, 'no-store')
    assert.ok(init?.signal)
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer ' + key)
    assert.equal(headers.get('Content-Type'), 'application/json')
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.messages, [{ role: 'user', content: long }])
    assert.equal(body.model, model)
    assert.deepEqual(body.reasoning, { enabled: false })
    assert.ok(body.max_tokens >= 16384)
    assert.equal(body.stream, false)
    assert.doesNotMatch(
      String(init?.body),
      /local-fixture-never-send|invalid.example|不应上传|外部配置|外部工具/,
    )
    return response(out)
  }
  const client = new GuideDeepSeek({ readConfig: config, fetch: wire })
  assert.deepEqual(client.status(), { model, ready: true })
  assert.equal(sends, 0)
  assert.deepEqual(await client.run('req', long, model), { output: out, actualModel: model })
  assert.equal(sends, 1)
  assert.ok(deepSeekModelID.test('deepseek/deepseek-v4.1-flash-1214'))
  assert.ok(!deepSeekModelID.test('other/model'))
})

test('incomplete or unreadable local settings, unsafe slugs and changed model cannot cause a request or reveal configuration', async () => {
  let sends = 0
  const wire: typeof fetch = async () => {
    sends++
    return response()
  }
  for (const readConfig of [
    () => {
      throw Error('配置报错细节' + key)
    },
    () => 'DEFAULT_MODEL=' + model,
    () => env.replace(model, 'other/model'),
    () => env.replace(model, 'deepseek/../other'),
    () => env.replace(model, 'deepseek/chat:online'),
    () => env.replace(model, 'deepseek/' + key),
    () => env.replace(key, 'bad\nheader'),
    () => env.replace(key, '$(echo token)'),
    () => env.replace(key, ''),
  ]) {
    const c = new GuideDeepSeek({ readConfig, fetch: wire })
    assert.equal(c.status().ready, false)
    assert.doesNotMatch(
      JSON.stringify(c.status()),
      /配置报错细节|local-fixture-never-send|不应上传|other\/model/,
    )
    await assert.rejects(c.run('1', prompt, model), safe)
  }
  let raw = env
  const c = new GuideDeepSeek({ readConfig: () => raw, fetch: wire })
  assert.equal(c.status().model, model)
  raw = env.replace(model, 'deepseek/updated')
  await assert.rejects(c.run('2', prompt, model), /模型/)
  assert.equal(c.status().model, 'deepseek/updated')
  await assert.rejects(c.run('3', prompt, ''), /模型/)
  assert.equal(sends, 0)
})

test('rejects empty or oversized prompts before sending', async () => {
  const c = new GuideDeepSeek({ readConfig: config, fetch: noFetch })
  await assert.rejects(c.run('q', '\n ', model), /问题|内容|材料/)
  await assert.rejects(c.run('r', '字'.repeat(chapterPromptLimit + 1), model), /过长/)
})

test('HTTP and provider failures are actionable but never copy the provider payload, thrown text, prompt or credentials', async () => {
  const details = '远端异常细节' + key + prompt
  for (const [status, pattern] of [
    [401, /密钥|授权|凭证/],
    [402, /余额|额度/],
    [429, /限|稍后/],
    [503, /服务|稍后/],
  ] as const) {
    const client = new GuideDeepSeek({
      readConfig: config,
      fetch: async () => new Response(details, { status }),
    })
    await assert.rejects(client.run('q', prompt, model), (e) => {
      safe(e)
      assert.match((e as Error).message, pattern)
      return true
    })
  }
  for (const fetch of [
    async () => {
      throw Error(details)
    },
    async () => new Response(details),
    async () => Response.json({ error: { code: 402, message: details } }),
    async () => Response.json({ model, choices: [{ error: { message: details } }] }),
    async () => response(details, 'other/model'),
    async () => response(details, ''),
    async () => response(details, model, 'length'),
    async () => response(details, model, 'content_filter'),
    async () => response('   '),
    async () => response('  ' + prompt + '\n'),
    async () => response(key),
    async () => response('长'.repeat(150001)),
  ]) {
    const client = new GuideDeepSeek({ readConfig: config, fetch })
    await assert.rejects(client.run('q', prompt, model), safe)
  }
})

test('a provider error without a numeric code is not reported as a local network failure', async () => {
  const c = new GuideDeepSeek({
    readConfig: config,
    fetch: async () => Response.json({ error: { message: '远端异常细节' + key } }),
  })
  await assert.rejects(c.run('q', prompt, model), /服务/)
})

test('preserves multibyte content across UTF-8 chunks and rejects invalid encoding', async () => {
  const bytes = new Uint8Array(await response('  下雨☔️🌲  ').arrayBuffer())
  const stream = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
  const c = new GuideDeepSeek({ readConfig: config, fetch: async () => new Response(stream()) })
  assert.equal((await c.run('q', prompt, model)).output, '下雨☔️🌲')
  bytes[bytes.findIndex((byte) => byte > 127)] = 255
  await assert.rejects(c.run('q', prompt, model), safe)
})

test('rejects oversized headers and chunked response bodies without retaining or displaying partial text', async () => {
  for (const declared of [true, false]) {
    let aborted = false
    const fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024 * 256))
          },
          cancel() {
            aborted = true
          },
        }),
        { headers: declared ? { 'content-length': '100000000' } : undefined },
      )
    const c = new GuideDeepSeek({ readConfig: config, fetch, timeoutMs: 1000 })
    await assert.rejects(c.run('q', prompt, model), /过大|过长/)
    assert.equal(aborted, true)
  }
})

test('two jobs can run together, cancelling one aborts only that request and permits immediate reuse after settlement', async () => {
  let first = true
  let signal: AbortSignal | undefined
  const c = new GuideDeepSeek({
    readConfig: config,
    fetch: async (_url, init) => {
      if (!first) return response()
      first = false
      signal = init?.signal ?? undefined
      return new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(Error(prompt)), { once: true }),
      )
    },
  })
  const slow = c.run('first', prompt, model)
  await assert.rejects(c.run('first', prompt, model), /重复|进行中/)
  assert.equal((await c.run('second', prompt, model)).output, '模型回答')
  c.cancel('first')
  c.cancel('first')
  await assert.rejects(slow, /停止|取消|暂停/)
  assert.ok(signal?.aborted)
  assert.equal((await c.run('first', prompt, model)).actualModel, model)
})

test('deadline covers stalled requests and response bodies even if the transport ignores abort', async () => {
  for (const fetch of [
    () => new Promise<Response>(() => {}),
    async () => new Response(new ReadableStream<Uint8Array>()),
  ]) {
    const c = new GuideDeepSeek({ readConfig: config, fetch, timeoutMs: 25 })
    await assert.rejects(c.run('timeout', prompt, model), /超时/)
  }
})

test('cancel closes a partially received response without accepting a prefix as a complete answer', async () => {
  let reading!: () => void
  const bodyStarted = new Promise<void>((resolve) => {
    reading = resolve
  })
  let cancelled = false
  const client = new GuideDeepSeek({
    readConfig: config,
    fetch: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"model":"'))
          },
          pull() {
            reading()
          },
          cancel() {
            cancelled = true
          },
        }),
      ),
    timeoutMs: 1000,
  })
  const running = client.run('q', prompt, model)
  await bodyStarted
  client.cancel('q')
  await assert.rejects(running, /停止|取消/)
  assert.equal(cancelled, true)
})
test('单章无回答与过滤只标记该章，接口和账号错误仍整队停止，均不自动重发', async () => {
  for (const [reason, content, local] of [
    ['stop', null, true],
    ['content_filter', key, true],
    ['error', null, false],
    ['stop', key, false],
    ['stop', prompt, false],
  ] as const) {
    let calls = 0
    const client = new GuideDeepSeek({
      readConfig: config,
      fetch: async () => {
        calls++
        return Response.json({ model, choices: [{ finish_reason: reason, message: { content } }] })
      },
    })
    await assert.rejects(client.run('q', prompt, model), (e) => {
      safe(e)
      assert.equal(e instanceof GuideResponseError, local)
      return true
    })
    assert.equal(calls, 1)
  }
})
