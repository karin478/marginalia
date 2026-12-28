import { notices } from './notices.mjs'
import {
  checkDependencies,
  checkRuntimeFiles,
  pdfTextLayer,
  refreshAssets,
  runtimeFiles,
} from './release.mjs'
import { build } from 'esbuild'
import { copyFileSync, cpSync, mkdirSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { samples } from './samples.mjs'
checkDependencies()
checkRuntimeFiles()
const pdf = 'node_modules/pdfjs-dist/'
const textLayer = pdfTextLayer(readFileSync(pdf + 'web/pdf_viewer.css', 'utf8'))
mkdirSync('dist', { recursive: true })
const production = process.env.NODE_ENV === 'production'
const newer = (a, b) =>
  production || !statSync(b, { throwIfNoEntry: false }) || statSync(a).mtimeMs > statSync(b).mtimeMs
if (['tide', 'margin', 'city'].some((name) => newer('tools/samples.mjs', 'dist/samples/' + name + '.epub')))
  await samples()

if (process.platform === 'darwin' && newer('tools/ocr.swift', 'dist/vision')) {
  execFileSync('swiftc', ['-O', 'tools/ocr.swift', '-o', 'dist/vision'], { stdio: 'inherit' })
}
if (process.platform === 'darwin' && newer('tools/book-clone.swift', 'dist/book-clone')) {
  execFileSync('swiftc', ['-O', 'tools/book-clone.swift', '-o', 'dist/book-clone'], { stdio: 'inherit' })
}
for (const [name, files] of Object.entries(runtimeFiles)) {
  refreshAssets(join('dist', name), (dir) => {
    if (name === 'tts') mkdirSync(join(dir, 'voices'))
    for (const file of files) copyFileSync(join('tools', name, file), join(dir, file))
    if (name === 'scan' && process.platform === 'darwin') {
      const target = join(dir, 'vision')
      if (newer('tools/scan/vision.swift', 'dist/scan/vision'))
        execFileSync('swiftc', ['-O', 'tools/scan/vision.swift', '-o', target], { stdio: 'inherit' })
      else copyFileSync('dist/scan/vision', target)
    }
  })
}
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  refreshAssets(join('dist', folder), (dir) => cpSync(pdf + folder, dir, { recursive: true }))
}
copyFileSync(pdf + 'build/pdf.worker.min.mjs', 'dist/pdf.worker.mjs')
copyFileSync(pdf + 'build/pdf.renderer.min.mjs', 'dist/pdf.renderer.mjs')
writeFileSync('dist/text-layer.css', textLayer)
copyFileSync('src/ui/index.html', 'dist/index.html')
copyFileSync('assets/folio.webp', 'dist/folio.webp')
const board = 'node_modules/@excalidraw/excalidraw/dist/prod/'
copyFileSync(board + 'index.css', 'dist/board.css')
refreshAssets('dist/fonts', (dir) => cpSync(board + 'fonts', dir, { recursive: true }))
const base = {
  bundle: true,
  legalComments: 'eof',
  minify: production,
  define: { 'process.env.NODE_ENV': '"production"' },
}
const bundles = []
for (const [name, file] of [
  ['main', 'src/main/main.ts'],
  ['search-worker', 'src/main/search-worker.ts'],
  ['edition-worker', 'src/main/edition-worker.ts'],
  ['pdf-pages-worker', 'src/main/pdf-pages-worker.ts'],
  ['preload', 'src/main/preload.ts'],
]) {
  const result = await build({
    ...base,
    metafile: true,
    entryPoints: [file],
    platform: 'node',
    external: ['electron'],
    target: 'node24',
    outfile: 'dist/' + name + '.cjs',
  })
  bundles.push(result.metafile)
}
const renderer = await build({
  ...base,
  metafile: true,
  plugins: [
    {
      name: 'offline-excalidraw-fonts',
      setup(builder) {
        // Excalidraw appends a CDN as a second font source even after an
        // explicit asset root. Package that fallback locally as well.
        builder.onLoad({ filter: /@excalidraw\/excalidraw\/dist\/prod\/.*\.js$/ }, (args) => {
          const text = readFileSync(args.path, 'utf8')
          if (!text.includes('ASSETS_FALLBACK_URL')) return
          const local = text.replace(
            /("ASSETS_FALLBACK_URL",)\x60https:\/\/esm\.sh\/.*?\/dist\/prod\/\x60/,
            '$1"margin://app/"',
          )
          if (local === text) throw Error('Excalidraw font source format changed')
          return { contents: local, loader: 'js' }
        })
      },
    },
  ],
  entryPoints: ['src/ui/index.tsx', 'src/ui/diagram-worker.ts'],
  platform: 'browser',
  target: 'chrome142',
  format: 'esm',
  splitting: true,
  outdir: 'dist',
  chunkNames: 'lib/[name]-[hash]',
  jsx: 'automatic',
})
export const metafiles = [...bundles, renderer.metafile]
checkDependencies(process.cwd(), metafiles)
writeFileSync(
  'dist/chunks.json',
  JSON.stringify(Object.keys(renderer.metafile.outputs).filter((p) => p.startsWith('dist/lib/'))),
)
writeFileSync('dist/ThirdParty.txt', notices(metafiles))
