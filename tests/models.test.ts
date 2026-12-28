import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogFrom, effortOptions, chooseModel, requestDefaults, displayModel } from '../src/core/models'
import { defaultAgent } from '../src/core/types'

test('local model metadata exposes only listed, safe identifiers and supported levels, never other cache fields', () => {
  const list = catalogFrom('codex', {
    identity: 'private',
    models: [
      {
        slug: 'gpt-luna',
        display_name: 'GPT Luna',
        visibility: 'list',
        instructions: 'private',
        supported_reasoning_levels: [
          { effort: 'low' },
          { effort: 'high' },
          { effort: 'high' },
          { effort: '--tools' },
        ],
      },
      { slug: 'internal', visibility: 'hide' },
      { slug: '--wrong', visibility: 'list' },
      { slug: 'a b', visibility: 'list' },
      { slug: 'gpt-luna', visibility: 'list' },
      null,
    ],
  })
  assert.deepEqual(list, [{ id: 'gpt-luna', label: 'GPT Luna', levels: ['low', 'high'] }])
  assert.deepEqual(catalogFrom('codex', {}), [])
  const other = catalogFrom('claude', {
    models: [
      {
        value: 'opus',
        displayName: 'Opus',
        description: 'Opus 5.5 · model · $4/M',
        supportsEffort: true,
        supportedEffortLevels: ['max', 'medium', 'low', 'ultra'],
      },
      { value: 'haiku', displayName: 'Haiku', supportsEffort: false },
    ],
  })
  assert.deepEqual(other, [
    { id: 'opus', label: 'Opus 5.5', levels: ['low', 'medium', 'max'] },
    { id: 'haiku', label: 'Haiku', levels: [] },
  ])
  assert.deepEqual(effortOptions('claude', 'haiku', other), ['auto'])
  assert.deepEqual(effortOptions('claude', '', other), ['auto', 'low', 'medium', 'max'])
  assert.equal(displayModel('claude', '', other), 'Opus 5.5')
  assert.deepEqual(effortOptions('codex', 'gpt-luna', list), ['auto', 'low', 'high'])
})
test('switching from a model with ultra to another subset restores each model preference and supports custom IDs', () => {
  const models = catalogFrom('codex', {
    models: [
      {
        slug: 'full',
        visibility: 'list',
        supported_reasoning_levels: [{ effort: 'ultra' }, { effort: 'medium' }],
      },
      {
        slug: 'small',
        visibility: 'list',
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }],
      },
    ],
  })
  const c = chooseModel({ ...defaultAgent, model: 'full', effort: 'ultra' }, 'small', models)
  assert.equal(c.effort, 'medium')
  const d = chooseModel({ ...c, effort: 'low' }, 'full', models)
  assert.equal(d.effort, 'ultra')
  assert.equal(chooseModel(d, 'small', models).effort, 'low')
  assert.equal(chooseModel(d, 'custom-id', models).model, 'custom-id')
  assert.deepEqual(requestDefaults(defaultAgent, 'codex'), { model: '', effort: 'medium' })
  assert.deepEqual(requestDefaults(defaultAgent, 'claude'), { model: '', effort: 'max' })
})
