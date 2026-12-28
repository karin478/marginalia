import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function replaceLocal({ source, apps, backup, verify, copy, running }) {
  const dest = join(apps, '页边.app')
  const srcVersion = verify(source)
  const current = lstatSync(dest, { throwIfNoEntry: false })
  if (current && !current.isDirectory()) throw Error('安装路径被其他文件或链接占用')
  if (current) verify(dest)
  const idle = () => {
    if (running(dest)) throw Error('页边正在运行。请先保存工作并退出应用。')
  }
  idle()
  mkdirSync(apps, { recursive: true })
  mkdirSync(backup, { recursive: true })
  const stage = mkdtempSync(join(backup, 'update-'))
  const next = join(stage, 'next.bundle')
  const previous = current ? join(stage, 'previous.bundle') : null
  copy(source, next)
  if (verify(next) !== srcVersion) throw Error('新版本检验失败')
  idle()
  if (previous) renameSync(dest, previous)
  let moved = false
  try {
    renameSync(next, dest)
    moved = true
    if (verify(dest) !== srcVersion) throw Error('安装核验失败')
  } catch (e) {
    if (moved) renameSync(dest, next)
    if (previous) renameSync(previous, dest)
    throw e
  }
  return { dest, previous, version: srcVersion }
}
function verify(path) {
  const read = (field) =>
    execFileSync(
      '/usr/bin/plutil',
      ['-extract', field, 'raw', '-o', '-', join(path, 'Contents/Info.plist')],
      { encoding: 'utf8' },
    ).trim()
  if (read('CFBundleIdentifier') !== 'app.marginalia.desktop' || read('CFBundleExecutable') !== '页边')
    throw Error('此应用不是页边，已停止。')
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path])
  return read('CFBundleShortVersionString')
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = replaceLocal({
    source: resolve('out/页边-darwin-arm64/页边.app'),
    apps: join(homedir(), 'Applications'),
    backup: resolve('out/rollback'),
    verify,
    copy: (a, b) => execFileSync('/usr/bin/ditto', [a, b]),
    running: () => spawnSync('/usr/bin/pgrep', ['-x', '页边']).status !== 1,
  })
  console.log(JSON.stringify(result))
}
