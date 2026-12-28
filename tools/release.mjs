import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// esbuild may resolve a symlinked node_modules to its real directory. Preserve
// the whole installation path: two versions of a nested package can coexist.
export function bundledPackages(root, metafiles) {
  const keys = new Set()
  const modules = resolve(root, 'node_modules')
  let real
  for (const meta of metafiles) {
    for (const file of Object.keys(meta.inputs)) {
      if (!/(^|\/)node_modules\//.test(file)) continue
      const absolute = resolve(root, file)
      const base = absolute.startsWith(modules + sep) ? modules : (real ??= realpathSync(modules))
      if (!absolute.startsWith(base + sep)) throw Error('构建依赖不在当前安装目录内。')
      const parts = ['node_modules', ...relative(base, absolute).split(sep)]
      const first = parts.lastIndexOf('node_modules') + 1
      const end = first + (parts[first]?.startsWith('@') ? 2 : 1)
      if (end >= parts.length) throw Error('无法识别依赖路径 ' + file)
      keys.add(parts.slice(0, end).join('/'))
    }
  }
  return keys
}

// Check build tools and direct assets as well as modules read by the bundler.
export function checkDependencies(root = process.cwd(), metafiles = []) {
  const json = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))
  const pkg = json('package.json')
  const lock = json('package-lock.json')
  const pinned = lock.packages?.['']
  if (!pkg.version || pkg.version !== lock.version || pkg.version !== pinned?.version)
    throw Error('项目和依赖锁定文件的版本不一致，请核对后重新打包。')
  const packages = bundledPackages(root, metafiles)
  for (const group of ['dependencies', 'devDependencies']) {
    const declared = pkg[group] ?? {}
    const expected = pinned[group] ?? {}
    for (const name of new Set([...Object.keys(declared), ...Object.keys(expected)])) {
      if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name)) throw Error('无效的依赖名称。')
      const spec = declared[name]
      const version = lock.packages['node_modules/' + name]?.version
      if (
        typeof spec !== 'string' ||
        spec !== expected[name] ||
        typeof version !== 'string' ||
        !version ||
        (/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(spec) && spec !== version)
      )
        throw Error('依赖 ' + name + ' 在 package.json 与 package-lock.json 中的版本不一致。')
      packages.add('node_modules/' + name)
    }
  }
  for (const path of packages) {
    const entry = lock.packages[path]
    if (typeof entry?.version !== 'string' || !entry.version)
      throw Error('依赖 ' + path + ' 缺少 package-lock.json 锁定版本。')
    const name = entry.name ?? path.split('node_modules/').at(-1)
    let installed
    try {
      installed = json(path + '/package.json')
    } catch {
      throw Error('无法读取已安装依赖 ' + path + '，请先按 package-lock.json 安装依赖。')
    }
    if (installed?.name !== name || installed.version !== entry.version)
      throw Error(
        '依赖 ' +
          path +
          ' 锁定版本为 ' +
          entry.version +
          '，当前安装的是 ' +
          (installed?.name ?? '未知依赖') +
          ' ' +
          (installed?.version ?? '未知版本') +
          '。请重新安装依赖。',
      )
  }
  return pkg
}

// Ignore selectors in comments but preserve the exact source offsets and notice.
export function pdfTextLayer(css) {
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => ' '.repeat(comment.length))
  const start = selectors.search(/^[ \t]*\.textLayer\s*\{/m)
  const end = selectors.search(/^[ \t]*\.textLayerImages\s*\{/m)
  const rules = selectors.slice(start, end).trim()
  if (start < 0 || end <= start || !rules.endsWith('}') || /^\.textLayer\s*\{\s*\}/.test(rules))
    throw Error('PDF.js 文字层样式已改变，请检查 .textLayer 与 .textLayerImages 的位置。')
  const notice = css.match(/^\s*\/\*[\s\S]*?\*\//)?.[0]
  return (notice ? notice + '\n' : '') + css.slice(start, end)
}

// Populate an empty sibling first. A failed copy must neither publish a
// partial tree nor leave deleted modules mixed into an otherwise new build.
export function refreshAssets(dest, populate) {
  replaceTree(dest, (next) => {
    mkdirSync(next)
    populate(next)
  })
}

function replaceTree(dest, prepare) {
  const temp = mkdtempSync(join(dirname(dest), '.assets-'))
  const next = join(temp, 'next')
  const old = join(temp, 'old')
  let published = false
  try {
    prepare(next)
    if (lstatSync(dest, { throwIfNoEntry: false })) renameSync(dest, old)
    try {
      renameSync(next, dest)
      published = true
    } catch (e) {
      if (lstatSync(old, { throwIfNoEntry: false })) renameSync(old, dest)
      throw e
    }
  } finally {
    // Keep the previous tree if restoring it also failed.
    if (published || !lstatSync(old, { throwIfNoEntry: false }))
      rmSync(temp, { recursive: true, force: true })
  }
}

function trackDirectory(path) {
  const owned = lstatSync(path, { bigint: true })
  if (!owned.isDirectory()) throw Error('打包暂存目录无效。')
  return () => {
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    return (
      current?.isDirectory() &&
      current.dev === owned.dev &&
      current.ino === owned.ino &&
      current.birthtimeNs === owned.birthtimeNs
    )
  }
}

export async function withPackageStage(out, assemble) {
  const stage = mkdtempSync(join(out, 'stage-'))
  const owned = trackDirectory(stage)
  try {
    return await assemble(stage)
  } finally {
    if (owned()) rmSync(stage, { recursive: true, force: true })
  }
}

export function verifyFuses(wire, required) {
  for (const [index, enabled] of Object.entries(required)) {
    // @electron/fuses returns ASCII '0' and '1', not booleans.
    if (wire[index] !== (enabled ? 49 : 48)) throw Error('应用安全开关 ' + index + ' 校验失败。')
  }
}

export function publishPackage(out, { assemble, secure, sign, verify }) {
  return withPackageStage(out, async (stage) => {
    const input = join(stage, 'input'),
      output = join(stage, 'output')
    mkdirSync(input)
    mkdirSync(output)
    const outputIntact = trackDirectory(output)
    const name = '页边-darwin-arm64'
    const built = await assemble(input, output)
    const candidate = join(output, name)
    const bundle = join(candidate, '页边.app')
    if (
      built.length !== 1 ||
      resolve(built[0]) !== resolve(candidate) ||
      !outputIntact() ||
      !lstatSync(candidate, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(bundle, { throwIfNoEntry: false })?.isDirectory()
    )
      throw Error('未找到本次打包的应用。')
    await secure(bundle)
    await sign(bundle)
    const candidateIntact = trackDirectory(candidate),
      bundleIntact = trackDirectory(bundle)
    await verify(bundle)
    if (!outputIntact() || !candidateIntact() || !bundleIntact()) throw Error('验签期间暂存的应用发生变化。')
    const target = join(out, name)
    replaceTree(target, (next) => renameSync(candidate, next))
    return join(target, '页边.app')
  })
}

// Keep machine-specific paths, timestamps, caches and build outputs out of
// the signed manifest. Hash relative names and length-prefixed contents.
export function releaseDigest(root = fileURLToPath(new URL('../', import.meta.url))) {
  const hash = createHash('sha256')
  function include(path) {
    const bytes = readFileSync(join(root, path))
    hash.update(JSON.stringify([path, bytes.length]) + '\n')
    hash.update(bytes)
  }
  function walk(dir) {
    const items = readdirSync(join(root, dir), { withFileTypes: true })
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (item.name.startsWith('.') || item.name === '__pycache__' || item.name.endsWith('.pyc')) continue
      const path = dir + '/' + item.name
      if (item.isDirectory()) walk(path)
      else if (item.isFile()) include(path)
      else throw Error('构建输入应为普通文件。请检查 ' + path)
    }
  }
  for (const path of ['package.json', 'package-lock.json', 'tsconfig.json']) include(path)
  for (const dir of ['src', 'tools', 'assets']) walk(dir)
  return hash.digest('hex')
}

export const runtimeFiles = {
  scan: [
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
  ],
  tts: [
    'speech.py',
    'voices/qwen06-Serena.mp3',
    'voices/qwen06-Uncle_Fu.mp3',
    'voices/qwen17-Serena.mp3',
    'voices/qwen17-Uncle_Fu.mp3',
  ],
}

export function checkRuntimeFiles(root = process.cwd()) {
  for (const [name, files] of Object.entries(runtimeFiles)) {
    const dir = join(root, 'tools', name)
    for (const file of files) {
      if (!lstatSync(join(dir, file), { throwIfNoEntry: false })?.isFile())
        throw Error('缺少运行文件 ' + join(name, file))
    }
    for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!item.name.endsWith('.py')) continue
      const file = relative(dir, join(item.parentPath, item.name))
      if (!files.includes(file))
        throw Error('未登记的运行脚本 ' + join(name, file) + '，请检查 runtimeFiles。')
    }
  }
}
