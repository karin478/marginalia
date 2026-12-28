import { AgentRunner, checkAgent } from '../src/main/agents'
import { makePrompt } from '../src/core/reading'
import { FixtureFolders } from './fixture-folders'
import type { Provider } from '../src/core/types'
const fixtures = new FixtureFolders()
const runner = new AgentRunner(fixtures.make('reader-live-'))
const prompt = makePrompt({
  title: '海湾测试',
  question: '小舟停在哪一侧？只答方位及引用序号。',
  refs: [{ title: '第一节', section: 0, start: 0, end: 19, text: '一阵风过后，小舟停在旧桥的北侧。' }],
  history: [],
  mode: 'strict',
  scope: 'chapter',
})
async function check(provider: Provider) {
  console.log(provider, await checkAgent(provider))
  let answer = '',
    error = ''
  const start = Date.now()
  await runner.run({ provider, prompt, model: '', id: provider }, (e) => {
    if (e.delta) answer += e.delta
    if (e.replace) answer = e.replace
    if (e.error) error = e.error
  })
  console.log(provider, Date.now() - start, answer.slice(0, 120), error.slice(0, 250))
  if (!answer.includes('北') || !answer.includes('[1]') || error) process.exitCode = 1
}
Promise.all(
  (process.argv.slice(2).length ? process.argv.slice(2) : ['claude', 'codex']).map((x) =>
    check(x as Provider),
  ),
).finally(() => fixtures.clean())
