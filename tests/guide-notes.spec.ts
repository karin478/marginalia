import { test, expect, _electron as electron } from '@playwright/test'
import { join, resolve } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { Guide, GuideCommand, GuideTurn } from '../src/core/guide'
import { FixtureFolders } from './fixture-folders'

const lines = ['米拉把铜铃拴在码头的柱子上。', '隔着雾，灯光照不远。', '听见铃声，小船慢慢靠向了岸边。']
const original = ['第一章 起雾', ...lines].join('\n')
const refs = lines.map((text, i) => ({
  text,
  section: 0,
  title: '第一章 · 第 ' + (i + 1) + ' 段',
  start: original.indexOf(text),
  end: original.indexOf(text) + text.length,
}))
const focus = {
  key: 'c1:r1:r',
  chapter: 'c1',
  round: 'r1',
  title: '雾里如何分辨方向',
  text: '固定在岸边的钟声给了船员一个参照点。',
  refs,
}
const turn = (id: string, created: number, question: string, answer: string, parent?: string): GuideTurn => ({
  ...focus,
  id,
  created,
  parent,
  question,
  answer,
  model: 'test',
  context: '只在完整提问材料中显示',
})
const guide: Guide = {
  book: 'x',
  title: '雾港笔记',
  updated: 1,
  choice: { provider: 'codex', model: '' },
  chapters: [
    {
      source: { id: 'c1', title: '第一章 起雾', first: 0, last: 0, from: 0, chars: original.length },
      rounds: [
        {
          id: 'r1',
          topic: '灯光与钟声',
          title: focus.title,
          concepts: [],
          blocks: [{ title: '固定的声源', text: focus.text, refs: [refs[0], refs[2]] }],
        },
      ],
    },
  ],
  marks: [{ ...focus, created: 1 }],
  turns: [
    turn('a', 2, '小船怎么知道岸在哪边？', '顺着铃声就能找到码头。[3]'),
    turn('b', 3, '举个生活里的例子？', '想象朋友在车站门口喊你的名字。'.repeat(22) + '这就是听觉定位。', 'a'),
    turn('c', 4, '那雾散了呢？', '雾散后，可以看灯塔。', 'a'),
  ],
}
test('笔记按对谈合并，分支搜索保留首问和原编号，继续时只恢复对应支线', async () => {
  const fixtures = new FixtureFolders()
  const root = fixtures.make('yebian-guide-notes-')
  const book = join(root, '雾港笔记.txt')
  writeFileSync(book, original)
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  const errors: string[] = []
  try {
    const page = await app.firstWindow()
    page.on('pageerror', (e) => errors.push(e.message))
    const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
    await app.evaluate(
      ({ ipcMain, dialog }, { book, guide }) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [book] })) as any
        for (const key of ['guide', 'guidePosition', 'modelCatalog']) ipcMain.removeHandler(key)
        ipcMain.handle('modelCatalog', () => [])
        ipcMain.handle('guidePosition', () => undefined)
        ipcMain.handle('guide', (_e, id, cmd: GuideCommand) => {
          if (cmd.type !== 'get') throw Error('测试仅允许读取模拟笔记')
          return { guide: { ...guide, book: id }, active: [] }
        })
      },
      { book, guide },
    )
    await by('导入书籍').click()
    await by('阅读 雾港笔记').click()
    await by('Agent 阅读模式').click()
    await by('阅读笔记').click()
    const notes = page.getByLabel('笔记侧栏')
    const rows = notes.locator('article')
    const search = notes.getByLabel('搜索阅读笔记')
    const shot = async (label: string) => {
      mkdirSync('artifacts', { recursive: true })
      await page.screenshot({
        path: resolve('artifacts/guide-notes-' + label + '.png'),
        animations: 'disabled',
        scale: 'css',
      })
    }
    await expect(notes).toContainText('小船怎么知道岸在哪边')
    await expect(rows).toHaveCount(2, { timeout: 2000 })
    await expect.soft(notes).toContainText('1 组对谈，3 条问答', { timeout: 1000 })
    await expect(notes).toContainText('1 条标记')
    await expect(notes.locator('.answer').first()).toContainText('顺着铃声')
    await expect(notes).toContainText('分支 1')
    await expect(notes).toContainText('分支 2')
    await expect(notes.getByRole('button', { name: '继续这条对谈' })).toHaveCount(1)
    await shot('grouped')
    await notes.getByRole('button', { name: '标记', exact: true }).click()
    await expect(rows).toHaveCount(1)
    await expect(by('就此提问')).toBeVisible()
    await expect(by('取消标记')).toBeVisible()
    await search.fill('没有这个词')
    await expect(notes).toContainText('没有匹配')
    await by('清除搜索').click()
    await notes.getByRole('button', { name: '问答', exact: true }).click()
    await expect(rows).toHaveCount(1)
    await expect(notes.getByLabel('继续位置')).toHaveValue('c')
    await notes.getByLabel('继续位置').selectOption('a')
    await search.fill('雾散')
    await expect.soft(notes.getByLabel('继续位置')).toHaveValue('c', { timeout: 1000 })
    await search.clear()
    await notes.getByText('举个生活里的例子？', { exact: true }).click()
    await expect.soft(notes.getByLabel('继续位置')).toHaveValue('b', { timeout: 1000 })
    await by('展开完整回答').click()
    await expect(notes).toContainText('听觉定位')
    await by('收起回答').click()
    await search.fill('听觉定位')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('小船怎么知道岸在哪边')
    await expect(rows).not.toContainText('那雾散了呢')
    await expect(notes.getByLabel('继续位置')).toHaveValue('b')
    await expect(notes.locator('.answer').last()).toContainText('听觉定位')
    await search.fill('雾散')
    await expect(notes.getByLabel('继续位置')).toHaveValue('c')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
    await page.locator('.application').evaluate((el) => {
      el.setAttribute('data-theme', 'dark')
      el.setAttribute('data-night', 'true')
    })
    await expect(page.locator('.application')).toHaveCSS('color-scheme', 'dark')
    await expect.poll(() => notes.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect
      .poll(() => notes.locator('.guide-side-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true)
    await shot('filtered-night')
    await by('继续这条对谈').click()
    await expect(page.locator('.guide-q')).toHaveText(['小船怎么知道岸在哪边？', '那雾散了呢？'])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1160, 900))
    const first = page.locator('.guide-side article').first()
    await first.locator('.guide-evidence > summary').click()
    await expect(first).toContainText('回答引用 · 1')
    await expect(first).toContainText('其余检索材料 · 2')
    await expect(first.locator('.guide-evidence button').first()).toContainText('[3]')
    await first.getByText('其余检索材料', { exact: false }).first().click()
    await expect(first.locator('.guide-evidence button').last()).toContainText('[2]')
    await page.locator('.guide-side-scroll').evaluate((el) => el.scrollTo(0, 0))
    await page.getByLabel('向本节提问').fill('雾散了以后怎么听？')
    await shot('sources')
    await first.locator('.guide-evidence button').first().click()
    await expect(page.locator('.prose').first()).toContainText('听见铃声')
    await expect
      .poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0])), {
        timeout: 1700,
      })
      .toBe(lines[2])
    await expect(page.locator('.open-guide')).toContainText('返回对谈', { timeout: 1400 })
    await expect(page.locator('.compose textarea')).toBeHidden({ timeout: 1300 })
    await shot('source-return')
    await by('Agent 阅读模式').click()
    await expect(page.locator('.guide-q')).toHaveText(['小船怎么知道岸在哪边？', '那雾散了呢？'])
    await expect(page.getByLabel('向本节提问')).toHaveValue('雾散了以后怎么听？')
    await expect(page.locator('.guide-side article').first().locator('.guide-evidence')).toHaveAttribute(
      'open',
      '',
    )
    await shot('restored-chat')
    await expect(
      page.locator('.guide-side article').first().locator('.guide-evidence details').first(),
    ).toHaveAttribute('open', '', { timeout: 1400 })
    await by('阅读笔记').click()
    await page.getByLabel('搜索阅读笔记').fill('雾散')
    await page.locator('.guide-side .guide-evidence').first().locator('summary').first().click()
    await page.locator('.guide-side .guide-evidence').first().locator('button').first().click()
    await expect(page.locator('.open-guide')).toContainText('返回笔记')
    await by('Agent 阅读模式').click()
    await expect(page.getByLabel('搜索阅读笔记')).toHaveValue('雾散')
    await search.clear()
    await notes.getByText('举个生活里的例子？', { exact: true }).click()
    await by('展开完整回答').click()
    const followEvidence = notes.locator('.guide-evidence[data-turn="b"]')
    await followEvidence.locator('summary').first().click()
    await followEvidence.getByText('检索材料 · 3 处', { exact: true }).click()
    await followEvidence.locator('button').first().click()
    await expect(page.locator('.open-guide')).toContainText('返回笔记')
    await by('Agent 阅读模式').click()
    await expect(notes.getByLabel('继续位置')).toHaveValue('b', { timeout: 1500 })
    await expect(followEvidence).toHaveAttribute('open', '', { timeout: 1300 })
    await expect(followEvidence.locator('details').first()).toHaveAttribute('open', '')
    await expect(by('收起回答')).toHaveCount(1)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    fixtures.clean()
  }
})

test('首次读取允许连续重试，标记立即响应只提交一次，停止提问不覆盖草稿', async () => {
  const fixtures = new FixtureFolders()
  const root = fixtures.make('yebian-guide-again-')
  const book = join(root, '雾港笔记.txt')
  writeFileSync(book, original)
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
    await app.evaluate(
      ({ ipcMain, dialog }, { book, guide }) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [book] })) as any
        for (const key of ['guide', 'guidePosition', 'modelCatalog']) ipcMain.removeHandler(key)
        ipcMain.handle('modelCatalog', () => [])
        ipcMain.handle('guidePosition', () => undefined)
        const audit = { get: 0, mark: 0, ask: 0, stopped: 0 }
        let stop: () => void = () => {}
        Object.assign(globalThis, { audit })
        ipcMain.handle('guide', async (_e, id, cmd: GuideCommand) => {
          if (cmd.type === 'get' && ++audit.get < 3) throw Error('暂时读不到讲解 ' + audit.get)
          if (cmd.type === 'mark') {
            const n = ++audit.mark
            await new Promise((resolve) => setTimeout(resolve, 540))
            if (n === 2) throw Error('磁盘暂不可写')
            guide.marks.push({ ...cmd.focus, created: 8 })
            return { guide: { ...guide, book: id }, active: [], fileError: '已保存标记，目录同步待重试' }
          }
          if (cmd.type === 'ask') {
            audit.ask++
            await new Promise<void>((resolve) => {
              stop = resolve
            })
            throw Error('已停止回答。')
          }
          if (cmd.type === 'stopAnswer') {
            audit.stopped++
            stop()
          }
          return { guide: { ...guide, book: id }, active: [] }
        })
      },
      { book, guide },
    )
    await by('导入书籍').click()
    await by('阅读 雾港笔记').click()
    await by('Agent 阅读模式').click()
    await by('重试').click()
    await expect(page.locator('.guide-center')).toContainText('暂时读不到讲解 2', { timeout: 1400 })
    await by('重试').click()
    const active = page.locator('.gp-mark[aria-pressed=true]')
    const mark = page.locator('.gp-mark[aria-pressed=false]').first()
    await mark.waitFor()
    const before = await active.count()
    const name = await mark.getAttribute('aria-label')
    expect(
      await mark.evaluate((el) => {
        const b = el as HTMLButtonElement
        b.click()
        b.click()
        return new Promise((resolve) => requestAnimationFrame(() => resolve(el.getAttribute('aria-pressed'))))
      }),
    ).toBe('true')
    await expect.poll(() => app.evaluate(() => (globalThis as any).audit.mark)).toBe(1)
    await page.waitForTimeout(620)
    await expect(by('取消' + name)).toBeVisible()
    await expect(page.locator('.guide-warning')).toContainText('目录同步待重试', { timeout: 1400 })
    expect(await app.evaluate(() => (globalThis as any).audit)).toMatchObject({ mark: 1, get: 3 })
    await mark.click()
    await expect(page.locator('.guide-warning')).toContainText('磁盘暂不可写')
    await expect(active).toHaveCount(before + 1)
    await by('提问').click()
    const draft = page.getByLabel('向本节提问')
    await draft.fill('听不清该怎么办？')
    await by('发送提问').click()
    await expect.poll(() => app.evaluate(() => (globalThis as any).audit.ask)).toBe(1)
    await by('停止回答').click()
    await expect.poll(() => app.evaluate(() => (globalThis as any).audit.stopped)).toBe(1)
    await expect(draft).toBeEnabled()
    await expect(draft).toHaveValue('听不清该怎么办？', { timeout: 1200 })
    expect(errors).toEqual([])
  } finally {
    await app.close()
    fixtures.clean()
  }
})

test('长篇讲解延后屏外排版，跨百节跳转、展开原文和侧栏都不丢当前段落', async () => {
  const fixtures = new FixtureFolders()
  const root = fixtures.make('yebian-guide-length-')
  const book = join(root, '潮声笔记.txt')
  writeFileSync(book, original)
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
    const long = structuredClone(guide)
    const chapter = long.chapters[0]
    const round = chapter.rounds![0]
    chapter.rounds = Array.from({ length: 160 }, (_, i) => ({
      ...round,
      id: 'r' + (i + 1),
      title: '第' + (i + 1) + '次靠岸',
      blocks: Array.from({ length: (i % 5) + 1 }, (_, j) => ({
        ...round.blocks[0],
        text: '第' + (j + 1) + '段。' + round.blocks[0].text.repeat(12),
      })),
    }))
    const big = chapter.rounds[131]
    big.blocks = Array.from({ length: 34 }, (_, i) => ({
      ...round.blocks[0],
      text: '远处第' + (i + 1) + '节。' + round.blocks[0].text.repeat(16),
    }))
    long.position = { chapter: 'c1', round: big.id, offset: 0.61 }
    await app.evaluate(
      ({ ipcMain, dialog }, { book, long }) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [book] })) as any
        for (const key of ['guide', 'guidePosition', 'modelCatalog']) ipcMain.removeHandler(key)
        ipcMain.handle('modelCatalog', () => [])
        ipcMain.handle('guidePosition', () => undefined)
        ipcMain.handle('guide', (_e, id, cmd: GuideCommand) => {
          if (cmd.type === 'mark') long.marks.push({ ...cmd.focus, created: 9 })
          return { guide: { ...long, book: id }, active: [] }
        })
      },
      { book, long },
    )
    await by('导入书籍').click()
    await by('阅读 潮声笔记').click()
    await by('Agent 阅读模式').click()
    const sections = page.locator('.gp-round')
    await expect(sections).toHaveCount(160)
    await expect(sections.last()).toHaveCSS('content-visibility', 'auto', { timeout: 1400 })
    for (let i = 0; i < 3; i++) {
      await expect(page.locator('.gp-turn')).toContainText('132 / 160')
      const at = () =>
        sections.nth(131).evaluate(async (el) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const paper = el.closest('.gp-paper')!
          const box = el.getBoundingClientRect()
          return (paper.getBoundingClientRect().top - box.top) / box.height
        })
      await expect.poll(async () => Math.abs((await at()) - 0.61), { timeout: 1700 }).toBeLessThan(0.008)
      if (i < 2) {
        await by('拆书方案').click()
        await by('继续阅读').click()
      }
    }
    const directory = page.getByLabel('搜索章节、概念')
    for (const n of [150, 35, 131, 160, 1, 118]) {
      await directory.fill('第' + n + '次')
      await page.locator('.gp-index-link').first().click()
      await expect(sections.nth(n - 1).locator('h2')).toBeInViewport({ ratio: 0.97, timeout: 1400 })
      await expect(page.locator('.gp-turn')).toContainText(n + ' / 160')
    }
    const part = sections.nth(117)
    const text = part.locator('.gp-copy').first()
    await text.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await part.locator('.gp-source-toggle button').first().click()
    const top = () => text.evaluate((el) => el.getBoundingClientRect().top)
    const y = await top()
    await by('提问').click()
    await expect.poll(async () => Math.abs((await top()) - y)).toBeLessThan(3)
    await by('关闭侧栏').click()
    await expect.poll(async () => Math.abs((await top()) - y)).toBeLessThan(3)
    const button = text.locator('.gp-mark')
    await text.hover()
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.gp-turn')).toContainText('118 / 160')
    expect(errors).toEqual([])
  } finally {
    await app.close()
    fixtures.clean()
  }
})
