import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { conceptLimit, type ConceptMap } from '../core/concepts'
import { parseLearningUrl } from '../core/learning'

const run = promisify(execFile)
const step = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.string(),
  summary: z.string(),
  unlocks: z.number(),
  studied: z.string().nullable(),
  missing: z.array(z.string()),
  left: z.number(),
  talks: z.array(z.string()),
})
const steps = z.array(step)
const answer = z.object({
  incomplete: z.boolean(),
  results: z.array(z.object({ goal: z.string(), ready: steps, waiting: steps, done: steps })),
})

// The knowledge map belongs to the user's vault and its own command line tool.
// Reading it is optional, so every read failure just means there is no map.
export class ConceptBook {
  constructor(private file: string | undefined) {}
  private async kmap(args: string[]) {
    const { stdout } = await run(this.file!, args, { timeout: 15000, maxBuffer: 8 * 1024 * 1024 })
    return stdout
  }
  async map(): Promise<ConceptMap | null> {
    if (!this.file) return null
    try {
      const { incomplete, results } = answer.parse(JSON.parse(await this.kmap(['query', 'next', '--json'])))
      return { incomplete, goals: results }
    } catch {
      return null
    }
  }
  async learned(id: string, talk: string): Promise<ConceptMap | null> {
    if (!this.file) throw Error('没有找到知识地图。')
    if (typeof id !== 'string' || !id || id.length > conceptLimit || !parseLearningUrl(talk))
      throw Error('这个概念无法写回知识地图。')
    try {
      await this.kmap(['learned', '--talk=' + talk, '--', id])
    } catch (e) {
      const said = String((e as { stderr?: string }).stderr ?? '')
        .trim()
        .split('\n')
        .at(-1)!
        .replace(/^kmap:\s*/, '')
      throw Error('没能写回知识地图：' + (said || '命令没有响应').slice(0, 300))
    }
    return this.map()
  }
}
