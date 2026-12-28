import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { notices } from '../tools/notices.mjs'

test('offline diagram, drawing and PDF assets have notices in a standalone build', () => {
  const notices = readFileSync('dist/ThirdParty.txt', 'utf8')
  for (const name of [
    'foliate-js',
    'scheduler/LICENSE',
    'd3-array/LICENSE',
    'pdfjs-dist',
    '@zip.js/zip.js',
    '@xmldom/xmldom',
    '@excalidraw/excalidraw',
    'Copyright (c) 2020 Excalidraw',
    'mermaid',
    'mermaid/THIRD_PARTY_NOTICES',
    'Excalifont',
    'Cascadia Code',
    'Xiaolai',
    'Virgil',
    'ComicShanns',
    'SIL OPEN FONT LICENSE',
    'LIBERATION FONT SOFTWARE',
    'fflate',
    'KaTeX',
  ]) {
    assert.ok(notices.toLowerCase().includes(name.toLowerCase()), name)
  }
  assert.doesNotMatch(notices, /\/Users\/|\/private\/tmp\//)
})

test('resolved dependency paths preserve credits for both bundled versions but skip unused inputs', () => {
  const inputs = [
    'scheduler/index.js',
    'd3-array/src/index.js',
    'd3-sankey/node_modules/d3-array/src/index.js',
    'unused-package/index.js',
  ]
  const render = (base) =>
    notices([
      {
        outputs: {
          'dist/lib/chart.js': {
            inputs: Object.fromEntries(
              inputs.map((name, i) => [join(base, name), { bytesInOutput: i < 3 ? 15 : 0 }]),
            ),
          },
        },
      },
    ])
  const relative = render('node_modules')
  assert.match(relative, /^scheduler \d/m)
  assert.equal((relative.match(/^d3-array \d/gm) ?? []).length, 2)
  assert.equal(render(realpathSync('node_modules')), relative)
  assert.doesNotMatch(relative, /unused-package|\/Users\/|\/private\/tmp\//)
})
