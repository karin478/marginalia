import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentRunner } from '../src/main/agents'
import { makePrompt } from '../src/core/reading'
import { Conversations } from '../src/core/requests'
import type { AgentEvent, AgentRequest, Context, Thread } from '../src/core/types'
import { FixtureFolders } from './fixture-folders'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const ref = { title: '旧桥', section: 0, start: 3, end: 9, text: '真实材料修桥' }
const context: Context = {
  title: '灯塔',
  mode: 'strict',
  scope: 'nearby',
  refs: [ref],
  question: '谁修的？',
  history: [],
}
test('free chat keeps only consecutive free messages and never leaks a title, book quote, position or reading preferences', () => {
  const turn = {
    created: 1,
    provider: 'claude' as const,
    question: '书中观点',
    answer: '书中回答',
    refs: [ref],
  }
  const unrelated = { ...turn, mode: 'free' as const, question: '自由提问', answer: '一颗星' }
  const p = makePrompt({
    ...context,
    mode: 'free',
    instruction: '偏好书名',
    question: '这颗星多远？',
    reply: { provider: 'codex', quote: '摘录' },
    view: { format: 'PDF', section: 0, total: 2, start: 3, end: 7, progress: 0 },
    history: [{ ...unrelated, question: '以前的自由主题' }, turn, unrelated],
  })
  assert.match(p, /一颗星/)
  assert.doesNotMatch(p, /书中|旧桥|真实材料|灯塔|摘录|偏好书名|以前的自由主题|位置|PDF/)
  assert.doesNotMatch(makePrompt({ ...context, history: [unrelated] }), /一颗星/)
})
test('completed answer remains copyable and retrying a failed save never resends', async () => {
  let receive!: (e: AgentEvent) => void,
    save = 0,
    asks = 0
  const c = new Conversations({
    onReply: (f) => {
      receive = f
      return () => {}
    },
    ask: async () => {
      asks++
    },
    saveThread: async () => {
      if (!save++) throw Error('磁盘不足')
    },
  })
  c.start('a', undefined, {
    turn: { created: 1, provider: 'claude', question: '谁？', answer: '', refs: [ref] },
    prompt: '材料',
  })
  const id = c.get('a')!.id
  receive({ id, delta: '完整回答' })
  receive({ id, done: true })
  await new Promise((r) => setImmediate(r))
  assert.equal(c.get('a')?.unsaved?.turns[0].answer, '完整回答')
  c.dismiss('a', id)
  assert.equal(c.get('a')?.turn.answer, '完整回答')
  await Promise.all([c.retrySave('a'), c.retrySave('a')])
  assert.equal(asks, 1)
  assert.equal(save, 2)
  assert.equal(c.get('a')?.thread?.turns[0].answer, '完整回答')
})
test('only normal text turns opt into Claude continuity. Preview, reply, and other limited scopes are literal', async () => {
  let receive!: (e: AgentEvent) => void
  const reqs: AgentRequest[] = [],
    threads: Thread[] = []
  const c = new Conversations({
    onReply: (f) => {
      receive = f
      return () => {}
    },
    ask: async (r) => {
      reqs.push(r)
    },
    saveThread: async (t) => {
      threads.push(t)
    },
  })
  const job = {
    turn: { ...context, created: 1, provider: 'claude' as const, answer: '' },
    prompt: makePrompt(context),
  }
  for (const j of [
    job,
    job,
    { ...job, frozen: true },
    { ...job, turn: { ...job.turn, scope: 'read' as const } },
    { ...job, turn: { ...job.turn, reply: { provider: 'codex' as const, quote: '引用' } } },
  ]) {
    c.start('a', threads.at(-1), j)
    const id = c.get('a')!.id
    receive({ id, sent: '实际发送', references: [ref], continued: true })
    receive({ id, delta: '好的' })
    receive({ id, done: true })
    await new Promise((r) => setImmediate(r))
    c.dismiss('a', id)
  }
  assert.equal(reqs[0].session?.book, 'a')
  assert.equal(reqs[1].session?.previous, threads[0].turns[0].created)
  assert.equal(reqs[1].session?.thread, threads[0].id)
  assert.deepEqual(
    reqs.slice(2).map((r) => r.session),
    [undefined, undefined, undefined],
  )
  assert.equal(threads[0].turns[0].prompt, '实际发送')
  assert.equal(threads[0].turns[0].continued, true)
})
const fake = (body: string) => () => ({
  file: process.execPath,
  args: [
    '-e',
    String.raw`const fs=require('node:fs')
const print=o=>console.log(JSON.stringify(o)),reply=result=>print({type:'result',is_error:false,result})
let n=0
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const p=JSON.parse(line).message.content.at(-1).text
 fs.appendFileSync('sent',JSON.stringify({pid:process.pid,p})+'\n')
 n++
 ${body}
})`,
    '--',
  ],
})
const sent = (root: string) =>
  readFileSync(join(root, 'sent'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
const req: AgentRequest = {
  id: 'a',
  provider: 'claude',
  model: 'opus',
  prompt: makePrompt(context),
  session: { book: 'one', thread: 'abc', created: 1, scope: 'nearby', mode: 'strict', refs: [ref] },
}
test('same CLI session uses stable refs, does not resend repeated excerpts or replay history, isolates scopes, gaps and book changes', async (t) => {
  const root = fixtures.make('session-')
  const runner = new AgentRunner(root, fake("reply('第'+n+'轮')"))
  t.after(() => runner.stop())
  const events: AgentEvent[] = []
  const next = {
    ...req,
    id: 'b',
    prompt: makePrompt({
      ...context,
      history: [{ created: 1, provider: 'claude', question: '上次问题', answer: '旧回答', refs: [ref] }],
    }),
    session: { ...req.session!, previous: 1, created: 2 },
  }
  for (const r of [
    req,
    next,
    { ...next, id: 'c', session: { ...next.session, previous: 5, created: 6 } },
    { ...next, id: 'd', session: { ...next.session, previous: 6, book: 'two', created: 7 } },
    {
      ...next,
      id: 'e',
      session: {
        ...next.session,
        previous: 7,
        book: 'two',
        created: 8,
        mode: 'free' as const,
        scope: 'free' as const,
        refs: [],
      },
      prompt: '独立话题',
    },
  ])
    await runner.run(r, (e) => events.push(e))
  const [one, two, three, four, five] = sent(root)
  assert.equal(one.pid, two.pid)
  assert.match(one.p, /真实材料修桥/)
  assert.doesNotMatch(two.p, /旧回答|真实材料修桥/)
  assert.match(two.p, /复用/)
  assert.match(three.p, /旧回答|真实材料修桥/)
  assert.notEqual(three.pid, two.pid)
  assert.notEqual(three.pid, four.pid)
  assert.notEqual(four.pid, five.pid)
  assert.equal(events.filter((e) => e.done).length, 5)
  assert.ok(events.some((e) => e.continued))
})
test('Claude can request bounded exact text via book index, without direct file access, and tool JSON never streams to reader', async (t) => {
  const root = fixtures.make('lookup-')
  const body =
    "const cmd=JSON.stringify({yebian:[{section:2,offset:8},{section:9999,offset:0}],book:'forged'}); if(n===1){print({type:'stream_event',event:{delta:{type:'text_delta',text:cmd}}});reply(cmd)}else reply('旧桥有两条刻线 [2]')"
  const seen: string[] = []
  const runner = new AgentRunner(root, fake(body), {
    source: {
      outline(book) {
        seen.push(book)
        return [{ section: 2, title: '桥的来历', size: 9000 }]
      },
      excerpt(book, section) {
        seen.push(book)
        if (section !== 2) return
        return { section, title: '桥的来历', text: '旧桥有两条刻线' + '杂'.repeat(8800), start: 0, end: 8807 }
      },
      search() {
        return []
      },
    },
  })
  t.after(() => runner.stop())
  const ev: AgentEvent[] = []
  await runner.run({ ...req, session: { ...req.session!, scope: 'book' } }, (e) => ev.push(e))
  const prompts = sent(root)
  assert.equal(prompts.length, 2)
  assert.match(prompts[0].p, /桥的来历/)
  assert.doesNotMatch(prompts[0].p, /两条刻线/)
  assert.match(prompts[1].p, /两条刻线/)
  assert.ok(prompts[1].p.length < 2400)
  assert.deepEqual([...new Set(seen)], ['one'])
  assert.equal(ev.filter((e) => e.done).length, 1)
  assert.equal(ev.map((e) => e.delta ?? e.replace ?? '').join(''), '旧桥有两条刻线 [2]')
  assert.equal(ev.flatMap((e) => e.references ?? []).at(-1)?.section, 2)
})
test('最后一批提示只用已有证据收尾；无论是否遵守，均无第三批材料或额外推理', async (t) => {
  for (const insist of [false, true]) {
    const root = fixtures.make('lookup-limit-')
    const body =
      'const command=JSON.stringify({yebian:[{section:n}]}); if(n<3||' +
      insist +
      "||!p.includes('已有材料')||!p.includes('上限')) reply(command); else reply('只知道最早的两次观测 [2][3]，第三次未知。')"
    const calls: number[] = []
    const runner = new AgentRunner(root, fake(body), {
      source: {
        outline: () => [],
        search: () => [],
        excerpt(_book, section) {
          calls.push(section)
          return { ...ref, section, title: '虚构记录 ' + section }
        },
      },
    })
    t.after(() => runner.stop())
    const events: AgentEvent[] = []
    await runner.run({ ...req, session: { ...req.session!, scope: 'book' } }, (e) => events.push(e))
    assert.equal(sent(root).length, 3)
    assert.deepEqual(calls, [1, 2])
    assert.equal(events.filter((e) => e.done).length, 1)
    const answer = events.map((e) => e.delta ?? e.replace ?? '').join('')
    assert.doesNotMatch(answer, /yebian/)
    if (insist) assert.match(events.at(-1)?.error ?? '', /已达到.*缩小.*重试/)
    else {
      assert.equal(events.at(-1)?.error, undefined)
      assert.match(answer, /第三次未知/)
    }
  }
})
test('agent timeout resets when output advances, but silent jobs still expire', async (t) => {
  const root = fixtures.make('agent-idle-')
  const body =
    "if(p==='active'){let k=0;const timer=setInterval(()=>{print({type:'stream_event',event:{delta:{type:'text_delta',text:'好'}}});if(++k===8){clearInterval(timer);reply('完成')}},80)}else setInterval(()=>{},2000)"
  const runner = new AgentRunner(root, fake(body), { idleMs: 390 })
  t.after(() => runner.stop())
  const ev: AgentEvent[] = []
  await runner.run({ ...req, session: undefined, prompt: 'active' }, (e) => ev.push(e))
  assert.ok(!ev.at(-1)?.error)
  const guard = setTimeout(() => runner.stop(), 1300)
  await runner.run({ ...req, id: 'idle', session: undefined, prompt: 'silent' }, (e) => ev.push(e))
  clearTimeout(guard)
  assert.match(ev.at(-1)?.error ?? '', /超时/)
})
test('book dialogue with location only can reuse requested sources across follow-up questions without resending text', async () => {
  const { DialogMemory, DialogTurn, sessionKey } = await import('../src/main/dialog')
  const memory = new DialogMemory()
  const q = {
    book: 'a',
    thread: 'one',
    position: { section: 0, start: 3 },
    created: 12,
    mode: 'strict' as const,
    scope: 'book' as const,
    refs: [],
  }
  const lookup = {
    outline: () => [{ title: '旧桥', section: 0, size: 15 }],
    search: () => [],
    excerpt: () => ref,
  }
  const first = new DialogTurn(q, memory, lookup)
  const prompt = makePrompt({ ...context, scope: 'book', refs: [] })
  const sent = first.begin(prompt)
  assert.match(sent, /先申请/)
  assert.doesNotMatch(sent, /真实材料修桥/)
  assert.match(first.more('{"yebian":[{"section":0,"offset":3}]}')!, /真实材料修桥/)
  first.complete()
  const second = new DialogTurn({ ...q, previous: 12, created: 15 }, memory, lookup)
  const followup = second.begin(prompt)
  assert.doesNotMatch(followup, /真实材料修桥|本书本地索引/)
  assert.match(followup, /\[1\] 复用 M1/)
  assert.deepEqual(
    second.event('b').references?.map((r) => r.text),
    [ref.text],
  )
  assert.notEqual(sessionKey(q), sessionKey({ ...q, position: undefined }))
})
test('unrelated scopes, notes and cross-book material cannot enter a cold book session via history', () => {
  const old = {
    created: 1,
    provider: 'claude' as const,
    question: '私人问题',
    answer: '私人回答',
    refs: [ref],
  }
  const latest = { ...old, question: '同一话题', answer: '接着旧桥', scope: 'nearby' as const }
  for (const past of [
    { ...old, scope: 'notes' as const },
    { ...old, refs: [{ ...ref, source: 'foreign' }] },
    { ...old, scope: 'selection' as const },
    { ...old, refs: [{ ...ref, note: '隐私' }] },
  ]) {
    const prompt = makePrompt({ ...context, history: [old, past, latest] })
    assert.doesNotMatch(prompt, /私人/)
    assert.match(prompt, /接着旧桥/)
  }
})
