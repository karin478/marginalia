import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  unlinkSync,
  mkdtempDisposableSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'

test('desktop fixture cleanup is per run, idempotent and follows no links into neighbouring folders', () => {
  const keep = mkdtempDisposableSync(join(tmpdir(), 'reader-neighbour-'))
  const files = new FixtureFolders()
  const path = files.make('reader-a-')
  const other = files.make('reader-b-')
  try {
    writeFileSync(join(path, 'example'), 'remove')
    writeFileSync(join(keep.path, 'example'), 'keep')
    symlinkSync(keep.path, join(other, 'link'))
    files.clean()
    files.clean()
    assert.equal(existsSync(path), false)
    assert.equal(existsSync(other), false)
    assert.equal(readFileSync(join(keep.path, 'example'), 'utf8'), 'keep')
    assert.throws(() => files.make('../arbitrary/'))
  } finally {
    keep.remove()
  }
})
test('an unrelated replacement at a test path is left intact', () => {
  const keep = mkdtempDisposableSync(join(tmpdir(), 'reader-swap-'))
  const set = new FixtureFolders()
  const path = set.make('reader-replaced-')
  try {
    renameSync(path, join(keep.path, 'moved'))
    symlinkSync(keep.path, path)
    try {
      set.clean()
      assert.ok(existsSync(path) && existsSync(join(keep.path, 'moved')))
    } finally {
      if (existsSync(path)) unlinkSync(path)
    }
  } finally {
    keep.remove()
  }
})
