import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { addMaterial, addTurn, child, here, newSpace, pointTo } from '../src/core/learning'

const folders = new FixtureFolders()
let app: ElectronApplication, page: Page, root: string
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
const field = (name: string) => page.getByRole('textbox', { name, exact: true })
const calls = () => app.evaluate(() => (globalThis as any).requests as string[])
const writes = () => app.evaluate(() => (globalThis as any).writes as string[])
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
    f.writes = []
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
    const assigned = (ipcMain as any)._invokeHandlers
    const original = assigned.get('saveLearning')
    replace('saveLearning', (e, s, rev) => {
      f.writes.push(s.id)
      if (s.id === f.broken || f.broken === 'all') throw Error('该空间暂时无法保存')
      return original(e, s, rev)
    })
    replace('ask', (e, r) => {
      f.requests.push(r.prompt)
      e.sender.send('reply', { id: r.id, delta: '第一段回答。灯塔帮助小船分辨方向。' })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
}
test.beforeEach(async () => {
  root = folders.make('yb-continuity-')
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['claude', 'codex'])
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 76\n', { mode: 0o700 })
  await boot()
})
test.afterEach(async () => {
  if (app) {
    await app
      .evaluate(() => {
        ;(globalThis as any).broken = undefined
        ;(globalThis as any).writingError = false
      })
      .catch(() => {})
    if (
      await by('重试保存')
        .isVisible()
        .catch(() => false)
    )
      await by('重试保存')
        .click({ timeout: 1200 })
        .catch(() => {})
    await app.close().catch(() => {})
  }
  folders.clean()
})
async function choose(selector: string, word: string) {
  const element = page.locator(selector).first()
  await expect(element).toContainText(word)
  await element.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const start = node.textContent!.indexOf(text)
      if (start < 0) continue
      const selection = getSelection()!
      const range = new Range()
      range.setStart(node, start)
      range.setEnd(node, start + text.length)
      selection.removeAllRanges()
      selection.addRange(range)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return
    }
    throw Error('未找到样本选文')
  }, word)
}
for (const type of ['回答', '材料'])
  test(type + '选文切到继续对谈后，发送、预览、持久保存的选文一致', async () => {
    const s = newSpace('船和港口')
    const n = here(s)
    const t = addTurn(n, '灯塔有什么用', { provider: 'codex', model: '' })
    t.state = 'done'
    t.answer = '灯塔帮助小船判断位置。'
    n.draft = '保留普通草稿'
    if (type === '材料') addMaterial(s, n, { title: '港口', text: '船夫听见了铜铃声。' })
    await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
    await by('Agent 学习模式').click()
    if (type === '材料') await by('查看原文').click()
    const text = type === '回答' ? '小船' : '铜铃声'
    const selector = type === '回答' ? '.learn-thread .answer' : '.learn-paper .answer'
    await choose(selector, text)
    await by('从选文分支').click()
    await field('输入问题').fill('这句是什么意思？')
    await by('继续对谈').click()
    await expect(page.locator('.learn-fork-line')).toContainText(text, { timeout: 1600 })
    await by('上下文').click()
    const preview = await page.locator('.learn-raw').innerText()
    expect(preview).toContain('本轮选文\n' + text)
    await page.keyboard.press('Escape')
    await by('发送问题').click()
    await expect.poll(calls).toEqual([preview])
    await expect(field('输入问题')).toHaveValue('保留普通草稿')
    await expect
      .poll(async () =>
        page.evaluate(async () => (await window.reader.learning())[0].nodes[0].turns.at(-1)?.state),
      )
      .toBe('done')
    await app.close()
    await boot()
    await by('Agent 学习模式').click()
    await expect(page.locator('.learn-thread .learn-exchange [aria-label="本轮选文"]')).toHaveText(text)
    expect(await page.evaluate(async () => (await window.reader.learning())[0].nodes.length)).toBe(1)
    if (type === '材料') await by('查看原文').click()
    await choose(selector, text)
    await by('从选文分支').click()
    await field('输入问题').fill('独立问题')
    await by('继续对谈').click()
    await by('移除本轮选文').click()
    await by('上下文').click()
    await expect(page.locator('.learn-raw')).not.toContainText('本轮选文')
    await page.keyboard.press('Escape')
    await by('发送问题').click()
    await expect.poll(async () => (await calls()).length).toBe(1)
    expect((await calls())[0]).not.toContain('本轮选文')
  })
test('scrolling a 200-topic space with 2 million characters does not rewrite it or change recency; position survives restart', async () => {
  const s = newSpace('长对谈')
  const n = here(s)
  const t = addTurn(n, '提问', { provider: 'codex', model: '' })
  t.answer = Array.from({ length: 140 }, (_, i) => i + 1 + '号灯塔，港口来信。').join('\n\n')
  t.state = 'done'
  addMaterial(s, n, { title: '阅读材料', text: '甲'.repeat(2000000) })
  for (let i = 1; i < 200; i++) child(s, n.id, {}, '支线' + i)
  pointTo(s, n.id)
  n.position = 160
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  const box = page.locator('.learn-transcript')
  await expect(page.locator('.learn-node')).toHaveCount(200)
  await expect.poll(async () => box.evaluate((el) => el.scrollTop)).toBe(160)
  await page.waitForTimeout(360)
  const before = await writes()
  const modified = () => page.evaluate(async () => (await window.reader.learning())[0].modified)
  const stamp = await modified()
  await box.evaluate(async (el) => {
    for (let i = 1; i <= 20; i++) {
      el.scrollTop = 160 + i * 40
      await new Promise(requestAnimationFrame)
    }
  })
  await page.waitForTimeout(460)
  expect(await writes()).toEqual(before)
  expect(await modified()).toBe(stamp)
  await box.evaluate((el) => {
    el.scrollTop = 1150
  })
  await expect.poll(async () => box.evaluate((el) => el.scrollTop)).toBe(1150)
  await by('返回书架').click()
  await app.close()
  await boot()
  await by('Agent 学习模式').click()
  await expect.poll(() => page.locator('.learn-transcript').evaluate((el) => el.scrollTop)).toBe(1150)
  expect(await modified()).toBe(stamp)
})
test('a map with a failed save can export the current in-memory revision, return safely and retry', async () => {
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await by('插入思维导图').click()
  await expect(by('完成思维导图')).toBeEnabled()
  await app.evaluate(({ ipcMain }) => {
    const f = globalThis as any
    const original = (ipcMain as any)._invokeHandlers.get('saveJournal')
    f.writingError = true
    ipcMain.removeHandler('saveJournal')
    ipcMain.handle('saveJournal', (e, ...rest) => {
      if (f.writingError) throw Error('测试写入失败')
      return original(e, ...rest)
    })
    ipcMain.removeHandler('exportMd')
    ipcMain.handle('exportMd', (_, name, content, kind) => {
      f.exported = { name, content, kind }
      return true
    })
  })
  await field('节点文字').fill('最新导图草稿')
  await expect(by('重试保存')).toBeVisible()
  await expect(by('导出 Markmind 文件')).toBeEnabled({ timeout: 1300 })
  await by('导出 Markmind 文件').click()
  const output = await app.evaluate(() => (globalThis as any).exported)
  expect(output.kind).toBe('map')
  expect(output.content).toContain('最新导图草稿')
  await page.evaluate(() => {
    window.confirm = () => false
  })
  await by('完成思维导图').click()
  await expect(field('节点文字')).toHaveValue('最新导图草稿')
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('完成思维导图').click()
  await expect(field('节点文字')).toHaveCount(0)
  await expect(by('重试保存')).toBeVisible()
  await app.evaluate(() => {
    ;(globalThis as any).writingError = false
  })
  await by('重试保存').click()
  await expect(by('重试保存')).toHaveCount(0)
  expect(
    await page.evaluate(async () => {
      const book = (await window.reader.list()).find((b) => b.title === '潮汐来信')!
      return (await window.reader.journal(book.id)).items?.[0].content
    }),
  ).toContain('最新导图草稿')
})
test('unsaved cast judgments survive a fresh search, opening another entry, a selection lookup and restart', async () => {
  await by('阅读 潮汐来信').click()
  await by('精读').click()
  await by('人物簿').click()
  const name = page.getByLabel('人物、概念或别名'),
    note = page.getByLabel('我的判断')
  await name.fill('父亲')
  await note.fill('已保存的想法')
  await by('记入人物簿').click()
  await by('新查一个条目').click()
  await name.fill('旧桥')
  await note.fill('未保存的推断')
  await by('新查一个条目').click()
  const restore = by('恢复草稿 旧桥')
  await expect(restore).toBeVisible({ timeout: 1400 })
  await restore.click()
  await expect(note).toHaveValue('未保存的推断')
  await by('打开条目 父亲').click()
  await expect(note).toHaveValue('已保存的想法')
  await restore.click()
  await expect(note).toHaveValue('未保存的推断')
  await by('关闭精读').click()
  await choose('.prose', '邮筒')
  await by('选文更多操作').click()
  await by('查人物或概念').click()
  await expect(name).toHaveValue('邮筒')
  await expect(restore).toBeVisible()
  expect(await calls()).toEqual([])
  await app.close()
  await boot()
  await by('阅读 潮汐来信').click()
  await by('精读').click()
  await by('人物簿').click()
  await by('恢复草稿 旧桥').click()
  await expect(page.getByLabel('我的判断')).toHaveValue('未保存的推断')
  await by('记入人物簿').click()
  await expect(by('打开条目 旧桥')).toBeVisible()
  await expect(by('恢复草稿 旧桥')).toHaveCount(0)
})
test('a later cast draft stays hidden on rewind, and recovers after editing an earlier judgment', async () => {
  await by('阅读 潮汐来信').click()
  await page.locator('.chapter-next').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('精读').click()
  await by('人物簿').click()
  const name = page.getByLabel('人物、概念或别名'),
    note = page.getByLabel('我的判断')
  await name.fill('铜铃声')
  await note.fill('只有第二节才知道的线索。')
  await by('关闭精读').click()
  await page.locator('.page-num').click()
  await page.locator('dialog input[name=n]').fill('1')
  await by('前往').click()
  await expect(page.locator('.page-num')).toContainText('1 / 3')
  await by('精读').click()
  await by('人物簿').click()
  const restore = by('恢复草稿 铜铃声')
  await expect(restore).toHaveCount(0)
  await expect(note).toHaveCount(0)
  await name.fill('旧桥')
  await note.fill('第一节的想法')
  await expect(restore).toHaveCount(0)
  await by('关闭精读').click()
  await page.locator('.chapter-next').click()
  await expect(page.locator('.page-num')).toContainText('2 / 3')
  await by('精读').click()
  await by('人物簿').click()
  await expect(restore).toBeVisible({ timeout: 1500 })
  await restore.click()
  await expect(note).toHaveValue('只有第二节才知道的线索。')
  await by('恢复草稿 旧桥').click()
  await expect(note).toHaveValue('第一节的想法')
})
test('re-editing a failed selected question keeps its anchor and unrelated draft', async () => {
  const s = newSpace('船和港口')
  const n = here(s)
  const t = addTurn(n, '灯塔有什么用', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '灯塔帮助小船判断位置。'
  n.draft = '保留普通草稿'
  const failed = addTurn(n, '为什么？', { provider: 'codex', model: '' }, undefined, {
    at: t.id,
    quote: '小船',
    offset: 4,
  })
  failed.state = 'error'
  failed.error = '故障'
  n.draft = '保留普通草稿'
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('重新编辑').click()
  await expect(field('输入问题')).toHaveValue('为什么？')
  await expect(page.locator('.learn-fork-line')).toContainText('小船', { timeout: 1400 })
  await by('发送问题').click()
  await expect.poll(async () => (await calls()).length).toBe(1)
  expect((await calls())[0]).toContain('本轮选文\n小船')
  await expect(field('输入问题')).toHaveValue('保留普通草稿')
})
test('a saved profile is unchanged until explicit update, and draft removal is reversible at confirmation', async () => {
  await by('阅读 潮汐来信').click()
  await by('精读').click()
  await by('人物簿').click()
  const name = page.getByLabel('人物、概念或别名'),
    note = page.getByLabel('我的判断')
  const state = () =>
    page.evaluate(async () => {
      const book = (await window.reader.list()).find((b) => b.title === '潮汐来信')!
      return window.reader.desk(book.id)
    })
  await name.fill('旧桥')
  await note.fill('桥上的灯')
  await by('记入人物簿').click()
  await note.fill('刚想起一条线索')
  await by('新查一个条目').click()
  await expect
    .poll(async () => (await state())?.castDrafts?.[0]?.note, { timeout: 1600 })
    .toBe('刚想起一条线索')
  expect((await state())?.people[0].note).toBe('桥上的灯')
  await by('恢复草稿 旧桥').click()
  await expect(note).toHaveValue('刚想起一条线索')
  await page.evaluate(() => {
    window.confirm = () => false
  })
  await by('丢弃人物簿草稿').click()
  await expect(note).toHaveValue('刚想起一条线索')
  await by('更新条目').click()
  await expect.poll(async () => (await state())?.people[0].note).toBe('刚想起一条线索')
  expect((await state())?.castDrafts).toBeUndefined()
  await note.fill('这是另一条想法')
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('丢弃人物簿草稿').click()
  await expect.poll(async () => (await state())?.castDrafts).toBeUndefined()
  expect((await state())?.people[0].note).toBe('刚想起一条线索')
  await by('打开条目 旧桥').click()
  await expect(note).toHaveValue('刚想起一条线索')
})
test('intro drafts survive shelf, a different space, fresh exploration and restart until a successful start', async () => {
  const existing = newSpace('已有的灯塔问题')
  await page.evaluate((s) => window.reader.saveLearning(s, 0), existing)
  await by('Agent 学习模式').click()
  await by('新探索').click()
  await field('第一个问题').fill('没写完的开场问题')
  await by('添加材料').click()
  await field('材料标题').fill('拟讨论的文章')
  await field('材料正文').fill('这段材料只能在主动发送后交给模型。')
  await by('使用这份材料').click()
  await by('打开画布 已有的灯塔问题').click()
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('没写完的开场问题', { timeout: 1400 })
  await expect(page.locator('.learn-intro')).toContainText('拟讨论的文章')
  await field('第一个问题').fill('离开前最后一次编辑')
  await by('返回书架').click()
  await by('Agent 学习模式').click()
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('离开前最后一次编辑')
  expect(await calls()).toEqual([])
  await app.close()
  await boot()
  await by('Agent 学习模式').click()
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('离开前最后一次编辑')
  await by('添加材料').click()
  await expect(field('材料正文')).toHaveValue('这段材料只能在主动发送后交给模型。')
  await page.keyboard.press('Escape')
  expect(await calls()).toEqual([])
  await by('开始探索').click()
  await expect.poll(async () => (await calls()).length).toBe(1)
  expect((await calls())[0]).toContain('这段材料只能在主动发送后交给模型。')
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('')
  await expect(page.locator('.learn-intro')).not.toContainText('拟讨论的文章')
})
test('intro brought in from the book neither overwrites nor borrows the ordinary first question', async () => {
  await by('Agent 学习模式').click()
  await field('第一个问题').fill('原先首页的问题')
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await choose('.prose', '旧桥')
  await by('选文更多操作').click()
  await by('用选文进入 Agent 学习').click()
  await expect(field('第一个问题')).toHaveValue('')
  await expect(page.locator('.learn-intro')).toContainText('潮汐来信')
  await field('第一个问题').fill('针对这段原文的问题')
  await by('仅用材料开始').click()
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('原先首页的问题', { timeout: 1400 })
  await expect(page.locator('.learn-intro .learn-pill')).toHaveCount(0)
  expect(await calls()).toEqual([])
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('清空首问草稿').click()
  await by('返回阅读').click()
  await by('Agent 学习模式').click()
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('')
})
test('a failed space names its problem while a different space sends normally and retry restores the failed draft', async () => {
  const broken = newSpace('未能写入的港口')
  const healthy = newSpace('正常的灯塔')
  broken.modified = healthy.modified + 100
  await page.evaluate(
    async ([a, b]) => {
      await window.reader.saveLearning(a, 0)
      await window.reader.saveLearning(b, 0)
    },
    [broken, healthy],
  )
  await app.evaluate((_, id) => {
    ;(globalThis as any).broken = id
  }, broken.id)
  await by('Agent 学习模式').click()
  await field('输入问题').fill('请保留这句草稿')
  await expect(page.locator('.learn-error')).toContainText('未能写入的港口')
  await by('切换学习空间').click()
  await page.locator('dialog .learn-item').filter({ hasText: '正常的灯塔' }).click()
  await field('输入问题').fill('来自另一空间的问题')
  await by('发送问题').click()
  await expect.poll(async () => (await calls()).length).toBe(1)
  expect((await calls())[0]).not.toContain('请保留这句草稿')
  await expect(page.locator('.learn-error')).toContainText('未能写入的港口')
  await app.evaluate(() => {
    ;(globalThis as any).broken = undefined
  })
  await by('重试保存').click()
  await expect(by('重试保存')).toHaveCount(0)
  const saved = await page.evaluate(() => window.reader.learning())
  expect(saved.find((s) => s.id === broken.id)?.nodes[0].draft).toBe('请保留这句草稿')
  expect(saved.find((s) => s.id === healthy.id)?.nodes[0].turns[0].state).toBe('done')
})
test('intro remains recoverable when creating its space failed to persist', async () => {
  await by('Agent 学习模式').click()
  await field('第一个问题').fill('暂时存不下的首问')
  await app.evaluate(() => {
    ;(globalThis as any).broken = 'all'
  })
  await by('开始探索').click()
  await expect(by('重试保存')).toBeVisible()
  expect(await calls()).toEqual([])
  await by('新探索').click()
  await expect(field('第一个问题')).toHaveValue('暂时存不下的首问', { timeout: 1400 })
  await app.evaluate(() => {
    ;(globalThis as any).broken = undefined
  })
  await by('重试保存').click()
  await expect(by('重试保存')).toHaveCount(0)
})
test('reviewing a cast citation preserves the rest without another request', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).requests.push(r.prompt)
      e.sender.send('reply', {
        id: r.id,
        delta: JSON.stringify([
          { ref: 1, quote: '旧桥', kind: 'fact', text: '一处地点' },
          { ref: 1, quote: '旧桥', kind: 'guess', text: '另一条判断' },
        ]),
      })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('精读').click()
  await by('人物簿').click()
  await page.getByLabel('人物、概念或别名').fill('旧桥')
  await by('分析变化').click()
  await page.locator('.desk-findings button').first().click()
  await by('精读').click()
  await by('人物簿').click()
  await expect(page.locator('.desk-findings')).toContainText('另一条判断', { timeout: 1400 })
  expect(await calls()).toHaveLength(1)
})
test('matrix keeps simultaneous edits, then undoing a paragraph and a deletion recovers a locked cell', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      ;(globalThis as any).respond = () => {
        e.sender.send('reply', {
          id: r.id,
          delta: JSON.stringify([
            { job: 1, quote: '旧桥', kind: 'fact', text: '原景' },
            { job: 2, quote: '旧桥', kind: 'guess', text: '另一格' },
          ]),
        })
        e.sender.send('reply', { id: r.id, done: true })
      }
    })
  })
  await by('阅读 潮汐来信').click()
  for (const word of ['旧桥', '父亲']) {
    await choose('.prose', word)
    await by('选文更多操作').click()
    await by('加入对读').click()
    if (word === '旧桥') await by('关闭精读').click()
  }
  await by('对照表').click()
  await by('试填前三段').click()
  const first = field('选文 1 · 场景')
  await first.fill('手写场景')
  await app.evaluate(() => (globalThis as any).respond())
  await expect.soft(field('选文 1 · 诉求')).toHaveValue('另一格', { timeout: 1400 })
  await expect(first).toHaveValue('手写场景')
  await by('对读').click()
  await by('移除对读选文 1').click()
  const comment = field('对读总评')
  await comment.pressSequentially('a paragraph')
  await by('撤销上次精读修改').click()
  await expect.soft(comment).toHaveValue('', { timeout: 1000 })
  await by('撤销上次精读修改').click({ timeout: 1500 })
  await expect(page.locator('.desk-row')).toHaveCount(2)
  await by('对照表').click()
  await expect(first).toHaveValue('手写场景')
  await expect(by('解锁第 1 行第 1 列')).toBeVisible()
})
test('first drafts from distinct passages can both be recovered and cleared separately on restart', async () => {
  await by('阅读 潮汐来信').click()
  for (const word of ['旧桥', '父亲']) {
    await choose('.prose', word)
    await by('选文更多操作').click()
    await by('用选文进入 Agent 学习').click()
    await field('第一个问题').fill(word + '的草稿')
    await by('返回阅读').click()
  }
  await app.close()
  await boot()
  await by('Agent 学习模式').click()
  const old = by('恢复首问 旧桥的草稿')
  await expect(old).toBeVisible({ timeout: 1800 })
  await old.click()
  await expect(field('第一个问题')).toHaveValue('旧桥的草稿')
  await expect(page.locator('.learn-intro .learn-pill')).toContainText('潮汐来信')
  await by('恢复首问 父亲的草稿').click()
  await expect(field('第一个问题')).toHaveValue('父亲的草稿')
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await by('清空首问草稿').click()
  await old.click()
  await expect(by('恢复首问 父亲的草稿')).toHaveCount(0)
  expect(await calls()).toEqual([])
})
test('a selection released outside the page and a keyboard range both branch at the right offset', async () => {
  const s = newSpace('分支选文'),
    n = here(s)
  const t = addTurn(n, '灯塔有什么用', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '灯塔帮助小船判断位置。'
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  const p = page.locator('.learn-thread .answer p')
  await expect(p).toHaveText(t.answer)
  for (const action of ['mouse', 'keyboard']) {
    await p.evaluate((p, action) => {
      const text = p.firstChild!
      if (action === 'mouse') p.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      const sel = getSelection()!
      sel.setBaseAndExtent(text, 4, text, 6)
      if (action === 'mouse') window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      else document.dispatchEvent(new Event('selectionchange'))
    }, action)
    await expect(by('从选文分支')).toBeVisible({ timeout: 1400 })
    if (action === 'mouse') {
      await page.keyboard.press('Escape')
      await page.evaluate(() => getSelection()?.removeAllRanges())
      await expect(by('从选文分支')).toHaveCount(0)
    }
  }
  await by('从选文分支').click()
  await expect(page.locator('.learn-fork-line')).toContainText('小船')
  await field('输入问题').fill('选中哪两个字？')
  await by('发送并创建分支').click()
  await expect
    .poll(async () =>
      page.evaluate(async () => (await window.reader.learning())[0].nodes.at(-1)?.origin?.offset),
    )
    .toBe(4)
})
test('scrolling up to inherited history preserves the local reading position across reentry', async () => {
  const s = newSpace('上级记录')
  const root = here(s)
  const t = addTurn(root, '来信', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '港口的灯塔。\n\n'.repeat(60)
  const n = child(s, root.id, { at: t.id }, '分支')
  const u = addTurn(n, '支线', { provider: 'codex', model: '' })
  u.state = 'done'
  u.answer = '我在分支中。\n\n'.repeat(80)
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  const box = page.locator('.learn-transcript')
  const offset = () =>
    box.evaluate((el) =>
      Math.round(el.scrollTop - el.querySelector('.learn-ancestors')!.getBoundingClientRect().height),
    )
  await expect(by('查看上级记录')).toBeVisible()
  await box.evaluate((el) => {
    el.scrollTop = el.querySelector('.learn-ancestors')!.getBoundingClientRect().height + 720
  })
  await expect.poll(offset).toBe(720)
  await by('查看上级记录').click()
  await by('回到当前问题').click()
  await expect.poll(offset, { timeout: 1300 }).toBe(720)
  await by('查看上级记录').click()
  await by('返回书架').click()
  await by('Agent 学习模式').click()
  await expect.poll(offset).toBe(720)
})
test('an excerpt and its multiline question stay together below their own heading', async () => {
  const s = newSpace('摘入笔记'),
    n = here(s)
  const t = addTurn(n, '第一问', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = '旧桥上有邮筒。'
  n.insight = '## 另一条摘录\n\n不同的原文。'
  const u = addTurn(n, '第二问\n邮筒在哪里？', { provider: 'codex', model: '' }, undefined, {
    at: t.id,
    quote: '旧桥',
    offset: 0,
  })
  u.answer = '它在桥上。'
  u.state = 'done'
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  await page.getByRole('button', { name: '摘入笔记', exact: true }).last().click()
  expect(await field('我的笔记').inputValue()).toContain('## 第二问\n\n第二问\n邮筒在哪里？\n\n> 旧桥\n\n**')
})
test('deleting a mind map branch keeps keyboard focus and command-Z restores it with its children', async () => {
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await by('插入思维导图').click()
  await by('添加子节点').click()
  await field('节点文字').fill('小船')
  await by('添加子节点').click()
  await field('节点文字').fill('船桨')
  await page.evaluate(() => {
    window.confirm = () => true
  })
  const boat = page.locator('.map-node').filter({ hasText: '小船' })
  await boat.click()
  await page.keyboard.press('Delete')
  await expect(boat).toHaveCount(0)
  await expect(page.locator('.map-root')).toBeFocused({ timeout: 1500 })
  await page.keyboard.press('Meta+z')
  await expect(boat).toBeFocused()
  await expect(page.locator('.map-node')).toHaveCount(3)
})
test('a confirmed material excerpt can be reused for a short follow-up but never bypasses always-preview', async () => {
  const s = newSpace('长材料'),
    n = here(s)
  addMaterial(s, n, { title: '风和潮水', text: '船夫听见了铜铃声。'.repeat(25000) })
  await page.evaluate((s) => window.reader.saveLearning(s, 0), s)
  await by('Agent 学习模式').click()
  const box = field('输入问题')
  const ask = async (q: string) => {
    await box.fill(q)
    await box.press('Enter')
  }
  await ask('请介绍')
  await by('确认发送').click()
  await expect(page.locator('.learn-thread .answer')).toContainText('灯塔')
  await ask('还有呢')
  await expect.poll(async () => (await calls()).length, { timeout: 2000 }).toBe(2)
  await by('模型设置').click()
  await page.getByText('发送前总是预览', { exact: true }).click()
  await by('完成').click()
  await ask('更多呢')
  await expect(by('确认发送')).toBeVisible()
  expect(await calls()).toHaveLength(2)
})
test('a folded map reached by citation keeps its selection visible when choosing a sibling or adding a child', async () => {
  await by('阅读 潮汐来信').click()
  await expect(page.locator('.prose')).toContainText('旧桥')
  await by('笔记').click()
  await by('插入思维导图').click()
  await by('添加子节点').click()
  await field('节点文字').fill('同级')
  await choose('.prose', '旧桥')
  await by('拖入当前图').dragTo(page.locator('.map-root'), { timeout: 2400 })
  const cited = page.locator('.map-node').filter({ hasText: '旧桥' })
  await expect(cited).toBeVisible()
  await by('折叠分支').click()
  await expect(cited).toHaveCount(0)
  await by('完成思维导图').click()
  await by('返回书架').click()
  await by('阅读 潮汐来信').click()
  await page.locator('.linked-pin').first().hover()
  await page.locator('.linked-hint button').filter({ hasText: '导图' }).first().click()
  await expect(cited).toBeVisible()
  const sibling = page.locator('.map-node').filter({ hasText: '同级' })
  await sibling.click()
  await expect(sibling).toBeVisible({ timeout: 1500 })
  await by('添加子节点').click()
  await field('节点文字').fill('新的分支')
  await expect(page.locator('.map-node').filter({ hasText: '新的分支' })).toBeVisible()
  await cited.dblclick()
  await expect(page.locator('.map-cluster input')).toBeFocused({ timeout: 1600 })
  await expect(by('定位节点原文')).toBeVisible()
})

test('node text retains focus through undo, backspace edits only the label', async () => {
  await by('阅读 潮汐来信').click()
  await by('笔记').click()
  await by('插入思维导图').click()
  await by('添加子节点').click()
  const label = field('节点文字')
  await label.fill('水手')
  await page.locator('.map-root').click()
  await page.locator('.map-node').filter({ hasText: '水手' }).click()
  await label.fill('水手长')
  await label.press('Meta+z')
  await expect(label).toBeFocused()
  await expect(label).toHaveValue('水手')
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await expect(page.locator('.map-node')).toHaveCount(2)
  await expect(label).toHaveValue('水')
})
