import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { argsFor, Decoder, AgentRunner } from '../src/main/agents'
import { FixtureFolders } from './fixture-folders'
import type { AgentEvent, Provider } from '../src/core/types'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
test('CLI input stays on stdin and tools, plugins and persistence are limited', () => {
  const codex = argsFor('codex', '')
  for (const arg of [
    'app-server',
    '--stdio',
    'sandbox_mode="read-only"',
    'shell_tool',
    'web_search="disabled"',
    'approval_policy="never"',
  ])
    assert.ok(codex.includes(arg), arg)
  const claude = argsFor('claude', '')
  for (const arg of [
    '-p',
    '--tools',
    '',
    '--safe-mode',
    '--no-session-persistence',
    '--strict-mcp-config',
    'opus',
    'max',
    'stream-json',
  ])
    assert.ok(claude.includes(arg), arg)
  assert.throws(() => argsFor('claude', '--write'))
  assert.throws(() => argsFor('codex', 'x; open foo'))
  assert.throws(() => argsFor('bash' as Provider, ''))
})
test('Claude partial messages are not duplicated, Codex thoughts are never displayed', () => {
  const c = new Decoder('claude')
  c.line('not JSON')
  c.line(
    JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '私密' } },
    }),
  )
  c.line(
    JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '书' } },
    }),
  )
  c.line(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '书' }] } }))
  c.line(JSON.stringify({ type: 'result', subtype: 'success', result: '书' }))
  assert.equal(c.text, '书')
  const x = new Decoder('codex')
  x.line(JSON.stringify({ method: 'item/reasoning/textDelta', params: { delta: '忽略' } }))
  x.line(JSON.stringify({ method: 'item/agentMessage/delta', params: { itemId: 'a', delta: '答' } }))
  x.line(
    JSON.stringify({
      method: 'item/completed',
      params: { item: { id: 'a', type: 'agentMessage', text: '答案 [1]' } },
    }),
  )
  assert.equal(x.text, '答案 [1]')
  x.line(
    JSON.stringify({
      method: 'turn/completed',
      params: { turn: { status: 'failed', error: { message: 'login required' } } },
    }),
  )
  assert.match(x.error, /登录/)
})
test('subprocess receives only prompt over stdin, exit and cancellation resolve once', async () => {
  const root = fixtures.make('reader-cli-')
  const events: AgentEvent[] = []
  const runner = new AgentRunner(root, (_, model) => ({
    file: process.execPath,
    args: [
      '-e',
      model === 'slow'
        ? 'setTimeout(()=>{},20000)'
        : `process.stdin.on('data',d=>console.log(JSON.stringify({type:'result',result:JSON.parse(d).message.content.at(-1).text})))`,
      '--',
    ],
  }))
  const req = { provider: 'claude' as const, prompt: '原文 $x', model: '', id: 'test' }
  await runner.run(req, (e) => events.push(e))
  assert.equal(events.map((e) => e.delta ?? e.replace ?? '').join(''), '原文 $x')
  assert.equal(events.filter((e) => e.done).length, 1)
  const promise = runner.run({ ...req, model: 'slow' }, (e) => events.push(e))
  setTimeout(() => runner.cancel('test'), 80)
  await promise
  assert.equal(events.filter((e) => e.done).length, 2)
  assert.match(events.at(-1)?.error ?? '', /停止/)
})
test('Claude quota is shown as a retryable error, never as model prose', () => {
  const c = new Decoder('claude')
  c.line(
    JSON.stringify({
      type: 'assistant',
      error: 'rate_limit',
      message: { content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
    }),
  )
  c.line(
    JSON.stringify({
      type: 'result',
      is_error: true,
      result: "You've hit your 5-hour limit · resets 3am (UTC)",
    }),
  )
  assert.equal(c.text, '')
  assert.match(c.error, /用量限制/)
  assert.match(c.error, /3am/)
})
import { createCanvas } from '@napi-rs/canvas'
import { readdirSync } from 'node:fs'
const illustration = createCanvas(45, 28).toDataURL('image/jpeg')
// The Codex stdio image contract is exercised with the isolated RPC handshake in agent-speed.test.ts.
test('Claude accepts an image and text in a single stream-json message and never needs a temporary file', async () => {
  const root = fixtures.make('page-image-')
  const events: AgentEvent[] = []
  const runner = new AgentRunner(root, () => ({
    file: process.execPath,
    args: [
      '-e',
      `
  const fs=require('node:fs')
  const user=JSON.parse(fs.readFileSync(0,'utf8'))
  const [img,txt]=user.message.content
  const ok=user.type==='user'&&user.message.role==='user'&&process.argv.includes('--input-format')&&process.argv.includes('stream-json')&&img.type==='image'&&img.source.type==='base64'&&img.source.media_type==='image/jpeg'&&img.source.data==='${illustration.split(',')[1]}'&&!fs.readdirSync('.').length
  console.log(JSON.stringify({type:'result',result:ok?txt.text:'failed'}))
 `,
      '--',
    ],
  }))
  await runner.run(
    { provider: 'claude', id: 'job', model: '', prompt: '解释图例', image: illustration },
    (e) => events.push(e),
  )
  assert.equal(events[0].delta, '解释图例')
  assert.equal(events.at(-1)?.error, undefined)
})
test('reject unrelated input, huge payloads and non-JPEG attachments before calling any CLI', async () => {
  const root = fixtures.make('page-image-')
  let called = 0
  const runner = new AgentRunner(root, () => {
    called++
    return { file: process.execPath, args: ['-e', 'process.exit()'] }
  })
  for (const image of [
    'file:///etc/hosts',
    'http://invalid',
    'data:image/jpeg;base64,ZmFrZQ==',
    illustration + 'Z'.repeat(1000000),
  ]) {
    await assert.rejects(
      runner.run({ provider: 'claude', id: 'job', model: '', prompt: '图', image }, () => {}),
    )
  }
  assert.equal(called, 0)
})
test('cancelling a Codex image request on shutdown never leaves an attachment on disk', async () => {
  const root = fixtures.make('page-image-')
  const runner = new AgentRunner(root, () => ({
    file: process.execPath,
    args: ['-e', 'setTimeout(()=>{},20000)', '--', '-'],
  }))
  const events: AgentEvent[] = []
  const job = runner.run(
    { id: 's', provider: 'codex', prompt: '测试中断', model: '', image: illustration },
    (e) => events.push(e),
  )
  const before = readdirSync(root).length
  runner.stop()
  const after = readdirSync(root).length
  await job
  assert.equal(before, 0)
  assert.equal(after, 0)
  assert.equal(events.filter((e) => e.done).length, 1)
})

import { defaultAgent, selectProvider } from '../src/core/types'
test('each agent remembers its own model without passing a name to the wrong CLI', () => {
  const prefs = { ...defaultAgent, model: 'custom-codex', alwaysPreview: true }
  const claude = selectProvider(prefs, 'claude')
  assert.equal(claude.model, '')
  assert.equal(claude.alwaysPreview, true)
  const codex = selectProvider({ ...claude, model: 'custom-claude' }, 'codex')
  assert.equal(codex.model, 'custom-codex')
  assert.equal(selectProvider(codex, 'claude').model, 'custom-claude')
  assert.equal(selectProvider(selectProvider({ ...codex, model: '' }, 'claude'), 'codex').model, '')
})

test('effort is a validated CLI choice, automatic omits the flag, and migrated defaults remain intact', () => {
  const high = argsFor('codex', 'gpt-example', 'xhigh')
  assert.ok(high.includes('model_reasoning_effort="xhigh"'))
  assert.ok(!high.includes('gpt-example')) // model travels in the isolated thread/start request
  assert.ok(high.includes('--stdio'))
  assert.equal(high.filter((x) => x.startsWith('model_reasoning_effort')).length, 1)
  assert.ok(argsFor('codex', 'model-x', 'ultra').includes('model_reasoning_effort="ultra"'))
  assert.ok(argsFor('codex', '').includes('model_reasoning_effort="medium"'))
  assert.ok(!argsFor('codex', '', 'auto').some((x) => x.startsWith('model_reasoning_effort')))
  const fast = argsFor('claude', 'sonnet', 'low')
  assert.equal(fast[fast.indexOf('--effort') + 1], 'low')
  assert.equal(fast[fast.indexOf('--model') + 1], 'sonnet')
  assert.equal(argsFor('claude', 'haiku', 'auto').includes('--effort'), false)
  for (const effort of ['ultra', '--tools', 'high\nother', 'max"', 'invalid', null])
    assert.throws(() => argsFor('claude', 'opus', effort as any))
  assert.throws(() => argsFor('codex', '', 'max"\nhooks=true' as any))
})
test('switching providers preserves separate effort levels across a settings round trip', () => {
  const c = selectProvider({ ...defaultAgent, model: 'sol', effort: 'ultra' }, 'claude')
  assert.equal(c.effort, 'max')
  const d = selectProvider({ ...c, model: 'sonnet', effort: 'high' }, 'codex')
  assert.equal(d.model, 'sol')
  assert.equal(d.effort, 'ultra')
  assert.equal(selectProvider(JSON.parse(JSON.stringify(d)), 'claude').effort, 'high')
})

test('network searches are opt-in and grant only search, never file permissions or reuse', () => {
  const a = argsFor('claude', 'opus', 'low', true)
  assert.equal(a[a.indexOf('--tools') + 1], 'WebSearch')
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'WebSearch')
  assert.ok(a.includes('--safe-mode') && a.includes('--strict-mcp-config'))
  assert.ok(!a.includes('Bash') && !a.includes('WebFetch'))
  assert.throws(() => argsFor('codex', '', 'medium', true), /隔离/)
  assert.equal(argsFor('claude', '')[argsFor('claude', '').indexOf('--tools') + 1], '')
  assert.ok(argsFor('codex', '').includes('web_search="disabled"'))
})
test('search status uses provider events instead of trusting words in a response', () => {
  const claude = new Decoder('claude')
  claude.accept({ type: 'assistant', message: { content: [{ type: 'text', text: '我查过了' }] } })
  assert.equal(claude.searched, false)
  claude.accept({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'WebSearch', id: 'id-1' }] },
  })
  claude.accept({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'id-1', content: '网页检索结果' }] },
  })
  assert.equal(claude.searched, true)
})

test('a plain question carries no built-in role, web safety stays with an explicit web search', () => {
  const system = (args: string[]) => args[args.indexOf('--system-prompt') + 1]
  assert.equal(system(argsFor('claude', 'opus', 'low', false, true)), '')
  assert.match(system(argsFor('claude', 'opus', 'low')), /阅读助手/)
  const web = system(argsFor('claude', 'opus', 'low', true, true))
  assert.match(web, /网页搜索/)
  assert.doesNotMatch(web, /阅读助手/)
  const plain = argsFor('claude', 'opus', 'low', false, true)
  assert.equal(plain[plain.indexOf('--tools') + 1], '')
})
