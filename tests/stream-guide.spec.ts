import { test, expect, _electron as electron } from '@playwright/test'
import { join, resolve } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { FixtureFolders } from './fixture-folders'

test('快速导读从首节开读，后台续写时可标记、提问、展开，书架能返回同一任务', async () => {
  const fixtures = new FixtureFolders()
  const root = fixtures.make('stream-guide-')
  const dir = join(root, '.claude', 'services', 'book-translate')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, '.env'),
    'DEFAULT_MODEL=deepseek/deepseek-local-test\nOPENROUTER_API_KEY=non-live-local-test\n',
  )
  const file = join(root, '潮声练习.txt')
  writeFileSync(
    file,
    '第一章 水道\n' + '雾遮住港口时，汽船听见三声短笛，转向东侧的浮标，再次对照航线。'.repeat(2400),
  )
  const app = await electron.launch({
    args: [resolve('.'), '--mute-audio'],
    env: { ...process.env, MARGINALIA_TEST: root, HOME: root, LANG: 'zh_CN.UTF-8' },
  })
  const p = await app.firstWindow()
  const by = (name: string) => p.getByRole('button', { name, exact: true }).first()
  const alerts: string[] = []
  p.on('pageerror', (e) => alerts.push(e.message))
  try {
    await by('导入书籍').waitFor()
    await app.evaluate(({ dialog, ipcMain }, file) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file],
      })) as typeof dialog.showOpenDialog
      ipcMain.removeHandler('modelCatalog')
      ipcMain.handle('modelCatalog', () => [])
      const release: Array<() => void> = []
      ;(globalThis as any).releaseStream = () => release.splice(0).forEach((fn) => fn())
      let first = true
      globalThis.fetch = async (_, options) => {
        const { model, messages } = JSON.parse(String(options?.body))
        if (model !== 'deepseek/deepseek-local-test') throw Error('only the isolated transport is allowed')
        const prompt: string = messages[0].content
        const send = (data: unknown) =>
          new Response(
            JSON.stringify({
              model,
              choices: [
                {
                  finish_reason: 'stop',
                  message: { content: typeof data === 'string' ? data : JSON.stringify(data) },
                },
              ],
            }),
          )
        const pieces = prompt.split('\n')
        if (prompt.startsWith('页边·拆书分析')) {
          const part = Number(prompt.match(/"part":(\d+)/)?.[1])
          const rounds = Array.from({ length: 12 }, (_, i) => '如何辨认第 ' + part + ' 组航标 ' + (i + 1))
          return send({ summary: '雾里航行', weight: 3, topics: [{ title: '水道', rounds }] })
        }
        if (prompt.startsWith('页边·全书统筹'))
          return send({ summary: '港口如何辨别方向', style: '故事线', glossary: [] })
        if (prompt.startsWith('页边·阅读问答')) return send('汽船再次对照航线。[1]')
        if (prompt.startsWith('页边·深入展开')) {
          const { units } = JSON.parse(pieces.at(-1)!)
          return send({
            items: units.map((u: { id: string }) => ({
              id: u.id,
              title: '辨别声音',
              text: '船员通过三声短笛判断位置。',
              sources: [1],
            })),
          })
        }
        if (prompt.startsWith('页边·逐章写作')) {
          const { outline, target } = JSON.parse(pieces.at(-2)!)
          const { sources } = JSON.parse(pieces.at(-1)!)
          return send({
            rounds: outline.map(() => ({
              blocks: [
                {
                  title: '港口的声音',
                  text: '三声短笛提示了船只转向的时机。'
                    .repeat(320)
                    .slice(0, Math.floor(target / outline.length)),
                  refs: [sources[0].id],
                },
              ],
            })),
          })
        }
        if (prompt.startsWith('页边·独立审校')) {
          const info = JSON.parse(pieces.at(-2)!)
          if (info.draft?.rounds || info.manuscripts) {
            if (first && info.draft?.rounds?.length === 1) first = false
            else await new Promise<void>((ready) => release.push(ready))
          }
          return send(
            info.manuscripts
              ? { reviews: info.manuscripts.map((m: { id: number }) => ({ id: m.id, ok: true })) }
              : { ok: true },
          )
        }
        throw Error('unexpected request')
      }
    }, file)
    await by('导入书籍').click()
    await by('阅读 潮声练习').click()
    await by('Agent 阅读模式').click()
    await by('DeepSeek').click()
    await by('分析本书').click()
    await expect(by('20%')).toHaveAttribute('aria-pressed', 'true')
    await by('10%').click()
    await expect(by('10%')).toHaveAttribute('aria-pressed', 'true')
    await by('5%').click()
    await expect(by('5%')).toHaveAttribute('aria-pressed', 'true')
    await by('生成全书').click()
    const rows = p.locator('[data-guide-round]')
    await expect(rows).toHaveCount(1)
    await expect(by('暂停生成')).toBeVisible()
    await by('拆书方案').click()
    const clock = p.locator('.guide-clock')
    await expect(clock).toContainText('本轮耗时')
    await clock.locator('summary').click()
    await expect(clock.getByRole('table')).toContainText('审校')
    await expect(clock).toContainText('新内容首次可读')
    await by('阅读已审小节').click()
    await expect(rows).toHaveCount(1)
    const mark = rows.first().locator('.gp-mark').first()
    await mark.click()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await by('提问').click()
    await p.getByLabel('向本节提问').fill('汽船听到鸣笛后又做了什么？')
    await by('发送提问').click()
    await expect(p.locator('.guide-side .answer')).toContainText('再次对照航线')
    await by('关闭侧栏').click()
    await by('书架').click()
    await expect(p.locator('.shelf-generation')).toContainText('潮声练习')
    await p.locator('.shelf-generation').click()
    await expect(rows).toHaveCount(1)
    await by('深入展开本节').click()
    await by('确认展开').click()
    await expect(rows.first()).toContainText('船员通过三声短笛判断位置')
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await app.evaluate(() => (globalThis as any).releaseStream())
    await expect(by('暂停生成')).toHaveCount(0)
    await expect(rows).toHaveCount(6)
    await expect(rows.first()).toContainText('船员通过三声短笛判断位置')
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await by('阅读笔记').click()
    await expect(p.locator('.guide-side')).toContainText('汽船听到鸣笛后又做了什么？')
    await by('关闭侧栏').click()
    await by('拆书方案').click()
    await expect(clock).toContainText('上轮耗时')
    await clock.locator('summary').click()
    await expect(clock.getByRole('table')).toContainText('写作')
    expect(alerts).toEqual([])
  } finally {
    await app.close()
    fixtures.clean()
  }
})
