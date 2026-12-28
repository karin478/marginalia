import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  mkdtempDisposableSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as release from '../tools/release.mjs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const list = (dir) => readdirSync(dir, { recursive: true }).sort()

test('local installation verifies the accepted binary without rebuilding it', () => {
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(pkg.scripts['install:local'], 'node tests/package.test.mjs && node tools/install.mjs')
})

test('the release fingerprint changes with source bytes, asset names and build files, not paths or cache files', async (t) => {
  const { releaseDigest } = await import('../tools/release.mjs')
  const fixture = mkdtempDisposableSync(join(tmpdir(), 'release-test-'))
  t.after(() => fixture.remove())
  const make = (name) => {
    const root = join(fixture.path, name)
    for (const dir of ['src', 'tools', 'assets']) mkdirSync(join(root, dir), { recursive: true })
    for (const file of [
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'src/app.ts',
      'assets/a.webp',
      'tools/build.mjs',
    ])
      writeFileSync(join(root, file), 'A')
    return root
  }
  const root = make('a')
  const initial = releaseDigest(root)
  assert.equal(initial, releaseDigest(make('b')))
  mkdirSync(join(root, 'tools/__pycache__'))
  writeFileSync(join(root, 'tools/__pycache__/cached.pyc'), 'other')
  writeFileSync(join(root, 'src/.DS_Store'), 'other')
  assert.equal(releaseDigest(root), initial)
  for (const file of ['src/app.ts', 'tools/build.mjs', 'package-lock.json', 'tsconfig.json']) {
    writeFileSync(join(root, file), 'B')
    assert.notEqual(releaseDigest(root), initial)
    writeFileSync(join(root, file), 'A')
  }
  renameSync(join(root, 'assets/a.webp'), join(root, 'assets/b.webp'))
  assert.notEqual(releaseDigest(root), initial)
})

test('PDF and board resources have exactly the installed dependency contents, including previously existing files', () => {
  const pdf = 'node_modules/pdfjs-dist'
  const pairs = ['cmaps', 'standard_fonts', 'iccs', 'wasm'].map((name) => [
    join(pdf, name),
    join('dist', name),
  ])
  pairs.push(['node_modules/@excalidraw/excalidraw/dist/prod/fonts', 'dist/fonts'])
  for (const [source, dest] of pairs) {
    const files = list(source)
    assert.deepEqual(list(dest), files, dest)
    for (const f of files) {
      const file = join(source, f)
      if (statSync(file).isFile()) assert.ok(readFileSync(file).equals(readFileSync(join(dest, f))), file)
    }
  }
  assert.ok(readFileSync('assets/folio.webp').equals(readFileSync('dist/folio.webp')))
  const layer = readFileSync('dist/text-layer.css', 'utf8')
  assert.match(layer, /^\.textLayer\s*\{/m)
  assert.doesNotMatch(layer, /^\.textLayerImages\s*\{/m)
  assert.equal(layer, release.pdfTextLayer(readFileSync(join(pdf, 'web/pdf_viewer.css'), 'utf8')))
})

test('the scanner and speech resources are exact allowlists without obsolete helpers or cache files', () => {
  assert.deepEqual(
    list('dist/scan'),
    [
      'source.py',
      'flow.py',
      'proof.py',
      'regions.py',
      'convert.py',
      'translate.py',
      'review.py',
      'compose.py',
      'epub.py',
      'reader.css',
      'chinese.py',
      ...(process.platform === 'darwin' ? ['vision'] : []),
    ].sort(),
  )
  assert.deepEqual(
    list('dist/tts'),
    [
      'speech.py',
      'voices',
      'voices/qwen06-Serena.mp3',
      'voices/qwen06-Uncle_Fu.mp3',
      'voices/qwen17-Serena.mp3',
      'voices/qwen17-Uncle_Fu.mp3',
    ].sort(),
  )
})

function buildFixture(t) {
  const fixture = mkdtempDisposableSync(join(tmpdir(), 'build-test-'))
  t.after(() => fixture.remove())
  const path = (...parts) => join(fixture.path, ...parts)
  const write = (name, value) => {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), typeof value === 'string' ? value : JSON.stringify(value))
  }
  return { root: fixture.path, path, write }
}

test('build safeguards verify every installed direct dependency against the project lockfile', () => {
  assert.deepEqual(release.checkDependencies(), pkg)
})

test('build safeguards refuse missing or stale direct production and build dependencies, including scoped packages', (t) => {
  const { root, path, write } = buildFixture(t)
  const app = {
    version: '1.2.3',
    dependencies: { 'pdfjs-dist': '2.0.0' },
    devDependencies: { '@example/builder': '3.0.0' },
  }
  const pdf = { name: 'pdfjs-dist', version: '2.0.0' }
  const tool = { name: '@example/builder', version: '3.0.0' }
  const pin = {
    version: app.version,
    packages: { '': app, 'node_modules/pdfjs-dist': pdf, 'node_modules/@example/builder': tool },
  }
  write('package.json', app)
  write('package-lock.json', pin)
  write('node_modules/pdfjs-dist/package.json', { ...pdf, version: '1.0.0' })
  write('node_modules/@example/builder/package.json', tool)
  const check = () => release.checkDependencies(root)
  assert.throws(check, /pdfjs-dist.*2\.0\.0.*1\.0\.0/)
  write('node_modules/pdfjs-dist/package.json', pdf)
  assert.deepEqual(check(), app)
  write('node_modules/@example/builder/package.json', { ...tool, version: '2.9.9' })
  assert.throws(check, /@example\/builder.*3\.0\.0.*2\.9\.9/)
  renameSync(path('node_modules/@example/builder/package.json'), path('old.json'))
  assert.throws(check, /@example\/builder/)
  write('node_modules/@example/builder/package.json', tool)
  write('package-lock.json', { ...pin, packages: { ...pin.packages, 'node_modules/pdfjs-dist': undefined } })
  assert.throws(check, /pdfjs-dist/)
  write('package-lock.json', {
    ...pin,
    packages: { ...pin.packages, 'node_modules/pdfjs-dist': { version: '1.5.0' } },
  })
  assert.throws(check, /pdfjs-dist/)
  write('package-lock.json', pin)
  write('package.json', { ...app, dependencies: { 'pdfjs-dist': '3.0.0' } })
  assert.throws(check, /pdfjs-dist/)
  write('package.json', { ...app, devDependencies: {} })
  assert.throws(check, /@example\/builder/)
  write('package.json', { ...app, version: '2.0.0' })
  assert.throws(check, /版本/)
})

test('build safeguards replace stale wasm, incomplete fonts and obsolete helper scripts without mixing old and new files', (t) => {
  const { root, path, write } = buildFixture(t)
  for (const name of ['wasm', 'fonts', 'scan', 'tts']) {
    const asset = {
      wasm: 'openjpeg.wasm',
      fonts: 'Face/Regular.woff2',
      scan: 'convert.py',
      tts: 'voices/voice.mp3',
    }[name]
    write(join('src', name, asset), 'new bytes')
    if (name === 'fonts') write('src/fonts/Face/Bold.woff2', 'missing in the old tree')
    write(join('dist', name, asset), 'old bytes')
    write(join('dist', name, 'obsolete.py'), 'old script')
    release.refreshAssets(path('dist', name), (next) => cpSync(path('src', name), next, { recursive: true }))
    assert.deepEqual(list(path('dist', name)), list(path('src', name)))
    assert.equal(readFileSync(path('dist', name, asset), 'utf8'), 'new bytes')
  }
  assert.deepEqual(readdirSync(path('dist')).sort(), ['fonts', 'scan', 'tts', 'wasm'])
  assert.deepEqual(readdirSync(root).sort(), ['dist', 'src'])
})

test('build safeguards keep the previous asset tree after a failed copy or a failed publish', (t) => {
  const { path, write } = buildFixture(t)
  write('dist/fonts/Face/font.woff2', 'stable')
  for (const fail of ['copy', 'publish']) {
    assert.throws(
      () =>
        release.refreshAssets(path('dist/fonts'), (next) => {
          writeFileSync(join(next, 'partial'), 'partial')
          if (fail === 'copy') throw Error('interrupted copy')
          renameSync(next, join(dirname(next), 'moved'))
        }),
      fail === 'copy' ? /interrupted copy/ : /ENOENT/,
    )
    assert.equal(readFileSync(path('dist/fonts/Face/font.woff2'), 'utf8'), 'stable')
    assert.deepEqual(list(path('dist')), ['fonts', 'fonts/Face', 'fonts/Face/font.woff2'])
  }
})

test('build safeguards extract the PDF text layer with its notice and reject missing, commented or reversed selectors', (t) => {
  const { path, write } = buildFixture(t)
  const header = '/* PDF.js notice */'
  const start = '.textLayer {\n  position: absolute;\n  span { transform: none; }\n}'
  const end = '.textLayerImages {\n  display: block;\n}'
  const read = (body) => {
    write('pdf_viewer.css', header + '\n:root { color: red }\n' + body)
    return release.pdfTextLayer(readFileSync(path('pdf_viewer.css'), 'utf8'))
  }
  const layer = read(start + '\n' + end + '\n.textLayer { unrelated: 1; }')
  assert.equal(layer.trim(), header + '\n' + start)
  for (const body of [
    start,
    end,
    end + '\n' + start,
    '.textLayer { /* no rules */ }\n' + end,
    '.textLayer { position: absolute;\n' + end,
    '/*\n' + start + '\n*/\n' + end,
    start + '\n/*\n' + end + '\n*/',
  ])
    assert.throws(() => read(body), /PDF.*textLayer/)
  const installed = release.pdfTextLayer(readFileSync('node_modules/pdfjs-dist/web/pdf_viewer.css', 'utf8'))
  assert.match(installed, /^\.textLayer\s*\{/m)
  assert.doesNotMatch(installed, /^\.textLayerImages\s*\{/m)
})

test('build safeguards remove only the staging directory created for the current package, including after failure', async (t) => {
  const { root, path, write } = buildFixture(t)
  write('stage-existing/archive', 'other run')
  const result = await release.withPackageStage(root, async (stage) => {
    assert.equal(dirname(stage), root)
    writeFileSync(join(stage, 'chunk'), 'temp')
    await Promise.resolve()
    return readFileSync(join(stage, 'chunk'), 'utf8')
  })
  assert.equal(result, 'temp')
  await assert.rejects(
    release.withPackageStage(root, async (stage) => {
      writeFileSync(join(stage, 'chunk'), 'partial')
      throw Error('packaging failed')
    }),
    /packaging failed/,
  )
  assert.deepEqual(readdirSync(root), ['stage-existing'])
  assert.equal(readFileSync(path('stage-existing/archive'), 'utf8'), 'other run')
  const replaced = await release.withPackageStage(root, async (stage) => {
    renameSync(stage, path('moved'))
    mkdirSync(stage)
    writeFileSync(join(stage, 'another-run'), 'other')
    return stage
  })
  assert.ok(existsSync(join(replaced, 'another-run')))
})

test('release safeguards verify installed, hoisted and nested bundle inputs at their actual paths', (t) => {
  const { root, path, write } = buildFixture(t)
  const app = { version: '1.0.0', dependencies: { parent: '1.0.0' } }
  const packages = {
    '': app,
    'node_modules/parent': { version: '1.0.0' },
    'node_modules/@scope/util': { version: '2.0.0' },
    'node_modules/parent/node_modules/@scope/util': { version: '3.0.0' },
    'node_modules/unused-optional': { version: '9.0.0', optional: true },
  }
  write('package.json', app)
  write('package-lock.json', { version: app.version, packages })
  const install = (dir, version) =>
    write(dir + '/package.json', { name: dir.split('node_modules/').at(-1), version })
  const hoisted = 'node_modules/@scope/util',
    nested = 'node_modules/parent/node_modules/@scope/util'
  install('node_modules/parent', '1.0.0')
  install(hoisted, '2.0.0')
  install(nested, '3.0.0')
  const main = { inputs: { 'src/main.ts': {}, [hoisted + '/index.js']: {} } }
  const ui = { inputs: { 'src/renderer.tsx': {}, [path(nested, 'dist', 'sub.js')]: {} } }
  const check = () => release.checkDependencies(root, [main, ui])
  assert.deepEqual(check(), app)
  install(nested, '2.0.0')
  assert.throws(check, /parent.*@scope\/util.*3\.0\.0.*2\.0\.0/)
  install(nested, '3.0.0')
  install(hoisted, '1.0.0')
  assert.throws(check, /@scope\/util.*2\.0\.0.*1\.0\.0/)
  install(hoisted, '2.0.0')
  install('node_modules/extra', '1.0.0')
  ui.inputs['node_modules/extra/index.js'] = {}
  assert.throws(check, /extra/)
})

test('release safeguards accept installed indirect dependencies, including a symlinked node_modules tree', () => {
  const inputs = {}
  for (const name of Object.keys(lock.packages)) {
    if (name && existsSync(join(name, 'package.json'))) {
      inputs[join(name, 'index.js')] = {}
      inputs[join(realpathSync(name), 'index.js')] = {}
    }
  }
  assert.ok(Object.keys(inputs).length > Object.keys(pkg.dependencies).length)
  assert.deepEqual(release.checkDependencies(process.cwd(), [{ inputs }]), pkg)
})

test('release safeguards require an explicit runtime allowlist for new local Python modules', (t) => {
  const { root, write, path } = buildFixture(t)
  for (const [name, files] of Object.entries(release.runtimeFiles)) {
    for (const file of files) write(join('tools', name, file), '# example')
  }
  write('tools/scan/__pycache__/example.pyc', 'cache')
  release.checkRuntimeFiles(root)
  write('tools/scan/extra.py', 'print("unused")')
  assert.throws(() => release.checkRuntimeFiles(root), /scan.*extra\.py/)
  renameSync(path('tools/scan/extra.py'), path('moved.py'))
  write('tools/tts/shared/helper.py', '')
  assert.throws(() => release.checkRuntimeFiles(root), /tts.*shared.*helper\.py/)
  renameSync(path('tools/tts/shared/helper.py'), path('moved2.py'))
  renameSync(path('tools/scan/source.py'), path('missing.py'))
  assert.throws(() => release.checkRuntimeFiles(root), /scan.*source\.py/)
})

test('release safeguards check source and isolated Python runtime trees without executing them', (t) => {
  const { path } = buildFixture(t)
  release.checkRuntimeFiles()
  for (const [name, files] of Object.entries(release.runtimeFiles)) {
    const source = join('tools', name)
    const modules = new Set(
      readdirSync(source)
        .filter((s) => s.endsWith('.py'))
        .map((s) => s.slice(0, -3)),
    )
    for (const file of files) cpSync(join(source, file), path('dist', name, file))
    for (const file of files.filter((f) => f.endsWith('.py'))) {
      const code = readFileSync(path('dist', name, file), 'utf8')
      for (const [, module] of code.matchAll(/^\s*(?:from|import)\s+(\w+)/gm)) {
        if (modules.has(module))
          assert.ok(existsSync(path('dist', name, module + '.py')), file + ' imports ' + module)
      }
    }
  }
})

test('release safeguards publish only after securing, signing and verifying a staged app', async (t) => {
  const { root, path, write } = buildFixture(t)
  const folder = '页边-darwin-arm64',
    app = '页边.app'
  const previous = path(folder, app, 'binary')
  write(join(folder, app, 'binary'), 'stable')
  write('stage-existing/user-file', 'unrelated')
  let failure
  const steps = []
  const run = () =>
    release.publishPackage(root, {
      assemble: async (input, output) => {
        assert.notEqual(input, output)
        assert.notEqual(output, root)
        const dir = join(output, folder)
        mkdirSync(join(dir, app), { recursive: true })
        writeFileSync(join(dir, app, 'binary'), 'new')
        writeFileSync(join(dir, 'LICENSE'), 'notice')
        return [dir]
      },
      ...Object.fromEntries(
        ['secure', 'sign', 'verify'].map((step) => [
          step,
          async (bundle) => {
            steps.push(step)
            assert.equal(readFileSync(previous, 'utf8'), 'stable')
            assert.equal(readFileSync(join(bundle, 'binary'), 'utf8'), 'new')
            if (step === failure) throw Error('failed ' + step)
          },
        ]),
      ),
    })
  for (failure of ['secure', 'sign', 'verify']) {
    await assert.rejects(run(), new RegExp('failed ' + failure))
    assert.equal(readFileSync(previous, 'utf8'), 'stable')
    assert.deepEqual(readdirSync(root).sort(), ['stage-existing', folder])
  }
  failure = undefined
  steps.length = 0
  assert.equal(await run(), path(folder, app))
  assert.deepEqual(steps, ['secure', 'sign', 'verify'])
  assert.equal(readFileSync(previous, 'utf8'), 'new')
  assert.equal(readFileSync(path(folder, 'LICENSE'), 'utf8'), 'notice')
  assert.equal(readFileSync(path('stage-existing/user-file'), 'utf8'), 'unrelated')
  assert.deepEqual(readdirSync(root).sort(), ['stage-existing', folder])
})

test('release safeguards reject missing or ineffective security fuses', () => {
  const required = { 0: false, 2: false, 3: false, 4: true, 5: true, 7: false }
  const good = Buffer.from('00001100')
  release.verifyFuses(good, required)
  for (const key of Object.keys(required)) {
    const wrong = Buffer.from(good)
    wrong[key] = good[key] === 48 ? 49 : 48
    assert.throws(() => release.verifyFuses(wrong, required), /开关/)
  }
  assert.throws(() => release.verifyFuses(good.subarray(0, 7), required), /开关/)
})

test('release safeguards refuse an unexpected packager destination or a substituted candidate after verification', async (t) => {
  const { root, path, write } = buildFixture(t)
  const name = '页边-darwin-arm64',
    app = '页边.app'
  const previous = path(name, app, 'binary')
  write(join(name, app, 'binary'), 'stable')
  for (const issue of ['outside', 'replaced', 'missing']) {
    await assert.rejects(
      release.publishPackage(root, {
        assemble: async (_input, output) => {
          if (issue === 'outside') return [path(name)]
          const dir = join(output, name)
          mkdirSync(join(dir, app), { recursive: true })
          writeFileSync(join(dir, app, 'binary'), 'candidate')
          return [dir]
        },
        secure: async () => {},
        sign: async () => {},
        verify: async (bundle) => {
          assert.equal(readFileSync(join(bundle, 'binary'), 'utf8'), 'candidate')
          renameSync(bundle, join(dirname(bundle), 'checked'))
          if (issue === 'replaced') mkdirSync(bundle)
        },
      }),
      /打包|验签/,
    )
    assert.equal(readFileSync(previous, 'utf8'), 'stable')
    assert.deepEqual(readdirSync(root), [name])
  }
})
