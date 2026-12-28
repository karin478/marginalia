import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { getCurrentFuseWire, FuseV1Options } from '@electron/fuses'
import { extractFile, listPackage } from '@electron/asar'
import { releaseDigest, runtimeFiles } from '../tools/release.mjs'
test('self-contained signed macOS bundle contains reader, sampler and native OCR, and no private library or tooling', async () => {
  const bundle = process.argv[2] || 'out/页边-darwin-arm64/页边.app'
  const info = JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', join(bundle, 'Contents/Info.plist')], {
      encoding: 'utf8',
    }),
  )
  assert.ok(
    info.CFBundleURLTypes?.some((t) => t.CFBundleURLSchemes?.includes('yebian')),
    'register yebian:// on Mac',
  )
  const resources = join(bundle, 'Contents/Resources')
  const binary = join(bundle, 'Contents/MacOS/页边')
  for (const f of [
    binary,
    join(resources, 'vision'),
    join(resources, 'tts', 'speech.py'),
    join(resources, 'book-clone'),
    join(resources, 'scan', 'vision'),
    join(resources, 'scan', 'convert.py'),
    join(resources, 'scan', 'translate.py'),
    join(resources, 'scan', 'chinese.py'),
    join(resources, 'scan', 'epub.py'),
    join(resources, 'scan', 'flow.py'),
    join(resources, 'scan', 'proof.py'),
    join(resources, 'search-worker.cjs'),
    join(resources, 'edition-worker.cjs'),
    join(resources, 'pdf-pages-worker.cjs'),
    join(resources, 'scan', 'reader.css'),
    join(resources, 'app.asar'),
    join(resources, 'electron.icns'),
  ])
    assert.ok(existsSync(f), f)
  for (const model of ['qwen06', 'qwen17'])
    for (const voice of ['Serena', 'Uncle_Fu']) {
      assert.ok(
        existsSync(join(resources, 'tts', 'voices', model + '-' + voice + '.mp3')),
        model + ' ' + voice,
      )
    }
  const archive = join(resources, 'app.asar')
  const files = listPackage(archive)
  const manifestVersion = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(info.CFBundleShortVersionString, manifestVersion, '安装包版本与源码不符，请重新打包')
  assert.equal(lock.version, manifestVersion)
  assert.equal(lock.packages[''].version, manifestVersion)
  assert.equal(info.CFBundleIdentifier, 'app.marginalia.desktop')
  assert.equal(info.CFBundleExecutable, '页边')
  assert.equal(existsSync(join(resources, 'scan', 'route.py')), false)
  for (const f of [
    '/dist/main.cjs',
    '/dist/samples/tide.epub',
    '/dist/pdf.worker.mjs',
    '/dist/index.html',
    '/dist/folio.webp',
    '/dist/board.css',
    '/dist/diagram-worker.js',
    '/dist/fonts/Assistant/Assistant-Regular.woff2',
    '/dist/ThirdParty.txt',
  ])
    assert.ok(files.includes(f), f)
  const read = (name) => extractFile(archive, name).toString('utf8')
  assert.ok(
    extractFile(archive, 'dist/folio.webp').equals(
      readFileSync(new URL('../assets/folio.webp', import.meta.url)),
    ),
  )
  assert.ok(!/^\/\/ src\/main\//m.test(read('dist/main.cjs')), '正式包不应包含开发构建的模块标识')
  for (const [dir, names] of Object.entries(runtimeFiles)) {
    const actual = readdirSync(join(resources, dir), { recursive: true }).sort()
    assert.deepEqual(actual, [...names, dir === 'scan' ? 'vision' : 'voices'].sort())
  }
  const manifest = JSON.parse(read('dist/chunks.json'))
  const { version, sourceDigest } = JSON.parse(read('package.json'))
  assert.equal(version, info.CFBundleShortVersionString)
  assert.match(sourceDigest ?? '', /^[a-f0-9]{64}$/, '安装包缺少源码摘要，请重新打包')
  assert.equal(sourceDigest, releaseDigest(), '打包后源码或资源已更改，请重新打包并验收')
  assert.ok(files.some((f) => f.startsWith('/dist/fonts/Xiaolai/') && f.endsWith('.woff2')))
  assert.ok(files.some((f) => f.startsWith('/dist/fonts/Excalifont/') && f.endsWith('.woff2')))
  const license = read('dist/ThirdParty.txt')
  for (const name of [
    'mermaid/THIRD_PARTY_NOTICES',
    'Copyright (c) 2020 Excalidraw',
    'Excalifont',
    'Xiaolai',
    'SIL OPEN FONT LICENSE',
    'foliate-js',
    'katex',
    'pdfjs-dist',
    '@zip.js/zip.js',
    'fflate',
  ])
    assert.ok(license.includes(name))
  assert.deepEqual(files.filter((f) => f.startsWith('/dist/samples/') || f.endsWith('.epub')).sort(), [
    '/dist/samples/city.epub',
    '/dist/samples/margin.epub',
    '/dist/samples/tide.epub',
  ])
  assert.ok(Array.isArray(manifest) && manifest.length > 0)
  for (const extension of ['epub', 'mobi', 'azw3', 'awz3', 'pdf'])
    assert.ok(info.CFBundleDocumentTypes.some((t) => t.CFBundleTypeExtensions?.includes(extension)))
  assert.deepEqual(
    files.filter((f) => f.startsWith('/dist/lib/')).sort(),
    manifest.map((x) => '/' + x).sort(),
  )
  assert.equal(
    files.some((x) => /node_modules|sqlite|agent-live|tests\/|\.env/.test(x)),
    false,
  )
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle])
  const fuses = await getCurrentFuseWire(bundle)
  assert.equal(fuses[FuseV1Options.RunAsNode], 48)
  assert.equal(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable], 48)
  assert.equal(fuses[FuseV1Options.OnlyLoadAppFromAsar], 49)
})
