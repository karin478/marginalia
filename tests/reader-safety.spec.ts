import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join, resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'

const fixtures = new FixtureFolders()
let app: ElectronApplication, page: Page, root: string
const faults: string[] = []
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
test.beforeEach(async () => {
  root = fixtures.make('yebian-reader-safety-')
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, HOME: root, MARGINALIA_TEST: root, LANG: 'zh_CN.UTF-8' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => faults.push(error.message))
  await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
  await app.evaluate(({ ipcMain }) => {
    for (const key of ['warm', 'ask', 'modelCatalog', 'ocr']) ipcMain.removeHandler(key)
    ipcMain.handle('warm', () => undefined)
    ipcMain.handle('modelCatalog', () => [])
    ipcMain.handle('ocr', () => {
      throw Error('未预期的识别')
    })
    ipcMain.handle('ask', () => {
      throw Error('未预期的提问')
    })
  })
})
test.afterEach(async () => {
  if (app) await app.close().catch(() => {})
  fixtures.clean()
  expect(faults.splice(0)).toEqual([])
})

async function openFile(name: string, body: string) {
  const path = join(root, name)
  writeFileSync(path, body)
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any
  }, path)
  await by('导入书籍').click()
  await by('阅读 ' + name.slice(0, name.lastIndexOf('.'))).click()
}

test('在编辑框按下、拖选至遮罩松开不会关闭弹窗，正常点击遮罩仍能关闭', async () => {
  await by('管理 潮汐来信').click()
  await by('编辑书籍').click()
  const modal = page.getByRole('dialog', { name: '编辑书籍' })
  const title = modal.getByLabel('书名')
  await title.fill('拖选时留住这段未保存的书名')
  const rect = (await title.boundingBox())!
  await page.mouse.move(rect.x + 7, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(20, 170, { steps: 6 })
  await page.mouse.up()
  await expect(title).toHaveValue('拖选时留住这段未保存的书名', { timeout: 1000 })
  await title.fill('潮汐来信')
  await page.mouse.click(20, 170)
  await expect(modal).toHaveCount(0, { timeout: 1000 })
})

test('迟到的图片解码不能覆盖用户刚滚动到的位置', async () => {
  await page.evaluate(() => {
    HTMLImageElement.prototype.decode = () =>
      new Promise<void>((resolve) => {
        document.body.dataset.decoding = 'yes'
        document.addEventListener('decoded', () => resolve(), { once: true })
      })
  })
  await openFile(
    '锚点试读.md',
    '## 图片与滚动\n\n![图](local.png)\n\n' + '第一行文字，第二行文字。\n\n'.repeat(220),
  )
  await expect(page.locator('body')).toHaveAttribute('data-decoding', 'yes')
  const final = await page.locator('.paper').evaluate(async (el) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    el.scrollTop = 1700
    await frame()
    await frame()
    document.dispatchEvent(new Event('decoded'))
    await frame()
    await frame()
    await frame()
    return el.scrollTop
  })
  expect(final).toBeGreaterThan(1550)
})

function blankPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << >> >>',
  ]
  let doc = '%PDF-1.7\n'
  const offsets = objects.map((v, i) => {
    const offset = doc.length
    doc += i + 1 + ' 0 obj\n' + v + '\nendobj\n'
    return offset
  })
  const xref = doc.length
  doc +=
    'xref\n0 4\n0000000000 65535 f \n' +
    offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
  return doc + 'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
}

test('扫描页识别失败后，文字视图停止自动请求，明确重试才再识别', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ocr')
    ;(globalThis as any).attempts = 0
    ipcMain.handle('ocr', () => {
      ;(globalThis as any).attempts++
      throw Error('模拟识别失败')
    })
  })
  const calls = () => app.evaluate(() => (globalThis as any).attempts as number)
  await openFile('空白页.pdf', blankPdf())
  await by('文字视图').click()
  await expect.poll(calls).toBeGreaterThan(0)
  await page.waitForTimeout(500)
  expect(await calls()).toBe(1)
  await page.locator('.page-error button').click()
  await expect.poll(calls).toBe(2)
  await page.waitForTimeout(350)
  expect(await calls()).toBe(2)
  await by('显示原页').click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await page.waitForTimeout(550)
  expect(await calls()).toBe(2)
})

const question = () => page.getByPlaceholder('问这本书…')
async function sample() {
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
}
async function selectBridge() {
  await page.locator('.prose').evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const n = walker.currentNode
      const start = n.textContent!.indexOf('旧桥北侧')
      if (start < 0) continue
      const range = document.createRange()
      range.setStart(n, start)
      range.setEnd(n, start + 4)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return
    }
    throw Error('示例选文缺失')
  })
}
async function fakeAnswers(...results: string[]) {
  await app.evaluate(({ ipcMain }, replies) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      const answer = replies.shift()
      const fail = () => e.sender.send('reply', { id: r.id, error: '模拟离线', done: true })
      if (answer === 'pending') {
        ;(globalThis as any).failQuestion = fail
      } else if (answer === 'fail') fail()
      else {
        e.sender.send('reply', { id: r.id, delta: answer ?? '模拟答复' })
        e.sender.send('reply', { id: r.id, done: true })
      }
    })
  }, results)
}
async function rejectQuestion() {
  await app.evaluate(() => (globalThis as any).failQuestion())
  await expect(page.locator('.recover')).toContainText('模拟离线')
}

test('对照旧答和改用另一引擎重试，都不应清掉相互独立的问题与引用草稿', async () => {
  await fakeAnswers('船在桥边。[1]', 'fail', '另一种解释。[1]')
  await sample()
  await question().fill('先问故事地点')
  await by('发送').click()
  await by('追问这条回答').click()
  await question().fill('还没写完的后一个问题')
  await by('用 Claude 对照').click()
  await by('确认发送').click()
  await expect(page.locator('.recover')).toContainText('模拟离线')
  await expect.soft(question()).toHaveValue('还没写完的后一个问题', { timeout: 1000 })
  await expect.soft(page.locator('.reply-pin')).toContainText('船在桥边', { timeout: 1000 })
  await question().fill('重试期间要保留的另一个问题')
  await by('改用 Codex 发送同一问题').click()
  await expect(page.locator('.chat .answer').last()).toContainText('另一种解释')
  await expect(question()).toHaveValue('重试期间要保留的另一个问题', { timeout: 1000 })
  await expect(page.locator('.reply-pin')).toContainText('船在桥边')
})

test('第一次提问失败后，重新打开本书可恢复未入库的草稿和原选文', async () => {
  await fakeAnswers('fail')
  await sample()
  await selectBridge()
  await by('选文更多操作').click()
  await by('到对谈提问').click()
  await question().fill('只问旧桥的位置')
  await by('发送').click()
  await expect(page.locator('.recover')).toContainText('模拟离线')
  await expect(question()).toHaveValue('只问旧桥的位置')
  await by('返回书架').click()
  await sample()
  await expect(question()).toHaveValue('只问旧桥的位置', { timeout: 1500 })
  await expect(page.locator('.pin')).toHaveCount(1)
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
  await expect(page.getByLabel('提问范围')).toHaveValue('nearby')
})

test('旧请求失败不把稍后问和旧引用附给生成期间新写的问题', async () => {
  await fakeAnswers('桥在北侧。[1]', 'pending', '一条新回答。')
  await sample()
  await question().fill('旧桥在哪边？')
  await by('发送').click()
  await by('追问这条回答').click()
  await question().fill('保存下来之后再核实')
  await by('稍后问').click()
  await by('保存到稍后问').click()
  await expect(question()).toHaveValue('')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await page.locator('.later-open').click()
  await expect(question()).toHaveValue('保存下来之后再核实')
  await by('发送').click()
  await expect(by('停止生成')).toBeVisible()
  await question().fill('另一个完全无关的问题')
  await rejectQuestion()
  await expect(question()).toHaveValue('另一个完全无关的问题')
  await expect.soft(page.locator('.reply-pin')).toHaveCount(0, { timeout: 1000 })
  await expect.soft(page.locator('.chat')).not.toContainText('稍后问 · 准备发送', { timeout: 1000 })
  await by('发送').click()
  await expect(page.locator('.chat .answer').last()).toContainText('一条新回答')
  await by('返回书架').click()
  await by('阅读对谈').click()
  await expect(page.locator('.later-row')).toContainText('保存下来之后再核实', { timeout: 1000 })
})

test('延迟读取对谈期间的选文在初始化后仍保留，也不会覆盖已输入的提问', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('threads')
    ipcMain.handle(
      'threads',
      () =>
        new Promise((resolve) => {
          ;(globalThis as any).loadHistory = () => resolve([])
        }),
    )
  })
  await sample()
  await selectBridge()
  await by('选文更多操作').click()
  await by('加入对照选文').click()
  await question().fill('加载中的新问题')
  await app.evaluate(() => (globalThis as any).loadHistory())
  await expect(by('发送')).toBeEnabled({ timeout: 1500 })
  await expect(question()).toHaveValue('加载中的新问题')
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
  await expect(page.getByLabel('提问范围')).toHaveValue('selection')
})

test('读取历史失败时显示可重试提醒，恢复读取不覆盖重试前的草稿', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('threads')
    let first = true
    ipcMain.handle('threads', () => {
      if (first) {
        first = false
        throw Error('暂时无法访问记录')
      }
      return []
    })
  })
  await sample()
  await expect(by('重试读取对谈')).toBeVisible({ timeout: 1600 })
  await question().fill('记录恢复时保留')
  await by('重试读取对谈').click()
  await expect(by('重试读取对谈')).toHaveCount(0)
  await expect(question()).toHaveValue('记录恢复时保留')
  await expect(by('发送')).toBeEnabled()
})

test('再次提问沿用上一版原文的书籍标识和页号', async () => {
  await fakeAnswers('新的解释。[1]')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('threads')
    ipcMain.handle('threads', (_e, book) => [
      {
        book,
        id: 'shared',
        title: '另一版',
        created: 1,
        turns: [
          {
            question: '重新核对另一版的引文',
            answer: '桥在北侧。[1]',
            provider: 'codex',
            created: 1,
            edition: 'a'.repeat(64),
            view: { format: 'EPUB', section: 6, sourcePage: 18, start: 0, end: 4, total: 12, progress: 0.5 },
            refs: [{ title: '另一版的旧桥', section: 6, start: 0, end: 4, text: '旧桥北侧' }],
          },
        ],
      },
    ])
    ipcMain.removeHandler('saveThread')
    ipcMain.handle('saveThread', (_e, t) => {
      ;(globalThis as any).previousEvidence = t.turns.at(-1).refs[0]
    })
  })
  await sample()
  await by('再次提问').click()
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
  await by('发送').click()
  await expect(page.locator('.chat .answer').last()).toContainText('新的解释')
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).previousEvidence), { timeout: 1000 })
    .toMatchObject({ section: 6, sourcePage: 18, edition: 'a'.repeat(64) })
})

test('写划线失败时有明确提示，选区仍在，重试可成功', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('saveMark')
    let first = true
    ipcMain.handle('saveMark', () => {
      if (first) {
        first = false
        throw Error('模拟写盘失败')
      }
    })
  })
  await sample()
  await selectBridge()
  await by('划线').click()
  await expect(page.locator('.toast')).toContainText('保存失败', { timeout: 1400 })
  await expect(by('划线')).toBeVisible()
  await by('划线').click()
  await expect(by('划线')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('gold')?.size)).toBe(1)
})

test('本书笔记尚未打开时，速读回答保留；加载完成后可以再次写入并从实际编号回到原文', async () => {
  await fakeAnswers('听见声音再回头。[2] 后文见[3]。')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('journal')
    ipcMain.handle(
      'journal',
      (_e, book) =>
        new Promise((resolve) => {
          ;(globalThis as any).readyNote = () => resolve({ book, body: '', drawing: '', modified: 1 })
        }),
    )
    ipcMain.removeHandler('saveJournal')
    ipcMain.handle('saveJournal', (_e, _book, patch) => {
      ;(globalThis as any).savedNote = patch.body
      return 1
    })
  })
  await sample()
  await selectBridge()
  await by('问一问').click()
  const instant = page.getByRole('region', { name: '选文速读' })
  const append = instant.getByRole('button', { name: '写入本书笔记' })
  await append.click()
  await expect(instant).toContainText('听见声音', { timeout: 1000 })
  await expect(page.locator('.toast')).toContainText('笔记')
  await app.evaluate(() => (globalThis as any).readyNote())
  await append.click()
  await expect(instant).toHaveCount(0)
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).savedNote as string))
    .toContain('[原文 2](yebian://read/')
  await by('预览长笔记').click()
  const links = page.locator('.journal-preview button[data-reader]')
  await expect(links).toHaveText(['原文 2', '原文 3'])
  await links.first().click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('target')?.size)).toBe(1)
})

test('自定义查询命名时 Esc 先退回编辑，切换模板和关窗后恢复当前书未发送的提示词', async () => {
  await sample()
  const panel = page.getByRole('region', { name: '自定义划线查询' })
  const instruction = panel.getByLabel('自定义提示词')
  const template = panel.getByLabel('选择提示词模板')
  const restore = async () => {
    await selectBridge()
    await by('自定义问一问').click()
    await expect(instruction).toBeEnabled()
  }
  await restore()
  const first = await template.inputValue()
  await instruction.fill('请核对引用的每一句，并说明这座桥的作用')
  await panel.getByRole('button', { name: '仅选文' }).click()
  await by('另存为模板').click()
  await panel.getByLabel('模板名称').fill('核对原文')
  await page.keyboard.press('Escape')
  await expect(panel.getByLabel('模板名称')).toHaveCount(0)
  await expect(panel).toBeVisible({ timeout: 1000 })
  await template.selectOption('')
  await instruction.fill('单独的新提示词')
  await template.selectOption(first)
  await expect(instruction).toHaveValue('请核对引用的每一句，并说明这座桥的作用')
  await expect(panel.getByRole('button', { name: '仅选文' })).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('button', { name: '仅限本书' }).click()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await restore()
  await expect(panel.getByRole('button', { name: '仅限本书' })).toHaveAttribute('aria-pressed', 'true')
  await expect(instruction).toHaveValue('请核对引用的每一句，并说明这座桥的作用')
  await template.selectOption('')
  await expect(instruction).toHaveValue('单独的新提示词')
  await by('关闭自定义查询').click()
})

test('读取模板失败后可继续编辑和提问，重试读取前不会用空列表覆盖原模板', async () => {
  await sample()
  await selectBridge()
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('settings')
    let retry = false
    ipcMain.handle('settings', () => {
      if (!retry) {
        retry = true
        throw Error('模板暂不可读')
      }
      return {
        inquiryPresets: [
          { name: '已存模板', scope: 'only', instruction: '原有指令', paragraphs: 1, diagram: false },
        ],
      }
    })
    ipcMain.removeHandler('setting')
    ipcMain.handle('setting', (_e, key, data) => {
      if (key === 'inquiryPresets') (globalThis as any).templates = data
    })
  })
  await by('自定义问一问').click()
  const panel = page.getByRole('region', { name: '自定义划线查询' })
  const editor = panel.getByLabel('自定义提示词')
  await expect(editor).toBeEnabled()
  await editor.fill('读取失败后新增的提示词')
  await expect(by('提交自定义问题')).toBeEnabled()
  await expect(by('另存为模板')).toBeDisabled({ timeout: 1200 })
  await by('重新读取模板').click()
  await expect(by('另存为模板')).toBeEnabled()
  await expect(editor).toHaveValue('读取失败后新增的提示词')
  await by('另存为模板').click()
  await panel.getByLabel('模板名称').fill('我的新模板')
  await by('保存模板').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).templates?.map((t: any) => t.name)))
    .toEqual(['我的新模板', '已存模板'])
})

test('拖动阅读位置时只预览，松开或键盘调整后一次即可回到原处', async () => {
  const chapters = Array.from(
    { length: 20 },
    (_, i) => '第' + (i + 1) + '章 样章\n' + ('本章读到第' + (i + 1) + '处。').repeat(60),
  )
  await openFile('拖动定位.txt', chapters.join('\n'))
  const slider = page.getByRole('slider', { name: '阅读位置', exact: true })
  const body = page.locator('.prose')
  await expect(body).toContainText('第1章 样章')
  const rect = (await slider.boundingBox())!
  await page.mouse.move(rect.x + 4, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height / 2, { steps: 10 })
  try {
    await expect(body).toContainText('第1章 样章', { timeout: 850 })
  } finally {
    await page.mouse.up()
  }
  await expect(body).not.toContainText('第1章 样章')
  await by('回到刚才').click({ timeout: 1800 })
  await expect(body).toContainText('第1章 样章')
  await expect(by('回到刚才')).toHaveCount(0)
  await slider.press('End')
  await expect(body).toContainText('第20章 样章')
  await by('回到刚才').click()
  await expect(body).toContainText('第1章 样章')
})

const frameAt = (width: number, height: number) =>
  app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0].setSize(w, h)
    },
    [width, height],
  )
const uiProof = async (name: string) => {
  if (process.env.YB_READER_PROOF)
    await page.screenshot({ path: join(process.env.YB_READER_PROOF, name + '.png'), scale: 'css' })
}

test('窄栏发问前可核对完整引擎名、引文来源、移除键与历史范围', async () => {
  await frameAt(820, 580)
  await sample()
  await selectBridge()
  await by('选文更多操作').click()
  await by('到对谈提问').click()
  await page.getByLabel('提问范围').selectOption('selection')
  await question().fill('这座桥在叙述中有什么作用？')
  const rows = page.locator('.chat .pins')
  const pin = rows.locator('.pin').first()
  await expect(pin).toContainText('旧桥北侧')
  const bounds = await rows.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const item = el.querySelector('.pin')!.getBoundingClientRect()
    return {
      visible: item.top >= rect.top && item.bottom <= rect.bottom + 1,
      clipped: el.scrollHeight > el.clientHeight + 1,
    }
  })
  await uiProof('ask-compact')
  expect.soft(bounds).toEqual({ visible: true, clipped: false })
  await expect.soft(pin).toContainText('第 1 节', { timeout: 850 })
  await expect(page.locator('.chat .privacy')).toContainText('不带聊天记录')
  for (const [id, name] of [
    ['codex', 'Codex'],
    ['claude', 'Claude'],
  ]) {
    const model = by('模型与推理强度')
    if (id === 'claude') {
      await model.click()
      await page.getByLabel('选择 Agent', { exact: true }).selectOption(id)
      if ((await model.getAttribute('aria-expanded')) === 'true') await model.click()
    }
    await expect(model).toContainText(name)
    expect
      .soft(
        await model.evaluate((el) => {
          const label = el.querySelector('span')!
          return label.scrollWidth <= label.clientWidth + 1 && el.getBoundingClientRect().width >= 76
        }),
      )
      .toBe(true)
    await expect(page.locator('.chat .privacy')).toContainText(name)
    expect(await page.locator('.scope-line').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(
      2,
    )
  }
  await uiProof('ask-claude-compact')
  await by('移除选文').click()
  await expect(rows).toHaveCount(0)
})

test('浮窗提问只显示自己的发送入口，关窗恢复侧栏草稿，正文和导航可对照', async () => {
  await frameAt(1340, 870)
  await sample()
  await question().fill('这里有一段还没发的对谈')
  await selectBridge()
  await by('自定义问一问').click()
  const panel = page.getByRole('region', { name: '自定义划线查询' })
  await expect(panel.getByLabel('自定义提示词')).toBeEnabled()
  await panel.locator('summary').click()
  await uiProof('inquiry-reading')
  await expect.soft(by('发送')).toBeHidden({ timeout: 800 })
  await expect(by('提交自定义问题')).toBeVisible()
  expect.soft(await panel.locator('details').evaluate((el) => getComputedStyle(el).overflowY)).toBe('visible')
  for (const [width, height] of [
    [1340, 870],
    [820, 580],
  ]) {
    await frameAt(width, height)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const box = document.querySelector('.inquiry')!.getBoundingClientRect()
            const footer = document.querySelector('.page-footer')!.getBoundingClientRect()
            const top = document.querySelector('.reader-header')!.getBoundingClientRect()
            return box.bottom <= footer.top - 10 && box.top >= top.bottom + 8
          }),
        { timeout: 1000 },
      )
      .toBe(true)
    await expect(by('关闭自定义查询')).toBeInViewport()
    await expect(by('提交自定义问题')).toBeInViewport()
  }
  await uiProof('inquiry-compact')
  const active = await page.evaluate(() => {
    const r = document.querySelector('.inquiry')!.getBoundingClientRect()
    const word = [...CSS.highlights.get('inquiry-source')!][0] as Range
    const a = word.getBoundingClientRect()
    return r.x >= a.right || r.right <= a.left || r.y >= a.bottom || r.bottom <= a.top
  })
  expect.soft(active).toBe(true)
  await page.keyboard.press('Escape')
  await expect(question()).toHaveValue('这里有一段还没发的对谈')
  await expect(by('发送')).toBeVisible()
})

test('选文速读避开当前段落，回到对谈前能辨认接续引擎和联网范围', async () => {
  await fakeAnswers('桥在渡口的北边。[1]')
  await frameAt(1340, 870)
  await sample()
  await selectBridge()
  const para = await page.locator('.prose p').filter({ hasText: '旧桥北侧' }).first().boundingBox()
  await by('问一问').click()
  const win = page.getByRole('region', { name: '选文速读' })
  await expect(win).toContainText('桥在渡口')
  const box = (await win.boundingBox())!
  expect.soft(box.height).toBeLessThan(216)
  expect
    .soft(
      await page.evaluate(() =>
        Array.from(CSS.highlights.get('inquiry-source') ?? []).map((r) => r.toString()),
      ),
    )
    .toEqual(['旧桥北侧'])
  expect
    .soft(
      box.x >= para!.x + para!.width ||
        box.y >= para!.y + para!.height + 8 ||
        box.y + box.height <= para!.y - 8,
    )
    .toBe(true)
  await uiProof('quick-explanation')
  await expect.soft(win.locator('footer')).toContainText('Codex', { timeout: 900 })
  await by('到对谈继续').click()
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('inquiry-source'))).toBe(false)
  await expect(page.locator('.reply-pin')).toContainText('桥在渡口')
  await expect(page.locator('.privacy')).toContainText('Codex')
  await expect(page.locator('.chat .pin').first()).toContainText('旧桥北侧')
})

test('上下分栏小窗展开模型和增大对谈字号时，原稿、发送与模型选择仍可操作', async () => {
  await frameAt(820, 580)
  await sample()
  await by('同时显示对谈和笔记').click()
  for (let i = 0; i < 5; i++) await by('增大对谈字号').click()
  await question().fill('待发问题')
  const height = () => page.locator('.turns').evaluate((el) => el.getBoundingClientRect().height)
  const before = await height()
  await by('模型与推理强度').click()
  await expect(page.getByLabel('选择 Agent', { exact: true })).toBeInViewport()
  await expect(by('发送')).toBeInViewport()
  await uiProof('stacked-models')
  expect.soft(await height()).toBeGreaterThanOrEqual(before - 2)
  await page.keyboard.press('Escape')
  await expect(by('模型与推理强度')).toHaveAttribute('aria-expanded', 'false', { timeout: 1150 })
  await expect(by('在当前位置写想法')).toBeInViewport()
  await expect(question()).toHaveValue('待发问题')
  await uiProof('stacked-zoom')
})

test('排版面板有独立关闭键，切换夜间后关闭不影响对谈，下层关闭键不外露', async () => {
  await frameAt(1340, 870)
  await sample()
  await question().fill('先保留这句')
  await by('排版').click()
  const panel = page.getByRole('region', { name: '排版面板' })
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: '夜间', exact: true }).click()
  await uiProof('appearance-night')
  const cover = (await panel.boundingBox())!,
    lower = (await by('收起侧栏').boundingBox())!
  expect.soft(cover.x + cover.width).toBeGreaterThanOrEqual(lower.x + lower.width - 1)
  await expect(by('关闭排版面板')).toBeVisible({ timeout: 950 })
  await by('关闭排版面板').click()
  await expect(question()).toHaveValue('先保留这句')
  await by('排版').click()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(question()).toHaveValue('先保留这句')
  await selectBridge()
  await by('选文更多操作').click()
  await by('到对谈提问').click()
  await uiProof('ask-night')
})

test('更多选项贴近工具条且不挡下一段，速读的两个途径都明示，窄屏不越界', async () => {
  await frameAt(1340, 870)
  await sample()
  await selectBridge()
  await expect.soft(by('问一问')).toContainText('Codex', { timeout: 850 })
  await by('选文更多操作').click()
  const menu = page.locator('.selection-more')
  const next = page.locator('.prose p').filter({ hasText: '信封上写着' }).first()
  await expect(menu).toBeVisible()
  const m = (await menu.boundingBox())!,
    n = (await next.boundingBox())!
  const bar = (await page.locator('.selection-menu').boundingBox())!
  expect(m.height).toBeGreaterThan(318)
  expect.soft(bar.x >= n.x + n.width || bar.y + bar.height <= n.y || bar.y >= n.y + n.height).toBe(true)
  await uiProof('selection-more')
  expect.soft(m.x >= n.x + n.width || m.y + m.height <= n.y || m.y >= n.y + n.height).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await frameAt(820, 580)
  await selectBridge()
  await by('选文更多操作').click()
  await expect(menu).toBeVisible()
  await uiProof('selection-more-compact')
  const fits = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return (
      r.height >= 318 && r.x >= 5 && r.right <= innerWidth - 5 && r.top >= 54 && r.bottom <= innerHeight - 45
    )
  })
  expect(fits).toBe(true)
  await by('到对谈提问').click()
  await expect(page.locator('.pin')).toContainText('旧桥北侧')
})
