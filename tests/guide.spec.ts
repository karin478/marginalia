import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { resolve, join } from 'node:path'
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'

const fixtures = new FixtureFolders()
// Every indexed book may already have a source TXT. Only the chosen guide gets these files.
function projectsWith(root: string, file: string) {
  const base = join(root, '桌面讨论')
  return readdirSync(base)
    .map((name) => join(base, name))
    .filter((path) => existsSync(join(path, file)))
}
let app: ElectronApplication, page: Page
const errors: string[] = []
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
const shot = async (name: string) => {
  mkdirSync('artifacts', { recursive: true })
  await page.screenshot({
    path: resolve('artifacts/guide-' + name + '.png'),
    animations: 'disabled',
    scale: 'css',
  })
}
async function launch(root: string) {
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('modelCatalog')
    ipcMain.handle('modelCatalog', () => [])
  })
}
test.afterEach(async () => {
  if (app) {
    await shot('last').catch(() => {})
    await app.close().catch(() => {})
  }
  fixtures.clean()
  expect(errors.splice(0)).toEqual([])
})
async function selectText(needle: string) {
  await page
    .locator('.prose')
    .first()
    .evaluate((root, needle) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const n = walker.currentNode
        const i = n.textContent!.indexOf(needle)
        if (i === -1) continue
        const r = document.createRange()
        r.setStart(n, i)
        r.setEnd(n, i + needle.length)
        getSelection()!.removeAllRanges()
        getSelection()!.addRange(r)
        root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        return
      }
      throw Error('选区未找到 ' + needle)
    }, needle)
}

async function sample(text?: string) {
  const root = fixtures.make('yebian-guide-')
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  // Fully isolated text-only CLI. Both providers resolve to this fixture, including after relaunch.
  const cli =
    '#!' +
    process.execPath +
    '\n' +
    String.raw`
const fs=require('node:fs')
for(const line of fs.readFileSync(0,'utf8').trim().split('\n')){
  const p=JSON.parse(line).message.content[0].text
  fs.appendFileSync(process.env.HOME+'/calls.txt',p.split('\n')[0]+'\n')
  let result
  if(p.startsWith('页边·阅读问答'))result=p.includes('再举个例子')?'补充一个例子。停电时，朋友站在门口叫你的名字。即使看不清门在哪儿，你也能先朝声音传来的方向转身。':p.includes('读者本次问题')?'船员靠铃声判断码头的方向。米拉把铜铃固定在岸边，声音的来处就成了船员可以辨认的参照点。[1]':'缺少问题'
  else if(p.startsWith('页边·全书统筹'))result={summary:'雾把岸上的灯光藏了起来。米拉要给小船一个能听见的路标，她选了一只铜铃。它为什么要拴在固定的地方？',style:'故事线',glossary:['声源定位 · 根据声音辨认方向']}
  else if(p.startsWith('页边·独立审校'))result={ok:true}
  else{
   const sources=JSON.parse(p.trim().split('\n').at(-1)).sources
   const passage=sources.map(s=>s.text).join('')
   const first=passage.includes('第一章')
   const quote=first?'米拉把铜铃拴在码头的柱子上，等雾里的小船回来。':'当灯塔的光被浓雾遮住，米拉就摇响铜铃。'
   const title=first?'为什么把铃拴在岸边？':'怎样才能听见归途？'
   const topic=first?'码头上的准备':'声音与方向'
   result=p.startsWith('页边·拆书分析')?{summary:first?'米拉在老码头等船。她做的第一件事，是给船员留下一个位置不会变的信号。':'归来的小船循声驶入港口。',weight:first?2:5,topics:[{title:topic,rounds:[title]}]}:
     {rounds:[{topic,title,topicIntro:first?'留意故事里拴铃的动作。':'把目光移到小船上。',blocks:[{title:'雾中的信号',text:first?'只要有人摇铃，船上的人就能听见。可他们要找的是码头。米拉把铃拴在柱子上，把两件事连在了一起。只要能听出铃声从哪边传来，就知道该往哪边找岸。':'雾里看不见灯，船员却能听见铃。每次响铃都让他们再判断一次方向。沿着这串连续的提示，小船找到了码头。',refs:[{n:sources.find(s=>s.text.includes(quote)).n,quote}]},{title:'生活里的例子',text:first?'想象你在车站找朋友。他站在三号门叫你，声音就标出了三号门的位置。如果他边走边喊，你能找到的只有他。':'在人群里循声找同伴时，每走几步再听一次，就能纠正偏差。',extra:true,refs:[]}],concepts:[{name:'声源定位',meaning:'根据声音辨认方向',kind:'new'}]}],skipped:''}
   if(result.rounds&&Number(p.match(/"target":(\d+)/)?.[1])<85)result.rounds[0].blocks=result.rounds[0].blocks.slice(0,1)
  }
  console.log(JSON.stringify({type:'result',subtype:'success',result:typeof result==='string'?result:JSON.stringify(result)}))
}`
  for (const name of ['claude', 'codex']) writeFileSync(join(bin, name), cli, { mode: 0o700 })
  const path = join(root, '雾港试读.txt')
  writeFileSync(path, text ?? readFileSync(resolve('docs/雾港试读.txt')))
  await launch(root)
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as any
  }, path)
  await by('导入书籍').click()
  await by('阅读 雾港试读').click()
  await expect(by('Agent 阅读模式')).toBeVisible({ timeout: 4000 })
  return root
}
const parallel = () => page.getByRole('group', { name: '拆书并发' })
const lanes = (n: number) => parallel().getByRole('button', { name: n + ' 路', exact: true })
const automatic = (n: number) => parallel().getByRole('button', { name: '自动 · ' + n + ' 路', exact: true })
test('拆书并发随当前引擎自动切换，手选跨引擎保留，分析、保存、生成与单章重写均记住本书上限', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await expect(automatic(3)).toHaveAttribute('aria-pressed', 'true', { timeout: 3000 })
  await by('Claude').click()
  await expect(automatic(3)).toHaveAttribute('aria-pressed', 'true')
  await shot('parallel-scope')
  await by('DeepSeek').click()
  await expect(automatic(4)).toHaveAttribute('aria-pressed', 'true')
  await lanes(2).click()
  await by('Codex').click()
  await expect(lanes(2)).toHaveAttribute('aria-pressed', 'true')
  await by('Claude').click()
  await expect(lanes(2)).toHaveAttribute('aria-pressed', 'true')
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await by('全选').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled()
  await by('原书').click()
  await by('Agent 阅读模式').click()
  await expect(lanes(2)).toHaveAttribute('aria-pressed', 'true')
  await lanes(1).click()
  await by('仅保存方案').click()
  await expect(by('仅保存方案')).toHaveCount(0)
  await app.close()
  await launch(root)
  await by('阅读 雾港试读').click()
  await by('Agent 阅读模式').click()
  await expect(lanes(1)).toHaveAttribute('aria-pressed', 'true')
  await lanes(3).click()
  await shot('parallel-plan')
  await by('只生成 第一章 起雾').click()
  await expect(leavesFor(page)).toHaveCount(1)
  await expect(by('调整详略')).toBeEnabled()
  await by('拆书方案').click()
  const pendingGoal = page.getByLabel('待写目标字数')
  await pendingGoal.fill('179')
  await page.getByLabel('讲解方式').fill('保留讲解风格草稿')
  await by('继续阅读').click()
  await by('拆书方案').click()
  await expect(pendingGoal).toHaveValue('179', { timeout: 1100 })
  await expect(page.getByLabel('讲解方式')).toHaveValue('保留讲解风格草稿')
  await by('继续阅读').click()
  await by('问本节').click()
  await expect(parallel()).toHaveCount(0)
  await by('关闭侧栏').click()
  await by('原书').click()
  await by('Agent 阅读模式').click()
  await by('调整详略').click()
  await expect(lanes(3)).toHaveAttribute('aria-pressed', 'true')
  await lanes(4).click()
  await by('重写本章').click()
  await expect(by('调整详略')).toBeEnabled()
  await by('原书').click()
  await by('Agent 阅读模式').click()
  await by('拆书方案').click()
  await expect(lanes(4)).toHaveAttribute('aria-pressed', 'true')
  await automatic(3).click()
  await by('仅保存方案').click()
  await expect(by('仅保存方案')).toHaveCount(0)
  await by('原书').click()
  await by('Agent 阅读模式').click()
  await by('拆书方案').click()
  await expect(automatic(3)).toHaveAttribute('aria-pressed', 'true')
})
async function localResponses() {
  await app.evaluate(() => {
    // Let the test release each local response in an order unrelated to its source position.
    const pending = new Map<number, () => void>()
    ;(globalThis as any).guidePending = pending
    globalThis.fetch = async (_, options) => {
      const { model, messages } = JSON.parse(String(options?.body))
      const prompt = messages[0].content as string
      const message = (result: unknown) =>
        new Response(
          JSON.stringify({
            model,
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }],
          }),
        )
      if (prompt.startsWith('页边·全书统筹'))
        return message({
          summary: '雾里失去视线，人们怎样找到码头？',
          style: '故事线',
          glossary: ['声源定位'],
        })
      const part = Number(prompt.match(/"part":(\d+)/)?.[1])
      if (!part || !prompt.startsWith('页边·拆书分析')) throw Error('意外的模拟请求')
      return new Promise<Response>((resolve) => {
        pending.set(part, () => {
          pending.delete(part)
          resolve(
            message({ summary: '雾与光', weight: 3, topics: [{ title: '光的方向', rounds: ['找回码头'] }] }),
          )
        })
      })
    }
  })
}
test('单章分批并发，乱序返回后显示实际在途数与累计完成批数', async () => {
  const root = await sample(
    '第一章 雾起之前\n' + '雾散开后，小船会顺着灯光找到码头。'.repeat(8700).slice(0, 142000),
  )
  const dir = join(root, '.claude', 'services', 'book-translate')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, '.env'),
    'DEFAULT_MODEL=deepseek/deepseek-v4.1-flash-test\nOPENROUTER_API_KEY=pretend-test-credential\n',
  )
  await localResponses()
  await by('Agent 阅读模式').click()
  await by('DeepSeek').click()
  await expect(by('分析本书')).toBeEnabled()
  await by('分析本书').click()
  let load = page.getByLabel('并发请求')
  let step = page.locator('.guide-part')
  await expect(load).toContainText('4 / 4', { timeout: 5000 })
  await expect(step).toContainText('已完成 0 / 4 批')
  await expect(parallel()).toHaveCount(0)
  let done = 0
  for (const n of [4, 2, 1, 3]) {
    await expect.poll(() => app.evaluate(() => (globalThis as any).guidePending.size)).toBe(4 - done)
    await app.evaluate((_, n) => (globalThis as any).guidePending.get(n)(), n)
    done++
    if (done === 4) break
    await expect(load).toContainText(4 - done + ' / 4')
    await expect(step).toContainText('已完成 ' + done + ' / 4 批')
    if (done === 1) await shot('parallel-batches')
    if (done === 3) {
      await by('暂停').click()
      await expect(by('继续分析')).toBeEnabled()
      await app.close()
      await launch(root)
      await localResponses()
      await by('阅读 雾港试读').click()
      await by('Agent 阅读模式').click()
      await expect(by('继续分析')).toBeEnabled()
      await expect(page.locator('.guide-checkpoint')).toContainText('3 项', { timeout: 1200 })
      await lanes(2).click()
      await by('继续分析').click()
      load = page.getByLabel('并发请求')
      step = page.locator('.guide-part')
      await expect(load).toContainText('1 / 2')
      await expect(step).toContainText('已完成 3 / 4 批')
      await expect(page.getByText('已复用本机核对过的 3 批内容')).toBeVisible()
      await expect.poll(() => app.evaluate(() => [...(globalThis as any).guidePending.keys()])).toEqual([3])
      await shot('parallel-resume')
    }
  }
  await expect(by('生成全书')).toBeEnabled()
  await expect(lanes(2)).toHaveAttribute('aria-pressed', 'true')
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
})
test('Agent 阅读：主动选书、方案、并行审校、原书链接、加深、独立问答、标记和重启', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await by('全选').click()
  await expect(by('分析本书')).toBeVisible()
  expect(projectsWith(root, '目录.md')).toEqual([])
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await by('Claude').click()
  await shot('start')
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled({ timeout: 15000 })
  const projects = projectsWith(root, '原文')
  expect(projects).toHaveLength(1)
  const folder = projects[0]
  expect(readdirSync(join(folder, '原文')).filter((x) => x.endsWith('.md')).length).toBe(2)
  expect(readFileSync(join(root, 'calls.txt'), 'utf8')).not.toContain('逐章写作')
  const target = page.getByLabel('全书目标字数')
  const weight = page.getByLabel('第一章 起雾 详略')
  await by('20%').click()
  const full = Number(await target.inputValue())
  await weight.selectOption('0')
  await expect(by('20%')).toHaveAttribute('aria-pressed', 'true')
  expect(Number(await target.inputValue())).toBeLessThan(full)
  await weight.selectOption('4')
  await expect(target).toHaveValue(String(full))
  await target.fill('240')
  await weight.selectOption('0')
  await expect(target).toHaveValue('240')
  await weight.selectOption('4')
  await expect(page.locator('.guide-ratios')).toContainText('自定义')
  await expect(by('20%')).toHaveAttribute('aria-pressed', 'false')
  await shot('plan')
  await by('生成全书').click()
  const leaves = page.locator('[data-guide-round]')
  await expect(leaves).toHaveCount(2, { timeout: 15000 })
  await expect(by('调整详略')).toBeEnabled()
  await by('标记段落').click()
  await expect(by('取消标记段落')).toBeVisible()
  await shot('book')
  await by('问本节').click()
  const box = page.getByLabel('向本节提问')
  await box.fill('小船怎样辨认方向？')
  await box.press('Enter')
  await expect(page.locator('.guide-side .answer').first()).toContainText('船员靠铃声')
  await box.fill('再举个例子')
  await box.press('Enter')
  await expect(page.locator('.guide-side .answer')).toHaveCount(2)
  await shot('chat')
  await by('阅读笔记').click()
  await expect(page.locator('.guide-side')).toContainText('小船怎样辨认方向')
  await expect(page.locator('.guide-side')).toContainText('再举个例子')
  await shot('notes')

  const filter = page.getByLabel('搜索阅读笔记')
  await filter.fill('再举个')
  await expect(page.locator('.guide-side article')).toHaveCount(1)
  await filter.clear()
  await by('关闭侧栏').click()
  await by('调整详略').click()
  await by('重写本章').click()
  await expect(by('调整详略')).toBeEnabled()
  await by('在原书中打开').click()
  await expect(page.locator('.prose').first()).toContainText('米拉')
  await by('Agent 阅读模式').click()
  await expect(leaves).toHaveCount(2)
  await app.close()
  await launch(root)
  await by('阅读 雾港试读').click()
  await by('Agent 阅读模式').click()
  await expect(leavesFor(page)).toHaveCount(2)
  await expect(by('取消标记段落')).toBeVisible()
  await by('阅读笔记').click()
  await expect(page.locator('.guide-side')).toContainText('再举个例子')
  expect(readFileSync(join(folder, '讲解进度.md'), 'utf8')).not.toContain('小船怎样辨认方向')
  expect(readFileSync(join(root, 'calls.txt'), 'utf8').match(/独立审校/g)?.length).toBe(3)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await expect
    .poll(() => page.evaluate(() => document.querySelector('.guide-room')!.scrollWidth <= window.innerWidth))
    .toBe(true)
  await shot('small')
})
function liveReading(root: string) {
  const snapshot = join(root, '桌面讨论', '当前阅读.json')
  return existsSync(snapshot) ? JSON.parse(readFileSync(snapshot, 'utf8')) : null
}
function leavesFor(p: Page) {
  return p.locator('[data-guide-round]')
}

test('原书和讲解独立记住位置，原书选文能反向定位到实际讲解', async () => {
  const root = await sample()
  const book = page.locator('.prose').first()
  await expect(book).toContainText('第一章')
  for (let i = 0; i < 5 && !(await book.innerText()).includes('第二章'); i++) {
    await by('下一页').click()
    await expect.poll(() => book.isVisible()).toBe(true)
  }
  await expect(book).toContainText('第二章')
  await by('Agent 阅读模式').click()
  await by('Claude').click()
  await by('全选').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled({ timeout: 15000 })
  await page.getByLabel('全书目标字数').fill('313')
  await page.getByLabel('第一章 起雾 详略').selectOption('0')
  await expect(page.locator('.guide-ch-row strong').nth(1)).toHaveText('313')
  await by('仅保存方案').click()
  await expect(by('仅保存方案')).toHaveCount(0)
  await by('原书').click()
  await expect(book).toContainText('第二章')
  await by('Agent 阅读模式').click()
  await expect(page.getByLabel('全书目标字数')).toHaveValue('313')
  expect(readFileSync(join(root, 'calls.txt'), 'utf8')).not.toContain('逐章写作')
  await page.getByLabel('第一章 起雾 详略').selectOption('2')
  await by('生成全书').click()
  await expect(leavesFor(page)).toHaveCount(2, { timeout: 15000 })
  await expect(by('调整详略')).toBeEnabled()
  await by('第一章 起雾').click()
  await expect
    .poll(() => liveReading(root))
    .toMatchObject({
      status: 'reading',
      kind: 'guide',
      guide: { chapterTitle: '第一章 起雾', roundTitle: '为什么把铃拴在岸边？' },
      passages: [{ text: '米拉把铜铃拴在码头的柱子上，等雾里的小船回来。' }],
    })
  await by('原书').click()
  await expect(book).toContainText('第二章')
  await expect.poll(() => liveReading(root)?.kind).toBe('source')
  await selectText('当灯塔的光被浓雾遮住')
  await by('选文更多操作').click()
  await by('查看对应讲解').click()
  const location = page.locator('.gp-index [aria-current=location]')
  await expect(location).toContainText('怎样才能听见归途')
  await expect
    .poll(() => liveReading(root))
    .toMatchObject({
      kind: 'guide',
      guide: { chapterTitle: '第二章 归航', roundTitle: '怎样才能听见归途？' },
      passages: [{ text: '当灯塔的光被浓雾遮住，米拉就摇响铜铃。' }],
    })
  await by('原书').click()
  await by('上一页').click()
  await expect(book).toContainText('第一章')
  await by('Agent 阅读模式').click()
  await expect(location).toContainText('怎样才能听见归途')
  await by('原书').click()
  await expect(book).toContainText('第一章')
})
test('选文、问答回链、按小节区分草稿、恢复追问、导出笔记', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await by('Claude').click()
  await by('全选').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled({ timeout: 15000 })
  await by('生成全书').click()
  await expect(leavesFor(page)).toHaveCount(2, { timeout: 15000 })
  await expect(by('调整详略')).toBeEnabled()
  await by('第一章 起雾').click()
  await by('提问').click()
  const box = page.getByLabel('向本节提问')
  await box.fill('只在第一章保留的草稿')
  await by('下一节').click()
  await by('另问当前小节').click()
  await expect(box).toHaveValue('')
  await box.fill('船靠什么靠岸？')
  await box.press('Enter')
  await expect(page.locator('.guide-side .answer')).toContainText('靠铃声')
  await page.locator('.guide-side .answer button').first().click()
  await expect(page.locator('.prose').first()).toContainText('米拉就摇响铜铃')
  await expect
    .poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0])))
    .toBe('当灯塔的光被浓雾遮住，米拉就摇响铜铃。')
  await expect(page.locator('.open-guide')).toContainText('返回对谈')
  await by('Agent 阅读模式').click()
  await expect(page.locator('.guide-q')).toContainText('船靠什么靠岸')
  await by('上一节').click()
  await by('另问当前小节').click()
  await expect(box).toHaveValue('只在第一章保留的草稿')
  await by('关闭侧栏').click()
  await by('查看原文').click()
  await page
    .locator('.gp-excerpt mark')
    .first()
    .evaluate((el) => {
      const range = document.createRange(),
        node = el.firstChild!
      const i = node.textContent!.indexOf('铜铃')
      range.setStart(node, i)
      range.setEnd(node, i + 2)
      const sel = getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
  await expect
    .poll(() => liveReading(root))
    .toMatchObject({
      kind: 'guide',
      guide: { text: '铜铃' },
      passages: [{ text: '铜铃' }],
    })
  expect(JSON.stringify(liveReading(root))).not.toMatch(/保留的草稿|船靠什么靠岸/)
  await by('标记选文').click()
  await by('阅读笔记').click()
  await expect(page.locator('.guide-note-filter')).toContainText('1 条标记')
  await expect(page.locator('.guide-quote').first()).toHaveText('铜铃')
  const path = join(root, '试读笔记.md')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as any
  }, path)
  await by('导出阅读笔记').click()
  await expect.poll(() => existsSync(path)).toBe(true)
  const md = readFileSync(path, 'utf8')
  expect(md).toContain('铜铃')
  expect(md).toContain('船靠什么靠岸')
  expect(md).toContain('yebian://read')
  expect(md).not.toContain('保留的草稿')
  expect(md).not.toContain('完整提问材料')
  expect(md).not.toContain('生活里的例子')
})
test('书架管理入口仅生成指定 EPUB，Codex 独立进程并行、暂停、跨启动续写及夜间核对原书', async () => {
  const root = fixtures.make('guide-epub-codex-')
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const cli =
    '#!' +
    process.execPath +
    '\n' +
    String.raw`
const fs=require('node:fs')
const out=(o)=>console.log(JSON.stringify(o))
const event=(method,fields)=>out({method,params:{threadId:'t',turnId:'u',...fields}})
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 const reply=result=>out({id,result})
 if(method==='initialize')reply({userAgent:'test'})
 if(method==='model/list')reply({data:[{isDefault:true,model:'fixture-model'}]})
 if(method==='thread/start')reply({thread:{id:'t',ephemeral:true},model:'fixture-model',modelProvider:'openai',instructionSources:[],isolatedDynamicTools:params.isolatedDynamicTools})
 if(method!=='turn/start')return
 const p=params.input[0].text
 const order=p.match(/"order":(\d+)/)?.[1]||'0'
 fs.appendFileSync(process.env.HOME+'/calls.txt',p.split('\n')[0]+' '+order+' '+process.pid+'\n')
 reply({turn:{id:'u'}})
 let result
 if(p.startsWith('页边·全书统筹'))result={summary:'一封没有邮票的信引人沿着旧桥寻找线索。',style:'故事线',glossary:[]}
 else if(p.startsWith('页边·独立审校'))result={ok:true}
 else if(p.startsWith('页边·阅读问答'))result='旧桥的北侧。[1]'
 else{
  const quote=JSON.parse(p.trim().split('\n').at(-1)).sources[0].text.trim().slice(0,30)
  const title=['','没有邮票的信','等待潮水退去','信纸上的折痕'][order]
  if(p.startsWith('页边·拆书分析'))result={summary:title,weight:3,topics:[{title:'线索',rounds:[title]}]}
  else {
   if(order!=='1'&&!fs.existsSync(process.env.HOME+'/resumed'))return
   result={rounds:[{title,topic:'线索',blocks:[{title:'从信封说起',text:['','信里奇怪的地方是写着收信人的名字，却没有邮票。它是由谁送来的？','退潮让原先藏在水下的日期露了出来。','纸上留下的折痕把信折成了一条小船。'][order],refs:[{n:1,quote}]}]}]}
  }
 }
 const text=typeof result==='string'?result:JSON.stringify(result)
 event('item/agentMessage/delta',{itemId:'msg',delta:text.slice(0,3)})
 event('item/completed',{item:{id:'msg',type:'agentMessage',text}})
 event('turn/completed',{turn:{id:'u',status:'completed'}})
})
`
  for (const name of ['codex', 'claude']) writeFileSync(join(bin, name), cli, { mode: 0o700 })
  await launch(root)
  const open = async () => {
    await by('管理 潮汐来信').click()
    await by('Agent 阅读模式').click()
  }
  await open()
  await by('全选').click()
  await expect(by('分析本书')).toBeVisible()
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await by('Codex').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeVisible({ timeout: 15000 })
  await expect(page.locator('.guide-ch-row')).toHaveCount(3)
  const projects = projectsWith(root, '目录.md')
  expect(projects).toHaveLength(1)
  const project = projects[0]
  expect(existsSync(join(project, '原书.epub'))).toBe(true)
  await lanes(2).click()
  await by('生成全书').click()
  await expect(by('阅读已完成章节')).toBeVisible({ timeout: 15000 })
  await expect(page.getByLabel('并发请求')).toContainText('2 / 2')
  await shot('parallel-writing')
  await by('阅读已完成章节').click()
  await expect(leavesFor(page)).toHaveCount(1)
  await by('提问').click()
  await page.getByLabel('向本节提问').fill('邮筒在哪里？')
  await by('发送提问').click()
  await expect(page.locator('.guide-side .answer')).toContainText('旧桥的北侧')
  await by('关闭侧栏').click()
  await by('拆书方案').click()
  await by('暂停').click()
  await expect(by('继续生成')).toBeEnabled()
  await page.evaluate(async () => window.reader.setting('prefs', { theme: 'dark' }))
  await app.close()
  writeFileSync(join(root, 'resumed'), 'ok')
  await launch(root)
  await expect(by('打开《潮汐来信》的 Agent 版')).toBeVisible({ timeout: 3000 })
  await expect(by('打开《看见一座城》的 Agent 版')).toHaveCount(0)
  await shot('shelf')
  await by('打开《潮汐来信》的 Agent 版').click()
  await expect(leavesFor(page)).toHaveCount(1)
  await by('拆书方案').click()
  await by('继续生成').click()
  await expect(leavesFor(page)).toHaveCount(3, { timeout: 15000 })
  await by('阅读笔记').click()
  await expect(page.locator('.guide-side')).toContainText('旧桥的北侧')
  await by('关闭侧栏').click()
  await expect(page.locator('.application')).toHaveAttribute('data-night', 'true')
  await by('查看原文').click()
  await expect(page.locator('.gp-excerpt').first()).toContainText('旧桥')
  await shot('epub')
  await by('在原书中打开').click()
  await expect(page.locator('.prose').first()).toContainText('渡船停航')
  const calls = readFileSync(join(root, 'calls.txt'), 'utf8').trim().split('\n')
  expect(calls.filter((s) => s.startsWith('页边·逐章写作 1 '))).toHaveLength(1)
  expect(calls.filter((s) => s.startsWith('页边·独立审校 '))).toHaveLength(3)
  expect(new Set(calls.map((s) => s.split(' ').at(-1))).size).toBe(calls.length)
})

test('目录可取消和只选一章，翻译 DeepSeek 试读后补齐，保留问答和标记', async () => {
  const root = await sample()
  const dir = join(root, '.claude', 'services', 'book-translate')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, '.env'),
    'DEFAULT_MODEL=deepseek/deepseek-v4.1-flash-test\nOPENROUTER_API_KEY=pretend-test-credential\nBBM_EXTRA_BODY={"reasoning":{"enabled":false}}\n',
  )
  await app.evaluate(() => {
    const calls: string[] = []
    ;(globalThis as any).guidePrompts = calls
    globalThis.fetch = async (input, opts) => {
      const body = JSON.parse(String(opts?.body))
      const p = body.messages[0].content
      if (
        String(input) !== 'https://openrouter.ai/api/v1/chat/completions' ||
        body.model !== 'deepseek/deepseek-v4.1-flash-test' ||
        body.reasoning.enabled !== false ||
        (opts?.headers as any).Authorization !== 'Bearer pretend-test-credential'
      )
        throw Error('wrong model contract')
      calls.push(p)
      const lines = p.trim().split('\n')
      let result: any
      if (p.startsWith('页边·阅读问答')) result = '钟声要能指向一个固定的位置。[1]'
      else if (p.startsWith('页边·全书统筹'))
        result = { summary: '雾里失去视线，人们怎样找到码头？', style: '故事线', glossary: ['声源定位'] }
      else if (p.startsWith('页边·独立审校')) result = { ok: true }
      else {
        const refs = JSON.parse(lines.at(-1)).sources
        const first = refs.some((s: any) => s.text.includes('第一章'))
        const title = first ? '把铃挂在哪里？' : '船员怎样靠岸？'
        const topic = '雾里的方向'
        const quote = first
          ? '米拉把铜铃拴在码头的柱子上，等雾里的小船回来。'
          : '当灯塔的光被浓雾遮住，米拉就摇响铜铃。'
        result = p.startsWith('页边·拆书分析')
          ? {
              summary: first ? '固定住铜铃才有方向。' : '铃声引导船只靠岸。',
              weight: 3,
              topics: [{ title: topic, rounds: [title] }],
            }
          : {
              rounds: [
                {
                  topic,
                  title,
                  blocks: [
                    {
                      title: '声源',
                      text: first
                        ? '米拉试出了声音的用处，也发现了它的局限。要找到码头，铃就得留在码头。'
                        : '归来的小船循声驶入港口。',
                      refs: [{ n: refs.find((s: any) => s.text.includes(quote)).n, quote }],
                    },
                  ],
                },
              ],
            }
      }
      return new Response(
        JSON.stringify({
          model: body.model,
          choices: [
            {
              finish_reason: 'stop',
              message: { content: typeof result === 'string' ? result : JSON.stringify(result) },
            },
          ],
        }),
      )
    }
  })
  const prompts = () => app.evaluate(() => (globalThis as any).guidePrompts as string[])
  await by('Agent 阅读模式').click()
  await expect(by('DeepSeek')).toBeVisible({ timeout: 3000 })
  await by('DeepSeek').click()
  await expect(page.locator('.guide-model')).toContainText('deepseek-v4.1-flash-test')
  await expect(page.locator('.guide-model')).not.toContainText('pretend-test-credential')
  await by('清空').click()
  await expect(page.locator('.guide-planner .primary')).toBeDisabled()
  await by('全选').click()
  const first = page.getByRole('checkbox', { name: '选择 第一章 起雾', exact: true })
  const second = page.getByRole('checkbox', { name: '选择 第二章 归航', exact: true })
  await first.uncheck()
  await expect(second).toBeChecked()
  await by('只选 第一章 起雾').click()
  await expect(second).not.toBeChecked()
  await expect(first).toBeChecked()
  expect(await prompts()).toEqual([])
  await shot('trial')
  await by('分析所选 1 章').click()
  await expect(by('生成所选 1 章')).toBeEnabled()
  expect((await prompts()).length).toBe(1)
  await shot('trial-plan')
  await by('生成所选 1 章').click()
  await expect(leavesFor(page)).toHaveCount(1)
  await expect(page.locator('.gp-index')).not.toContainText('第二章 归航')
  await by('标记段落').click()
  await by('问本节').click()
  await page.getByLabel('向本节提问').fill('米拉这样做是为什么？')
  await by('发送提问').click()
  await expect(page.locator('.guide-side .answer')).toContainText('固定的位置')
  await by('关闭侧栏').click()
  const trial = await prompts()
  expect(trial.length).toBe(4)
  expect(trial.join('')).not.toContain('第二章 归航')
  expect(trial.join('')).not.toContain('阿禾把桨')
  await expect(page.locator('.gp-foot')).toContainText('已写 1 / 2 章', { timeout: 1400 })
  await expect(page.locator('.gp-continue')).toContainText('第二章 归航')
  await shot('continue-here')
  await by('添加这一章').click()
  await shot('continue-next')
  await expect(second).toBeChecked()
  expect(await prompts()).toHaveLength(4)
  await by('继续阅读').click()
  await by('添加章节').click()
  await expect(first).toBeDisabled()
  await expect(first).toBeChecked()
  await expect(second).not.toBeChecked()
  await by('只加下一章').click()
  await expect(second).toBeChecked()
  await by('清空').click()
  await expect(first).toBeChecked()
  await expect(second).not.toBeChecked()
  await by('全选剩余').click()
  await shot('extend')
  await by('分析新增 1 章').click()
  await by('生成新增 1 章').click()
  await expect(leavesFor(page)).toHaveCount(2)
  await expect(by('取消标记段落')).toBeVisible()
  await by('阅读笔记').click()
  await expect(page.locator('.guide-side')).toContainText('米拉这样做')
  const calls = await prompts()
  expect(calls.filter((p) => p.startsWith('页边·拆书分析'))).toHaveLength(2)
  expect(calls.filter((p) => p.startsWith('页边·逐章写作'))).toHaveLength(2)
  expect(calls.filter((p) => p.startsWith('页边·独立审校'))).toHaveLength(2)
  expect(calls.slice(4).join('')).not.toContain('弟弟睁开眼睛')
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await app.close()
  await launch(root)
  await app.evaluate(() => {
    ;(globalThis as any).guidePrompts = []
    globalThis.fetch = async () => {
      ;(globalThis as any).guidePrompts.push('unexpected')
      throw Error('不应发送请求')
    }
  })
  await by('打开《雾港试读》的 Agent 版').click()
  await expect(leavesFor(page)).toHaveCount(2)
  await by('拆书方案').click()
  await expect(by('DeepSeek')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.guide-model')).toContainText('deepseek-v4.1-flash-test')
  await by('Claude').click()
  await lanes(2).click()
  await by('保存本书模型设置').click()
  await expect(by('保存本书模型设置')).toHaveCount(0)
  expect(await prompts()).toEqual([])
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await by('原书').click()
  await by('Agent 阅读模式').click()
  await by('拆书方案').click()
  await expect(by('Claude')).toHaveAttribute('aria-pressed', 'true')
  await expect(lanes(2)).toHaveAttribute('aria-pressed', 'true')
})
test('已分析全书可以只生成一章，关闭重进后再写其余章节', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await by('Claude').click()
  await by('全选').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled()
  await by('只生成 第一章 起雾').click()
  await expect(leavesFor(page)).toHaveCount(1)
  await app.close()
  await launch(root)
  await by('打开《雾港试读》的 Agent 版').click()
  await expect(page.locator('.gp-continue')).toContainText('第二章 归航')
  await expect(by('生成下一章')).toBeEnabled({ timeout: 1500 })
  await expect(page.locator('.gp-continue')).toContainText('Claude')
  await by('拆书方案').click()
  await by('继续生成').click()
  await expect(leavesFor(page)).toHaveCount(2)
  const calls = readFileSync(join(root, 'calls.txt'), 'utf8')
  expect(calls.match(/逐章写作/g)).toHaveLength(2)
  expect(calls.match(/拆书分析/g)).toHaveLength(2)
})

test('长目录夜间模式勾选、跳过简介和序、缺少配置时可恢复且选择不触发调用', async () => {
  const root = fixtures.make('guide-long-outline-')
  const { ZipWriter, Uint8ArrayWriter, TextReader } = await import('@zip.js/zip.js')
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const add = (name: string, text: string) => zip.add(name, new TextReader(text), { level: 0 })
  const xml = (body: string) =>
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>试读</title></head><body>' +
    body +
    '</body></html>'
  const titles = [
    '简介',
    '自序',
    '第一版序',
    '第二版序',
    '导言',
    '第一章 雾起之前',
    '第二章 看不见的码头',
    '第三章 铜铃与灯塔',
    '第四章 小船与海岸',
    '第五章 归航',
  ]
  const lengths = [2844, 3164, 30523, 79246, 92733, 170395, 255887, 400286, 493355, 310837]
  await add('mimetype', 'application/epub+zip')
  await add(
    'META-INF/container.xml',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  )
  await add(
    'nav.xhtml',
    xml(
      '<nav epub:type="toc"><ol>' +
        titles.map((t, i) => '<li><a href="c' + i + '.xhtml">' + t + '</a></li>').join('') +
        '</ol></nav>',
    ),
  )
  await add(
    'book.opf',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:page:fog-collection</dc:identifier><dc:title>雾港试读集</dc:title><dc:language>zh-CN</dc:language><dc:creator>页边试读</dc:creator></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
      titles
        .map((_, i) => '<item id="c' + i + '" href="c' + i + '.xhtml" media-type="application/xhtml+xml"/>')
        .join('') +
      '</manifest><spine>' +
      titles.map((_, i) => '<itemref idref="c' + i + '"/>').join('') +
      '</spine></package>',
  )
  for (const [i, t] of titles.entries()) {
    const body = '清晨的风吹散了海湾里的雾。'
      .repeat(Math.ceil(lengths[i] / 10))
      .slice(0, lengths[i] - t.replace(/\s/g, '').length)
    await add(
      'c' + i + '.xhtml',
      xml('<h1>' + t + '</h1><p>' + body.match(/.{1,640}/g)!.join('</p><p>') + '</p>'),
    )
  }
  const epub = join(root, '雾港试读集.epub')
  writeFileSync(epub, await zip.close())
  await launch(root)
  await page.evaluate(async () => window.reader.setting('prefs', { theme: 'dark' }))
  await app.close()
  await launch(root)
  await app.evaluate(({ dialog, BrowserWindow }, p) => {
    BrowserWindow.getAllWindows()[0].setSize(1304, 840)
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as any
  }, epub)
  await by('导入书籍').click()
  await by('管理 雾港试读集').click()
  await by('Agent 阅读模式').click()
  await expect(by('分析所选 1 章')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(1)
  await expect(page.getByRole('checkbox', { name: '选择 第一章 雾起之前' })).toBeChecked()
  await expect(page.locator('.guide-planner')).toContainText('先看方案', { timeout: 1200 })
  await shot('trial-default-long')
  await by('全选').click()
  await expect(by('分析本书')).toBeVisible()
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(10)
  await expect(page.locator('.guide-meta').first()).toContainText('1,839,270')
  await expect(page.locator('.guide-planner')).toContainText('先看方案', { timeout: 1400 })
  await expect(by('先试第一章')).toBeVisible({ timeout: 1350 })
  await by('先试第一章').click()
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(1)
  await expect(page.getByRole('checkbox', { name: '选择 第一章 雾起之前' })).toBeChecked()
  await by('撤销只选').click()
  await expect(page.locator('.guide-submit')).toContainText('10 章', { timeout: 1500 })
  await expect(page.locator('.guide-submit')).toContainText('1,839,270')
  await expect(page.locator('.guide-submit')).toContainText('分批')
  await by('DeepSeek').click()
  await expect(by('分析本书')).toBeDisabled()
  await expect(page.locator('.guide-translation')).toContainText('book-translate')
  await expect(page.locator('.guide-submit')).toContainText('改用')
  await expect(by('重新读取')).toBeInViewport({ ratio: 1 })
  expect((await by('重新读取').boundingBox())!.height).toBeGreaterThanOrEqual(32)
  await expect(page.getByRole('group', { name: '拆书并发' })).toBeInViewport({ ratio: 1, timeout: 1400 })
  await expect(page.locator('.guide-offline')).toHaveCSS('color', 'rgb(255, 167, 148)', { timeout: 1200 })
  await shot('deep-not-ready')
  const dir = join(root, '.claude', 'services', 'book-translate')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, '.env'),
    'DEFAULT_MODEL=deepseek/deepseek-v4.1-flash-1214\nOPENROUTER_API_KEY=test-only-local-setting\n',
  )
  await by('重新读取').click()
  await expect(by('分析本书')).toBeEnabled()
  await by('去掉简介和序').click()
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(6)
  await expect(page.getByRole('checkbox', { name: '选择 导言' })).toBeChecked()
  await expect(page.locator('.guide-estimate')).toContainText('1,723,493')
  await expect(automatic(4)).toHaveAttribute('aria-pressed', 'true')
  await shot('scope-dark')
  await by('只选 第一章 雾起之前').click()
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(1)
  await expect(page.locator('.guide-estimate')).toContainText('34,079')
  await by('撤销只选').click()
  await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(6)
  await by('只选 第一章 雾起之前').click()
  await expect(page.locator('.guide-estimate')).toContainText('34,079')
  await shot('one-dark')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '.guide-room,.guide-planner,.guide-planner aside,.guide-toc,.guide-engines,.guide-parallel',
          ),
        ).every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
    )
    .toBe(true)
  const action = await by('分析所选 1 章').boundingBox()
  expect(action!.y + action!.height).toBeLessThan(580)
  await expect(lanes(4)).toBeInViewport()
  await expect(page.locator('.guide-privacy')).toBeInViewport({ ratio: 0.98, timeout: 1500 })
  await shot('parallel-small-dark')
  await shot('scope-small')
  await by('全选').click()
  await by('清空').click()
  await expect(page.locator('.guide-planner .primary')).toBeDisabled()
  expect(projectsWith(root, '目录.md')).toEqual([])
})

test('新书首先试读正文，搜索不改变选章，小窗操作不滚动，笔记覆盖时不挤压正文', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await by('Claude').click()
  await expect(by('分析所选 1 章')).toBeVisible({ timeout: 2600 })
  const selection = page.locator('.guide-pick-row input:checked')
  await expect(selection).toHaveCount(1)
  await expect(page.getByLabel('选择 第一章 起雾')).toBeChecked()
  const field = page.getByRole('searchbox', { name: '查找章节' })
  await expect(field).toBeVisible()
  await expect(page.locator('img.guide-art')).toBeInViewport()
  await expect(page.locator('.guide-model summary').first()).toContainText(/opus.*(max|最高)/i, {
    timeout: 1300,
  })
  await expect
    .poll(() => page.locator('img.guide-art').evaluate((e: HTMLImageElement) => e.naturalWidth))
    .toBeGreaterThan(500)
  await shot('editorial-scope')
  await field.fill('归航')
  await expect(page.locator('.guide-pick-row')).toHaveCount(1)
  await expect(page.locator('.guide-planner')).toContainText('另有 1 章已选')
  await by('只选 第二章 归航').click()
  await field.press('Escape')
  await expect(page.locator('.guide-pick-row')).toHaveCount(2)
  await expect(page.getByLabel('选择 第二章 归航')).toBeChecked()
  await by('全选').click()
  expect(existsSync(join(root, 'calls.txt'))).toBe(false)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled({ timeout: 16000 })
  await page.getByLabel('全书目标字数').fill('1')
  await expect(page.locator('.guide-submit')).toContainText('至少 2 字')
  await shot('editorial-warning')
  await page.getByLabel('全书目标字数').fill('240')
  await expect(by('生成全书')).toBeInViewport({ ratio: 0.99 })
  await expect(by('仅保存方案')).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator('.guide-ratios [aria-pressed=true]')).toHaveCount(0)
  await shot('editorial-plan-small')
  await by('生成全书').click()
  await expect(by('阅读笔记')).toBeVisible({ timeout: 16000 })
  const width = () =>
    page
      .locator('.guide-body')
      .locator('.gp-main')
      .first()
      .evaluate((e) => e.getBoundingClientRect().width)
  const before = await width()
  await by('阅读笔记').click()
  await expect(page.getByLabel('笔记侧栏')).toBeVisible()
  await expect.poll(width).toBe(before)
  await shot('editorial-drawer')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('笔记侧栏')).toHaveCount(0)
  await expect(by('阅读笔记')).toBeFocused()
  await by('调整详略').click()
  await expect(by('重写本章')).toBeInViewport({ ratio: 0.99 })
  await page.locator('.guide-depth summary').first().click()
  await shot('editorial-depth')
  await expect(page.getByText('审校通过后替换讲解，保留标记和问答。')).toBeInViewport({
    ratio: 1,
    timeout: 1300,
  })
  await page.locator('.guide-depth').getByRole('button', { name: '35%' }).click()
  await expect(page.locator('.guide-depth').getByRole('button', { name: '35%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(by('重写本章')).toBeInViewport({ ratio: 0.99 })
  await by('取消').click()
  await by('阅读笔记').click()
  await page.getByLabel('笔记侧栏').getByRole('button', { name: '问本节' }).click()
  await page.getByLabel('向本节提问').fill('留着这条问题')
  await by('目录').click()
  await expect(page.getByLabel('搜索章节、概念')).toBeVisible()
  await expect(page.getByLabel('对谈侧栏')).toHaveCount(0)
  await shot('editorial-contents')
  await by('收起目录').click()
  await by('提问').click()
  await expect(page.getByLabel('向本节提问')).toHaveValue('留着这条问题')
  await by('关闭侧栏').click()
  const progress = page.locator('.gp-line')
  await expect(progress).toHaveAttribute('aria-valuenow', '0', { timeout: 1400 })
  const box = page.locator('.gp-paper')
  await box.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(progress).toHaveAttribute('aria-valuenow', '100', { timeout: 1200 })
})
test('在末章按已确认的拆书方案再写一章，标明模型、目标字数，只补一次', async () => {
  const root = await sample()
  await by('Agent 阅读模式').click()
  await by('Claude').click()
  await by('全选').click()
  await by('分析本书').click()
  await expect(by('生成全书')).toBeEnabled()
  await by('只生成 第一章 起雾').click()
  await expect(leavesFor(page)).toHaveCount(1)
  const next = page.locator('.gp-continue')
  await expect(next).toContainText('第二章 归航')
  await expect(next).toContainText(/Claude.*\d+ 字/, { timeout: 1500 })
  await expect(by('生成下一章')).toBeEnabled({ timeout: 1300 })
  const spend = next.locator('small').filter({ hasText: /Claude.*\d+ 字.*额度/ })
  await expect(spend).toHaveCount(1, { timeout: 1000 })
  const bounds = await by('生成下一章').boundingBox()
  const details = await spend.boundingBox()
  expect(details!.y + details!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height)
  await page.locator('.gp-paper').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(spend).toBeInViewport({ ratio: 0.99 })
  await expect(by('生成下一章')).toBeInViewport({ ratio: 0.99 })
  await shot('direct-next')
  await page.setViewportSize({ width: 820, height: 580 })
  await page.locator('.gp-paper').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(spend).toBeInViewport({ ratio: 0.99 })
  await expect(by('生成下一章')).toBeInViewport({ ratio: 0.99 })
  expect(await next.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await shot('direct-next-small')
  await by('生成下一章').click()
  await expect(leavesFor(page)).toHaveCount(2)
  await expect(next).toHaveCount(0)
  const calls = readFileSync(join(root, 'calls.txt'), 'utf8')
  expect(calls.match(/逐章写作/g)).toHaveLength(2)
  expect(calls.match(/独立审校/g)).toHaveLength(2)
  expect(calls.match(/拆书分析/g)).toHaveLength(2)
})
