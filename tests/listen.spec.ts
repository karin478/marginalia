import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'
const folders = new FixtureFolders()
let app: ElectronApplication, page: Page
const errors: string[] = []
const button = (name: string) => page.getByRole('button', { name, exact: true })
const engines = () => page.getByLabel('朗读引擎', { exact: true })
const voice = () => page.getByLabel('朗读音色', { exact: true })
const speed = () => page.getByLabel('朗读倍速', { exact: true })
const bar = () => page.getByRole('region', { name: '听书控制' })
async function launch(dir: string) {
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: dir, LANG: 'zh_CN.UTF-8' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await expect(button('导入书籍')).toBeVisible({ timeout: 25000 })
}
async function openSample(dir: string) {
  const path = join(dir, '海边的灯塔.txt')
  writeFileSync(path, '海边的灯塔亮了起来。\n又一艘小船靠岸了。\n\n第二章 归航\n风停了，海面恢复了平静。')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as any
  }, path)
  await button('导入书籍').click()
  await button('阅读 海边的灯塔').click()
  await expect(page.locator('.prose')).toContainText('灯塔亮了')
}
async function shot(name: string) {
  mkdirSync('artifacts', { recursive: true })
  await page.screenshot({ scale: 'css', path: resolve('artifacts/' + name + '.png') })
}
async function started() {
  await expect
    .poll(
      async () =>
        page
          .locator('audio')
          .evaluateAll((els) =>
            els.some((el) => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).currentTime > 0.03),
          ),
      { timeout: 90000 },
    )
    .toBe(true)
}
test.afterEach(async () => {
  if (app) await app.close().catch(() => {})
  folders.clean()
  expect(errors.splice(0)).toEqual([])
})
test('listening options are opt-in and Edge cannot speak on engine selection, cancellation or reopening', async () => {
  const root = folders.make('listen-book-')
  await launch(root)
  await button('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await button('听书').click()
  await expect(engines()).toHaveValue('qwen06')
  await expect(engines().locator('option')).toHaveCount(4)
  await expect(voice()).toHaveValue('Serena')
  await engines().selectOption('qwen17')
  await voice().selectOption('Uncle_Fu')
  await speed().selectOption('1.25')
  await engines().selectOption('kokoro')
  await expect(voice()).toHaveValue('zf_xiaoxiao')
  await shot('listening')
  await engines().selectOption('edge')
  await expect(voice()).toHaveValue('zh-CN-XiaoxiaoNeural')
  await expect(bar()).toContainText('微软')
  expect(existsSync(join(root, 'Speech'))).toBe(false)
  await button('播放朗读').click()
  const confirm = page.getByRole('dialog', { name: '使用 Edge TTS' })
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('下一段')
  await shot('listen-consent')
  await button('取消').click()
  await expect(confirm).toHaveCount(0)
  await expect(button('播放朗读')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 615))
  await expect.poll(() => bar().evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(2)
  expect((await bar().boundingBox())!.height).toBeLessThan(84)
  expect((await speed().boundingBox())!.width).toBeGreaterThanOrEqual(62)
  await shot('listen-compact')
  await button('声音').click({ timeout: 1300 })
  await expect(engines()).toBeInViewport()
  await expect(voice()).toBeInViewport()
  await shot('listen-controls')
  await button('声音').click()
  await button('关闭听书').click()
  await expect(bar()).toHaveCount(0)
  await button('听书').click()
  await expect(engines()).toHaveValue('edge')
  await expect(speed()).toHaveValue('1.25')
  await button('播放朗读').click()
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await button('返回书架').click()
  await button('阅读 看见一座城').click()
  await button('听书').click()
  // A new book inherits the voice and rate only. Edge consent remains scoped to the book.
  await expect(engines()).toHaveValue('edge')
  await expect(voice()).toHaveValue('zh-CN-XiaoxiaoNeural')
  await expect(speed()).toHaveValue('1.25')
  await button('播放朗读').click()
  await expect(confirm).toBeVisible()
  await button('取消').click()
})
test('live four-engine playback, highlight, seek, cache, chapter handoff and exit', async () => {
  test.skip(process.env.READER_SPEECH_LIVE !== 'edge')
  test.setTimeout(300_000)
  const dir = folders.make('listen-audio-')
  await launch(dir)
  await openSample(dir)
  await button('听书').click()
  for (const id of ['qwen06', 'qwen17', 'kokoro', 'edge']) {
    await engines().selectOption(id)
    await button('从本页听').click()
    if (id === 'edge') await button('同意并播放').click()
    await started()
    await expect.poll(() => page.evaluate(() => CSS.highlights.has('speech'))).toBe(true)
    await button('暂停朗读').click()
    await expect(button('播放朗读')).toBeVisible()
    await expect(page.locator('audio')).toHaveJSProperty('paused', true)
    await speed().selectOption('1.25')
    await button('播放朗读').click()
    await started()
    await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 1.25)
    await button('暂停朗读').click()
    await expect(bar()).toContainText('海边的灯塔')
  }
  await button('关闭听书').click()
  await button('听书').click()
  await expect(engines()).toHaveValue('edge')
  await button('播放朗读').click()
  await started()
  await expect(bar()).toContainText('缓存')
  await button('暂停朗读').click()
  await engines().selectOption('kokoro')
  await button('播放朗读').click()
  await started()
  await shot('listen-playing')
  await expect(page.locator('.prose')).toContainText('风停了', { timeout: 60000 })
  await expect(bar()).toContainText('本书已播完', { timeout: 30000 })
  await button('返回书架').click()
  await expect(page.locator('audio')).toHaveCount(0)
})
test('start on selected text or a clicked line in an EPUB and review the exact Edge excerpt before sending', async () => {
  const dir = folders.make('listen-epub-')
  await launch(dir)
  await button('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await button('听书').click()
  await engines().selectOption('edge')
  await button('关闭听书').click()
  await page
    .locator('.prose')
    .first()
    .evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const start = node.textContent!.indexOf('旧桥')
        if (start === -1) continue
        const range = new Range()
        range.setStart(node, start)
        range.setEnd(node, start + 2)
        getSelection()!.removeAllRanges()
        getSelection()!.addRange(range)
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        return
      }
      throw new Error('fixture missing')
    })
  await button('选文更多操作').click()
  await button('从这里听').click()
  await expect(page.getByRole('dialog').locator('blockquote')).toContainText('旧桥')
  await button('取消').click()
  await page.getByText('信里只有一句话。', { exact: true }).click({ position: { x: 23, y: 12 } })
  await expect(page.getByRole('dialog').locator('blockquote')).toContainText('信里只有一句话')
  await button('取消').click()
  await button('听书选项').click()
  await expect(button('预生成本节')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await engines().selectOption('qwen06')
  await button('听书选项').click()
  await expect(button('预生成本节')).toBeVisible()
  await page.keyboard.press('Escape')
  await button('关闭听书').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('speech'))).toBe(false)
})
test('PDF speaks text only, identifies an unreadable page, then reuses local OCR without uploading an image', async () => {
  const dir = folders.make('listen-pdf-')
  execFileSync('swift', ['tests/makePDF.swift', dir], { timeout: 45000 })
  await launch(dir)
  await app.evaluate(
    ({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any
    },
    join(dir, 'Harbor.pdf'),
  )
  await button('导入书籍').click()
  await button('阅读 Harbor').click()
  await expect(page.locator('.textLayer').first()).toContainText('Northern')
  await button('听书').click()
  await engines().selectOption('edge')
  await button('从本页听').click()
  await expect(page.getByRole('dialog').locator('blockquote')).toContainText('Northern')
  await button('取消').click()
  await button('下一页').click()
  await expect(button('识别本页文字')).toBeVisible()
  await button('从本页听').click()
  await expect(bar()).toContainText(/第 2 页.*识别/)
  const prompt = page.locator('.scan-tip')
  await expect(prompt).toBeVisible()
  expect(
    await prompt.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <= document.querySelector('.listen')!.getBoundingClientRect().top,
    ),
  ).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button('识别本页文字').click()
  await expect(page.locator('.prose')).toContainText('Lighthouse', { timeout: 20000 })
  await button('从本页听').click()
  await expect(page.getByRole('dialog').locator('blockquote')).toContainText('Lighthouse')
  await button('取消').click()
})
test('live local chapter preparation, precise seek and relaunch, navigation, offline cache deletion', async () => {
  test.skip(!process.env.READER_SPEECH_LIVE)
  test.setTimeout(240_000)
  const dir = folders.make('listen-restart-')
  await launch(dir)
  await openSample(dir)
  await button('听书').click()
  await engines().selectOption('kokoro')
  await voice().selectOption('zm_yunxi')
  await button('听书选项').click()
  await shot('listen-options')
  await button('预生成本节').click()
  await expect(button('停止准备')).toBeVisible()
  await shot('listen-generate')
  await expect(bar()).toContainText('本节已准备好，共 2 段', { timeout: 100000 })
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  await button('播放朗读').click()
  await started()
  await button('暂停朗读').click()
  await expect(bar()).toContainText('缓存')
  await button('下一段').click()
  await started()
  await expect(bar()).toContainText('小船靠岸')
  await button('暂停朗读').click()
  await expect(bar()).toContainText('缓存')
  await button('上一段').click()
  await started()
  await button('暂停朗读').click()
  const range = page.getByRole('slider', { name: '本段进度' })
  await range.evaluate((e) => {
    const slider = e as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0.8')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect
    .poll(() => page.locator('audio').evaluate((el) => (el as HTMLAudioElement).currentTime))
    .toBeCloseTo(0.8, 1)
  await speed().selectOption('0.9')
  await button('返回书架').click()
  await app.close()
  await launch(dir)
  await button('阅读 海边的灯塔').click()
  await button('听书').click()
  await expect(engines()).toHaveValue('kokoro')
  await expect(voice()).toHaveValue('zm_yunxi')
  await expect(speed()).toHaveValue('0.9')
  await expect(bar()).toContainText('继续上次')
  await button('播放朗读').click()
  await started()
  await expect(bar()).toContainText('缓存')
  await button('暂停朗读').click()
  expect(
    await page.locator('audio').evaluate((el) => (el as HTMLAudioElement).currentTime),
  ).toBeGreaterThanOrEqual(0.75)
  await button('听书选项').click()
  await button('清除本书缓存').click()
  await shot('listen-cache')
  await button('清除音频').click()
  await expect(bar()).toContainText('本书听书缓存已清除')
  await expect(page.locator('audio')).not.toHaveAttribute('src', /.+/)
  await expect(page.locator('.prose')).toContainText('海边的灯塔')
  await button('关闭听书').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('speech'))).toBe(false)
})
test('a slow first load shows that the engine is working and can be cancelled without stale audio', async () => {
  const dir = folders.make('listen-slow-')
  await launch(dir)
  await openSample(dir)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('speech')
    ipcMain.handle('speech', () => new Promise((res) => setTimeout(() => res(null), 3500)))
  })
  await button('听书').click()
  await button('播放朗读').click()
  await expect(button('停止准备')).toBeVisible()
  await expect(bar()).toContainText(/已等待 .+ 秒/)
  await button('停止准备').click()
  await expect(bar()).toContainText('已停止准备')
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  await button('关闭听书').click()
})

test('widest reading column fills the live book pane, keeps the old maximum and adapts after resizing', async () => {
  const dir = folders.make('reading-wide-')
  await launch(dir)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1670, 840))
  await page.evaluate(() => window.reader.setting('prefs', { width: 1100 }))
  await page.reload()
  await button('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await button('收起侧栏').click()
  const dimensions = () =>
    page.locator('.sheet').evaluate((sheet) => {
      const page = sheet.closest('.paper')!.getBoundingClientRect()
      const text = sheet.getBoundingClientRect()
      return {
        available: page.width,
        text: text.width,
        ratio: text.width / page.width,
        margin: Math.max(text.left - page.left, page.right - text.right),
      }
    })
  await expect.poll(async () => (await dimensions()).available).toBeGreaterThan(1250)
  console.log('wide measurements', await dimensions())
  await shot('wide-prose')
  await expect.poll(async () => (await dimensions()).margin, { timeout: 3000 }).toBeLessThanOrEqual(32)
  await button('排版').click()
  const width = page.getByRole('slider', { name: '版心' })
  await expect(width).toHaveValue('100')
  await width.press('ArrowLeft')
  await expect(width).toHaveValue('99')
  await width.press('Home')
  expect((await dimensions()).ratio).toBeLessThan(0.6)
  await button('全宽').click()
  await expect(width).toHaveValue('100')
  await button('翻页').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.turning')).toBeVisible()
  await expect.poll(async () => (await dimensions()).margin).toBeLessThanOrEqual(32)
  await button('打开对谈').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 680))
  await expect.poll(async () => (await dimensions()).margin).toBeLessThanOrEqual(24)
  await button('返回书架').click()
  await button('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await button('排版').click()
  await expect(width).toHaveValue('100')
})

const crossing = '海边的灯塔亮了起来。又一艘小船靠岸了。风停了，海面恢复了平静。'
async function openCrossing() {
  const dir = folders.make('listen-columns-')
  await launch(dir)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 580))
  await page.evaluate(() =>
    window.reader.setting('prefs', {
      flow: 'page',
      width: 420,
      size: 48,
      leading: 2.4,
      gap: 0,
      indent: false,
    }),
  )
  await page.reload()
  await expect(button('导入书籍')).toBeVisible()
  const path = join(dir, '跨页试读.txt')
  writeFileSync(path, crossing)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as any
  }, path)
  await button('导入书籍').click()
  await button('阅读 跨页试读').click()
  await expect(page.locator('.prose')).toContainText(crossing)
  await button('听书').click()
  await button('声音').click()
  await expect(engines()).toBeVisible()
  const sheet = page.locator('.turning .sheet')
  await expect(page.locator('.column-count')).toBeVisible()
  const boundary = await sheet.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      if (!node.textContent?.includes(text)) continue
      const r = document.createRange()
      for (let i = 0; i < text.length; i++) {
        r.setStart(node, i)
        r.setEnd(node, i + 1)
        if (r.getBoundingClientRect().left > el.getBoundingClientRect().right) return i
      }
    }
    return -1
  }, crossing)
  console.log('first character on second page', boundary, crossing[boundary])
  expect(boundary).toBeGreaterThan(0)
  expect(boundary).toBeLessThan(crossing.length - 2)
  return { boundary, dir }
}
const column = () =>
  page
    .locator('.turning .sheet')
    .evaluate((el) => 1 + Math.round(el.scrollLeft / (el.getBoundingClientRect().width + 48)))
const clock = () => page.locator('audio').evaluate((el) => (el as HTMLAudioElement).currentTime)
async function seekTo(seconds: number) {
  await page.getByRole('slider', { name: '本段进度' }).evaluate((el, seconds) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(seconds))
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, seconds)
}
test('follows the playing word across a page boundary inside one clip and seeks back without restarting', async () => {
  const { boundary } = await openCrossing()
  const mp3 = readFileSync('tools/tts/voices/qwen06-Serena.mp3').toString('base64')
  await app.evaluate(
    ({ ipcMain }, { mp3, boundary, text }) => {
      ipcMain.removeHandler('speech')
      const marks = Array.from(text, (_, offset) => ({
        offset,
        ms: offset < boundary ? Math.floor((1800 * offset) / boundary) : 2000 + (offset - boundary) * 200,
      }))
      ipcMain.handle('speech', () => ({ cached: true, audio: Buffer.from(mp3, 'base64'), marks }))
    },
    { mp3, boundary, text: crossing },
  )
  await button('从本页听').click()
  await started()
  const source = await page.locator('audio').getAttribute('src')
  expect(await column()).toBe(1)
  await expect.poll(clock, { intervals: [50] }).toBeGreaterThan(2.1)
  await expect.poll(column, { timeout: 750 }).toBe(2)
  await button('暂停朗读').click()
  await shot('listening-page-turn')
  await expect(page.locator('audio')).toHaveAttribute('src', source!)
  expect(await page.evaluate(() => CSS.highlights.has('speech'))).toBe(true)
  await seekTo(1.95)
  await expect.poll(column).toBe(1)
  await seekTo(2.05)
  await expect.poll(column).toBe(2)
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  await speed().selectOption('4')
  await expect(page.locator('audio')).toHaveJSProperty('playbackRate', 4)
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  await speed().selectOption('1')
  await button('从本页听').click()
  await started()
  expect(await clock()).toBeGreaterThanOrEqual(2)
  expect(await column()).toBe(2)
  await button('暂停朗读').click()
  await seekTo(0.1)
  await expect.poll(column).toBe(1)
  await seekTo(1.55)
  await expect.poll(column).toBe(1)
  await button('排版').click()
  const width = page.getByRole('slider', { name: '版心' })
  await width.evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '63')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(width).toHaveValue('63')
  await expect.poll(column, { timeout: 1500 }).toBe(2)
  await seekTo(4.45)
  await expect.poll(column).toBeGreaterThan(2)
  await button('全宽').click()
  await expect.poll(column).toBe(2)
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
})

test('live cross-page audio flips at the aligned word, including after speed changes and on cache replay', async () => {
  test.skip(!process.env.READER_SPEECH_LIVE)
  test.setTimeout(320_000)
  const { dir, boundary } = await openCrossing()
  for (const engine of [
    'qwen06',
    'qwen17',
    'kokoro',
    ...(process.env.READER_SPEECH_LIVE === 'edge' ? ['edge'] : []),
  ]) {
    await engines().selectOption(engine)
    if ((await column()) === 2) await button('上一页').click()
    await expect.poll(column).toBe(1)
    await button('从本页听').click()
    if (engine === 'edge') await button('同意并播放').click()
    await started()
    await button('暂停朗读').click()
    const db = new DatabaseSync(join(dir, 'Speech/clips.sqlite'), { readOnly: true })
    const row = db
      .prepare('SELECT marks FROM word_times JOIN clips USING(k) ORDER BY clips.rowid DESC LIMIT 1')
      .get()
    db.close()
    const marks = JSON.parse(String(row?.marks)) as { offset: number; ms: number }[]
    const at = marks.find((m) => m.offset >= boundary)!.ms / 1000
    expect(at).toBeGreaterThan(0.75)
    const source = await page.locator('audio').getAttribute('src')
    await seekTo(at - 0.65)
    await expect.poll(column).toBe(1)
    await speed().selectOption('1.5')
    await page.evaluate(() => {
      const audio = document.querySelector('audio')!
      const sheet = document.querySelector('.turning .sheet')!
      const record = () => {
        ;(window as any).turnedAt = audio.currentTime
      }
      ;(window as any).turnedAt = undefined
      sheet.addEventListener('scroll', record, { once: true })
    })
    await button('播放朗读').click()
    await expect.poll(column, { intervals: [25], timeout: 2500 }).toBe(2)
    await button('暂停朗读').click()
    const turned = await page.evaluate(() => (window as any).turnedAt as number)
    console.log(engine, 'boundary', boundary, 'word', at, 'turned', turned)
    expect(turned).toBeGreaterThanOrEqual(at - 0.01)
    expect(turned).toBeLessThan(at + 0.28)
    await expect(page.locator('audio')).toHaveAttribute('src', source!)
    if (engine === 'qwen06') await shot('listen-aligned')
    await seekTo(at - 0.15)
    await expect.poll(column).toBe(1)
    await seekTo(at + 0.1)
    await expect.poll(column).toBe(2)
    await button('从本页听').click()
    await started()
    await button('暂停朗读').click()
    await expect(bar()).toContainText('缓存')
    expect(await column()).toBe(2)
    expect(await clock()).toBeGreaterThanOrEqual(at - 0.002)
  }
})

test('Edge directory searches all regions, remembers only opt-in books and plays through voice changes', async () => {
  const root = folders.make('voices-')
  await launch(root)
  await openSample(root)
  await app.evaluate(({ ipcMain }, mp3) => {
    ;(globalThis as any).spoken = []
    ipcMain.removeHandler('speech')
    ipcMain.handle('speech', (_, req) => {
      ;(globalThis as any).spoken.push(req)
      if (!req.online) return null
      return { audio: Buffer.from(mp3, 'base64'), cached: false }
    })
  }, readFileSync('tools/tts/voices/qwen06-Serena.mp3').toString('base64'))
  const requests = () => app.evaluate(() => (globalThis as any).spoken)
  await button('听书').click()
  await engines().selectOption('edge')
  await button('浏览 Edge 音色').click({ timeout: 1800 })
  await expect(page.locator('.voice-row')).toHaveCount(14)
  expect((await page.locator('.voice-find').boundingBox())!.height).toBeGreaterThanOrEqual(34)
  await shot('voice-directory')
  await page.getByPlaceholder('搜索音色、地区或性别').fill('台湾')
  await expect(button('选用 云哲')).toContainText('偶有无声', { timeout: 1400 })
  const search = page.locator('.voice-find input')
  await expect(search).toHaveCSS('box-shadow', 'none', { timeout: 850 })
  expect((await search.boundingBox())!.width).toBeGreaterThan(
    (await page.locator('.voice-find').boundingBox())!.width - 52,
  )
  await shot('voice-regional')
  await page.getByPlaceholder('搜索音色、地区或性别').fill('粤语')
  await expect(page.locator('.voice-row')).toHaveCount(3)
  expect(await requests()).toHaveLength(0)
  await button('在线听样句 晓佳').click()
  await expect.poll(requests).toHaveLength(1)
  expect((await requests())[0].text).toBe('海邊的燈塔亮了起來，又一艘小船靠岸了。')
  expect((await requests())[0].preview).toBe(true)
  await button('选用 晓曼').click()
  await expect(voice()).toHaveValue('zh-HK-HiuMaanNeural')
  await button('播放朗读').click()
  await page.getByLabel('记住本书的 Edge 授权').check()
  await button('同意并播放').click()
  await started()
  await voice().selectOption('zh-CN-YunyangNeural')
  await started()
  await expect(button('暂停朗读')).toBeVisible()
  await expect
    .poll(async () => (await requests()).some((r: any) => r.voice === 'zh-CN-YunyangNeural' && r.online))
    .toBe(true)
  await button('关闭听书').click()
  await button('听书').click()
  await button('播放朗读').click()
  await started()
  await button('暂停朗读').click()
  await button('听书选项').click()
  await button('撤销本书的 Edge 授权').click()
  await button('关闭听书').click()
  await button('听书').click()
  await button('播放朗读').click()
  await expect(page.getByRole('dialog', { name: '使用 Edge TTS' })).toBeVisible()
  await button('取消').click()
})
test('measure real Edge transition at playback in the muted reader, then switch during an utterance', async () => {
  test.skip(process.env.READER_SPEECH_LIVE !== 'edge')
  test.setTimeout(110000)
  const dir = folders.make('edge-gaps-')
  await launch(dir)
  await openSample(dir)
  await button('听书').click()
  await engines().selectOption('edge')
  await page.locator('audio').evaluate((el) => {
    const player = el as HTMLAudioElement
    const events: any[] = ((window as any).seams = [])
    for (const name of ['playing', 'pause', 'loadstart', 'ended', 'emptied'])
      player.addEventListener(name, () => {
        events.push({ name, at: performance.now(), media: player.currentTime, duration: player.duration })
      })
  })
  await button('播放朗读').click()
  await button('同意并播放').click()
  await started()
  await expect(bar()).toContainText('靠岸', { timeout: 35000 })
  await started()
  const events = await page.evaluate(
    () => (window as any).seams as { name: string; at: number; media: number; duration: number }[],
  )
  const played = events.filter((e) => e.name === 'playing')
  const reset = events.findIndex((e, i) => e.name === 'emptied' && i > events.indexOf(played[0]))
  const after = events.find((e, i) => i > reset && e.name === 'playing')
  expect(reset).toBeGreaterThan(0)
  expect(after).toBeTruthy()
  const gap = Math.round(after!.at - events[reset].at)
  console.log('Edge audio load gap (ms)', gap, 'timeline', JSON.stringify(events))
  expect(gap).toBeLessThan(1200)
  await voice().selectOption('zh-CN-YunxiNeural')
  await started()
  await expect(button('暂停朗读')).toBeVisible()
  await expect(voice()).toHaveValue('zh-CN-YunxiNeural')
  await button('暂停朗读').click()
})
