import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { here, child, lastOrigin } from '../src/core/learning'
import { LearningStore } from '../src/core/learning-store'
import { Library } from '../src/main/library'
import { AgentRunner } from '../src/main/agents'
import type { AgentEvent } from '../src/core/types'
import { FixtureFolders } from './fixture-folders'
const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())

// Pipe local fixtures through both real process adapters. No provider credentials,
// external services or real CLI binary are used.
const fake = String.raw`
const fs=require('node:fs')
const out=o=>console.log(JSON.stringify(o))
const save=text=>fs.appendFileSync('sent.ndjson',JSON.stringify({pid:process.pid,text})+'\n')
const event=(method,fields)=>out({method,params:{threadId:'t',turnId:'u',...fields}})
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params,type,message}=JSON.parse(line)
 const reply=result=>out({id,result})
 if(type==='user'){
  save(message.content.at(-1).text)
  out({type:'system',subtype:'init',model:'local-claude'})
  out({type:'result',is_error:false,result:'请另开一棵树。'})
 }
 if(method==='initialize'){
  fs.writeFileSync('app-version.txt',params.clientInfo.version)
  reply({userAgent:'test'})
 }
 if(method==='model/list')reply({data:[{isDefault:true,model:'fixture-model'}]})
 if(method==='thread/start')reply({thread:{id:'t',ephemeral:true},model:'fixture-model',modelProvider:'openai',instructionSources:[],isolatedDynamicTools:params.isolatedDynamicTools})
 if(method==='turn/start'){
  save(params.input[0].text)
  reply({turn:{id:'u'}})
  event('item/agentMessage/delta',{itemId:'msg',delta:'模拟'})
  event('item/completed',{item:{id:'msg',type:'agentMessage',text:'模拟答复，新增分支 A、B。'}})
  event('turn/completed',{turn:{id:'u',status:'completed'}})
 }
})
`
test('a provider switch on a real process boundary keeps exactly the pinned path in SQLite', async () => {
  const root = fixtures.make('yb-path-')
  const db = new Library(root)
  const runner = new AgentRunner(root, () => ({ file: process.execPath, args: ['-e', fake, '--'] }))
  const listeners = new Set<(e: AgentEvent) => void>()
  let sent: Promise<void> | undefined
  try {
    const store = new LearningStore({
      learning: async () => db.learning(),
      saveLearning: async (s, rev) => db.saveLearning(s, rev),
      onReply: (fn) => {
        listeners.add(fn)
        return () => {
          listeners.delete(fn)
        }
      },
      stop: async (id) => runner.cancel(id),
      ask: (q) =>
        (sent = runner.run(q, (e) => {
          for (const receive of listeners) receive(e)
        })),
    })
    await store.load()
    const s = store.create('学习开始')
    const rootTopic = here(s)
    await store.send(s, rootTopic, '原来是这样吗？', { provider: 'codex', model: '', effort: 'medium' })
    await sent
    await store.flush()
    assert.equal(rootTopic.turns[0].state, 'done', rootTopic.turns[0].error)
    assert.equal(
      readFileSync(join(root, 'app-version.txt'), 'utf8'),
      JSON.parse(readFileSync('package.json', 'utf8')).version,
    )
    const pin = lastOrigin(rootTopic)
    await store.send(s, rootTopic, '后来的信息不能进入旧分支', { provider: 'claude', model: 'opus' })
    await sent
    await store.flush()
    const thread = child(s, rootTopic.id, pin, '分支提问')
    await store.send(s, thread, '分支提问', { provider: 'claude', model: 'opus' })
    await sent
    await store.flush()
    const actual = db.learning()[0]
    assert.equal(actual.nodes.length, 2)
    assert.equal(actual.nodes[0].turns.length, 2)
    assert.equal(actual.nodes[1].turns[0].answer, '请另开一棵树。')
    const requests = readFileSync(join(root, 'sent.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(requests.length, 3)
    assert.equal(new Set(requests.map((r) => r.pid)).size, 3)
    assert.match(requests[2].text, /原来是这样吗/)
    assert.match(requests[2].text, /模拟答复，新增分支 A、B/)
    assert.doesNotMatch(requests[2].text, /后来的信息|请另开一棵树/)
    assert.equal(listeners.size, 0)
  } finally {
    runner.stop()
    db.close()
  }
})

test('multi-space backup keeps order, rejects duplicate IDs and preserves local cross-space links on repeated merges', async () => {
  const { writeFileSync } = await import('node:fs')
  const { mergeSnapshot, saveSnapshot } = await import('../src/main/backup')
  const { newSpace } = await import('../src/core/learning')
  const { relate, related } = await import('../src/core/learning-graph')
  const root = fixtures.make('yb-merge-')
  const source = new Library(join(root, 'from')),
    dest = new Library(join(root, 'to'))
  try {
    const a = newSpace('第一个'),
      b = newSpace('第二个')
    relate([a, b], a, here(a), b, here(b), '另一面')
    source.saveLearning(a, 0)
    source.saveLearning(b, 0)
    const folder = await saveSnapshot(source, root)
    await mergeSnapshot(dest, folder)
    await mergeSnapshot(dest, folder)
    assert.deepEqual(dest.learning(), source.learning())
    const spaces = dest.learning()
    assert.equal(related(spaces, spaces[0], here(spaces[0]))[0].node.name, '第一个')
    const file = join(folder, 'pages.json')
    const json = JSON.parse(readFileSync(file, 'utf8'))
    json.learning.push(json.learning[0])
    writeFileSync(file, JSON.stringify(json))
    await assert.rejects(mergeSnapshot(dest, folder))
    assert.deepEqual(dest.learning(), source.learning())
  } finally {
    source.close()
    dest.close()
  }
})
