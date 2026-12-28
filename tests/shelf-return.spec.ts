import { test, expect, _electron as electron } from '@playwright/test'
import { join, resolve } from 'node:path'
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'

for (const picking of [false, true])
  test(
    picking ? '书架可直接选书试读，退出保留原来的列表和定位' : '从全文搜索进入原文后返回查询和滚动位置',
    async () => {
      const fixtures = new FixtureFolders()
      const root = fixtures.make('shelf-resume-')
      const book = join(root, '潮位笔记.txt')
      writeFileSync(
        book,
        Array.from(
          { length: 29 },
          (_, i) =>
            '第' +
            (i + 1) +
            '章 对岸的石阶\n' +
            ('第' + (i + 1) + '枚木标旁有一只青瓦罐，罐子里有一对贝壳。').repeat(4),
        ).join('\n\n'),
      )
      const app = await electron.launch({
        args: [resolve('.'), '--mute-audio'],
        env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
      })
      try {
        const page = await app.firstWindow()
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
        const shot = async (name: string) => {
          mkdirSync('artifacts', { recursive: true })
          await page.screenshot({
            path: resolve('artifacts', 'shelf-' + name + '.png'),
            animations: 'disabled',
            scale: 'css',
          })
        }
        await expect(by('阅读 潮汐来信')).toBeVisible({ timeout: 18000 })
        await app.evaluate(({ dialog, ipcMain }, book) => {
          dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [book] })) as any
          ipcMain.removeHandler('modelCatalog')
          ipcMain.handle('modelCatalog', () => [])
        }, book)
        await shot('home')
        await by('导入书籍').click()
        await expect(by('阅读 潮位笔记')).toBeVisible()
        if (picking) {
          await expect(by('Agent 阅读')).toBeVisible({ timeout: 1500 })
          await by('列表视图').click()
          await by('Agent 阅读').click()
          const modal = page.getByRole('dialog', { name: 'Agent 阅读' })
          const input = modal.getByRole('searchbox', { name: '选择试读书籍' })
          await expect(input).toBeFocused()
          await input.fill('潮')
          await shot('choose')
          await expect(modal.locator('.new-talk-books button')).toHaveCount(2)
          await input.fill('潮位')
          await input.press('Enter')
          await expect(by('分析所选 1 章')).toBeVisible({ timeout: 20000 })
          await expect(page.locator('.guide-pick-row input:checked')).toHaveCount(1)
          const base = join(root, '桌面讨论')
          await expect
            .poll(() =>
              readdirSync(base).some(
                (name) => name.startsWith('潮位笔记 · ') && existsSync(join(base, name, '正文.txt')),
              ),
            )
            .toBe(true)
          expect(readdirSync(base).some((name) => existsSync(join(base, name, '目录.md')))).toBe(false)
          await by('书架').click()
          await expect(by('列表视图')).toHaveAttribute('aria-pressed', 'true')
          await expect(page.locator('.resume')).toContainText('潮位笔记')
          const art = page.locator('.resume-art')
          await expect(art).toBeVisible({ timeout: 1300 })
          await expect
            .poll(() => art.evaluate((e) => (e as HTMLImageElement).naturalWidth))
            .toBeGreaterThan(300)
          await shot('resume')
          await by('封面视图').click()
          await shot('covers')
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
          await page.locator('.application').evaluate((el) => {
            el.setAttribute('data-night', 'true')
            el.setAttribute('data-theme', 'dark')
          })
          await expect
            .poll(() =>
              page
                .locator('.rail,.shelf-main,.resume,.shelf-title')
                .evaluateAll((nodes) => nodes.every((el) => el.clientWidth >= el.scrollWidth - 1)),
            )
            .toBe(true)
          await expect(by('阅读设置')).toBeInViewport({ ratio: 0.97 })
          await expect(art).toBeHidden()
          await shot('compact-night')
          await by('阅读设置').click()
          await expect(by('书库与备份')).toBeInViewport({ ratio: 1, timeout: 1400 })
          await by('书库与备份').click()
          await expect(by('备份书库')).toBeInViewport({ ratio: 1, timeout: 1400 })
          await by('外观').click()
          await expect(page.locator('.themes button').first()).toBeInViewport({ ratio: 1, timeout: 1400 })
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)
          await by('试读《潮位笔记》').click()
          await expect(by('分析所选 1 章')).toBeVisible()
        } else {
          const field = page.getByPlaceholder('搜书名、作者、正文或笔记')
          await field.fill('青瓦罐')
          const hits = page.locator('.library-hit')
          const top = () => page.locator('.shelf-main').evaluate((el) => Math.round(el.scrollTop))
          await expect.poll(() => hits.count()).toBeGreaterThan(20)
          const result = hits.nth(17)
          await result.evaluate((el) => el.scrollIntoView({ block: 'center' }))
          const y = await top()
          expect(y).toBeGreaterThan(200)
          await result.click()
          await expect(page.locator('.prose').first()).toContainText('青瓦罐')
          await by('返回书架').click()
          await expect(field).toHaveValue('青瓦罐', { timeout: 1500 })
          await expect.poll(async () => Math.abs((await top()) - y)).toBeLessThan(3)
          await expect(result).toBeInViewport()
          await shot('restored')
          const targetY = (await result.boundingBox())!.y
          await result.click()
          await expect(page.locator('.prose').first()).toContainText('青瓦罐')
          await app.evaluate(({ ipcMain }) => {
            ipcMain.removeHandler('dialogues')
            ipcMain.handle('dialogues', async (_, q, limit = 41, offset = 0) => {
              if (q) await new Promise((r) => setTimeout(r, 480))
              return Array.from({ length: q ? 3 : 87 }, (_, i) => ({
                book: '@free',
                id: 'shell-' + i,
                turn: 0,
                question: '青瓦罐的第' + i + '条线索',
                answer: '一块瓦片',
                created: Date.now(),
                provider: 'claude',
              })).slice(offset, offset + limit)
            })
          })
          await by('返回书架').click()
          await expect(page.locator('.dialogue-row')).toHaveCount(3)
          const line = page.locator('.library-hit:not(.dialogue-row)').nth(17)
          await expect
            .poll(async () => Math.abs((await line.boundingBox())!.y - targetY), { timeout: 1700 })
            .toBeLessThan(3)
          await by('清空搜索').click()
          await expect.poll(top).toBe(0)
          await by('阅读对谈').click()
          await expect(page.locator('.dialogue-row')).toHaveCount(40)
          await by('更多对谈').click()
          await expect(page.locator('.dialogue-row')).toHaveCount(80)
          const free = page.locator('.dialogue-row').nth(59)
          await free.evaluate((el) => el.scrollIntoView({ block: 'center' }))
          const at = await top()
          expect(at).toBeGreaterThan(220)
          await free.click()
          await by('返回对谈列表').click()
          await expect(page.locator('.dialogue-row')).toHaveCount(80, { timeout: 1600 })
          await expect.poll(async () => Math.abs((await top()) - at), { timeout: 1600 }).toBeLessThan(3)
          await by('我的收藏').click()
          await expect(field).toHaveValue('')
        }
        expect(errors).toEqual([])
      } finally {
        await app.close()
        fixtures.clean()
      }
    },
  )

test('窗口异常退出后重建一次，在重载中收到的导入仍完成，连续异常先征询用户', async () => {
  const fixtures = new FixtureFolders()
  const root = fixtures.make('shelf-restore-')
  const book = join(root, '潮声归来.txt')
  writeFileSync(book, '第一章 回来\n远岸的铜铃响了几声。')
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  try {
    const page = await app.firstWindow()
    const title = page.getByRole('button', { name: '阅读 潮声归来', exact: true })
    await expect(page.getByRole('button', { name: '导入书籍', exact: true }).first()).toBeVisible({
      timeout: 18000,
    })
    const status = () => app.evaluate(() => (globalThis as any).recoverStats)
    await app.evaluate(({ app, BrowserWindow, dialog }, book) => {
      const w = BrowserWindow.getAllWindows()[0].webContents
      const log = { loaded: 0, prompts: 0 }
      ;(globalThis as any).recoverStats = log
      dialog.showMessageBox = (async () => {
        log.prompts++
        return { response: 1, checkboxChecked: false }
      }) as any
      w.on('did-finish-load', () => {
        log.loaded++
      })
      w.emit('render-process-gone', {} as never, { reason: 'crashed', exitCode: 1 })
      app.emit('open-file', { preventDefault() {} } as any, book)
    }, book)
    await expect.poll(status, { timeout: 3500 }).toEqual({ loaded: 1, prompts: 0 })
    await expect(title).toBeVisible({ timeout: 5500 })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.emit('render-process-gone', {} as never, {
        reason: 'crashed',
        exitCode: 1,
      })
    })
    await expect.poll(status, { timeout: 1800 }).toEqual({ loaded: 1, prompts: 1 })
    await expect(title).toHaveCount(1)
    const next = join(root, '回来的邮船.txt')
    writeFileSync(next, '第一章 汽笛\n海上的汽笛越发近了。')
    await app.evaluate(({ app }, file) => app.emit('open-file', { preventDefault() {} } as any, file), next)
    await expect.poll(status, { timeout: 2400 }).toEqual({ loaded: 2, prompts: 1 })
    await expect(page.getByRole('button', { name: '阅读 回来的邮船', exact: true })).toBeVisible()
  } finally {
    await app.close()
    fixtures.clean()
  }
})
