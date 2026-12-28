import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempDisposableSync,
  mkdirSync,
  cpSync,
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { replaceLocal } from '../tools/install.mjs'
const resources = []
afterEach(() => {
  for (const r of resources.splice(0)) r.remove()
})
function fixture() {
  const resource = mkdtempDisposableSync(join(tmpdir(), 'local-install-'))
  resources.push(resource)
  const dir = resource.path
  const source = join(dir, 'source'),
    apps = join(dir, 'Apps'),
    dest = join(apps, '页边.app'),
    backup = join(dir, 'previous')
  const create = (app, version) => {
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, 'id'), version)
  }
  const label = (app) => readFileSync(join(app, 'id'), 'utf8')
  const verify = (app) => {
    const s = label(app)
    if (!s.startsWith('ours')) throw Error('wrong app')
    return s
  }
  create(source, 'ours.current')
  mkdirSync(apps)
  const config = {
    source,
    apps,
    backup,
    verify,
    copy: (a, b) => cpSync(a, b, { recursive: true }),
    running: () => false,
  }
  return { config, label, dest, create, dir }
}
test('install updates only our app, retains rollback copy, does not touch user data', () => {
  const { config, dest, create, dir, label } = fixture()
  create(dest, 'ours.old')
  const data = join(dir, 'Library.sqlite')
  writeFileSync(data, 'keep')
  const result = replaceLocal(config)
  assert.equal(result.dest, dest)
  assert.equal(label(dest), 'ours.current')
  assert.equal(label(result.previous), 'ours.old')
  assert.equal(readFileSync(data, 'utf8'), 'keep')
})
test('an unrelated or running app, a symlink and a failed verification leave the destination intact', () => {
  const { config, dest, create, label } = fixture()
  create(dest, 'unrelated')
  assert.throws(() => replaceLocal(config))
  assert.equal(label(dest), 'unrelated')
  create(dest, 'ours.old')
  assert.throws(() => replaceLocal({ ...config, running: () => true }))
  assert.equal(label(dest), 'ours.old')
  assert.throws(() => replaceLocal({ ...config, copy: (_, to) => create(to, 'corrupt') }))
  assert.equal(label(dest), 'ours.old')
  const f = fixture()
  symlinkSync(f.config.source, f.dest)
  assert.throws(() => replaceLocal(f.config))
  assert.ok(existsSync(f.config.source))
})
test('fresh install and rollback on failed final validation', () => {
  const { config, dest, label, create } = fixture()
  replaceLocal(config)
  assert.equal(label(dest), 'ours.current')
  create(dest, 'ours.previous')
  assert.throws(() =>
    replaceLocal({
      ...config,
      verify: (x) => {
        if (x === dest && label(x) === 'ours.current') throw Error('test failure')
        return config.verify(x)
      },
    }),
  )
  assert.equal(label(dest), 'ours.previous')
})
