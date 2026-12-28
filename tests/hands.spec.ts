import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sourceText, pasteNote, assertNote } from './note-actions'
import { FixtureFolders } from './fixture-folders'
const fixtures = new FixtureFolders()
let app: ElectronApplication
let page: Page
let root: string
const faults: string[] = []
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
const shot = async (name: string) => {
  mkdirSync('artifacts', { recursive: true })
  await page.screenshot({ scale: 'css', path: resolve('artifacts/' + name + '.png') })
}
const note = () => page.getByRole('textbox', { name: '本书长笔记' })
async function launch() {
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, LANG: 'zh_CN.UTF-8' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => faults.push(e.message))
  await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
}
async function openNotebook() {
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await by('本书笔记').click()
  await expect(note()).toBeVisible()
}
test.beforeEach(async () => {
  root = fixtures.make('hands-')
  await launch()
})
test.afterEach(async () => {
  if (app) await app.close().catch(() => {})
  fixtures.clean()
  expect(faults.splice(0)).toEqual([])
})
async function selectBridge() {
  await page.locator('.prose').evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      const start = text.textContent!.indexOf('旧桥')
      if (start < 0) continue
      const r = document.createRange()
      r.setStart(text, start)
      r.setEnd(text, start + 2)
      const selection = getSelection()!
      selection.removeAllRanges()
      selection.addRange(r)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return
    }
    throw Error('missing sample phrase')
  })
}
test('hands: question type size is independent and responds to real keys and native menu commands', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      e.sender.send('reply', {
        id: r.id,
        delta: '**一般含义**\n\n桥连接两岸。\n\n**在这段话里**\n\n一封没有邮票的信，等着某个人亲自来看。[1]',
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectBridge()
  await by('问一问').click()
  const response = page.locator('.instant .answer p').first()
  await expect(response).toBeVisible()
  const text = page.locator('.prose p').first()
  const bodySize = await text.evaluate((n) => getComputedStyle(n).fontSize)
  const size = () => response.evaluate((n) => parseFloat(getComputedStyle(n).fontSize))
  const initial = await size()
  await by('放大问答字号').click({ timeout: 1600 })
  await expect.poll(size).toBe(initial + 1)
  await page.keyboard.press('Meta+Equal')
  await expect.poll(size, { timeout: 1600 }).toBe(initial + 2)
  await page.keyboard.press('Meta+Shift+Equal')
  await expect.poll(size, { timeout: 1600 }).toBe(initial + 3)
  await page.keyboard.press('Meta+Minus')
  await expect.poll(size, { timeout: 1600 }).toBe(initial + 2)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('command', 'plus'),
  )
  await expect.poll(size, { timeout: 1600 }).toBe(initial + 3)
  await expect(text).toHaveCSS('font-size', bodySize)
  await shot('floating-font')
  await by('关闭解释').click()
  await selectBridge()
  await by('自定义问一问').click()
  const field = page.locator('.inquiry textarea').first()
  await expect(field).toHaveCSS('font-size', initial + 3 + 'px')
  await field.press('Meta+Equal')
  await expect(field).toHaveCSS('font-size', initial + 4 + 'px')
  await by('关闭自定义查询').click()
  await app.close()
  await launch()
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectBridge()
  await by('自定义问一问').click()
  await expect(fieldFor(page)).toHaveCSS('font-size', initial + 4 + 'px')
  await by('重置问答字号').click()
  await expect(fieldFor(page)).toHaveCSS('font-size', initial + 'px')
  await by('关闭自定义查询').click()
  await page.keyboard.press('Meta+Equal')
  await expect(page.locator('.prose p').first()).not.toHaveCSS('font-size', bodySize)
})
function fieldFor(p: Page) {
  return p.locator('.inquiry textarea').first()
}
test('hands: last voice and fine rate follow me across engines, books and relaunch without sharing consent', async () => {
  const engine = () => page.getByLabel('朗读引擎', { exact: true })
  const speaker = () => page.getByLabel('朗读音色', { exact: true })
  const speed = () => page.getByLabel('朗读倍速', { exact: true })
  await by('阅读 潮汐来信').click()
  await by('听书').click()
  await engine().selectOption('kokoro')
  await speaker().selectOption('zm_yunxi')
  await speed().selectOption('4', { timeout: 1400 })
  await by('听书选项').click()
  const slider = page.getByLabel('精调朗读倍速')
  await expect(slider).toHaveAttribute('step', '0.05')
  await slider.press('ArrowLeft')
  await expect(speed()).toHaveValue('3.95')
  const readable = await page.locator('.rate-stops button').evaluateAll((buttons) =>
    buttons.every((b) => {
      const range = document.createRange()
      range.selectNodeContents(b)
      const label = range.getBoundingClientRect(),
        box = b.getBoundingClientRect()
      return label.left >= box.left + 2 && label.right <= box.right - 2
    }),
  )
  expect(readable).toBe(true)
  await shot('listen-fine')
  await page.keyboard.press('Escape')
  await engine().selectOption('edge')
  await speaker().selectOption('zh-HK-HiuMaanNeural')
  await engine().selectOption('kokoro')
  await expect(speaker()).toHaveValue('zm_yunxi')
  await engine().selectOption('edge')
  await expect(speaker()).toHaveValue('zh-HK-HiuMaanNeural')
  await by('返回书架').click()
  await by('阅读 看见一座城').click()
  await by('听书').click()
  await expect(engine()).toHaveValue('edge')
  await expect(speaker()).toHaveValue('zh-HK-HiuMaanNeural')
  await expect(speed()).toHaveValue('3.95')
  await by('播放朗读').click()
  await expect(page.getByRole('dialog', { name: '使用 Edge TTS' })).toBeVisible()
  await by('取消').click()
  await engine().selectOption('kokoro')
  await speed().selectOption('2.5')
  await app.close()
  await launch()
  await by('阅读 潮汐来信').click()
  await by('听书').click()
  await expect(engine()).toHaveValue('kokoro')
  await expect(speaker()).toHaveValue('zm_yunxi')
  await expect(speed()).toHaveValue('2.5')
  await engine().selectOption('edge')
  await expect(speaker()).toHaveValue('zh-HK-HiuMaanNeural')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('hands: book note is live Markdown and keeps its raw text, composition, undo and diagrams', async () => {
  await openNotebook()
  const pad = note()
  await expect(pad).toHaveAttribute('contenteditable', 'true', { timeout: 1400 })
  await pad.click()
  const sample =
    '# 桥上的来信\n\n从 **旧桥** 到渡口，找一封信。\n\n- [ ] 核对信封\n- 时间线\n\n> 谁留下了那封信？\n\n```mermaid\nflowchart LR\n信封 --> 旧桥\n```\n\n最后一行'
  await page.keyboard.insertText(sample)
  const line = page.locator('.cm-line').filter({ hasText: '到渡口' }).first()
  await expect(line).toHaveText('从 旧桥 到渡口，找一封信。')
  await expect(pad).toContainText('桥上的来信')
  await expect(pad).not.toContainText('# 桥上的来信')
  await expect(pad.locator('.book-diagram img').first()).toBeVisible({ timeout: 8000 })
  await line.click()
  await expect(line).toContainText('**旧桥**')
  await expect(pad).not.toContainText('# 桥上的来信')
  await page.keyboard.press('End')
  await page.keyboard.insertText('线索')
  await page.keyboard.press('Meta+z')
  await expect(line).not.toContainText('线索')
  await page.keyboard.press('End')
  await page.keyboard.insertText('第二封。')
  await page.locator('.cm-line').filter({ hasText: '桥上的来信' }).first().click()
  await expect(line).toHaveText('从 旧桥 到渡口，找一封信。第二封。')
  await expect(pad).toContainText('# 桥上的来信')
  await shot('journal-live')
  await page.locator('.journal footer').click()
  await expect(pad).not.toContainText('# 桥上的来信')
  await by('切换到 Markdown 源码').click()
  const raw = sample.replace('找一封信。', '找一封信。第二封。')
  await assertNote(note(), raw)
  await by('切换到实时预览').click()
  await by('返回书架').click()
  await openNotebook()
  await expect(note()).toHaveAttribute('contenteditable', 'true')
  await by('切换到 Markdown 源码').click()
  await assertNote(note(), raw)
})
test('hands: rename a whiteboard or map in the notebook without opening it, including Escape and changes after restart', async () => {
  await openNotebook()
  await by('插入白板').click()
  const board = page.getByRole('region', { name: '本书白板' })
  await expect(board.locator('canvas').first()).toBeVisible({ timeout: 12000 })
  await expect(by('重命名白板').locator('svg')).toBeVisible({ timeout: 1600 })
  await by('完成白板').click()
  await by('重命名附件 白板 1').click({ timeout: 1600 })
  const name = page.getByLabel('附件名称', { exact: true })
  await name.fill('先不换')
  await name.press('Escape')
  await expect(by('打开白板 1')).toBeVisible()
  await by('重命名附件 白板 1').click()
  await name.fill('旧桥的证据')
  await name.press('Enter')
  await expect(by('打开旧桥的证据')).toBeVisible()
  await shot('board-rename')
  await by('插入思维导图').click()
  await by('重命名思维导图').click()
  const mapname = page.getByLabel('思维导图名称', { exact: true })
  await mapname.fill('信与桥')
  await mapname.press('Enter')
  await expect(page.locator('.map-root')).toHaveText('信与桥')
  await by('完成思维导图').click()
  await by('重命名附件 信与桥').click()
  await name.fill('信件关系')
  await name.press('Enter')
  await expect(by('打开信件关系')).toBeVisible()
  await app.close()
  await launch()
  await openNotebook()
  await expect(note().locator('button[data-kind=board]')).toHaveText('旧桥的证据')
  await expect(note().locator('button[data-kind=map]')).toHaveText('信件关系')
  await shot('renamed-items')
  await by('切换到 Markdown 源码').click()
  await assertNote(note(), /\.excalidraw\|旧桥的证据\]\]/)
  await assertNote(note(), /\|信件关系\]\]/)
  await by('打开信件关系').click()
  await expect(page.locator('.map-root')).toHaveText('信件关系')
  await by('完成思维导图').click()
  await by('打开旧桥的证据').click()
  await expect(by('重命名白板')).toHaveText('旧桥的证据')
})
test('hands: free pan even if the whole map fits, mouse anchored zoom, center, move a subtree and undo', async () => {
  await openNotebook()
  await by('插入思维导图').click()
  const area = page.locator('.map-view')
  const rootNode = page.locator('.map-root')
  await expect(rootNode).toBeVisible()
  const viewport = (await area.boundingBox())!
  const center = async () => {
    const r = (await rootNode.boundingBox())!
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }
  const pan = async (button: 'left' | 'middle', x: number, y: number, dx: number, dy: number) => {
    const p = await center()
    await page.mouse.move(x, y)
    await page.mouse.down({ button })
    await page.mouse.move(x + dx, y + dy, { steps: 8 })
    await page.mouse.up({ button })
    await expect.poll(async () => Math.abs((await center()).x - p.x - dx), { timeout: 1200 }).toBeLessThan(2)
    expect(Math.abs((await center()).y - p.y - dy)).toBeLessThan(2)
  }
  await pan('left', viewport.x + 36, viewport.y + 30, 73, 53)
  const p = await center()
  await pan('middle', p.x, p.y, -100, 56)
  const q = await center()
  await rootNode.dispatchEvent('wheel', { clientX: q.x, clientY: q.y, deltaY: -90, ctrlKey: true })
  await expect.poll(async () => (await rootNode.boundingBox())!.width).toBeGreaterThan(140)
  expect(Math.abs((await center()).x - q.x)).toBeLessThan(2)
  expect(Math.abs((await center()).y - q.y)).toBeLessThan(2)
  await by('导图适应窗口').click()
  await expect
    .poll(async () => Math.abs((await center()).x - viewport.x - viewport.width / 2))
    .toBeLessThan(4)
  await by('添加子节点').click()
  const input = page.getByLabel('节点文字')
  await input.fill('渡口')
  await input.press('Enter')
  await input.fill('邮筒')
  const first = page.locator('.map-node').filter({ hasText: '渡口' })
  const second = page.locator('.map-node').filter({ hasText: '邮筒' })
  await by('导图适应窗口').click()
  await second.dragTo(first)
  await expect
    .poll(async () => (await second.boundingBox())!.x - (await first.boundingBox())!.x, { timeout: 1700 })
    .toBeGreaterThan(35)
  await by('撤销导图修改').click()
  await expect
    .poll(async () => Math.abs((await second.boundingBox())!.x - (await first.boundingBox())!.x))
    .toBeLessThan(2)
  await by('重做导图修改').click()
  await by('导图适应窗口').click()
  await shot('map-pan')
})

test('hands: move a node freely, reopen in place, reset layout, navigate and fold with keys', async () => {
  await openNotebook()
  await by('插入思维导图').click()
  const area = page.locator('.map-view')
  const rootNode = page.locator('.map-root')
  const node = page.locator('.map-node').filter({ hasText: '航标' })
  const field = page.getByLabel('节点文字')
  await by('添加子节点').click()
  await field.fill('航标')
  await by('导图适应窗口').click()
  const viewport = (await area.boundingBox())!
  const before = (await node.boundingBox())!
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
  await page.mouse.down()
  await page.mouse.move(before.x + before.width / 2 - 32, before.y + before.height / 2 + 68, { steps: 10 })
  await page.mouse.up()
  await expect
    .poll(async () => (await node.boundingBox())!.y - before.y, { timeout: 1600 })
    .toBeCloseTo(68, 0)
  await page.mouse.move(viewport.x + 36, viewport.y + 30)
  await page.mouse.wheel(-30, 20)
  await expect
    .poll(async () => (await node.boundingBox())!.x - before.x, { timeout: 1800 })
    .toBeCloseTo(-2, 0)
  const snapshot = (await node.boundingBox())!
  await by('完成思维导图').click()
  await by('打开思维导图 1').click()
  await expect.poll(async () => (await node.boundingBox())!.x, { timeout: 1600 }).toBeCloseTo(snapshot.x, 0)
  await expect.poll(async () => (await node.boundingBox())!.y, { timeout: 1600 }).toBeCloseTo(snapshot.y, 0)
  await page.getByLabel('导图布局', { exact: true }).selectOption('left')
  await by('导图适应窗口').click()
  expect((await node.boundingBox())!.x).toBeLessThan((await rootNode.boundingBox())!.x)
  await rootNode.click()
  await page.keyboard.press('ArrowLeft')
  await expect(node).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Tab')
  await field.fill('瞭望台')
  await expect(page.locator('.map-node')).toHaveCount(3)
  await by('导图适应窗口').click()
  await node.click()
  await page.keyboard.press('Space')
  await expect(page.locator('.map-node')).toHaveCount(2)
  await page.keyboard.press('Space')
  await expect(page.locator('.map-node')).toHaveCount(3)
  await by('定位选中节点').click()
  const center = (await node.boundingBox())!
  expect(Math.abs(center.x + center.width / 2 - viewport.x - viewport.width / 2)).toBeLessThan(3)
  await by('整理导图布局').click()
  await expect(page.locator('.map-node')).toHaveCount(3)
})

test('hands: live note tasks, code, tables, links and attachment chips work without changing unrelated Markdown', async () => {
  await openNotebook()
  await expect(note()).toHaveAttribute('contenteditable', 'true', { timeout: 1600 })
  await note().click()
  const raw = [
    '# 船票',
    '',
    '- [ ] 记下出发时间',
    '- ~~删掉~~ 与 *待核*',
    '',
    '> 码头 **还在** 吗？',
    '',
    '| 信物 | 地点 |',
    '| --- | --- |',
    '| 票根 | 桥头 |',
    '',
    '\x60**示例**\x60 和 $x^2$',
    '',
    '[资料](https://example.invalid/path) <img src=x onerror=alert(1)>',
    '',
    '最后',
  ].join('\n')
  await page.keyboard.insertText(raw)
  await expect(note().locator('table')).toContainText('票根')
  const cells = await note()
    .locator('table')
    .evaluate((t) => {
      const th = t.querySelector('th')!.getBoundingClientRect()
      const td = t.querySelector('td')!.getBoundingClientRect()
      return {
        gap: td.top - th.bottom,
        fill: t.querySelector('tr')!.getBoundingClientRect().width / t.parentElement!.clientWidth,
      }
    })
  expect(cells.gap).toBeLessThan(2)
  expect(cells.fill).toBeGreaterThan(0.91)
  const prev = (await note().locator('.live-quote').first().boundingBox())!
  const tableTop = (await note().locator('table').first().boundingBox())!.y
  expect(tableTop - prev.y - prev.height).toBeLessThan(prev.height * 1.7)
  await expect(note().locator('math')).toBeVisible()
  await expect(
    note().locator('a[href],img:not(.cm-widgetBuffer),img[src],iframe,script,object,[onerror]'),
  ).toHaveCount(0)
  await expect(note().locator('code')).toContainText('**示例**')
  await expect(note().locator('strong')).toContainText('还在')
  await expect(note().locator('del')).toContainText('删掉')
  await expect(note().locator('em')).toContainText('待核')
  const task = note().getByRole('checkbox')
  await task.click()
  await expect(task).toBeChecked()
  await by('切换到 Markdown 源码').click()
  const next = raw.replace('[ ]', '[x]')
  await assertNote(note(), next)
  await by('切换到实时预览').click()
  await note().locator('table td').first().click()
  await expect(note().locator('table')).toHaveCount(0)
  await expect(note()).toContainText('| 票根 |')
  await page.locator('.cm-line').filter({ hasText: '最后' }).first().click()
  await page.keyboard.press('End')
  await by('插入思维导图').click()
  await page.getByLabel('节点文字').fill('时间轴')
  await by('完成思维导图').click()
  await expect(note().locator('table')).toBeVisible()
  const entry = note().getByRole('button', { name: '时间轴' })
  await expect(entry).toBeVisible()
  await shot('journal-structured')
  await entry.click()
  await expect(page.locator('.map-root')).toHaveText('时间轴')
  await by('完成思维导图').click()
  await by('切换到 Markdown 源码').click()
  expect((await sourceText(note())).startsWith(next + '\n\n![[')).toBe(true)
})
test('hands: live typing with Chinese IME, line movement, source restoration and safe native undo', async () => {
  await openNotebook()
  await expect(note()).toHaveAttribute('contenteditable', 'true', { timeout: 1600 })
  await note().click()
  await page.keyboard.insertText('# 章节\n\n**正文**\n\n')
  const session = await page.context().newCDPSession(page)
  for (const text of ['ju', '句', '句子']) {
    await session.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  }
  await session.send('Input.insertText', { text: '句子' })
  await session.detach()
  await expect(note()).toContainText('句子')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(note()).toContainText('**正文**')
  await page.keyboard.press('End')
  await page.keyboard.insertText('。')
  await by('切换到 Markdown 源码').click()
  await assertNote(note(), '# 章节\n\n**正文**。\n\n句子')
  await by('切换到实时预览').click()
  await expect(note().locator('strong')).toHaveText('正文')
  await expect(note()).not.toContainText('**')
})

test('hands: a live note shows real citations, keeps Chinese pasted text intact, renders very long notes and lets me edit a diagram', async () => {
  page.setDefaultTimeout(20000)
  await by('阅读 潮汐来信').click()
  await by('排版').click()
  await by('松林').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.prose')).toContainText('旧桥')
  await selectBridge()
  await by('选文更多操作').click()
  await by('摘录到本书笔记').click()
  await expect(note()).toBeVisible()
  await expect(note().locator('button[data-reader]')).toBeVisible()
  await by('切换到 Markdown 源码').click()
  const beginning = await sourceText(note())
  expect(beginning).toContain('yebian://read/')
  const thoughts = [
    '# 信是谁留下的？',
    '',
    '我想先分清 **看到的事** 和自己的推测。',
    '',
    '- [x] 邮筒里有一封没贴邮票的信。',
    '- [ ] 核对信上的时间和落款。',
    '',
    '| 物件 | 原文线索 |',
    '| --- | --- |',
    '| 信封 | 写着收信人的名字 |',
    '| 钢笔 | 末尾轻轻上翘 |',
    '',
    '\x60\x60\x60mermaid',
    'flowchart LR',
    '邮筒 --> 信封 --> 笔迹',
    '\x60\x60\x60',
    '',
    '最后再看笔迹。',
  ].join('\n')
  await pasteNote(note(), beginning + '\n' + thoughts)
  await by('切换到实时预览').click()
  await expect(note().locator('button[data-reader]')).toBeVisible()
  await expect(note().locator('.book-diagram img')).toBeVisible({ timeout: 18000 })
  await note().locator('.cm-line').filter({ hasText: '看到的事' }).first().click()
  await expect(note()).toContainText('**看到的事**')
  await shot('live-night')
  await by('编辑代码').click()
  await expect(note()).toContainText('flowchart LR')
  await page.locator('.cm-line').filter({ hasText: '邮筒 --> 信封' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' --> 船票')
  await page.locator('.cm-line').filter({ hasText: '最后再看笔迹' }).first().click()
  await expect(note().locator('.book-diagram img')).toBeVisible({ timeout: 18000 })
  await by('切换到 Markdown 源码').click()
  const modified = beginning + '\n' + thoughts.replace('信封 --> 笔迹', '信封 --> 笔迹 --> 船票')
  await assertNote(note(), modified)
  const long =
    modified + '\n\n' + '很远的 **另一段**，这里是线索。\n\n'.repeat(2450) + '## 终点\n\n最后的 **章节**。\n'
  await by('切换到实时预览').click()
  await note().focus()
  await page.keyboard.press('Meta+ArrowDown')
  await note().evaluate((field, extra) => {
    const data = new DataTransfer()
    data.setData('text/plain', extra)
    field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  }, long.slice(modified.length))
  await page.keyboard.press('Meta+ArrowDown')
  await expect(note()).toContainText('最后的 章节。')
  await expect(note()).not.toContainText('**章节**')
  await page.keyboard.insertText('补记。')
  await by('切换到 Markdown 源码').click()
  const actual = await sourceText(note())
  expect(actual.length).toBe(long.length + 3)
  expect(actual === long + '补记。').toBe(true)
})

test('hands: a full-size map keeps branch placement across a panel resize, undo and re-open', async () => {
  await openNotebook()
  await by('排版').click()
  await by('松林').click()
  await page.keyboard.press('Escape')
  await by('插入思维导图').click()
  const field = page.getByLabel('节点文字')
  await field.fill('旧桥的来信')
  const rootNode = page.locator('.map-root')
  const node = (name: string) => page.locator('.map-node').filter({ hasText: name }).first()
  for (const [a, b] of [
    ['笔迹', '收笔上翘'],
    ['邮筒', '旧桥北侧'],
    ['时间', '下午四点十分'],
    ['约定', '第三根柱子'],
  ]) {
    await by('导图适应窗口').click()
    await rootNode.click()
    await by('添加子节点').click()
    await field.fill(a)
    await field.press('Tab')
    await field.fill(b)
  }
  const view = page.locator('.map-view')
  const point = async (name: string) => {
    const box = (await node(name).boundingBox())!
    const center = (await rootNode.boundingBox())!
    return { x: (box.x - center.x) / box.width, y: (box.y - center.y) / box.width }
  }
  await by('导图适应窗口').click()
  const time = (await node('时间').boundingBox())!
  await page.mouse.move(time.x + time.width / 2, time.y + time.height / 2)
  await page.mouse.down()
  await page.mouse.move(time.x + time.width / 2 + 29, time.y + time.height / 2 - 9, { steps: 5 })
  await page.mouse.up()
  const moved = await point('时间')
  await by('铺满窗口').click()
  await expect.poll(async () => (await view.boundingBox())!.width).toBeGreaterThan(900)
  await expect.poll(async () => (await point('时间')).x).toBeCloseTo(moved.x, 2)
  await expect.poll(async () => (await point('时间')).y).toBeCloseTo(moved.y, 2)
  await page.getByLabel('导图布局', { exact: true }).selectOption('both')
  await by('导图适应窗口').click()
  await node('笔迹').click()
  await expect(page.locator('.map-node')).toHaveCount(9)
  await shot('map-wide')
  await by('撤销导图修改').click()
  await expect.poll(async () => (await point('时间')).x).toBeCloseTo(moved.x, 2)
  await by('完成思维导图').click()
  await by('打开旧桥的来信').click()
  await expect.poll(async () => (await point('时间')).x).toBeCloseTo(moved.x, 2)
})

test('hands: large plain Markdown paste, selection and undo work across editing modes', async () => {
  await openNotebook()
  await note().focus()
  const first = '# 车站\n\n从这里开始。'
  await page.keyboard.insertText(first)
  expect(await sourceText(note())).toEqual(first)
  await by('切换到 Markdown 源码').click()
  await expect(note()).toHaveAttribute('contenteditable', 'true', { timeout: 1400 })
  const long =
    first + '\n\n' + '很远的 **另一段**，这里是线索。\n\n'.repeat(2450) + '## 终点\n\n最后的 **章节**。\n'
  await pasteNote(note(), long)
  await expect(note()).toContainText('最后的 **章节**。')
  expect((await sourceText(note())) === long).toBe(true)
  await by('切换到实时预览').click()
  await note().focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(note()).toContainText('最后的 章节。')
  await page.keyboard.press('Meta+z')
  expect(await sourceText(note())).toEqual(first)
  await by('切换到 Markdown 源码').click()
  await note().press('Meta+Shift+z')
  expect((await sourceText(note())) === long).toBe(true)
})

test('hands: edit map labels directly on the canvas, cancel or undo, and pan from a branch with Shift', async () => {
  await openNotebook()
  await by('插入思维导图').click()
  const rootNode = page.locator('.map-root')
  const node = page.locator('.map-node:not(.map-root)').first()
  const edit = page.getByLabel('就地编辑节点', { exact: true })
  await rootNode.dblclick()
  await expect(edit).toBeVisible({ timeout: 1400 })
  await edit.fill('桥头')
  await edit.press('Enter')
  await expect(rootNode).toHaveText('桥头')
  await expect(by('重命名思维导图')).toHaveText('桥头')
  await by('添加子节点').click()
  await page.getByLabel('节点文字', { exact: true }).fill('渡口')
  await by('导图适应窗口').click()
  await node.dblclick()
  await edit.fill('改错了')
  await edit.press('Escape')
  await expect(node).toHaveText('渡口')
  await node.press('F2')
  await edit.fill('海港')
  await edit.press('Enter')
  await expect(node).toHaveText('海港')
  await by('撤销导图修改').click()
  await expect(node).toHaveText('渡口')
  await by('重做导图修改').click()
  await expect(node).toHaveText('海港')
  const a = (await node.boundingBox())!,
    r = (await rootNode.boundingBox())!
  await page.keyboard.down('Shift')
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 - 26, a.y + a.height / 2 + 57, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect.poll(async () => (await rootNode.boundingBox())!.y - r.y).toBeCloseTo(57, 0)
  expect((await node.boundingBox())!.x - a.x).toBeCloseTo(-26, 0)
})

test('hands: currency, emphasis, math, escaped text and fenced examples cannot affect one another', async () => {
  await openNotebook()
  const live = note()
  await live.focus()
  const source = [
    '# 对照',
    '',
    '价格 $5，**旧桥** 与 $x_1$，再看 $x_2$。',
    '',
    '模型 $$a*b*c$$ 包含乘法。',
    '',
    '\x60$z$\x60 保留符号。',
    '',
    '\\*字面符号\\*',
    '',
    '\x60\x60\x60txt',
    '**不要渲染** $y$',
    '\x60\x60\x60',
    '',
    '最后一行',
  ].join('\n')
  await page.keyboard.insertText(source)
  await expect(live.locator('strong')).toHaveText('旧桥', { timeout: 2400 })
  await expect(live.locator('math')).toHaveCount(3, { timeout: 2400 })
  await expect(live.locator('.cm-line code')).toHaveText('$z$')
  await expect(live.locator('pre code')).toContainText('**不要渲染** $y$')
  await expect(live).toContainText('*字面符号*')
  expect(await sourceText(live)).toBe(source)
})

test('hands: renaming in a linked note updates only the right aliases and map root on disk, preserving the original files', async () => {
  await app.close()
  const base = resolve(root, 'Obsidian', 'Marginalia')
  const notes = resolve(base, '书籍')
  const maps = resolve(base, '思维导图')
  const canvas = resolve(base, 'Canvas')
  for (const dir of [notes, maps, canvas]) mkdirSync(dir, { recursive: true })
  const file = resolve(notes, '潮汐来信.md')
  const header = '---\ntype: book-moc\ntitle: 潮汐来信\nstatus: 在读\n---\n'
  const memo = '\n# 潮汐来信\n\n## 边读边想\n\n**第一封信**里没有署名。\n'
  writeFileSync(file, header + memo)
  await launch()
  await openNotebook()
  const linked = () => expect(by('已同步至 Obsidian')).toBeEnabled({ timeout: 8000 })
  const saved = () => readFileSync(file, 'utf8')
  await linked()
  await by('插入白板').click()
  await expect(page.locator('.board-window canvas').first()).toBeVisible()
  await by('完成白板').click()
  await linked()
  await by('插入思维导图').click()
  await by('添加子节点').click()
  await page.getByLabel('节点文字').fill('留下的线索')
  await by('完成思维导图').click()
  await linked()
  const filenames = (dir: string) => readdirSync(dir).filter((f) => !f.startsWith('.'))
  const boards = filenames(canvas),
    diagrams = filenames(maps)
  expect(boards).toHaveLength(1)
  expect(diagrams).toHaveLength(1)
  const board = resolve(canvas, boards[0]),
    chart = resolve(maps, diagrams[0])
  const raw = readFileSync(board, 'utf8')
  const original = saved()
  const link = '![[' + boards[0] + '|白板 1]]'
  expect(original).toContain(link)
  const literal = '\n\n' + link.replace('|白板 1]]', '|自己的题注]]') + '\n\n~~~md\n' + link + '\n~~~\n'
  await pasteNote(note(), original.slice(header.length) + literal)
  await expect.poll(saved).toBe(original + literal)
  await linked()
  for (const [from, to] of [
    ['白板 1', '邮票的去向'],
    ['思维导图 1', '来信的次序'],
  ]) {
    await by('重命名附件 ' + from).click()
    const field = page.getByLabel('附件名称', { exact: true })
    await field.fill(to)
    await field.press('Enter')
  }
  const expected =
    original.replace('|白板 1]]', '|邮票的去向]]').replace('|思维导图 1]]', '|来信的次序]]') + literal
  await expect.poll(saved).toBe(expected)
  await linked()
  expect(filenames(canvas)).toEqual(boards)
  expect(filenames(maps)).toEqual(diagrams)
  expect(readFileSync(board, 'utf8')).toBe(raw)
  expect(readFileSync(chart, 'utf8')).toContain('来信的次序')
  expect(readFileSync(chart, 'utf8')).toContain('留下的线索')
  await app.close()
  await launch()
  await openNotebook()
  await linked()
  await expect(note().locator('button[data-kind=board]')).toHaveText(['邮票的去向', '自己的题注'])
  await expect(note().locator('button[data-kind=map]')).toHaveText('来信的次序')
  await assertNote(note(), expected.slice(header.length))
})
