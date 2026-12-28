// One local read per turn. No history, network or window access.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { constants, lstatSync, readFileSync, createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

const base = join(homedir(), 'Library/Application Support/Marginalia/桌面讨论')
const file = join(base, '当前阅读.json')
const idle = {
  status: 'idle',
  message: '页边当前没有共享的阅读位置。请打开一本书，检查设置里的「同步到本机阅读连接」。',
}
const unavailable = { status: 'unavailable', message: '无法确认当前书。请切回页边翻一页后再试。' }

function privateFolder(path) {
  const stat = lstatSync(path)
  return stat.isDirectory() && !(stat.mode & 0o077)
}
function current() {
  if (!privateFolder(base)) return unavailable
  const info = lstatSync(file)
  if (!info.isFile() || info.size > 256 * 1024 || info.mode & 0o077) return unavailable
  const state = JSON.parse(
    readFileSync(file, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW }),
  )
  if (state.schema !== 'Marginalia/reading-v1') return unavailable
  if (state.status === 'idle') return idle
  const { pid, status, book, folder, sourceFile, mode, kind, passages } = state
  if (
    status !== 'reading' ||
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    !/^[0-9a-f]{64}$/.test(book?.id) ||
    !['strict', 'explore'].includes(mode) ||
    !['guide', 'source'].includes(kind) ||
    !Array.isArray(passages) ||
    dirname(folder) !== base ||
    !basename(folder).endsWith(' · ' + book.id.slice(0, 20)) ||
    !privateFolder(folder) ||
    (sourceFile && sourceFile !== join(folder, '正文.txt'))
  )
    return unavailable
  try {
    process.kill(pid, 0)
  } catch (error) {
    // Some agent sandboxes disallow process probes. The app also renews the timestamp.
    if (error.code !== 'EPERM') return idle
  }
  const age = Date.now() - Date.parse(state.updatedAt)
  if (!(age >= -5000 && age < 120000)) return unavailable
  if (sourceFile) {
    const src = lstatSync(sourceFile, { throwIfNoEntry: false })
    if (
      !src?.isFile() ||
      src.mode & 0o277 ||
      state.sourceIdentity !== [src.dev, src.ino, src.ctimeMs, src.size].join('/')
    )
      delete state.sourceFile
  }
  delete state.sourceIdentity
  return state
}
async function find(file, word) {
  const stream = createReadStream(file, {
    flags: constants.O_RDONLY | constants.O_NOFOLLOW,
    encoding: 'utf8',
  })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  const matches = []
  let section, title
  try {
    for await (const line of lines) {
      const label = line.match(/^【第 (\d+) (?:页|节)】(?: (.*))?$/u)
      if (label) {
        section = Number(label[1])
        title = label[2]?.slice(0, 160)
      }
      const at = line.indexOf(word)
      if (at < 0) continue
      matches.push({ section, title, text: line.slice(Math.max(at - 120, 0), at + word.length + 180) })
      if (matches.length === 10) break
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  return matches
}
async function read() {
  const state = current()
  const [option, word] = process.argv.slice(2)
  if (state.status === 'reading' && option === '--find' && word?.trim() && word.length <= 256) {
    if (!state.sourceFile) return { ...state, message: '全书正文尚不可用或存在文件冲突，先用当前位置。' }
    const matches = await find(state.sourceFile, word)
    const after = current()
    if (
      after.status !== 'reading' ||
      state.book.id !== after.book.id ||
      after.sourceFile !== state.sourceFile
    )
      return after
    return { ...after, matches }
  }
  return state
}
console.log(JSON.stringify(await read().catch((e) => (e.code === 'ENOENT' ? idle : unavailable)), null, 2))
