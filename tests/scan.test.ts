import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ZipWriter, Uint8ArrayWriter, TextReader } from '@zip.js/zip.js'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { saveSnapshot, mergeSnapshot } from '../src/main/backup'
import { attachEdition, ScanService, exportEdition, type ScanWorker } from '../src/main/scan'
import type { ScanProgress } from '../src/core/types'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const report = { pages: 2, variants: 3, review: [2], alerts: [], plates: 1 }
const fixture = async (worker?: ScanWorker) => {
  const root = fixtures.make('reader-scan-')
  const path = join(root, '南行.pdf')
  writeFileSync(path, '%PDF-1.6\n原文')
  const db = new Library(join(root, 'profile'))
  const b = await db.ingest(path)
  const book = db.change(b.id, {
    title: '南行',
    author: '江',
    collection: '游记',
    point: { section: 1, start: 10, fraction: 0.5, progress: 0.75 },
  })
  const req = { source: b.id, language: 'zh' as const, paired: false }
  const events: ScanProgress[] = []
  const work: string[] = []
  const service = new ScanService(
    db,
    worker ??
      (async (job) => {
        work.push(job.dir)
        assert.equal(readFileSync(job.input, 'utf8'), '%PDF-1.6\n原文')
        assert.equal(job.title, '南行')
        assert.equal(job.author, '江')
        job.progress({ phase: 'vision', done: 1, total: 2 })
        writeFileSync(
          job.output,
          Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from(JSON.stringify(job.options))]),
        )
        return report
      }),
    (update) => events.push(update),
  )
  return { db, book, req, root, service, events, work, path }
}
test('conversion creates a distinct edition with a linked source, preserves progress, deduplicates and survives backup', async () => {
  const { db, book, req, service, root, events, work } = await fixture()
  const result = await service.start(req)
  assert.ok(result)
  assert.equal(result.format, 'EPUB')
  assert.equal(result.collection, book.collection)
  assert.match(result.title, /南行/)
  assert.equal(result.author, book.author)
  assert.deepEqual(result.scan, { ...req, ...report })
  assert.equal(result.point.progress, 0)
  assert.deepEqual(db.get(book.id), book)
  assert.equal(work.length, 1)
  assert.equal(existsSync(work[0]), false)
  assert.ok(events.some((e) => e.phase === 'vision' && e.source === req.source))
  assert.equal((await service.start(req))?.id, result.id)
  assert.equal(work.length, 1)
  const paired = await service.start({ ...req, paired: true })
  assert.ok(paired?.scan?.paired && paired.id !== result.id)
  assert.equal(db.list().length, 3)
  assert.equal(db.change(book.id, { scan: result.scan }).scan, undefined)
  const other = new Library(join(root, 'other'))
  await mergeSnapshot(other, await saveSnapshot(db, root))
  assert.deepEqual(other.get(result.id).scan, result.scan)
  other.close()
  db.close()
})
test('English OCR is opt-in, isolated from Chinese editions and preserved in a backup', async () => {
  const { db, book, req, service, root, work } = await fixture()
  try {
    assert.equal(work.length, 0)
    const spec = { ...req, language: 'en' }
    const english = await service.start(spec)
    assert.ok(english)
    assert.equal(english.scan?.language, 'en')
    assert.match(english.title, /英文/)
    const chinese = await service.start(req)
    const paired = await service.start({ ...spec, paired: true })
    const translated = await service.start({ ...spec, target: 'zh-Hans' })
    assert.ok(translated && translated.id !== english.id && translated.id !== chinese?.id)
    assert.equal(translated.scan?.target, 'zh-Hans')
    assert.match(translated.title, /中译/)
    assert.equal((await service.start({ ...spec, target: 'zh-Hans' }))?.id, translated.id)
    assert.ok(chinese && paired)
    assert.equal(new Set([english.id, chinese.id, paired.id]).size, 3)
    assert.equal((await service.start(spec))?.id, english.id)
    assert.equal(work.length, 4)
    assert.deepEqual(db.get(book.id), book)
    const restored = new Library(join(root, 'second'))
    try {
      await mergeSnapshot(restored, await saveSnapshot(db, root))
      assert.deepEqual(restored.get(english.id).scan, english.scan)
      assert.deepEqual(restored.get(translated.id).scan, translated.scan)
    } finally {
      restored.close()
    }
  } finally {
    db.close()
  }
})
test('invalid IPC options, archived sources, non-PDF inputs and changed or linked book files never run the engine', async () => {
  const { db, req, service, root, work, path } = await fixture()
  const txt = join(root, 'book.txt')
  writeFileSync(txt, 'text')
  const book = await db.ingest(txt)
  for (const bad of [
    { ...req, source: book.id },
    { ...req, source: '../other' },
    { ...req, language: 'auto' },
    { ...req, language: 'en', send: true },
    { ...req, language: 'en', translate: true },
    { ...req, target: 'zh-Hans' },
    { ...req, language: 'en', target: 'en' },
    { ...req, language: 'en', target: 'zh-Hans', send: true },
    { ...req, paired: 1 },
    { ...req, output: path },
    { ...req, send: true },
  ])
    await assert.rejects(service.start(bad))
  db.change(req.source, { archived: true })
  await assert.rejects(service.start(req))
  db.change(req.source, { archived: false })
  const copy = join(db.books, req.source)
  writeFileSync(copy, '%PDF-1.6\n更改')
  await assert.rejects(service.start(req))
  unlinkSync(copy)
  symlinkSync(path, copy)
  await assert.rejects(service.start(req))
  assert.equal(work.length, 0)
  db.close()
})
test('only the current PDF can cancel. Stop waits for the worker and drops temporary files without importing', async () => {
  let begin!: () => void
  const ready = new Promise<void>((resolve) => {
    begin = resolve
  })
  let dir = ''
  const { db, service, req } = await fixture(async (job) => {
    dir = job.dir
    writeFileSync(job.output, 'PK\u0003\u0004incomplete')
    begin()
    await new Promise<void>((finish) => job.signal.addEventListener('abort', () => finish(), { once: true }))
    return report
  })
  const running = service.start(req)
  await ready
  await assert.rejects(service.start(req), /正在/)
  assert.equal(service.cancel('0'.repeat(64)), false)
  assert.equal(service.cancel(req.source), true)
  assert.equal(await running, null)
  assert.equal(existsSync(dir), false)
  assert.equal(db.list().length, 1)
  db.close()
})
test('failure never imports a partial result or leaves the next run locked', async () => {
  let attempts = 0
  let dir = ''
  const { db, service, req } = await fixture(async (job) => {
    dir = job.dir
    attempts++
    writeFileSync(job.output, 'PK\u0003\u0004incomplete')
    if (attempts === 1) throw Error('识别失败')
    return { ...report, review: [99] }
  })
  await assert.rejects(service.start(req), /识别失败/)
  assert.equal(existsSync(dir), false)
  await assert.rejects(service.start(req))
  assert.equal(attempts, 2)
  assert.equal(existsSync(dir), false)
  assert.equal(db.list().length, 1)
  db.close()
})
test('save as EPUB exports a verified edition and never overwrites the original or a chosen existing file', async () => {
  const { db, service, req, root, path } = await fixture()
  const book = await service.start(req)
  assert.ok(book)
  const dest = join(root, '成品.epub')
  await assert.rejects(exportEdition(db, req.source, dest))
  await assert.rejects(exportEdition(db, book.id, path))
  assert.equal(readFileSync(path, 'utf8'), '%PDF-1.6\n原文')
  await exportEdition(db, book.id, dest)
  assert.deepEqual(readFileSync(dest), await db.bytes(book.id))
  writeFileSync(dest, '已有文件')
  await assert.rejects(exportEdition(db, book.id, dest))
  assert.equal(readFileSync(dest, 'utf8'), '已有文件')
  db.close()
})
test('export to an e-reader volume without hard links still verifies and never overwrites', async (t) => {
  const { db, service, req, root } = await fixture()
  const b = await service.start(req)
  assert.ok(b)
  const fs = await import('node:fs')
  const mocked = t.mock.method(fs.promises, 'link', async () => {
    throw Object.assign(Error('no hardlinks'), { code: 'ENOTSUP' })
  })
  const path = join(root, '直传.epub')
  await exportEdition(db, b.id, path)
  assert.equal(mocked.mock.callCount(), 1)
  assert.deepEqual(readFileSync(path), await db.bytes(b.id))
  writeFileSync(path, '用户文件')
  await assert.rejects(exportEdition(db, b.id, path), /已有同名/)
  assert.equal(readFileSync(path, 'utf8'), '用户文件')
  db.close()
})

test('proof, smart and original versions are distinct; failed smart scans retain only verified working files and resume after relaunch', async () => {
  const { db, req } = await fixture()
  const options = { ...req, profile: 'proof' }
  const { mkdirSync } = await import('node:fs')
  let attempts = 0
  const worker: ScanWorker = async (job) => {
    const dir = join(job.dir, 'work')
    if (!attempts++) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'ocr.json'), 'page 1')
      throw Error('版面处理失败')
    }
    if (attempts === 2) assert.equal(readFileSync(join(dir, 'ocr.json'), 'utf8'), 'page 1')
    else assert.equal(existsSync(join(dir, 'ocr.json')), false)
    writeFileSync(job.output, 'PK\u0003\u0004' + attempts)
    return report
  }
  const a = new ScanService(db, worker, () => {})
  await assert.rejects(a.start(options), /版面处理失败/)
  const b = new ScanService(db, worker, () => {})
  assert.ok(await b.resumable(options))
  assert.ok(!(await b.resumable({ ...options, language: 'en' })))
  const proof = await b.start(options)
  assert.equal(proof?.scan?.profile, 'proof')
  assert.ok(!(await b.resumable(options)))
  const smart = await b.start({ ...req, profile: 'smart' })
  assert.notEqual(smart?.id, proof?.id)
  assert.equal((await b.start(options))?.id, proof?.id)
  db.close()
})
test('DeepSeek only after a deliberate paid action, EPUB directly and PDF via a reusable local extraction', async () => {
  const { db, req, path, root } = await fixture()
  const epub = join(root, '游记.epub')
  writeFileSync(epub, 'PK\u0003\u0004original')
  const b = await db.ingest(epub)
  let scans = 0
  const calls: string[] = []
  const service = new ScanService(
    db,
    async (job) => {
      scans++
      assert.ok(!job.options.translation && !job.options.target)
      assert.equal(job.options.paired, false)
      writeFileSync(job.output, 'PK\u0003\u0004extracted')
      return report
    },
    () => {},
    async (job) => {
      calls.push(readFileSync(job.input, 'utf8') + ' ' + job.mode)
      writeFileSync(job.output, 'PK\u0003\u0004translated' + calls.length)
      return { coverage: 96.5, cost: 0.14 }
    },
  )
  const local = { ...req, profile: 'smart', language: 'en' }
  const online = { ...local, translation: 'bilingual' }
  await assert.rejects(service.start(online), /授权|费用|DeepSeek/)
  await assert.rejects(service.start({ ...online, target: 'zh-Hans' }, true))
  assert.equal(scans, 0)
  const dual = await service.start(online, true)
  assert.equal(dual?.scan?.translation, 'bilingual')
  assert.equal(dual?.scan?.coverage, 96.5)
  assert.match(dual!.title, /双语/)
  const original = await service.start(local)
  assert.ok(original?.scan && !original.scan.translation)
  assert.equal(scans, 1)
  const zh = await service.start({ ...online, translation: 'chinese' }, true)
  assert.match(zh!.title, /中文/)
  assert.equal(scans, 1)
  const translated = await service.start(
    { source: b.id, language: 'en', paired: false, translation: 'chinese' },
    true,
  )
  assert.equal(translated?.scan?.source, b.id)
  assert.equal(scans, 1)
  assert.deepEqual(calls, [
    'PK\u0003\u0004extracted bilingual',
    'PK\u0003\u0004extracted chinese',
    'PK\u0003\u0004original chinese',
  ])
  assert.equal(readFileSync(path, 'utf8'), '%PDF-1.6\n原文')
  assert.equal(readFileSync(epub, 'utf8'), 'PK\u0003\u0004original')
  const db2 = new Library(join(root, 'other'))
  await mergeSnapshot(db2, await saveSnapshot(db, root))
  assert.deepEqual(db2.get(dual!.id).scan, dual?.scan)
  db2.close()
  db.close()
})
test('an aborted DeepSeek job retains a usable extracted EPUB, but never publishes a partial translation', async () => {
  const { db, req } = await fixture()
  const service = new ScanService(
    db,
    async (job) => {
      writeFileSync(job.output, 'PK\u0003\u0004extract')
      return report
    },
    () => {},
    async (job) => {
      writeFileSync(job.output, 'PK\u0003\u0004partial')
      throw Error('覆盖率低于阈值')
    },
  )
  await assert.rejects(service.start({ ...req, language: 'en', translation: 'chinese' }, true), /覆盖率/)
  assert.equal(db.list().length, 2)
  assert.equal(db.list().filter((b) => b.scan?.translation).length, 0)
  db.close()
})
test('Dock progress follows local stages, avoids false translation percentages and always clears', async () => {
  const { db, req } = await fixture()
  const bars: number[] = []
  const service = new ScanService(
    db,
    async (job) => {
      job.progress({ phase: 'vision', done: 1, total: 2 })
      job.progress({ phase: 'deepseek', done: 0, total: 1 })
      throw Error('intentional')
    },
    () => {},
    undefined,
    (n) => bars.push(n),
  )
  await assert.rejects(service.start(req), /intentional/)
  assert.equal(bars[0], 0)
  assert.ok(bars[1] > 0 && bars[1] < 1)
  assert.equal(bars[2], 2)
  assert.equal(bars.at(-1), -1)
  db.close()
})

test('only an explicitly picked reflow linked to this PDF is attached, with progress and notes preserved', async () => {
  const { db, book, req, root } = await fixture()
  try {
    db.change(book.id, { count: 2 })
    db.saveJournal(book.id, { body: '一篇长文' })
    const f = join(root, '复校.epub')
    const good = { ...req, ...report, profile: 'proof' }
    async function write(edition: unknown) {
      const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
      await zip.add('META-INF/container.xml', new TextReader('<rootfile full-path="EPUB/package.opf"/>'))
      await zip.add(
        'EPUB/package.opf',
        new TextReader('<package><spine><itemref idref="a"/></spine></package>'),
      )
      await zip.add('META-INF/yebian.json', new TextReader(JSON.stringify({ schema: 1, edition })))
      writeFileSync(f, await zip.close())
    }
    for (const bad of [
      { source: 'b'.repeat(64) },
      { pages: 3 },
      { custom: '汉字' },
      { translation: 'bilingual' },
      { review: [99] },
    ]) {
      await write({ ...good, ...bad })
      await assert.rejects(attachEdition(db, book.id, f))
      assert.equal(db.list().length, 1)
    }
    await write(good)
    const restored = await attachEdition(db, book.id, f)
    assert.deepEqual(restored.scan, good)
    assert.equal((await attachEdition(db, book.id, f)).id, restored.id)
    assert.equal(db.journal(restored.id).body, '一篇长文')
    assert.deepEqual(db.get(book.id).point, book.point)
    assert.equal(db.list().length, 2)
    await write({ ...good, profile: 'smart' })
    const separate = await db.ingest(f)
    db.saveJournal(separate.id, { body: '独立的笔记' })
    await assert.rejects(attachEdition(db, book.id, f), /笔记/)
    assert.equal(db.journal(separate.id).body, '独立的笔记')
    assert.equal(db.journal(book.id).body, '一篇长文')
  } finally {
    db.close()
  }
})

test('interrupted worker can resume directly from its durable job directory, even before cleanup', async () => {
  const { db, req } = await fixture()
  const { mkdirSync } = await import('node:fs')
  for (const profile of ['smart', 'proof', 'detailed']) {
    const options = { ...req, profile }
    const jobRunner: ScanWorker = async (job) => {
      const dir = join(job.dir, 'work')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'partial'), 'ocr')
      const restarted = new ScanService(db, jobRunner, () => {})
      assert.ok(await restarted.resumable(options), 'missing checkpoint in ' + profile)
      assert.equal(await restarted.resumable({ ...options, paired: true }), false)
      throw Error('测试中断')
    }
    const task = new ScanService(db, jobRunner, () => {})
    await assert.rejects(task.start(options), /测试中断/)
    assert.equal(await task.resumable(options), true)
    const clean = new ScanService(
      db,
      async (job) => {
        assert.equal(readFileSync(join(job.dir, 'work', 'partial'), 'utf8'), 'ocr')
        writeFileSync(job.output, 'PK\u0003\u0004' + profile)
        return report
      },
      () => {},
    )
    assert.ok(await clean.start(options))
    assert.equal(await task.resumable(options), false)
  }
  db.close()
})
test('resuming a conversion drops incomplete worker inputs but refuses linked cache folders', async () => {
  const { db, req, root } = await fixture()
  const { mkdirSync, renameSync, utimesSync } = await import('node:fs')
  let dir = ''
  const options = { ...req, profile: 'proof' }
  const task = new ScanService(
    db,
    async (job) => {
      dir = job.dir
      mkdirSync(join(dir, 'work'), { recursive: true })
      writeFileSync(join(dir, 'work', 'partial'), 'data')
      throw Error('暂停')
    },
    () => {},
  )
  await assert.rejects(task.start(options), /暂停/)
  assert.ok(existsSync(dir))
  writeFileSync(join(dir, 'source.pdf'), 'incomplete')
  writeFileSync(join(dir, 'reading.epub'), 'incomplete')
  const recover = new ScanService(
    db,
    async (job) => {
      assert.equal(readFileSync(job.input, 'utf8'), '%PDF-1.6\n原文')
      assert.ok(!existsSync(job.output))
      assert.ok(existsSync(join(job.dir, 'work', 'partial')))
      throw Error('完成检查')
    },
    () => {},
  )
  await assert.rejects(recover.start(options), /完成检查/)
  const outside = join(root, 'external')
  renameSync(dir, outside)
  symlinkSync(outside, dir)
  assert.equal(await task.resumable(options), false)
  await assert.rejects(task.start(options), /目录/)
  assert.equal(readFileSync(join(outside, 'work', 'partial'), 'utf8'), 'data')
  unlinkSync(dir)
  renameSync(outside, dir)
  utimesSync(dir, 0, 0)
  assert.equal(await task.resumable(options), false)
  db.close()
})
