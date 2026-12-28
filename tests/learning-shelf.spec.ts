import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { addMaterial, addTurn, child, here, learningUrl, newSpace, type Space } from '../src/core/learning'

const folders = new FixtureFolders()
let app: ElectronApplication, page: Page, root: string
const failures: string[] = []
const by = (name: string) => page.getByRole('button', { name, exact: true }).first()
const field = (name: string) => page.getByRole('textbox', { name, exact: true })
const shot = async (name: string) => {
  mkdirSync('artifacts', { recursive: true })
  await page.screenshot({
    path: resolve('artifacts/shelf-' + name + '.png'),
    scale: 'css',
    animations: 'disabled',
  })
}
const size = (w: number, h: number) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const save = (s: object) => page.evaluate((s) => window.reader.saveLearning(s as any, 0), s)
const calls = () => app.evaluate(() => (globalThis as any).asked as string[])
async function launch(env: Record<string, string> = {}) {
  app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, LANG: 'zh_CN.UTF-8', ...env },
  })
  page = await app.firstWindow()
  page.on('pageerror', (err) => failures.push(err.message))
  await expect(by('导入书籍')).toBeVisible({ timeout: 20000 })
  await app.evaluate(({ ipcMain }) => {
    const asked: string[] = []
    ;(globalThis as any).asked = asked
    ipcMain.removeHandler('ask')
    ipcMain.handle('ask', (e, r) => {
      asked.push(r.prompt)
      e.sender.send('reply', { id: r.id, delta: '**模拟回答** ' + r.prompt.split('\n本轮问题\n').at(-1) })
      e.sender.send('reply', { id: r.id, done: true })
    })
  })
  await size(1440, 900)
}
test.beforeEach(async () => {
  root = folders.make('yb-shelf-')
  await launch()
})
test.afterEach(async () => {
  if (app) await app.close().catch(() => {})
  folders.clean()
  expect(failures.splice(0)).toEqual([])
})
function talk(name: string): Space {
  const s = newSpace(name)
  const t = addTurn(here(s), name + '是什么？', { provider: 'codex', model: '' })
  t.state = 'done'
  t.answer = name + '的说明。'
  return s
}
const enter = () => by('Agent 学习模式').click()

test('a canvas saved in a removed view opens beside its map, and source reading only covers the map', async () => {
  const s = talk('旧画布')
  addMaterial(s, here(s), { title: '港口', text: '船夫听见了铜铃声。' })
  child(s, here(s).id, { at: here(s).turns[0].id }, '分支')
  await save({ ...s, view: 'compare' })
  await enter()
  await expect(page.locator('.learn-node')).toHaveCount(2)
  await expect(page.getByRole('navigation', { name: '切换视图' })).toHaveCount(0)
  for (const name of ['导图并排', '大纲对谈', '双页对读']) await expect(by(name)).toHaveCount(0)
  await by('切换到 旧画布').click()
  await by('查看原文').click()
  await expect(page.locator('.learn-paper')).toContainText('铜铃声')
  await expect(page.locator('.learn-node')).toHaveCount(0)
  await by('返回导图').click()
  await expect(page.locator('.learn-node')).toHaveCount(2)
  await by('专注对谈').click()
  await by('查看原文').click()
  await expect(page.locator('.learn-paper')).toBeVisible()
  await by('返回书架').click()
  await enter()
  await expect(page.locator('.learn-node')).toHaveCount(2)
})
test('leaving source reading for a question without one keeps the map from being covered later', async () => {
  const s = talk('起点')
  const n = here(s)
  child(s, n.id, { at: n.turns[0].id }, '有上级的分支')
  await save(s)
  await enter()
  await by('切换到 有上级的分支').click()
  await by('查看原文').click()
  await expect(page.locator('.learn-source')).toBeVisible()
  await page.locator('.learn-path').getByRole('button', { name: '起点' }).click()
  await expect(page.locator('.learn-node')).toHaveCount(2)
  await by('切换到 有上级的分支').click()
  await expect(by('查看原文')).toBeVisible()
  await expect(page.locator('.learn-node')).toHaveCount(2)
})
test('a question without a source can still be read beside another conversation', async () => {
  await save(talk('另一条对谈'))
  await save(talk('当前问题'))
  await enter()
  await by('对照其他对谈').click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /另一条对谈/ })
    .click()
  await expect(page.locator('.learn-source')).toContainText('另一条对谈的说明。')
  await by('返回导图').click()
  await expect(page.locator('.learn-node')).toHaveCount(1)
})
test('a question without a source has nothing to show on the left but its map', async () => {
  await save(talk('单独的问题'))
  await enter()
  await expect(page.locator('.learn-node')).toHaveCount(1)
  await expect(by('查看原文')).toHaveCount(0)
})

const side = () => page.getByRole('complementary', { name: '学习画布' })
const items = () =>
  side()
    .locator('[data-row]')
    .evaluateAll((rows) =>
      rows.map((r) => '  '.repeat(Number(r.getAttribute('data-depth'))) + r.getAttribute('data-row')),
    )
async function menu(row: string, action: string) {
  await side()
    .getByRole('button', { name: '管理 ' + row, exact: true })
    .click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}
async function fill(label: string, value: string) {
  await field(label).fill(value)
  await field(label).press('Enter')
}
async function shelf() {
  for (const name of ['一战', '英国政治', '不成文法']) await save(talk(name))
  await enter()
  await expect(side()).toBeVisible()
}
test('every canvas is listed, folders nest, and filing survives a restart without editing a canvas', async () => {
  await shelf()
  expect(await items()).toEqual(['不成文法', '英国政治', '一战'])
  const before = await page.evaluate(() => window.reader.learning())
  await by('新建文件夹').click()
  await fill('文件夹名称', '政治')
  await menu('政治', '新建子文件夹')
  await fill('文件夹名称', '英国')
  expect(await items()).toEqual(['政治', '  英国', '不成文法', '英国政治', '一战'])
  await menu('不成文法', '移动到…')
  await page.locator('dialog').getByRole('button', { name: '英国', exact: true }).click()
  await side().locator('[data-row="英国政治"]').dragTo(side().locator('[data-row="政治"]'))
  await expect.poll(items).toEqual(['政治', '  英国', '    不成文法', '  英国政治', '一战'])
  await shot('tree')
  await by('折叠 政治').click()
  await expect.poll(items).toEqual(['政治', '一战'])
  await by('返回书架').click()
  const after = await page.evaluate(() => window.reader.learning())
  const stamp = (list: Space[]) => list.map((s) => [s.nodes[0].name, s.modified]).sort()
  // Opening the most recent canvas on entry is the only thing that touched one.
  expect(stamp(after).filter(([name]) => name !== '不成文法')).toEqual(
    stamp(before).filter(([name]) => name !== '不成文法'),
  )
  await app.close()
  await launch()
  await enter()
  await expect.poll(items).toEqual(['政治', '一战'])
  await by('展开 政治').click()
  await expect.poll(items).toEqual(['政治', '  英国', '    不成文法', '  英国政治', '一战'])
})
test('folders move, rename and delete without losing a canvas or entering themselves', async () => {
  await shelf()
  await by('新建文件夹').click()
  await fill('文件夹名称', '甲')
  await menu('甲', '新建子文件夹')
  await fill('文件夹名称', '乙')
  await menu('一战', '移动到…')
  await page.locator('dialog').getByRole('button', { name: '乙', exact: true }).click()
  await menu('甲', '移动到…')
  await expect(page.locator('dialog').getByRole('button', { name: '乙', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await side().locator('[data-row="甲"]').dragTo(side().locator('[data-row="乙"]'))
  expect(await items()).toEqual(['甲', '  乙', '    一战', '不成文法', '英国政治'])
  await menu('乙', '重命名')
  await fill('文件夹名称', '历史')
  await menu('甲', '删除文件夹')
  await expect.poll(items).toEqual(['历史', '  一战', '不成文法', '英国政治'])
  await menu('一战', '移动到…')
  await page.locator('dialog').getByRole('button', { name: '最外层', exact: true }).click()
  await menu('历史', '删除文件夹')
  await expect.poll(async () => (await items()).sort()).toEqual(['一战', '不成文法', '英国政治'].sort())
})
test('canvases open, rename and archive from the list, and the current one is marked', async () => {
  await shelf()
  await by('打开画布 一战').click()
  await expect(page.locator('.learn-thread .learn-subject')).toContainText('一战')
  await expect(by('打开画布 一战')).toHaveAttribute('aria-current', 'true')
  await menu('一战', '重命名')
  await fill('画布名称', '第一次世界大战')
  await expect(by('打开画布 第一次世界大战')).toBeVisible()
  await expect(page.locator('.learn-title')).toContainText('第一次世界大战')
  await menu('第一次世界大战', '归档')
  await expect(field('第一个问题')).toBeVisible()
  expect((await items()).sort()).toEqual(['不成文法', '英国政治'].sort())
  await by('已归档 1').click()
  await page.locator('dialog').getByRole('button', { name: '恢复 第一次世界大战' }).click()
  await page.keyboard.press('Escape')
  await expect(by('打开画布 第一次世界大战')).toBeVisible()
  await expect(side().getByRole('button', { name: /^已归档/ })).toHaveCount(0)
})
test('the list can be hidden, remembers it, and floats above the map in a narrow window', async () => {
  await shelf()
  await by('收起画布栏').click()
  await expect(side()).toHaveCount(0)
  await by('返回书架').click()
  await app.close()
  await launch()
  await enter()
  await expect(page.locator('.learn-node')).toHaveCount(1)
  await expect(side()).toHaveCount(0)
  await by('显示画布栏').click()
  await expect(side()).toBeVisible()
  const map = () => page.locator('.learn-nav').boundingBox()
  await size(820, 580)
  await expect(side()).toHaveCount(0)
  const box = (await map())!
  await by('显示画布栏').click()
  await expect(side()).toBeVisible()
  expect((await map())!.x).toBe(box.x)
  await shot('narrow')
  await by('打开画布 英国政治').click()
  await expect(side()).toHaveCount(0)
  await expect(field('输入问题')).toBeInViewport()
  await size(1440, 900)
  await expect(side()).toBeVisible()
})
test('a damaged saved list of folders still shows every canvas', async () => {
  const s = talk('还在')
  await save(s)
  await page.evaluate(
    (id) =>
      window.reader.setting('learningTree', {
        folders: [
          { id: 'x', name: '甲', parent: 'y' },
          { id: 'y', name: '乙', parent: 'x' },
        ],
        places: { [id]: 'gone' },
      }),
    s.id,
  )
  await app.close()
  await launch()
  await enter()
  await expect
    .poll(async () => (await items()).map((x) => x.trim()).sort())
    .toEqual(['乙', '甲', '还在'].sort())
})
test('Enter saves a topic title once and leaves the dialog closed', async () => {
  await save(talk('原标题'))
  await enter()
  await by('重命名问题').press('Enter')
  await fill('问题标题', '新标题')
  await expect(page.locator('.learn-title')).toContainText('新标题')
  await expect(page.locator('dialog')).toHaveCount(0)
})

// A stand-in for ~/bin/kmap that never touches the real vault: `learned` moves
// a concept to the finished group and puts whatever waited on it up next.
const row = (id: string, more: object = {}) => ({
  id,
  label: id,
  status: 'mapped',
  summary: id + '的一句话简介',
  unlocks: 0,
  studied: null,
  missing: [],
  left: 0,
  talks: [],
  ...more,
})
const stub = `#!${process.execPath}
const fs = require('node:fs')
const at = (name) => __dirname + '/' + name
const args = process.argv.slice(2)
if (fs.existsSync(at('kmap.down'))) {
  console.error('kmap: 笔记库读不到')
  process.exit(2)
}
const map = JSON.parse(fs.readFileSync(at('kmap.json'), 'utf8'))
if (args[0] === 'learned') {
  fs.writeFileSync(at('kmap.log'), JSON.stringify(args))
  const id = args.at(-1)
  for (const g of map.results) {
    const found = [...g.ready, ...g.waiting].find((x) => x.id === id)
    if (!found) continue
    const rest = [...g.ready, ...g.waiting].filter((x) => x !== found)
    for (const x of rest) x.missing = x.missing.filter((m) => m !== id)
    g.ready = rest.filter((x) => !x.missing.length && !x.left)
    g.waiting = rest.filter((x) => x.missing.length || x.left)
    g.done.push({ ...found, status: 'learned', missing: [] })
  }
  fs.writeFileSync(at('kmap.json'), JSON.stringify(map))
} else console.log(JSON.stringify(map))
`
async function kmap(goals: object[]) {
  const file = join(root, 'kmap.cjs')
  writeFileSync(join(root, 'kmap.json'), JSON.stringify({ incomplete: false, results: goals }))
  writeFileSync(file, stub)
  chmodSync(file, 0o700)
  await app.close()
  await launch({ MARGINALIA_KMAP: file })
}
const politics = (talks: string[] = []) => ({
  goal: '看懂英国政治',
  ready: [
    row('代议民主', { unlocks: 10 }),
    row('不成文法', { status: 'learning', studied: '2026-12-26', unlocks: 2, talks }),
    row('光荣革命'),
    row('选区'),
  ],
  waiting: [row('议会主权', { missing: ['代议民主'] }), row('英国政治', { left: 5 })],
  done: [row('民主', { status: 'known' })],
})
const next = () => page.getByRole('region', { name: '下一步学什么' })
const marked = () =>
  existsSync(join(root, 'kmap.log')) ? JSON.parse(readFileSync(join(root, 'kmap.log'), 'utf8')) : undefined
const learningList = () => page.evaluate(() => window.reader.learning())

test('without a readable map or a goal the start page and the toolbar look as before', async () => {
  await enter()
  await expect(field('第一个问题')).toBeVisible()
  await expect(next()).toHaveCount(0)
  await expect(by('知识地图')).toHaveCount(0)
  await kmap([])
  await enter()
  await expect(field('第一个问题')).toBeVisible()
  await page.waitForTimeout(600)
  await expect(next()).toHaveCount(0)
  await expect(by('知识地图')).toHaveCount(0)
})
test('the start page offers three concepts per goal and fills in a question without sending it', async () => {
  await kmap([politics()])
  await enter()
  await expect(next()).toContainText('看懂英国政治')
  await expect(next().getByRole('button', { name: /^开始学 / })).toHaveCount(3)
  await expect(by('开始学 代议民主')).toContainText('学完能解锁 10 个')
  await expect(by('开始学 不成文法')).toContainText('学过，还没说会了')
  await shot('next')
  await field('第一个问题').fill('我自己写到一半的问题')
  await by('开始学 代议民主').click()
  await expect(field('第一个问题')).toHaveValue(/「代议民主」/)
  await expect(field('第一个问题')).toBeFocused()
  await expect(page.locator('.learn-input')).toContainText('知识地图 · 代议民主')
  await expect(by('恢复首问 我自己写到一半的问题')).toBeVisible()
  expect(await calls()).toEqual([])
  await by('开始探索').click()
  await expect.poll(async () => (await calls()).length).toBe(1)
  await expect.poll(async () => (await learningList())[0].nodes[0].concept).toBe('代议民主')
  expect(marked()).toBeUndefined()
  await expect(by('打开画布 代议民主')).toBeVisible()
})
test('saying a concept is known appears once understood, writes back and shows what opened up', async () => {
  await kmap([politics()])
  await enter()
  await by('开始学 代议民主').click()
  await by('开始探索').click()
  await expect(page.locator('.learn-thread')).toContainText('模拟回答')
  await expect(by('标为会了 代议民主')).toHaveCount(0)
  await by('标为弄懂').click()
  await by('标为会了 代议民主').click()
  await expect(page.getByRole('status').filter({ hasText: '现在可以学：议会主权' })).toBeVisible()
  await expect(by('标为会了 代议民主')).toHaveCount(0)
  const [s] = await learningList()
  expect(marked()).toEqual(['learned', '--talk=' + learningUrl(s.id, s.nodes[0].id), '--', '代议民主'])
  await by('知识地图').click()
  const dialog = page.getByRole('dialog', { name: '知识地图' })
  await expect(dialog.getByRole('group', { name: '已经会了' })).toContainText('代议民主')
  await expect(dialog.getByRole('group', { name: '现在可以学' })).toContainText('议会主权')
  await expect(dialog.getByRole('group', { name: '还差前置' })).toContainText('下面还有 5 个没学完')
  await shot('map')
})
test('a failed write-back says so and keeps the button', async () => {
  await kmap([politics()])
  await enter()
  await by('开始学 光荣革命').click()
  await by('开始探索').click()
  await expect(page.locator('.learn-thread')).toContainText('模拟回答')
  await by('标为弄懂').click()
  await expect(by('标为会了 光荣革命')).toBeVisible()
  writeFileSync(join(root, 'kmap.down'), '')
  await by('标为会了 光荣革命').click()
  await expect(page.getByRole('status').filter({ hasText: '笔记库读不到' })).toBeVisible()
  await expect(by('标为会了 光荣革命')).toBeEnabled()
  await expect(by('重新打开')).toBeVisible()
})
test('inside a canvas a concept can join it or start its own, and a past conversation is reopened', async () => {
  const s = talk('不成文法是什么')
  await save(s)
  await save(talk('当前画布'))
  await kmap([politics([learningUrl(s.id, s.nodes[0].id)])])
  await enter()
  await expect(page.locator('.learn-title')).toContainText('当前画布')
  await by('知识地图').click()
  await by('把 光荣革命 加到这张画布').click()
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(page.locator('.learn-node')).toHaveCount(2)
  await expect(field('输入问题')).toHaveValue(/「光荣革命」/)
  await expect(by('切换到 光荣革命')).toBeVisible()
  await by('知识地图').click()
  await by('为 代议民主 开新画布').click()
  await expect(field('第一个问题')).toHaveValue(/「代议民主」/)
  await by('知识地图').click()
  await page.getByRole('dialog').getByRole('button', { name: '回到 不成文法 的对谈' }).click()
  await expect(page.locator('.learn-title')).toContainText('不成文法是什么')
  await expect(page.locator('.learn-thread')).toContainText('知识地图 · 不成文法')
  expect(await calls()).toEqual([])
})
