import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insertQuestion, saveQuestion, builtInQuestions } from '../src/core/prompts'
test('personal question forms contain reusable text only, never context or provider from the old book', () => {
  const source = {
    id: 'a',
    title: '  反证  ',
    body: '  哪个词是反证？ ',
    book: '私人藏书',
    refs: [{ text: '原句' }],
  }
  const collection = saveQuestion([], source)
  assert.deepEqual(collection, [{ id: 'a', title: '反证', body: '哪个词是反证？' }])
  const updated = saveQuestion(collection, { ...source, body: '有反例吗？' })
  assert.equal(updated.length, 1)
  assert.equal(updated[0].body, '有反例吗？')
  assert.throws(() => saveQuestion(updated, { ...source, id: 'two' }), /名称/)
  assert.throws(() => saveQuestion([], { ...source, body: ' ' }), /内容/)
  assert.throws(() => saveQuestion([], { ...source, title: builtInQuestions[0].title }), /名称/)
})
test('adding a reusable question preserves a draft and refuses a silent truncation', () => {
  assert.equal(insertQuestion('你怎么想？', '原提问'), '你怎么想？\n\n原提问')
  assert.equal(insertQuestion('你怎么想？', '你怎么想？'), '你怎么想？')
  assert.equal(insertQuestion('你怎么想？', ''), '你怎么想？')
  assert.throws(() => insertQuestion('你怎么想？', '长'.repeat(6000)), /6,000/)
})
