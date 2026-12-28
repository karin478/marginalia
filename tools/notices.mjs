import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { bundledPackages } from './release.mjs'

const read = (file) => readFileSync(file, 'utf8').trim()

// Capture the actual dependency paths (including nested versions) used by
// esbuild. PDF.js and the drawing fonts also ship files copied verbatim.
export function notices(metafiles) {
  const roots = new Set(
    Object.keys(JSON.parse(read('package.json')).dependencies).map((name) => 'node_modules/' + name),
  )
  const inputs = Object.create(null)
  for (const meta of metafiles)
    for (const [path, output] of Object.entries(meta.outputs)) {
      if (!/\.(?:[cm]?js|css)$/.test(path)) continue
      for (const [file, usage] of Object.entries(output.inputs)) if (usage.bytesInOutput) inputs[file] = usage
    }
  for (const root of bundledPackages(process.cwd(), [{ inputs }])) roots.add(root)
  const credits = []
  const used = new Set()
  for (const root of [...roots].sort()) {
    const info = JSON.parse(read(join(root, 'package.json')))
    const tag = info.name + ' ' + info.version
    if (used.has(tag)) continue
    used.add(tag)
    const lines = [tag, typeof info.license === 'string' ? info.license : '']
    const files = readdirSync(root, { withFileTypes: true }).filter(
      (f) =>
        f.isFile() &&
        /^(?:licen[cs]e|copying|notice|third_party_notices)(?:[-.](?:md|txt|mit|apache|apache-2\.0))?$/i.test(
          f.name,
        ),
    )
    for (const file of files) lines.push(info.name + '/' + file.name, read(join(root, file.name)))
    if (!files.length && typeof info.repository?.url === 'string') lines.push(info.repository.url)
    credits.push(lines.filter(Boolean).join('\n'))
  }
  credits.push(read('tools/whiteboard-licenses.txt'))
  credits.push(
    'fflate (vendor module in foliate-js)\nCopyright (c) 2020 Arjun Barrett\n' +
      read('node_modules/foliate-js/LICENSE').split('\n').slice(3).join('\n'),
  )
  return credits.join('\n\n---\n\n')
}
