import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdirSync, writeFileSync, readFileSync, truncateSync } from 'node:fs'
import { sourceText, pasteNote, assertNote, moveCaret } from './note-actions'
import { FixtureFolders } from './fixture-folders'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
const fixtures = new FixtureFolders()
let app: ElectronApplication
let page: Page
const faults: string[] = []
const shots = resolve('artifacts')
mkdirSync(shots, { recursive: true })
const shot = async (name: string) => {
  await page.screenshot({ scale: 'css', path: join(shots, name + '.png') })
}
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
// Switch to the source view for scenarios that exercise complete Markdown
// documents. The normal live editing flow has a dedicated Electron suite.
async function sourceNote() {
  const field = page.getByRole('textbox', { name: '本书长笔记' })
  await expect(field).toBeVisible({ timeout: 4000 })
  const source = by('切换到 Markdown 源码')
  if (await source.isVisible()) await source.click()
  await expect(by('切换到实时预览')).toBeVisible()
  return field
}
async function expandModels() {
  const button = by('模型与推理强度')
  await expect(button).toBeVisible()
  if ((await button.getAttribute('aria-expanded')) === 'false') await button.click()
}
async function launch(dir: string, home?: string) {
  app = await electron.launch({
    args: [resolve('.')],
    env: { ...process.env, ...(home ? { HOME: home } : {}), MARGINALIA_TEST: dir, LANG: 'zh_CN.UTF-8' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => {
    faults.push(e.message)
    console.error('Renderer', e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(m.text().slice(0, 280))
  })
  await page.waitForLoadState('domcontentloaded')
  await expect(by('导入书籍')).toBeVisible({ timeout: 25000 })
}
async function importBooks(paths: string[]) {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as any
  }, paths)
  await by('导入书籍').click()
}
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
test.afterEach(async () => {
  if (app) {
    await shot('last').catch(() => {})
    // Fixture-only editors can block ElectronApplication.close after a failed assertion.
    if (
      await page
        .locator('.inline-note')
        .isVisible()
        .catch(() => false)
    ) {
      await by('关闭笔记编辑')
        .click({ timeout: 700 })
        .catch(() => {})
      if (
        await by('放弃修改')
          .isVisible()
          .catch(() => false)
      )
        await by('放弃修改')
          .click({ timeout: 700 })
          .catch(() => {})
    }
    await app.close().catch(() => {})
  }
  fixtures.clean()
})
test('real desktop shelf → EPUB → selection → notes → search → restore → export → recycle', async () => {
  const root = fixtures.make('marginalia-app-')
  await launch(root)
  await expect(page.getByText('潮汐来信').first()).toBeVisible()
  await shot('shelf')
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await shot('reader')
  await selectText('旧桥')
  await by('写想法').click()
  await page.getByPlaceholder('写下你的想法…').fill('谁写了第一封信？')
  await shot('write-note')
  await by('保存笔记').click()
  await by('笔记').click()
  await expect(page.getByText('谁写了第一封信？')).toBeVisible()
  expect(
    await page.evaluate(() => {
      const r = document.querySelector('.toast')?.getBoundingClientRect()
      const book = document.querySelector('.stage')!.getBoundingClientRect()
      return !r || (r.left >= book.left - 1 && r.right <= book.right + 1 && r.bottom <= book.bottom + 1)
    }),
  ).toBe(true)
  await by('添加书签').click()
  await shot('notes-list')
  await by('书内搜索').click()
  await page.getByPlaceholder('搜索本书').fill('信封')
  await expect(page.locator('.hit').first()).toBeVisible()
  await shot('book-search')
  await page.locator('.hit').last().click()
  await expect(page.locator('.prose')).toContainText('信封')
  await by('排版').click()
  await by('增大字号').click()
  await shot('typesetting')
  await by('翻页').click()
  await page.keyboard.press('Escape')
  await by('返回书架').click()
  await app.close()
  await launch(root)
  await by('阅读 潮汐来信').first().click()
  await expect(page.locator('.prose')).toContainText('信封')
  await expect(page.locator('.prose')).toHaveCSS('font-size', '22px')
  await by('笔记').click()
  await expect(page.getByText('谁写了第一封信？')).toBeVisible()
  const md = join(root, 'export.md')
  await app.evaluate(({ dialog }, md) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: md })) as any
  }, md)
  await by('导出 Markdown').click()
  await expect(page.locator('.toast')).toContainText('笔记和对谈已导出')
  expect(readFileSync(md, 'utf8')).toContain('谁写了第一封信？')
  await by('返回书架').click()
  await by('管理 潮汐来信').click()
  await shot('book-menu')
  await by('移到回收站').click()
  await by('回收站').click()
  await expect(by('恢复 潮汐来信')).toBeVisible()
  await shot('recycle')
  await by('恢复 潮汐来信').click()
  await by('我的书架').click()
  await expect(by('阅读 潮汐来信')).toBeVisible()
  expect(faults).toEqual([])
})
test('selection is attached to the exact outgoing prompt; stream, cite and save to notes', async () => {
  await launch(fixtures.make('marginalia-chat-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await expect(page.locator('.selection-menu')).toBeVisible()
  expect((await page.locator('.selection-menu').boundingBox())!.width).toBeLessThan(390)
  await expect(by('到对谈提问')).toHaveCount(0)
  expect(
    await page.locator('.selection-menu').evaluate((el) => {
      const a = el.getBoundingClientRect()
      return [...el.querySelectorAll(':scope > button')].every(
        (b) => b.getBoundingClientRect().right <= a.right - 4,
      )
    }),
  ).toBe(true)
  await expect(page.locator('.ask-now')).toContainText('Claude', { timeout: 1400 })
  await shot('selection')
  await by('问一问').hover()
  await expect(page.locator('#ask-disclosure')).toContainText('Codex')
  await shot('selection-route')
  await by('选文更多操作').click({ timeout: 1700 })
  await shot('selection-more')
  await by('到对谈提问').click()
  await page.getByPlaceholder('问这本书…').fill('这是什么地方？')
  await by('预览发送内容').click()
  const preview = page.getByRole('dialog')
  await expect(preview).toContainText('旧桥')
  await expect(preview).toContainText('这是什么地方？')
  await shot('ask-preview')
  await page.keyboard.press('Escape')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, req) => {
      if (!req.prompt.includes('旧桥')) throw Error('missing quote')
      e.sender.send('reply', { id: req.id, delta: '地点是**旧桥** [1]。' })
      e.sender.send('reply', { id: req.id, done: true })
    })
  })
  await by('发送').click()
  await expect(page.locator('.answer strong')).toHaveText('旧桥')
  await by('查看引文 1').first().click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await shot('answer')
  await by('存为笔记').click()
  await by('笔记').click()
  await expect(
    page
      .locator('.notes')
      .getByText(/地点是/)
      .first(),
  ).toBeVisible()
  expect(faults).toEqual([])
})
test('Kindle MOBI and AZW3 built by calibre open in real renderer, including .awz3 alias, no conversion dependency', async () => {
  const dir = fixtures.make('marginalia-kindle-')
  const src = resolve('dist/samples/tide.epub')
  const formats = ['mobi', 'azw3', 'awz3']
  const paths = formats.map((ext) => {
    const out = join(dir, ext + '.' + (ext === 'awz3' ? 'azw3' : ext))
    execFileSync(
      '/Applications/calibre.app/Contents/MacOS/ebook-convert',
      [src, out, '--title', 'Kindle ' + ext, '--no-inline-toc'],
      { timeout: 45000 },
    )
    if (ext === 'awz3') {
      const alias = join(dir, 'test.awz3')
      writeFileSync(alias, readFileSync(out))
      return alias
    }
    return out
  })
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('bytes')
    ipcMain.handle('bytes', () => {
      throw Error('Kindle should not read the entire archive')
    })
  })
  await importBooks(paths)
  for (const ext of formats) {
    await by('阅读 Kindle ' + ext).click()
    await by('书内搜索').click()
    await shot('kindle')
    await page.getByPlaceholder('搜索本书').fill('旧桥')
    await page.locator('.hit').first().click()
    await expect(page.locator('.prose')).toContainText('旧桥')
    await by('返回书架').click()
  }
  expect(faults).toEqual([])
})
test('PDF original canvas, selectable layer, page jump and scan recognition', async () => {
  const dir = fixtures.make('marginalia-pdf-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await shot('pdf')
  await by('下一页').click()
  await by('识别本页文字').click()
  await expect(page.locator('.prose')).toContainText('Lighthouse', { timeout: 20000 })
  await expect(page.locator('.prose')).toContainText(/港\s*口\s*的\s*灯\s*塔/, { timeout: 4000 })
  await shot('ocr')
  expect(faults).toEqual([])
})
test('untrusted markup is inert, escaped Markdown and notes never become app controls', async () => {
  const dir = fixtures.make('marginalia-unsafe-')
  const f = join(dir, '演练.md')
  writeFileSync(
    f,
    '# 测试\n\n正常正文。<script>window.bad=1</script><img src="https://invalid.example/no"><form><input></form><a href="javascript:alert(1)">链接</a>',
  )
  await launch(dir)
  await importBooks([f])
  await by('阅读 演练').click()
  await expect(page.locator('.prose')).toContainText('正常正文')
  expect(
    await page
      .locator('.prose script,.prose img[src^=http],.prose input,.prose [onclick],.prose [href^=javascript]')
      .count(),
  ).toBe(0)
  expect(await page.evaluate(() => Boolean((window as any).bad || (window as any).require))).toBeFalsy()
  expect(faults).toEqual([])
})
test('organize books, full library search, collection, favorite, reading history and restore', async () => {
  const dir = fixtures.make('marginalia-shelf-')
  await launch(dir)
  await by('列表视图').click()
  await shot('shelf-list')
  await by('封面视图').click()
  await by('管理 看见一座城').click()
  await by('收藏').click()
  await by('我的收藏').click()
  await expect(by('阅读 看见一座城')).toBeVisible()
  await expect(by('阅读 潮汐来信')).not.toBeVisible()
  await shot('favourites')
  await by('管理 看见一座城').click()
  await by('编辑书籍').click()
  await page.getByPlaceholder('输入或选择分组').fill('观察')
  await shot('edit-book')
  await by('保存更改').click()
  await by('观察').click()
  await expect(by('阅读 看见一座城')).toBeVisible()
  await page.getByPlaceholder('搜书名、作者、正文或笔记').fill('旧桥北侧')
  await expect(page.locator('.library-hit').first()).toBeVisible()
  await expect(page.locator('.rail .chosen')).toHaveCount(0, { timeout: 1300 })
  await shot('search-result')
  await page.locator('.library-hit').first().click()
  await expect(page.locator('.prose')).toContainText('旧桥北侧')
  await by('返回书架').click()
  await by('阅读统计').click()
  await expect(page.getByText('近七天')).toBeVisible()
  await by('阅读设置').click()
  await expect(page.getByRole('dialog')).toContainText('Codex')
  await shot('settings')
  expect(faults).toEqual([])
})
test('long Chinese chapter: locate in paged view, resize, restore and keep annotated sentence', async () => {
  const dir = fixtures.make('marginalia-long-')
  const file = join(dir, '长章.txt')
  writeFileSync(
    file,
    Array.from(
      { length: 480 },
      (_, i) =>
        '书信编号' +
        (i + 1) +
        '　邮递员沿着新修的堤岸向前走。' +
        (i === 264 ? '岛上唯一的蓝帽子掉进海里。' : '那艘船的影子藏在白雾里。'),
    ).join('\n'),
  )
  await launch(dir)
  await importBooks([file])
  await by('阅读 长章').click()
  await expect(page.locator('.prose')).toContainText('蓝帽子')
  await by('排版').click()
  await by('翻页').click()
  await page.keyboard.press('Escape')
  await by('书内搜索').click()
  await page.getByPlaceholder('搜索本书').fill('蓝帽子')
  await page.locator('.hit').click()
  await by('收起目录').click()
  const phrase = page.locator('.prose p').filter({ hasText: '蓝帽子' })
  await expect(phrase).toBeInViewport()
  await selectText('蓝帽子')
  await by('选择划线颜色').click({ timeout: 1700 })
  await by('青绿').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('green')?.size)).toBe(1)
  await by('下一页').click()
  await expect(phrase).not.toBeInViewport()
  await by('上一页').click()
  await expect(phrase).toBeInViewport()
  await by('返回书架').click()
  await by('阅读 长章').click()
  await expect(phrase).toBeInViewport()
  await by('排版').click()
  await by('夜间').click()
  await by('增大字号').click()
  await page.keyboard.press('Escape')
  await by('笔记').click()
  await by('定位原文').click()
  await expect(phrase).toBeInViewport()
  const colors = await phrase.evaluate((e) => {
    const css = (pseudo: string) => getComputedStyle(e, '::highlight(' + pseudo + ')').backgroundColor
    const values = (s: string) => s.match(/[.\d]+/g)!.map(Number)
    const luminance = (rgb: number[]) =>
      rgb.slice(0, 3).reduce((total, channel, i) => {
        const s = channel / 255
        return total + [0.2126, 0.7152, 0.0722][i] * (s < 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
      }, 0)
    const fg = luminance(values(getComputedStyle(e).color))
    const paper = values(getComputedStyle(document.querySelector('.application')!).backgroundColor)
    return ['gold', 'green', 'blue', 'rose'].map((c) => {
      const [r, g, b, a = 1] = values(css(c))
      const bg = luminance([r, g, b].map((x, i) => x * a + paper[i] * (1 - a)))
      return { color: c, contrast: (fg + 0.05) / (bg + 0.05) }
    })
  })
  console.log('night contrast', colors)
  for (const entry of colors) expect(entry.contrast).toBeGreaterThanOrEqual(4.5)
  await shot('night')
  expect(faults).toEqual([])
})
test('real optional model test using only original sample text', async () => {
  const provider = process.env.READER_LIVE
  test.skip(!provider, 'run explicitly to use provider quota')
  test.setTimeout(190000)
  const dir = fixtures.make('marginalia-provider-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('渡船停航的第七天，旧桥北侧的邮筒里，多出一封没有邮票的信。')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption(provider!)
  await page.getByLabel('提问范围').selectOption('selection')
  await page.getByPlaceholder('问这本书…').fill('信出现在什么位置？请用一句话回答并标注出处。')
  await by('发送').click()
  await expect(page.locator('.turn .answer, .recover')).toBeVisible({ timeout: 105000 })
  await expect(by('停止生成')).not.toBeVisible({ timeout: 65000 })
  await shot('live-' + provider)
  await expect(page.locator('.answer')).toContainText('北侧')
  await by('查看引文 1').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('target')?.size)).toBe(1)
  await by('存为笔记').click()
  await by('笔记').click()
  await expect(page.locator('.notes .answer')).toContainText('北侧')
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.chat .answer')).toContainText('北侧')
  expect(faults).toEqual([])
})
test('agent review: source-aware quote verification, deliberate comparison with second engine and editable preview', async () => {
  const dir = fixtures.make('marginalia-review-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧的邮筒里')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByPlaceholder('问这本书…').fill('这座桥是故事发生的地点吗？')
  await by('预览发送内容').click()
  await expect(page.getByRole('dialog')).toContainText('旧桥北侧的邮筒里')
  await expect(page.locator('.source-option')).toHaveCount(3)
  await expect(page.locator('.source-option').first()).toContainText('选文')
  await expect(page.locator('.source-option').nth(1)).toContainText('前文')
  await expect(page.locator('.source-option').last()).toContainText('后文')
  await page.locator('.source-option input').nth(1).uncheck()
  await page.locator('.source-option input').last().uncheck()
  await by('查看完整发送文本').click()
  await expect(page.locator('.preview')).not.toContainText('[2] {')
  await expect(page.locator('.preview')).toContainText('旧桥北侧的邮筒里')
  await expect(page.locator('.preview')).not.toContainText('没有邮票的信')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    let previous = ''
    ipcMain.handle('ask', (e, req) => {
      if (req.provider === 'claude' && (!previous || previous !== req.prompt))
        throw Error('comparison silently changed the prompt')
      previous = req.prompt
      e.sender.send('reply', {
        id: req.id,
        delta:
          req.provider === 'claude'
            ? '对照成功 [1]'
            : '原句“旧桥北侧的邮筒里” [1]。另一句“夜里海边弥漫着雨雾” [1]。',
      })
      e.sender.send('reply', { id: req.id, done: true })
    })
  })
  await by('确认发送').click()
  await expect(page.getByText('1 处引文未核对')).toBeVisible()
  await by('查看引文 1').click()
  await expect
    .poll(() => page.evaluate(() => [...CSS.highlights.get('target')!][0].toString()))
    .toBe('旧桥北侧的邮筒里')
  await by('用 Claude 对照').click()
  await expect(page.getByRole('dialog')).toContainText('原样发送')
  await by('确认发送').click()
  await expect(page.getByText('对照成功', { exact: false }).first()).toBeVisible()
  await expect(page.locator('.turn')).toHaveCount(2)
  expect(faults).toEqual([])
})
test('local backup UI creates a fresh folder and merges it in a second library', async () => {
  const dir = fixtures.make('marginalia-snap-')
  const f = join(dir, '港口札记.txt')
  writeFileSync(f, '原文和读书标注一起带走。')
  await launch(join(dir, 'a'))
  await importBooks([f])
  await by('阅读 港口札记').click()
  await expect(page.locator('.prose')).toContainText('原文')
  await selectText('读书标注')
  await by('选择划线颜色').click({ timeout: 1700 })
  await by('蔷薇').click()
  await by('返回书架').click()
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as any
  }, dir)
  await by('阅读设置').click()
  const swatches = await page
    .locator('.themes button span')
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().height))
  expect(swatches.length).toBeGreaterThan(2)
  expect(new Set(swatches).size).toBe(1)
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path) => {
      ;(globalThis as any).revealed = path
    }
  })
  await by('备份书库').click()
  await expect(page.getByRole('dialog')).toContainText('备份完成')
  await shot('backup')
  const folder = (await import('node:fs')).readdirSync(dir).find((n) => n.startsWith('页边备份-'))!
  expect(existsSync(join(dir, folder, 'pages.json'))).toBeTruthy()
  await expect(page.locator('.snapshot-info')).not.toContainText(dir)
  await by('在访达中显示').click({ timeout: 1900 })
  expect(await app.evaluate(() => (globalThis as any).revealed)).toBe(join(dir, folder))
  await expect(page.locator('.modal-heading')).toBeInViewport()
  await page.keyboard.press('Escape')
  await app.close()
  await launch(join(dir, 'b'))
  await app.evaluate(
    ({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as any
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any
    },
    join(dir, folder),
  )
  await by('阅读设置').click()
  await by('合并备份').click()
  await expect(page.getByRole('dialog')).toContainText('合并完成')
  await page.keyboard.press('Escape')
  await by('阅读 港口札记').click()
  await by('笔记').click()
  await expect(page.locator('.note-item')).toContainText('读书标注')
  expect(faults).toEqual([])
})
test('compare two books using a manually selected excerpt and follow the citation back to its origin', async () => {
  const dir = fixtures.make('marginalia-cross-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await by('引用其他书').click()
  await page.getByPlaceholder('搜索其他书的正文').fill('长椅')
  await expect(page.locator('.cross-result').first()).toBeVisible()
  await shot('other-books')
  await page.locator('.cross-result').first().click()
  await by('加入选文').click()
  await expect(page.locator('.pin')).toHaveCount(2)
  await page.getByPlaceholder('问这本书…').fill('两篇文章如何营造空间感？')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('看见一座城')
  await expect(page.locator('.preview')).toContainText('旧桥')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '分别使用旧桥 [1] 和长椅 [2]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('确认发送').click()
  await by('查看引文 2').click()
  await expect(page.getByRole('dialog')).toContainText('看见一座城')
  await by('打开原书').click()
  await expect(page.locator('.prose')).toContainText('长椅')
  await by('返回原对谈').click()
  await expect(page.locator('.chat .answer')).toContainText('分别使用旧桥')
  await expect(page.locator('.prose')).toContainText('旧桥')
  expect(faults).toEqual([])
})
test('IDPF open compatibility fixtures: chapter navigation, internal targets, images, standalone SVG and SVG-in-XHTML', async () => {
  const cache = resolve('.cache/idpf')
  const names = [
    'moby-dick',
    'accessible_epub_3',
    'childrens-literature',
    'page-blanche',
    'sous-le-vent',
    'svg-in-spine',
  ]
  const paths = names.map((n) => join(cache, n + '.epub'))
  test.skip(!paths.every((p) => existsSync(p)), 'Download optional IDPF fixtures before this run')
  await launch(fixtures.make('marginalia-idpf-'))
  const begin = Date.now()
  await importBooks(paths)
  const getBooks = () =>
    page.evaluate(() =>
      window.reader
        .list()
        .then((books) =>
          books
            .filter((b) => !b.sample)
            .map(({ title, count, indexed, problem }) => ({ title, count, indexed, problem })),
        ),
    )
  await expect
    .poll(
      async () =>
        (await getBooks()).filter((b) => b.problem || (b.count > 0 && b.indexed === b.count)).length,
      { timeout: 48000 },
    )
    .toBe(6)
  console.log('IDPF', Date.now() - begin, await getBooks())
  expect((await getBooks()).some((b) => b.problem)).toBeFalsy()
  await by('阅读 Moby-Dick').click()
  await expect(page.locator('.prose img').first()).toHaveJSProperty('complete', true)
  await expect
    .poll(() =>
      page
        .locator('.prose img')
        .first()
        .evaluate((x) => (x as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(80)
  await by('打开目录').click()
  await expect(page.locator('.toc-item')).not.toHaveCount(0)
  await by('书内搜索').click()
  await page.getByPlaceholder('搜索本书').fill('Call me Ishmael')
  await page.locator('.hit').first().click()
  await expect(page.locator('.prose')).toContainText('Call me Ishmael')
  await expect(page.locator('.prose')).not.toContainText('parsererror')
  await by('返回书架').click()
  await by(`阅读 Children's Literature`).click()
  await expect(page.locator('.prose img').first()).toBeVisible()
  await by('下一页').click()
  await expect(page.locator('.prose a[data-jump]').first()).toBeVisible()
  await expect(page.locator('.prose [hidden]')).toHaveCount(0)
  await page.locator('.prose a[data-jump]').first().click()
  await expect(page.locator('.page-num')).toContainText('3 /')
  await by('返回书架').click()
  await by('阅读 Accessible EPUB 3').click()
  await by('打开目录').click()
  await expect(page.locator('.toc-item').nth(2)).toBeVisible()
  await by('返回书架').click()
  for (const t of ['Page Blanche', 'SVG in Spine', 'Sous le vent']) {
    await by('阅读 ' + t).click()
    const img = page.locator('.prose img').first()
    await expect(img).toBeVisible()
    await expect.poll(() => img.evaluate((x) => (x as HTMLImageElement).naturalWidth)).toBeGreaterThan(40)
    await by('返回书架').click()
  }
  expect(faults).toEqual([])
})
test('ask from a nested table of contents limits prompt to the exact subsection, not the whole file', async () => {
  const src = resolve('.cache/idpf/childrens-literature.epub')
  test.skip(!existsSync(src), 'optional IDPF fixture')
  const dir = fixtures.make('marginalia-toc-')
  await launch(dir)
  await importBooks([src])
  await by("阅读 Children's Literature").click()
  await by('打开目录').click()
  await page
    .locator('.toc-item')
    .filter({ hasText: /BIBLIOGRAPHY/i })
    .first()
    .locator('.icon')
    .click()
  await expect(page.getByPlaceholder('问这本书…')).toHaveValue(/BIBLIOGRAPHY/i)
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('BIBLIOGRAPHY')
  await expect(page.locator('.preview')).not.toContainText('INTRODUCTORY')
  await expect(page.locator('.preview')).not.toContainText('A FOUR-LEAVED CLOVER')
  await expect(page.locator('.preview')).not.toContainText('FAIRY STORIES—MODERN FANTASTIC TALES')
  expect(faults).toEqual([])
})
test('guided discovery sends only the query and contents first, then lets the reader select actual quotations', async () => {
  const dir = fixtures.make('marginalia-discovery-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await page.getByPlaceholder('问这本书…').fill('水边的计时线索是什么？')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      if (!r.prompt.includes('计时线索') || r.prompt.includes('自行车') || r.prompt.includes('鸽子'))
        throw Error('sent body when planning')
      e.sender.send('reply', {
        id: r.id,
        delta: JSON.stringify({ keywords: ['钟楼', '影子', '四时十七分'], sections: [1, 2] }),
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('找原文').click()
  await by('让 Codex 扩展检索词').click()
  await expect(page.getByPlaceholder('用逗号分隔关键词')).toHaveValue(/钟楼/)
  await expect(page.locator('.discovery-match').first()).toContainText(/钟楼|影子|十七分/)
  await page.locator('.discovery-match').first().click()
  await shot('discovery')
  await by('加入提问').click()
  await expect(page.locator('.pin')).toHaveCount(1)
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText(/钟楼|影子|十七分/)
  await expect(page.locator('.preview')).toContainText('计时线索')
  expect(faults).toEqual([])
})
test('a local link from Markdown opens the exact quote, also when that book is already open', async () => {
  const dir = fixtures.make('marginalia-link-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (v: string) => {
          sessionStorage.setItem('mock-copy', v)
          return Promise.resolve()
        },
      },
    }),
  )
  await selectText('北侧的邮筒')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('复制原文链接').click()
  await expect(page.getByRole('status')).toContainText('原文链接已复制')
  await selectText('北侧的邮筒')
  await by('选择划线颜色').click({ timeout: 1700 })
  await by('青绿').click()
  await by('笔记').click()
  const md = join(dir, 'export.md')
  await app.evaluate(({ dialog }, md) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: md })) as any
  }, md)
  await by('导出 Markdown').click()
  await expect(page.locator('.toast')).toContainText('笔记和对谈已导出')
  const url = readFileSync(md, 'utf8').match(/yebian:\/\/read\/[^)]+/)?.[0]
  expect(url).toContain('?section=1&start=')
  expect(await page.evaluate(() => sessionStorage.getItem('mock-copy'))).toBe(url)
  await by('返回书架').click()
  const follow = async () =>
    app.evaluate(({ app }, url) => {
      ;(app as any).emit('open-url', { preventDefault() {} }, url)
    }, url)
  const highlight = () => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0]))
  await follow()
  await expect.poll(highlight).toEqual('北侧的邮筒')
  await page.locator('.chapter-next').click()
  await expect(page.locator('.prose')).not.toContainText('北侧的邮筒')
  await follow()
  await expect.poll(highlight).toEqual('北侧的邮筒')
  await by('回到刚才').click()
  await expect(page.locator('.prose')).not.toContainText('北侧的邮筒')
  expect(faults).toEqual([])
})
function pdfFixture(file: string) {
  const content = 'BT /F1 24 Tf 48 620 Td (Northern Harbor) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 7 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [8 0 R] >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length 4194304 >>\nstream\n' + ' '.repeat(4194304) + '\nendstream',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Type /Annot /Subtype /Link /Rect [30 300 180 345] /Border [0 0 0] /Dest [7 0 R /Fit] >>',
  ]
  let doc = '%PDF-1.7\n'
  const offsets = objects.map((v, i) => {
    const offset = doc.length
    doc += i + 1 + ' 0 obj\n' + v + '\nendobj\n'
    return offset
  })
  const xref = doc.length
  doc +=
    'xref\n0 ' +
    (objects.length + 1) +
    '\n0000000000 65535 f \n' +
    offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
  doc += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  writeFileSync(file, doc)
}
test('large PDF uses bounded file reads, fits height, supports exact marks through rotation and internal links', async () => {
  const dir = fixtures.make('marginalia-range-')
  const path = join(dir, 'Large Harbor.pdf')
  pdfFixture(path)
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('bytes')
    ipcMain.handle('bytes', () => {
      throw Error('requested complete PDF')
    })
  })
  await importBooks([path])
  await by('阅读 Large Harbor').click()
  await by('排版').click()
  await by('单页').click()
  await page.keyboard.press('Escape')
  const layer = page.locator('.pdf-page .textLayer')
  await expect(layer).toContainText('Northern Harbor', { timeout: 6000 })
  await expect(by('识别本页文字')).toBeDisabled()
  await by('适合整页').click()
  const fits = () => page.locator('.paper.fixed').evaluate((e) => e.scrollHeight <= e.clientHeight + 1)
  await expect.poll(fits, { timeout: 1600 }).toBeTruthy()
  await layer.evaluate((root) => {
    const el = root.querySelector('span')!.firstChild!
    const r = document.createRange()
    r.setStart(el, 0)
    r.setEnd(el, 8)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(r)
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await by('选择划线颜色').click({ timeout: 1700 })
  await by('湖蓝').click()
  const highlighted = () => page.evaluate(() => String(Array.from(CSS.highlights.get('blue') ?? [])[0]))
  await expect.poll(highlighted).toBe('Northern')
  await by('旋转页面').click()
  await expect
    .poll(() => page.locator('.pdf-page canvas').evaluate((c) => c.clientWidth > c.clientHeight))
    .toBeTruthy()
  await expect.poll(fits, { timeout: 1600 }).toBeTruthy()
  await expect.poll(highlighted).toBe('Northern')
  await expect
    .poll(
      () =>
        layer
          .locator('span')
          .first()
          .evaluate((e) => {
            const rect = e.getBoundingClientRect()
            return rect.height > rect.width
          }),
      { timeout: 2000 },
    )
    .toBe(true)
  await selectScanText('Northern')
  await page.keyboard.press('Escape')
  await by('旋转页面').click()
  await expect
    .poll(() => page.locator('.pdf-page canvas').evaluate((c) => c.clientWidth < c.clientHeight))
    .toBeTruthy()
  await by('跳转到第 2 页').click()
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await shot('pdf-jump')
  await by('回到刚才').click()
  await expect(page.locator('.page-num')).toContainText('1 / 2')
  await by('文字视图').click()
  await expect(page.locator('.prose')).toContainText('Northern Harbor')
  await expect.poll(highlighted).toBe('Northern')
  expect(faults).toEqual([])
})
test('model continues while reading another book, returns to the right question, searchable after restart', async () => {
  const dir = fixtures.make('marginalia-questions-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '正在看这封信' })
      ;(globalThis as any).finishAnswer = () => {
        e.sender.send('reply', { id: r.id, replace: '地点是旧桥北侧的邮筒，橙色栈道只是假设 [1]。' })
        e.sender.send('reply', { id: r.id, done: true })
      }
    })
  })
  await page.getByPlaceholder('问这本书…').fill('信在哪里？')
  await by('发送').click()
  await expect(page.locator('.chat .answer')).toContainText('正在看这封信')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await expect(page.locator('.dialogue-row')).toContainText('回答中')
  await by('我的书架').click()
  await by('阅读 看见一座城').click()
  await expect(page.locator('.prose')).toBeVisible()
  await expect(page.locator('.chat .answer')).toHaveCount(0)
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.chat .answer')).toContainText('正在看这封信')
  await expect(by('停止生成')).toBeVisible()
  await app.evaluate(() => {
    ;(globalThis as any).finishAnswer()
  })
  await expect(page.locator('.chat .answer')).toContainText('栈道')
  await expect(by('停止生成')).toHaveCount(0)
  await by('新建对谈').click()
  await page.getByPlaceholder('问这本书…').fill('接下去呢？')
  await by('发送').click()
  await expect(page.locator('.chat .answer')).toContainText('正在看这封信')
  await app.evaluate(() => {
    ;(globalThis as any).finishAnswer()
  })
  await expect(by('停止生成')).toHaveCount(0)
  await app.close()
  await launch(dir)
  await page.getByPlaceholder('搜书名、作者、正文或笔记').fill('橙色栈道')
  await expect(page.locator('.dialogue-row')).toHaveCount(2)
  await shot('dialogues')
  await page.locator('.dialogue-row').filter({ hasText: '信在哪里' }).click()
  await expect(page.locator('.question')).toHaveText('信在哪里？')
  await expect(page.locator('.chat .answer')).toContainText('橙色栈道')
  expect(faults).toEqual([])
})
test('a follow-up keeps the explicit selection-only boundary until the reader changes it', async () => {
  await launch(fixtures.make('marginalia-boundary-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('加入对照选文').click()
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '之前的回复 [1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('解释地名')
  await by('发送').click()
  await expect(by('存为笔记')).toBeVisible()
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await page.getByPlaceholder('问这本书…').fill('英文呢？')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('旧桥')
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  await expect(page.locator('.preview')).not.toContainText('之前的回复')
})
test('opt-in full reading has a cost preview, saves verified evidence at each batch, resumes without resending', async () => {
  const dir = fixtures.make('marginalia-study-')
  const path = join(dir, '海堤笔记.txt')
  writeFileSync(
    path,
    '第一章 证据\n第一个证据是桥墩上的划线。\n' +
      '风一直在吹。'.repeat(2400) +
      '\n第二章 第三天\n另一条线索是门边的影子。',
  )
  await launch(dir)
  await importBooks([path])
  await by('阅读 海堤笔记').click()
  await expect(page.locator('.prose')).toContainText('第一个证据')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      if (!r.prompt.includes('时间证据')) throw Error('wrong query')
      if (!r.prompt.includes('第一个证据是桥墩上的划线')) {
        e.sender.send('reply', { id: r.id, done: true, error: '模拟中断' })
        return
      }
      e.sender.send('reply', {
        id: r.id,
        delta: JSON.stringify({
          hits: [
            { n: 1, quote: '第一个证据是桥墩上的划线。' },
            { n: 1, quote: '假的证据不能出现。' },
          ],
        }),
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('时间证据有什么？')
  await by('分段研读').click()
  await by('整本书').click()
  await expect(page.getByRole('dialog')).toContainText('预计调用 2 次')
  await expect(page.locator('.study-hit')).toHaveCount(0)
  await by('查看这一批的内容').click()
  await expect(page.locator('.study-preview')).toContainText('第一个证据')
  await expect(page.locator('.study-preview')).not.toContainText('另一条线索')
  await by('收起发送内容').click()
  await by('确认研读 2 批').click()
  await expect(page.getByRole('dialog')).toContainText('模拟中断')
  await expect(page.locator('.study-hit')).toHaveCount(1)
  await app.close()
  await launch(dir)
  await by('阅读 海堤笔记').click()
  await page.getByRole('button', { name: '分段研读', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('已完成 1 / 2')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      if (r.prompt.includes('第一个证据') || !r.prompt.includes('另一条线索'))
        throw Error('resubmitted finished batch')
      const n = JSON.parse(r.prompt.split('材料清单\n')[1]).find((x: any) => x.text.includes('另一条线索')).n
      e.sender.send('reply', {
        id: r.id,
        delta: JSON.stringify({ hits: [{ n, quote: '另一条线索是门边的影子。' }] }),
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('继续研读 1 批').click()
  await expect(page.locator('.study-hit')).toHaveCount(2)
  await expect(page.getByRole('dialog')).toContainText('1 条未匹配')
  await page.locator('.study-hit').first().click()
  await page.locator('.study-hit').last().click()
  await shot('study')
  await by('用选中证据提问').click()
  await expect(page.locator('.pin')).toHaveCount(2)
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('另一条线索')
  await expect(page.locator('.preview')).toContainText('第一个证据')
  await expect(page.locator('.preview')).not.toContainText('假的证据')
  await expect(page.locator('.preview')).not.toContainText('风一直在吹')
  expect(faults).toEqual([])
})
test('real optional evidence extraction matches an original sentence in the sample', async () => {
  const provider = process.env.READER_LIVE
  test.skip(!provider, 'run explicitly to use provider quota')
  test.setTimeout(190000)
  await launch(fixtures.make('marginalia-evidence-live-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption(provider!)
  await page.getByPlaceholder('问这本书…').fill('哪句话准确说明了没有邮票的信在哪里被发现？只取直接证据。')
  await by('分段研读').click()
  await by('确认研读 1 批').click()
  await expect(page.locator('.study .warn, .study-hit').first()).toBeVisible({ timeout: 105000 })
  await shot('study-real-' + provider)
  await expect(page.locator('.study-results')).toContainText('旧桥北侧的邮筒')
  await page.locator('.study-hit').filter({ hasText: '旧桥北侧' }).first().click()
  await by('用选中证据提问').click()
  await page.locator('.pin .ellip').click()
  await expect
    .poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0])))
    .toContain('旧桥北侧')
  expect(faults).toEqual([])
})
test('tag and question a thought, export across books, answer citations stay clickable inside saved notes', async () => {
  const dir = fixtures.make('marginalia-topics-')
  await launch(dir)
  await by('阅读 看见一座城').click()
  await expect(page.locator('.prose')).toContainText('长椅')
  await selectText('长椅')
  await by('写想法').click()
  await page.getByPlaceholder('写下你的想法…').fill('这张椅子像一处小舞台')
  await page.getByPlaceholder('用逗号分隔标签').fill('空间，类比')
  await by('保存笔记').click()
  await by('笔记').click()
  await by('追问').click()
  await page.getByPlaceholder('问这本书…').fill('怎样评价我的理解？')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('这张椅子像一处小舞台')
  await expect(page.locator('.preview')).not.toContainText('#空间')
  await expect(page.locator('.preview')).toContainText('读者笔记')
  await page.keyboard.press('Escape')
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('写想法').click()
  await page.getByPlaceholder('写下你的想法…').fill('桥连接两个地方')
  await page.getByPlaceholder('用逗号分隔标签').fill('空间')
  await by('保存笔记').click()
  await by('笔记').click()
  await by('追问').click()
  await by('引用其他书').click()
  await by('其他书的笔记').click()
  await page.getByPlaceholder('搜索其他书的想法或标签').fill('空间')
  await expect(page.locator('.cross-result').first()).toBeVisible()
  await expect(page.locator('.cross-result').first()).toContainText('#空间', { timeout: 1300 })
  await shot('note-search')
  await page.locator('.cross-result').filter({ hasText: '舞台' }).first().click()
  await by('加入选文').click()
  await page.getByPlaceholder('问这本书…').fill('比较我对两种空间的解读。')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('这张椅子像一处小舞台')
  await expect(page.locator('.preview')).toContainText('桥连接两个地方')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '两种想法分别指向联结 [1] 和驻足 [2]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('确认发送').click()
  await by('存为笔记').click()
  await by('笔记').click()
  await page.locator('.notes').getByRole('button', { name: '查看引文 2' }).click()
  await expect(page.getByRole('dialog')).toContainText('看见一座城')
  await page.keyboard.press('Escape')
  await by('返回书架').click()
  await by('全部笔记').click()
  await by('标签 空间').click()
  await expect(page.locator('.library-note')).toHaveCount(2)
  await shot('tags')
  const md = join(dir, '空间.md')
  // File creation precedes completion, and an older export may already exist.
  writeFileSync(md, '旧副本')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as any
  }, md)
  await by('导出当前笔记').click()
  await expect(page.locator('.toast')).toContainText('已导出 2 条笔记')
  const output = readFileSync(md, 'utf8')
  expect(output).toContain('椅子像一处小舞台')
  expect(output).toContain('桥连接两个地方')
  expect(output).not.toContain('两种想法分别')
  expect(output).not.toContain('旧副本')
  expect(output.match(/yebian:\/\/read\//g)?.length).toBe(2)
  expect(faults).toEqual([])
})
test('PDF stream scrolls across pages, remembers location and supports multi-page evidence', async () => {
  const dir = fixtures.make('marginalia-stream-')
  const path = join(dir, 'Harbor.pdf')
  pdfFixture(path)
  await launch(dir)
  await importBooks([path])
  await by('阅读 Harbor').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await by('排版').click()
  await by('连续滚动').click()
  await page.keyboard.press('Escape')
  const stream = page.locator('.pdf-stream')
  await expect(stream.locator('.pdf-page')).toHaveCount(2)
  const spanPages = () =>
    stream.evaluate((root) => {
      const [a, b] = [...root.querySelectorAll('.textLayer')].map(
        (el) => el.querySelector('span')!.firstChild!,
      )
      const r = document.createRange()
      r.setStart(a, 9)
      r.setEnd(b, 8)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(r)
      root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
  await spanPages()
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await expect(page.locator('.pin')).toHaveCount(2)
  await page.getByPlaceholder('问这本书…').fill('比较这两页')
  await page.getByLabel('提问范围').selectOption('selection')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('第 1 页')
  await expect(page.locator('.preview')).toContainText('第 2 页')
  await page.keyboard.press('Escape')
  await spanPages()
  await by('写想法').click()
  await expect(page.getByRole('dialog')).toContainText('Northern', { timeout: 1800 })
  await page.getByPlaceholder('写下你的想法…').fill('跨页只记一个想法')
  await by('保存笔记').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(2)
  await by('笔记').click()
  await expect(page.locator('.note-item')).toHaveCount(1)
  await expect(page.locator('.note-item')).toContainText('Harbor')
  await expect(page.locator('.note-item')).toContainText('Northern')
  await by('追问').click()
  await expect(page.locator('.pin')).toHaveCount(2)
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('第 2 页')
  await expect(page.locator('.preview')).toContainText('跨页只记一个想法')
  await page.keyboard.press('Escape')
  await stream.evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await by('添加书签').click()
  await by('返回书架').click()
  await by('全部笔记').click()
  await expect(page.locator('.library-note').filter({ hasText: '跨页只记一个想法' })).toContainText(
    'Northern',
    { timeout: 1200 },
  )
  await by('我的书架').click()
  await by('阅读 Harbor').click()
  await expect(stream.locator('.pdf-page')).toHaveCount(2)
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await expect(by('取消书签')).toBeVisible()
  await by('上一页').click()
  await expect(page.locator('.page-num')).toContainText('1 / 2')
  await expect.poll(() => stream.evaluate((e) => e.scrollTop)).toBeLessThan(30)
  await stream.evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await by('排版').click()
  await by('单页').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pdf-page')).toHaveCount(1)
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  await page
    .locator('.textLayer span')
    .first()
    .click({ position: { x: 8, y: 10 } })
  await expect(page.getByPlaceholder('写下你的想法…')).toHaveValue('跨页只记一个想法')
  await by('删除').click()
  await by('确认删除').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size || 0)).toBe(0)
  expect(faults).toEqual([])
})
test('a single long chapter is seekable, preserves progress and uses bounded layout work on ordinary scroll', async () => {
  const dir = fixtures.make('marginalia-seek-')
  const file = join(dir, '一整章.txt')
  writeFileSync(
    file,
    Array.from(
      { length: 1500 },
      (_, n) => '行号 ' + String(n).padStart(4, '0') + '　海港的信号灯亮了。',
    ).join('\n'),
  )
  await launch(dir)
  await importBooks([file])
  await by('阅读 一整章').click()
  await expect(page.locator('.prose p')).toHaveCount(1500)
  const slider = page.getByRole('slider', { name: '阅读位置', exact: true })
  await expect(slider).toBeEnabled({ timeout: 2500 })
  await slider.evaluate((e: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, '50')
    e.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(page.locator('.page-footer')).toContainText('50%')
  const center = page.locator('.prose p').nth(750)
  await expect(center).toBeInViewport()
  const samples = await page.locator('.paper').evaluate(async (box) => {
    let count = 0
    const old = Range.prototype.getClientRects,
      oldBounds = Range.prototype.getBoundingClientRect
    Range.prototype.getClientRects = function () {
      count++
      return old.call(this)
    }
    Range.prototype.getBoundingClientRect = function () {
      count++
      return oldBounds.call(this)
    }
    box.scrollTop += 50
    for (let n = 0; n < 5; n++) await new Promise(requestAnimationFrame)
    Range.prototype.getClientRects = old
    Range.prototype.getBoundingClientRect = oldBounds
    return count
  })
  console.log('Text position measurements for a 1500-line scroll', samples)
  expect(samples).toBeGreaterThan(0)
  expect(samples).toBeLessThan(260)
  await by('返回书架').click()
  await by('阅读 一整章').click()
  await expect(center).toBeInViewport()
  await by('标为读完').click()
  await expect(page.locator('.page-footer')).toContainText('100%')
  await by('返回书架').click()
  await expect(page.locator('.book').filter({ hasText: '一整章' }).locator('progress')).toHaveAttribute(
    'value',
    '1',
  )
  expect(faults).toEqual([])
})
test('batch organize, recycle and restore, then confirm an explicit folder import', async () => {
  const dir = fixtures.make('marginalia-many-')
  const folder = join(dir, '选择的文件夹')
  mkdirSync(join(folder, '更多'), { recursive: true })
  pdfFixture(join(folder, '更多', 'Harbor.pdf'))
  writeFileSync(join(folder, '私密笔记.md'), 'this should not be scanned')
  await launch(join(dir, 'profile'))
  await expect(by('阅读 潮汐来信')).toBeVisible()
  await by('批量管理').click()
  await by('选择 潮汐来信').click()
  await by('选择 看见一座城').click()
  expect(
    await page
      .locator('.book-pick')
      .first()
      .evaluate(
        (n) =>
          n.getBoundingClientRect().x >
          n.parentElement!.getBoundingClientRect().x + n.parentElement!.clientWidth / 2,
      ),
  ).toBe(true)
  await shot('manage-books')
  await by('移动分组').click()
  await page.getByPlaceholder('选择或新建分组').fill('故事空间')
  await by('应用到 2 本书').click()
  await by('故事空间').click()
  await expect(page.locator('.shelf-books .book')).toHaveCount(2)
  await by('批量管理').click()
  await by('全选当前').click()
  await by('批量回收').click()
  await expect(page.getByRole('dialog')).toContainText('2 本')
  await by('确认移入回收站').click()
  await by('回收站').click()
  await expect(page.locator('.shelf-books .book')).toHaveCount(2)
  await expect(page.locator('.toast')).toContainText('已将 2 本移到回收站')
  await expect(page.locator('.shelf-books .book').first()).toContainText('恢复')
  await shot('trash-batch')
  await by('批量管理').click()
  await by('全选当前').click()
  await by('批量恢复').click()
  await by('故事空间').click()
  await expect(page.locator('.shelf-books .book')).toHaveCount(2)
  await by('我的书架').click()
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as any
    dialog.showMessageBox = (async (_: any, opts: any) => ({
      response: opts.message.includes('1 本') ? 1 : 0,
    })) as any
  }, folder)
  await by('导入文件夹').click()
  await expect(by('阅读 Harbor')).toBeVisible()
  await expect(by('阅读 私密笔记')).toHaveCount(0)
  expect(faults).toEqual([])
})
test('reading calendar saves an opt-in daily goal across launches and opens books from the day detail', async () => {
  const dir = fixtures.make('marginalia-calendar-')
  await launch(dir)
  await page.evaluate(async () => {
    const books = await window.reader.list()
    for (const book of books.slice(0, 2)) {
      await window.reader.tick(book.id, 50)
      await window.reader.tick(book.id, 65)
    }
  })
  await app.close()
  await launch(dir)
  await by('阅读统计').click()
  await by('设置目标').click()
  await page.getByLabel('每天阅读分钟数').fill('3')
  await by('保存目标').click()
  await expect(page.locator('.stats')).toContainText('今天已达标')
  await expect(page.locator('.day-list .history')).toHaveCount(2)
  await by('上个月').click()
  await expect(page.locator('.day-list .history')).toHaveCount(0)
  await by('回到今天').click()
  await expect(page.locator('.day-list .history')).toHaveCount(2)
  await shot('calendar')
  await app.close()
  await launch(dir)
  await by('阅读统计').click()
  await expect(page.locator('.stats')).toContainText('今天已达标')
  await page.locator('.day-list .history').first().click()
  await expect(page.locator('.prose')).toBeVisible()
  expect(faults).toEqual([])
})
test('an EPUB endnote opens in place or alongside its source sentence for a grounded question', async () => {
  const dir = fixtures.make('marginalia-note-links-')
  const files = join(dir, 'files')
  mkdirSync(files)
  execFileSync('/usr/bin/unzip', ['-q', resolve('dist/samples/tide.epub'), '-d', files])
  const opf = join(files, 'book.opf')
  writeFileSync(opf, readFileSync(opf, 'utf8').replaceAll('潮汐来信', '脚注试读'))
  const body = (s: string) =>
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>脚注</title></head><body>' +
    s +
    '</body></html>'
  writeFileSync(
    join(files, 'c0.xhtml'),
    body(
      '<p>两条刻线相差一寻<a epub:type="noteref" href="c2.xhtml#fn4"><sup>4</sup></a>。</p><p>无关句子不跟随。</p>',
    ),
  )
  writeFileSync(
    join(files, 'c2.xhtml'),
    body(
      '<aside epub:type="footnote" id="fn4"><p>这里的一寻，沿用本地渔人的记法。</p><a role="doc-backlink" href="c0.xhtml">↩</a></aside><aside id="fn5">后面的秘密。</aside>',
    ),
  )
  const file = join(dir, 'notes.epub')
  execFileSync('/usr/bin/zip', ['-q', '-0', file, 'mimetype'], { cwd: files })
  execFileSync(
    '/usr/bin/zip',
    ['-q', '-r', file, 'META-INF', 'book.opf', 'cover.png', 'nav.xhtml', 'c0.xhtml', 'c1.xhtml', 'c2.xhtml'],
    { cwd: files },
  )
  await launch(join(dir, 'library'))
  await importBooks([file])
  await by('阅读 脚注试读').click()
  await page.locator('.prose a[data-jump]').click()
  await expect(page.getByRole('dialog')).toContainText('本地渔人的记法', { timeout: 3000 })
  await expect(page.getByRole('dialog')).not.toContainText('后面的秘密')
  const foot = (await page.locator('.prose a[data-jump]').boundingBox())!
  const card = (await page.getByRole('dialog').boundingBox())!
  expect(
    Math.min(Math.abs(foot.y - card.y - card.height), Math.abs(card.y - foot.y - foot.height)),
  ).toBeLessThan(25)
  await shot('footnote')
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  await by('结合正文提问').click()
  await expect(page.locator('.pin')).toHaveCount(2)
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('两条刻线')
  await expect(page.locator('.preview')).toContainText('本地渔人')
  await expect(page.locator('.preview')).not.toContainText('无关句子')
  await expect(page.locator('.preview')).not.toContainText('后面的秘密')
  await page.keyboard.press('Escape')
  await page.locator('.prose a[data-jump]').focus()
  await page.keyboard.press('Enter')
  await by('打开注释原文').click()
  await expect(page.locator('.page-num')).toContainText('3 / 3')
  await by('回到刚才').click()
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  expect(faults).toEqual([])
})
test('opening an EPUB with a large unused asset does not require the complete archive', async () => {
  const dir = fixtures.make('marginalia-archive-')
  const files = join(dir, 'files')
  mkdirSync(files)
  execFileSync('/usr/bin/unzip', ['-q', resolve('dist/samples/tide.epub'), '-d', files])
  const opf = join(files, 'book.opf')
  writeFileSync(opf, readFileSync(opf, 'utf8').replaceAll('潮汐来信', '大书试读'))
  const path = join(dir, 'large.epub')
  writeFileSync(join(files, 'unused.bin'), '')
  truncateSync(join(files, 'unused.bin'), 96 * 1024 * 1024)
  execFileSync(
    '/usr/bin/zip',
    [
      '-q',
      '-0',
      path,
      'mimetype',
      'unused.bin',
      'META-INF/container.xml',
      'book.opf',
      'cover.png',
      'nav.xhtml',
      'c0.xhtml',
      'c1.xhtml',
      'c2.xhtml',
    ],
    { cwd: files },
  )
  await launch(join(dir, 'library'))
  await expect(by('阅读 潮汐来信')).toBeVisible()
  await app.evaluate(({ app }) => {
    const perf = () =>
      app
        .getAppMetrics()
        .filter((x) => x.type === 'Tab')
        .reduce((n, item) => n + item.memory.workingSetSize, 0)
    const initial = perf()
    const m = ((globalThis as any).bench = {
      initial,
      peak: initial,
      timer: setInterval(() => {
        m.peak = Math.max(m.peak, perf())
      }, 10),
    })
  })
  await importBooks([path])
  await by('阅读 大书试读').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const memory = await app.evaluate(() => {
    const m = (globalThis as any).bench
    clearInterval(m.timer)
    return { initial: m.initial, peak: m.peak, deltaMiB: Math.round((m.peak - m.initial) / 1024) }
  })
  console.log('96 MiB unused asset, renderer working set', memory)
  const id = await page.evaluate(
    async () => (await window.reader.list()).find((b) => b.title === '大书试读')!.id,
  )
  await expect(
    page.evaluate(async (id) => {
      try {
        await window.reader.bytes(id)
        return false
      } catch {
        return true
      }
    }, id),
  ).resolves.toBe(true)
  expect(faults).toEqual([])
})
test('draft question, scope and pinned evidence survive a book switch and stay separate for every dialogue', async () => {
  await launch(fixtures.make('marginalia-drafts-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const box = page.getByPlaceholder('问这本书…')
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('加入对照选文').click()
  await box.fill('这是谁写的？')
  await by('返回书架').click()
  await by('阅读 看见一座城').click()
  await expect(box).toHaveValue('')
  await expect(page.locator('.pin')).toHaveCount(0)
  await box.fill('另一篇的问题')
  await by('返回书架').click()
  await by('阅读 潮汐来信').first().click()
  await expect(box).toHaveValue('这是谁写的？')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection', { timeout: 2000 })
  await expect(page.locator('.pin')).toContainText('旧桥')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  await page.keyboard.press('Escape')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '来自选文。[1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('发送').click()
  await expect(by('存为笔记')).toBeVisible()
  await box.fill('这个桥还在吗？')
  await by('新建对谈').click()
  await expect(box).toHaveValue('')
  await expect(page.locator('.pin')).toHaveCount(0)
  await box.fill('未发送的独立问题')
  await page.getByLabel('提问范围').selectOption('read')
  await by('历史对谈').click()
  await expect(page.locator('.thread-list b').first()).toBeVisible()
  await shot('history')
  await page.locator('.thread-list b').first().click()
  await expect(box).toHaveValue('这个桥还在吗？')
  await expect(page.locator('.pin')).toContainText('旧桥')
  await by('新建对谈').click()
  await expect(box).toHaveValue('未发送的独立问题')
  await expect(page.getByLabel('提问范围')).toHaveValue('read')
  await by('返回书架').click()
  await by('阅读 潮汐来信').first().click()
  await expect(box).toHaveValue('未发送的独立问题')
  await expect(page.getByLabel('提问范围')).toHaveValue('read')
  expect(faults).toEqual([])
})
test('uncommitted notes stay safe on Escape, shelf shortcut or window close and can be discarded deliberately', async () => {
  await launch(fixtures.make('marginalia-guard-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('写想法').click()
  const field = page.getByPlaceholder('写下你的想法…')
  await field.fill('先别丢掉这段话')
  await page.keyboard.press('Escape')
  await expect(by('继续编辑')).toBeVisible({ timeout: 2000 })
  await by('继续编辑').click()
  await expect(field).toHaveValue('先别丢掉这段话')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('command', 'shelf'),
  )
  await expect(field).toHaveValue('先别丢掉这段话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect(by('继续编辑')).toBeVisible({ timeout: 2500 })
  await by('保存笔记').click()
  await by('笔记').click()
  await expect(page.locator('.notes')).toContainText('先别丢掉这段话')
  await selectText('邮筒')
  await by('写想法').click()
  await field.fill('不再需要的草稿')
  await page.keyboard.press('Escape')
  await by('放弃修改').click()
  await expect(field).not.toBeVisible()
  await expect(page.locator('.notes')).not.toContainText('不再需要的草稿')
  expect(faults).toEqual([])
})
test('on a compact window native shortcuts collect the selection, focus the agent and create a note at the reading position', async () => {
  await launch(fixtures.make('marginalia-compact-'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(820)
  const fit = async (selector: string) =>
    page.locator(selector).evaluateAll((list) =>
      list.every((el) => {
        const r = el.getBoundingClientRect()
        return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1
      }),
    )
  await expect(by('阅读 潮汐来信')).toBeVisible()
  await shot('shelf-compact')
  expect(await fit('.toolbar, .shelf-title, .rail')).toBe(true)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await expect(page.locator('.engine-line')).not.toBeVisible({ timeout: 1100 })
  expect((await page.locator('.leaf').boundingBox())!.width).toBeGreaterThanOrEqual(490)
  await shot('reader-compact')
  await by('专注阅读').click()
  await selectText('旧桥')
  const menu = async (label: string) =>
    app.evaluate(({ Menu, BrowserWindow }, name) => {
      const actions = Menu.getApplicationMenu()!.items.flatMap((item) => item.submenu?.items ?? [])
      const found = actions.find((x) => x.label === name)
      if (!found) throw Error('未找到菜单 ' + name)
      found.click(undefined as any, BrowserWindow.getAllWindows()[0], {} as any)
      return found.accelerator
    }, label)
  expect(await menu('选文提问')).toBe('CmdOrCtrl+Shift+J')
  await expect(page.getByPlaceholder('问这本书…')).toBeFocused()
  await expect(page.locator('.pin')).toContainText('旧桥')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await page.getByPlaceholder('问这本书…').fill('这个桥名有何特别？')
  await shot('ask-compact')
  expect(await fit('.compose .icon, .compose select, .reader-header, .page-footer, .pin')).toBe(true)
  await selectText('邮筒')
  expect(await menu('写想法')).toBe('CmdOrCtrl+Shift+M')
  await expect(page.getByRole('dialog').locator('blockquote')).toHaveText('邮筒')
  await page.getByPlaceholder('写下你的想法…').fill('写给谁')
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await by('笔记').click()
  await expect(page.locator('.notes')).toContainText('写给谁')
  await by('在当前位置写想法').click()
  await expect(by('保存笔记')).toBeDisabled()
  await expect(page.locator('.inline-note .palette,.modal .palette')).toHaveCount(0, { timeout: 1000 })
  await page.getByPlaceholder('写下你的想法…').fill('不用划线也可以写想法')
  await by('保存笔记').click()
  await expect(page.locator('.notes')).toContainText('不用划线也可以写想法')
  await page.locator('.notes article').filter({ hasText: '不用划线' }).getByText('追问').click()
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('不用划线也可以写想法')
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  expect(faults).toEqual([])
})
async function cropInOriginalPDF() {
  const dir = fixtures.make('page-figure-')
  const path = join(dir, '试读图例.pdf')
  pdfFixture(path)
  await launch(join(dir, 'library'))
  await importBooks([path])
  await by('阅读 试读图例').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await expect(by('框选本页提问')).toBeVisible({ timeout: 2200 })
  await by('框选本页提问').click()
  const board = page.locator('.figure-board')
  await expect(board).toBeVisible()
  const rect = (await board.boundingBox())!
  await page.mouse.move(rect.x + 0.015 * rect.width, rect.y + rect.height * 0.025)
  await page.mouse.down()
  await page.mouse.move(rect.x + 0.82 * rect.width, rect.y + rect.height * 0.2, { steps: 4 })
  await page.mouse.up()
  await expect(by('加入框选图片')).toBeEnabled()
  await shot('crop')
  await by('加入框选图片').click()
  const thumb = page.locator('.pin img')
  await expect(thumb).toBeVisible()
  await expect
    .poll(() =>
      thumb.evaluate((n) => (n as HTMLImageElement).naturalWidth / (n as HTMLImageElement).naturalHeight),
    )
    .toBeGreaterThan(3)
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
}
test('crop one PDF region as evidence, require a preview every time, honor removal, and preserve its source', async () => {
  await cropInOriginalPDF()
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).sent = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).sent.push(r)
      e.sender.send('reply', { id: r.id, delta: '画面上写着 Northern Harbor [1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  const calls = () => app.evaluate(() => (globalThis as any).sent.length)
  await page.getByPlaceholder('问这本书…').fill('图上写了什么？')
  await page.keyboard.press('Enter')
  const preview = page.locator('.figure-preview img')
  await expect(preview).toBeVisible()
  await expect(page.locator('.preview')).not.toContainText('Northern')
  await expect(page.locator('.preview')).not.toContainText('base64')
  await expect(page.locator('.review-info + .source-options')).toContainText('第 1 页 · 附图', {
    timeout: 1600,
  })
  await expect(page.locator('.preview')).toContainText('"位置":"第 1 页"')
  expect(await calls()).toBe(0)
  await shot('figure-preview')
  await expect(by('确认发送')).toBeInViewport({ ratio: 0.96, timeout: 1200 })
  const expected = await preview.getAttribute('src')
  await page.locator('.source-option input').first().uncheck()
  await expect(preview).not.toBeVisible()
  await expect(by('确认发送')).toBeDisabled()
  await page.keyboard.press('Escape')
  await by('发送').click()
  await expect(preview).toBeVisible()
  await by('确认发送').click()
  await expect(page.locator('.turn .answer')).toContainText('Northern')
  expect(await app.evaluate((_, url) => (globalThis as any).sent[0].image === url, expected)).toBeTruthy()
  await by('用 Claude 对照').click()
  await expect(preview).toBeVisible()
  await page.keyboard.press('Escape')
  await by('移除选文').click()
  await page.getByPlaceholder('问这本书…').fill('现在仅使用正文')
  await by('发送').click()
  await expect.poll(calls).toBe(2)
  expect(await app.evaluate(() => (globalThis as any).sent[1].image)).toBeUndefined()
  await by('返回书架').click()
  await by('阅读 试读图例').first().click()
  await page.locator('.sources summary').first().click()
  await expect(page.locator('.source img')).toBeVisible()
  await by('下一页').click()
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await by('查看引文 1').click()
  await expect(page.locator('.page-num')).toContainText('1 / 2')
  expect(faults).toEqual([])
})
test('a local EPUB illustration can be inspected, cropped or pinned whole without OCR', async () => {
  const title = resolve('.cache/idpf/moby-dick.epub')
  test.skip(!existsSync(title), 'requires optional IDPF sample')
  await launch(fixtures.make('page-original-art-'))
  await importBooks([title])
  await by('阅读 Moby-Dick').click()
  await page.locator('.prose img').first().click()
  await expect(by('加入整张图片')).toBeVisible({ timeout: 2200 })
  await by('加入整张图片').click()
  await expect(page.locator('.pin img')).toBeVisible()
  await page.getByPlaceholder('问这本书…').fill('插图的元素是什么？')
  await by('发送').click()
  await expect(page.locator('.figure-preview img')).toBeVisible()
  await page.keyboard.press('Escape')
  await by('移除选文').click()
  await expect(page.locator('.pin img')).toHaveCount(0)
  expect(faults).toEqual([])
})
test('real optional picture test uses only a region of an original generated PDF fixture', async () => {
  const provider = process.env.READER_LIVE
  test.skip(!provider, 'explicit use of account quota only')
  test.setTimeout(190000)
  await cropInOriginalPDF()
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption(provider!)
  await page
    .getByPlaceholder('问这本书…')
    .fill('图中的两个英文单词是什么？仅按原样抄写这两个单词，并标注出处。')
  await by('发送').click()
  await expect(page.locator('.preview')).not.toContainText('Northern')
  await by('确认发送').click()
  await expect(page.locator('.turn .answer, .recover')).toBeVisible({ timeout: 105000 })
  await expect(by('停止生成')).not.toBeVisible({ timeout: 65000 })
  await shot('live-picture-' + provider)
  await expect(page.locator('.answer')).toContainText('Northern Harbor')
  await expect(by('查看引文 1')).toBeVisible()
  expect(faults).toEqual([])
})
test('find the questions tied to this section and reopen an earlier thread at the exact turn and sentence', async () => {
  const dir = fixtures.make('marginalia-here-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: r.prompt.includes('信件') ? '关于信件 [1]' : '关于桥 [1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('加入对照选文').click()
  await page.getByPlaceholder('问这本书…').fill('桥的位置')
  await by('发送').click()
  await expect(by('存为笔记')).toBeVisible()
  await page.getByPlaceholder('问这本书…').fill('信件与它的关系')
  await by('发送').click()
  await expect(page.locator('.turn .answer')).toHaveCount(2)
  await by('新建对谈').click()
  await expect(by('本节对谈 2')).toBeVisible({ timeout: 1800 })
  await page.locator('.chapter-next').first().click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await expect(by('本节对谈 2')).not.toBeVisible()
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await by('阅读 潮汐来信').first().click()
  await by('打开目录').click()
  await expect(page.locator('.toc-item').first()).toBeVisible()
  await shot('toc')
  await page.locator('.toc-item').first().click()
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  await by('新建对谈').click()
  await by('本节对谈 2').click()
  await expect(page.locator('.here-result')).toHaveCount(2)
  await page.getByPlaceholder('搜索本节的问题、回答或原文').fill('信件')
  await expect(page.locator('.here-result')).toHaveCount(1)
  await shot('questions-here')
  await page.locator('.here-result').click()
  await expect(page.locator('.chosen-turn')).toContainText('关于信件')
  await expect
    .poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0])))
    .toBe('旧桥')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await expect(page.locator('.pin')).toContainText('旧桥')
  expect(faults).toEqual([])
})
test('math in an agent answer is legible in a narrow margin, without breaking source links or a saved copy', async () => {
  await launch(fixtures.make('page-math-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      const text =
        '原句提到了旧桥 [1]。如果用一个例子表示两点的直线距离，可以写成\n\n\\[d=\\sqrt{(x_2-x_1)^2+(y_2-y_1)^2}\\]\n\n另一种写法是 $d^2=a^2+b^2$。\n\n$$f(x)=' +
        'x_1+x_2+'.repeat(9) +
        'x_n$$'
      e.sender.send('reply', { id: r.id, delta: text })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByPlaceholder('问这本书…').fill('用直线距离举一个例子')
  await by('发送').click()
  await expect(page.locator('.chat .answer math')).toHaveCount(3)
  await expect(page.locator('.chat .answer .equation:not(.display)')).toHaveCSS('overflow-x', 'visible', {
    timeout: 1500,
  })
  await expect(page.locator('.chat .answer .equation.display').first()).toHaveCSS('overflow-x', 'auto')
  await shot('math')
  const width = await page.locator('.chat .answer').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(width).toBeLessThanOrEqual(2)
  await by('查看引文 1').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('target')?.size)).toBe(1)
  await by('存为笔记').click()
  await by('笔记').click()
  await expect(page.locator('.notes .answer msqrt')).toBeVisible()
  expect(faults).toEqual([])
})
test('a cold shelf fetches each visible thumbnail by its library ID, with the same cover after a restart', async () => {
  const dir = fixtures.make('page-cover-')
  const inspect = async () => {
    await expect(by('阅读 在页边读书')).toBeVisible()
    await expect
      .poll(() =>
        page
          .locator('.cover img')
          .evaluateAll((ns) => ns.filter((n) => (n as HTMLImageElement).naturalWidth > 80).length),
      )
      .toBe(3)
    const compact = await page.evaluate(async () => {
      const books = await window.reader.list()
      return {
        urls: books.every((b) => b.cover === 'margin://app/covers/' + b.id),
        bytes: JSON.stringify(books).length,
      }
    })
    expect(compact.urls).toBe(true)
    expect(compact.bytes).toBeLessThan(4000)
    await expect
      .poll(() => page.evaluate(async () => (await fetch('margin://app/covers/invalid')).ok))
      .toBe(false)
  }
  await launch(dir)
  await inspect()
  await app.close()
  await launch(dir)
  await inspect()
  await shot('shelf')
  expect(faults).toEqual([])
})
test('save a question offline, reopen only chosen sources and keep it queued through a failed send', async () => {
  const dir = fixtures.make('page-later-')
  const intercept = () =>
    app.evaluate(({ ipcMain }) => {
      ;(globalThis as any).laterCalls = []
      ipcMain.removeHandler('ask')
      ipcMain.handle('ask', (e, r) => {
        const calls = (globalThis as any).laterCalls
        calls.push(r.prompt)
        if (calls.length === 1) e.sender.send('reply', { id: r.id, done: true, error: '测试无网络' })
        else {
          e.sender.send('reply', { id: r.id, delta: '旧桥的北侧。[1]' })
          e.sender.send('reply', { id: r.id, done: true })
        }
      })
    })
  const calls = () => app.evaluate(() => (globalThis as any).laterCalls as string[])
  const field = () => page.getByPlaceholder('问这本书…')
  await launch(dir)
  await intercept()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await field().fill('明天核实这个方位')
  await expect(by('稍后问')).toBeVisible({ timeout: 1500 })
  await by('稍后问').click()
  await expect(page.locator('.source-option input')).toHaveCount(3)
  await page.locator('.source-option input').last().uncheck()
  await page.locator('.source-option input').nth(1).uncheck()
  await expect(page.locator('.preview')).toContainText('旧桥北侧')
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  await by('保存到稍后问').click()
  await expect(field()).toHaveValue('')
  await expect.poll(calls).toEqual([])
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await intercept()
  await by('阅读对谈').click()
  await expect(page.locator('.later-row')).toContainText('明天核实这个方位')
  await shot('ask-later')
  await page.locator('.later-open').click()
  await expect(field()).toHaveValue('明天核实这个方位')
  await expect(page.locator('.pin')).toHaveCount(1)
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await expect.poll(calls).toEqual([])
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  await by('确认发送').click()
  await expect(page.locator('.recover')).toContainText('测试无网络')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await expect(page.locator('.later-row')).toHaveCount(1)
  await page.locator('.later-open').click()
  await expect(field()).toHaveValue('明天核实这个方位')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('旧桥的北侧')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await expect(page.locator('.dialogue-row strong')).toHaveText('明天核实这个方位')
  await expect(page.locator('.later-row')).toHaveCount(0)
  expect((await calls()).length).toBe(2)
  for (const prompt of await calls()) {
    expect(prompt).toContain('旧桥北侧')
    expect(prompt).not.toContain('渡船停航')
  }
  expect(faults).toEqual([])
})

test('save a word, cloze its exact sentence, review offline, export, reopen and ask only about that excerpt', async () => {
  const dir = fixtures.make('reader-words-')
  const path = join(dir, '海边札记.txt')
  writeFileSync(
    path,
    'Rain fell at dusk. The ferry cast off at noon. A single buoy marked the edge of the channel.\n\n船离岸后，码头上的雾开始消散。',
  )
  await launch(dir)
  await importBooks([path])
  await by('阅读 海边札记').click()
  await expect(page.locator('.prose')).toContainText('cast off')
  const dlg = page.getByRole('dialog')
  const collect = async (term: string, meaning: string) => {
    await selectText(term)
    await by('选文更多操作').click({ timeout: 1700 })
    await by('加入生词本').click({ timeout: 2000 })
    await expect(dlg).toContainText(term)
    await page.getByPlaceholder('写下词义或用法…').fill(meaning)
    await by('保存生词').click()
    await expect(dlg).toHaveCount(0)
  }
  await collect('buoy', '浮标')
  await collect('消散', '逐渐散去')
  await collect('cast off', '离岸')
  await collect('cast off', '解缆，启航')
  await by('笔记').click()
  await page.getByLabel('筛选笔记').selectOption('word')
  await expect(page.locator('.note-item')).toHaveCount(3)
  await expect(page.locator('.note-item').filter({ hasText: 'cast off' })).toContainText(
    'The ferry cast off at noon.',
  )
  await by('返回书架').click()
  await by('生词本').click()
  await expect(page.locator('.word-entry')).toHaveCount(3)
  await shot('words')
  const file = join(dir, 'words.tsv')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as any
  }, file)
  await by('导出 TSV').click()
  await expect(page.locator('.toast')).toContainText('已导出 3 个词和例句')
  expect(readFileSync(file, 'utf8')).toContain(
    'cast off\tThe ferry cast off at noon.\t解缆，启航\t海边札记\tyebian://read/',
  )
  await page.getByPlaceholder('在生词本中查找').fill('启航')
  await by('开始复习').click()
  await expect(dlg).toContainText('The ferry ______ at noon.')
  await expect(dlg).not.toContainText('cast off')
  await expect(dlg).not.toContainText('启航')
  await shot('word-practice')
  await by('显示答案').click()
  await expect(dlg).toContainText('解缆，启航')
  await dlg.getByRole('button', { name: '已掌握', exact: true }).click()
  await expect(dlg).toHaveCount(0)
  await app.close()
  await launch(dir)
  await by('生词本').click()
  await by('查看已掌握').click()
  await expect(page.locator('.word-entry')).toHaveCount(1)
  await by('问用法').click()
  await expect(page.locator('.prose')).toContainText('cast off')
  await expect(page.getByPlaceholder('问这本书…')).toHaveValue(/cast off/)
  await by('预览发送内容').click()
  const preview = page.getByRole('dialog')
  await expect(preview).toContainText('The ferry cast off at noon.')
  await expect(preview).toContainText('解缆，启航')
  await expect(preview).not.toContainText('marked the edge')
  await expect(preview).not.toContainText('Rain fell')
  expect(faults).toEqual([])
})

test('follow up on a selected part of an answer with exact evidence and an explicit preview across relaunch', async () => {
  const dir = fixtures.make('reader-reply-')
  const intercept = () =>
    app.evaluate(({ ipcMain }) => {
      ;(globalThis as any).replies = []
      ipcMain.removeHandler('ask')
      ipcMain.handle('ask', (e, r) => {
        ;(globalThis as any).replies.push(r.prompt)
        e.sender.send('reply', {
          id: r.id,
          delta: r.prompt.includes('能证明吗')
            ? '单凭方位无法证明。[1]'
            : '前句不应附上。北侧意味着回乡的方向。后句也不应附上。[1]',
        })
        e.sender.send('reply', { id: r.id, done: true })
      })
    })
  const calls = () => app.evaluate(() => (globalThis as any).replies as string[])
  const box = () => page.getByPlaceholder('问这本书…')
  await launch(dir)
  await intercept()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByLabel('提问范围').selectOption('selection')
  await box().fill('最初的问题不应附上')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('回乡的方向')
  await page.locator('.answer').evaluate((root) => {
    const n = root.querySelector('p')!.firstChild!
    const phrase = '北侧意味着回乡的方向'
    const start = n.textContent!.indexOf(phrase)
    const r = document.createRange()
    r.setStart(n, start)
    r.setEnd(n, start + phrase.length)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(r)
  })
  await by('追问这条回答').click({ timeout: 2000 })
  await expect(page.locator('.reply-pin')).toContainText('北侧意味着回乡的方向')
  await expect(page.locator('.reply-pin')).not.toContainText('前句')
  await expect(page.locator('.pin')).toHaveCount(1)
  await box().fill('能证明吗？')
  await by('稍后问').click()
  await expect(page.locator('.preview')).toContainText('北侧意味着回乡的方向')
  await by('保存到稍后问').click()
  await expect(box()).toHaveValue('')
  await expect(page.locator('.reply-pin')).toHaveCount(0)
  await app.close()
  await launch(dir)
  await intercept()
  await by('阅读对谈').click()
  await page.locator('.later-open').click()
  await expect(page.locator('.reply-pin')).toContainText('北侧意味着回乡的方向')
  await expect(box()).toHaveValue('能证明吗？')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('待核对的 Codex 回答')
  await expect.poll(calls).toEqual([])
  await by('确认发送').click()
  await expect(page.locator('.answer')).toContainText('无法证明')
  const [prompt] = await calls()
  expect(prompt).toContain('北侧意味着回乡的方向')
  expect(prompt).toContain('旧桥北侧')
  expect(prompt).not.toMatch(/前句|后句|最初的问题|渡船停航/)
  await expect(page.locator('.reply-pin')).toHaveCount(0)
  await expect(page.locator('.reply-quote')).toContainText('北侧意味着回乡的方向')
  await shot('follow-quote')
  await by('追问这条回答').click()
  await expect(page.locator('.reply-pin')).toContainText('单凭方位无法证明')
  await page.getByLabel('提问范围').selectOption('read')
  await expect(page.locator('.reply-pin')).toHaveCount(0)
  expect(faults).toEqual([])
})

test('long manual quote cannot be silently shortened and study uses only that range', async () => {
  const dir = fixtures.make('reader-long-quote-')
  const src = join(dir, '自选片段.txt')
  const selection = '起点。' + '一排晚归的路人。'.repeat(1850) + '终点。'
  writeFileSync(src, '之前不可见。' + selection + '之后不可见。')
  await launch(dir)
  await importBooks([src])
  await by('阅读 自选片段').click()
  await expect(page.locator('.prose')).toContainText('起点')
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).asked = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).asked.push(r.prompt)
      e.sender.send('reply', { id: r.id, delta: '{"hits":[]}' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await selectText(selection)
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByPlaceholder('问这本书…').fill('有哪些人？')
  await by('发送').click()
  await expect(page.locator('.compose')).toContainText('12,000', { timeout: 1900 })
  await expect.poll(() => app.evaluate(() => (globalThis as any).asked.length)).toBe(0)
  await by('分段研读').click()
  await expect(page.locator('.study-summary')).toContainText('仅选文')
  await expect(page.locator('.study-summary')).toContainText('预计调用 2 次')
  await by('查看这一批的内容').click()
  await expect(page.locator('.study-preview')).toContainText('起点')
  await expect(page.locator('.study-preview')).not.toContainText('之前不可见')
  await page.getByLabel('选择发送批次').selectOption('1')
  await expect(page.locator('.study-preview')).toContainText('终点')
  await expect(page.locator('.study-preview')).not.toContainText('之后不可见')
  await by('确认研读 2 批').click()
  await expect(page.locator('.study-summary')).toContainText('已完成 2 / 2')
  const sent = await app.evaluate(() => (globalThis as any).asked as string[])
  expect(sent).toHaveLength(2)
  expect(
    sent
      .flatMap((p) => JSON.parse(p.split('材料清单\n')[1]))
      .map((x) => x.text)
      .join(''),
  ).toBe(selection)
  expect(faults).toEqual([])
})

test('save, find and apply a personal question form across books without old sources or an automatic send', async () => {
  const dir = fixtures.make('reader-templates-')
  const input = () => page.getByPlaceholder('问这本书…')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await input().fill('这个意象有几种解释？')
  await by('常用问法').click({ timeout: 1900 })
  await by('新建问法').click()
  await expect(page.getByLabel('问法内容')).toHaveValue('这个意象有几种解释？')
  await page.getByLabel('问法名称').fill('意象辨析')
  await by('保存问法').click()
  await expect(by('使用 意象辨析')).toBeVisible()
  await by('关闭').click()
  await app.close()
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).sent = 0
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', () => {
      ;(globalThis as any).sent++
    })
  })
  await by('阅读 看见一座城').click()
  await expect(page.locator('.prose')).toContainText('长椅')
  await selectText('长椅')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByLabel('提问范围').selectOption('selection')
  await input().press('/')
  await expect(by('使用 意象辨析')).toBeVisible()
  await shot('templates')
  await page.getByPlaceholder('搜索常用问法').fill('辨析')
  await page.getByPlaceholder('搜索常用问法').press('Enter')
  await expect(input()).toHaveValue('这个意象有几种解释？')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('长椅')
  await expect(page.locator('.preview')).not.toContainText('旧桥')
  await page.keyboard.press('Escape')
  await by('常用问法').click()
  await by('使用 双语精读').click()
  await expect(input()).toHaveValue(/英文[\s\S]*这个意象有几种解释？/)
  expect(await app.evaluate(() => (globalThis as any).sent)).toBe(0)
  await by('常用问法').click()
  await by('编辑问法 意象辨析').click()
  await by('删除问法').click()
  await by('确认删除').click()
  await expect(by('使用 意象辨析')).toHaveCount(0)
  expect(faults).toEqual([])
})

test('an ordinary mouse drag opens the excerpt toolbar and the help covers everyday agent shortcuts', async () => {
  await launch(fixtures.make('reader-pointer-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const bounds = await page.locator('.prose').evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const n = walker.currentNode
      const start = n.textContent!.indexOf('旧桥北侧')
      if (start < 0) continue
      const r = document.createRange()
      r.setStart(n, start)
      r.setEnd(n, start + 4)
      const { left, right, y, height } = r.getBoundingClientRect()
      return { left, right, y: y + height / 2 }
    }
    throw Error('missing sample')
  })
  await page.mouse.move(bounds.left + 1, bounds.y)
  await page.mouse.down()
  await page.mouse.move(bounds.right - 1, bounds.y, { steps: 16 })
  await page.mouse.up()
  await expect(page.locator('.selection-menu')).toBeVisible()
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await expect(page.locator('.pin .ellip')).toHaveText('旧桥北侧')
  await by('返回书架').click()
  await by('帮助').click()
  const help = page.getByRole('dialog')
  await shot('reader-help')
  for (const label of [
    '本书笔记',
    '白板',
    'Mermaid',
    '自由对话',
    '关联已有 EPUB',
    'DeepSeek',
    '对谈字号',
    '按需',
    'Codex',
    '常用问法',
    '追问',
    '稍后问',
    '生词本',
    '分批',
    '用词典查询',
    '找原文',
    '扩展检索词',
    '查看完整发送文本',
  ])
    await expect(help).toContainText(label, { timeout: 1500 })
  expect(faults).toEqual([])
})

test('per-provider model preferences and always-preview apply across relaunch, comparison and cancel', async () => {
  const dir = fixtures.make('page-config-')
  await launch(dir)
  await by('阅读设置').click()
  await expect(page.getByLabel('普通提问也先预览')).toBeVisible({ timeout: 1900 })
  await expect(page.getByRole('dialog')).toContainText('预启动时不会发送草稿')
  await expect(page.getByRole('dialog')).toContainText('最近 4 轮')
  await page.getByLabel('普通提问也先预览').check()
  await shot('model-settings')
  await page.getByLabel('模型名称').fill('custom-codex')
  await page.locator('.choices button').filter({ hasText: 'Claude' }).click()
  await expect(page.getByLabel('模型名称')).toHaveValue('')
  await page.getByLabel('模型名称').fill('custom-claude')
  await page.locator('.choices button').filter({ hasText: 'Codex' }).click()
  await expect(page.getByLabel('模型名称')).toHaveValue('custom-codex')
  await by('保存设置').click()
  await app.close()
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).models = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).models.push([r.provider, r.model])
      e.sender.send('reply', { id: r.id, delta: '来自第一封信。[1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  const models = () => app.evaluate(() => (globalThis as any).models)
  await by('阅读 潮汐来信').click()
  const input = page.getByPlaceholder('问这本书…')
  await input.fill('核对出处')
  await input.press('Enter')
  await expect(page.getByRole('dialog')).toContainText('custom-codex')
  expect(await models()).toEqual([])
  await page.keyboard.press('Escape')
  await expect(input).toHaveValue('核对出处')
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await by('发送').click()
  await expect(page.getByRole('dialog')).toContainText('custom-claude')
  expect(await models()).toEqual([])
  await by('确认发送').click()
  await expect(by('用 Codex 对照')).toBeVisible()
  expect(await models()).toEqual([['claude', 'custom-claude']])
  await by('用 Codex 对照').click()
  await expect(page.getByRole('dialog')).toContainText('custom-codex')
  await by('确认发送').click()
  await expect(page.locator('.answer')).toHaveCount(2)
  expect(await models()).toEqual([
    ['claude', 'custom-claude'],
    ['codex', 'custom-codex'],
  ])
  expect(faults).toEqual([])
})

async function englishBookSearch(dir: string) {
  const file = join(dir, '海湾笔记.txt')
  const paragraphs = Array.from(
    { length: 36 },
    (_, i) =>
      'Chapter ' +
      (i + 1) +
      '\nA pale sunset illuminated the quiet harbour. The deck remained dry and the yellow ropes hung above the sea. ',
  )
  paragraphs[6] += 'The helmsman returned a brass compass to the captain before breakfast.'
  writeFileSync(file, paragraphs.join('\n\n'))
  await launch(dir)
  await importBooks([file])
  await by('阅读 海湾笔记').click()
  await expect(page.locator('.prose')).toContainText('sunset')
  await page.getByLabel('提问范围').selectOption('book')
  await page
    .getByPlaceholder('问这本书…')
    .fill('舵手交还给船长的物品是什么？请用中文简答，保留物品英文原词并给出引用。')
}
test('unmatched Chinese question on English text offers an opt-in keyword plan, never silently sends a random sample', async () => {
  const dir = fixtures.make('reader-en-')
  await englishBookSearch(dir)
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).sent = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).sent.push(r.prompt)
      e.sender.send('reply', {
        id: r.id,
        delta: r.prompt.includes('检索助手')
          ? '{"keywords":["helmsman","captain"],"sections":[]}'
          : '是一个黄铜罗盘 brass compass。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  const calls = () => app.evaluate(() => (globalThis as any).sent as string[])
  await by('预览发送内容').click()
  await expect(page.getByRole('dialog')).toContainText('没有命中问题关键词', { timeout: 2000 })
  await expect(page.getByRole('dialog')).toContainText('抽样')
  expect(await calls()).toEqual([])
  await by('改用找原文').click()
  await by('让 Codex 扩展检索词').click()
  await expect(page.locator('.discovery-match').first()).toContainText('brass compass')
  await shot('keyword-plan')
  const plan = await calls()
  expect(plan).toHaveLength(1)
  expect(plan[0]).toContain('英文')
  expect(plan[0]).not.toContain('brass compass')
  await page.locator('.discovery-match').first().click()
  await page.getByPlaceholder('用逗号分隔关键词').fill('another word')
  await expect(page.locator('.discovery-match')).toHaveCount(0)
  await expect(page.locator('.discovery-picked')).toContainText('Chapter 7')
  await by('加入提问').click()
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('brass compass')
  expect((await calls())[1]).toContain('The helmsman returned')
  expect((await calls())[1]).not.toContain('Chapter 28')
  await by('查看引文 1').click()
  await expect(page.locator('.prose')).toContainText('brass compass')
  expect(faults).toEqual([])
})

test('real optional bilingual search finds an English passage through a Chinese question', async () => {
  const provider = process.env.READER_LIVE
  test.skip(!provider, 'requires two explicit model calls on a synthetic text')
  test.setTimeout(265000)
  const dir = fixtures.make('reader-en-live-')
  await englishBookSearch(dir)
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption(provider!)
  await by('预览发送内容').click()
  await by('改用找原文').click()
  await by('让 ' + (provider === 'claude' ? 'Claude' : 'Codex') + ' 扩展检索词').click()
  await expect(by('停止扩展')).not.toBeVisible({ timeout: 105000 })
  const hit = page.locator('.discovery-match').filter({ hasText: 'brass compass' }).first()
  await expect(hit).toBeVisible()
  await hit.click()
  await shot('live-terms-' + provider)
  await by('加入提问').click()
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('The helmsman returned')
  await expect(page.locator('.preview')).not.toContainText('Chapter 28')
  await page.keyboard.press('Escape')
  await by('发送').click()
  await expect(page.locator('.turn .answer, .recover')).toBeVisible({ timeout: 105000 })
  await expect(by('停止生成')).not.toBeVisible({ timeout: 65000 })
  await expect(page.locator('.answer')).toContainText(/brass compass/i)
  await by('查看引文 1').click()
  await expect(page.locator('.prose')).toContainText('brass compass')
  await expect
    .poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0])))
    .toContain('brass compass')
  await shot('live-bilingual-' + provider)
  expect(faults).toEqual([])
})

test('one incidental hit in a long search requires confirmation and keeps the warning in the conversation', async () => {
  const dir = fixtures.make('reader-single-hit-')
  const file = join(dir, '雾锁海湾.txt')
  const sections = Array.from({ length: 30 }, (_, i) => 'Chapter ' + (i + 1) + '\n今天的海浪拍着船舷。')
  sections[4] += '清晨的目击者说，门框靠南的一侧被红漆标记。'
  sections[15] += 'A thick fog arrived at daybreak, delaying the departure.'
  writeFileSync(file, sections.join('\n\n'))
  await launch(dir)
  await importBooks([file])
  await by('阅读 雾锁海湾').click()
  await expect(page.locator('.prose')).toContainText('船舷')
  await page.getByLabel('提问范围').selectOption('book')
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).asked = 0
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).asked++
      e.sender.send('reply', { id: r.id, delta: '证据不足。材料只谈到门框。[1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('清晨出发为何推迟？')
  await by('预览发送内容').click()
  await expect(page.getByRole('dialog')).toContainText('只命中「清晨」', { timeout: 2800 })
  await expect(page.locator('.preview')).toContainText('只命中一个检索词')
  await expect(by('改用找原文')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).asked)).toBe(0)
  await shot('single-hit')
  await by('确认发送').click()
  await expect(page.locator('.answer')).toContainText('证据不足')
  expect(await app.evaluate(() => (globalThis as any).asked)).toBe(1)
  await by('返回书架').click()
  await by('阅读 雾锁海湾').click()
  await expect(page.locator('.sampling-label')).toContainText('只命中「清晨」')
  expect(faults).toEqual([])
})

test('compact confirmation leads with the question and readable evidence, keeps actions visible and sends exact inspected text', async () => {
  await launch(fixtures.make('reader-review-'))
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setSize(820, 580)
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).sentText = r.prompt
      e.sender.send('reply', { id: r.id, delta: '证据只有旧桥两字。[1]' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByPlaceholder('问这本书…').fill('邮筒在哪里？')
  await by('预览发送内容').click()
  await expect(page.locator('.review-question')).toBeInViewport({ ratio: 0.99, timeout: 1500 })
  await expect(page.locator('.review-question')).toHaveText('邮筒在哪里？')
  await expect(page.locator('.source-option').nth(1)).toContainText('渡船停航')
  await expect(page.locator('.source-option').nth(2)).toContainText('没有邮票的信')
  await expect(page.locator('.preview')).not.toBeVisible()
  await expect(by('确认发送')).toBeInViewport({ ratio: 1 })
  await shot('preview-compact')
  await page.locator('.source-option input').nth(1).uncheck()
  await page.locator('.source-option input').nth(2).uncheck()
  await by('查看完整发送文本').click()
  await expect(page.locator('.preview')).toBeVisible()
  await expect(page.locator('.preview')).not.toContainText('渡船停航')
  await expect(page.locator('.preview')).toContainText('旧桥')
  await expect(by('确认发送')).toBeInViewport({ ratio: 1 })
  const exact = await page.locator('.preview').textContent()
  await by('返回材料').click()
  await expect(page.locator('.source-option input').nth(1)).not.toBeChecked()
  await by('确认发送').click()
  await expect(page.locator('.answer')).toContainText('旧桥')
  expect(await app.evaluate(() => (globalThis as any).sentText)).toBe(exact)
  expect(faults).toEqual([])
})

test('export only chosen conversation turns, keep private excerpts optional and match the saved Markdown to its preview', async () => {
  const dir = fixtures.make('reader-transcript-')
  const path = join(dir, '对谈.md')
  await launch(dir)
  await app.evaluate(({ dialog, ipcMain }, path) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as any
    let count = 0
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', {
        id: r.id,
        delta: ++count === 1 ? '第一轮回答不能出现在只选第二轮的文件里。[1]' : '第二轮回答，桥北侧。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  }, path)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await expect(by('导出本次对谈')).toHaveCount(0)
  await selectText('渡船停航的第七天，旧桥北侧的邮筒里，多出一封没有邮票的信。')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByLabel('提问范围').selectOption('selection')
  const input = page.getByPlaceholder('问这本书…')
  await input.fill('这封信出现在哪里？')
  await by('发送').click()
  await expect(page.locator('.answer')).toHaveCount(1)
  await input.fill('邮筒位于桥的哪个方向？')
  await by('发送').click()
  await expect(page.locator('.answer')).toHaveCount(2)
  await input.fill('留在这里的未发草稿')
  await expect(by('导出本次对谈')).toBeVisible({ timeout: 2000 })
  await by('导出本次对谈').click()
  await expect(page.getByLabel('导出内容')).toHaveValue('links')
  await page.getByLabel('导出第 1 轮').uncheck()
  await shot('transcript')
  await by('预览文件').click()
  const pre = page.locator('.transcript pre')
  await expect(pre).toContainText('邮筒位于桥的哪个方向')
  await expect(pre).toContainText('yebian://read/')
  await expect(pre).not.toContainText(/这封信出现在哪里|第一轮回答|渡船停航|未发草稿|你是页边/)
  await by('返回选择').click()
  await page.getByLabel('导出内容').selectOption('evidence')
  await by('预览文件').click()
  await expect(pre).toContainText('渡船停航')
  await by('返回选择').click()
  await page.getByLabel('导出内容').selectOption('text')
  await by('预览文件').click()
  await expect(pre).not.toContainText('yebian://')
  await expect(pre).not.toContainText('渡船停航')
  const text = await pre.textContent()
  await by('保存 Markdown').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(readFileSync(path, 'utf8')).toBe(text)
  await expect(input).toHaveValue('留在这里的未发草稿')
  expect(faults).toEqual([])
})

test('two different sentences referring to the same evidence navigate independently in chat and saved notes', async () => {
  const dir = fixtures.make('reader-multi-cite-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  const excerpt = '渡船停航的第七天，旧桥北侧的邮筒里，多出一封没有邮票的信。'
  await expect(page.locator('.prose')).toContainText(excerpt)
  await selectText(excerpt)
  await by('选文更多操作').click({ timeout: 1700 })
  await by('到对谈提问').click()
  await page.getByLabel('提问范围').selectOption('selection')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, req) => {
      e.sender.send('reply', {
        id: req.id,
        delta: '地点是“**旧桥北侧**的邮筒里” [1]。\n\n来物是“一封没有邮票的信” [1]。',
      })
      e.sender.send('reply', { id: req.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('地点和来物分别是什么？请给出两处原句。')
  await by('发送').click()
  const highlight = () => page.evaluate(() => String(Array.from(CSS.highlights.get('target') ?? [])[0]))
  const links = page.locator('.chat .turn .answer [data-cite]')
  await expect(links).toHaveCount(2)
  await links.nth(1).click()
  await expect.poll(highlight, { timeout: 1800 }).toBe('一封没有邮票的信')
  await links.first().click()
  await expect.poll(highlight, { timeout: 1800 }).toBe('旧桥北侧的邮筒里')
  await expect(page.locator('.proof summary')).toContainText('2 处引文匹配原字句')
  await page.locator('.proof summary').click()
  await links.nth(1).click()
  await expect.poll(highlight).toBe('一封没有邮票的信')
  await shot('citation-pair')
  await by('存为笔记').click()
  await by('笔记').click()
  await expect(page.locator('.notes .answer')).toContainText('没有邮票')
  await by('返回书架').click()
  await by('阅读 潮汐来信').first().click()
  await by('笔记').click()
  const notes = page.locator('.notes .answer [data-cite]')
  await notes.first().click()
  await expect.poll(highlight).toBe('旧桥北侧的邮筒里')
  await notes.nth(1).click()
  await expect.poll(highlight).toBe('一封没有邮票的信')
  expect(faults).toEqual([])
})

test('an image-only quotation opens the exact crop for manual verification without calling the model again', async () => {
  await cropInOriginalPDF()
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).sent = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, req) => {
      ;(globalThis as any).sent.push(req)
      e.sender.send('reply', { id: req.id, delta: '上面写着“Northern Harbor” [1]。' })
      e.sender.send('reply', { id: req.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('框出的图上写着什么？')
  await by('发送').click()
  const expected = await page.locator('.figure-preview img').getAttribute('src')
  await by('确认发送').click()
  const summary = page.locator('.proof summary')
  await expect(summary).toContainText('1 处引文需看图核对', { timeout: 1850 })
  await summary.click()
  await expect(page.locator('.proof')).not.toContainText('原文未找到')
  await page.locator('.proof button').click()
  const proof = page.getByRole('dialog', { name: '看图核对引文' })
  await expect(proof).toContainText('Northern Harbor')
  await expect(proof).toContainText('第 1 页')
  await expect(proof.locator('img')).toBeInViewport()
  expect((await proof.locator('img').getAttribute('src')) === expected).toBeTruthy()
  await shot('check-picture')
  await page.keyboard.press('Escape')
  await expect(proof).toHaveCount(0)
  await by('返回书架').click()
  await by('阅读 试读图例').first().click()
  await page.locator('.proof summary').click()
  await page.locator('.proof button').click()
  await expect(proof).toBeVisible()
  expect((await proof.locator('img').getAttribute('src')) === expected).toBeTruthy()
  await by('定位原页').click()
  await expect(proof).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as any).sent.length)).toBe(1)
  expect(faults).toEqual([])
})

test('model and effort pickers follow CLI capabilities, persist per model and are included in actual agent requests', async () => {
  const dir = fixtures.make('reader-effort-')
  const setup = async () => {
    await launch(dir)
    await app.evaluate(({ ipcMain }) => {
      ;(globalThis as any).calls = []
      ipcMain.removeHandler('modelCatalog')
      ipcMain.handle('modelCatalog', (_e, p) =>
        p === 'claude'
          ? [
              { id: 'opus', label: 'Opus 5.5', levels: ['low', 'high', 'max'] },
              { id: 'sonnet', label: 'Sonnet 5.5', levels: ['low', 'high', 'max'] },
            ]
          : [
              { id: 'gpt-big', label: 'GPT Big', levels: ['medium', 'high', 'ultra'] },
              { id: 'gpt-little', label: 'GPT Little', levels: ['low', 'medium', 'high'] },
            ],
      )
      ipcMain.removeHandler('ask')
      ipcMain.handle('ask', (e, r) => {
        ;(globalThis as any).calls.push({
          model: r.model,
          provider: r.provider,
          effort: r.effort,
          prompt: r.prompt,
        })
        e.sender.send('reply', { id: r.id, delta: '信在旧桥 [1]。' })
        e.sender.send('reply', { id: r.id, done: true })
      })
    })
    await by('阅读 潮汐来信').first().click()
    await expect(page.locator('.prose')).toContainText('旧桥')
  }
  const controls = () => {
    const box = page.locator('.chat .compose')
    return {
      model: box.getByLabel('选择模型', { exact: true }),
      effort: box.getByLabel('推理强度', { exact: true }),
      engine: box.getByLabel('选择 Agent'),
    }
  }
  const calls = () => app.evaluate(() => (globalThis as any).calls)
  await setup()
  await expandModels()
  const { model, effort, engine } = controls()
  await expect(model).toBeVisible({ timeout: 1400 })
  await expect(model).toContainText('GPT Big')
  await model.selectOption('gpt-big')
  await effort.selectOption('ultra')
  await model.selectOption('gpt-little')
  await expect(effort).toHaveValue('medium')
  await expect(effort.locator('option[value="ultra"]')).toHaveCount(0)
  await model.selectOption('gpt-big')
  await expect(effort).toHaveValue('ultra')
  await engine.selectOption('claude')
  await expect(model).toContainText('Sonnet 5.5')
  await model.selectOption('sonnet')
  await effort.selectOption('high')
  await by('问答设置').click()
  const settings = page.getByRole('dialog')
  await expect(settings.getByLabel('选择模型', { exact: true })).toHaveValue('sonnet')
  await expect(settings.getByLabel('推理强度', { exact: true })).toHaveValue('high')
  await settings.getByLabel('推理强度', { exact: true }).selectOption('low')
  await by('保存设置').click()
  await expect(effort).toHaveValue('low')
  await expect.poll(calls).toEqual([])
  await by('返回书架').click()
  await app.close()
  await setup()
  await expandModels()
  await expect(controls().model).toHaveValue('sonnet')
  await expect(controls().effort).toHaveValue('low')
  await page.getByPlaceholder('问这本书…').fill('位置？')
  await by('预览发送内容').click()
  await expect(page.getByRole('dialog')).toContainText('sonnet')
  await expect(page.getByRole('dialog')).toContainText('low')
  await by('确认发送').click()
  await expect(by('用 Codex 对照')).toBeVisible()
  await expect(page.locator('.turn .provider')).toContainText('sonnet')
  await expect(page.locator('.turn .provider')).toContainText('low')
  await by('用 Codex 对照').click()
  await expect(page.getByRole('dialog')).toContainText('gpt-big')
  await expect(page.getByRole('dialog')).toContainText('ultra')
  await by('确认发送').click()
  await expect(page.locator('.turn .answer')).toHaveCount(2)
  const sent = await calls()
  expect(sent.map((r: any) => [r.provider, r.model, r.effort])).toEqual([
    ['claude', 'sonnet', 'low'],
    ['codex', 'gpt-big', 'ultra'],
  ])
  expect(sent[0].prompt).toBe(sent[1].prompt)
  await controls().engine.selectOption('codex')
  await expect(controls().model).toHaveValue('gpt-big')
  await expect(controls().effort).toHaveValue('ultra')
  expect(faults).toEqual([])
})

test('physical PDF position follows continuous scrolling, can be omitted, and returns to the ask page in a saved conversation', async () => {
  const dir = fixtures.make('reader-pdf-where-')
  const path = join(dir, '翻页定位.pdf')
  pdfFixture(path)
  await launch(dir)
  await importBooks([path])
  await by('阅读 翻页定位').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  const locate = by('附上当前阅读位置')
  await expect(locate).toContainText('第 1 页', { timeout: 1800 })
  await by('排版').click()
  await by('连续滚动').click()
  await page.keyboard.press('Escape')
  const stream = page.locator('.pdf-stream')
  await expect(stream.locator('.pdf-page')).toHaveCount(2)
  await stream.evaluate((e) => (e.scrollTop = e.scrollHeight))
  await expect(locate).toContainText('第 2 页')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).pagePrompt = r.prompt
      e.sender.send('reply', { id: r.id, delta: '这是第二页 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('我现在看的这一页讲了什么？')
  await page.getByLabel('提问范围').selectOption('screen')
  await locate.click()
  await expect(locate).toHaveAttribute('aria-pressed', 'false')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).not.toContainText('当前阅读位置')
  await expect(page.locator('.preview')).toContainText('范围 本页正文', { timeout: 1200 })
  await expect(page.locator('.review-info')).toContainText('本页正文')
  await page.keyboard.press('Escape')
  await locate.click()
  await by('预览发送内容').click()
  await expect(page.locator('.review-info')).toContainText('第 2 页')
  const prompt = await page.locator('.preview').textContent()
  expect(prompt).toMatch(/当前阅读位置.*PDF.*第 2 页.*共 2 页/)
  expect(prompt).toContain('Northern Harbor')
  await shot('pdf-here-preview')
  await by('确认发送').click()
  await expect(page.locator('.turn .answer')).toContainText('第二页')
  expect(await app.evaluate(() => (globalThis as any).pagePrompt)).toBe(prompt)
  await by('上一页').click()
  await expect(locate).toContainText('第 1 页')
  await by('返回书架').click()
  await by('阅读 翻页定位').first().click()
  await expect(locate).toContainText('第 1 页')
  await by('回到提问时的阅读位置').click()
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await expect(locate).toContainText('第 2 页')
  expect(faults).toEqual([])
})

test('reflow position matches the actual turned page and only visible words enter screen mode without adjacent spoilers', async () => {
  const dir = fixtures.make('reader-visible-')
  const file = join(dir, '海岸笔记.txt')
  writeFileSync(
    file,
    Array.from(
      { length: 200 },
      (_, i) => '海岸考察第' + String(i + 1).padStart(3, '0') + '次，记录风向、气压与潮水的高度。',
    ).join('\n'),
  )
  await launch(dir)
  await importBooks([file])
  await by('阅读 海岸笔记').click()
  await expect(page.locator('.prose')).toContainText('第001次')
  await by('排版').click()
  await by('翻页').click()
  await page.keyboard.press('Escape')
  const place = by('附上当前阅读位置')
  await expect(place).toContainText('第 1 页', { timeout: 1600 })
  await by('下一页').click()
  await expect(place).toContainText('第 2 页')
  const pageNo = await page.locator('.column-count').textContent()
  const count = Number(pageNo?.split('/')[1])
  expect(count).toBeGreaterThan(3)
  await page.getByLabel('提问范围').selectOption('screen')
  await page.getByPlaceholder('问这本书…').fill('这一页有哪些记录？')
  await by('预览发送内容').click()
  const body = page.locator('.preview')
  await expect(body).toContainText('本节第 2 页，共 ' + count + ' 页')
  await expect(body).not.toContainText('第001次')
  await expect(body).not.toContainText('第200次')
  const visible = await page.locator('.sheet').evaluate((root) => {
    const rect = root.getBoundingClientRect()
    const nodes = [...root.querySelectorAll('p')].filter((n) =>
      [...n.getClientRects()].some((r) => r.left >= rect.left - 1 && r.right <= rect.right + 1),
    )
    return nodes
      .map((n) => n.textContent)
      .filter(Boolean)
      .slice(1, -1)
  })
  expect(visible.length).toBeGreaterThan(2)
  for (const line of visible) await expect(body).toContainText(line!)
  await page.keyboard.press('Escape')
  await by('下一页').click()
  await expect(place).toContainText('第 3 页')
  await by('预览发送内容').click()
  await expect(body).toContainText('本节第 3 页')
  await expect(body).not.toContainText(visible[1]!)
  await page.keyboard.press('Escape')
  await shot('reflow-position')
  expect(faults).toEqual([])
})

async function dragDock(handle: import('@playwright/test').Locator, x: number, y?: number) {
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 120))
  await page.mouse.down()
  await page.mouse.move(x, y ?? box.y + Math.min(box.height / 2, 120), { steps: 8 })
  await page.mouse.up()
}
async function zoomReadingPane(name: '对谈' | '笔记', value: number) {
  await by('侧栏字号与排版').click()
  const slider = page.getByRole('slider', { name: name + '缩放', exact: true })
  await slider.evaluate((node, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, String(v))
    node.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
  await expect(slider).toHaveValue(String(value))
  await by('关闭侧栏排版').click()
}
const dockWidth = () => page.locator('.margin').evaluate((e) => e.getBoundingClientRect().width)
test('reader sidebar expands far beyond 740, fills and restores the window and persists independent working zoom', async () => {
  const dir = fixtures.make('reader-wide-dock-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  const handle = page.locator('.margin .resizer')
  await expect(page.locator('.prose')).toContainText('旧桥')
  await dragDock(handle, 280)
  const width = await page.evaluate(() => innerWidth)
  await expect.poll(dockWidth, { timeout: 1300 }).toBeGreaterThan(width - 285)
  await expect(by('增大对谈字号')).toBeVisible()
  const bookSize = await page.locator('.prose').evaluate((n) => getComputedStyle(n).fontSize)
  const sendHeight = await by('找原文').evaluate((n) => n.getBoundingClientRect().height)
  await by('增大对谈字号').click()
  await by('增大对谈字号').click()
  await expect(by('重置对谈字号')).toContainText('18')
  expect(await by('找原文').evaluate((n) => n.getBoundingClientRect().height)).toBe(sendHeight)
  await zoomReadingPane('对谈', 120)
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1.2')
  expect(await by('找原文').evaluate((n) => n.getBoundingClientRect().height)).toBeCloseTo(sendHeight, 0)
  await expect(page.locator('.prose')).toHaveCSS('font-size', bookSize)
  await page.getByPlaceholder('问这本书…').fill('一条暂时保留的问题')
  await by('铺满窗口').click()
  await expect.poll(dockWidth).toBe(width)
  await shot('agent-expanded')
  await by('还原侧栏').click()
  await expect.poll(dockWidth).toBeCloseTo(width - 280, 0)
  await dragDock(handle, 16)
  await expect.poll(dockWidth).toBeGreaterThan(width - 20)
  await dragDock(handle, width - 500)
  await expect.poll(dockWidth).toBeCloseTo(500, 0)
  await expect(page.getByPlaceholder('问这本书…')).toHaveValue('一条暂时保留的问题')
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await by('阅读 潮汐来信').first().click()
  await expect(by('重置对谈字号')).toContainText('18')
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1.2')
  await expect.poll(dockWidth).toBeCloseTo(500, 0)
  await zoomReadingPane('对谈', 100)
  await by('重置对谈字号').click()
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1')
  await page.locator('.margin .resizer').dblclick()
  await expect.poll(dockWidth).toBe(372)
  await expect(page.locator('.margin')).toBeVisible()
  expect(faults).toEqual([])
})

test('zoom shortcuts follow the side last used: conversation, notes or the book', async () => {
  await launch(fixtures.make('reader-zoom-target-'))
  await by('阅读 潮汐来信').click()
  const prose = page.locator('.prose')
  await expect(prose).toContainText('旧桥')
  const press = (cmd: 'plus' | 'minus') =>
    app.evaluate(
      ({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0].webContents.send('command', c),
      cmd,
    )
  const chat = page.locator('.dock-chat')
  const notes = page.locator('.dock-notes')
  const size = () => prose.evaluate((n) => parseFloat(getComputedStyle(n).fontSize))
  const original = await size()
  await press('plus')
  await expect.poll(size).toBe(original + 2)
  await expect(chat).toHaveCSS('zoom', '1')

  await page.locator('.dock-tools').getByRole('button', { name: '对谈', exact: true }).click()
  await press('plus')
  await expect(chat).toHaveCSS('zoom', '1.1')
  // Plain text in the panel takes no keyboard focus, but still selects the side.
  await prose.click({ position: { x: 5, y: 5 } })
  await page.getByText('和这本书对谈', { exact: true }).click()
  await press('plus')
  await expect(chat).toHaveCSS('zoom', '1.2')
  const field = page.getByPlaceholder('问这本书…')
  await field.click()
  await press('minus')
  await expect(chat).toHaveCSS('zoom', '1.1')
  await field.press('Meta+Shift+Equal')
  await expect(chat).toHaveCSS('zoom', '1.2')
  expect(await size()).toBe(original + 2)

  await by('同时显示对谈和笔记').click()
  await notes.click({ position: { x: 8, y: 8 } })
  await press('plus')
  await expect(notes).toHaveCSS('zoom', '1.1')
  await expect(chat).toHaveCSS('zoom', '1.2')
  expect(await size()).toBe(original + 2)

  await prose.click({ position: { x: 5, y: 5 } })
  await press('minus')
  await expect.poll(size).toBe(original)
  await field.click()
  await by('关闭侧栏').click()
  await press('plus')
  await expect.poll(size).toBe(original + 2)
  await expect(chat).toHaveCSS('zoom', '1.2')
  expect(faults).toEqual([])
})

test('simultaneous chat and notes support independent resizing, direct writing, saving answers and following up while keeping both open', async () => {
  const dir = fixtures.make('reader-split-writing-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const split = by('同时显示对谈和笔记')
  await expect(split).toBeVisible({ timeout: 1500 })
  await split.click()
  const chat = page.locator('.chat')
  const notes = page.locator('.notes')
  await expect(chat).toBeVisible()
  await expect(notes).toBeVisible()
  const a = (await chat.boundingBox())!,
    b = (await page.locator('.dock-notes').boundingBox())!
  expect(b.x).toBeGreaterThan(a.x + 290)
  expect(Math.abs(a.y - b.y)).toBeLessThan(5)
  await dragDock(page.getByRole('separator', { name: '调整对谈与笔记比例' }), b.x + 33)
  expect((await chat.boundingBox())!.width).toBeGreaterThan(a.width + 15)
  await selectText('旧桥北侧的邮筒里')
  await by('写想法').click()
  const writing = page.getByPlaceholder('写下你的想法…')
  await expect(writing).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await writing.fill('这封信故意不贴邮票，像是有人亲手放进去。')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).outbound = r.prompt
      e.sender.send('reply', {
        id: r.id,
        delta: '地点是“旧桥北侧的邮筒里” [1]。\n\n“没有邮票”是线索，无法仅据此认定是谁投信。',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  const box = page.getByPlaceholder('问这本书…')
  await box.fill('哪句话交代了发现信的位置？')
  await by('发送').click()
  await expect(by('存为笔记')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).outbound)).not.toContain('有人亲手放进去')
  await by('存为笔记').click()
  await expect(writing).toHaveValue(/有人亲手放进去/)
  await shot('write-with-agent')
  await by('返回书架').click()
  await expect(page.getByText('这条笔记有尚未保存的修改。')).toBeVisible()
  await by('继续编辑').click()
  await expect(writing).toBeFocused()
  await by('保存笔记').click()
  await expect(notes.locator('.note-item')).toHaveCount(2)
  await notes.locator('.note-item').filter({ hasText: '有人亲手放进去' }).getByText('追问').click()
  await expect(chat.locator('.pin')).toBeVisible()
  await expect(notes).toBeVisible()
  await expect(chat).toBeVisible()
  await shot('reader-both')
  await by('专注阅读').click()
  await expect(chat).not.toBeVisible()
  await by('退出专注').click()
  await expect(notes).toBeVisible()
  await expect(chat).toBeVisible()
  await by('返回书架').click()
  await by('阅读 潮汐来信').first().click()
  await expect(page.locator('.notes .note-item')).toHaveCount(2)
  await expect(chat).toBeVisible()
  expect(faults).toEqual([])
})

test('small reader stacks chat with notes and maintains access to the composer at high zoom', async () => {
  await launch(fixtures.make('reader-narrow-dock-'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await by('阅读 潮汐来信').click()
  const split = by('同时显示对谈和笔记')
  await expect(split).toBeVisible({ timeout: 1200 })
  await split.click()
  const chat = page.locator('.chat'),
    notes = page.locator('.notes')
  await expect(chat).toBeInViewport()
  await expect(notes).toBeInViewport()
  const a = (await chat.boundingBox())!,
    b = (await notes.boundingBox())!
  expect(b.y).toBeGreaterThan(a.y + 215)
  await expect(by('在当前位置写想法')).toBeInViewport()
  await expect(by('发送')).toBeInViewport()
  await shot('stacked')
  const composeHeight = () => page.locator('.compose').evaluate((e) => e.getBoundingClientRect().height)
  const before = await composeHeight()
  for (let i = 0; i < 5; i++) await by('增大对谈字号').click()
  await expect(by('重置对谈字号')).toContainText('21')
  expect(await composeHeight()).toEqual(before)
  await zoomReadingPane('对谈', 150)
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1.5')
  expect(await composeHeight()).toBeLessThan(before + 12)
  await expect(by('发送')).toBeInViewport()
  await expandModels()
  expect((await page.locator('.margin').boundingBox())!.width).toBeLessThanOrEqual(369)
  expect((await page.locator('.compose textarea').boundingBox())!.height).toBeLessThanOrEqual(30)
  await shot('stacked-models')
  await expect(page.getByLabel('推理强度', { exact: true })).toBeInViewport()
  await expect(page.locator('.leaf')).toBeInViewport()
  await expect(by('在当前位置写想法')).toBeInViewport()
  await by('模型与推理强度').click()
  await shot('stacked-zoom')
  await by('铺满窗口').click()
  await expect(by('还原侧栏')).toBeInViewport()
  await expect(page.getByPlaceholder('问这本书…')).toBeInViewport()
  await by('还原侧栏').click()
  await zoomReadingPane('对谈', 100)
  await by('收起侧栏').click()
  await by('打开对谈').click()
  await expect(chat).toBeInViewport()
  await expect(notes).toBeInViewport()
  expect(faults).toEqual([])
})

test('native panel shortcuts and modified scroll resize both work areas without moving the book or losing a draft', async () => {
  await launch(fixtures.make('reader-menu-dock-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const menu = async (label: string) =>
    app.evaluate(({ Menu, BrowserWindow }, name) => {
      const actions = Menu.getApplicationMenu()!.items.flatMap((item) => item.submenu?.items ?? [])
      const item = actions.find((x) => x.label === name)!
      if (!item) throw Error('missing ' + name)
      item.click(undefined as any, BrowserWindow.getAllWindows()[0], {} as any)
      return item.accelerator
    }, label)
  expect(await menu('同时显示对谈和笔记')).toBe('CmdOrCtrl+Alt+J')
  await expect(page.locator('.notes')).toBeVisible()
  await by('在当前位置写想法').click()
  const draft = page.getByPlaceholder('写下你的想法…')
  await draft.fill('下一段的线索')
  const font = () => page.locator('.prose').evaluate((n) => getComputedStyle(n).fontSize)
  const book = await font()
  const zoom = page.locator('.dock-notes')
  expect(await menu('放大侧栏')).toBe('CmdOrCtrl+Alt+=')
  await expect(zoom).toHaveCSS('zoom', '1.1')
  const ctrlWheel = async (n: number) =>
    draft.evaluate(
      (el, d) =>
        el.dispatchEvent(
          new WheelEvent('wheel', { deltaY: d, metaKey: true, bubbles: true, cancelable: true }),
        ),
      n,
    )
  expect(await ctrlWheel(-75)).toBe(false)
  await expect(zoom).toHaveCSS('zoom', '1.2')
  expect(await menu('缩小侧栏')).toBe('CmdOrCtrl+Alt+-')
  await expect(zoom).toHaveCSS('zoom', '1.1')
  expect(await menu('重置侧栏缩放')).toBe('CmdOrCtrl+Alt+0')
  await expect(zoom).toHaveCSS('zoom', '1')
  await expect(draft).toHaveValue('下一段的线索')
  expect(await font()).toBe(book)
  await by('铺满窗口').click()
  await page.keyboard.press('Escape')
  await expect(by('铺满窗口')).toBeVisible()
  await expect(draft).toHaveValue('下一段的线索')
  await by('保存笔记').click()
  await expect(page.locator('.notes')).toContainText('下一段的线索')
  expect(faults).toEqual([])
})

test('real optional page question uses explicit model and effort with only the original second page of a PDF', async () => {
  const provider = process.env.READER_LIVE
  test.skip(!provider, 'run explicitly to use provider quota')
  test.setTimeout(200000)
  const dir = fixtures.make('reader-live-page-')
  const path = join(dir, '试读港湾.pdf')
  pdfFixture(path)
  await launch(join(dir, 'library'))
  await importBooks([path])
  await by('阅读 试读港湾').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await by('下一页').click()
  const here = by('附上当前阅读位置')
  await expect(here).toContainText('第 2 页')
  await page.getByLabel('提问范围').selectOption('screen')
  const composer = page.locator('.compose')
  await expandModels()
  await composer.getByLabel('选择 Agent').selectOption(provider!)
  const model = provider === 'claude' ? 'opus' : 'gpt-6.1-sol'
  const effort = provider === 'claude' ? 'max' : 'high'
  await composer.getByLabel('选择模型', { exact: true }).selectOption(model, { timeout: 18000 })
  await composer.getByLabel('推理强度', { exact: true }).selectOption(effort)
  await page
    .getByPlaceholder('问这本书…')
    .fill('请用一句话告诉我当前在第几页、这一页的英文标题。页码用阿拉伯数字，并附原文引用编号。')
  await by('预览发送内容').click()
  await expect(page.getByRole('dialog')).toContainText(model)
  await expect(page.getByRole('dialog')).toContainText(effort)
  await expect(page.locator('.preview')).toContainText('第 2 页，共 2 页')
  await by('确认发送').click()
  await expect(page.locator('.turn .answer, .recover')).toBeVisible({ timeout: 122000 })
  await expect(by('停止生成')).not.toBeVisible({ timeout: 60000 })
  await shot('live-page-' + provider)
  await expect(page.locator('.turn .answer')).toContainText(/第\s*2\s*页/)
  await expect(page.locator('.turn .answer')).toContainText('Northern Harbor')
  await expect(page.locator('.turn').first()).toContainText(effort)
  await expect(by('查看引文 1')).toBeVisible()
  expect(faults).toEqual([])
})

test('changing the same highlight or bookmark in the book cannot destroy an in-progress side note', async () => {
  await launch(fixtures.make('reader-sidebar-protection-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('同时显示对谈和笔记').click()
  await selectText('旧桥北侧的邮筒里')
  await by('选择划线颜色').click({ timeout: 1700 })
  await page.locator('.selection-menu .dot.gold').click()
  await page.locator('.note-item').first().getByText('编辑').click()
  const draft = page.getByPlaceholder('写下你的想法…')
  await draft.fill('笔记内容需要一直保留')
  await selectText('旧桥北侧的邮筒里')
  await by('选择划线颜色').click({ timeout: 1700 })
  await page.locator('.selection-menu .dot.green').click()
  await expect(by('继续编辑')).toBeVisible({ timeout: 1500 })
  await by('继续编辑').click()
  await expect(draft).toHaveValue('笔记内容需要一直保留')
  await page.locator('.inline-note .dot.green').click()
  await by('保存笔记').click()
  await expect(page.locator('.note-item.green')).toContainText('一直保留')
  await by('添加书签').click()
  await page.getByLabel('筛选笔记').selectOption('bookmark')
  await expect(page.locator('.note-item')).toHaveCount(1)
  await page.locator('.note-item').getByText('编辑').click()
  await draft.fill('这条书签也要保留')
  await by('取消书签').click()
  await expect(by('继续编辑')).toBeVisible({ timeout: 1500 })
  await by('继续编辑').click()
  await expect(draft).toHaveValue('这条书签也要保留')
  await draft.press('Meta+Enter')
  await expect(page.locator('.note-item').filter({ hasText: '这条书签也要保留' })).toBeVisible()
  await expect(page.getByLabel('筛选笔记')).toHaveValue('bookmark', { timeout: 1600 })
  await expect(page.locator('.note-item')).toHaveCount(1)
  expect(faults).toEqual([])
})

test('compact model controls show complete identifiers and settings expose the location switch and validate the model', async () => {
  await launch(fixtures.make('reader-model-width-'))
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('modelCatalog')
    ipcMain.handle('modelCatalog', (_e, p) =>
      p === 'claude'
        ? [{ id: 'opus', label: 'Opus 5.5', levels: ['medium', 'max'] }]
        : [{ id: 'gpt-6.1-terra', label: 'GPT-6.1-Terra', levels: ['medium', 'high', 'ultra'] }],
    )
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await expandModels()
  const controls = page.locator('.engine-line select')
  const overflow = () =>
    controls.evaluateAll((list) => {
      const ctx = document.createElement('canvas').getContext('2d')!
      return list
        .map((n) => {
          const sel = n as HTMLSelectElement
          const css = getComputedStyle(sel)
          ctx.font = css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily
          const label = sel.selectedOptions[0].text
          const diff =
            ctx.measureText(label).width +
            parseFloat(css.paddingLeft) +
            parseFloat(css.paddingRight) +
            20 -
            sel.clientWidth
          return diff > 0.5 ? label + ' short by ' + Math.ceil(diff) : ''
        })
        .filter(Boolean)
    })
  const composer = page.locator('.compose')
  const engine = composer.getByLabel('选择 Agent')
  const model = composer.getByLabel('选择模型', { exact: true })
  await engine.selectOption('claude')
  await model.selectOption('opus')
  await composer.getByLabel('推理强度', { exact: true }).selectOption('medium')
  expect(await overflow()).toEqual([])
  await dragDock(page.locator('.resizer'), (await page.evaluate(() => innerWidth)) - 250)
  expect(await overflow()).toEqual([])
  await engine.selectOption('codex')
  await model.selectOption('gpt-6.1-terra')
  expect(await overflow()).toEqual([])
  await by('问答设置').click()
  const settings = page.getByRole('dialog')
  await expect(settings.getByLabel('提问时附上当前阅读位置')).toBeChecked({ timeout: 1600 })
  await settings.getByLabel('提问时附上当前阅读位置').uncheck()
  await settings.getByLabel('模型名称').fill('--invalid flag')
  await expect(by('保存设置')).toBeDisabled()
  await expect(settings.getByRole('alert')).toContainText('模型名称')
  await settings.getByLabel('模型名称').fill('sample-custom')
  await by('保存设置').click()
  await expect(by('附上当前阅读位置')).toHaveAttribute('aria-pressed', 'false')
  await expect(model).toHaveValue('sample-custom')
  await expect(model).toHaveAttribute('title', /sample-custom/)
  await by('返回书架').click()
  await by('帮助').click()
  for (const phrase of ['同时显示对谈和笔记', '侧栏缩放', '当前阅读位置', '推理强度'])
    await expect(page.getByRole('dialog')).toContainText(phrase, { timeout: 1300 })
  expect(faults).toEqual([])
})

test('ultra-wide dual reader expands, zooms and returns to a narrow display without covering the book', async () => {
  await launch(fixtures.make('reader-display-change-'))
  const session = await page.context().newCDPSession(page)
  const resize = async (width: number, height: number) => {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
  }
  await resize(3440, 1350)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('同时显示对谈和笔记').click()
  await expect.poll(dockWidth, { timeout: 1800 }).toBeGreaterThan(1560)
  await dragDock(page.locator('.resizer'), 1250)
  await expect.poll(dockWidth).toBeCloseTo(2190, 0)
  await zoomReadingPane('对谈', 130)
  await by('在当前位置写想法').click()
  const draft = page.getByPlaceholder('写下你的想法…')
  await draft.fill('在超宽显示器写下，切换窗口也不丢失')
  await page.getByPlaceholder('问这本书…').fill('这一段和前文有什么关系？')
  await expect(draft).toBeInViewport()
  await shot('reader-ultrawide')
  await resize(990, 715)
  await expect.poll(dockWidth).toBeLessThanOrEqual(690)
  await expect(page.locator('.dock-content.stacked')).toBeVisible()
  await expect(by('发送')).toBeInViewport()
  await expect(draft).toHaveValue('在超宽显示器写下，切换窗口也不丢失')
  await resize(3440, 1350)
  await expect.poll(dockWidth).toBeCloseTo(2190, 0)
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1.3')
  await expect(page.getByPlaceholder('问这本书…')).toHaveValue('这一段和前文有什么关系？')
  await by('保存笔记').click()
  await expect(page.locator('.note-item')).toContainText('超宽显示器')
  expect(faults).toEqual([])
})

test('a panel dragged all the way left restores, quick type keeps the toolbar stable and saving a visible note stays quiet', async () => {
  await launch(fixtures.make('reader-dock-edge-'))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const width = await page.evaluate(() => innerWidth)
  const divider = page.getByRole('separator', { name: '调整侧栏宽度' })
  await dragDock(divider, width - 496)
  await dragDock(divider, 0)
  await expect.poll(dockWidth).toBe(width)
  await expect(by('还原侧栏')).toBeVisible({ timeout: 1100 })
  await by('还原侧栏').click()
  await expect.poll(dockWidth).toBe(496)
  await expect(divider).toHaveAttribute('aria-valuenow', '496')
  await divider.press('ArrowLeft')
  await expect.poll(dockWidth).toBe(512)
  await divider.press('Home')
  await expect.poll(dockWidth).toBe(308)
  await divider.press('End')
  await expect.poll(dockWidth).toBe(width)
  await by('还原侧栏').click()
  await expect.poll(dockWidth).toBe(308)
  const split = by('同时显示对谈和笔记')
  const label = async () => split.evaluate((n) => parseFloat(getComputedStyle(n).fontSize))
  const size = await label()
  for (let j = 0; j < 5; j++) {
    await by('增大对谈字号').click()
    expect(await page.locator('.dock-tools').evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true)
  }
  expect(await label()).toBe(size)
  await expect(by('重置对谈字号')).toContainText('21')
  await by('重置对谈字号').click()
  await split.click()
  await by('添加书签').click()
  await expect(by('取消书签')).toBeVisible()
  const enabled = by('附上当前阅读位置')
  expect(
    await enabled.evaluate((n) => {
      const b = n.getBoundingClientRect()
      return n.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
    }),
  ).toBe(true)
  await by('在当前位置写想法').click()
  await page.getByPlaceholder('写下你的想法…').fill('记下提问时的阅读位置')
  await by('保存笔记').click()
  await expect(page.locator('.notes')).toContainText('记下提问时的阅读位置')
  await expect(page.locator('.toast')).toHaveCount(0)
  await enabled.click({ timeout: 900 })
  await expect(enabled).toHaveAttribute('aria-pressed', 'false')
  expect(faults).toEqual([])
})

test('a question while reading section two can cite section one, stay in both local histories and keep a simultaneous draft private', async () => {
  await launch(fixtures.make('reader-history-position-'))
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('modelCatalog')
    ipcMain.handle('modelCatalog', (_e, p) =>
      p === 'codex' ? [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', levels: ['medium', 'high'] }] : [],
    )
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).focusedRequest = r
      e.sender.send('reply', {
        id: r.id,
        delta: '第一节说信是在“旧桥北侧的邮筒里”发现的 [1]。仅凭这段还无法确定谁投了信。',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('同时显示对谈和笔记').click()
  await selectText('旧桥北侧的邮筒里')
  await by('选文更多操作').click({ timeout: 1700 })
  await by('加入对照选文').click()
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
  await page.locator('.chapter-next').first().click()
  await expect(by('附上当前阅读位置')).toContainText('第 2 节')
  await expect(page.locator('.prose')).toContainText('修船厂')
  await by('在当前位置写想法').click()
  const note = page.getByPlaceholder('写下你的想法…')
  await note.fill('我怀疑桥下的时间与那封信有关。')
  const compose = page.locator('.compose')
  await expandModels()
  await compose.getByLabel('选择模型', { exact: true }).selectOption('gpt-6.1-sol')
  await compose.getByLabel('推理强度', { exact: true }).selectOption('high')
  await page.getByPlaceholder('问这本书…').fill('前面提到的信在哪儿发现的？')
  await by('预览发送内容').click()
  const shown = await page.locator('.preview').textContent()
  expect(shown).toMatch(/当前阅读位置.*第 2 节/)
  expect(shown).toContain('"位置":"第 1 节"')
  expect(shown).not.toMatch(/修船厂|我怀疑桥下/)
  await by('确认发送').click()
  await expect(by('查看引文 1')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).focusedRequest)).toMatchObject({
    prompt: shown,
    model: 'gpt-6.1-sol',
    effort: 'high',
  })
  await expect(note).toHaveValue('我怀疑桥下的时间与那封信有关。')
  await expect(by('本节对谈 1')).toBeVisible({ timeout: 1750 })
  await shot('cross-section-writing')
  await by('保存笔记').click()
  await by('新建对谈').click()
  await by('本节对谈 1').click()
  await expect(page.locator('.here-result')).toContainText('在这里提问')
  await expect(page.locator('.here-result blockquote')).toHaveCount(0)
  await page.locator('.here-result').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await expect(page.locator('.chosen-turn')).toContainText('第一节说信')
  await by('查看引文 1').click()
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  await by('本节对谈 1').click()
  await expect(page.locator('.here-result')).toContainText('引用这里')
  await expect(page.locator('.here-result blockquote')).toContainText('旧桥北侧')
  await page.keyboard.press('Escape')
  await by('回到提问时的阅读位置').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await expect(page.locator('.notes')).toContainText('我怀疑桥下')
  expect(faults).toEqual([])
})
test('local scan to EPUB • convert in background, open, export, reuse, inspect the original and cancel', async () => {
  test.setTimeout(150000)
  const root = fixtures.make('marginalia-edition-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  const pdf = join(root, 'Harbor.pdf')
  const original = readFileSync(pdf)
  const dest = join(root, '港口.epub')
  await launch(root)
  await importBooks([pdf])
  await by('阅读 Harbor').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await by('转为 EPUB').click({ timeout: 3500 })
  const sheet = page.getByRole('dialog', { name: '扫描 PDF 转 EPUB' })
  await expect(sheet).toContainText('仅在本机')
  await expect(sheet).toContainText('2 页')
  await expect(sheet).toContainText('新版本归入这本书')
  await shot('scan-options')
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const record = win.setProgressBar.bind(win)
    ;(globalThis as any).dockValues = []
    win.setProgressBar = (value: number) => {
      ;(globalThis as any).dockValues.push(value)
      record(value)
    }
  })
  await by('原页对照版').click()
  await by('开始转换').click()
  await by('取消转换').click()
  await expect(by('开始转换')).toBeEnabled({ timeout: 15000 })
  await expect(sheet).toContainText('已取消转换')
  await shot('conversion-cancelled')
  await by('通读版').click()
  await by('开始转换').click()
  await by('后台运行').click()
  await shot('conversion-busy')
  await by('返回书架').click()
  await expect(page.getByRole('button', { name: '查看转换任务' })).toBeVisible()
  await shot('conversion-background')
  await page.getByRole('button', { name: '查看转换任务' }).click()
  await expect(by('打开 EPUB')).toBeVisible({ timeout: 100000 })
  await expect(by('生成其他版本')).toBeVisible({ timeout: 1400 })
  await expect(page.getByRole('group', { name: '处理方式' })).not.toBeVisible()
  const docks = await app.evaluate(() => (globalThis as any).dockValues as number[])
  expect(docks.some((x) => x > 0 && x <= 1)).toBe(true)
  expect(docks.at(-1)).toBe(-1)
  await shot('scan-done')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as any
  }, dest)
  await by('导出 EPUB').click()
  await expect.poll(() => existsSync(dest)).toBe(true)
  expect(readFileSync(dest).subarray(0, 4).toString()).toBe('PK\u0003\u0004')
  await by('打开 EPUB').click()
  await expect(page.locator('.prose').first()).toBeVisible()
  await by('书内搜索').click()
  await page.getByPlaceholder('搜索本书').fill('灯塔')
  await page.locator('.hit').first().click()
  await expect(page.locator('.prose')).toContainText('港口的灯塔')
  await expect(page.locator('.hit span').first()).toHaveText('原 PDF 第 2 页')
  await expect(page.locator('.page-num')).toContainText(/原 PDF 第 (1–)?2 页/)
  await shot('scan-reading')
  await by('识别稿详情').click()
  await expect(sheet).toContainText('通读版')
  await shot('conversion-details')
  await by('查看原 PDF').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await by('转为 EPUB').click()
  await expect(by('打开 EPUB')).toBeVisible()
  await expect(by('开始转换')).toHaveCount(0)
  const list = await page.evaluate(() => window.reader.list())
  expect(list.filter((b) => b.scan)).toHaveLength(1)
  expect(readFileSync(pdf).equals(original)).toBe(true)
  await app.close()
  await launch(fixtures.make('marginalia-rejoin-'))
  await importBooks([pdf])
  await by('阅读 Harbor').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await by('转为 EPUB').click()
  await app.evaluate(({ dialog }, dest) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dest] })) as any
  }, dest)
  await by('关联已有 EPUB').click({ timeout: 2000 })
  await expect(page.getByRole('dialog', { name: '扫描 PDF 转 EPUB' })).toContainText('已关联')
  await by('打开 EPUB').click()
  await expect(page.locator('.edition-picker option')).toHaveCount(2)
  await expect(page.locator('.prose').first()).toBeVisible()
  await shot('edition-restored')
  await by('返回书架').click()
  await expect(page.locator('.shelf-editions').first()).toBeVisible()
  await expect(page.locator('.resume h2')).toHaveText('Harbor', { timeout: 2200 })
  await expect(page.locator('.resume-info p')).toContainText('通读版')
  await shot('editions-shelf')
  await page.locator('.shelf-editions').first().selectOption({ label: 'PDF · 原书' })
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  expect(faults).toEqual([])
})
test('paired Chinese EPUB • compact PDF toolbar, in-book image, back link and a flagged original page', async () => {
  test.setTimeout(160000)
  const root = fixtures.make('marginalia-review-')
  execFileSync('swift', ['tests/makePDF.swift', root, 'blank'], { timeout: 45000 })
  await launch(root)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await importBooks([join(root, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.page-num')).toContainText('1 / 3', { timeout: 5000 })
  expect(
    await page.locator('.reader-header').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await by('转为 EPUB').click()
  await by('繁体中文').click()
  await by('原页对照版').click()
  await by('开始转换').click()
  await expect(by('打开 EPUB')).toBeVisible({ timeout: 120000 })
  await by('打开 EPUB').click()
  const links = page.locator('.prose [data-jump]').filter({ hasText: '查看原页' })
  await links.first().click()
  await expect(page.locator('.prose')).toContainText('原 PDF 第 1 页')
  await expect
    .poll(() =>
      page
        .locator('.prose img')
        .first()
        .evaluate((i: HTMLImageElement) => i.naturalWidth),
    )
    .toBeGreaterThan(500)
  await page.locator('.prose [data-jump]').filter({ hasText: '返回正文' }).click()
  await expect(page.locator('.prose')).toContainText('Harbor')
  await by('识别稿详情').click()
  await page.getByText('核对原页', { exact: true }).click()
  await by('核对第 3 页').click()
  await expect(page.locator('.page-num')).toContainText('3 / 3')
  await by('上一页').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('转为 EPUB').click()
  await page.getByText('核对原页', { exact: true }).click()
  await by('核对第 3 页').click()
  await expect(page.locator('.page-num')).toContainText('3 / 3')
  expect(faults).toEqual([])
})
test('opt-in English EPUB • opening or dismissing never scans, English keeps the source text and page links', async () => {
  test.setTimeout(260000)
  const root = fixtures.make('reader-english-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  const file = join(root, 'Harbor.pdf')
  await launch(root)
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setSize(820, 580)
    ;(globalThis as any).seen = []
    const events = (ipcMain as any)._invokeHandlers
    const scan = events.get('scanBook')
    ipcMain.removeHandler('scanBook')
    ipcMain.handle('scanBook', (event, opts) => {
      ;(globalThis as any).seen.push(opts)
      return scan(event, opts)
    })
  })
  const scans = () => app.evaluate(() => (globalThis as any).seen)
  await importBooks([file])
  await by('阅读 Harbor').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  expect(await scans()).toEqual([])
  await by('转为 EPUB').click()
  const sheet = page.getByRole('dialog', { name: '扫描 PDF 转 EPUB' })
  await expect(by('英文')).toHaveAttribute('aria-pressed', 'false', { timeout: 3500 })
  await by('英文').click()
  await expect(sheet).toContainText('保留英文')
  await expect(by('保留英文')).toHaveAttribute('aria-pressed', 'true')
  await by('本机中译').click()
  await expect(by('本机中译')).toHaveAttribute('aria-pressed', 'true')
  await expect(sheet).toContainText('本机翻译')
  await by('原页对照版').click()
  await shot('scan-english')
  expect(await sheet.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await by('关闭').click()
  await expect(sheet).toBeHidden()
  expect(await scans()).toEqual([])
  await by('转为 EPUB').click()
  await by('英文').click()
  await expect(by('保留英文')).toHaveAttribute('aria-pressed', 'true')
  await by('原页对照版').click()
  expect(await scans()).toEqual([])
  await by('开始转换').click()
  await expect(by('打开 EPUB')).toBeVisible({ timeout: 115000 })
  const calls = await scans()
  expect(calls).toEqual([
    { source: expect.stringMatching(/^[a-f0-9]{64}$/), language: 'en', paired: true, profile: 'smart' },
  ])
  const books = await page.evaluate(() => window.reader.list())
  expect(books.filter((b) => b.scan)).toHaveLength(1)
  expect(books.find((b) => b.scan)?.scan?.language).toBe('en')
  await by('打开 EPUB').click()
  await expect(page.locator('.prose')).toContainText('Northern Harbor')
  await page.locator('.prose [data-jump]').filter({ hasText: 'View original' }).first().click()
  await expect(page.locator('.prose')).toContainText('PDF page 1')
  await page.locator('.prose [data-jump]').filter({ hasText: 'Back to text' }).first().click()
  await expect(page.locator('.prose')).toContainText('Northern Harbor')
  await by('识别稿详情').click()
  await by('生成其他版本').click()
  await expect(by('英文')).toHaveAttribute('aria-pressed', 'true')
  await expect(by('打开 EPUB')).toBeVisible()
  await by('简体中文').click()
  await expect(by('开始转换')).toBeEnabled()
  expect(await scans()).toHaveLength(1)
  await expect(by('本机中译')).toHaveCount(0)
  await by('英文').click()
  await by('本机中译').click()
  await expect(by('开始转换')).toBeEnabled()
  expect(await scans()).toHaveLength(1)
  await by('开始转换').click()
  await expect(by('打开 EPUB')).toBeVisible({ timeout: 100000 })
  expect(await scans()).toEqual([calls[0], { ...calls[0], target: 'zh-Hans' }])
  await by('打开 EPUB').click()
  await expect(page.locator('.prose')).toContainText(/港/)
  await expect(page.locator('.prose')).not.toContainText('Northern Harbor')
  await shot('scan-translated')
  await by('识别稿详情').click()
  await by('生成其他版本').click()
  await expect(by('本机中译')).toHaveAttribute('aria-pressed', 'true')
  await by('查看原 PDF').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await by('转为 EPUB').click()
  await by('生成其他版本').click()
  await expect(by('保留英文')).toHaveAttribute('aria-pressed', 'true')
  await expect(by('打开 EPUB')).toBeVisible()
  await by('本机中译').click()
  await expect(by('打开 EPUB')).toBeVisible()
  expect(await scans()).toHaveLength(2)
  expect(faults).toEqual([])
})
test('typing warms only the selected engine without disclosing a draft and displays its actual model after send', async () => {
  await launch(fixtures.make('reader-quick-'))
  await app.evaluate(({ ipcMain }) => {
    const seen: string[] = []
    ;(globalThis as any).seen = seen
    ipcMain.removeHandler('warm')
    ipcMain.handle('warm', (_e, ...args) => seen.push(JSON.stringify(args)))
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      seen.push('sent')
      e.sender.send('reply', { id: r.id, delta: '河边 [1]。' })
      e.sender.send('reply', { id: r.id, done: true, actualModel: 'gpt-local' })
    })
  })
  const calls = () => app.evaluate(() => (globalThis as any).seen as string[])
  await by('阅读 潮汐来信').first().click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const input = page.getByPlaceholder('问这本书…')
  await input.fill('不应提前发出的草稿')
  await expect.poll(calls, { timeout: 2500 }).toHaveLength(1)
  await input.press('End')
  await input.press('x')
  await page.waitForTimeout(180)
  const before = await calls()
  expect(before).toHaveLength(1)
  expect(JSON.parse(before[0])).toEqual([{ provider: 'codex', model: '', effort: 'medium' }])
  await input.press('Enter')
  await expect(page.locator('.turn .model-used')).toContainText('gpt-local')
  await expect(page.locator('.answer')).toContainText('河边')
  expect((await calls()).filter((v) => v === 'sent')).toHaveLength(1)
  expect(faults).toEqual([])
})
test('desktop discussion • keeps the draft private, hands off current text only on click, and handles either client', async () => {
  const dir = fixtures.make('reader-outside-')
  await launch(dir)
  console.log(
    'Registered desktop applications',
    await app.evaluate(({ app }) =>
      ['codex://threads/new?mode=codex&path=%2Ftmp', 'claude://code/new?folder=%2Ftmp'].map((url) =>
        app.getApplicationNameForProtocol(url),
      ),
    ),
  )
  await app.evaluate(({ shell, app }) => {
    ;(globalThis as any).sent = []
    shell.openPath = async (path) => {
      ;(globalThis as any).revealed = path
      return ''
    }
    shell.openExternal = async (url) => {
      ;(globalThis as any).sent.push(url)
    }
    app.getApplicationNameForProtocol = () => 'Mock'
  })
  const sent = () => app.evaluate(() => (globalThis as any).sent as string[])
  await by('阅读 潮汐来信').first().click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  const button = by('桌面讨论')
  await expect(button).toBeVisible({ timeout: 2600 })
  await expect(button).toContainText('桌面讨论')
  await shot('desktop-entry')
  const modes = page.getByLabel('回答方式', { exact: true })
  await expect(modes).toHaveAttribute('title', /材料/)
  await expect(modes.locator('option')).toHaveText(['仅限本书', '开放讨论'])
  await modes.selectOption('explore')
  await expect(modes).toHaveAttribute('title', /书外/)
  const draft = page.getByPlaceholder('问这本书…')
  await draft.fill('未发出去的草稿')
  await button.click()
  const sheet = page.getByRole('dialog', { name: '桌面讨论' })
  await expect(sheet).toContainText('潮汐来信')
  await expect(sheet).toContainText('不含笔记')
  await expect(by('用 Codex 打开')).toBeVisible()
  await expect(by('用 Claude Code 打开')).toBeVisible()
  await shot('desktop-choice')
  await sheet.getByLabel('附上这本书').uncheck({ timeout: 1100 })
  await expect(sheet.getByLabel('附上当前位置和回书链接')).toBeDisabled()
  await expect(by('在访达中查看资料')).not.toBeVisible()
  await shot('desktop-unattached')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  expect(readFileSync(join(dir, '桌面讨论', '当前阅读.json'), 'utf8')).not.toContain('未发出去的草稿')
  expect(await sent()).toHaveLength(0)
  await button.click()
  await by('用 Codex 打开').click()
  await expect.poll(async () => (await sent()).length).toBe(1)
  await expect(sheet).toHaveCount(0)
  const link = new URL((await sent())[0])
  const folder = link.searchParams.get('path')!
  expect(link.protocol).toBe('codex:')
  expect(readFileSync(join(folder, '正文.txt'), 'utf8')).toContain('旧桥')
  expect(readFileSync(join(folder, '当前位置.md'), 'utf8')).toContain('yebian://read/')
  expect(readFileSync(join(folder, '原书.epub'))).toEqual(readFileSync('dist/samples/tide.epub'))
  expect(decodeURIComponent(link.href)).not.toContain('未发出去的草稿')
  await expect(draft).toHaveValue('未发出去的草稿')
  await button.click()
  await sheet.getByLabel('附上当前位置和回书链接').uncheck()
  await by('用 Claude Code 打开').click()
  await expect.poll(async () => (await sent()).length).toBe(2)
  const other = new URL((await sent())[1])
  expect(other.protocol).toBe('claude:')
  expect(other.searchParams.get('folder')).toBe(folder)
  expect(readFileSync(join(folder, '当前位置.md'), 'utf8')).not.toContain('yebian://read/')
  await button.click()
  await by('在访达中查看资料').click()
  await expect(sheet).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as any).revealed)).toBe(folder)
  expect(await sent()).toHaveLength(2)
  await expect(draft).toHaveValue('未发出去的草稿')
  expect(faults).toEqual([])
})
test('desktop discussion • compact scan page uses the current PDF page and can recover from missing application', async () => {
  const dir = fixtures.make('reader-pdf-handoff-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await app.evaluate(({ shell, app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(820, 675)
    app.getApplicationNameForProtocol = (s) => (s.startsWith('codex') ? '' : 'Mock')
    shell.openExternal = async (url) => {
      ;(globalThis as any).received = url
    }
  })
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await by('下一页').click()
  await expect(page.locator('.page-footer')).toContainText('2 / 2')
  await expect(by('桌面讨论')).toBeInViewport({ timeout: 2600 })
  await expect(by('转为 EPUB')).toBeInViewport()
  await expect(by('收起侧栏').or(by('打开对谈')).first()).toBeInViewport()
  expect(await page.locator('.reader-header').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(
    2,
  )
  await expect(page.locator('.page-footer').getByRole('button', { name: '旋转页面' })).toBeInViewport({
    timeout: 1200,
  })
  expect(await page.locator('.page-footer').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await shot('desktop-compact')
  expect(await page.locator('.reader-name').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await by('桌面讨论').click()
  const sheet = page.getByRole('dialog', { name: '桌面讨论' })
  await expect(sheet).toContainText('第 2 页')
  await by('用 Codex 打开').click()
  await expect(sheet.getByRole('alert')).toContainText('Codex')
  await by('用 Claude Code 打开').click()
  await expect(sheet).toHaveCount(0)
  const uri = await app.evaluate(() => (globalThis as any).received)
  const folder = new URL(uri).searchParams.get('folder')!
  expect(readFileSync(join(folder, '原书.pdf'))).toEqual(readFileSync(join(dir, 'Harbor.pdf')))
  expect(readFileSync(join(folder, '当前位置.md'), 'utf8')).toContain('第 2 页')
  expect(faults).toEqual([])
})

test('PDF default stream warms several pages and lands after rapid forward/backward swipes', async () => {
  const dir = fixtures.make('reader-stream-many-')
  const path = join(dir, 'Long Journey.pdf')
  execFileSync(join(process.env.HOME!, '.local/share/scan-book-zh/.venv/bin/python'), [
    '-IB',
    '-c',
    'import pymupdf as p,sys\nwith p.open() as d:\n for i in range(120):\n  page=d.new_page(width=512,height=720)\n  page.insert_text((32,54),"Long Journey · Page %d"%(i+1),fontsize=23)\n  page.insert_text((32,90),"A ship crosses the bay.")\n d.save(sys.argv[1])',
    path,
  ])
  await launch(dir)
  await importBooks([path])
  await by('阅读 Long Journey').click()
  const view = page.locator('.pdf-stream')
  await expect(view.locator('.pdf-page').nth(3)).toBeAttached()
  const swipe = async (target: number) =>
    view.evaluate(async (el, n) => {
      const step = (el.scrollHeight - 20) / 120
      const base = el.scrollTop
      for (let i = 1; i <= 16; i++) {
        el.scrollTop = base + ((step * n + 10 - base) * i) / 16
        await new Promise<void>((r) => requestAnimationFrame(() => r()))
      }
    }, target)
  for (const n of [84, 26, 99]) {
    await swipe(n)
    await expect(view.locator('[data-page="' + (n + 1) + '"] .textLayer')).toContainText('Page ' + (n + 1), {
      timeout: 3200,
    })
    await expect(page.locator('.page-num')).toContainText(n + 1 + ' / 120')
    expect(await view.locator('canvas').count()).toBeLessThan(9)
  }
  await shot('pdf-stream-rapid')
  expect(faults).toEqual([])
})

test('larger chat letters do not enlarge the composer, and notes zoom independently above 150%', async () => {
  const dir = fixtures.make('reader-size-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '信封没有邮票，说明它可能从未经过邮局。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await page.getByPlaceholder('问这本书…').fill('请讲讲信封。')
  await by('发送').click()
  await expect(page.locator('.turn .answer')).toBeVisible()
  await by('同时显示对谈和笔记').click()
  const chat = page.locator('.compose')
  const h = () => chat.evaluate((el) => el.getBoundingClientRect().height)
  const before = await h()
  await by('侧栏字号与排版').click()
  const set = async (label: string, n: number) =>
    page.getByRole('slider', { name: label, exact: true }).evaluate((node, v) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(node, String(v))
      node.dispatchEvent(new Event('input', { bubbles: true }))
    }, n)
  await set('对谈字号', 24)
  await page.getByLabel('对谈字体', { exact: true }).selectOption('serif')
  await set('笔记字号', 20)
  await expect(page.locator('.turn .answer')).toHaveCSS('font-size', '24px')
  expect(await h()).toBe(before)
  await shot('independent-type')
  await set('笔记缩放', 180)
  await expect(page.locator('.dock-notes')).toHaveCSS('zoom', '1.8')
  await expect(page.locator('.dock-chat')).toHaveCSS('zoom', '1')
  await set('笔记缩放', 100)
  await by('关闭侧栏排版').click()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await by('侧栏字号与排版').click()
  await expect(page.getByRole('slider', { name: '对谈字号' })).toHaveValue('24')
  await expect(page.getByRole('slider', { name: '笔记字号' })).toHaveValue('20')
  expect(faults).toEqual([])
})

test('book journal persists one free document, passive Mermaid in chat and notes, offline Excalidraw', async () => {
  test.setTimeout(80000)
  const dir = fixtures.make('reader-journal-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  const body =
    '# 追问信件\n\n- 旧桥在哪里？\n- 下一封信会在什么时候送达？\n\n\x60\x60\x60mermaid\nflowchart LR\n A[旧桥] --> B[信箱]\n B --> C[灯塔]\n\x60\x60\x60'
  await by('笔记').click()
  const pad = await sourceNote()
  await expect(pad).toBeVisible({ timeout: 2600 })
  await pasteNote(pad, body)
  await expect(page.getByText('已自动保存', { exact: true })).toBeVisible()
  await shot('journal-edit')
  await by('预览长笔记').click()
  const diagram = page.locator('.journal-preview .book-diagram img')
  await expect
    .poll(() => diagram.evaluate((n: HTMLImageElement) => n.naturalWidth), { timeout: 10000 })
    .toBeGreaterThan(0)
  await expect(by('放大图表')).toBeVisible({ timeout: 1400 })
  await shot('journal-preview')
  await by('放大图表').click()
  await expect(page.locator('.diagram-dialog')).toBeVisible()
  await shot('mermaid-zoom')
  await page.keyboard.press('Escape')
  await by('插入白板').click()
  const drawing = page.getByRole('region', { name: '本书白板' })
  await expect(drawing.locator('canvas').first()).toBeVisible({ timeout: 16000 })
  const box = (await drawing.locator('canvas').first().boundingBox())!
  await drawing.getByRole('radio', { name: '矩形', exact: true }).evaluate((n: HTMLElement) => n.click())
  await page.mouse.move(box.x + box.width * 0.36, box.y + box.height * 0.36)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.55, { steps: 10 })
  await page.mouse.up()
  const scene = () =>
    page.evaluate(async () => {
      const book = (await window.reader.list()).find((b) => b.title === '潮汐来信')!
      return JSON.parse((await window.reader.journal(book.id)).drawing || '{"elements":[]}').elements.length
    })
  await expect.poll(scene).toBeGreaterThan(0)
  await shot('board')
  await by('完成白板').click()
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await by('阅读 潮汐来信').first().click()
  await by('笔记').click()
  expect(await sourceText(await sourceNote())).toContain(body)
  expect(await scene()).toBeGreaterThan(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await by('打开白板 1').click()
  await expect(page.getByRole('region', { name: '本书白板' }).locator('canvas').first()).toBeVisible()
  await expect(by('完成白板')).toBeInViewport()
  await shot('board-reopened')
  await by('完成白板').click()
  await expect.poll(scene).toBeGreaterThan(0)
  await by('对谈').click()
  await app.evaluate(({ ipcMain }, answer) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: answer })
      e.sender.send('reply', { id: r.id, done: true })
    })
  }, body)
  await page.getByPlaceholder('问这本书…').fill('请画一张图。')
  await by('发送').click()
  await expect(page.locator('.turn .book-diagram img')).toBeVisible()
  await shot('mermaid-answer')
  expect(faults).toEqual([])
})

test('quick selection explains in place, Claude first then Codex, with no draft or automatic book access', async () => {
  await launch(fixtures.make('quick-'))
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).quick = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).quick.push(r)
      if (r.provider === 'claude') {
        e.sender.send('reply', { id: r.id, done: true, error: '模型暂不可用' })
        return
      }
      e.sender.send('reply', {
        id: r.id,
        delta:
          '**一般含义**\n\n北侧指以某个参照物为中心，向北的一边。\n\n**在这段话里**\n\n桥北的邮筒，是信件出现的具体位置。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await page.getByLabel('回答方式', { exact: true }).selectOption('explore')
  await selectText('旧桥北侧')
  await by('问一问').click()
  const box = page.getByRole('region', { name: '选文速读' })
  await expect(box).toContainText('向北的一边', { timeout: 2400 })
  await expect(box).toContainText('Codex')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const calls = await app.evaluate(() => (globalThis as any).quick)
  expect(calls.map((r: any) => r.provider)).toEqual(['claude', 'codex'])
  expect(calls[0].prompt).toEqual(calls[1].prompt)
  expect(calls[0].prompt).toMatch(/一般含义.*在这段话里/s)
  expect(calls[0].prompt).toContain('旧桥北侧')
  expect(calls[0].prompt).toContain('邮筒')
  expect(calls[0].session).toBeUndefined()
  await shot('quick-explain')
  await box.getByRole('button', { name: '写入本书笔记' }).click()
  await assertNote(await sourceNote(), /北侧指/)
  expect(faults).toEqual([])
})

test('normal text goes directly, open mode retains book context, failed save keeps the complete answer and retries locally', async () => {
  await launch(fixtures.make('free-'))
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).questions = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).questions.push(r)
      e.sender.send('reply', { id: r.id, delta: '一光年是光在真空中一年走过的距离。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
    let attempts = 0
    ipcMain.removeHandler('saveThread')
    ipcMain.handle('saveThread', () => {
      if (!attempts++) throw Error('暂时无法写入')
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await page.getByLabel('回答方式', { exact: true }).selectOption('explore', { timeout: 1800 })
  await expect(page.getByLabel('提问范围')).toBeEnabled()
  await page.locator('.compose textarea').fill('光年是什么单位？')
  await by('发送').click()
  await expect(page.locator('.recover')).toContainText('保存失败')
  await expect(page.locator('.answer')).toContainText('一光年')
  await expect(by('复制未保存的回答')).toBeEnabled()
  await shot('retry-local')
  await by('重试保存').click()
  await expect(page.locator('.recover')).toHaveCount(0)
  const requests = await app.evaluate(() => (globalThis as any).questions)
  expect(requests).toHaveLength(1)
  expect(requests[0].prompt).toContain('潮汐来信')
  expect(requests[0].prompt).toContain('可以延伸讨论')
  expect(requests[0].web).toBeFalsy()
  expect(requests[0].session).toMatchObject({ scope: 'nearby', mode: 'explore' })
  await shot('open-chat')
  await by('写入本书笔记').click()
  await assertNote(await sourceNote(), /一光年/)
  await by('对谈').click()
  await page.getByLabel('回答方式', { exact: true }).selectOption('explore')
  await page.getByLabel('提问范围').selectOption('notes')
  await page.locator('.compose textarea').fill('笔记怎样解释光年？')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('光在真空中')
  await expect(page.locator('.preview')).not.toContainText('旧桥')
  expect(faults).toEqual([])
})

test('EPUB translation uses DeepSeek only on explicit start, shows stage while reading and allows a second version', async () => {
  await launch(fixtures.make('translate-reader-'))
  await app.evaluate(({ ipcMain }) => {
    const events = (ipcMain as any)._invokeHandlers
    ;(globalThis as any).jobs = []
    for (const name of ['scanBook', 'deepseekReady']) if (events.has(name)) ipcMain.removeHandler(name)
    ipcMain.handle('deepseekReady', () => true)
    ipcMain.handle('scanBook', async (e, opts, paid) => {
      ;(globalThis as any).jobs.push({ opts, paid })
      e.sender.send('scanProgress', { source: opts.source, phase: 'deepseek', done: 0, total: 1 })
      await new Promise((resolve) => {
        ;(globalThis as any).finish = resolve
      })
      return null
    })
  })
  const jobs = () => app.evaluate(() => (globalThis as any).jobs)
  await by('阅读 潮汐来信').click()
  await by('版本与翻译').click({ timeout: 2000 })
  await expect(page.getByRole('dialog')).toContainText('OpenRouter')
  await by('DeepSeek 双语 · 联网计费').click()
  await shot('translate-epub')
  expect(await jobs()).toEqual([])
  await by('用 DeepSeek 开始翻译').click()
  await by('后台运行').click()
  const overlaps = () =>
    page.evaluate(() => {
      const bar = document.querySelector('.scan-pill')!.getBoundingClientRect()
      const input = document.querySelector('.compose')!.getBoundingClientRect()
      return (
        bar.left < input.right && bar.right > input.left && bar.top < input.bottom && bar.bottom > input.top
      )
    })
  expect(await overlaps()).toBe(false)
  await shot('translation-reading')
  await by('返回书架').click()
  await expect(page.locator('.scan-pill progress')).toBeVisible()
  await expect(page.locator('.scan-pill')).toContainText('DeepSeek')
  expect(await jobs()).toMatchObject([{ opts: { translation: 'bilingual', paired: false }, paid: true }])
  await expect
    .poll(() => page.locator('.scan-pill progress').evaluate((n) => n.getBoundingClientRect().height), {
      timeout: 1500,
    })
    .toBeGreaterThanOrEqual(6)
  await shot('translation-progress')
  await by('查看转换任务').click()
  await expect(page.getByRole('dialog')).toContainText('DeepSeek')
  await app.evaluate(() => {
    ;(globalThis as any).finish()
  })
  await expect(page.getByRole('dialog')).toContainText('已取消')
  expect(faults).toEqual([])
})
test('immediately offer PDF extraction after import and map the original PDF page when switching versions', async () => {
  test.setTimeout(100000)
  const dir = fixtures.make('versions-reader-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('转换刚导入的 PDF').click({ timeout: 2200 })
  await expect(by('快速重排')).toHaveAttribute('aria-pressed', 'true')
  await by('双重校读').click()
  await shot('scan-double-check')
  await expect(page.getByRole('dialog')).toContainText('两次')
  await by('英文').click()
  await by('DeepSeek 双语 · 联网计费').click()
  await expect(page.getByRole('dialog')).toContainText('DeepSeek')
  await expect(by('保留英文')).toHaveCSS('transition-duration', '0s', { timeout: 1400 })
  await expect(by('DeepSeek 双语 · 联网计费')).toHaveAttribute('aria-pressed', 'true')
  await shot('translate-pdf')
  await by('简体中文').click()
  await by('快速重排').click()
  await by('开始转换').click()
  await expect(by('打开 EPUB')).toBeVisible({ timeout: 80000 })
  await by('查看原 PDF').click()
  await expect(page.locator('.page-num')).toContainText('1 / 2')
  await by('下一页').click()
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await page.getByLabel('切换阅读版本').selectOption({ label: 'EPUB · 通读版' })
  await expect(page.locator('.prose')).toContainText('灯塔')
  await by('笔记').click()
  await pasteNote(await sourceNote(), '同一座灯塔，在扫描页与通读版中对照。')
  await by('添加书签').click({ timeout: 1500 })
  await expect(by('取消书签')).toBeVisible({ timeout: 1500 })
  await expect(page.locator('.page-num')).toContainText('原 PDF 第 1–2 页', { timeout: 1600 })
  await shot('edition-marked')
  await by('对谈').click()
  const position = by('附上当前阅读位置')
  await expect(position).toContainText('原 PDF 第 1–2 页', { timeout: 2300 })
  await expect(position).toHaveAttribute('title', /EPUB .*第 1 节.*原 PDF 第 1–2 页/)
  await by('笔记').click()
  expect(await page.locator('.edition-picker').evaluate((n) => getComputedStyle(n).appearance)).toBe(
    'base-select',
  )
  await page.getByLabel('切换阅读版本').click()
  await expect
    .poll(() => page.locator('.edition-picker').evaluate((n) => n.matches(':open')), { timeout: 1600 })
    .toBe(true)
  await shot('edition-choices')
  await page.keyboard.press('Escape')
  await page.getByLabel('切换阅读版本').selectOption({ label: 'PDF · 原书' })
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await expect(by('添加书签')).toBeVisible({ timeout: 2000 })
  await by('笔记').click()
  await assertNote(await sourceNote(), '同一座灯塔，在扫描页与通读版中对照。')
  await expect(page.locator('.scan-open')).toHaveText('版本', { timeout: 1700 })
  await expect(page.locator('.pdf-slot[data-page="2"] canvas')).toBeInViewport()
  await expect
    .poll(() => page.locator('.pdf-slot[data-page="2"] canvas').evaluate((c: HTMLCanvasElement) => c.width))
    .toBeGreaterThan(300)
  await shot('version-switch')
  expect(faults).toEqual([])
})

test('search finds a whole-book note without any cards; returns to the journal and highlights the term', async () => {
  await launch(fixtures.make('find-journal-'))
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await pasteNote(await sourceNote(), '# 暗号\n\n信里写着海棠。这是线索。')
  await by('返回书架').click()
  await by('全部笔记').click()
  await expect(page.locator('.journal-hit')).toContainText('海棠', { timeout: 1500 })
  await page.getByPlaceholder('搜书名、作者、正文或笔记').fill('海棠')
  await expect(page.locator('.journal-hit mark')).toHaveText('海棠')
  await expect(page.locator('.journal-hit p')).not.toContainText('# 暗号', { timeout: 1600 })
  await shot('journal-library-search')
  await page.locator('.journal-hit').click()
  await assertNote(await sourceNote(), /暗号/)
  expect(faults).toEqual([])
})

test('full-book Claude starts at the current position without transmitting all hits or a draft, preview stays literal', async () => {
  await launch(fixtures.make('book-dialog-'))
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).turns = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).turns.push(r)
      const refs = [{ title: '第一封信', text: '旧桥北侧的邮筒', section: 0, start: 10, end: 17 }]
      e.sender.send('reply', { id: r.id, sent: r.prompt, references: refs, fetched: 1 })
      e.sender.send('reply', { id: r.id, delta: '在旧桥北侧 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await page.getByLabel('提问范围').selectOption('book')
  const ask = page.getByPlaceholder('问这本书…')
  await ask.fill('那封信在哪里？')
  await ask.press('Enter')
  await expect(page.locator('.turn .answer')).toContainText('在旧桥北侧')
  const first = await app.evaluate(() => (globalThis as any).turns[0])
  expect(first.prompt).not.toContain('邮筒')
  expect(first.session).toMatchObject({ scope: 'book', refs: [], position: { section: 0 } })
  await shot('context-on-demand')
  await ask.fill('再找一下这封信')
  await by('预览发送内容').click()
  const preview = page.locator('.preview')
  await expect(preview).toContainText('邮筒')
  await by('确认发送').click()
  await expect(page.locator('.turn .answer')).toHaveCount(2)
  expect(await app.evaluate(() => (globalThis as any).turns[1].session)).toBeUndefined()
  expect(faults).toEqual([])
})
test('shelf dialogue starts a separate thread in a selected book; returning to the last answer still works', async () => {
  await launch(fixtures.make('choose-dialog-'))
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '第一封信出现在桥边。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  const text = page.getByPlaceholder('问这本书…')
  await text.fill('信在哪里？')
  await text.press('Enter')
  await expect(page.locator('.turn .answer')).toContainText('桥边')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await by('新对谈').click({ timeout: 1350 })
  const popup = page.getByRole('dialog', { name: '开始新对谈' })
  await expect(popup).toBeVisible()
  await shot('new-dialogue')
  await popup.getByRole('button', { name: '在《潮汐来信》中提问' }).click()
  await expect(page.locator('.chat-title')).toContainText('新的对谈')
  await expect(page.locator('.turn')).toHaveCount(0)
  await by('历史对谈').click()
  await page.locator('.thread-list b').first().click()
  await expect(page.locator('.turn .answer')).toContainText('桥边')
  expect(faults).toEqual([])
})

test('in-flight journal edits and failed writes stay accessible; retry keeps the last text, not an earlier reply', async () => {
  await launch(fixtures.make('journal-save-'))
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers,
      old = handlers.get('saveJournal')
    ipcMain.removeHandler('saveJournal')
    ;(globalThis as any).attempts = 0
    ipcMain.handle('saveJournal', async (...args) => {
      const call = ++(globalThis as any).attempts
      if (call === 1) {
        await new Promise((resolve) => {
          ;(globalThis as any).resume = resolve
        })
        throw Error('第一次写入失败')
      }
      if (call === 2) throw Error('第二次写入失败')
      return old(...args)
    })
  })
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const note = await sourceNote()
  await pasteNote(note, '第一稿')
  await pasteNote(note, '最后的手稿')
  await by('返回书架').click()
  const stayed = await note.isVisible()
  await app.evaluate(() => {
    ;(globalThis as any).resume()
  })
  if (!stayed) {
    expect(stayed).toBe(true)
    return
  }
  await expect(page.getByRole('alert')).toContainText('第二次写入失败', { timeout: 2000 })
  await expect(page.getByRole('alert')).toContainText('尚未保存，内容仍在此窗口')
  await expect(by('复制全文')).toBeVisible()
  await expect(page.getByText('本书笔记正在保存，请稍候。')).toHaveCount(0)
  await expect(page.locator('.journal footer')).not.toContainText('保存失败')
  await shot('journal-retry')
  await by('重试保存').click()
  await expect(page.locator('.journal footer')).toContainText('已自动保存')
  await assertNote(note, '最后的手稿')
  await by('返回书架').click()
  await by('阅读 潮汐来信').first().click()
  await by('笔记').click()
  await assertNote(note, '最后的手稿')
})

test('standalone dialogues start from the shelf and reopen without a book, position or changes to reading mode', async () => {
  const dir = fixtures.make('standalone-')
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ;(globalThis as any).questions = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).questions.push(r)
      e.sender.send('reply', { id: r.id, delta: '光年是距离单位，描述光在真空中一年走过的距离。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读对谈').click()
  await by('新对谈').click()
  await by('不带书，直接对谈').click({ timeout: 1700 })
  await expect(page.getByLabel('提问范围')).toHaveCount(0)
  await expect(page.getByLabel('回答方式', { exact: true })).toHaveCount(0)
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await by('模型与推理强度').click()
  await page.locator('.compose textarea').fill('光年是时间单位吗？')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('距离单位')
  await expect(by('写入本书笔记')).toHaveCount(0)
  const requests = await app.evaluate(() => (globalThis as any).questions)
  expect(requests[0].session).toMatchObject({ scope: 'free', book: '@free', refs: [] })
  expect(JSON.stringify(requests)).not.toMatch(/潮汐来信|渡船|旧桥|阅读位置/)
  await shot('independent-chat')
  await by('返回对谈列表').click()
  await expect(page.locator('.dialogue-row').first()).toContainText('自由对话')
  await app.close()
  await launch(dir)
  await by('阅读对谈').click()
  await page.locator('.dialogue-row').first().click()
  await expect(page.locator('.answer')).toContainText('距离单位')
  await by('返回对谈列表').click()
  await by('我的书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.getByLabel('回答方式', { exact: true })).not.toHaveValue('free')
  expect(faults).toEqual([])
})

test('long night journal keeps complex diagrams readable, offers source and survives invalid syntax', async () => {
  await launch(fixtures.make('night-diagram-'))
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await by('夜间').click()
  await page.keyboard.press('Escape')
  await by('笔记').click()
  const pad = await sourceNote()
  const entry =
    '## 灯塔和渡口\n\n桥头的邮筒、停航的渡船、背对大海的灯塔，都是等待和远行之间的联系。记录下一次重读时想问的问题，为什么信要寄到这个地方？\n\n'
  const diagram =
    '\x60\x60\x60mermaid\nflowchart LR\n A[旧桥] --> B[信箱]\n B --> C[灯塔]\n C --> D{等到潮水}\n D -->|涨潮| E[渡口]\n D -->|退潮| F[停航]\n E --> G[远方]\n F --> B\n\x60\x60\x60'
  const bad = '\n\n\x60\x60\x60mermaid\nflowchart LR\nA --> B[\n\x60\x60\x60\n\n'
  const body = entry + diagram + bad + entry.repeat(180)
  await pasteNote(pad, body)
  await expect(page.getByText('已自动保存', { exact: true })).toBeVisible()
  await page.locator('.live-note .cm-scroller').evaluate((n) => (n.scrollTop = n.scrollHeight / 3))
  await shot('journal-long')
  await by('预览长笔记').click()
  await expect(page.locator('.diagram-invalid')).toBeVisible({ timeout: 13500 })
  const scroller = page.locator('.journal-preview .diagram-scroll')
  const width = () => scroller.locator('img').evaluate((n) => Math.round(n.getBoundingClientRect().width))
  const full = await width()
  await by('缩小图表').click({ timeout: 2800 })
  expect(await width()).toBeLessThan(full)
  await by('增大图表').click()
  await by('图表原始大小').click()
  expect(await scroller.evaluate((n) => n.scrollWidth > n.clientWidth)).toBeTruthy()
  await by('图表适应宽度').click()
  expect(await scroller.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBeTruthy()
  await expect(by('插入 Mermaid 图表')).toHaveCount(0)
  expect(await scroller.evaluate((n) => getComputedStyle(n.parentElement!).backgroundColor)).not.toBe(
    'rgb(255, 255, 255)',
  )
  await shot('mermaid-night')
  await by('显示图表源码').click()
  await expect(page.locator('code.language-mermaid').first()).toBeVisible()
  await by('收起图表源码').click()
  await by('放大图表').click()
  await expect(page.locator('.diagram-dialog')).toBeVisible()
  const zoomed = page.locator('.diagram-dialog img')
  const before = await zoomed.evaluate((n) => n.getBoundingClientRect().width)
  await page.locator('.diagram-dialog').getByRole('button', { name: '增大图表' }).click()
  expect(await zoomed.evaluate((n) => n.getBoundingClientRect().width)).toBeGreaterThan(before)
  await page.locator('.diagram-dialog').getByRole('button', { name: '显示完整图表' }).click({ timeout: 1400 })
  await expect(page.locator('.diagram-dialog .diagram-scroll')).toHaveJSProperty('scrollTop', 0)
  await shot('mermaid-complex')
  await page.keyboard.press('Escape')
  await by('编辑长笔记').click()
  await assertNote(pad, body)
  expect(faults).toEqual([])
})

test('conversion progress remains visible across the shelf, offers pause, resume and a meaningful failure', async () => {
  const dir = fixtures.make('progress-reader-')
  const pdf = join(dir, '灯塔日志.pdf')
  pdfFixture(pdf)
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as any
    for (const name of ['scanBook', 'scanReady', 'resumable', 'cancelScan']) ipcMain.removeHandler(name)
    ipcMain.handle('scanReady', () => true)
    ipcMain.handle('resumable', () => !!state.saved)
    ipcMain.handle('scanBook', async (e, opts) => {
      if (state.saved) throw Error('磁盘可用空间不足。请先腾出空间，再继续转换。')
      e.sender.send('scanProgress', { source: opts.source, phase: 'vision', done: 1, total: 2 })
      await new Promise((resolve) => (state.finish = resolve))
      return null
    })
    ipcMain.handle('cancelScan', (_e, _book, keep) => {
      state.saved = keep
      state.finish()
      return true
    })
  })
  await importBooks([pdf])
  await by('转换刚导入的 PDF').click({ timeout: 1700 })
  await by('开始转换').click()
  await expect(page.getByRole('dialog')).toContainText('识别文字')
  await shot('conversion-running')
  await by('后台运行').click()
  await expect(page.locator('.scan-pill progress')).toBeVisible()
  await expect(page.locator('.scan-pill')).toContainText(/约\s*\d+%/, { timeout: 1600 })
  await shot('conversion-progress')
  await by('阅读 潮汐来信').click()
  await by('版本与翻译').click()
  await expect(page.getByRole('dialog')).toContainText('灯塔日志')
  await expect(by('用 DeepSeek 开始翻译')).toHaveCount(0)
  await by('暂停并保留').click()
  await expect(by('继续转换')).toBeEnabled()
  await shot('conversion-paused')
  await by('继续转换').click()
  await expect(page.getByRole('alert')).toContainText('磁盘可用空间不足')
  expect(
    await page
      .locator('.scan-sheet')
      .evaluate(
        (n) =>
          n.querySelector('[role=alert]')!.getBoundingClientRect().top <
          n.querySelector('.actions')!.getBoundingClientRect().top,
      ),
  ).toBe(true)
  await shot('conversion-error')
  expect(faults).toEqual([])
})

test('Codex fallback for a failed on-demand Claude question rebuilds numbered book evidence', async () => {
  await launch(fixtures.make('book-fallback-'))
  await app.evaluate(({ ipcMain }) => {
    const calls: any[] = []
    ;(globalThis as any).requestsForBook = calls
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      calls.push(r)
      if (r.provider === 'claude')
        return e.sender.send('reply', { id: r.id, done: true, error: '服务暂时不可用' })
      e.sender.send('reply', { id: r.id, delta: '在旧桥北侧的邮筒 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await page.getByLabel('提问范围').selectOption('book')
  await page.getByPlaceholder('问这本书…').fill('请定位信件在哪里。')
  await by('发送').click()
  await by('改用 Codex 发送同一问题').click()
  await expect(page.locator('.turn .answer')).toContainText('旧桥')
  const commands = await app.evaluate(() => (globalThis as any).requestsForBook)
  expect(commands).toHaveLength(2)
  expect(commands[0].prompt).not.toContain('邮筒')
  expect(commands[1].session).toBeUndefined()
  expect(commands[1].prompt).toContain('请定位信件在哪里')
  expect(commands[1].prompt).toMatch(/\[1\] .*邮筒/)
  expect(faults).toEqual([])
})

test('temporary PDF view settings do not lock the book to the old global theme or fonts', async () => {
  const dir = fixtures.make('pdf-options-')
  const path = join(dir, '保留偏好.pdf')
  pdfFixture(path)
  await launch(dir)
  await importBooks([path])
  await by('阅读 保留偏好').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await page.locator('.pdf-view').getByRole('button', { name: '放大', exact: true }).click()
  const keys = () =>
    page.evaluate(async () =>
      Object.keys((await window.reader.list()).find((b) => b.title === '保留偏好')!.prefs || {}).sort(),
    )
  await expect.poll(keys, { timeout: 1600 }).toEqual(['fitPage', 'zoom'])
  await by('排版').click()
  await by('连续滚动').click()
  await expect.poll(keys).toEqual(['continuous', 'fitPage', 'zoom'])
})

test('closing a window with an in-progress answer prompts only to avoid losing the response', async () => {
  await launch(fixtures.make('ask-guard-'))
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', { id: r.id, delta: '第一段回答' })
      ;(globalThis as any).finishAnswer = () => e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await page.getByPlaceholder('问这本书…').fill('那封信在哪里？')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('第一段回答')
  const blocked = await page.evaluate(
    () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )
  await app.evaluate(() => (globalThis as any).finishAnswer())
  expect(blocked).toBe(true)
  await expect(page.getByRole('dialog', { name: '还有回答未保存' })).toBeVisible({ timeout: 1800 })
  await shot('answer-pending')
  await by('留在页边').click()
  await expect(by('追问这条回答')).toBeVisible()
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
  ).toBe(true)
})

test('whiteboard intercepts a real close while writing and saves the text before leaving', async () => {
  await launch(fixtures.make('drawing-guard-'))
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await by('插入白板').click()
  const board = page.getByRole('region', { name: '本书白板' })
  await expect(board.locator('canvas').first()).toBeVisible()
  const box = (await board.locator('canvas').first().boundingBox())!
  await page.mouse.dblclick(box.x + box.width * 0.34, box.y + box.height * 0.52)
  const field = board.locator('textarea').first()
  await expect(field).toBeVisible({ timeout: 2900 })
  await page.keyboard.insertText('给远方的信')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect(board).toBeVisible()
  const stored = () =>
    page.evaluate(async () => {
      const book = (await window.reader.list()).find((b) => b.title === '潮汐来信')!
      return (await window.reader.journal(book.id)).drawing
    })
  await expect.poll(stored, { timeout: 3100 }).toContain('给远方的信')
  await by('完成白板').click()
  await expect(board).toHaveCount(0)
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
  ).toBe(true)
  expect(faults).toEqual([])
})

test('paper, mint and compact dark pages keep the selection and offline error legible', async () => {
  await launch(fixtures.make('paper-night-'))
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      if (r.provider === 'claude') {
        ;(globalThis as any).failClaude = () =>
          e.sender.send('reply', { id: r.id, done: true, error: '模型暂不可用' })
      } else e.sender.send('reply', { id: r.id, done: true, error: '暂时无法连接，请稍后重试。' })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  for (const [color, theme] of [
    ['羊皮纸', 'paper'],
    ['浅绿', 'mint'],
    ['夜间', 'dark'],
  ]) {
    await by('排版').click()
    await by(color).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.application')).toHaveAttribute('data-theme', theme)
    const controls = await by('版本与翻译').evaluate((el) => ({
      bg: getComputedStyle(el).transitionProperty,
      delay: getComputedStyle(el).transitionDuration,
    }))
    expect(controls.delay === '0s' || !/(all|background|color)/.test(controls.bg)).toBe(true)
    await shot('reader-' + theme)
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await shot('night-compact')
  await selectText('旧桥北侧')
  await by('问一问').click()
  await expect(page.locator('.instant')).toContainText('正在解释选文')
  await shot('quick-loading')
  await app.evaluate(() => (globalThis as any).failClaude())
  await expect(by('重试解释')).toBeVisible()
  await expect(page.locator('.instant')).toContainText('Codex')
  await shot('quick-error')
  await by('关闭解释').click()
  await expect(page.locator('.instant')).toHaveCount(0)
  expect(faults).toEqual([])
})

test('translated EPUB completion and recoverable error separate the original and the generated book', async () => {
  await launch(fixtures.make('translator-screens-'))
  await by('阅读 潮汐来信').waitFor()
  const sample = await page.evaluate(async () =>
    (await window.reader.list()).find((b) => b.title === '潮汐来信')!,
  )
  await app.evaluate(({ ipcMain }, book) => {
    let attempt = 0
    for (const name of ['scanBook', 'deepseekReady', 'resumable']) ipcMain.removeHandler(name)
    ipcMain.handle('deepseekReady', () => true)
    ipcMain.handle('resumable', () => attempt === 1)
    ipcMain.handle('scanBook', (_, options, confirmed) => {
      if (options.source !== book.id || !confirmed || options.translation !== 'bilingual')
        throw Error('参数错误')
      if (!attempt++) throw Error('网络连接中断，译稿尚未导入。')
      return {
        ...book,
        id: '7'.repeat(64),
        count: 2,
        indexed: 2,
        title: '潮汐来信 · 双语',
        scan: {
          ...options,
          pages: 2,
          variants: 0,
          review: [],
          alerts: [],
          plates: 0,
          coverage: 100,
          translationModel: 'deepseek/deepseek-v4.1-flash',
        },
      }
    })
  }, sample)
  await by('阅读 潮汐来信').click()
  await by('版本与翻译').click()
  await by('DeepSeek 双语 · 联网计费').click()
  await by('用 DeepSeek 开始翻译').click()
  await expect(page.getByRole('dialog')).toContainText('网络连接中断')
  await expect(page.getByRole('dialog')).toContainText('发现本机进度')
  await expect(by('用 DeepSeek 继续翻译')).toBeVisible({ timeout: 1100 })
  await expect(page.getByRole('dialog')).toContainText('可能再次计费', { timeout: 1100 })
  await shot('translation-error')
  await by('用 DeepSeek 继续翻译').click()
  await expect(by('查看原 EPUB')).toBeVisible()
  await expect(page.getByRole('dialog')).toContainText('覆盖率 100%')
  await shot('translation-done')
  await page.keyboard.press('Escape')
  expect(faults).toEqual([])
})

test('offline whiteboard import requires explicit replacement, exports .excalidraw and keeps book text', async () => {
  const dir = fixtures.make('whiteboard-file-')
  const dest = join(dir, '潮汐来信.excalidraw')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const pad = await sourceNote()
  const memo = [
    '# 潮汐来信 · 阅读手记',
    '## 第一封信',
    '写信人为什么没有贴邮票？桥头的邮筒像个只属于两个人的信箱。',
    '> “今天下午四时十七分，去看桥下的第三根柱子。”',
    '先记下三个线索，读完下一节再回来补充。',
    '- 渡船停航的第七天，信出现在旧桥北侧。\n- 收笔的样子和父亲写的便条相似。\n- 送报人的车筐里装满白花。',
    '## 还想问',
    '时间为什么精确到分钟？潮水退到哪儿，桥下的东西才会露出来？',
  ].join('\n\n')
  await pasteNote(pad, memo)
  await expect(page.getByText('已自动保存', { exact: true })).toBeVisible()
  await by('铺满窗口').click()
  await shot('journal-expanded')
  await by('插入白板').click()
  const board = page.getByRole('region', { name: '本书白板' })
  await expect(board.locator('canvas').first()).toBeVisible({ timeout: 9500 })
  const file = board.locator('input[type=file]')
  const select = (elements: object[]) =>
    file.setInputFiles({
      name: '初稿.excalidraw',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: elements.map((e, i) => ({
            id: 'island-' + i,
            seed: i + 4,
            version: 1,
            versionNonce: 90 + i,
            opacity: 100,
            strokeColor: '#164f48',
            fillStyle: 'solid',
            strokeWidth: 1,
            ...e,
          })),
          appState: { viewBackgroundColor: '#fffefb' },
          files: {},
        }),
      ),
    })
  const block = (x: number, backgroundColor: string) => ({
    type: 'rectangle',
    x,
    y: 134,
    width: 194,
    height: 106,
    roundness: { type: 3 },
    backgroundColor,
  })
  const label = (x: number, y: number, text: string, fontSize = 20, strokeColor = '#164f48') => ({
    type: 'text',
    x,
    y,
    fontSize,
    fontFamily: 2,
    text,
    originalText: text,
    lineHeight: 1.25,
    width: text.length * fontSize,
    height: fontSize * 1.25,
    strokeColor,
  })
  const arrow = (x: number) => ({
    type: 'arrow',
    x,
    y: 187,
    width: 74,
    height: 0,
    points: [
      [0, 0],
      [74, 0],
    ],
    endArrowhead: 'arrow',
  })
  const elements = [
    label(0, 0, '潮汐来信  /  第一封信', 30),
    label(2, 56, '沿着三个线索，追问写信人。', 18, '#63746f'),
    block(0, '#def4ec'),
    label(53, 155, '旧桥北侧', 22),
    label(57, 197, '发现地点', 18, '#527d72'),
    arrow(210),
    block(300, '#fff0c8'),
    label(342, 155, '无邮票的信', 22),
    label(360, 197, '第七天', 18, '#996515'),
    arrow(510),
    block(600, '#e1edfc'),
    label(642, 155, '第三根柱子', 22),
    label(648, 197, '四时十七分', 18, '#506d8d'),
    label(2, 312, '待核对', 18, '#ae632b'),
    label(94, 307, '信中的时间，和渡船停航有什么关系？', 23),
  ]
  await select(elements)
  await expect(by('导入并替换')).toBeVisible()
  await shot('board-import')
  await board.getByRole('button', { name: '取消', exact: true }).click()
  await expect(by('导出白板')).toBeDisabled()
  await select(elements)
  await by('导入并替换').click()
  await expect(by('导出白板')).toBeEnabled()
  await expect(board.getByRole('status')).toContainText('已保存到本机')
  await expect(board.locator('canvas').first()).toBeVisible()
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as any
  }, dest)
  await by('导出白板').click()
  await expect.poll(() => existsSync(dest) && readFileSync(dest, 'utf8').includes('旧桥北侧')).toBe(true)
  const exported = JSON.parse(readFileSync(dest, 'utf8'))
  expect(exported.elements.length).toBe(elements.length)
  expect(exported.type).toBe('excalidraw')
  await by('完成白板').click()
  expect(await sourceText(pad)).toContain(memo)
  await by('打开白板 1').click()
  await expect(board.locator('canvas').first()).toBeVisible()
  await expect(by('导出白板')).toBeEnabled()
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await shot('board-map')
  await file.setInputFiles(dest)
  await by('导入并替换').click()
  await expect(by('导出白板')).toBeEnabled()
  await expect(board.locator('canvas').first()).toBeVisible()
  writeFileSync(join(shots, 'tide.excalidraw'), readFileSync(dest))
  await select([{ type: 'iframe' }])
  await expect(board.getByRole('status')).toContainText('不支持网页嵌入')
  await by('完成白板').click()
  expect(faults).toEqual([])
})

test('the starter book explains instant online lookup and how to ask a custom question before readers use it', async () => {
  await launch(fixtures.make('starter-help-'))
  await by('阅读 在页边读书').click()
  const text = page.locator('.prose')
  await expect(text).toContainText('改变自己的答案')
  expect(await text.innerText()).toContain('Claude')
  expect(await text.innerText()).toContain('到对谈提问')
  await shot('starter-help')
  expect(faults).toEqual([])
})

test('closing during a live stream never sends the final event to a destroyed window', async () => {
  const dir = fixtures.make('close-stream-')
  const home = join(dir, 'fake-cli-home')
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(
    join(bin, 'claude'),
    [
      '#!/bin/sh',
      'IFS= read -r input || exit 1',
      'echo \'{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"第一句仍在生成"}}}\'',
      'while IFS= read -r more;do :;done',
    ].join('\n'),
    { mode: 0o700 },
  )
  await launch(join(dir, 'library'), home)
  const errors: string[] = []
  const output = (d: Buffer) => {
    if (String(d).includes('CLOSED-WINDOW-ERROR')) errors.push(String(d))
  }
  app.process().stdout?.on('data', output)
  app.process().stderr?.on('data', output)
  await app.evaluate(({ dialog }) => {
    const log = (e: unknown) => process.stderr.write('CLOSED-WINDOW-ERROR ' + String(e) + '\n')
    process.on('uncaughtExceptionMonitor', log)
    process.on('unhandledRejection', log)
    dialog.showErrorBox = (_, message) => {
      log(message)
    }
  })
  await by('阅读 潮汐来信').click()
  await expandModels()
  await page.getByLabel('选择 Agent').selectOption('claude')
  await page.getByPlaceholder('问这本书…').fill('请写一段话')
  await by('发送').click()
  await expect(page.locator('.turn .answer')).toContainText('第一句仍在生成', { timeout: 5000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const leave = by('仍要退出')
  await expect(leave).toBeVisible()
  const shutdown = app.waitForEvent('close', { timeout: 6500 })
  await leave.click().catch((e) => {
    if (!page.isClosed()) throw e
  })
  await shutdown
  expect(errors).toEqual([])
})

for (const action of ['追问这条回答', '再次提问', '用 Codex 对照']) {
  test('unquoted whole book answers can fetch fresh evidence for ' + action, async () => {
    await launch(fixtures.make('book-unquoted-'))
    await app.evaluate(({ ipcMain }) => {
      ;(globalThis as any).bookJobs = []
      ipcMain.removeHandler('ask')
      ipcMain.handle('ask', (e, r) => {
        const jobs = (globalThis as any).bookJobs
        jobs.push(r)
        if (jobs.length === 1)
          e.sender.send('reply', { id: r.id, sent: r.prompt, references: [], fetched: 0 })
        e.sender.send('reply', { id: r.id, delta: jobs.length === 1 ? '需要更多材料。' : '找到了原文。' })
        e.sender.send('reply', { id: r.id, done: true })
      })
    })
    await by('阅读 潮汐来信').click()
    await expandModels()
    await page.getByLabel('选择 Agent').selectOption('claude')
    await page.getByLabel('提问范围').selectOption('book')
    const ask = page.getByPlaceholder('问这本书…')
    await ask.fill('那封信在哪里？')
    await by('发送').click()
    await expect(page.locator('.turn .answer')).toContainText('需要更多材料。')
    await by(action).click()
    if (action === '用 Codex 对照') {
      const preview = page.getByRole('dialog')
      await expect(preview).toContainText('邮筒', { timeout: 1700 })
      await expect(by('确认发送')).toBeEnabled()
      await by('确认发送').click()
    } else {
      await expect(page.getByLabel('提问范围')).toHaveValue('book', { timeout: 1300 })
      if (action === '追问这条回答') await ask.fill('请试着查一下。')
      else await expect(ask).toHaveValue('那封信在哪里？')
      await by('发送').click()
    }
    await expect(page.locator('.turn .answer').last()).toContainText('找到了原文。', { timeout: 2300 })
    const jobs = await app.evaluate(() => (globalThis as any).bookJobs)
    expect(jobs).toHaveLength(2)
    expect(jobs[0].prompt).not.toContain('邮筒')
    if (action === '追问这条回答') expect(jobs[1].prompt).toContain('需要更多材料。')
    if (action === '用 Codex 对照') {
      expect(jobs[1].provider).toBe('codex')
      expect(jobs[1].prompt).toMatch(/\[1\] .*邮筒/)
    } else if (action === '再次提问') expect(jobs[1].session?.scope).toEqual('book')
    expect(faults).toEqual([])
  })
}

async function selectScanText(needle: string, container = '.pdf-page') {
  const line = page
    .locator(container + ' .textLayer span')
    .filter({ hasText: needle })
    .first()
  await line.scrollIntoViewIfNeeded({ timeout: 3500 })
  const box = await line.evaluate((el, needle) => {
    const node = el.firstChild!
    const start = node.textContent!.indexOf(needle)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + needle.length)
    const r = range.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }, needle)
  const vertical = box.bottom - box.top > box.right - box.left
  const y = (box.top + box.bottom) / 2,
    x = (box.left + box.right) / 2
  await page.mouse.move(vertical ? x : box.left + 1, vertical ? box.top + 1 : y)
  await page.mouse.down()
  await page.mouse.move(vertical ? x : box.right - 1, vertical ? box.bottom - 1 : y, { steps: 14 })
  await page.mouse.up()
  await expect(by('问一问')).toBeVisible({ timeout: 2200 })
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(needle)
}
test('live scan: drag Chinese text on the original image, ask and highlight without converting. Geometry follows zoom, rotation and reopen', async () => {
  const dir = fixtures.make('reader-live-scan-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).scanPrompt = r.prompt
      e.sender.send('reply', { id: r.id, delta: '本页灯塔 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await by('下一页').click()
  const layer = page.locator('[data-page="2"] .textLayer')
  await expect(layer).toContainText('灯塔', { timeout: 17500 })
  await expect(layer).toContainText('Lighthouse')
  await expect(page.locator('[data-page="2"] canvas')).toBeInViewport()
  await expect(page.locator('.scan-tip')).toHaveCount(0)
  await expect(page.locator('.prose')).toHaveCount(0)
  await selectScanText('灯塔')
  const heightRatio = await page.evaluate(() => {
    const r = getSelection()!.getRangeAt(0).getBoundingClientRect()
    return r.height / (r.width / 2)
  })
  // Selection stays in the line, even with PingFang's oversized font box.
  expect(heightRatio).toBeLessThan(1.32)
  expect(heightRatio).toBeGreaterThan(0.82)
  await shot('pdf-scan-select')
  await by('问一问').click()
  await expect(page.locator('.instant')).toContainText('本页灯塔')
  const sent = await app.evaluate(() => (globalThis as any).scanPrompt)
  expect(sent).toContain('第 2 页')
  expect(sent).toContain('灯塔')
  expect(sent).toContain('OCR')
  expect(sent).not.toContain('Northern')
  await page.keyboard.press('Escape')
  await selectScanText('Lighthouse')
  await by('划线').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  await by('旋转页面').click()
  await expect
    .poll(() =>
      layer
        .locator('span')
        .first()
        .evaluate((e) => e.getBoundingClientRect().height > e.getBoundingClientRect().width),
    )
    .toBe(true)
  await selectScanText('灯塔')
  await page.keyboard.press('Escape')
  await by('排版').click()
  await by('单页').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.fixed .textLayer')).toContainText('Lighthouse')
  await selectScanText('Lighthouse')
  await by('选文更多操作').click()
  await by('到对谈提问').click()
  await expect(page.locator('.pin')).toContainText('Lighthouse')
  await page.getByPlaceholder('问这本书…').fill('本页还有什么')
  await page.getByLabel('提问范围').selectOption('screen')
  await by('预览发送内容').click()
  await expect(page.locator('.preview')).toContainText('灯塔')
  await expect(page.locator('.preview')).not.toContainText('Northern')
  await page.keyboard.press('Escape')
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ocr')
    ipcMain.handle('ocr', () => {
      throw Error('must use stored boxes')
    })
  })
  await by('阅读 Harbor').click()
  await expect(page.locator('.fixed .textLayer')).toContainText('Lighthouse', { timeout: 3300 })
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  // A new zoom is rendered asynchronously. Never keep invisible text targets
  // over a discarded canvas while the next page size is being prepared.
  const canvas = page.locator('.fixed .pdf-page canvas')
  const oldWidth = await canvas.evaluate((el) => {
    const current = el as HTMLCanvasElement
    const sheet = current.closest('.sheet')!
    const observer = new MutationObserver(() => {
      if (current.isConnected && !current.width && sheet.querySelector('.textLayer span'))
        sheet.setAttribute('data-observed-stale-target', 'true')
      if (!current.isConnected || !current.width) observer.disconnect()
    })
    observer.observe(sheet, { subtree: true, childList: true, attributes: true, attributeFilter: ['width'] })
    return current.width
  })
  await page.keyboard.press('Meta+=')
  await expect.poll(() => canvas.evaluate((el) => (el as HTMLCanvasElement).width)).toBeGreaterThan(oldWidth)
  await expect(page.locator('.fixed .sheet')).not.toHaveAttribute('data-observed-stale-target', 'true')
  await expect(page.locator('.fixed .textLayer')).toContainText('灯塔')
  await selectScanText('灯塔')
  expect(faults).toEqual([])
})
test('previously linked EPUB supplies the scanned PDF page for chat even before local image recognition is available', async () => {
  const root = fixtures.make('reader-live-epub-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  const { Library } = await import('../src/main/library')
  const { ZipWriter, Uint8ArrayWriter, TextReader } = await import('@zip.js/zip.js')
  const db = new Library(root)
  const book = await db.ingest(join(root, 'Harbor.pdf'))
  db.change(book.id, { count: 2, indexed: 2, point: { section: 1, fraction: 0, progress: 0.5, start: 0 } })
  db.index(book.id, [
    { section: 0, title: '第 1 页', text: 'Northern Harbor' },
    { section: 1, title: '第 2 页', text: '' },
  ])
  const file = join(root, 'linked.epub')
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const write = (f: string, t: string) => zip.add(f, new TextReader(t))
  await write(
    'META-INF/container.xml',
    '<container><rootfiles><rootfile full-path="EPUB/package.opf"/></rootfiles></container>',
  )
  await write(
    'EPUB/package.opf',
    '<package><manifest><item id="p" href="c0001.xhtml"/></manifest><spine><itemref idref="p"/></spine></package>',
  )
  await write(
    'EPUB/c0001.xhtml',
    '<html><body><span id="p0001" role="doc-pagebreak" title="1"/>前一页的文字<span id="p0002" role="doc-pagebreak" title="2"/><p>海风吹过港口的灯塔。</p></body></html>',
  )
  writeFileSync(file, await zip.close())
  const ed = await db.ingest(file, false, {
    language: 'zh',
    source: book.id,
    pages: 2,
    variants: 0,
    paired: false,
    alerts: [],
    review: [],
    plates: 0,
  })
  db.change(ed.id, { count: 1, indexed: 1 })
  db.close()
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ocr')
    ipcMain.handle('ocr', () => new Promise(() => {}))
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).lastPdf = r
      e.sender.send('reply', { id: r.id, delta: '原页写到了海风 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 Harbor').click()
  await expect(by('附上当前阅读位置')).toContainText('第 2 页')
  await expect(page.locator('.chat')).toContainText('EPUB', { timeout: 3000 })
  await expect(page.locator('.chat')).not.toContainText('先识别扫描页')
  await expect(page.locator('.scan-auto')).toContainText('定位文字', { timeout: 3000 })
  await page.getByLabel('提问范围').selectOption('screen')
  await page.getByPlaceholder('问这本书…').fill('这页提到了什么？')
  await by('发送').click()
  await expect(page.locator('.answer')).toContainText('原页写到了海风')
  const { prompt } = await app.evaluate(() => (globalThis as any).lastPdf)
  expect(prompt).toContain('海风吹过港口的灯塔')
  expect(prompt).toContain('第 2 页')
  expect(prompt).toContain('OCR')
  expect(prompt).not.toMatch(/前一页的文字|Northern Harbor/)
  await expect(page.locator('.pdf-page canvas').last()).toBeInViewport()
  await shot('pdf-epub-answer')
  await by('书内搜索').click()
  await page.getByPlaceholder('搜索本书').fill('海风吹过')
  await expect(page.locator('.hit').first()).toContainText('第 2 页')
  expect(faults).toEqual([])
})

test('a question submitted during first-page OCR waits for its own text, and changing the page cancels the wait', async () => {
  const dir = fixtures.make('reader-scan-question-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await app.evaluate(({ ipcMain }) => {
    const win = globalThis as any
    win.seen = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      win.seen.push(r.prompt)
      e.sender.send('reply', { id: r.id, delta: '已核对 [1]。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
    ipcMain.removeHandler('ocr')
    ipcMain.handle(
      'ocr',
      () =>
        new Promise((r) => {
          win.scanReady = () => r([{ text: '低处有一盏灯', box: [0.1, 0.5, 0.8, 0.6] }])
        }),
    )
  })
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await by('下一页').click()
  await expect(by('附上当前阅读位置')).toContainText('第 2 页')
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).scanReady)).toBe(true)
  const draft = page.getByPlaceholder('问这本书…')
  await draft.fill('这页是在说什么？')
  await draft.press('Enter')
  await expect(by('取消等待识别')).toBeVisible({ timeout: 1700 })
  await by('上一页').click()
  await expect(by('取消等待识别')).toHaveCount(0)
  await expect(draft).toHaveValue('这页是在说什么？')
  await by('下一页').click()
  await expect(by('附上当前阅读位置')).toContainText('第 2 页')
  await by('发送').click()
  await expect(by('取消等待识别')).toBeVisible()
  await app.evaluate(() => (globalThis as any).scanReady())
  await expect(page.locator('.answer')).toContainText('已核对')
  const seen = await app.evaluate(() => (globalThis as any).seen)
  expect(seen).toHaveLength(1)
  expect(seen[0]).toContain('低处有一盏灯')
  expect(seen[0]).not.toContain('Northern')
  expect(faults).toEqual([])
})

test('a page with a native folio over a scan can be dragged across lines and copied as plain text', async () => {
  const dir = fixtures.make('reader-scan-folio-')
  execFileSync('swift', ['tests/makePDF.swift', dir, 'folio'], { timeout: 45000 })
  await launch(dir)
  await importBooks([join(dir, 'Harbor.pdf')])
  await by('阅读 Harbor').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await by('下一页').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('下一页').click()
  const slot = '[data-page="3"]'
  const layer = page.locator(slot + ' .textLayer')
  await expect(layer).toContainText('灯塔', { timeout: 20000 })
  await expect(layer).toContainText('Lighthouse')
  const points = await layer.evaluate((el) => {
    const spans = [...el.querySelectorAll('span')]
    const rect = (s: string) => spans.find((r) => r.textContent?.includes(s))!.getBoundingClientRect()
    const a = rect('Lighthouse'),
      b = rect('灯塔')
    return { x: a.left + 2, y: a.top + a.height / 2, x2: b.right - 2, y2: b.top + b.height / 2 }
  })
  await page.mouse.move(points.x, points.y)
  await page.mouse.down()
  await page.mouse.move(points.x2, points.y2, { steps: 26 })
  await page.mouse.up()
  await expect(by('问一问')).toBeVisible({ timeout: 2000 })
  // Observe the copy without replacing the user's macOS clipboard.
  await page.evaluate(() => {
    document.addEventListener(
      'copy',
      (e) => {
        ;(globalThis as any).copied = e.clipboardData?.getData('text/plain') || getSelection()?.toString()
        e.preventDefault()
      },
      { once: true },
    )
  })
  await page.keyboard.press('Meta+c')
  await expect
    .poll(() => page.evaluate(() => (globalThis as any).copied))
    .toMatch(/^Lighthouse at dawn\s*港口(?:的)?灯塔$/)
  expect(faults).toEqual([])
})

test('one work: PDF and EPUB resume the same conversation and the same physical highlight, even during a streamed answer', async () => {
  const root = fixtures.make('edition-share-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      const state = globalThis as any
      state.prompts = [...(state.prompts ?? []), r.prompt]
      const n = state.prompts.length
      e.sender.send('reply', { id: r.id, delta: n === 1 ? '第一轮在港口。' : '第二轮看见远帆。' })
      state.done = () => e.sender.send('reply', { id: r.id, done: true })
      if (n !== 1) state.done()
    })
  })
  await importBooks([join(root, 'Harbor.pdf')])
  await by('转换刚导入的 PDF').click()
  await by('开始转换').click()
  await by('打开 EPUB').click({ timeout: 80000 })
  await expect(page.locator('.prose')).toContainText('灯塔')
  await page.getByLabel('切换阅读版本').selectOption({ label: 'PDF · 原书' })
  await expect(page.locator('.page-num')).toContainText('1 / 2')
  await by('下一页').click()
  await expect(page.locator('[data-page="2"] .textLayer')).toContainText('灯塔', { timeout: 20000 })
  await selectScanText('灯塔')
  await by('划线').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  await page.getByPlaceholder('问这本书…').fill('港口有什么？')
  await by('发送').click()
  await expect(page.locator('.answer').first()).toContainText('第一轮在港口')
  await page.getByLabel('切换阅读版本').selectOption({ label: 'EPUB · 通读版' })
  await expect(page.locator('.prose')).toContainText('灯塔')
  try {
    await expect
      .poll(() =>
        page.evaluate(() =>
          Array.from(CSS.highlights.get('gold') ?? [])
            .map((r) => r.toString())
            .join(),
        ),
      )
      .toBe('灯塔')
    await expect(page.locator('.answer').first()).toContainText('第一轮在港口')
  } finally {
    await app.evaluate(() => (globalThis as any).done())
  }
  await expect(by('发送')).toBeVisible()
  await page.getByPlaceholder('问这本书…').fill('继续刚才的话')
  await by('发送').click()
  await expect(page.locator('.answer').last()).toContainText('第二轮看见远帆')
  expect(await app.evaluate(() => (globalThis as any).prompts[1])).toContain('第一轮在港口')
  await shot('shared-epub')
  await page.getByLabel('切换阅读版本').selectOption({ label: 'PDF · 原书' })
  await expect(page.locator('.page-num')).toContainText('2 / 2')
  await expect(page.locator('.answer')).toHaveCount(2)
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(CSS.highlights.get('gold') ?? [])
          .map((r) => r.toString())
          .join(),
      ),
    )
    .toBe('灯塔')
  await shot('shared-pdf')
  const ids = await page.evaluate(async () =>
    (await window.reader.list()).filter((b) => !b.sample).map((b) => b.id),
  )
  const summary = await page.evaluate(
    async (ids) =>
      Promise.all(
        ids.map(async (id) => [
          (await window.reader.threads(id)).length,
          (await window.reader.marks(id)).length,
        ]),
      ),
    ids,
  )
  expect(summary.flat().reduce((n, x) => n + x, 0)).toBe(2)
  expect(faults).toEqual([])
})

test('custom quote inquiry previews exact material, saves a reusable prompt, and can run from a highlight', async () => {
  const root = fixtures.make('quote-plans-')
  const file = join(root, '弄堂.txt')
  writeFileSync(
    file,
    '第一章 借伞\n开头的暗号。\n她借来一把伞。\n他看了她一眼，走了。\n她倚在门边。\n尾声的暗号。\n第二章 次日\n不应被发送的句子。',
  )
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as any
    state.queries = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      state.queries.push(r)
      e.sender.send('reply', {
        id: r.id,
        delta:
          '她在等待一个回应。[1]\n\n\x60\x60\x60mermaid\nflowchart LR\nA[她] -->|试探| B[他]\n\x60\x60\x60',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await importBooks([file])
  await by('阅读 弄堂').click()
  await expect(page.locator('.prose')).toContainText('她一眼')
  await selectText('看了她一眼')
  await by('自定义问一问').click({ timeout: 2700 })
  const form = page.getByRole('region', { name: '自定义划线查询' })
  await expect(form).toBeVisible()
  await form.getByRole('button', { name: '仅选文' }).click()
  await form.locator('summary').click()
  await expect(form.locator('details')).not.toContainText('借来')
  await form.getByRole('button', { name: '本页' }).click()
  await expect(form.locator('details')).toContainText('借来')
  await form.getByRole('button', { name: '本章' }).click()
  await expect(form.locator('details')).toContainText('尾声的暗号')
  await expect(form.locator('details')).not.toContainText('不应被发送')
  await form.getByRole('button', { name: '附近段落' }).click()
  await form.getByLabel('前后各几段').selectOption('1')
  await expect(form.locator('details')).toContainText('借来')
  await expect(form.locator('details')).not.toContainText('尾声的暗号')
  const prompt = '用最现实主义的方式分析这两个人的利益与博弈。'
  await form.getByLabel('自定义提示词').fill(prompt)
  await form.getByLabel('画 Mermaid 图').check()
  await by('另存为模板').click()
  await form.getByLabel('模板名称').fill('人物关系')
  await by('保存模板').click()
  await expect(form.getByLabel('选择提示词模板')).toHaveValue('人物关系')
  await shot('custom-ask')
  expect(await app.evaluate(() => (globalThis as any).queries.length)).toBe(0)
  await by('提交自定义问题').click()
  await expect(page.locator('.instant .answer')).toContainText('她在等待')
  await expect(page.locator('.instant .book-diagram img')).toBeVisible()
  await shot('custom-answer')
  const [req] = await app.evaluate(() => (globalThis as any).queries)
  expect(req.provider).toBe('claude')
  expect(req.prompt).toContain(prompt)
  expect(req.prompt).toContain('门边')
  expect(req.prompt).toContain('mermaid')
  expect(req.prompt).not.toMatch(/开头的暗号|尾声的暗号|不应被发送|一般含义|250 字/)
  await by('关闭解释').click()
  await selectText('看了她一眼')
  await by('划线').click()
  await by('笔记').click()
  await page.locator('.note-actions').getByRole('button', { name: '自定义问一问' }).first().click()
  await expect(form.getByLabel('自定义提示词')).toHaveValue(prompt)
  await expect(form.getByLabel('前后各几段')).toHaveValue('1')
  await form.getByRole('button', { name: '本章' }).click()
  await by('提交自定义问题').click()
  await expect(page.locator('.instant .answer')).toContainText('她在等待')
  const next = await app.evaluate(() => (globalThis as any).queries[1])
  expect(next.prompt).toContain('尾声的暗号')
  expect(next.prompt).not.toMatch(/不应被发送|她在等待/)
  await by('到对谈继续').click()
  await expect(page.locator('.reply-pin')).toContainText('她在等待', { timeout: 2400 })
  await page.getByPlaceholder('问这本书…').fill('为什么会等待？')
  await by('发送').click()
  await expect(page.locator('.turn .answer').last()).toContainText('她在等待')
  const follow = await app.evaluate(() => (globalThis as any).queries[2])
  expect(follow.prompt).toContain('为什么会等待')
  expect(follow.prompt).toContain('她在等待')
  expect(follow.prompt).not.toContain('尾声的暗号')
  expect(faults).toEqual([])
})

test('one book note embeds many editable sidebar boards and Markmind pages without blocking the book', async () => {
  const dir = fixtures.make('notebook-pages-')
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const pad = await sourceNote()
  await pasteNote(pad, '第一段。第二段。')
  await moveCaret(pad, 4)
  await by('插入思维导图').click({ timeout: 3000 })
  const mind = page.getByRole('region', { name: '本书思维导图' })
  const form = mind.getByLabel('节点文字')
  await expect(mind).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await form.fill('来信背后的动机')
  await by('添加子节点').click()
  await form.fill('谁在试探？')
  await form.press('Tab')
  await form.fill('邮筒里的旧信')
  await form.press('Enter')
  await form.fill('隐瞒的时间')
  await form.press('Enter')
  await form.fill('没寄出的回信')
  await by('撤销导图修改').click()
  await by('重做导图修改').click()
  await by('导图适应窗口').click()
  await expect(mind.locator('.map-node')).toHaveCount(5)
  await expect(mind).toContainText('邮筒里的旧信')
  const drawn = await mind.locator('.map-sheet>svg').evaluate((svg) => ({
    width: svg.getBoundingClientRect().width,
    height: svg.getBoundingClientRect().height,
    edges: svg.querySelectorAll('path').length,
  }))
  expect(drawn.edges).toEqual(4)
  expect(drawn.width).toBeGreaterThan(175)
  expect(drawn.height).toBeGreaterThan(100)
  expect(
    await mind
      .locator('.map-node')
      .first()
      .evaluate((n) => n.getBoundingClientRect().height),
  ).toBeGreaterThan(35)
  await shot('map-inline')
  await by('完成思维导图').click()
  await assertNote(pad, /^第一段。\n\n!\[\[.+\]\]\n\n第二段。$/)
  await by('插入白板').click()
  const board = page.getByRole('region', { name: '本书白板' })
  await expect(board.locator('canvas').first()).toBeVisible({ timeout: 12000 })
  const bounds = (await board.boundingBox())!
  const dock = (await page.locator('.dock-notes').first().boundingBox())!
  expect(bounds.width).toBeLessThanOrEqual(dock.width + 2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.prose')).toBeVisible()
  await shot('board-inline')
  await by('重命名白板').click({ timeout: 2000 })
  const title = board.getByLabel('白板名称')
  await title.fill('旧桥的三个线索与渡船的时间')
  await title.press('Enter')
  const boardLabel = await by('重命名白板').boundingBox()
  const finishLabel = await by('完成白板').boundingBox()
  expect(Math.abs(boardLabel!.y - finishLabel!.y)).toBeLessThan(9)
  await by('完成白板').click()
  await assertNote(pad, /\.excalidraw\|旧桥的三个线索与渡船的时间\]\]/)
  await expect(by('打开旧桥的三个线索与渡船的时间')).toBeVisible()
  await by('插入思维导图').click()
  await form.fill('灯塔')
  await by('添加子节点').click()
  await form.fill('守望者')
  await by('完成思维导图').click()
  await by('插入白板').click()
  await expect(board.locator('canvas').first()).toBeVisible()
  await by('完成白板').click()
  await expect.poll(async () => ((await sourceText(pad)).match(/!\[\[/g) ?? []).length).toBe(4)
  await expect(page.getByText('已自动保存', { exact: true })).toBeVisible()
  await shot('journal-entries')
  const body = await sourceText(pad)
  expect(body).toContain('第二段。')
  await by('返回书架').click()
  await app.close()
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const text = await sourceNote()
  await assertNote(text, body)
  await by('预览长笔记').click()
  await expect(page.locator('.journal-preview .page-entry')).toHaveCount(4)
  await shot('journal-preview-entries')
  await page.locator('.journal-preview .page-entry').filter({ hasText: '来信背后的动机' }).first().click()
  await expect(page.locator('.map-node')).toHaveCount(5)
  await expect(page.getByRole('region', { name: '本书思维导图' })).toContainText('邮筒里的旧信')
  await by('完成思维导图').click()
  await by('打开灯塔').click()
  await expect(page.locator('.map-node')).toHaveCount(2)
  expect(faults).toEqual([])
})

test('Obsidian book notes save without export, refresh on focus and reconcile a simultaneous edit without dropping either draft', async () => {
  const root = fixtures.make('journal-vault-')
  const base = join(root, 'Obsidian', 'Marginalia')
  const notes = join(base, '书籍')
  const maps = join(base, '思维导图')
  const canvas = join(base, 'Canvas')
  for (const path of [notes, maps, canvas]) mkdirSync(path, { recursive: true })
  const file = join(notes, '潮汐来信.md')
  const header = '---\ntype: book-moc\ntitle: 潮汐来信\nstatus: 在读\n---\n'
  const memo = '\n# 潮汐来信\n\n## 边读边想\n\n他为什么只写了一句话？\n'
  writeFileSync(file, header + memo)
  await launch(root)
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const pad = await sourceNote()
  await assertNote(pad, memo, { timeout: 3000 })
  const first = memo + '\n我会从第三根柱子开始找。'
  await pasteNote(pad, first)
  await expect.poll(() => readFileSync(file, 'utf8')).toBe(header + first)
  await expect(by('在 Obsidian 打开本书笔记')).toBeVisible()
  await by('插入思维导图').click()
  await page.getByLabel('节点文字').fill('旧信与邮筒')
  await by('添加子节点').click()
  await page.getByLabel('节点文字').fill('谁先看到信？')
  await by('完成思维导图').click()
  await by('插入白板').click()
  await expect(page.locator('.board-window canvas').first()).toBeVisible()
  await by('完成白板').click()
  const files = () =>
    page.evaluate(async () => {
      const id = (await window.reader.list()).find((b) => b.title === '潮汐来信')!.id
      return (await window.reader.journal(id)).items!
    })
  const saved = await files()
  expect(saved.length).toBe(2)
  expect(readFileSync(join(maps, saved[0].file), 'utf8')).toContain('谁先看到信')
  expect(JSON.parse(readFileSync(join(canvas, saved[1].file), 'utf8')).type).toBe('excalidraw')
  const now = readFileSync(file, 'utf8')
  expect(now).toContain('.excalidraw|白板 1]]')
  const external = now + '\n\nObsidian 里补充的一句。'
  writeFileSync(file, external)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => sourceText(pad)).toContain('Obsidian 里补充的一句。')
  await expect(by('已同步至 Obsidian')).toBeVisible()
  await by('预览长笔记').click()
  await shot('vault-linked')
  await by('编辑长笔记').click()
  const next = await sourceText(pad)
  await pasteNote(pad, next + '\n本机稿。')
  writeFileSync(file, external + '\n外部改动。')
  await expect(by('查看两份改动')).toBeVisible({ timeout: 4400 })
  await by('查看两份改动').click()
  await expect(page.locator('.journal-conflict')).toContainText('外部改动。')
  await shot('vault-conflict')
  await by('合并并保留两份').click()
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('本机稿。')
  expect(readFileSync(file, 'utf8')).toContain('外部改动。')
  await expect(by('已同步至 Obsidian')).toBeVisible()
  expect(faults).toEqual([])
})

test('independently imported PDF and EPUB can be paired explicitly from the shelf, then unpaired without destroying either original', async () => {
  const root = fixtures.make('pair-works-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  const { Library } = await import('../src/main/library')
  const db = new Library(root)
  const source = await db.ingest(join(root, 'Harbor.pdf'))
  const edition = await db.ingest(resolve('dist/samples/tide.epub'))
  db.setting('seeded', true)
  db.change(source.id, { title: '试读影印本', custom: true })
  db.change(edition.id, { title: '试读排印本', custom: true })
  db.saveJournal(source.id, { body: 'PDF 中的思考。' })
  db.saveJournal(edition.id, { body: 'EPUB 中的思考。' })
  db.close()
  await launch(root)
  await by('管理 试读影印本').click()
  await by('关联阅读版本').click({ timeout: 2500 })
  await page.getByLabel('选择同书版本').selectOption(edition.id)
  await shot('pair-books')
  await by('确认关联').click()
  await expect(page.locator('.shelf-editions')).toBeVisible()
  await page.locator('.shelf-editions').selectOption(edition.id)
  await expect(page.getByLabel('切换阅读版本')).toHaveValue(edition.id)
  await by('笔记').click()
  const text = await sourceText(await sourceNote())
  expect(text).toContain('PDF 中的思考')
  expect(text).toContain('EPUB 中的思考')
  await by('返回书架').click()
  await by('管理 试读影印本').click()
  await by('关联阅读版本').click()
  await page.getByLabel('选择同书版本').selectOption(edition.id)
  await by('解除关联').click()
  await expect(page.locator('.shelf-editions')).toHaveCount(0)
  await expect(by('阅读 试读排印本')).toBeVisible()
  expect(faults).toEqual([])
})

test('existing Markmind rich files import as separate pages and export without modifying the source', async () => {
  const dir = fixtures.make('markmind-existing-')
  const { newMap, writeMap, readMap, branch } = await import('../src/core/mindmap')
  const filename = join(dir, '原始思维导图.md'),
    dest = join(dir, '另存思维导图.md')
  const original = writeMap({ ...branch(newMap('来信'), 'n00', '船票'), custom: { theme: '海港' } })
  writeFileSync(filename, original)
  await launch(dir)
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  const pad = await sourceNote()
  await pasteNote(pad, '开头。结尾。')
  await moveCaret(pad, 3)
  await page.getByLabel('导入 Markmind 文件').setInputFiles(filename, { timeout: 2200 })
  const mind = page.getByRole('region', { name: '本书思维导图' })
  await expect(mind.locator('.map-node')).toHaveCount(2)
  const old = await mind.getByRole('button', { name: '放大导图' }).evaluate((n) => n.parentElement!.innerText)
  await mind.locator('.map-view').dispatchEvent('wheel', { ctrlKey: true, deltaY: -24 })
  await expect
    .poll(() => mind.getByRole('button', { name: '放大导图' }).evaluate((n) => n.parentElement!.innerText))
    .not.toBe(old)
  await mind.getByRole('button', { name: '船票' }).dblclick()
  await mind.getByLabel('节点文字').fill('一张船票')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ filePath, canceled: false })) as any
  }, dest)
  await by('导出 Markmind 文件').click()
  await expect.poll(() => existsSync(dest) && readFileSync(dest, 'utf8').includes('一张船票')).toBe(true)
  expect(readMap(readFileSync(dest, 'utf8')).custom).toEqual({ theme: '海港' })
  await by('完成思维导图').click()
  await assertNote(pad, /^开头。\n\n!\[\[.+\|来信\]\]\n\n结尾。$/)
  await page.getByLabel('导入 Markmind 文件').setInputFiles(filename)
  await expect(mind.getByRole('button', { name: '船票', exact: true })).toBeVisible()
  await by('完成思维导图').click()
  await expect(page.locator('.journal-pages button[aria-label^="打开"]')).toHaveCount(2)
  expect(readFileSync(filename, 'utf8')).toBe(original)
  expect(faults).toEqual([])
})

test('a fresh book uses a single Obsidian page, places attachments in the reading section and keeps a saved analysis apart from the reader’s words', async () => {
  const root = fixtures.make('new-reading-page-')
  const base = join(root, 'Obsidian', 'Marginalia')
  const notes = join(base, '书籍')
  for (const path of [notes, join(base, '思维导图'), join(base, 'Canvas')])
    mkdirSync(path, { recursive: true })
  const file = join(notes, '潮汐来信.md')
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', {
        id: r.id,
        delta:
          '### 谁在安排这次见面？\n\n写信人掌握时间和地点，却不说明目的。收信人手里仅有一条线索，可以选择赴约，也可以先核对钟楼的时间。[1]\n\n\x60\x60\x60mermaid\nflowchart TD\n A[写信人] -->|指定时间和地点| B[收信人]\n B -->|核对线索| C{钟楼停摆}\n C -->|如期赴约| D[旧桥]\n C -->|暂缓行动| E[等待更多信息]\n\x60\x60\x60\n\n原文没有交代来信人的身份。把这封信看成试探，是一种推断。',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await by('夜间').click()
  await page.keyboard.press('Escape')
  await by('笔记').click()
  const pad = await sourceNote()
  // Merely observe the template here. Selecting it to copy would move the insertion point.
  await expect(pad).toContainText('边读边想')
  expect(existsSync(file)).toBe(false)
  await by('插入思维导图').click()
  await page.getByLabel('节点文字').fill('来信的线索')
  await by('完成思维导图').click()
  const initial = await sourceText(pad)
  expect(initial.indexOf('![[')).toBeGreaterThan(initial.indexOf('## 边读边想'))
  expect(initial.indexOf('![[')).toBeLessThan(initial.indexOf('## 我的原子笔记'))
  const memo = initial.replace('## 边读边想', '## 边读边想\n\n我想知道，他为什么只写了一句话？  ')
  await pasteNote(pad, memo)
  await expect(by('已同步至 Obsidian')).toBeVisible()
  await by('预览长笔记').click()
  await selectText('今天下午四时十七分，去看桥下的第三根柱子。')
  await shot('selection-options')
  await by('自定义问一问').click()
  const form = page.getByRole('region', { name: '自定义划线查询' })
  await expect(form.getByLabel('自定义提示词')).toHaveValue(/现实主义/)
  await expect(form.getByLabel('画 Mermaid 图')).toBeChecked()
  await expect(form.locator('summary')).toContainText('查看材料')
  await shot('literary-inquiry')
  await by('提交自定义问题').click()
  const box = page.locator('.instant')
  await expect(box.locator('.book-diagram img')).toBeVisible()
  await box.getByRole('button', { name: '缩小图表' }).click()
  await box.getByRole('button', { name: '缩小图表' }).click()
  await box.getByRole('button', { name: '显示完整图表' }).click({ timeout: 1400 })
  await expect
    .poll(() =>
      box.locator('.book-diagram').evaluate((el) => {
        const rect = el.getBoundingClientRect(),
          view = el.closest('.instant-text')!.getBoundingClientRect()
        return (
          rect.top >= view.top - 1 &&
          rect.bottom <= view.bottom + 1 &&
          el.querySelector('.diagram-scroll')!.scrollHeight <=
            el.querySelector('.diagram-scroll')!.clientHeight + 1
        )
      }),
    )
    .toBe(true)
  await shot('literary-inquiry-result')
  await by('写入本书笔记').click()
  await assertNote(pad, /## 讨论/)
  await expect(by('已同步至 Obsidian')).toBeVisible()
  const received = readFileSync(file, 'utf8')
  expect(received.endsWith(await sourceText(pad))).toBe(true)
  expect(received.indexOf('## 讨论')).toBeGreaterThan(received.indexOf('我想知道'))
  expect(received.indexOf('## 我的原子笔记')).toBeGreaterThan(received.indexOf('钟楼停摆'))
  expect(received).toContain('我想知道，他为什么只写了一句话？  \n')
  await by('预览长笔记').click()
  const chart = page.locator('.journal-preview .book-diagram')
  await expect(chart.locator('img')).toBeVisible()
  await chart.getByRole('button', { name: '缩小图表' }).click()
  await chart.scrollIntoViewIfNeeded()
  await shot('reader-analysis')
  expect(faults).toEqual([])
})

test('reading desk: quick and custom windows move, resize and reset, preserving selection during streaming', async () => {
  const root = fixtures.make('floating-app-')
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', {
        id: r.id,
        delta:
          '**一般含义**\\n问信中提到的桥，也是在问两个人之间还能不能通信。\\n\\n**在这段话里**\\n桥是他们约好见面的地方。[1]'.replaceAll(
            '\\n',
            '\n',
          ),
      })
      setTimeout(() => e.sender.send('reply', { id: r.id, done: true }), 240)
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  for (const kind of ['问一问', '自定义问一问']) {
    await selectText('旧桥')
    await by(kind).click()
    const win = page.locator('.instant')
    await expect(win).toBeVisible()
    if (kind === '问一问') await expect(win).toContainText('一般含义')
    const drag = win.locator('header .grabber')
    await expect(drag).toBeVisible({ timeout: 1800 })
    const from = (await win.boundingBox())!
    const move = async (sel: string, x: number, y: number) => {
      const rect = (await win.locator(sel).boundingBox())!
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await page.mouse.down()
      await page.mouse.move(x, y, { steps: 10 })
      await page.mouse.up()
    }
    await move('.grabber', 110, 90)
    const moved = (await win.boundingBox())!
    expect(moved.x).toBeLessThan(112)
    expect(moved.y).toBeLessThan(90)
    expect(moved.width).toBeCloseTo(from.width, 0)
    await move('[data-edge="se"]', 860, 706)
    const resized = (await win.boundingBox())!
    expect(resized.width).toBeGreaterThan(675)
    expect(resized.height).toBeGreaterThan(570)
    await move('[data-edge="nw"]', 320, 250)
    const smaller = (await win.boundingBox())!
    expect(smaller.width).toBeLessThan(resized.width - 100)
    expect(smaller.x + smaller.width).toBeCloseTo(resized.x + resized.width, 0)
    await by('放大浮窗').click()
    await expect(by('还原浮窗')).toBeVisible()
    await by('还原浮窗').click()
    expect((await win.boundingBox())!.width).toBeCloseTo(smaller.width, 0)
    await shot(kind === '问一问' ? 'move-quick' : 'move-custom')
    await drag.dblclick()
    expect((await win.boundingBox())!.width).toBeCloseTo(from.width, 0)
    await page.keyboard.press('Escape')
    await expect(win).toHaveCount(0)
  }
  expect(faults).toEqual([])
})
test('reading desk: twelve theme choices work for both the paper and the controls and persist', async () => {
  const root = fixtures.make('theme-palette-')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  const options = page.locator('.appearance .themes button')
  await expect(options).toHaveCount(12, { timeout: 2000 })
  const colors = new Set()
  for (const name of [
    '晴白',
    '羊皮纸',
    '浅绿',
    '雾蓝',
    '蔷薇',
    '丁香',
    '夜间',
    '星海',
    '松林',
    '咖啡',
    '墨黑',
  ]) {
    await by(name).click()
    await expect(by(name)).toHaveAttribute('aria-pressed', 'true')
    const data = await page.locator('.application').evaluate((n) => {
      const s = getComputedStyle(n)
      return [s.getPropertyValue('--paper'), s.colorScheme]
    })
    colors.add(data[0])
    expect(data[1]).toBe(['夜间', '星海', '松林', '咖啡', '墨黑'].includes(name) ? 'dark' : 'light')
    if (['雾蓝', '星海', '墨黑'].includes(name)) await shot('palette-' + name)
  }
  expect(colors.size).toBe(11)
  await page.keyboard.press('Escape')
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await expect(by('墨黑')).toHaveAttribute('aria-pressed', 'true')
  expect(faults).toEqual([])
})

test('reading desk: two answer choices in selections and conversations, no automatic web access', async () => {
  const root = fixtures.make('sources-app-')
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as any
    state.calls = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      state.calls.push(r)
      e.sender.send('reply', {
        id: r.id,
        delta: r.prompt.includes('可以延伸讨论') ? '背景和推断。' : '书中有一座旧桥。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  const last = () => app.evaluate(() => (globalThis as any).calls.at(-1))
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('自定义问一问').click()
  const form = page.locator('.inquiry')
  await expect(form.getByRole('group', { name: '回答依据' }).getByRole('button')).toHaveText([
    '仅限本书',
    '开放讨论',
  ])
  await form.getByRole('button', { name: '仅限本书' }).click({ timeout: 1800 })
  await by('提交自定义问题').click()
  await expect(page.locator('.instant .answer')).toContainText('旧桥')
  expect((await last()).prompt).toContain('只能依据本轮')
  expect((await last()).web).toBeFalsy()
  const again = page.getByLabel('更换回答方式并重新提问')
  await expect(again.locator('option')).toHaveCount(2)
  await again.selectOption('explore')
  await expect(page.locator('.instant .answer')).toContainText('背景和推断')
  expect((await last()).web).toBeFalsy()
  expect((await last()).prompt).toContain('可以延伸讨论')
  await shot('open-quick')
  await by('到对谈继续').click()
  const box = page.getByPlaceholder('问这本书…')
  await box.fill('这座桥在哪里？')
  const modes = page.getByLabel('回答方式', { exact: true })
  await expect(modes.locator('option')).toHaveText(['仅限本书', '开放讨论'])
  await modes.selectOption('explore')
  await by('发送').click()
  await expect(page.locator('.turn .answer').last()).toContainText('背景和推断')
  expect((await last()).web).toBeFalsy()
  await modes.selectOption('strict')
  await box.fill('回到书里。')
  await by('发送').click()
  await expect(page.locator('.turn .answer').last()).toContainText('一座旧桥')
  expect((await last()).web).toBeFalsy()
  expect((await last()).prompt).toContain('只能依据本轮')
  expect(faults).toEqual([])
})

test('reading desk: note markers point from a book paragraph back to the exact notebook thought', async () => {
  const root = fixtures.make('anchor-note-')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('选文更多操作').click()
  await by('摘录到本书笔记').click()
  const pad = await sourceNote()
  await assertNote(pad, /yebian:/)
  const existing = await sourceText(pad)
  await pasteNote(pad, existing + '\n\n我当时想，桥的另一边是谁？\n\n' + '更远一节的笔记。\n'.repeat(84))
  await by('对谈').click()
  const pin = page.locator('.linked-pin').first()
  await expect(pin).toBeVisible({ timeout: 2000 })
  await pin.hover()
  await expect(page.locator('.linked-hint')).toContainText('桥的另一边')
  await shot('margin-preview')
  await pin.click()
  await expect(pad).toBeVisible()
  await expect
    .poll(() =>
      pad.evaluate((el) => {
        const sel = el.ownerDocument.getSelection()
        if (!sel?.anchorNode || !el.contains(sel.anchorNode)) return Infinity
        const range = document.createRange()
        range.setStart(el, 0)
        range.setEnd(sel.anchorNode, sel.anchorOffset)
        return range.toString().length
      }),
    )
    .toBeLessThan(existing.length)
  await assertNote(pad, /更远一节/)
  expect(faults).toEqual([])
})
test('reading desk: drag real text to a Markmind node and Excalidraw, jump back and retain both on reopen', async () => {
  const root = fixtures.make('quote-boards-')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('笔记').click()
  const attach = async (target: string) => {
    await selectText('旧桥')
    const source = by('拖入当前图')
    await expect(source).toBeVisible({ timeout: 1900 })
    await source.dragTo(page.locator(target).first())
  }
  await by('插入思维导图').click()
  await expect(page.locator('.map-root')).toBeVisible()
  await attach('.map-root')
  const node = page.locator('.map-node').filter({ hasText: '旧桥' })
  await expect(node).toHaveCount(1)
  await expect(by('定位节点原文')).toBeVisible()
  await shot('map-source')
  await by('定位节点原文').click()
  await by('完成思维导图').click()
  await by('插入白板').click()
  await expect(page.locator('.excalidraw canvas').first()).toBeVisible()
  await attach('.board-surface canvas.interactive')
  await expect(by('定位白板原文')).toBeVisible()
  await by('定位白板原文').click()
  await shot('board-source')
  await by('完成白板').click()
  await expect(page.locator('.linked-pin').first()).toBeVisible()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.linked-pin').first()).toBeVisible()
  await page.locator('.linked-pin').first().hover()
  await expect(page.locator('.linked-hint')).toContainText('导图')
  await expect(page.locator('.linked-hint')).toContainText('白板')
  await page.locator('.linked-hint button').filter({ hasText: '导图' }).first().click()
  await expect(node).toBeVisible()
  await node.dblclick()
  await expect(by('定位节点原文')).toBeVisible()
  expect(faults).toEqual([])
})

async function deskMock() {
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as any
    state.deskCalls = []
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      state.deskCalls.push(r)
      const result = r.prompt.includes('逐格提取')
        ? [
            { job: 1, text: '未署名的来信', quote: '没有邮票', kind: 'fact' },
            { job: 2, text: '臆测内容', quote: '从不存在的依据', kind: 'fact' },
            { job: 3, text: '悬念来自缺失', quote: '没有邮票', kind: 'guess' },
          ]
        : [
            { ref: 1, text: '桥旁有一只邮筒', quote: '旧桥', kind: 'fact' },
            { ref: 1, text: '桥可能象征联结', quote: '旧桥', kind: 'guess' },
            { ref: 1, text: '后来的秘密', quote: '不存在', kind: 'guess' },
          ]
      e.sender.send('reply', { id: r.id, delta: JSON.stringify(result) })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  return () => app.evaluate(() => (globalThis as any).deskCalls as any[])
}
async function collectToDesk(phrase: string) {
  await selectText(phrase)
  await by('选文更多操作').click()
  await by('加入对读').click({ timeout: 2200 })
  await expect(page.locator('.desk-row').last()).toContainText(phrase)
}
test('reading desk: arrange, expand and annotate multiple quotes, return after close and transfer to discussion', async () => {
  await launch(fixtures.make('reader-compare-'))
  const calls = await deskMock()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await collectToDesk('旧桥北侧的邮筒里，多出一封没有邮票的信')
  await by('展开前后文 1').click()
  await expect(page.locator('.desk-row').first()).toContainText('笔迹很熟')
  await collectToDesk('父亲离开这座镇子')
  await by('上移选文 2').click()
  await expect(page.locator('.desk-row').first()).toContainText('父亲')
  const note = page.getByLabel('对读总评')
  await note.fill('两处时间互相照应。')
  await shot('desk-compare')
  await by('关闭精读').click()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await by('精读').click()
  await expect(note).toHaveValue('两处时间互相照应。')
  await by('写入本书笔记').click()
  const pad = await sourceNote()
  await assertNote(pad, /两处时间互相照应。/)
  expect((await sourceText(pad)).match(/yebian:\/\//g)).toHaveLength(2)
  await by('精读').click()
  await by('带到对谈').click()
  await expect(page.locator('.pins .pin')).toHaveCount(2)
  await by('在精读中对读').click()
  await expect(page.locator('.desk-row')).toHaveCount(2)
  expect(await calls()).toHaveLength(0)
  expect(faults).toEqual([])
})
test('reading desk: evidence table rejects bad citations and protects locked manual edits across reopen', async () => {
  await launch(fixtures.make('reader-matrix-'))
  const calls = await deskMock()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await collectToDesk('旧桥北侧的邮筒里，多出一封没有邮票的信')
  await by('对照表').click()
  await by('放大浮窗').click()
  await page.getByLabel('第 4 列名称').fill('隐含动机')
  await by('试填前三段').click()
  const first = page.getByLabel('选文 1 · 场景', { exact: true })
  await expect(first).toHaveValue('未署名的来信')
  await expect(page.locator('.desk-matrix')).toContainText('推断')
  await expect(page.locator('.desk-matrix')).not.toContainText('臆测内容')
  await first.fill('手写场景')
  await expect(by('解锁第 1 行第 1 列')).toBeVisible()
  await by('补齐空格').click()
  await expect.poll(async () => (await calls()).length).toBe(2)
  await expect(first).toHaveValue('手写场景')
  expect((await calls())[1].prompt).not.toContain('手写场景')
  await shot('desk-matrix')
  await by('核对第 1 行第 3 列').click()
  await expect(page.locator('.desk-matrix')).toBeHidden()
  await by('精读').click()
  await by('对照表').click()
  await expect(first).toHaveValue('手写场景')
  await by('写入本书笔记').click()
  await assertNote(await sourceNote(), /手写场景.*推断.*没有邮票/s)
  expect(faults).toEqual([])
})
test('reading desk: local cast, separate verified lines, analysis and private reader thought without future context', async () => {
  const root = fixtures.make('reader-cast-')
  await launch(root)
  const calls = await deskMock()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥')
  await by('选文更多操作').click()
  await by('查人物或概念').click({ timeout: 2200 })
  const terms = page.getByLabel('人物、概念或别名')
  await expect(terms).toHaveValue('旧桥')
  await terms.fill('旧桥、父亲')
  await expect(page.locator('.desk-hit').first()).toContainText('邮筒')
  await expect(page.locator('.desk-hit')).not.toHaveCount(1)
  await page.getByLabel('我的判断').fill('可能是一封迟到的信。')
  await by('记入人物簿').click()
  expect(await calls()).toHaveLength(0)
  await by('分析变化').click()
  const insight = page.locator('.desk-findings')
  await expect(insight).toContainText('桥旁有一只邮筒')
  await expect(insight).toContainText('桥可能象征联结')
  await expect(insight).not.toContainText('后来的秘密')
  const sent = (await calls())[0]
  expect(sent.web).toBeFalsy()
  expect(sent.session).toBeFalsy()
  expect(sent.prompt).not.toContain('迟到的信')
  expect(sent.prompt).not.toContain('水线以下')
  await by('放大浮窗').click()
  await shot('desk-cast')
  await by('关闭精读').click()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await by('精读').click()
  await by('人物簿').click()
  await by('打开条目 旧桥、父亲').click()
  await expect(page.getByLabel('我的判断')).toHaveValue('可能是一封迟到的信。')
  expect(faults).toEqual([])
})

test('reading desk: pin or hold original PDF page, find exact native and scanned words, release without switching edition', async () => {
  test.setTimeout(110000)
  const root = fixtures.make('original-pane-')
  execFileSync('swift', ['tests/makePDF.swift', root], { timeout: 45000 })
  await launch(root)
  await importBooks([join(root, 'Harbor.pdf')])
  await by('转换刚导入的 PDF').click()
  await by('开始转换').click()
  await by('打开 EPUB').click({ timeout: 80000 })
  await expect(page.locator('.prose')).toContainText('灯塔')
  const id = await page.getByLabel('切换阅读版本').inputValue()
  const trigger = by('对照原页')
  await expect(trigger).toBeVisible({ timeout: 2600 })
  const rect = await trigger.boundingBox()
  await page.mouse.move(rect!.x + 8, rect!.y + 10)
  await page.mouse.down()
  const pane = page.locator('.original-pane')
  await expect(pane.locator('.textLayer')).toContainText('Northern Harbor')
  await page.mouse.up()
  await expect(pane).toBeHidden()
  await trigger.click()
  await expect(pane).toHaveAttribute('data-pinned', 'true')
  await expect(pane.locator('canvas')).toBeVisible()
  await expect
    .poll(() => page.locator('.original-page').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThan(2)
  await page
    .locator('.prose')
    .getByText('灯塔', { exact: false })
    .last()
    .hover({ position: { x: 14, y: 12 } })
  await expect(pane.locator('.textLayer')).toContainText('灯塔', { timeout: 12000 })
  await selectText('Northern Harbor')
  await expect(pane.locator('.line-match').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await selectText('灯塔')
  await expect(pane.locator('.textLayer')).toContainText('灯塔', { timeout: 15000 })
  await expect(pane.locator('.line-match').first()).toBeVisible()
  await expect(pane).toContainText('第 2 页')
  await shot('original-page')
  await by('上一张原页').click()
  await expect(pane.locator('.textLayer')).toContainText('Northern Harbor')
  await expect(pane.locator('.line-match')).toHaveCount(0)
  await by('恢复跟随正文').click()
  await expect(pane.locator('.line-match').first()).toBeVisible()
  const cw = await pane.locator('canvas').evaluate((c) => c.clientWidth)
  await by('放大原页').click()
  await expect.poll(() => pane.locator('canvas').evaluate((c) => c.clientWidth)).toBeGreaterThan(cw)
  const before = await pane.boundingBox()
  const handle = page.getByRole('separator', { name: '调整原页宽度' })
  const b = await handle.boundingBox()
  await page.mouse.move(b!.x + 2, b!.y + 90)
  await page.mouse.down()
  await page.mouse.move(b!.x - 80, b!.y + 90, { steps: 10 })
  await page.mouse.up()
  expect((await pane.boundingBox())!.width).toBeGreaterThan(before!.width + 51)
  await by('关闭原页').click()
  await expect(pane).toBeHidden()
  await expect(page.getByLabel('切换阅读版本')).toHaveValue(id)
  await expect(page.getByPlaceholder('问这本书…')).toBeVisible()
  expect(faults).toEqual([])
})

test('reading desk: reuse one highlight in two diagrams, jump directly to the right card from the page', async () => {
  const root = fixtures.make('diag-excerpts-')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧的邮筒里')
  await by('划线').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  await by('笔记').click()
  await by('本书笔记').click()
  for (const kind of ['思维导图', '白板']) {
    await by('插入' + kind).click({ timeout: 2200 })
    await by('从已有划线入图').click({ timeout: 2800 })
    await page.locator('.quote-tray button').filter({ hasText: '旧桥' }).click()
    await expect(by(kind === '白板' ? '定位白板原文' : '定位节点原文')).toBeVisible({ timeout: 2600 })
    if (kind === '思维导图') await page.getByLabel('节点文字').fill('线索一')
    await by('完成' + kind).click()
  }
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  const marker = page.locator('.linked-pin').first()
  await marker.hover()
  // Crossing just below the pin on the way to a lower row must not collapse the menu.
  const box = (await marker.boundingBox())!
  await page.mouse.move(box.x + 6, box.y + box.height + 3)
  const menu = page.locator('.linked-hint').first()
  await expect(menu).toBeVisible({ timeout: 170 })
  await menu.locator('button').filter({ hasText: '线索一' }).click()
  await expect(page.locator('.map-node[aria-pressed=true]')).toHaveText('线索一', { timeout: 2100 })
  await expect(by('定位节点原文')).toContainText('旧桥')
  await by('完成思维导图').click()
  await marker.click()
  await page.mouse.move(10, 10)
  await expect(marker).toHaveAttribute('aria-expanded', 'true', { timeout: 800 })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden({ timeout: 800 })
  await marker.hover()
  await menu.locator('button').filter({ hasText: '白板' }).first().click()
  await expect(by('定位白板原文')).toContainText('旧桥', { timeout: 2700 })
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
  await shot('desk-board-from-note')
  expect(faults).toEqual([])
})

test('reading desk: named exclusions are saved, a shorter reading range hides later thoughts and hits', async () => {
  const root = fixtures.make('desk-rewind-')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await page.locator('.chapter-next').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('精读').click()
  await by('人物簿').click()
  await page.getByLabel('人物、概念或别名').fill('父亲、旧桥')
  const lines = page.locator('.desk-hit')
  await expect.poll(() => lines.count()).toBeGreaterThan(2)
  const total = await lines.count()
  await by('排除本次同名').click()
  await expect(lines).toHaveCount(total - 1)
  await page.getByLabel('我的判断').fill('读了第二节才知道的线索。')
  await by('记入人物簿').click()
  await by('关闭精读').click()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('精读').click()
  await by('人物簿').click()
  await by('打开条目 父亲、旧桥').click()
  await expect(lines).toHaveCount(total - 1, { timeout: 1700 })
  await by('关闭精读').click()
  await page.locator('.page-num').click()
  await page.locator('dialog input[name=n]').fill('1')
  await by('前往').click()
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  await by('精读').click()
  await by('人物簿').click()
  await expect(by('打开条目 父亲、旧桥')).toHaveCount(0)
  await expect(page.getByLabel('我的判断')).toHaveCount(0)
  await expect(lines).toHaveCount(0)
  expect(faults).toEqual([])
})

test('reading desk: resized night inquiry, explanation and desk fit the smallest window and isolate saved dimensions', async () => {
  const root = fixtures.make('desk-compact-')
  await launch(root)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', {
        id: r.id,
        delta:
          '**一般含义**\n试探是一种降低不确定性的做法。提出一个具体请求，观察对方怎样回应，再决定下一步。\n\n**在这段话里**\n寄信人给出了准确的时间和地点，却没有解释原因。收信人可以去桥下核对，也可以先问清信的来历。这里能确定的是见面安排，双方意图仍需要更多原文。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await by('松林').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectText('旧桥北侧的邮筒里')
  await by('自定义问一问').click()
  await expect(by('提交自定义问题')).toBeEnabled()
  await shot('desk-inquiry')
  await by('提交自定义问题').click()
  const win = page.locator('.instant')
  await expect(win).toContainText('试探是')
  const grip = win.locator('.grabber').first()
  const corner = win.locator('[data-edge=se]')
  const drag = async (selector: typeof grip, x: number, y: number) => {
    const box = (await selector.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 10 })
    await page.mouse.up()
  }
  await drag(grip, 730, 180)
  await drag(corner, 1325, 844)
  await shot('desk-answer')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  const fits = () =>
    win.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.left >= 8 &&
        r.top >= 8 &&
        r.bottom <= innerHeight - 8 &&
        r.right <= innerWidth - 8 &&
        [
          ...el.querySelectorAll(':scope>header,:scope>footer,:scope>.inquiry-body,:scope>.instant-text'),
        ].every((a) => a.scrollWidth - a.clientWidth < 3)
      )
    })
  await expect.poll(fits, { timeout: 1600 }).toBe(true)
  await drag(corner, 2, 2)
  await expect.poll(fits, { timeout: 1600 }).toBe(true)
  await expect(win.locator('footer')).toBeInViewport()
  await shot('desk-compact')
  await by('关闭解释').click()
  await by('精读').click()
  await expect.poll(fits, { timeout: 1600 }).toBe(true)
  expect((await win.boundingBox())!.width).toBeGreaterThan(500)
  await by('关闭精读').click()
  await selectText('旧桥')
  await by('自定义问一问').click()
  const handle = (await corner.boundingBox())!
  await drag(corner, handle.x - 312, handle.y - 150)
  await expect.poll(fits, { timeout: 1600 }).toBe(true)
  await expect(by('提交自定义问题')).toBeInViewport()
  expect(faults).toEqual([])
})

test('reading desk: two reference links and the comparison table arrive once in an isolated Obsidian reading page', async () => {
  const root = fixtures.make('obsidian-desk-'),
    base = join(root, 'Obsidian', 'Marginalia')
  const dir = join(base, '书籍')
  for (const d of [dir, join(base, '思维导图'), join(base, 'Canvas')]) mkdirSync(d, { recursive: true })
  const file = join(dir, '潮汐来信.md')
  await launch(root)
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await collectToDesk('旧桥北侧的邮筒里')
  await collectToDesk('父亲离开这座镇子')
  await page.getByLabel('对读总评').fill('时间与等待。')
  await by('写入本书笔记').click()
  await expect(by('已同步至 Obsidian')).toBeVisible()
  await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8').includes('时间与等待。')).toBe(true)
  await by('精读').click()
  await by('对照表').click()
  await page.getByLabel('选文 1 · 场景', { exact: true }).fill('港口与镇子')
  await by('写入本书笔记').click()
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('港口与镇子')
  const result = readFileSync(file, 'utf8')
  expect((result.match(/时间与等待。/g) ?? []).length).toBe(1)
  expect((result.match(/港口与镇子/g) ?? []).length).toBe(1)
  expect((result.match(/yebian:\/\//g) ?? []).length).toBeGreaterThanOrEqual(4)
  await by('预览长笔记').click()
  await expect(page.locator('.journal-preview table')).toContainText('港口与镇子', { timeout: 2400 })
  await expect(page.locator('.journal-preview table button[data-reader]').first()).toBeVisible({
    timeout: 1500,
  })
  await shot('desk-notebook')
  await page.locator('.journal-preview table button[data-reader]').first().click()
  await expect(by('回到刚才')).toBeVisible({ timeout: 2300 })
  expect(faults).toEqual([])
})

test('reading desk: a per-book palette follows the reader and board across relaunch, never spilling onto the shelf', async () => {
  const root = fixtures.make('per-book-colors-')
  await launch(root)
  const shell = () => page.locator('.application')
  const theme = async (value: string) => {
    await expect(shell()).toHaveAttribute('data-theme', value, { timeout: 1800 })
  }
  const only = () => page.getByLabel('单独为本书保存排版')
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await by('跟随系统').click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await theme('auto')
  await expect(shell()).toHaveAttribute('data-night', 'true')
  await expect(shell()).toHaveCSS('color-scheme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(shell()).toHaveCSS('color-scheme', 'light')
  await only().check()
  await by('咖啡').click()
  await expect(by('咖啡')).toHaveAttribute('aria-pressed', 'true')
  await theme('coffee')
  await expect(shell()).toHaveCSS('color-scheme', 'dark')
  await page.keyboard.press('Escape')
  await by('笔记').click()
  await by('本书笔记').click()
  await by('插入白板').click()
  await expect(page.locator('.board-window .excalidraw.theme--dark').first()).toBeVisible({ timeout: 4000 })
  await by('完成白板').click()
  await by('返回书架').click()
  await theme('auto')
  await by('阅读 看见一座城').click()
  await theme('auto')
  await expect(shell()).toHaveCSS('color-scheme', 'light')
  await by('返回书架').click()
  await app.close()
  await launch(root)
  await page.emulateMedia({ colorScheme: 'light' })
  await by('阅读 潮汐来信').click()
  await theme('coffee')
  await by('排版').click()
  await expect(only()).toBeChecked()
  await only().uncheck()
  await theme('auto')
  await expect(shell()).toHaveCSS('color-scheme', 'light')
  expect(faults).toEqual([])
})
