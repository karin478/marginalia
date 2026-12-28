import { spawn } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { existsSync, openAsBlob } from 'node:fs'
import { mkdir, lstat, realpath } from 'node:fs/promises'
import { join, dirname, resolve, extname } from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { ZipReader, BlobReader, TextWriter } from '@zip.js/zip.js'
import type { TranslationMode, ScanProgress } from '../core/types'

export type TranslationJob = {
  dir: string
  input: string
  output: string
  mode: TranslationMode
  signal: AbortSignal
  progress: (p: Omit<ScanProgress, 'source'>) => void
}
export type Translator = (
  job: TranslationJob,
) => Promise<{ coverage: number; cost?: number; translationModel?: string }>
const script = join(homedir(), 'bin', 'book-translate')
export const deepseekReady = () => existsSync(script)
export async function inspectEpub(path: string, readEdition = false) {
  const zip = new ZipReader(new BlobReader(await openAsBlob(path)), { useWebWorkers: false })
  try {
    const entries = await zip.getEntries()
    if (entries.length > 50000 || entries.reduce((n, e) => n + e.uncompressedSize, 0) > 2_000_000_000)
      throw Error()
    const files = new Map(entries.filter((e) => !e.directory).map((e) => [e.filename, e]))
    const read = async (name: string, limit = 8_000_000) => {
      const f = files.get(name)
      if (!f || f.encrypted || f.uncompressedSize > limit) throw Error()
      return f.getData(new TextWriter(), { checkSignature: true })
    }
    const root = await read('META-INF/container.xml')
    const opf = /\bfull-path\s*=\s*['"]([^'"]+)/.exec(root)?.[1]
    if (!opf) throw Error()
    const manifest = await read(opf.replaceAll('&amp;', '&'))
    if (!/<(?:\w+:)?spine\b/i.test(manifest) || !/<(?:\w+:)?itemref\b/i.test(manifest)) throw Error()
    if (
      files.has('META-INF/encryption.xml') &&
      /aes(128|192|256)|xmlenc#tripledes/i.test(await read('META-INF/encryption.xml'))
    )
      throw Error()
    if (!readEdition || !files.has('META-INF/yebian.json')) return
    const metadata: unknown = JSON.parse(await read('META-INF/yebian.json', 160_000))
    if (
      metadata &&
      typeof metadata === 'object' &&
      'schema' in metadata &&
      metadata.schema === 1 &&
      'edition' in metadata
    )
      return metadata.edition
  } catch {
    throw Error('EPUB 内容无效、已加密或不完整。请检查版本后再试。')
  } finally {
    await zip.close()
  }
}

// Use the user's installed workflow, including its glossary and post-processing.
// Secrets remain in the service's configuration. Never echo log text over IPC.
export function bookTranslate(file = script, normalizer = resolve('dist/edition-worker.cjs')): Translator {
  return async ({ dir, input, output, mode, signal, progress }) => {
    signal.throwIfAborted()
    await inspectEpub(input)
    if (!existsSync(file)) throw Error('未找到 ~/bin/book-translate，请先安装本机翻译脚本。')
    const dest = join(dir, 'translation')
    await mkdir(dest, { recursive: true, mode: 0o700 })
    if ((await lstat(dest)).isSymbolicLink()) throw Error('翻译目录无效。')
    const env: NodeJS.ProcessEnv = {
      PATH: [
        join(homedir(), 'bin'),
        join(homedir(), '.local/bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
      ].join(':'),
      // Per-job TMPDIR is discarded. Keep the public tokenizer vocabulary
      // outside that directory so reopening a book cannot trigger a new fetch.
      TIKTOKEN_CACHE_DIR: join(dirname(dir), 'TokenizerCache'),
      HOME: homedir(),
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      TMPDIR: dir,
      BT_MIN_COVERAGE: '90',
    }
    for (const name of [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'ALL_PROXY',
      'SSL_CERT_FILE',
      'USER',
      'LOGNAME',
    ])
      if (process.env[name]) env[name] = process.env[name]
    const args = [input, ...(mode === 'bilingual' ? ['--bilingual'] : []), '--out-dir', dest, '--no-tg']
    signal.throwIfAborted()
    progress({ phase: 'glossary', done: 0, total: 1 })
    const child = spawn(file, args, {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      shell: false,
    })
    let cost: number | undefined,
      coverage: number | undefined,
      translationModel: string | undefined,
      final = '',
      glossaryFailed = false
    const stop = () => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    const out = createInterface({ input: child.stdout }),
      log = createInterface({ input: child.stderr, crlfDelay: Infinity })
    out.on('line', (line) => {
      if (line.trim() && line.length < 4096) final = line.trim()
    })
    log.on('line', (line) => {
      if (!line.startsWith('[bt]') || line.length > 4096) return
      if (/glossary.*(?:failed|error)/i.test(line)) glossaryFailed = true
      if (/^\[bt\]\s+(?:book|mode|log)\s*:/.test(line)) progress({ phase: 'deepseek', done: 0, total: 1 })
      if (/^\[bt\]\s+(?:cost|done|qa|toc)\b/.test(line)) progress({ phase: 'qa', done: 0, total: 1 })
      const model = line.match(/^\[bt\]\s+model\s*:\s*(deepseek\/[a-zA-Z0-9._:-]{1,110})\s*$/)
      if (model) translationModel = model[1]
      const price = line.match(/^\[bt\]\s+cost\s*:\s*~?\$([\d.]+)/)
      const qa = line.match(/^\[bt\]\s+qa\s*:.*?覆盖\s*([\d.]+)\s*%/)
      if (price) cost = Number(price[1])
      if (qa) coverage = Number(qa[1])
    })
    signal.addEventListener('abort', stop, { once: true })
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', () => reject(Error('无法启动 book-translate，请检查脚本权限和本机环境。')))
        child.once('close', resolve)
      })
      signal.throwIfAborted()
      if (code === 7 || (coverage !== undefined && coverage < 90))
        throw Error('译文覆盖率不足 90%，未加入书架。请核对源 EPUB。')
      if (glossaryFailed) throw Error('术语表生成失败，请重试。没有跳过术语表。')
      if (code !== 0) throw Error('翻译脚本未能完成。请检查 OpenRouter 额度、网络和 book-translate 日志。')
      if (coverage === undefined || !Number.isFinite(coverage) || coverage > 100)
        throw Error('未收到有效的译文覆盖率，暂不加入书架。')
      const path = resolve(dest, final)
      if (
        !final ||
        extname(path).toLowerCase() !== '.epub' ||
        dirname(path) !== dest ||
        path === join(dest, input.split('/').at(-1)!)
      )
        throw Error('翻译脚本没有返回独立的 EPUB 译本。')
      const stat = await lstat(path)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        !stat.size ||
        stat.size > 1_500_000_000 ||
        dirname(await realpath(path)) !== (await realpath(dest))
      )
        throw Error('译本文件无效，未导入。')
      await inspectEpub(path)
      signal.throwIfAborted()
      await new Promise<void>((complete, fail) => {
        const worker = new Worker(normalizer, { workerData: { input: path, output, mode }, execArgv: [] })
        const cancel = () => {
          void worker.terminate()
        }
        const invalid = () => fail(Error('译本目录或章节格式异常，原书已保留。'))
        signal.addEventListener('abort', cancel, { once: true })
        let success = false
        worker.once('message', (ok) => {
          success = ok === true
        })
        worker.once('error', invalid)
        worker.once('exit', (code) => {
          signal.removeEventListener('abort', cancel)
          if (signal.aborted) fail(signal.reason)
          else if (code || !success) invalid()
          else complete()
        })
      })
      signal.throwIfAborted()
      await inspectEpub(output)
      progress({ phase: 'qa', done: 1, total: 1 })
      return {
        coverage,
        ...(translationModel ? { translationModel } : {}),
        ...(cost !== undefined && Number.isFinite(cost) ? { cost } : {}),
      }
    } finally {
      signal.removeEventListener('abort', stop)
      out.close()
      log.close()
    }
  }
}
