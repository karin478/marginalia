import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { GuideBatchCache } from '../src/main/guide-batch-cache'
import type { GuideChoice } from '../src/core/guide'
import { FixtureFolders } from './fixture-folders'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
const choice = { provider: 'codex', model: 'model-fixture', effort: 'high' } as const
const selected = ['chosen-first', 'chosen-last']
const prompt = '书名·合成试读本\n原文及不应保留的私人指令\n' + '段落'.repeat(30000)
const accepted = { summary: '通过审校的结果', topics: [{ title: '海浪', rounds: ['一'] }] }

function open(path = ':memory:') {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS guides (book TEXT PRIMARY KEY, data TEXT);
  `)
  db.prepare('INSERT OR IGNORE INTO books(id) VALUES (?), (?)').run(first, second)
  return db
}
const cache = (db: DatabaseSync, book = first, model: GuideChoice = choice, selection = selected) =>
  new GuideBatchCache(db, book, model, selection)
const rows = (db: DatabaseSync) => db.prepare('SELECT * FROM guide_batches').all()
const ignore = () => {}

test('approved batches survive reopening, but do not disclose the prompt, selection or model in the cache key', () => {
  const path = join(fixtures.make('guide-batches-'), 'test.sqlite')
  const db = open(path)
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='guide_batches'").get(), undefined)
  const checkpoint = cache(db).forChapter('analysis', 1, ignore)
  assert.equal(checkpoint.get(prompt), undefined)
  checkpoint.put(prompt, accepted)
  checkpoint.put(prompt, accepted)
  const stored = rows(db)
  assert.equal(stored.length, 1)
  assert.match(String(stored[0].digest), /^[a-f0-9]{64}$/)
  assert.doesNotMatch(
    JSON.stringify(stored),
    /合成试读本|私人指令|段落|chosen-first|chosen-last|model-fixture/,
  )
  assert.deepEqual(db.prepare('SELECT * FROM guides').all(), [])
  db.close()
  const reopened = open(path)
  let hits = 0
  const recovered = cache(reopened).forChapter('analysis', 1, () => {
    hits++
  })
  assert.deepEqual(recovered.get(prompt), accepted)
  assert.equal(hits, 0)
  recovered.hit()
  assert.equal(hits, 1)
  assert.equal(recovered.get(prompt + '!'), undefined)
  reopened.close()
})

test('book, chapter, stage, scope, model, provider and reasoning settings isolate results while concurrency does not', () => {
  const db = open()
  const c = cache(db)
  c.forChapter('writing', 0, ignore).put(prompt, accepted)
  for (const other of [
    cache(db, second),
    cache(db, first, { ...choice, model: 'other' }),
    cache(db, first, { ...choice, provider: 'claude' }),
    cache(db, first, { provider: 'deepseek', model: 'deepseek/fixture' }),
    cache(db, first, { ...choice, effort: 'low' }),
    cache(db, first, choice, ['chosen-first']),
  ])
    assert.equal(other.forChapter('writing', 0, ignore).get(prompt), undefined)
  assert.equal(c.forChapter('writing', 1, ignore).get(prompt), undefined)
  assert.equal(c.forChapter('rewrite', 0, ignore).get(prompt), undefined)
  assert.equal(c.forChapter('analysis', 0, ignore).get(prompt), undefined)
  const faster = { ...choice, concurrency: 4 }
  assert.deepEqual(cache(db, first, faster).forChapter('writing', 0, ignore).get(prompt), accepted)
  db.close()
})

test('finishing a chapter clears all its variants, retaining other chapters, the overview and separate books', () => {
  const db = open()
  const one = cache(db),
    two = cache(db, second)
  const updated = cache(db, first, { ...choice, model: 'changed' })
  one.forChapter('analysis', 0, ignore).put('chapter', accepted)
  updated.forChapter('rewrite', 0, ignore).put('retry', accepted)
  one.forChapter('writing', 1, ignore).put('other chapter', accepted)
  one.forChapter('overview', -1, ignore).put('overview', accepted)
  two.forChapter('analysis', 0, ignore).put('chapter', accepted)
  assert.equal(rows(db).length, 5)
  one.finish(0)
  one.finish(0)
  assert.equal(rows(db).length, 3)
  assert.equal(updated.forChapter('rewrite', 0, ignore).get('retry'), undefined)
  assert.deepEqual(two.forChapter('analysis', 0, ignore).get('chapter'), accepted)
  assert.deepEqual(one.forChapter('overview', -1, ignore).get('overview'), accepted)
  one.finish(-1)
  assert.equal(rows(db).length, 2)
  db.prepare('DELETE FROM books WHERE id = ?').run(first)
  assert.equal(rows(db).length, 1)
  assert.deepEqual(two.forChapter('analysis', 0, ignore).get('chapter'), accepted)
  db.close()
})

test('changed or malformed results and expired checkpoints miss without raising errors', () => {
  const db = open()
  const cp = cache(db).forChapter('writing', 1, ignore)
  cp.put(prompt, accepted)
  for (const data of ['{', '{"summary":"另一份内容"}']) {
    db.prepare('UPDATE guide_batches SET data=?').run(data)
    assert.equal(cp.get(prompt), undefined)
  }
  cp.put(prompt, accepted)
  assert.deepEqual(cp.get(prompt), accepted)
  db.exec('UPDATE guide_batches SET saved=0')
  assert.equal(cp.get(prompt), undefined)
  cache(db)
  assert.equal(rows(db).length, 0)
  db.close()
})

test('a read-only, missing or closed cache cannot interrupt chapter publication', () => {
  const db = open()
  db.exec('PRAGMA query_only=ON')
  const c = cache(db)
  const cp = c.forChapter('writing', 0, ignore)
  cp.put(prompt, accepted)
  assert.equal(cp.get(prompt), undefined)
  c.finish(0)
  db.close()
  const closed = cache(db)
  const absent = closed.forChapter('writing', 0, ignore)
  absent.put(prompt, accepted)
  assert.equal(absent.get(prompt), undefined)
  closed.finish(0)
})

test('a failed checkpoint write or cleanup leaves the caller’s chapter transaction intact', () => {
  const db = open()
  const c = cache(db)
  const cp = c.forChapter('writing', 0, ignore)
  cp.put('accepted', accepted)
  db.exec(`CREATE TRIGGER failed_write BEFORE INSERT ON guide_batches
      BEGIN SELECT RAISE(ABORT,'simulated unavailable cache'); END;
    CREATE TRIGGER failed_delete BEFORE DELETE ON guide_batches
      BEGIN SELECT RAISE(ABORT,'simulated unavailable cache'); END;
    BEGIN`)
  cp.put('unavailable', accepted)
  assert.equal(cp.get('unavailable'), undefined)
  assert.deepEqual(cp.get('accepted'), accepted)
  db.prepare('INSERT INTO guides VALUES (?,?)').run(first, 'published')
  c.finish(0)
  db.exec('COMMIT')
  assert.equal(db.prepare('SELECT data FROM guides WHERE book=?').get(first)?.data, 'published')
  db.close()
})

test('oversized and invalid values are ignored, and changing budgets evicts oldest entries by count and bytes', () => {
  const db = open()
  const cp = cache(db).forChapter('rewrite', 2, ignore)
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  for (const value of [cycle, undefined, null, { text: '字'.repeat(180000) }]) cp.put('too large', value)
  assert.equal(rows(db).length, 0)
  for (let i = 0; i < 1030; i++) cp.put('target-' + i, accepted)
  assert.equal(rows(db).length, 1024)
  assert.equal(cp.get('target-0'), undefined)
  assert.deepEqual(cp.get('target-1029'), accepted)
  const full = { text: '章'.repeat(145000) }
  for (let i = 0; i < 40; i++) cp.put('long-' + i, full)
  assert.ok(
    Number(db.prepare('SELECT SUM(octet_length(data)) AS n FROM guide_batches').get()?.n) <= 16 * 1024 * 1024,
  )
  assert.equal(cp.get('long-0'), undefined)
  assert.deepEqual(cp.get('long-39'), full)
  db.close()
})
