import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { addMaterial, addTurn, child, here, newSpace } from '../src/core/learning'
import { refOf } from '../src/core/learning-graph'

const folders = new FixtureFolders()
let app: ElectronApplication, page: Page, root: string
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
const field = (name: string) => page.getByRole('textbox', { name, exact: true })
const calls = () => app.evaluate(() => (globalThis as any).requests as string[])
const boot = async () => {
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio', '--disable-background-networking', '--disable-component-update'],
    env: {
      HOME: root,
      MARGINALIA_TEST: root,
      TMPDIR: root,
      LANG: 'zh_CN.UTF-8',
      PATH: join(root, '.local/bin') + ':/usr/bin:/bin:/usr/sbin:/sbin',
    },
  })
  page = await app.firstWindow()
  await expect(by('导入书籍')).toBeVisible({ timeout: 18000 })
  await app.evaluate(({ ipcMain, session, shell, app }) => {
    if (app.getPath('userData') !== process.env.MARGINALIA_TEST) throw Error('未进入临时书库')
    const f = globalThis as any
    f.requests = []
    f.requestIds = []
    f.stopped = []
    f.replies = new Map()
    const deny = async () => {
      throw Error('本地测试禁止外部调用')
    }
    globalThis.fetch = deny
    shell.openExternal = deny
    shell.openPath = deny
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['https://*/*', 'http://*/*', 'ws://*/*', 'wss://*/*'] },
      (_d, reply) => reply({ cancel: true }),
    )
    const replace = (name: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, handler)
    }
    for (const k of ['warm', 'speech', 'scanBook', 'ocr']) replace(k, () => {})
    const state = { available: true, loggedIn: true, version: '1.0.0' }
    replace('status', () => ({ codex: state, claude: state }))
    replace('modelCatalog', () => [])
    replace('stop', (_e, id) => {
      f.stopped.push(id)
    })
    replace('ask', (e, r) => {
      f.requests.push(r.prompt)
      f.requestIds.push(r.id)
      f.replies.set(r.id, (reply: object) => e.sender.send('reply', { ...reply, id: r.id }))
    })
  })
}
test.beforeEach(async () => {
  root = folders.make('yb-study-view-')
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['claude', 'codex'])
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 76\n', { mode: 0o700 })
  await boot()
})
test.afterEach(async () => {
  if (app) await app.close()
  folders.clean()
})
const compact = async () =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
const finish = () =>
  app.evaluate(() => {
    const f = globalThis as any
    f.replies.get(f.requestIds.at(-1))({ done: true, error: '测试请求未能完成。' })
  })
const prompt = '海雾中怎样辨认方向？'
async function enter(branch = false) {
  const s = newSpace('航海笔记')
  const n = here(s)
  const t = addTurn(n, '航标是什么？', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '航标用来指路。\n\n'.repeat(80)
  if (branch) child(s, n.id, { at: t.id }, '海雾中的方向')
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  await expect(field('输入问题')).toBeVisible()
}
async function ask(i: number) {
  await field('输入问题').fill(prompt + i)
  await by('发送问题').click()
  await expect.poll(async () => (await calls()).length).toBe(i)
}
const transcript = () => page.locator('.learn-transcript')
const shot = (file: string) =>
  page.screenshot({ path: test.info().outputPath(file + '.png'), scale: 'css', animations: 'disabled' })
test('小窗保留阅读空间，优先显示当前分支，也可回看历史与对读', async () => {
  await enter(true)
  await by('分屏与外观').click()
  await by('上下分屏').click()
  await by('完成').click()
  await compact()
  await expect
    .poll(() => transcript().evaluate((el) => el.clientHeight), { timeout: 1400 })
    .toBeGreaterThanOrEqual(320)
  await expect(page.locator('.learn-local .learn-subject')).toBeInViewport({ ratio: 1 })
  await shot('compact')
  await expect(page.locator('.learn-thread .learn-ancestors .answer').last()).not.toBeInViewport()
  await expect(field('输入问题')).toHaveAttribute('placeholder', /海雾中的方向/)
  await by('查看上级记录').click()
  await expect(page.locator('.learn-thread .learn-ancestors .learn-question')).toBeInViewport()
  await by('回到当前问题').click()
  await by('查看原文').click()
  await expect(page.locator('.learn-paper .answer').first()).toBeInViewport()
  await by('当前问题').click()
  await expect(field('输入问题')).toBeInViewport()
})
test('错误跟随最新消息，停止用中性状态，回看旧回答时保留位置', async () => {
  await compact()
  await enter()
  await ask(1)
  await expect(by('停止生成')).toBeVisible()
  await finish()
  await expect(page.locator('.learn-thread')).toContainText('测试请求未能完成')
  await shot('error')
  await expect(page.locator('.learn-thread [role=alert]')).toBeInViewport({ ratio: 1, timeout: 1600 })
  await expect(by('重新编辑')).toBeInViewport({ ratio: 1 })
  await ask(2)
  await by('停止生成').click()
  await expect
    .poll(() =>
      app.evaluate(() => {
        const f = globalThis as any
        return f.stopped.length === 1 && f.stopped[0] === f.requestIds[1]
      }),
    )
    .toBe(true)
  await shot('paused')
  await expect(page.locator('.learn-local [role=status]')).toContainText('已停止生成')
  await expect(page.locator('.learn-marker[title="已停止"]').first()).toBeVisible()
  await expect(page.locator('.learn-legend .learn-paused-key')).toBeVisible({ timeout: 1000 })
  await expect(page.locator('.learn-local [role=alert]')).toHaveCount(1)
  await ask(3)
  await app.evaluate(() => {
    const f = globalThis as any
    const late = f.replies.get(f.requestIds[1])
    late({ replace: '第二问停止后的正文' })
    late({ done: true, error: '第二问停止后的错误' })
    f.replies.get(f.requestIds[2])({ delta: '第三问的当前内容' })
  })
  await expect(page.locator('.learn-local .answer').last()).toContainText('第三问的当前内容')
  await expect(page.locator('.learn-local')).not.toContainText('第二问停止后的')
  await expect(page.locator('.learn-paused')).toContainText('已停止生成')
  await expect(by('停止生成')).toBeVisible()
  await transcript().evaluate((el) => (el.scrollTop = 42))
  await expect(by('最新回答')).toBeVisible()
  await finish()
  await expect(by('生成失败 · 查看')).toBeInViewport()
  expect(await transcript().evaluate((el) => el.scrollTop)).toBe(42)
  await by('生成失败 · 查看').click()
  await expect(page.locator('.learn-thread [role=alert]').last()).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const turns = (await window.reader.learning())[0].nodes[0].turns
        return turns.slice(-2).map((t) => [t.answer, t.error])
      }),
    )
    .toEqual([
      ['', '已停止生成。'],
      ['第三问的当前内容', '测试请求未能完成。'],
    ])
  expect(await calls()).toHaveLength(3)
})
test('长材料核对时首屏显示问题、去向、材料名和联网范围，回车默认返回编辑', async () => {
  await compact()
  await by('Agent 学习模式').click()
  await by('添加材料').click()
  await page.locator('input[aria-label="导入材料文件"]').setInputFiles({
    name: '雾航指南.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('海雾笼罩灯塔。'.repeat(1800)),
  })
  await expect(field('材料正文')).toHaveValue(/海雾/)
  await by('使用这份材料').click()
  await by('模型设置').click()
  await page.getByText('发送前总是预览', { exact: true }).click()
  await by('完成').click()
  await field('第一个问题').fill(prompt)
  await field('第一个问题').press('Enter')
  const summary = page.locator('dialog .learn-request')
  await shot('preview')
  await expect(summary).toBeInViewport({ ratio: 1, timeout: 1400 })
  await expect(summary).toContainText(prompt)
  await expect(summary).toContainText(/Codex|Claude/)
  await expect(summary).toContainText('雾航指南')
  await expect(summary).toContainText('联网')
  const length = (await page.locator('.learn-raw').innerText()).length
  await expect(summary).toContainText(length.toLocaleString() + ' 字符', { timeout: 1400 })
  await expect(by('确认发送')).toBeInViewport({ ratio: 1 })
  await expect(by('继续编辑')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field('第一个问题')).toHaveValue(prompt)
  expect(await calls()).toHaveLength(0)
})
test('已载入的本地文件标明副本，收起再打开仍可核对', async () => {
  await by('Agent 学习模式').click()
  await by('添加材料').click()
  await page.locator('input[aria-label="导入材料文件"]').setInputFiles({
    name: '雾航指南.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('海雾笼罩灯塔。'),
  })
  await expect(field('材料正文')).toHaveValue(/海雾/)
  await expect(by('打开文件')).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 })
  await expect(page.locator('dialog')).toContainText('编辑不会修改原文件')
  await field('材料正文').fill('海雾散去。')
  await by('书架章节').click()
  await by('粘贴文字').click()
  await expect(field('材料正文')).toHaveValue('海雾散去。')
  await shot('file')
})
test('同名材料、引用分开显示，关联名称有标签，预览保留已选范围和完整元数据', async () => {
  const s = newSpace('航海笔记')
  const n = here(s)
  addMaterial(s, n, { title: '航海笔记', text: '船夫看到了灯塔的光。' })
  const t = addTurn(n, '灯塔是什么？', { provider: 'codex', model: '' })
  t.answer = '灯塔用来指路。'
  t.state = 'done'
  const target = child(s, n.id, { at: t.id }, '远航')
  target.refs = [refOf(s, n)]
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  await expect(page.locator('.learn-attachments')).toContainText('材料', { timeout: 1000 })
  await expect(page.locator('.learn-attachments')).toContainText('引用对谈')
  await by('关联问题').click()
  await expect(field('搜索空间、问题和回答')).toBeFocused()
  await expect(page.locator('dialog')).toContainText('关系名称（可选）')
  await page.keyboard.press('Escape')
  await by('学习笔记').click()
  await by('预览导出').click()
  await expect(by('仅当前')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.learn-export details')).toContainText('pending-distill')
  await expect(page.locator('.learn-export .learn-raw')).not.toContainText('pending-distill')
  await expect(page.locator('.learn-export')).toContainText('未提问')
  await expect(page.locator('.learn-export')).toContainText('暂无问答', { timeout: 1200 })
  await expect(page.locator('.learn-export')).toContainText('Marginalia / 学习记录 / 远航')
  await by('整张导图').click()
  await expect(by('整张导图')).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('checkbox').first().uncheck()
  await expect(page.locator('.learn-export')).toContainText('自定义')
  await shot('export')
  expect(await calls()).toHaveLength(0)
})
test('宽屏专注阅读收束行长，输写宽度同步，字号调整可在窗口内直接试读', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1340, 870))
  await enter()
  await by('专注对谈').click()
  const width = async (selector: string) =>
    page.locator(selector).evaluate((el) => el.getBoundingClientRect().width)
  const line = await width('.learn-local')
  expect(line).toBeLessThanOrEqual(761)
  expect(Math.abs(line - (await width('.learn-input')))).toBeLessThan(3)
  await by('分屏与外观').click()
  const sample = page.locator('.learn-look-sample p').first()
  await expect(sample).toBeInViewport()
  const old = await sample.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  await page.getByRole('slider', { name: '学习字号' }).press('ArrowRight')
  expect(await sample.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(old + 1)
  await shot('type')
})
test('手动重试沿用最后一次请求，保留输入框，始终预览时不能直接重发', async () => {
  await enter()
  await ask(1)
  await finish()
  await field('输入问题').fill('请保留这份草稿')
  await by('重试').click({ timeout: 1500 })
  await expect.poll(async () => (await calls()).length).toBe(2)
  const [a, b] = await calls()
  expect(a).toBe(b)
  await by('停止生成').click()
  await expect(field('输入问题')).toHaveValue('请保留这份草稿')
  await expect(by('重新生成')).toBeVisible()
  await by('模型设置').click()
  await page.getByText('发送前总是预览', { exact: true }).click()
  await by('完成').click()
  await expect(by('重新生成')).toHaveCount(0)
  expect(await calls()).toHaveLength(2)
})

test('重新编辑不会静默替换空草稿里的引用，取消时保留新材料', async () => {
  const s = newSpace('海上航线')
  const rootNode = here(s)
  const t = addTurn(rootNode, '离港了吗', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '注意潮水。'
  const n = child(s, rootNode.id, { at: t.id }, '航向')
  const failed = addTurn(n, '上次的问题', { provider: 'codex', model: '' })
  failed.state = 'error'
  failed.error = '上次生成失败'
  n.refs = [refOf(s, rootNode)]
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  const box = field('输入问题')
  await expect(box).toHaveValue('')
  await expect(page.locator('.learn-attachments')).toContainText('海上航线')
  await page.evaluate(() => {
    window.confirm = () => false
  })
  await by('重新编辑').click()
  await expect(box).toHaveValue('')
  await expect(page.locator('.learn-attachments')).toContainText('海上航线')
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('重新编辑').click()
  await expect(box).toHaveValue('上次的问题')
  await expect(page.locator('.learn-attachments')).toHaveCount(0)
  expect(await calls()).toEqual([])
})

test('超长粘贴在浏览器截断前被拒绝，首问和追问保留草稿', async () => {
  const check = async (name: string) => {
    const box = field(name)
    await box.fill('留住原稿')
    const rejected = await box.evaluate((el) => {
      const data = new DataTransfer()
      data.setData('text/plain', '字'.repeat(23001))
      return !el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    })
    expect(rejected).toBe(true)
    await expect(box).toHaveValue('留住原稿')
    await expect(page.getByText(/本次未粘贴/).first()).toBeVisible()
  }
  await by('Agent 学习模式').click()
  await check('第一个问题')
  await field('第一个问题').press('Enter')
  await expect(by('停止生成')).toBeVisible()
  await expect.poll(async () => (await calls()).length).toBe(1)
  await finish()
  await expect(by('重新编辑')).toBeVisible()
  await check('输入问题')
  expect(await calls()).toHaveLength(1)
})
