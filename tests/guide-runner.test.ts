import { afterEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AgentRunner, argsFor } from '../src/main/agents'
import { chapterPromptLimit, type AgentEvent, type AgentRequest, type Provider } from '../src/core/types'
import { FixtureFolders } from './fixture-folders'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())

// Each CLI acknowledges receipt before waiting at the gate. The test only opens
// the gate after all seven actual child processes have received their own input.
const cli = String.raw`
const fs = require('node:fs')
const claude = process.argv[1] === 'claude'
const out = value => console.log(JSON.stringify(value))
const event = (method,params) => out({method,params:{threadId:'t',turnId:'u',...params}})
function respond(text) {
  if(text==='crash') return process.exit(1)
  const delta = JSON.stringify([process.pid,text.slice(0,20),text.length])
  if(claude) out({type:'stream_event',event:{delta:{type:'text_delta',text:delta}}})
  else event('item/agentMessage/delta',{itemId:'a',delta})
  function finish() {
    if(claude) out({type:'result',is_error:false,result:delta})
    else event('turn/completed',{turn:{id:'u',status:'completed'}})
  }
  if(!text.startsWith('hold')) return finish()
  const timer = setInterval(()=>{
    if(fs.existsSync('release')){ clearInterval(timer); finish() }
  },15)
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const e=JSON.parse(line)
  if(claude) return respond(e.message.content[0].text)
  const reply=result=>out({id:e.id,result})
  if(e.method==='initialize') reply({})
  if(e.method==='thread/start') reply({
    isolatedDynamicTools:e.params.isolatedDynamicTools&&!fs.existsSync('untrusted'),
    thread:{id:'t',ephemeral:e.params.ephemeral},modelProvider:'openai',model:e.params.model
  })
  if(e.method==='turn/start'){
    fs.writeFileSync('codex-received','')
    reply({turn:{id:'u'}})
    respond(e.params.input[0].text)
  }
})`

function setup(t: TestContext, totalMs = 10000) {
  const root = fixtures.make('guide-runner-')
  let spawns = 0
  const runner = new AgentRunner(
    root,
    (provider, model, effort, web) => {
      const args = argsFor(provider, model, effort, web)
      spawns++
      return { file: process.execPath, args: ['-e', cli, '--', provider, ...args] }
    },
    { totalMs },
  )
  t.after(() => runner.stop())
  return { runner, root, spawns: () => spawns }
}

function req(provider: Provider, id: string, prompt = id): AgentRequest {
  return { id, provider, model: provider === 'claude' ? 'opus' : 'gpt-local', prompt, longSelection: true }
}
function start(runner: AgentRunner, kind: 'run' | 'runGuide', request: AgentRequest) {
  const events: AgentEvent[] = []
  const first = Promise.withResolvers<void>()
  const done = runner[kind](request, (e) => {
    events.push(e)
    if (e.delta || e.done) first.resolve()
  })
  done.catch(() => first.resolve())
  return {
    events,
    done,
    started: first.promise,
    result: () => JSON.parse(events.find((e) => e.delta)!.delta!) as [number, string, number],
    error: () => events.at(-1)?.error,
  }
}

async function assertExited(pid: number) {
  for (let i = 0; i < 120; i++) {
    try {
      process.kill(pid, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return
      throw e
    }
    await delay(25)
  }
  assert.fail('CLI did not exit after shutdown')
}

for (const provider of ['claude', 'codex'] as const) {
  test(
    provider + ' runs four independent guide processes and three regular questions in either order',
    async (t) => {
      const { runner, root } = setup(t)
      const guides = () =>
        Array.from({ length: 4 }, (_, i) => start(runner, 'runGuide', req(provider, 'hold-guide-' + i)))
      const regular = () =>
        Array.from({ length: 3 }, (_, i) => start(runner, 'run', req(provider, 'hold-qa-' + i)))
      const jobs = provider === 'claude' ? [...guides(), ...regular()] : [...regular(), ...guides()]
      await Promise.all(jobs.map((j) => j.started))
      assert.equal(new Set(jobs.map((j) => j.result()[0])).size, 7)
      for (const j of jobs) {
        assert.equal(j.result()[1], j.events[0].id)
        assert.equal(
          j.events.some((e) => e.done),
          false,
        )
      }
      await assert.rejects(
        runner.runGuide(req(provider, 'overflow'), () => {}),
        /拆书|并发/,
      )
      const forged = { ...req(provider, 'ordinary'), guide: true, runGuide: true }
      await assert.rejects(
        runner.run(forged, () => {}),
        /已有问答/,
      )
      runner.cancelGuide('hold-guide-0')
      const cancelled = jobs.find((j) => j.events[0].id === 'hold-guide-0')!
      await cancelled.done
      assert.match(cancelled.error()!, /停止/)
      await assertExited(cancelled.result()[0])
      const failed = start(runner, 'runGuide', req(provider, 'hold-guide-0', 'crash'))
      await failed.done
      assert.ok(failed.error())
      const replacement = start(
        runner,
        'runGuide',
        req(provider, 'hold-guide-0', '章'.repeat(chapterPromptLimit)),
      )
      await replacement.done
      assert.equal(replacement.error(), undefined)
      assert.equal(replacement.result()[2], chapterPromptLimit)
      writeFileSync(join(root, 'release'), '')
      await Promise.all(jobs.map((j) => j.done))
      for (const job of jobs) {
        assert.equal(job.events.filter((e) => e.done).length, 1)
        if (job !== cancelled) assert.equal(job.error(), undefined)
      }
    },
  )
}

test('guide calls leave both the warm process and the acknowledged Claude conversation alone', async (t) => {
  const { runner, spawns } = setup(t)
  const session = {
    book: 'b',
    thread: 'q',
    scope: 'free' as const,
    mode: 'free' as const,
    refs: [],
    created: 1,
  }
  const first = start(runner, 'run', { ...req('claude', 'private'), session })
  await first.done
  runner.warm(req('claude', 'warm'))
  const guide = start(runner, 'runGuide', req('claude', 'chapter'))
  await guide.done
  assert.equal(spawns(), 3)
  assert.ok(guide.events.every((e) => e.sent === undefined && e.continued === undefined))
  const other = start(runner, 'runGuide', req('codex', 'another'))
  await other.done
  const normal = start(runner, 'run', req('claude', 'question'))
  await normal.done
  const next = start(runner, 'run', {
    ...req('claude', 'continued'),
    session: { ...session, previous: 1, created: 2 },
  })
  await next.done
  assert.equal(spawns(), 4)
  assert.equal(next.result()[0], first.result()[0])
  assert.ok(next.events.some((e) => e.continued))
  assert.equal(new Set([first, guide, other, normal].map((j) => j.result()[0])).size, 4)
})

test('guide input cannot access web tools, sessions or images, exceed prompt limits or take another job id', async (t) => {
  const { runner, spawns } = setup(t)
  const valid = req('claude', 'id')
  for (const extra of [
    { web: true },
    { image: 'data:image/jpeg;base64,abcd' },
    {
      session: {
        book: 'book',
        thread: 'thread',
        scope: 'free' as const,
        mode: 'free' as const,
        created: 1,
        refs: [],
      },
    },
    { prompt: ' ' },
    { prompt: 'x'.repeat(chapterPromptLimit + 1) },
    { prompt: 'x'.repeat(60001), longSelection: false },
    { model: '--tools' },
  ]) {
    await assert.rejects(runner.runGuide({ ...valid, ...extra }, () => {}))
  }
  assert.equal(spawns(), 0)
  const qa = start(runner, 'run', req('claude', 'hold-chat'))
  const guide = start(runner, 'runGuide', req('claude', 'hold-chapter'))
  await Promise.all([qa.started, guide.started])
  await assert.rejects(runner.runGuide(req('claude', 'hold-chat'), () => {}))
  await assert.rejects(runner.run(req('claude', 'hold-chapter'), () => {}))
  runner.cancel('hold-chapter')
  runner.cancelGuide('hold-chat')
  assert.ok([qa, guide].every((job) => job.events.every((e) => !e.done)))
  runner.stop()
  await Promise.all([qa.done, guide.done])
  for (const job of [qa, guide]) assert.match(job.error()!, /停止/)
  await Promise.all([qa, guide].map((job) => assertExited(job.result()[0])))
  assert.equal(spawns(), 2)
})

test('guide calls require Codex isolation before sending a chapter, and stalled calls time out', async (t) => {
  const { runner, root } = setup(t, 1200)
  writeFileSync(join(root, 'untrusted'), '')
  const untrusted = start(runner, 'runGuide', req('codex', 'sensitive'))
  await untrusted.done
  assert.match(untrusted.error()!, /隔离/)
  assert.equal(existsSync(join(root, 'codex-received')), false)
  const stalled = start(runner, 'runGuide', req('claude', 'hold-slow'))
  await stalled.done
  assert.match(stalled.error()!, /时间过长|超时/)
  const retry = start(runner, 'runGuide', req('claude', 'hold-slow', 'ok'))
  await retry.done
  assert.equal(retry.error(), undefined)
})
