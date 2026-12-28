import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Writable, Readable } from 'node:stream'
import { engines, type Engine, type SpeechMark, type VoiceChoice } from '../core/speech'
import type { Synthesizer } from './speech'

export const speechRuntime = join(homedir(), '.local/share/marginalia-tts')
type WorkerProcess = ChildProcessByStdio<Writable, Readable, null>
type Request = VoiceChoice & { text: string; preview?: boolean }

type Task = Engine | 'align'
type Reply = { marks?: SpeechMark[]; mp3?: string; error?: string }

// Each pipe has a single in-flight request. Keep the GPU aligner separate so a
// cached Kokoro or Edge clip never needs its original synthesizer to run.
class SpeechPipe {
  private child?: WorkerProcess
  private engine?: Task
  private missingClock = false
  private busy?: { resolve: (response: Reply) => void; reject: (e: Error) => void }
  private generation = 0
  private drain?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  constructor(
    private script: string,
    private runtime = speechRuntime,
  ) {}
  private launch(engine: Task) {
    if (engine === 'align' && this.missingClock) throw Error('本机没有可用的语音对齐模型。')
    const name = engine === 'align' ? '本地语音对齐' : engines[engine].name
    const python = join(
      this.runtime,
      engine === 'align' || engine.startsWith('qwen') ? 'qwen' : 'voices',
      'bin/python',
    )
    if (!existsSync(this.script) || !existsSync(python))
      throw Error(name + ' 组件未安装，请检查本机听书环境。')
    const child = spawn(python, ['-I', '-B', '-u', this.script, engine], {
      stdio: ['pipe', 'pipe', 'ignore'],
      cwd: dirname(this.script),
      env: {
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/opt/homebrew/bin',
        LANG: 'en_US.UTF-8',
        TMPDIR: tmpdir(),
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
      },
    })
    this.child = child
    this.engine = engine
    const fail = (msg: string) => {
      if (this.child === child) this.stop(msg)
    }
    const broken = () => fail(name + ' 运行中断，请检查听书组件并重试。')
    child.once('error', broken)
    child.once('close', broken)
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      // The aligner can close stdin while its final load error is still in
      // the stdout pipe. Drain it before treating the job as interrupted so
      // later paragraphs do not repeatedly load a missing model.
      if (engine === 'align' && ['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED'].includes(error.code ?? '')) {
        const grace = setTimeout(broken, 1000)
        grace.unref()
        child.once('close', () => clearTimeout(grace))
      } else broken()
    })
    child.stdout.on('error', broken)
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (this.child !== child) return
      try {
        if (line.length > 5_500_000) throw Error()
        const reply = JSON.parse(line) as Reply
        if (reply.error === 'load') {
          // Prewarming may fail before the first clip finishes synthesizing.
          // Use the built-in estimate until the listener is opened again.
          if (engine === 'align') this.missingClock = true
          return fail(name + ' 加载失败，请检查本地组件及模型文件。')
        }
        if (!this.busy) return this.stop()
        if (reply.error === 'synthesis' || reply.error === 'noaudio') {
          this.busy.reject(
            Error(
              reply.error === 'noaudio'
                ? '微软未返回音频，请稍后重试或另选音色。'
                : engine === 'edge'
                  ? 'Edge TTS 暂时无法朗读，请检查网络、稍后重试或手动选择本机声音。'
                  : name + ' 合成失败，请重试或跳到下一段。',
            ),
          )
          this.busy = undefined
          clearTimeout(this.timer)
          this.timer = setTimeout(() => this.stop(), 180_000)
          this.timer.unref()
          return
        }
        if (engine === 'align' ? !Array.isArray(reply.marks) : typeof reply.mp3 !== 'string')
          return fail(
            engine === 'edge'
              ? 'Edge TTS 暂时无法朗读，请检查网络、稍后重试或手动选择本机声音。'
              : name + ' 合成失败，请重试或跳到下一段。',
          )
        clearTimeout(this.timer)
        this.busy.resolve(reply)
        this.busy = undefined
        this.timer = setTimeout(() => this.stop(), 180_000)
        this.timer.unref()
      } catch {
        fail(name + ' 返回的音频无效，请重试。')
      }
    })
    return child
  }
  warm() {
    if (this.child || this.missingClock) return
    this.launch('align')
    this.timer = setTimeout(() => this.stop(), 180_000)
    this.timer.unref()
  }
  async request(engine: Task, content: { text: string; voice: string } | { text: string; mp3: string }) {
    if (this.engine !== engine) this.stop()
    if (this.drain) {
      const generation = this.generation
      await this.drain
      if (generation !== this.generation) throw Error('已停止朗读')
    }
    if (this.busy) throw Error('正在准备上一段')
    clearTimeout(this.timer)
    const proc = this.child ?? this.launch(engine)
    return new Promise<Reply>((resolve, reject) => {
      this.busy = { resolve, reject }
      this.timer = setTimeout(
        () => this.stop('朗读超时，请重试或更换引擎。'),
        engine === 'align' ? 30_000 : engine === 'edge' ? 45_000 : 180_000,
      )
      proc.stdin.write(JSON.stringify(content) + '\n')
    })
  }
  cancel() {
    this.generation++
    if (!this.busy || this.drain) return
    if (this.engine === 'edge') return this.stop()
    // A synth cannot abort a single local inference. Discard its next line
    // and let the latest pending cue reuse the already loaded weights.
    this.busy.reject(Error('已停止朗读'))
    this.drain = new Promise<void>((done) => {
      const finish = () => {
        this.drain = undefined
        done()
      }
      this.busy = { resolve: finish, reject: finish }
    })
  }
  release() {
    this.stop()
    this.missingClock = false
  }
  stop(message = '已停止朗读') {
    this.generation++
    clearTimeout(this.timer)
    const child = this.child
    this.child = undefined
    this.engine = undefined
    this.busy?.reject(Error(message))
    this.busy = undefined
    if (child && child.exitCode === null) child.kill('SIGKILL')
  }
}

export class SpeechWorker implements Synthesizer {
  private voice: SpeechPipe
  private clock: SpeechPipe
  private preview: SpeechPipe
  constructor(script: string, runtime = speechRuntime) {
    this.voice = new SpeechPipe(script, runtime)
    this.clock = new SpeechPipe(script, runtime)
    this.preview = new SpeechPipe(script, runtime)
  }
  async speak({ engine, text, voice, preview }: Request) {
    if (preview) this.preview.cancel()
    const result = await (preview ? this.preview : this.voice).request(engine, { text, voice })
    const bytes = Buffer.from(result.mp3 ?? '', 'base64')
    if (bytes.length < 100) throw Error('语音引擎返回的音频无效，请重试。')
    return bytes
  }
  warmAlignment() {
    try {
      this.clock.warm()
    } catch {
      /* Position estimates are available without MLX. */
    }
  }
  async align(text: string, audio: Uint8Array) {
    const result = await this.clock.request('align', { text, mp3: Buffer.from(audio).toString('base64') })
    return result.marks ?? []
  }
  cancel() {
    this.voice.cancel()
    this.clock.cancel()
    this.preview.cancel()
  }
  stop() {
    this.voice.release()
    this.clock.release()
    this.preview.release()
  }
}
