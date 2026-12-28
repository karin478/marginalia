import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempDisposableSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { localWorker, engineReady } from '../src/main/scan-worker'
import type { ScanProgress } from '../src/core/types'
function fixture() {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'scan-engine-test-'))
  const dir = temp.path,
    kit = join(dir, 'runtime'),
    assets = join(dir, 'scan')
  const controller = new AbortController()
  const events: Omit<ScanProgress, 'source'>[] = []
  const job = {
    title: '书名 " 中\n文',
    author: '测试',
    dir,
    input: join(dir, 'source.pdf'),
    output: join(dir, 'reading.epub'),
    options: { source: 'a'.repeat(64), language: 'zh' as const, paired: false },
    progress: (p: Omit<ScanProgress, 'source'>) => events.push(p),
    signal: controller.signal,
  }
  function mock(code: string) {
    for (const folder of ['.venv/bin', 'mineru/.venv/bin', 'mineru/home/models/MinerU-4_models_onnx'])
      mkdirSync(join(kit, folder), { recursive: true })
    mkdirSync(assets)
    for (const path of [
      'vision',
      'convert.py',
      'flow.py',
      'regions.py',
      'proof.py',
      'source.py',
      'epub.py',
      'chinese.py',
      'compose.py',
      'review.py',
      'reader.css',
    ])
      writeFileSync(join(assets, path), '', { mode: 0o700 })
    writeFileSync(join(kit, 'mineru/.venv/bin/mineru-kit'), '', { mode: 0o700 })
    writeFileSync(join(kit, '.venv/bin/python'), '#!' + process.execPath + '\n' + code, { mode: 0o700 })
  }
  return { temp, job, kit, assets, controller, events, mock }
}
test('scan worker sends only constrained JSON via stdin without API keys or book paths in progress', async () => {
  const { temp, job, kit, assets, events, mock } = fixture()
  const key = 'OPENROUTER_API_KEY'
  const previous = process.env[key]
  try {
    assert.equal(engineReady(assets, kit), false)
    await assert.rejects(localWorker(assets, kit)(job), /本地/)
    process.env[key] = 'test-only'
    mock(String.raw`
const assert=require('node:assert/strict')
const fs=require('node:fs')
assert.ok(!process.env.OPENROUTER_API_KEY)
assert.equal(process.env.HF_HUB_OFFLINE,'1')
assert.ok(process.cwd().includes('scan-engine-test-'))
const cfg=JSON.parse(fs.readFileSync(0,'utf8'))
assert.equal(cfg.language,'zh')
assert.equal(cfg.paired,false)
assert.equal(cfg.title,'书名 " 中\n文')
assert.ok(!process.argv.join('').includes('书名'))
console.log('untrusted output')
console.log(JSON.stringify({phase:'vision',done:2,total:1}))
console.log(JSON.stringify({phase:'vision',done:1,total:2,text:'private'}))
console.log(JSON.stringify({phase:'layout',done:2,total:2}))
fs.writeFileSync('summary.json',JSON.stringify({pages:2,variants:1,review:[2],alerts:[],plates:1}))
`)
    assert.ok(engineReady(assets, kit))
    const result = await localWorker(assets, kit)(job)
    assert.equal(result.pages, 2)
    assert.deepEqual(events, [{ phase: 'layout', done: 2, total: 2 }])
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    temp.remove()
  }
})
test('offline translator is optional, and a missing model cannot silently return English as a translation', async () => {
  const { temp, job, kit, assets, mock, events } = fixture()
  try {
    mock(`
const fs=require('node:fs')
const options=JSON.parse(fs.readFileSync(0,'utf8'))
if (options.target) console.log(JSON.stringify({phase:'translate',done:2,total:2}))
fs.writeFileSync('summary.json',JSON.stringify({pages:2,variants:1,review:[2],alerts:[],plates:1,retained:1}))
`)
    const call = localWorker(assets, kit)
    const options = { ...job.options, language: 'en' as const }
    const translated = { ...job, options: { ...options, target: 'zh-Hans' as const } }
    await assert.rejects(call(translated), /翻译/)
    await call({ ...job, options })
    assert.deepEqual(events, [])
    for (const file of [
      '.venv/bin/python',
      'translate-en_zh-1_9/sentencepiece.model',
      'translate-en_zh-1_9/model/model.bin',
      'translate-en_zh-1_9/model/config.json',
      'translate-en_zh-1_9/model/shared_vocabulary.json',
    ]) {
      mkdirSync(join(kit, 'en-zh', file, '..'), { recursive: true })
      writeFileSync(join(kit, 'en-zh', file), '')
    }
    writeFileSync(join(assets, 'translate.py'), '')
    assert.equal((await call(translated)).retained, 1)
    assert.deepEqual(events, [{ phase: 'translate', done: 2, total: 2 }])
  } finally {
    temp.remove()
  }
})
test('stopping a scan also terminates a running layout subprocess', async () => {
  const { temp, job, kit, assets, mock, controller } = fixture()
  try {
    mock(String.raw`
const {spawn}=require('node:child_process')
spawn(process.execPath,['-e',"setTimeout(()=>require('node:fs').writeFileSync('orphan','left running'),550)"],{stdio:'ignore'})
console.log(JSON.stringify({phase:'vision',done:1,total:2}))
setTimeout(()=>{},8000)
`)
    const promise = localWorker(assets, kit)({ ...job, progress: () => controller.abort() })
    await assert.rejects(promise)
    assert.equal(controller.signal.aborted, true)
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal(existsSync(join(job.dir, 'orphan')), false)
  } finally {
    temp.remove()
  }
})
