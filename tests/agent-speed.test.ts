import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AgentRunner, argsFor, Decoder, readClaudeCatalog, readCodexCatalog } from '../src/main/agents'
import type { AgentEvent } from '../src/core/types'
import { FixtureFolders } from './fixture-folders'
import { createCanvas } from '@napi-rs/canvas'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const req = {
  provider: 'claude' as const,
  model: 'opus',
  effort: 'max' as const,
  id: 'first',
  prompt: '不应提前发送',
}
const stub = (js: string) => ({ file: process.execPath, args: ['-e', js, '--'] })
const claudeStub = String.raw`
const fs=require('node:fs')
fs.appendFileSync('starts',process.pid+'\n')
const print=o=>console.log(JSON.stringify(o))
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const e=JSON.parse(line)
 if(e.type!=='user')return
 fs.appendFileSync('sent',JSON.stringify({pid:process.pid,e})+'\n')
 print({type:"system",subtype:"init",model:"claude-opus-5-5"})
 print({type:"stream_event",event:{delta:{type:"text_delta",text:"一"}}})
 print({type:"result",is_error:false,result:'一个答案'})
 setTimeout(()=>{fs.writeFileSync('linger','');process.exit()},1200)
})`
async function waitFor(f: string) {
  for (let i = 0; i < 120 && !existsSync(f); i++) await delay(20)
  assert.ok(existsSync(f), f)
}
test('warming is bounded and single-use, sends no draft and never waits for CLI shutdown', async (t) => {
  const root = fixtures.make('qa-warm-')
  const runner = new AgentRunner(root, () => stub(claudeStub))
  t.after(() => runner.stop())
  const choice = { provider: req.provider, model: req.model, effort: req.effort }
  runner.warm(choice)
  runner.warm(choice)
  await waitFor(join(root, 'starts'))
  await delay(45)
  assert.equal(existsSync(join(root, 'sent')), false)
  const events: AgentEvent[] = []
  await runner.run(req, (e) => events.push(e))
  assert.equal(existsSync(join(root, 'linger')), false)
  assert.equal(readFileSync(join(root, 'starts'), 'utf8').trim().split('\n').length, 1)
  assert.equal(events.filter((e) => e.done).length, 1)
  assert.equal(events.at(-1)?.actualModel, 'claude-opus-5-5')
  assert.equal(events.map((e) => e.delta).join(''), '一个答案')
  await runner.run({ ...req, id: 'next', prompt: '第二轮' }, () => {})
  const sent = readFileSync(join(root, 'sent'), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(sent.length, 2)
  assert.notEqual(sent[0].pid, sent[1].pid)
  assert.equal(sent[0].e.message.content.at(-1).text, req.prompt)
  assert.equal(sent[1].e.message.content.at(-1).text, '第二轮')
})
test('changed effort discards the idle process, and closing the reader stops unused ones', async (t) => {
  const root = fixtures.make('qa-drop-')
  const runner = new AgentRunner(root, () => stub(claudeStub))
  t.after(() => runner.stop())
  runner.warm(req)
  const f = join(root, 'starts')
  await waitFor(f)
  const first = readFileSync(f, 'utf8').trim()
  await runner.run({ ...req, effort: 'low' }, () => {})
  assert.notEqual(String(JSON.parse(readFileSync(join(root, 'sent'), 'utf8').trim()).pid), first)
  runner.warm(req)
  await delay(180)
  runner.stop()
  for (const p of readFileSync(f, 'utf8').trim().split('\n')) {
    for (let i = 0; i < 90; i++) {
      try {
        process.kill(Number(p), 0)
      } catch {
        break
      }
      await delay(30)
    }
    assert.throws(() => process.kill(Number(p), 0))
  }
})
test('explicit isolation flags and reading-only instructions apply to both providers', () => {
  const args = argsFor('claude', '')
  assert.ok(args.includes('--system-prompt') && args.includes('--setting-sources'))
  assert.equal(args[args.indexOf('--setting-sources') + 1], '')
  const codex = argsFor('codex', '')
  for (const arg of [
    'app-server',
    '--stdio',
    'hooks',
    'plugins',
    'memories',
    'external_agent_memory_import',
    'mcp_servers={}',
    'model_provider="openai"',
  ])
    assert.ok(codex.includes(arg), arg)
})
const image = createCanvas(18, 18).toDataURL('image/jpeg')
const rpc = String.raw`
const fs=require('node:fs')
const out=o=>console.log(JSON.stringify(o))
const event=(method,data)=>out({method,params:{threadId:'t',turnId:'u',...data}})
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,params:p,method}=JSON.parse(line)
 const reply=result=>out({id,result})
 fs.appendFileSync('methods',method+'\n')
 if(method==='initialize')reply({userAgent:'codex/0.179.0'})
 if(method==='model/list')reply({data:[{isDefault:true,model:'gpt-local'}]})
 if(method==='thread/start'){
  const ok=p.ephemeral&&p.isolatedDynamicTools&&(fs.existsSync('plain')?p.baseInstructions===''&&p.developerInstructions==='':p.baseInstructions&&p.developerInstructions)&&p.environments.length===0&&!p.dynamicTools?.length&&!line.includes('保密文字')
  reply({thread:{id:'t',ephemeral:true},model:p.model||'gpt-local',modelProvider:'openai',instructionSources:[],isolatedDynamicTools:!!ok&&!fs.existsSync('unsafe')})
 }
 if(method==='turn/start'){
  const ok=p.threadId==='t'&&p.effort==='medium'&&p.input.some(i=>i.type==='text'&&i.text==='保密文字')&&p.input.some(i=>i.type==='image'&&i.url==='${image}')&&!process.argv.includes('保密文字')
  reply({turn:{id:'u'}})
  event('item/agentMessage/delta',{threadId:'other',itemId:'a',delta:'其他对话'})
  event('item/reasoning/textDelta',{itemId:'r',delta:'hidden'})
  event('item/agentMessage/delta',{itemId:'a',delta:ok?'书':'bad'})
  setTimeout(()=>{
   event('item/agentMessage/delta',{itemId:'a',delta:'本'})
   event('item/completed',{item:{id:'a',type:'agentMessage',text:'书本 [1]'}})
   event('turn/completed',{turn:{id:'u',status:fs.existsSync('fail')?'failed':'completed',error:{message:'quota'}}})
  },100)
 }
})
`
const codex = { provider: 'codex' as const, id: 'x', model: '', prompt: '保密文字', image }
test('Codex only submits after explicit isolation, streams first text early then reconciles once', async (t) => {
  const root = fixtures.make('qa-rpc-')
  const runner = new AgentRunner(root, () => stub(rpc))
  t.after(() => runner.stop())
  runner.warm({ provider: 'codex', model: '' })
  const methods = join(root, 'methods')
  await waitFor(methods)
  assert.doesNotMatch(readFileSync(methods, 'utf8'), /turn\/start/)
  const events: AgentEvent[] = []
  await runner.run(codex, (e) => events.push(e))
  assert.equal(events[0].delta, '书')
  assert.equal(
    events.reduce((s, e) => e.replace ?? s + (e.delta ?? ''), ''),
    '书本 [1]',
  )
  assert.equal(events.at(-1)?.actualModel, 'gpt-local')
  assert.equal(events.at(-1)?.error, undefined)
  assert.equal(events.filter((e) => e.done).length, 1)
  assert.equal(readFileSync(methods, 'utf8').match(/turn\/start/g)?.length, 1)
})
test('Codex refuses an unconfirmed isolation policy without sending and never retries a failed turn', async (t) => {
  for (const mode of ['unsafe', 'fail']) {
    const root = fixtures.make('qa-unsafe-')
    writeFileSync(join(root, mode), '')
    const runner = new AgentRunner(root, () => stub(rpc))
    t.after(() => runner.stop())
    const events: AgentEvent[] = []
    await runner.run(codex, (e) => events.push(e))
    assert.match(events.at(-1)?.error ?? '', mode === 'unsafe' ? /隔离/ : /用量限制/)
    assert.equal(events.filter((e) => e.done).length, 1)
    assert.equal(
      readFileSync(join(root, 'methods'), 'utf8').match(/turn\/start/g)?.length ?? 0,
      mode === 'unsafe' ? 0 : 1,
    )
  }
})
test('a valid catalog appears before CLI cleanup and late model rerouting is reflected in the answer', async () => {
  const root = fixtures.make('qa-catalog-')
  const marker = join(root, 'cleanup')
  const result = await readClaudeCatalog(
    stub(
      'const e=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(JSON.stringify({type:"control_response",response:{request_id:e.request_id,response:{models:[{value:"opus",description:"Opus 5.6"}]}}}));setTimeout(()=>require("fs").writeFileSync(' +
        JSON.stringify(marker) +
        ',""),480)',
    ),
  )
  assert.equal(result[0]?.label, 'Opus 5.6')
  assert.equal(existsSync(marker), false)
  await waitFor(marker)
  const d = new Decoder('codex')
  d.actualModel = 'first'
  d.line(JSON.stringify({ method: 'model/rerouted', params: { fromModel: 'first', toModel: 'second' } }))
  assert.equal(d.actualModel, 'second')
})
test('no partial response is treated as completed if the process dies before a result', async () => {
  const runner = new AgentRunner(fixtures.make('qa-broken-'), () =>
    stub(
      'console.log(JSON.stringify({type:"stream_event",event:{delta:{type:"text_delta",text:"部分"}}}));process.stdin.resume()',
    ),
  )
  const events: AgentEvent[] = []
  await runner.run(req, (e) => events.push(e))
  assert.equal(events[0]?.delta, '部分')
  assert.match(events.at(-1)?.error ?? '', /退出/)
  assert.equal(events.filter((e) => e.done).length, 1)
})
test('Codex model picker reads the selected binary rather than a shared cache from another CLI', async () => {
  const models = await readCodexCatalog(
    stub(
      'if(process.argv.includes("debug")&&process.argv.includes("models")&&!process.argv.includes("--bundled")) console.log(JSON.stringify({models:[{slug:"recent",visibility:"list",display_name:"Recent",supported_reasoning_levels:[{effort:"medium"}]},{slug:"private",visibility:"hide"}]}))',
    ),
  )
  assert.deepEqual(models, [{ id: 'recent', label: 'Recent', levels: ['medium'] }])
})

test('Codex reasoning activity on the current turn resets the idle clock without exposing its contents', async (t) => {
  const root = fixtures.make('qa-idle-')
  const slow = rpc
    .replace(
      "event('item/reasoning/textDelta',{itemId:'r',delta:'hidden'})",
      "const timer = setInterval(()=>event('item/reasoning/textDelta',{itemId:'r',delta:'hidden'}),75)",
    )
    .replace('},100)', 'clearInterval(timer)},910)')
  const runner = new AgentRunner(root, () => stub(slow), { idleMs: 440 })
  t.after(() => runner.stop())
  const events: AgentEvent[] = []
  await runner.run(codex, (e) => events.push(e))
  assert.equal(events.at(-1)?.error, undefined)
  assert.doesNotMatch(JSON.stringify(events), /hidden/)
  assert.equal(
    events.reduce((s, e) => e.replace ?? s + (e.delta ?? ''), ''),
    '书本 [1]',
  )
})

test('web run cannot inherit a prior worker and silent search failures cannot be stored as verified answers', async (t) => {
  const root = fixtures.make('qa-web-')
  const opens: boolean[] = []
  const runner = new AgentRunner(root, (_p, _m, _e, web = false) => {
    opens.push(web)
    return stub(claudeStub)
  })
  t.after(() => runner.stop())
  runner.warm(req)
  const events: AgentEvent[] = []
  await runner.run({ ...req, web: true }, (e) => events.push(e))
  assert.deepEqual(opens, [false, true])
  assert.match(events.at(-1)?.error ?? '', /搜索|检索/)
  assert.doesNotMatch(events.at(-1)?.error ?? '', /延伸讨论/)
  await runner.run({ ...req, id: 'other' }, () => {})
  assert.deepEqual(opens, [false, true, false])
  await assert.rejects(
    runner.run(
      {
        ...req,
        web: true,
        session: { book: 'a', thread: 'a', scope: 'nearby', mode: 'explore', refs: [], created: 1 },
      },
      () => {},
    ),
    /会话/,
  )
})

// Codex 0.180.0 explicitly has no built-in tools in isolatedDynamicTools,
// even with web_search live and useSearchMcp false. Keep reader isolation.
test('no material reaches an isolated provider without a native search tool', async (t) => {
  const root = fixtures.make('native-web-')
  const runner = new AgentRunner(root, () => {
    throw Error('must not launch')
  })
  t.after(() => runner.stop())
  await assert.rejects(
    runner.run({ ...req, provider: 'codex', web: true }, () => {}),
    /隔离/,
  )
})

test('a plain Codex question starts with empty instructions and never borrows a warm reading worker', async (t) => {
  const root = fixtures.make('qa-plain-')
  writeFileSync(join(root, 'plain'), '')
  const runner = new AgentRunner(root, () => stub(rpc))
  t.after(() => runner.stop())
  runner.warm({ provider: 'codex', model: '' })
  await waitFor(join(root, 'methods'))
  const events: AgentEvent[] = []
  await runner.run({ ...codex, plain: true }, (e) => events.push(e))
  assert.equal(events.at(-1)!.error, undefined)
  assert.equal(events.findLast((e) => e.delta || e.replace)?.error, undefined)
  assert.equal(
    events.reduce((s, e) => e.replace ?? s + (e.delta ?? ''), ''),
    '书本 [1]',
  )
})
