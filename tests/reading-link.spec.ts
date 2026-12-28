import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { readFileSync, mkdirSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
test('live reading • import, sidebar closed, chapter 1 → 12, selection, shelf, different book, exit', async () => {
  const fixtures = new FixtureFolders()
  const home = fixtures.make('live-reading-')
  const root = join(home, 'Library/Application Support/Marginalia')
  mkdirSync(root, { recursive: true })
  const skill = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [resolve('skills/connect-to-book-app/scripts/current.mjs'), ...args], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8',
      }),
    )
  const base = join(root, '桌面讨论')
  const file = join(base, '当前阅读.json')
  const state = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
  const src = join(root, '海港日志.txt')
  writeFileSync(
    src,
    Array.from(
      { length: 12 },
      (_, i) => '第' + (i + 1) + '章 航路\n\n航标' + (i + 1) + '号点亮。一只白鹭飞过小岛。',
    ).join('\n\n'),
  )
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  try {
    const page = await app.firstWindow()
    const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as any
    }, src)
    await by('导入书籍').click()
    await expect(by('阅读 海港日志')).toBeVisible()
    await expect
      .poll(
        () =>
          existsSync(base) &&
          readdirSync(base).some((n) => n.startsWith('海港日志 · ') && existsSync(join(base, n, '正文.txt'))),
        { timeout: 4000 },
      )
      .toBe(true)
    await by('阅读 海港日志').click()
    await expect(page.locator('.prose')).toContainText('航标1号')
    await expect.poll(() => state().passages?.[0]?.text).toContain('航标1号')
    await page.getByLabel('回答方式', { exact: true }).selectOption('explore')
    await by('桌面讨论').click()
    await expect(by('复制 Codex 连接命令')).toContainText('$connect-to-book-app', { timeout: 1600 })
    await expect(by('复制 Claude Code 连接命令')).toContainText('/connect-to-book-app')
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (v: string) => {
            ;(window as any).copied = v
          },
        },
      }),
    )
    await by('复制 Claude Code 连接命令').click()
    expect(await page.evaluate(() => (window as any).copied)).toBe('/connect-to-book-app')
    await page.keyboard.press('Escape')
    await by('问答设置').click()
    await page.getByLabel('同步到本机阅读连接').uncheck()
    await by('保存设置').click()
    await expect.poll(() => skill().status).toBe('idle')
    await by('问答设置').click()
    await page.getByLabel('同步到本机阅读连接').check()
    await by('保存设置').click()
    await expect.poll(() => skill().passages?.[0]?.section).toBe(1)
    await by('收起侧栏').click()
    await by('打开目录').click()
    await page.locator('.toc-item').last().locator('button').first().click()
    await expect.poll(() => state().passages?.[0]?.text).toContain('航标12号')
    expect(state().passages[0].section).toBe(12)
    expect(state().mode).toBe('explore')
    expect(skill().passages[0].section).toBe(12)
    expect(skill('--find', '航标1号').matches[0].section).toBe(1)
    await page
      .locator('.prose')
      .first()
      .evaluate((root) => {
        const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const n = w.currentNode,
            i = n.textContent!.indexOf('白鹭')
          if (i < 0) continue
          const range = new Range()
          range.setStart(n, i)
          range.setEnd(n, i + 2)
          getSelection()!.removeAllRanges()
          getSelection()!.addRange(range)
          root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
          return
        }
        throw Error('missing selection')
      })
    await expect.poll(() => state().passages?.[0]?.text).toBe('白鹭')
    expect(skill().passages[0].text).toBe('白鹭')
    await by('返回书架').click()
    await expect.poll(() => state().status).toBe('idle')
    expect(state().book).toBeUndefined()
    await by('阅读 潮汐来信').first().click()
    await expect.poll(() => state().book?.title).toBe('潮汐来信')
    await expect.poll(() => state().passages?.[0]?.text).toContain('旧桥')
    await expect.poll(() => state().sourceFile).toBeTruthy()
    expect(readFileSync(state().sourceFile, 'utf8')).toContain('旧桥')
    expect(JSON.stringify(state())).not.toContain('海港日志')
    expect(skill().book.title).toBe('潮汐来信')
    await app.close()
    expect(skill().status).toBe('idle')
    expect(state().status).toBe('idle')
  } finally {
    await app.close().catch(() => {})
    fixtures.clean()
  }
})
