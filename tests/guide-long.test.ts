import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, mkdirSync } from 'node:fs'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import { FixtureFolders } from './fixture-folders'
import { GuideService } from '../src/main/guide-service'
import { GuideDeepSeek } from '../src/main/guide-deepseek'
import { guideDocuments } from '../src/main/guide-files'
import { guideTarget } from '../src/core/guide-scope'
import { selectedGuideChapters } from '../src/core/guide'
const fx = new FixtureFolders()
test('十章、1839270 字合成材料，先读第六章、加下一章、再补齐除简介和序以外的正文，跨三次重启', async (t) => {
  const root = fx.make('yebian-022-long-')
  t.after(() => fx.clean())
  const data = join(root, 'local')
  let db = new Library(data)
  const path = join(root, '长书.txt')
  const lengths = [2844, 3164, 30523, 79246, 92733, 170395, 255887, 400286, 493355, 310837]
  const titles = [
    '简介',
    '自序',
    '第一版序',
    '第二版序',
    '导言',
    '第一章 雾起之前',
    '第二章 看不见的码头',
    '第三章 铜铃与灯塔',
    '第四章 小船与海岸',
    '第五章 归航',
  ]
  const entries = titles.map((title, i) => {
    const text = Array.from(
      { length: Math.ceil(lengths[i] / 16) },
      (_, n) => '原始编号' + i + '段落位置' + String(n).padStart(6, '0') + '清晨码头外的白雾还没散。',
    )
      .join('')
      .slice(0, lengths[i])
    return { title, section: i, text }
  })
  writeFileSync(path, entries.map((e) => e.text).join('\n\n'))
  const { id } = await db.ingest(path)
  db.change(id, { count: 10, indexed: 10 })
  db.index(id, entries)
  const sources = entries.map((e) => ({
    id: 'c' + (e.section + 1),
    title: e.title,
    first: e.section,
    last: e.section,
    from: 0,
    chars: e.text.length,
  }))
  const choice = { provider: 'deepseek' as const, model: 'deepseek/short-fixture' }
  const seen: string[] = []
  const steps = new Set<string>()
  let group = 'trial'
  const deep = new GuideDeepSeek({
    readConfig: () => 'DEFAULT_MODEL=' + choice.model + '\nOPENROUTER_API_KEY=fixture-not-sent',
    fetch: async (_url, opts) => {
      const p = JSON.parse(opts!.body as string).messages[0].content
      assert.equal(typeof p, 'string')
      assert.doesNotMatch(p, /原始编号[0-3]段落位置|第一版序|第二版序|自序/)
      if (group === 'trial') assert.doesNotMatch(p, /原始编号[46789]段落位置|导言|第二章 看不见的码头/)
      if (group === 'next') assert.doesNotMatch(p, /原始编号[45789]段落位置|第三章 铜铃与灯塔/)
      if (group === 'body') assert.doesNotMatch(p, /原始编号[56]段落位置/)
      const line = p.trim().split('\n')
      const stage = line[0]
      seen.push(group + ' ' + stage)
      let reply: any
      if (p.startsWith('页边·阅读问答')) reply = '原始材料中写了清晨的雾。[1]'
      else if (p.startsWith('页边·全书统筹'))
        reply = { summary: '清晨的雾', style: '故事线', glossary: ['雾'] }
      else if (p.startsWith('页边·拆书分析'))
        reply = { summary: '本章讲雾。', weight: 3, topics: [{ title: '晨雾', rounds: ['看见了什么？'] }] }
      else if (p.startsWith('页边·独立审校')) reply = { ok: true }
      else if (p.startsWith('页边·逐章写作')) {
        const source = JSON.parse(line.at(-1)).sources[0]
        const count = JSON.parse(line.at(-2)).target
        const blocks = []
        for (let i = 0; i < count; i += 2500)
          blocks.push({
            title: '雾',
            text: '写'.repeat(Math.min(2500, count - i)),
            refs: [{ n: 1, quote: source.text.slice(0, 40) }],
          })
        reply = { rounds: [{ topic: '晨雾', title: '看见了什么？', blocks }] }
      } else throw Error('未知请求')
      return Response.json({
        model: choice.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) },
          },
        ],
      })
    },
  })
  let api: GuideService
  let exported: string[] = []
  const open = () =>
    new GuideService(
      db,
      {
        run: async () => {
          throw Error('不允许外部模型')
        },
        cancel() {},
      },
      {
        syncGuide: async (g, action) => {
          if (action === 'all')
            exported = [...guideDocuments(db.get(id), g, action, entries)]
              .filter((d) => d.folder === 'Agent版')
              .map((d) => d.name)
        },
      },
      () => {
        const p = api.state(id).progress
        if (p)
          for (const step of p.steps)
            if (step.total > 1) steps.add([step.index, step.kind, step.current, step.total].join('/'))
      },
      deep,
    )
  api = open()
  async function command(c: any) {
    const res = await api.command(id, { ...c, choice })
    if (res.message)
      throw Error(
        res.message +
          ' ' +
          res.guide?.chapters
            .map((c) => c.error)
            .filter(Boolean)
            .join(' ')
            .slice(0, 360),
      )
    assert(!res.fileError, res.fileError)
    return res.guide!
  }
  const resume = () => {
    const guide = db.guide(id)
    api.shutdown()
    db.close()
    db = new Library(data)
    assert.deepEqual(db.guide(id), guide)
    api = open()
  }
  const run = async (selection: string[]) => {
    const g = await command({ type: 'analyze', selection, sources })
    const total = guideTarget(g.chapters, selection)
    assert.equal(selectedGuideChapters(g).length, selection.length)
    assert.equal(
      g.chapters.filter((c) => !c.rounds).reduce((n, c) => n + (c.plan?.budget ?? 0), 0),
      total,
    )
    const weights = g.chapters.map((c) => c.plan?.weight ?? 0)
    const done = await command({ type: 'write', total, weights, style: '故事线' })
    assert.equal(done.chapters.filter((c) => c.rounds).length, selection.length)
    assert.equal(total, group === 'trial' ? 34079 : group === 'next' ? 51177 : 259442)
    return done
  }
  const trial = await run(['c6'])
  assert.equal(trial.chapters[5].plan!.budget, 34079)
  assert(exported.includes('06 第一章 雾起之前.md'))
  const c = trial.chapters[5],
    r = c.rounds![0]
  const focus = {
    chapter: c.source.id,
    round: r.id,
    key: 'c6:first',
    title: r.title,
    text: r.blocks[0].text,
    refs: r.blocks[0].refs,
  }
  await command({ type: 'ask', focus, question: '故事讲的是什么？' })
  await api.command(id, { type: 'mark', focus })
  await api.position(id, { chapter: c.source.id, round: r.id, offset: 0.46 })
  resume()
  group = 'next'
  const next = await run(['c6', 'c7'])
  assert.deepEqual(next.chapters[5], c)
  resume()
  group = 'body'
  const final = await run(['c5', 'c6', 'c7', 'c8', 'c9', 'c10'])
  assert.deepEqual(final.chapters[5], c)
  assert.deepEqual(final.chapters[6], next.chapters[6])
  assert.equal(final.turns.length, 1)
  assert.equal(final.marks.length, 1)
  assert.equal(final.position?.offset, 0.46)
  assert.equal(final.chapters.filter((c) => c.plan).length, 6)
  assert(!exported.some((x) => /^(01|02|03|04)/.test(x)))
  assert(steps.size > 50)
  resume()
  const dir = join(root, 'export')
  mkdirSync(dir)
  const file = await saveSnapshot(db, dir)
  const restore = new Library(join(root, 'restore'))
  await mergeSnapshot(restore, file)
  assert.deepEqual(restore.guide(id), final)
  assert.ok(seen.length > 100)
  assert.ok(final.chapters.flatMap((c) => c.rounds ?? []).length > 20)
  restore.close()
  db.close()
})
