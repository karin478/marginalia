import { packager } from '@electron/packager'
import { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options as F } from '@electron/fuses'
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  existsSync,
  readdirSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { drawIcon } from './icon.mjs'
import { checkDependencies, publishPackage, releaseDigest, verifyFuses } from './release.mjs'
// Both npm and a direct invocation must package a fresh production build.
process.env.NODE_ENV = 'production'
const sourceDigest = releaseDigest()
const { metafiles } = await import('./build.mjs')
if (releaseDigest() !== sourceDigest) throw Error('构建期间源码发生变化，请重新打包。')
const pkg = checkDependencies()
mkdirSync('out', { recursive: true })
const version = pkg.devDependencies.electron
const cache = join(homedir(), 'Library/Caches/electron')
const zip = 'electron-v' + version + '-darwin-arm64.zip'
const cached =
  existsSync(cache) &&
  readdirSync(cache)
    .map((s) => join(cache, s))
    .find((s) => existsSync(join(s, zip)))
drawIcon()
async function assemble(buildDir, products) {
  const output = join(buildDir, 'dist')
  mkdirSync(output)
  const files = [
    'ThirdParty.txt',
    'chunks.json',
    'main.cjs',
    'preload.cjs',
    'index.js',
    'index.html',
    'folio.webp',
    'index.css',
    'text-layer.css',
    'board.css',
    'fonts',
    'diagram-worker.js',
    'pdf.worker.mjs',
    'pdf.renderer.mjs',
    'samples/tide.epub',
    'samples/city.epub',
    'samples/margin.epub',
    'cmaps',
    'iccs',
    'wasm',
    'standard_fonts',
  ]
  for (const f of files) cpSync(join('dist', f), join(output, f), { recursive: true })
  mkdirSync(join(output, 'lib'))
  for (const relative of JSON.parse(readFileSync('dist/chunks.json', 'utf8'))) {
    if (!/^dist\/lib\/[\w.-]+\.js$/.test(relative)) throw Error('invalid renderer output')
    copyFileSync(relative, join(buildDir, relative))
  }
  writeFileSync(
    join(buildDir, 'package.json'),
    JSON.stringify({
      name: pkg.name,
      productName: '页边',
      description: pkg.description,
      version: pkg.version,
      sourceDigest,
      main: pkg.main,
    }),
  )
  return packager({
    dir: buildDir,
    out: products,
    name: '页边',
    appBundleId: 'app.marginalia.desktop',
    appCategoryType: 'public.app-category.books',
    executableName: '页边',
    appVersion: pkg.version,
    platform: 'darwin',
    arch: 'arm64',
    icon: resolve('out/Page.icns'),
    electronVersion: version,
    ...(cached ? { electronZipDir: cached } : {}),
    prune: false,
    asar: true,
    overwrite: false,
    extraResource: [
      resolve('dist/vision'),
      resolve('dist/search-worker.cjs'),
      resolve('dist/edition-worker.cjs'),
      resolve('dist/pdf-pages-worker.cjs'),
      resolve('dist/book-clone'),
      resolve('dist/scan'),
      resolve('dist/tts'),
    ],
    extendInfo: {
      CFBundleDisplayName: '页边',
      CFBundleDevelopmentRegion: 'zh-Hans',
      CFBundleLocalizations: ['zh-Hans', 'en'],
      NSHighResolutionCapable: true,
      CFBundleURLTypes: [
        {
          CFBundleURLName: 'app.marginalia.desktop.reader',
          CFBundleURLSchemes: ['yebian'],
          CFBundleTypeRole: 'Viewer',
        },
      ],
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: '电子书',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          CFBundleTypeExtensions: ['epub', 'mobi', 'azw3', 'awz3', 'pdf', 'md', 'txt'],
        },
      ],
    },
  })
}
const requiredFuses = {
  [F.RunAsNode]: false,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true,
  [F.OnlyLoadAppFromAsar]: true,
  [F.GrantFileProtocolExtraPrivileges]: false,
}
const bundle = await publishPackage(resolve('out'), {
  assemble,
  secure: (app) => flipFuses(app, { version: FuseVersion.V1, ...requiredFuses }),
  sign: (app) => execFileSync('codesign', ['--force', '--sign', '-', '--deep', app], { stdio: 'inherit' }),
  async verify(app) {
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
    verifyFuses(await getCurrentFuseWire(app), requiredFuses)
    if (releaseDigest() !== sourceDigest) throw Error('签名期间源码发生变化，请重新打包。')
    checkDependencies(process.cwd(), metafiles)
  },
})
console.log(bundle)
