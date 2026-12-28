import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import {
  conceptsOf,
  firstQuestion,
  isKnown,
  opened,
  reason,
  type ConceptMap,
  type ConceptStep,
} from '../src/core/concepts'
import { learningUrl, newSpace } from '../src/core/learning'
import { learningRecord } from '../src/main/learning-record'
import { ConceptBook } from '../src/main/concepts'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())
const step = (id: string, more: Partial<ConceptStep> = {}): ConceptStep => ({
  id,
  label: id,
  status: 'mapped',
  summary: id + '的简介',
  unlocks: 0,
  studied: null,
  missing: [],
  left: 0,
  talks: [],
  ...more,
})
const map = (ready: ConceptStep[], waiting: ConceptStep[] = [], done: ConceptStep[] = []): ConceptMap => ({
  incomplete: false,
  goals: [{ goal: '看懂英国政治', ready, waiting, done }],
})

test('each option says why it is offered or what is still missing', () => {
  assert.equal(reason(step('甲', { unlocks: 10 })), '学完能解锁 10 个')
  assert.equal(reason(step('甲')), '前置都会了')
  assert.equal(reason(step('甲', { status: 'learning', unlocks: 2 })), '学过，还没说会了')
  assert.equal(reason(step('甲', { missing: ['乙', '丙'] })), '先学 乙、丙')
  assert.equal(reason(step('甲', { left: 15 })), '下面还有 15 个没学完')
  assert.equal(reason(step('甲', { status: 'learned' })), '会了')
  assert.equal(reason(step('甲', { status: 'known' })), '会了')
})
test('the first question introduces a new concept and reviews one already studied', () => {
  const fresh = firstQuestion(step('代议民主'), '看懂英国政治')
  assert.match(fresh, /「代议民主」/)
  assert.match(fresh, /「看懂英国政治」/)
  assert.doesNotMatch(fresh, /我学过/)
  assert.match(firstQuestion(step('不成文法', { status: 'learning' }), '看懂英国政治'), /我学过「不成文法」/)
})
test('a topic is linked by its own mark or by a conversation recorded in the map', () => {
  const s = newSpace('不成文法是什么')
  const url = learningUrl(s.id, s.nodes[0].id)
  const recorded = map(
    [step('代议民主')],
    [step('不成文法', { talks: [url] })],
    [step('上议院', { status: 'learned' })],
  )
  const names = (m: ConceptMap | undefined, concept?: string) =>
    conceptsOf(m, s.id, { ...s.nodes[0], concept }).map((x) => x.id)
  assert.deepEqual(names(recorded), ['不成文法'])
  assert.deepEqual(names(recorded, '上议院'), ['不成文法', '上议院'])
  assert.deepEqual(names(undefined, '上议院'), [])
  assert.deepEqual(names(map([]), '不在目标里'), [])
  assert.deepEqual(names({ incomplete: false, goals: [...recorded.goals, ...recorded.goals] }), ['不成文法'])
  assert.equal(isKnown(step('甲', { status: 'learned' })), true)
  assert.equal(isKnown(step('甲', { status: 'learning' })), false)
})
test('what a finished concept opened up is the difference between two maps', () => {
  const before = map([step('代议民主')], [step('议会主权', { missing: ['代议民主'] }), step('脱欧')])
  const after = map([step('议会主权')], [step('脱欧')], [step('代议民主', { status: 'learned' })])
  assert.deepEqual(opened(before, after), ['议会主权'])
  assert.deepEqual(opened(undefined, after), [])
})
test('a concept mark is saved with its topic, and older topics stay valid without one', () => {
  const s = newSpace('甲')
  assert.equal('concept' in learningRecord.parse(s).nodes[0], false)
  s.nodes[0].concept = '代议民主'
  assert.equal(learningRecord.parse(s).nodes[0].concept, '代议民主')
  s.nodes[0].concept = 'x'.repeat(201)
  assert.throws(() => learningRecord.parse(s))
})

// A stand-in for ~/bin/kmap: it records its arguments and prints a fixed answer.
function tool(out: string, code = 0, err = '') {
  const dir = fixtures.make('yb-kmap-')
  const file = join(dir, 'kmap.cjs')
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(__dirname + '/args', process.argv.slice(2).map((a) => a + '\\n').join(''))
if (process.argv[2] === 'learned') {
  console.error(${JSON.stringify(err)})
  process.exit(${code})
}
process.stdout.write(${JSON.stringify(out)})
`,
  )
  chmodSync(file, 0o700)
  return { file, args: () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n') }
}
const answer = JSON.stringify({ incomplete: false, results: map([step('代议民主')]).goals })
const talk = learningUrl('0d722026-96ee-4af4-a828-abb67802b66d', 'db616f3b-1957-4562-8b0a-e72e2c439549')

test('the map is read through the installed command, tolerating fields added later', async () => {
  const { file, args } = tool(answer.replace('"id"', '"later":1,"id"'))
  assert.deepEqual(await new ConceptBook(file).map(), map([step('代议民主')]))
  assert.deepEqual(args(), ['query', 'next', '--json'])
})
test('a missing, failing or garbled map is simply absent', async () => {
  assert.equal(await new ConceptBook(undefined).map(), null)
  assert.equal(await new ConceptBook('/nope/kmap').map(), null)
  assert.equal(await new ConceptBook(tool('not json').file).map(), null)
  assert.equal(await new ConceptBook(tool('{"results":[{"goal":1}]}').file).map(), null)
})
test('marking a concept passes names literally and returns the updated map', async () => {
  const { file, args } = tool(answer)
  const name = `-甲 "乙" 'c' $HOME * ; #`
  assert.deepEqual(await new ConceptBook(file).learned(name, talk), map([step('代议民主')]))
  assert.deepEqual(args(), ['learned', '--talk=' + talk, '--', name, 'query', 'next', '--json'])
})
test('a refused mark explains itself, and a foreign link or empty name never reaches the command', async () => {
  const refused = tool(answer, 1, 'kmap: 「甲」还是占位，先补全简介再标（什么都没写）')
  await assert.rejects(new ConceptBook(refused.file).learned('甲', talk), /「甲」还是占位/)
  const { file, args } = tool(answer)
  const book = new ConceptBook(file)
  await assert.rejects(book.learned('甲', 'https://example.com/'))
  await assert.rejects(book.learned('', talk))
  await assert.rejects(book.learned('x'.repeat(201), talk))
  assert.throws(args)
  await assert.rejects(new ConceptBook(undefined).learned('甲', talk), /知识地图/)
})
