import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { copyFile, rename, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { FixtureFolders } from './fixture-folders'
import { Library } from '../src/main/library'
import { DesktopDiscussion } from '../src/main/desktop'
import { parseReaderUrl } from '../src/core/links'
import type { Guide } from '../src/core/guide'
import type { Book, IndexEntry } from '../src/core/types'
import type { Toc, Volume } from '../src/ui/volume'
import { JSDOM } from 'jsdom'
import { Catalog, chapterRange as resolve } from '../src/ui/volume'
import { guideChapters, guidePassages } from '../src/core/guide-source'

const fixtures = new FixtureFolders()
afterEach(() => fixtures.clean())

const volume = (entries: IndexEntry[], toc: Toc[] = []) =>
  ({
    sections: entries,
    toc,
    known: new Set(entries.map((e) => e.section)),
  }) as unknown as Volume
const parts = (texts: string[]) =>
  texts.map((text, section) => ({ text, title: '第 ' + (section + 1) + ' 节', section }))

test('guide sources respect TOC anchors, nested volumes and chapter boundaries in shared spine files', async () => {
  const texts = ['版权信息', '第一章 🐟\n一节正文', '延伸\n第二章 鱼群\n日落', '注释']
  const entries = parts(texts)
  const toc: Toc[] = [
    { section: 0, title: '版权信息', depth: 0 },
    { section: 1, title: '第一卷', depth: 0 },
    { section: 1, title: '第一章 🐟', depth: 1 },
    { section: 1, start: 7, anchor: 'topic', title: '一节', depth: 2 },
    { section: 2, start: 3, anchor: 'b', title: '第二章 鱼群', depth: 1 },
    { section: 3, title: '注释', depth: 0 },
  ]
  const chapters = await guideChapters(volume(entries, toc), resolve)
  assert.deepEqual(
    chapters.map((c) => [c.title, c.first, c.from, c.last, c.to]),
    [
      ['第一章 🐟', 1, 0, 2, 3],
      ['第二章 鱼群', 2, 3, 2, undefined],
    ],
  )
  assert.deepEqual(
    guidePassages(chapters[0], entries).map((r) => [r.section, r.start, r.end, r.text]),
    [
      [1, 0, texts[1].length, texts[1]],
      [2, 0, 3, '延伸\n'],
    ],
  )
  assert.equal(guidePassages(chapters[1], entries)[0].text, '第二章 鱼群\n日落')
  assert.equal(chapters[0].chars, 10)
  assert.equal(chapters[0].id, 'c1')
})

test('fallback handles chapter lines without a TOC, page runs, markdown titles and blank scans', async () => {
  const entries = parts(['第一章 晨雾\n风平浪静。\n第二章 暮色\n点亮航灯。', '渔船回家。'])
  const chapters = await guideChapters(volume(entries), resolve)
  assert.deepEqual(
    chapters.map((c) => c.title),
    ['第一章 晨雾', '第二章 暮色'],
  )
  assert.deepEqual(
    guidePassages(chapters[1], entries).map((r) => r.text),
    ['第二章 暮色\n点亮航灯。', '渔船回家。'],
  )
  const md = parts(['晨雾\n风平浪静。', '暮色\n点亮航灯。']).map((e) => ({ ...e, title: e.text.slice(0, 2) }))
  assert.deepEqual(
    (await guideChapters(volume(md), resolve)).map((c) => c.title),
    ['晨雾', '暮色'],
  )
  const pages = parts(Array.from({ length: 200 }, () => '都是没有标题的正文。'.repeat(60)))
  const groups = await guideChapters(volume(pages), resolve)
  assert.ok(groups.length > 1 && groups.length < 20)
  assert.deepEqual(
    groups.flatMap((g) => guidePassages(g, pages).map((p) => p.section)),
    pages.map((p) => p.section),
  )
  await assert.rejects(guideChapters(volume(parts(['', '  '])), resolve), /文字|识别/)
  assert.throws(() => guidePassages({ ...chapters[0], from: 500 }, entries))
  assert.throws(() => guidePassages({ ...chapters[0], last: 4 }, entries))
})

async function fixture(texts = ['第一章 起雾\n黄昏时，水面起了雾。', '第二章 归航\n铜铃响了。']) {
  const dir = fixtures.make('guide-folder-')
  const db = new Library(join(dir, 'profile'))
  const file = join(dir, '灯塔.pdf')
  writeFileSync(file, '%PDF-1.4\nLighthouse')
  const book = await db.ingest(file)
  const b = db.change(book.id, { title: '灯塔 / 海岸', count: texts.length, indexed: texts.length })
  const entries = parts(texts)
  db.index(book.id, entries)
  const sources = await guideChapters(volume(entries), resolve)
  const guide: Guide = {
    book: b.id,
    title: b.title,
    choice: { provider: 'claude', model: 'opus' },
    chapters: sources.map((source) => ({ source })),
    marks: [],
    turns: [],
    updated: 1,
  }
  const seen: string[] = []
  const desktop = new DesktopDiscussion(
    db,
    async (s, d) => {
      await copyFile(s, d)
      await utimes(d, statSync(s).atime, statSync(s).mtime)
    },
    async () => {
      throw Error('不应启动外部程序')
    },
    async (path) => {
      seen.push(path)
    },
  )
  const root = join(db.root, '桌面讨论')
  return { db, book, guide, desktop, root, seen, entries }
}
const read = (...names: string[]) => readFileSync(join(...names), 'utf8')

test('opt-in guide materializes private chapters, keeps desktop choice and exports only book content', async (t) => {
  const { db, book, guide, desktop, root, seen, entries } = await fixture()
  t.after(() => db.close())
  assert.ok(!existsSync(root))
  await desktop.syncGuide(guide)
  assert.deepEqual(seen, [])
  const dir = join(root, readdirSync(root)[0])
  assert.ok(existsSync(join(dir, '原书.pdf')))
  assert.match(read(dir, '正文.txt'), /水面起了雾/)
  assert.doesNotMatch(read(dir, '当前位置.md'), /yebian:/)
  assert.match(read(dir, '目录.md'), /第二章 归航/)
  const names = readdirSync(join(dir, '原文')).sort()
  assert.equal(names.length, 2)
  const first = join(dir, '原文', names[0])
  const stamp = statSync(first).ino
  assert.match(read(first), /水面起了雾/)
  assert.doesNotMatch(read(first), /铜铃/)
  assert.equal(statSync(first).mode & 0o777, 0o400)
  await desktop.open({ book: book.id, target: 'finder', position: { section: 1, start: 0, end: 3 } })
  assert.deepEqual(seen, [dir])
  const card = read(dir, '当前位置.md')
  const c = guide.chapters[0]
  guide.overview = { summary: '两个信号', style: '故事线', glossary: ['雾'] }
  c.plan = {
    weight: 1,
    budget: 287,
    summary: '起雾的前因',
    topics: [{ title: '渔船', rounds: ['水面看不清怎么办？'] }],
  }
  await desktop.syncGuide(guide)
  assert.match(read(dir, 'Agent版', '拆书方案.md'), /287/)
  assert.match(read(dir, 'Agent版', '拆书方案.md'), /水面看不清怎么办/)
  assert.match(read(dir, 'Agent版', '全书概览.md'), /两个信号/)
  const p = { ...entries[0], text: '水面起了雾', start: 11, end: 16 }
  c.rounds = [
    {
      id: 'r1',
      title: '海上起雾',
      topic: '渔船',
      blocks: [{ title: '浓雾', text: '船看不清岸。', refs: [p] }],
      concepts: [{ name: '能见度', kind: 'new', meaning: '人眼能看多远' }],
    },
  ]
  const f = {
    chapter: c.source.id,
    round: 'r1',
    title: '私有笔记',
    text: '这是一段私人讨论',
    refs: [p],
    created: 1,
    key: '私人标记',
  }
  guide.marks = [f]
  guide.turns = [
    { ...f, id: 'q', question: '私人问题', answer: '私人答案', model: 'opus', context: '私人上下文' },
  ]
  await desktop.syncGuide(guide, 0)
  guide.position = { chapter: c.source.id, round: 'r1', offset: 0.3 }
  await desktop.syncGuide(guide, 'progress')
  const n = readdirSync(join(dir, 'Agent版')).find((a) => a.includes('起雾'))!
  const body = read(dir, 'Agent版', n)
  assert.match(body, /船看不清岸/)
  assert.match(body, /能见度/)
  const links = [...body.matchAll(/yebian:\/\/read\/[^\s)]+/g)].map((m) => parseReaderUrl(m[0]))
  assert.ok(links.some((l) => l?.book === book.id && l.start === 11 && l.end === 16 && l.section === 0))
  assert.match(read(dir, 'Agent版', '概念索引.md'), /能见度/)
  assert.match(read(dir, '讲解进度.md'), /海上起雾/)
  assert.equal(statSync(first).ino, stamp)
  assert.equal(read(dir, '当前位置.md'), card)
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (name.endsWith('.md')) assert.doesNotMatch(read(dir, name), /私有笔记|私人/)
  }
})

test('foreign files and symlinked subfolders cannot be replaced by guide exports', async (t) => {
  const { db, book, guide, desktop, seen } = await fixture()
  t.after(() => db.close())
  await desktop.open({ book: book.id, target: 'finder', position: null })
  const dir = seen[0]
  const other = join(db.root, 'outside')
  mkdirSync(other, { mode: 0o700 })
  symlinkSync(other, join(dir, '原文'))
  await assert.rejects(desktop.syncGuide(guide))
  assert.deepEqual(readdirSync(other), [])
})
test('guides respect unrelated files at reserved paths', async (t) => {
  const { db, book, guide, desktop, seen } = await fixture()
  t.after(() => db.close())
  await desktop.open({ book: book.id, target: 'finder', position: null })
  const dir = seen[0]
  const other = join(dir, '目录.md')
  writeFileSync(other, '我的自建目录')
  chmodSync(other, 0o400)
  await assert.rejects(desktop.syncGuide(guide), /目录.md/)
  assert.equal(read(other), '我的自建目录')
})

test('real TXT and Markdown readers retain chapter ownership over numbered subsections and split spine pieces', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://test.invalid' })
  const values = {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    DOMParser: dom.window.DOMParser,
    NodeFilter: dom.window.NodeFilter,
    Element: dom.window.Element,
  }
  const before = Object.fromEntries(
    Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  )
  Object.assign(globalThis, values)
  try {
    const texts = {
      TXT:
        '第一章 出发\n岸上起雾。\n第一节 铜钟\n铜钟响了。\n第二节 进港\n' +
        '客船'.repeat(31000) +
        '\n第二章 上岸\n众人散去。',
      MD: '# 雾中灯塔\n\n## 第一章 出发\n岸上**起雾**。\n\n### 第一节 铜钟\n铜钟响了。\n\n## 第二章 上岸\n众人散去。',
    }
    Object.assign(dom.window, {
      reader: { bytes: async (id: keyof typeof texts) => new TextEncoder().encode(texts[id]) },
    })
    for (const format of ['TXT', 'MD'] as const) {
      const catalog = new Catalog(
        () => {},
        () => {},
      )
      const v = await catalog.get({ id: format, title: '雾中灯塔', format } as Book)
      const chapters = await guideChapters(v, resolve)
      assert.deepEqual(
        chapters.map((c) => c.title),
        ['第一章 出发', '第二章 上岸'],
      )
      const entries = v.sections.map((s, section) => ({ ...s, section }))
      const p = guidePassages(chapters[0], entries)
      assert.equal(p.at(-1)?.section, v.sections.length - 2)
      assert.ok(p.some((e) => e.text.includes('铜钟响了')))
      assert.ok(!p.some((e) => e.text.includes('上岸')))
      assert.deepEqual(
        guidePassages(chapters[1], entries).map((e) => e.section),
        [v.sections.length - 1],
      )
      if (format === 'TXT')
        assert.equal(
          p
            .map((e) => e.text)
            .join('')
            .match(/客船/g)?.length,
          31000,
        )
      v.close()
    }
  } finally {
    dom.window.close()
    for (const [key, d] of Object.entries(before))
      if (d) Object.defineProperty(globalThis, key, d)
      else Reflect.deleteProperty(globalThis, key)
  }
})
test('same chapter titles in separate parts retain distinct source labels without crossing a volume break', async () => {
  const entries = parts(['上卷', '第一章 脚步\n235 甲方', '下卷', '第一章 脚步\n235 乙方'])
  const toc: Toc[] = [
    { section: 0, title: '上卷', depth: 0 },
    { section: 1, title: '第一章 脚步', depth: 1 },
    { section: 2, title: '下卷', depth: 0 },
    { section: 3, title: '第一章 脚步', depth: 1 },
  ]
  const chapters = await guideChapters(volume(entries, toc), resolve)
  assert.deepEqual(
    chapters.map((c) => [c.title, c.first, c.last]),
    [
      ['上卷 · 第一章 脚步', 1, 1],
      ['下卷 · 第一章 脚步', 3, 3],
    ],
  )
  assert.equal(guidePassages(chapters[1], entries)[0].text, '第一章 脚步\n235 乙方')
})
test('revealing a generated book neither creates new folders nor relaunches the desktop client or modifies its reading card', async (t) => {
  const { db, book, guide, desktop, root, seen } = await fixture()
  t.after(() => db.close())
  await assert.rejects(desktop.revealGuide(book.id))
  assert.ok(!existsSync(root))
  await desktop.open({ book: book.id, target: 'finder', position: { section: 0, start: 1, end: 3 } })
  await assert.rejects(desktop.revealGuide(book.id))
  const card = read(seen[0], '当前位置.md')
  await desktop.syncGuide(guide)
  await desktop.revealGuide(book.id)
  assert.deepEqual(seen, [seen[0], seen[0]])
  assert.equal(read(seen[0], '当前位置.md'), card)
})
test('do not silently replace modified source exports or externally edited generated chapters', async (t) => {
  const { db, guide, desktop, root } = await fixture()
  t.after(() => db.close())
  await desktop.syncGuide(guide)
  const dir = join(root, readdirSync(root)[0])
  const file = join(dir, '正文.txt')
  chmodSync(file, 0o600)
  writeFileSync(file, '我修改了原文内容')
  await assert.rejects(desktop.syncGuide(guide), /正文/)
  assert.equal(read(file), '我修改了原文内容')
})

for (const name of ['正文.txt', '原书.pdf'])
  test('发生冲突后从访达打开或交给桌面助手都保留手改的' + name, async (t) => {
    const { db, book, guide, desktop, root, seen } = await fixture()
    t.after(() => db.close())
    await desktop.syncGuide(guide)
    const folder = join(root, readdirSync(root)[0])
    const file = join(folder, name)
    chmodSync(file, 0o600)
    writeFileSync(file, '我修改的内容，不能覆盖。')
    const saved = statSync(file)
    const card = read(folder, '当前位置.md')
    await assert.rejects(desktop.syncGuide(guide), /已保留/)
    for (const target of ['finder', 'codex', 'claude'] as const) {
      const request = { book: book.id, target, position: { section: 0, start: 0, end: 3 } }
      if (target === 'finder') await desktop.open(request)
      else await assert.rejects(desktop.open(request), new RegExp(name + '.*已保留'))
      assert.equal(statSync(file).ino, saved.ino)
      assert.equal(read(file), '我修改的内容，不能覆盖。')
      assert.equal(read(folder, '当前位置.md'), card)
    }
    assert.deepEqual(seen, [folder])
  })

test('外部修改的一章与正文都保留，其他章节、目录和进度继续同步，冲突集中报告', async (t) => {
  const { db, guide, desktop, root } = await fixture()
  t.after(() => db.close())
  const [first, second] = guide.chapters
  const rounds = (title: string) => [
    {
      id: 'r1',
      title,
      topic: '故事',
      concepts: [],
      blocks: [{ title: '附近', text: title, refs: [] }],
    },
  ]
  first.rounds = rounds('浓雾')
  await desktop.syncGuide(guide)
  const dir = join(root, readdirSync(root)[0])
  const agent = join(dir, 'Agent版')
  const modified = join(agent, '01 第一章 起雾.md')
  const text = join(dir, '正文.txt')
  for (const file of [modified, text]) {
    chmodSync(file, 0o600)
    writeFileSync(file, '用户改过，不能覆盖')
  }
  first.rounds = rounds('浓雾散去')
  second.rounds = rounds('循声归航')
  guide.position = { chapter: 'c2', round: 'r1', offset: 0.1 }
  await assert.rejects(desktop.syncGuide(guide), /正文\.txt.*第一章 起雾/)
  assert.equal(read(modified), '用户改过，不能覆盖')
  assert.equal(read(text), '用户改过，不能覆盖')
  assert.match(read(agent, '02 第二章 归航.md'), /循声归航/)
  assert.match(read(dir, '目录.md'), /循声归航/)
  assert.match(read(dir, '讲解进度.md'), /循声归航/)
  for (const scope of [undefined, 0, 'progress'] as const) {
    first.rounds = rounds('浓雾散去 · ' + (scope ?? '全部'))
    if (scope === 'progress') await desktop.syncGuide(guide, scope)
    else if (scope === 0) await assert.rejects(desktop.syncGuide(guide, scope), /第一章 起雾/)
    else await assert.rejects(desktop.syncGuide(guide), /正文\.txt.*第一章 起雾/)
    assert.equal(read(modified), '用户改过，不能覆盖')
    assert.equal(read(text), '用户改过，不能覆盖')
  }
  await rename(modified, modified + '.mine')
  await rename(text, text + '.mine')
  await desktop.syncGuide(guide)
  assert.match(read(modified), /浓雾散去 · progress/)
  assert.equal(read(modified + '.mine'), '用户改过，不能覆盖')
  assert.equal(read(text + '.mine'), '用户改过，不能覆盖')
  assert.match(read(text), /黄昏时，水面起了雾。/)
  assert.doesNotMatch(read(text), /用户改过/)
})

test('目录与进度区分待生成、待重试和零权重跳过，生成总章数只计入选章节', async (t) => {
  const { db, guide, desktop, root } = await fixture()
  t.after(() => db.close())
  const [first, second] = guide.chapters
  first.plan = { weight: 1, budget: 160, summary: '前一章', topics: [] }
  second.plan = { weight: 0, budget: 0, summary: '后一章', topics: [] }
  await desktop.syncGuide(guide)
  const dir = join(root, readdirSync(root)[0])
  const contents = () => read(dir, '目录.md')
  const progress = () => read(dir, '讲解进度.md')
  assert.match(contents(), /第一章 起雾[^\n]*待生成/)
  assert.match(contents(), /第二章 归航[^\n]*已跳过/)
  assert.doesNotMatch(contents(), /第二章 归航[^\n]*待生成/)
  assert.match(progress(), /已生成 0 \/ 1 章/)
  assert.match(progress(), /已跳过 1 章/)
  first.error = '不要导出这条私密错误和文件路径'
  await desktop.syncGuide(guide)
  assert.match(contents(), /第一章 起雾[^\n]*待重试/)
  assert.doesNotMatch(contents(), /第一章 起雾[^\n]*待生成/)
  assert.match(progress(), /待重试 1 章/)
  assert.match(read(dir, 'Agent版', '拆书方案.md'), /已跳过/)
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (name.endsWith('.md')) assert.doesNotMatch(read(dir, name), /私密错误|文件路径/)
  }
  assert.equal(readdirSync(join(dir, '原文')).length, 2)
  assert.doesNotMatch(contents(), /Agent版\/0[12]/)
})

test('按章、连续主题和小节直接跳到讲解锚点，保留原文与重写失败前的旧稿，正文无空标题', async (t) => {
  const { db, guide, desktop, root } = await fixture()
  t.after(() => db.close())
  await desktop.syncGuide(guide)
  const [first, second] = guide.chapters
  second.plan = { weight: 0, budget: 0, summary: '后一章', topics: [] }
  first.rounds = ['开船', '靠岸', '回家'].map((title, i) => ({
    id: 'r' + i,
    title,
    topic: i < 2 ? '航行' : '归来',
    concepts: [],
    blocks: [{ title: i ? '  ' : '', text: '小段正文' + i, extra: i === 2, refs: [] }],
  }))
  first.error = '测试重写失败的私密错误'
  await desktop.syncGuide(guide, 0)
  const dir = join(root, readdirSync(root)[0])
  const toc = read(dir, '目录.md')
  const name = readdirSync(join(dir, 'Agent版')).find((n) => n.includes('起雾'))!
  const body = read(dir, 'Agent版', name)
  assert.match(toc, /重写待重试/)
  assert.doesNotMatch(toc, /私密错误/)
  assert.match(read(dir, '讲解进度.md'), /已生成 1 \/ 1 章/)
  const links = [...toc.matchAll(/\[([^\]]+)\]\((Agent版\/[^)]+#round-(\d+))\)/g)]
  assert.deepEqual(
    links.map((m) => [m[1], Number(m[3])]),
    [
      ['第一章 起雾', 1],
      ['航行', 1],
      ['开船', 1],
      ['靠岸', 2],
      ['归来', 3],
      ['回家', 3],
    ],
  )
  for (const [, , link, n] of links) {
    assert.equal(decodeURIComponent(link), 'Agent版/' + name + '#round-' + n)
    assert.ok(body.includes('<a id="round-' + n + '"></a>'))
  }
  assert.equal([...toc.matchAll(/\]\(原文\//g)].length, 2)
  assert.doesNotMatch(body, /^####\s*$|^#### Agent 补充 ·\s*$/m)
  assert.match(body, /#### Agent 补充\n/)
  assert.equal([...body.matchAll(/小段正文/g)].length, 3)
})
test('纯文本解析器误切出来的「第一回铃响时」等句子仍计入原章，原文节号保持不变', async () => {
  const story =
    '第一回铃响时，阿禾向左转了头。等下一串声音传来，他把船头也转向左边。海水把空船往东推了一点。再听的时候，铃声从左前方传来。'
  const entries = [
    '第一章 雾\n一场大雾。',
    '第二章 归航\n声音从岸上传来。',
    story,
    '第三章 阴天\n停船。',
  ].map((text, section) => ({ title: text.split('\n')[0].slice(0, 50), section, text }))
  const parts = await guideChapters(volume(entries), resolve)
  assert.equal(parts.length, 3)
  assert.deepEqual(
    guidePassages(parts[1], entries).map((p) => p.section),
    [1, 2],
  )
  assert.equal(guidePassages(parts[1], entries)[1].text, story)
})
test('从备份恢复后首次查看资料按已保存方案重建，未完整索引不会覆盖原来的正文', async (t) => {
  const { db, book, guide, desktop, root, seen } = await fixture()
  t.after(() => db.close())
  db.saveGuide(guide)
  await desktop.revealGuide(book.id)
  assert.equal(seen.length, 1)
  assert.equal(readdirSync(join(seen[0], '原文')).length, 2)
  const previous = read(seen[0], '正文.txt')
  db.sql.prepare('DELETE FROM content WHERE book=? AND section=1').run(book.id)
  await assert.rejects(desktop.syncGuide(guide), /索引/)
  assert.equal(read(seen[0], '正文.txt'), previous)
  assert.equal(readdirSync(root).length, 1)
})

test('选择性拆书保留全书原文与原序号，未选择章节的缓存计划不计入讲解和预算', async (t) => {
  const { db, guide, desktop, root } = await fixture([
    '第一章 风\n北风吹过。',
    '第二章 雾\n渐渐起雾。',
    '第三章 雨\n雨落海面。',
    '第四章 灯\n灯塔照亮航道。',
    '第五章 岸\n岸上有人。',
  ])
  t.after(() => db.close())
  const [outside, skip, missing, ready, pending] = guide.chapters
  guide.selection = ['c4', 'c5', 'c2']
  guide.overview = { summary: '雾中的灯塔', style: '故事', glossary: ['岸线'] }
  outside.plan = {
    weight: 5,
    budget: 8900,
    summary: '已取消的分析摘要',
    topics: [{ title: '旧主题', rounds: ['旧提纲'] }],
  }
  missing.error = '私有失败原因'
  skip.plan = { weight: 0, budget: 0, summary: '已略过的介绍', topics: [] }
  ready.plan = { weight: 3, budget: 200, summary: '灯光的介绍', topics: [] }
  pending.plan = { weight: 2, budget: 300, summary: '海岸的介绍', topics: [] }
  ready.rounds = [
    {
      id: 'ch4',
      topic: '灯火',
      title: '航线',
      blocks: [{ title: '', text: '船沿航道归港。', refs: [] }],
      concepts: [{ name: '光点', meaning: '信号', kind: 'new' }],
    },
  ]
  guide.position = { chapter: 'c4', round: 'ch4', offset: 0 }
  await desktop.syncGuide(guide)
  const dir = join(root, readdirSync(root)[0])
  const contents = read(dir, '目录.md')
  const progress = read(dir, '讲解进度.md')
  const plan = read(dir, 'Agent版', '拆书方案.md')
  assert.match(contents, /第一章 风[^\n]*未选/)
  assert.match(contents, /第三章 雨[^\n]*未选/)
  assert.match(contents, /第二章 雾[^\n]*已跳过/)
  assert.match(contents, /第五章 岸[^\n]*待生成/)
  assert.doesNotMatch(contents, /待重试|私有失败原因/)
  const names = readdirSync(join(dir, '原文')).sort()
  assert.equal(names.length, 5)
  assert.deepEqual(
    [...contents.matchAll(/\]\(原文\/([^)]+)\)/g)].map((m) => decodeURIComponent(m[1])),
    names,
  )
  assert.match(read(dir, '原文', names[2]), /雨落海面/)
  assert.deepEqual(
    readdirSync(join(dir, 'Agent版')).filter((s) => /^\d+ /.test(s)),
    [names[3]],
  )
  assert.match(progress, /已生成 1 \/ 2 章/)
  assert.match(progress, /未选择 2 章/)
  assert.match(progress, /已跳过 1 章/)
  assert.match(progress, /待生成 1 章/)
  assert.match(plan, /预计讲解正文约 500 字/)
  assert.match(plan, /已生成章节预算 200 字，待生成章节预算 300 字/)
  assert.match(read(dir, 'Agent版', '全书概览.md'), /选章概览/)
  assert.match(plan, /已跳过/)
  assert.doesNotMatch(
    plan + read(dir, 'Agent版', '全书概览.md'),
    /已取消的分析摘要|旧主题|旧提纲|8900|待重试|私有失败原因/,
  )
  for (const page of [contents, progress, read(dir, 'Agent版', '概念索引.md')])
    assert.ok(decodeURIComponent(page).includes(names[3] + '#round-1'))
  assert.ok(decodeURIComponent(read(dir, 'Agent版', names[3])).includes('../原文/' + names[3]))
})

test('扩章待分析时不沿用旧范围概览和预算，按原目录下标增量发布并保持旧章链接有效', async (t) => {
  const { db, guide, desktop, root } = await fixture([
    '第一章 风\n有风。',
    '第二章 雨\n有雨。',
    '第三章 灯\n有灯。',
    '第四章 岸\n有岸。',
  ])
  t.after(() => db.close())
  const [, added, , existing] = guide.chapters
  guide.selection = ['c4']
  guide.overview = { summary: '上轮范围概览', style: '旧范围讲法', glossary: ['旧范围术语'] }
  existing.plan = { weight: 2, budget: 320, summary: '旧章仍可阅读', topics: [] }
  existing.rounds = [
    {
      id: 'c4-r1',
      topic: '海岸',
      title: '归港',
      blocks: [{ title: '', text: '到岸了。', refs: [] }],
      concepts: [],
    },
  ]
  await desktop.syncGuide(guide)
  const dir = join(root, readdirSync(root)[0])
  const names = readdirSync(join(dir, '原文')).sort()
  guide.selection = ['c4', 'c2']
  guide.preparing = true
  await desktop.syncGuide(guide)
  assert.match(read(dir, '目录.md'), /第二章 雨[^\n]*待分析/)
  assert.match(read(dir, '讲解进度.md'), /已生成 1 \/ 2 章/)
  assert.match(read(dir, 'Agent版', names[3]), /到岸了/)
  const preparing = ['全书概览.md', '拆书方案.md', '概念索引.md']
    .map((n) => read(dir, 'Agent版', n))
    .join('\n')
  assert.doesNotMatch(preparing, /上轮范围概览|旧范围讲法|旧范围术语|预计讲解正文约/)
  assert.match(preparing, /分析/)
  guide.preparing = false
  guide.overview = { summary: '雨与岸', style: '叙事', glossary: [] }
  added.plan = { weight: 2, budget: 123, summary: '后来新增', topics: [] }
  added.rounds = [
    {
      id: 'c2-r1',
      topic: '风雨',
      title: '降雨',
      blocks: [{ title: '', text: '下雨了。', refs: [] }],
      concepts: [],
    },
  ]
  await desktop.syncGuide(guide, 1)
  guide.position = { chapter: 'c2', round: 'c2-r1', offset: 0 }
  await desktop.syncGuide(guide, 'progress')
  const toc = decodeURIComponent(read(dir, '目录.md'))
  assert.ok(toc.includes('Agent版/' + names[1] + '#round-1'))
  assert.ok(toc.includes('Agent版/' + names[3] + '#round-1'))
  assert.ok(toc.indexOf('Agent版/' + names[1]) < toc.indexOf('Agent版/' + names[3]))
  assert.match(read(dir, 'Agent版', names[1]), /下雨了/)
  assert.match(read(dir, 'Agent版', '拆书方案.md'), /预计讲解正文约 443 字/)
  assert.match(read(dir, '讲解进度.md'), /已生成 2 \/ 2 章/)
  assert.ok(decodeURIComponent(read(dir, '讲解进度.md')).includes('Agent版/' + names[1] + '#round-1'))
})

for (const name of ['正文.txt', '当前位置.md', '原书.pdf'])
  test('恢复只读并保留字节数的手改仍受保护，重开后同步和三种桌面入口均不覆盖 ' + name, async (t) => {
    const { db, book, guide, desktop, root } = await fixture()
    t.after(() => db.close())
    await desktop.syncGuide(guide)
    const folder = join(root, readdirSync(root)[0])
    const file = join(folder, name)
    const before = statSync(file)
    const edited = Buffer.alloc(before.size, 65)
    chmodSync(file, 0o600)
    writeFileSync(file, edited)
    await utimes(file, before.atime, new Date(before.mtimeMs + 10000))
    chmodSync(file, 0o400)
    const launches: string[] = [],
      seen: string[] = []
    const next = new DesktopDiscussion(
      db,
      copyFile,
      async (url) => {
        launches.push(url)
      },
      async (dir) => {
        seen.push(dir)
      },
    )
    await assert.rejects(next.syncGuide(guide), new RegExp(name + '.*已保留'))
    for (const target of ['finder', 'claude', 'codex'] as const) {
      const request = { book: book.id, target, position: { section: 1, start: 1, end: 3 } }
      if (target === 'finder') await next.open(request)
      else await assert.rejects(next.open(request), new RegExp(name + '.*已保留'))
      assert.deepEqual(readFileSync(file), edited)
      assert.equal(statSync(file).ino, before.ino)
    }
    assert.deepEqual(launches, [])
    assert.deepEqual(seen, [folder])
  })

test('未改动的正文和位置卡可跨进程刷新，自动同步不会重置主动交接的位置', async () => {
  const { db, book, guide, desktop, root, entries } = await fixture()
  const profile = db.root
  await desktop.open({ book: book.id, target: 'finder', position: { section: 1, start: 0, end: 3 } })
  const folder = join(root, readdirSync(root)[0])
  const prior = read(folder, '当前位置.md')
  db.close()
  const restored = new Library(profile)
  try {
    restored.index(book.id, [{ ...entries[0], ocr: true, text: '校正后的正文内容。' }])
    restored.change(book.id, { title: '新的书名' })
    const next = new DesktopDiscussion(
      restored,
      copyFile,
      async () => {},
      async () => {},
    )
    await next.syncGuide(guide)
    assert.match(read(folder, '正文.txt'), /校正后的正文内容/)
    assert.equal(read(folder, '当前位置.md'), prior)
    await next.open({ book: book.id, target: 'codex', position: { section: 0, start: 0, end: 2 } })
    assert.match(read(folder, '当前位置.md'), /新的书名/)
    assert.match(read(folder, '当前位置.md'), /校正后的正文内容/)
  } finally {
    restored.close()
  }
})
test('没有摘要记录的旧资料可认领原样生成的位置卡，含原始链接的手改仍不更新', async (t) => {
  const { db, book, guide, desktop, root } = await fixture()
  t.after(() => db.close())
  await desktop.syncGuide(guide)
  const folder = join(root, readdirSync(root)[0])
  const file = join(folder, '当前位置.md')
  const loseHistory = () => db.sql.prepare('DELETE FROM desktop_exports WHERE book=?').run(book.id)
  const req = { book: book.id, target: 'finder' as const, position: { section: 0, start: 0, end: 3 } }
  loseHistory()
  await desktop.open(req)
  assert.match(read(file), /yebian:/)
  loseHistory()
  await desktop.open({ ...req, position: { section: 1, start: 1, end: 3 } })
  assert.match(read(file), /section=2/)
  const text = read(file) + '附加的手写笔记。'
  chmodSync(file, 0o600)
  writeFileSync(file, text)
  chmodSync(file, 0o400)
  loseHistory()
  await assert.rejects(desktop.open({ ...req, target: 'codex' }), /当前位置.*已保留/)
  assert.equal(read(file), text)
})

test('预检后新出现的手稿不能被同步覆盖，其他导出继续并按文件提示', async (t) => {
  const { db, guide, root } = await fixture()
  t.after(() => db.close())
  const next = new DesktopDiscussion(
    db,
    async (src, dest) => {
      await copyFile(src, dest)
      const folder = join(root, readdirSync(root)[0])
      writeFileSync(join(folder, '正文.txt'), '刚刚编辑的草稿。', { mode: 0o400 })
    },
    async () => {},
    async () => {},
  )
  await assert.rejects(next.syncGuide(guide), /正文.txt.*已保留/)
  const folder = join(root, readdirSync(root)[0])
  assert.equal(read(folder, '正文.txt'), '刚刚编辑的草稿。')
  assert.match(read(folder, '目录.md'), /第二章/)
  assert.ok(existsSync(join(folder, '当前位置.md')))
})
test('即使手改原书后恢复时间和权限，也不把修改过的同尺寸副本交给助手', async (t) => {
  const { db, book, desktop, guide, root } = await fixture()
  t.after(() => db.close())
  await desktop.syncGuide(guide)
  const file = join(root, readdirSync(root)[0], '原书.pdf')
  const old = statSync(file)
  chmodSync(file, 0o600)
  writeFileSync(file, Buffer.alloc(old.size, 88))
  await utimes(file, old.atime, old.mtime)
  chmodSync(file, 0o400)
  await assert.rejects(desktop.open({ book: book.id, target: 'claude', position: null }), /原书.pdf.*已保留/)
})
test('桌面交接与全书同步同时进入，按先后次序落盘且不会把程序自己的导出误报为冲突', async (t) => {
  const { db, book, guide, root } = await fixture()
  t.after(() => db.close())
  const launched: string[] = []
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const next = new DesktopDiscussion(
    db,
    async (src, dest) => {
      started.resolve()
      await gate.promise
      await copyFile(src, dest)
    },
    async (url) => {
      launched.push(url)
    },
    async () => {},
  )
  const sync = next.syncGuide(guide)
  await started.promise
  const handoff = next.open({ book: book.id, target: 'claude', position: { section: 1, start: 1, end: 3 } })
  await new Promise((resolve) => setTimeout(resolve, 30))
  gate.resolve()
  const results = await Promise.allSettled([sync, handoff])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'fulfilled'],
  )
  const folder = join(root, readdirSync(root)[0])
  assert.match(read(folder, '当前位置.md'), /section=2/)
  assert.equal(launched.length, 1)
})
