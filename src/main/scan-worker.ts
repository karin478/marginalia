import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { ScanWorker } from './scan'
import { index, scanReport } from './records'

const progress = z
  .strictObject({
    phase: z.enum(['prepare', 'vision', 'layout', 'proof', 'compare', 'translate', 'epub']),
    done: index,
    total: index.positive().max(10000),
  })
  .refine((p) => p.done <= p.total)

export const defaultRuntime = join(homedir(), '.local', 'share', 'scan-book-zh')
export function engineReady(assets: string, kit = defaultRuntime) {
  return (
    [
      'vision',
      'convert.py',
      'flow.py',
      'regions.py',
      'proof.py',
      'source.py',
      'epub.py',
      'chinese.py',
      'compose.py',
      'review.py',
      'reader.css',
    ].every((file) => existsSync(join(assets, file))) &&
    ['.venv/bin/python', 'mineru/.venv/bin/mineru-kit', 'mineru/home/models/MinerU-4_models_onnx'].every(
      (file) => existsSync(join(kit, file)),
    )
  )
}
export function translatorReady(assets: string, kit = defaultRuntime) {
  const dir = join(kit, 'en-zh')
  const pack = join(dir, 'translate-en_zh-1_9')
  return (
    existsSync(join(assets, 'translate.py')) &&
    existsSync(join(dir, '.venv/bin/python')) &&
    ['sentencepiece.model', 'model/config.json', 'model/model.bin', 'model/shared_vocabulary.json'].every(
      (file) => existsSync(join(pack, file)),
    )
  )
}
const messages: Record<number, string> = {
  10: '未能读取 PDF。请检查文件是否损坏、受保护或页数过多。',
  11: '本机 Vision 识别失败，请检查 macOS 权限。',
  12: '本机版面识别失败，请检查 MinerU 环境和模型文件。',
  13: '无法完成图文重排，原书仍可照常阅读。',
  14: '电子书完整性检查未通过，未导入书架。',
  15: '可用磁盘空间不足，请腾出空间后重试。',
  16: '本机翻译未完成，未导入译稿。请检查英译中组件，或选择保留英文。',
  18: '双重校读没有完成，请检查本机 PP-OCRv6 模型，或改用快速重排。',
  17: '没有识别出可以翻译的英文段落。请核对原页，或选择保留英文。',
}
export function localWorker(assets: string, kit = defaultRuntime): ScanWorker {
  return async ({ dir, options, title, author, signal, progress: report }) => {
    if (!engineReady(assets, kit)) throw Error('缺少本地扫描组件，请检查 Python 环境及 MinerU 模型。')
    if (options.target && !translatorReady(assets, kit)) throw Error('本机翻译组件未安装。仍可选择保留英文。')
    signal.throwIfAborted()
    const child = spawn(join(kit, '.venv/bin/python'), ['-I', '-B', '-u', join(assets, 'convert.py')], {
      cwd: dir,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
        HOME: homedir(),
        TMPDIR: dir,
        LANG: 'zh_CN.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        SCAN_BOOK_HOME: kit,
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        MINERU_TELEMETRY_DISABLED: '1',
      },
    })
    // The Python worker may be waiting for a Vision or MinerU grandchild.
    // Give the whole private process group the same cancellation lifetime.
    const stop = () => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (signal.aborted || line.length > 256) return
      try {
        const event = progress.safeParse(JSON.parse(line))
        if (event.success) report(event.data)
      } catch {
        /* Do not relay output or OCR text to the window. */
      }
    })
    child.stdin.on('error', () => {})
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(Error('未能启动本地扫描组件。')))
      child.once('close', resolve)
    })
    try {
      child.stdin.end(JSON.stringify({ ...options, title, author }))
      const code = await closed
      signal.throwIfAborted()
      if (code !== 0) throw Error(messages[code ?? -1] ?? '本地转换未完成，请检查扫描组件和磁盘空间。')
      const summary = await readFile(join(dir, 'summary.json'), 'utf8')
      return scanReport.parse(JSON.parse(summary))
    } finally {
      signal.removeEventListener('abort', stop)
      lines.close()
    }
  }
}
