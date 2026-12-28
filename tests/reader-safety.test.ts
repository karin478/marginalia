import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { Catalog } from '../src/ui/volume'
import type { Book, IndexEntry } from '../src/core/types'

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://test.invalid' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  DOMParser: dom.window.DOMParser,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
})

async function simple(text: string, format: 'TXT' | 'MD' = 'TXT', count = 0, cached: IndexEntry[] = []) {
  Object.assign(dom.window, {
    reader: {
      bytes: async () => new TextEncoder().encode(text),
      content: async () => cached,
    },
  })
  const catalog = new Catalog(
    () => {},
    () => {},
  )
  return catalog.get({ id: 'fixture', title: '试读', format, count, indexed: cached.length } as Book)
}
const sample = [
  '第一章 起雾',
  '船员开始记录。',
  '第一部分是航行笔记。',
  '第二节课开始了。',
  '第一回铃响时，小船靠岸。',
  'Chapter 12th is not a chapter',
  '第二章：归航',
  '众人散去。',
].join('\r\n')

test('新 TXT 以独立短标题为分界，不把正文开头的序数当新章节', async () => {
  const { sections } = await simple(sample)
  assert.deepEqual(
    sections.map((s) => s.title),
    ['第一章 起雾', '第二章：归航'],
  )
  assert.match(sections[0].text, /第二节课开始了/)
  assert.match(sections[0].text, /第一回铃响时/)
  assert.equal(sections.map((s) => s.text).join('\n'), sample.replaceAll('\r\n', '\n'))
})

test('Markdown 只按顶层一、二级标题分章，围栏代码和块引用里的标题保留', async () => {
  const source = '# 航行\n\n~~~sh\n# 备注\n## 这是注释\n~~~\n\n> ## 引用\n\n### 小节\n\n## 返航\n正文'
  const volume = await simple(source, 'MD')
  assert.deepEqual(
    volume.sections.map((s) => s.title),
    ['航行', '返航'],
  )
  assert.match((await volume.load(0)).querySelector('pre code')!.textContent!, /# 备注\n## 这是注释/)
  assert.match(volume.sections[0].text, /引用\n小节/)
  assert.equal(volume.sections[1].text, '返航\n正文')
})

test('长文优先在句末分页，拼回原文完整，极长无标点段也不拆代理对', async () => {
  const prose = '云'.repeat(49872) + '。' + '🌙'.repeat(13000)
  const { sections } = await simple(prose)
  assert.equal(sections[0].text.length, 49873)
  assert.equal(sections.map((s) => s.text).join('') === prose, true)
  const raw = '舟'.repeat(49999) + '🌙'.repeat(10000)
  const hard = await simple(raw)
  assert.ok(hard.sections.every((s) => s.text.isWellFormed()))
  assert.equal(hard.sections.map((s) => s.text).join('') === raw, true)
})

test('已索引 TXT 和 MD 兼容原有节号，旧笔记继续按原偏移定位', async () => {
  const old = await simple(sample, 'TXT', 6)
  assert.equal(old.sections.length, 6)
  assert.equal(old.sections[2].text.slice(0, 4), '第二节课')
  assert.equal(old.sections[3].title, '第一回铃响时，小船靠岸。')
  const md = await simple('# 标题\n\n~~~sh\n# 备注\n~~~\n## 正文\n段落', 'MD', 3)
  assert.equal(md.sections.length, 3)
  assert.equal(md.sections[1].title, '备注')
  assert.equal(md.sections[2].text.slice(3), '段落')
})

test('旧稿和新稿节数相同且边界不同，重开优先按本书已有索引判别版本', async () => {
  const body = '云'.repeat(49872) + '。' + '海'.repeat(19800)
  for (const cut of [50000, 49873]) {
    const indexed = [
      { section: 0, title: '第 1 节', text: body.slice(0, cut) },
      { section: 1, title: '第 2 节', text: body.slice(cut) },
    ]
    const { sections } = await simple(body, 'TXT', indexed.length, indexed)
    assert.equal(sections[0].text.length, cut)
    assert.equal(sections[1].text.length, body.length - cut)
  }
})

test('旧稿索引中断时，只有未变的开篇片段不能证明后面的边界已经更新', async () => {
  const head = '第一章 开篇\n启航。'
  const body = '第二章 独白\n' + '云'.repeat(49872) + '。' + '海'.repeat(19800)
  const cached = [{ section: 0, title: '第一章 开篇', text: head }]
  const { sections } = await simple(head + '\n' + body, 'TXT', 3, cached)
  assert.equal(sections.length, 3)
  assert.equal(sections[1].text.length, 50000)
  assert.equal(sections[2].text.length, body.length - 50000)
})

function queuedBooks() {
  const books = ['A', 'B', 'C', 'D', 'E'].map(
    (id) => ({ id, title: id, format: 'TXT', indexed: 0, count: 0, archived: false }) as Book,
  )
  const rows = Array.from({ length: 40 }, (_, section) => ({
    section,
    title: '第' + (section + 1) + '章 样章',
    text: '第' + (section + 1) + '章 样章\n码头。',
  }))
  const bytes = new TextEncoder().encode(rows.map((r) => r.text).join('\n'))
  const latest = new Map(books.map((b) => [b.id, b]))
  const writes: [string, number][] = []
  const progress: [string, number][] = []
  const done = Promise.withResolvers<void>()
  const pause = Promise.withResolvers<void>()
  const update = (id: string, patch: Partial<Book>) => {
    const b = { ...latest.get(id)!, ...patch }
    latest.set(id, b)
    if (patch.indexed != null) {
      progress.push([id, b.indexed])
      if (id === 'E' && b.indexed === rows.length) done.resolve()
    }
    return b
  }
  const cached: IndexEntry[] = []
  Object.assign(dom.window, {
    reader: {
      bytes: async (id: string) => {
        if (id === 'A') await pause.promise
        return bytes
      },
      change: async (id: string, patch: Partial<Book>) => update(id, patch),
      describe: async (id: string, patch: Partial<Book>) => update(id, patch),
      index: async (id: string, entries: IndexEntry[]) => {
        entries.forEach((row) => writes.push([id, row.section]))
      },
      content: async () => cached,
    },
  })
  const catalog = new Catalog(
    () => {},
    () => {},
    (id: string) => latest.get(id),
  )
  return { catalog, books, progress, writes, done, pause, latest, rows, cached }
}

test('排队期间先打开 C，重复入队后 C 仍只写一次，归档或已完成的书直接跳过', { timeout: 3000 }, async () => {
  const { catalog, books, progress, writes, done, pause, latest, rows } = queuedBooks()
  catalog.add(books.slice(0, 4))
  catalog.add(books)
  await catalog.prepare(books[2])
  latest.set('B', { ...books[1], archived: true })
  latest.set('D', { ...books[3], indexed: 40, count: 40 })
  pause.resolve()
  await done.promise
  for (const id of ['A', 'C', 'E']) {
    assert.deepEqual(
      writes.filter(([key]) => key === id).map(([, section]) => section),
      rows.map((r) => r.section),
    )
    assert.deepEqual(
      progress.filter(([key]) => key === id).map(([, count]) => count),
      [16, 32, 40],
    )
  }
  assert.ok(writes.every(([id]) => id !== 'B' && id !== 'D'))
})

test('续建只提交缺失或内容不符的节，中间有缺页也不回退已报告进度', async () => {
  const { catalog, books, progress, writes, latest, rows, cached } = queuedBooks()
  const book = { ...books[2], count: 40, indexed: 33 }
  latest.set('C', book)
  cached.push(...rows.slice(0, 33).filter((row) => row.section !== 4))
  cached[5] = { ...cached[5], text: '不匹配的旧内容' }
  await catalog.prepare(book)
  assert.deepEqual(
    writes.map(([, section]) => section),
    [4, 6, 33, 34, 35, 36, 37, 38, 39],
  )
  assert.ok(progress.every(([, value]) => value >= 33))
  assert.equal(progress.at(-1)?.[1], 40)
})

test('写入笔记的编号逐一回到原版、异版和跨书原句，不转换代码、公式、URL或未引用的片段', async () => {
  const { answerForNote } = await import('../src/ui/reader-safety')
  const book = 'a'.repeat(64),
    other = 'b'.repeat(64),
    edition = 'c'.repeat(64)
  const refs = ['未被引用', '旧桥北侧等客的人', '对岸灯塔很亮的夜', '从岸上走来'].map((text, i) => ({
    title: '试读',
    section: i,
    start: 2,
    end: 2 + text.length,
    text,
    ...(i === 1 ? { source: other } : i === 2 ? { edition } : {}),
  }))
  const answer =
    '“旧桥北侧等客”[2]，看“对岸灯塔很亮”[3]。另见[4]。\n\n~~~js\n[2]\n~~~\n\n\u0060[1]\u0060 $[3]$ [4](example) [19]'
  const md = answerForNote({ answer, refs }, book)
  assert.ok(md.includes('[原文 2](yebian://read/' + other + '?section=2&start=2&end=8)'))
  assert.ok(md.includes('[原文 3](yebian://read/' + edition + '?section=3&start=2&end=8)'))
  assert.ok(md.includes('[原文 4](yebian://read/' + book + '?section=4&start=2&end=7)'))
  assert.ok(md.includes('~~~js\n[2]\n~~~') && md.includes('\u0060[1]\u0060 $[3]$ [4](example)'))
  assert.equal((md.match(/yebian:\/\//g) ?? []).length, 3)
  assert.match(md, /无法定位.*\[19\]/)
  assert.equal(answerForNote({ answer: '没有原文编号', refs }, book), '没有原文编号')
})
test('同一编号的不同引文各自定位，编号和网址不会互相串联', async () => {
  const { answerForNote } = await import('../src/ui/reader-safety')
  const owner = 'd'.repeat(64)
  const answer = '“沉入雾中的船”[1]和“挂在岸上的钟”[1]'
  const md = answerForNote(
    {
      answer,
      refs: [{ title: '示例', section: 0, start: 10, end: 23, text: '沉入雾中的船，挂在岸上的钟' }],
      edition: owner,
    },
    'e'.repeat(64),
  )
  assert.ok(md.includes('“沉入雾中的船”[原文 1](yebian://read/' + owner + '?section=1&start=10&end=16)'))
  assert.ok(md.includes('“挂在岸上的钟”[原文 1](yebian://read/' + owner + '?section=1&start=17&end=23)'))
})

test('整书导出会等所有版本，任何一份划线、对谈或笔记缺失时都不生成不完整的文件', async () => {
  const { exportReading } = await import('../src/ui/reader-safety')
  const book = { id: 'a', title: '合成书籍', author: '', format: 'EPUB' } as Book
  const family = [book, { ...book, id: 'b' }]
  const journal = { book: book.id, body: '最新笔记' }
  const files: string[] = []
  let missing = ''
  const store: Pick<import('../src/core/bridge').Bridge, 'threads' | 'marks' | 'exportMd'> = {
    async threads(id) {
      if (missing === 'threads' && id === 'b') throw Error('对谈未就绪')
      return [
        {
          id: 'tid',
          book: id,
          title: '提问',
          created: 1,
          turns: [{ created: 1, provider: 'claude', question: '问题' + id, answer: '回答' + id, refs: [] }],
        },
      ]
    },
    async marks(id) {
      if (missing === 'marks' && id === 'b') throw Error('划线未就绪')
      return [
        {
          id: 'note',
          book: id!,
          kind: 'highlight',
          section: 0,
          start: 0,
          end: 3,
          text: '选文' + id,
          body: '',
          title: '序',
          created: 1,
          color: 'gold',
        },
      ]
    },
    async exportMd(_title, md) {
      if (missing === 'write') throw Error('写入失败')
      if (missing === 'cancel') return false
      files.push(md)
      return true
    },
  }
  await assert.rejects(exportReading(store, book, family, undefined), /笔记/)
  await assert.rejects(exportReading(store, book, family, { ...journal, book: 'changed' }), /笔记/)
  for (const key of ['threads', 'marks', 'write']) {
    missing = key
    await assert.rejects(exportReading(store, book, family, journal))
  }
  missing = 'cancel'
  assert.equal(await exportReading(store, book, family, journal), false)
  assert.equal(files.length, 0)
  missing = ''
  assert.equal(await exportReading(store, book, family, journal), true)
  for (const item of ['最新笔记', '选文a', '选文b', '回答a', '回答b']) assert.ok(files[0].includes(item))
})

test('逐页读取或识别失败后批量继续，单页错误上抛，停止后不再调用识别', async () => {
  const { recognizeRange } = await import('../src/ui/reader-safety')
  const calls: number[] = []
  let stopped = false
  const page = async (i: number) => {
    calls.push(i)
    if (i === 1 || i === 3) throw Error('坏页')
    if (i === 4) stopped = true
    return i !== 0
  }
  assert.deepEqual(await recognizeRange(0, 7, true, page, () => stopped), { count: 2, failed: [2, 4] })
  assert.deepEqual(calls, [0, 1, 2, 3, 4])
  await assert.rejects(
    recognizeRange(1, 2, false, page, () => false),
    /坏页/,
  )
})

test('向下翻阅长页先滚动一屏，触底后才能翻页，迟到的扫描结果不覆盖用户的新位置', async () => {
  const { stepInPage, stillAt } = await import('../src/ui/reader-safety')
  const pos = { scrollTop: 0, scrollLeft: 0, scrollHeight: 1400, clientHeight: 700 }
  const dest = { section: 2, start: 3, end: 9 }
  const placement = { target: dest, top: 0, left: 0 }
  assert.equal(stillAt(placement, dest, pos), true)
  assert.equal(stillAt(placement, { ...dest }, pos), false)
  assert.equal(stepInPage(pos, 1), true)
  assert.equal(pos.scrollTop, 648)
  assert.equal(stillAt(placement, dest, pos), false)
  assert.equal(stepInPage(pos, 1), true)
  assert.equal(pos.scrollTop, 700)
  assert.equal(stepInPage(pos, 1), false)
  assert.equal(stepInPage(pos, -1), true)
  assert.equal(stepInPage(pos, -1), true)
  assert.equal(stepInPage(pos, -1), false)
  assert.equal(stillAt(placement, dest, { ...pos, scrollLeft: 25 }), false)
})

const testAPI: Partial<import('../src/core/bridge').Bridge> = {}
async function renderSetup() {
  const { window } = dom
  Object.assign(window, { reader: testAPI })
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    innerWidth: 1340,
    innerHeight: 840,
    sessionStorage: window.sessionStorage,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    requestAnimationFrame: (fn: FrameRequestCallback) => window.setTimeout(() => fn(0), 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
  })
  Object.assign(window.HTMLElement.prototype, { scrollIntoView() {}, scrollTo() {} })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true
    },
    close(this: HTMLDialogElement) {
      this.open = false
    },
  })
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const container = window.document.createElement('main')
  window.document.body.append(container)
  const root = createRoot(container)
  return {
    act,
    h,
    root,
    container,
    close: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

test('本机阅读连接默认开启，可独立于提问位置偏好关闭', async () => {
  const { act, h, root, container, close } = await renderSetup()
  const { Settings } = await import('../src/ui/components')
  const { defaultPrefs, defaultAgent } = await import('../src/core/types')
  const offline = { available: false, loggedIn: false, version: '' }
  testAPI.status = async () => ({ claude: offline, codex: offline })
  testAPI.modelCatalog = async () => []
  const saved: (typeof defaultAgent)[] = []
  const g = {
    prefs: defaultPrefs,
    agent: { ...defaultAgent, sharePosition: false },
    setAgent: (a: typeof defaultAgent) => saved.push(a),
  } as unknown as import('../src/ui/components').Global
  try {
    await act(async () => root.render(h(Settings, { g, close: () => {} })))
    const option = [...container.querySelectorAll('label')]
      .find((l) => l.textContent?.trim() === '同步到本机阅读连接')
      ?.querySelector('input')
    assert.ok(option?.checked)
    await act(async () => option.click())
    await act(async () => container.querySelector<HTMLButtonElement>('.actions .primary')!.click())
    assert.equal(saved[0].liveReading, false)
    assert.equal(saved[0].sharePosition, false)
  } finally {
    await close()
  }
})
test('选文速读沿用阅读对谈的回答方式，不自动联网', async () => {
  const { act, h, root, container, close } = await renderSetup()
  const { Instant } = await import('../src/ui/instant')
  const { defaultAgent } = await import('../src/core/types')
  const calls: AgentRequest[] = []
  testAPI.ask = async (q) => {
    calls.push(q)
  }
  testAPI.stop = async () => {}
  testAPI.onReply = () => () => {}
  const sections = [{ title: '第一章', text: '船靠岸了。' }]
  const selection = {
    x: 12,
    y: 14,
    bottom: 23,
    passage: { title: '第一章', text: '船', section: 0, start: 0, end: 1 },
  }
  try {
    for (const mode of ['strict', 'explore'] as const) {
      const g = {
        agent: { ...defaultAgent, mode },
        answerSize: 14,
      } as unknown as import('../src/ui/components').Global
      await act(async () =>
        root.render(
          h(Instant, {
            key: mode,
            selection,
            sections,
            g,
            title: '海湾',
            append: () => false,
            follow: () => {},
            locate: () => {},
            close: () => {},
          }),
        ),
      )
      assert.equal(container.querySelector<HTMLSelectElement>('.instant-lens')!.value, mode)
      assert.match(calls.at(-1)!.prompt, mode === 'strict' ? /只能依据本轮/ : /一般含义/)
      assert.equal(calls.at(-1)!.web, undefined)
    }
  } finally {
    await close()
  }
})
test('导航搜索组字期间普通回车不上跳，中文确定后回车只跳一次', async () => {
  const { act, h, root, container, close } = await renderSetup()
  const { Navigation } = await import('../src/ui/panels')
  let jumps = 0
  try {
    await act(async () =>
      root.render(
        h(Navigation, {
          v: {
            sections: [{ text: '港口的灯塔', title: '第一节' }],
            toc: [],
            known: new Set([0]),
          } as unknown as import('../src/ui/volume').Volume,
          current: 0,
          offset: 0,
          jump: () => {
            jumps++
          },
          ask: () => {},
          tab: 'search',
          setTab: () => {},
          close: () => {},
          revision: 0,
        }),
      ),
    )
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '灯塔',
      )
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    assert.equal(container.querySelectorAll('.hit').length, 1)
    for (const composing of [true, false]) {
      await act(async () => {
        input.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: composing }),
        )
      })
      assert.equal(jumps, composing ? 0 : 1)
    }
  } finally {
    await close()
  }
})

import type { AgentEvent, AgentRequest, Thread, Turn } from '../src/core/types'
async function chatSession(tag: string, engine: 'codex' | 'claude' = 'codex') {
  const ui = await renderSetup()
  const { act, h, root, container } = ui
  const { Chat } = await import('../src/ui/chat')
  const { defaultAgent } = await import('../src/core/types')
  const edition = { id: tag + '-epub', format: 'EPUB', title: '合成排版版', count: 1, indexed: 1 } as Book
  const other = { ...edition, id: tag + '-pdf', format: 'PDF', count: 2, indexed: 2 } as Book
  const refs = [{ section: 0, start: 0, end: 3, title: '第一节', text: '小灯塔' }]
  const turn: Turn = {
    question: '小灯塔在哪？',
    answer: '在港口。',
    provider: 'claude',
    created: 1,
    scope: 'book',
    refs: [],
    prompt: '原始提问',
    view: { format: 'EPUB', section: 0, start: 12, end: 18, total: 1, progress: 0.6, sourcePage: 2 },
  }
  const saved: Thread[] = ['第一轮', '第二轮'].map((title, i) => ({
    id: tag + i,
    book: edition.id,
    title,
    created: 3 - i,
    turns: [turn],
  }))
  const messages: string[] = [],
    requests: AgentRequest[] = [],
    visits: { id: string; dest: import('../src/ui/volume').Destination }[] = []
  let reply: (event: AgentEvent) => void = () => {}
  const api: Partial<import('../src/core/bridge').Bridge> = {
    warm: async () => {},
    modelCatalog: async () => [],
    study: async () => null,
    threads: async (id) => (id === edition.id ? saved : []),
    deferred: async (book, id) => ({ book, id, created: 2, refs, question: '哪一座塔？' }),
    ask: async (request) => {
      requests.push(request)
    },
    onReply: (f) => {
      reply = f
      return () => {}
    },
    saveThread: async () => {},
  }
  Object.assign(testAPI, api)
  const render = async (book: Book, initial?: import('../src/ui/volume').Destination) => {
    const sections = (book === edition ? ['小灯塔在港口。'] : ['起点', '港口的小灯塔']).map((text, i) => ({
      title: '部分' + i,
      text,
    }))
    const v = {
      id: book.id,
      sections,
      toc: [],
      known: new Set([0, 1]),
      ...(book === other
        ? { pdf: { live: { hasText: () => true, state: () => 'ready', isLinked: () => false } } }
        : {
            originalPages: [
              { section: 0, start: 0 },
              { section: 0, start: 4 },
            ],
          }),
    } as unknown as import('../src/ui/volume').Volume
    const g = {
      agent: { ...defaultAgent, provider: engine },
      editions: [edition, other],
      toast: (s: string) => messages.push(s),
      settings: () => {},
      setAgent: () => {},
      follow: (id: string, dest: import('../src/ui/volume').Destination) => visits.push({ id, dest }),
    } as unknown as import('../src/ui/components').Global
    await act(async () =>
      root.render(
        h(Chat, {
          key: book.id,
          book,
          v,
          g,
          initial,
          visible: true,
          section: 0,
          offset: 0,
          capture: () =>
            book === other
              ? { format: 'PDF' as const, section: 0, total: 2, start: 0, end: 2, progress: 0 }
              : undefined,
          edge: () => 3,
          revision: 0,
          locate: () => {},
          save: () => {},
          appendNote: () => {},
          ocr: () => {},
          marks: [],
        }),
      ),
    )
  }
  const click = async (label: string) => {
    const buttons = [...container.querySelectorAll('button')]
    const item =
      buttons.find((b) => b.getAttribute('aria-label') === label || b.textContent === label) ??
      buttons.find((b) => b.textContent?.includes(label))
    assert.ok(item, label)
    assert.equal(item.disabled, false, label)
    await act(async () => item.click())
  }
  const fail = () =>
    act(async () => {
      reply({ id: requests.at(-1)!.id, done: true, error: '模拟失败' })
    })
  const finish = () =>
    act(async () => {
      const id = requests.at(-1)!.id
      reply({ id, delta: '尚未保存的回答' })
      reply({ id, done: true })
    })
  return { ...ui, edition, other, saved, messages, requests, visits, render, click, fail, finish }
}

test('阅读对谈只保留两种回答方式，保留原有位置和范围，旧对话仍可阅读', async () => {
  const { render, edition, saved, container, close } = await chatSession('modes')
  try {
    saved[0].turns[0] = { ...saved[0].turns[0], mode: 'coach', answer: '旧启发式回答' }
    await render(edition, { section: 0, thread: saved[0].id })
    const modes = container.querySelector<HTMLSelectElement>('[aria-label="回答方式"]')!
    assert.deepEqual(
      [...modes.options].map((o) => [o.value, o.textContent]),
      [
        ['strict', '仅限本书'],
        ['explore', '开放讨论'],
      ],
    )
    assert.equal(modes.value, 'strict')
    assert.ok(container.querySelector('[aria-label="附上当前阅读位置"]'))
    const scope = container.querySelector<HTMLSelectElement>('[aria-label="提问范围"]')!
    assert.equal(scope.disabled, false)
    assert.equal(scope.value, 'nearby')
    assert.match(container.textContent!, /旧启发式回答/)
    assert.doesNotMatch(container.textContent!, /用 Codex 对照/)
  } finally {
    await close()
  }
})
test('首问失败后，新建或切换历史对谈仍能找回问题、选文和稍后问关联', async () => {
  const { render, edition, container, click, fail, close } = await chatSession('restore')
  try {
    await render(edition, { section: 0, laterId: 'pending' })
    await click('发送')
    await fail()
    const field = () => container.querySelector('textarea')!.value
    assert.equal(field(), '哪一座塔？')
    for (const action of ['新建对谈', '第一轮']) {
      if (action === '第一轮') await click('历史对谈')
      await click(action)
      assert.equal(field(), '')
      await click('历史对谈')
      await click('未发送草稿')
      assert.equal(field(), '哪一座塔？')
      assert.match(container.querySelector('.pin')!.textContent!, /小灯塔/)
      assert.match(container.querySelector('.chat-title')!.textContent!, /稍后问/)
    }
  } finally {
    await close()
  }
})

test('重试读取历史只补数据，不重放初始对谈', async () => {
  const { render, edition, other, saved, container, click, close } = await chatSession('retry')
  try {
    const read = testAPI.threads!
    testAPI.threads = async (id) => {
      if (id === other.id) throw Error('暂时失败')
      return read(id)
    }
    await render(edition, { section: 0, thread: saved[0].id })
    await click('历史对谈')
    await click('第二轮')
    testAPI.threads = read
    await click('重试读取对谈')
    assert.match(container.querySelector('.chat-title .ellip')!.textContent!, /第二轮/)
  } finally {
    await close()
  }
})

test('换版本后的对照根据原书页号重建材料并标明材料版本', async () => {
  const { render, other, click, close, requests, fail } = await chatSession('compare')
  try {
    await render(other)
    await click('用 Codex 对照')
    await click('确认发送')
    const { conversations } = await import('../src/ui/components')
    const turn = conversations.get(other.id)!.turn
    await fail()
    assert.match(requests[0].prompt, /PDF · 第 2 页/)
    assert.doesNotMatch(requests[0].prompt, /EPUB · 第 1 节/)
    assert.equal(turn.edition, other.id)
    assert.equal(turn.view?.section, 1)
  } finally {
    await close()
  }
})

test('生成中换版本后失败只提示返回提问版本，不在错误的书上重发', async () => {
  const { render, edition, other, container, click, fail, close, visits, requests } =
    await chatSession('switch')
  try {
    await render(edition, { section: 0, laterId: 'pending' })
    await click('发送')
    await render(other)
    await fail()
    assert.doesNotMatch(container.querySelector('.recover')!.textContent!, /发送同一问题/)
    await click('返回提问版本')
    assert.equal(visits[0].id, edition.id)
    await render(edition, visits[0].dest)
    assert.equal(container.querySelector('textarea')!.value, '哪一座塔？')
    assert.match(container.querySelector('.pin')!.textContent!, /小灯塔/)
    assert.match(container.querySelector('.chat-title')!.textContent!, /稍后问/)
    assert.equal(requests.length, 1)
  } finally {
    await close()
  }
})

test('跨书笔记读取失败可重试，空搜索词也会区分未加载和空结果', async () => {
  const { act, render, edition, click, container, close } = await chatSession('pick')
  testAPI.list = async () => [edition]
  testAPI.marks = async () => {
    throw Error('暂时读不到')
  }
  try {
    await render(edition)
    await click('引用其他书')
    await click('其他书的笔记')
    const results = () => container.querySelector('.cross-results')!.textContent!
    assert.match(results(), /正在检索/)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220))
    })
    assert.match(results(), /未能/)
    testAPI.marks = async () => []
    await click('重试检索')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220))
    })
    assert.match(results(), /还没有可引用的笔记/)
  } finally {
    await close()
  }
})

test('删除对谈失败保留条目并告知，可直接重试', async () => {
  const { render, edition, click, container, close } = await chatSession('delete')
  testAPI.removeThread = async () => {
    throw Error('模拟只读')
  }
  try {
    await render(edition)
    await click('历史对谈')
    await click('删除对谈')
    await click('确认删除')
    const list = () => container.querySelector('.thread-list')!.textContent!
    assert.match(list(), /第一轮/)
    assert.match(list(), /未能删除/)
    testAPI.removeThread = async () => {}
    await click('确认删除')
    assert.doesNotMatch(container.querySelector('.chat-title')!.textContent!, /第一轮/)
  } finally {
    await close()
  }
})

test('提示词可还原，提交新模板后重开优先使用它，同时保留其他模板的草稿', async () => {
  const { act, h, root, container, close } = await renderSetup()
  const { Inquiry } = await import('../src/ui/inquiry')
  const { examplePlan } = await import('../src/core/inquiry')
  const book = { id: 'inquiry-synthetic', title: '合成样书' } as Book
  const another = { ...examplePlan, name: '样书例子', instruction: '怎样理解这句话？', lens: 'strict' }
  const settings: Record<string, unknown> = { inquiryPresets: [another] }
  testAPI.settings = async () => settings
  testAPI.setting = async (key, value) => {
    settings[key] = value
  }
  const picked = {
    x: 90,
    y: 100,
    bottom: 113,
    passage: { text: '旧桥', section: 0, start: 0, end: 2, title: '桥' },
  }
  const v = {
    sections: [{ text: '旧桥横跨海湾。', title: '桥' }],
    known: new Set([0]),
  } as unknown as import('../src/ui/volume').Volume
  const g = {
    editions: [book],
    answerSize: 14,
    agent: { mode: 'strict' },
  } as unknown as import('../src/ui/components').Global
  let sent = 0
  const render = async (key: number) =>
    act(async () =>
      root.render(
        h(Inquiry, {
          key,
          v,
          g,
          book,
          selection: picked,
          close: () => {},
          send: () => {
            sent++
          },
        }),
      ),
    )
  const input = () => container.querySelector('textarea')!
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input(),
        value,
      )
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  const choose = async (value: string) =>
    act(async () => {
      const field = container.querySelector('select')!
      field.value = value
      field.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
  try {
    await render(1)
    assert.equal(
      container.querySelector('[aria-label="回答依据"] button[aria-pressed="true"]')?.textContent,
      '仅限本书',
    )
    await type('未发送的草稿')
    const reset = [...container.querySelectorAll('button')].find((x) => x.textContent === '还原模板')
    assert.ok(reset)
    await act(async () => reset.click())
    assert.equal(input().value, examplePlan.instruction)
    await type('请保留另一份草稿')
    await choose(another.name)
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="提交自定义问题"]')!.click(),
    )
    assert.equal(sent, 1)
    await render(2)
    assert.equal(input().value, another.instruction)
    const lens = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[aria-label="回答依据"] button')].find(
        (x) => x.textContent === label,
      )!
    assert.equal(container.querySelectorAll('[aria-label="回答依据"] button').length, 2)
    assert.equal(lens('仅限本书').getAttribute('aria-pressed'), 'true')
    await act(async () => lens('开放讨论').click())
    await type('待核对的新内容')
    await render(3)
    assert.equal(input().value, '待核对的新内容')
    assert.equal(lens('仅限本书').getAttribute('aria-pressed'), 'false')
    assert.equal(lens('开放讨论').getAttribute('aria-pressed'), 'true')
    await choose(examplePlan.name)
    assert.equal(input().value, '请保留另一份草稿')
  } finally {
    await close()
  }
})

test('PDF 发起的全书问题在 EPUB 对照时定位到对应页的段落，缺失映射时不猜页', async () => {
  for (const mapped of [true, false]) {
    const { render, edition, other, saved, messages, requests, click, fail, close } = await chatSession(
      'reverse' + mapped,
    )
    try {
      const prior = saved[0].turns[0]
      saved[0].turns[0] = {
        ...prior,
        edition: other.id,
        view: { format: 'PDF', section: mapped ? 1 : 20, total: 21, start: 0, end: 3, progress: 0.4 },
      }
      await render(edition)
      await click('用 Codex 对照')
      if (mapped) {
        await click('确认发送')
        const { conversations } = await import('../src/ui/components')
        const turn = conversations.get(edition.id)!.turn
        await fail()
        assert.equal(turn.view?.section, 0)
        assert.equal(turn.view?.start, 4)
        assert.equal(turn.view?.format, 'EPUB')
        assert.equal(turn.edition, edition.id)
      } else {
        assert.match(messages.join(' '), /无法.*定位/)
        assert.equal(requests.length, 0)
      }
    } finally {
      await close()
    }
  }
})

test('在旧版本的历史对谈内新增本版问题，失败改用另一引擎沿用当前问题的坐标', async () => {
  const { render, other, requests, click, fail, close, act, container } = await chatSession(
    'retry-edition',
    'claude',
  )
  try {
    await render(other)
    const scope = container.querySelector<HTMLSelectElement>('[aria-label="提问范围"]')!
    const input = container.querySelector('textarea')!
    await act(async () => {
      scope.value = 'book'
      scope.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        '说说灯塔？',
      )
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await click('发送')
    await fail()
    await click('改用 Codex 发送同一问题')
    assert.equal(requests.length, 2)
    await fail()
    assert.match(requests[1].prompt, /PDF · 第 1 页/)
  } finally {
    await close()
  }
})

test('历史首项回到已保存的追问和选文，新建对谈恢复独立草稿和范围', async () => {
  const { render, edition, saved, container, root, act, click, close } = await chatSession('separate')
  saved[0].turns[0] = {
    ...saved[0].turns[0],
    scope: 'selection',
    refs: [{ section: 0, start: 0, end: 3, title: '第一节', text: '小灯塔' }],
  }
  const input = () => container.querySelector('textarea')!
  const scope = () => container.querySelector<HTMLSelectElement>('[aria-label="提问范围"]')!
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input(),
        value,
      )
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  try {
    await render(edition, { section: 0, thread: saved[0].id })
    await click('再次提问')
    await type('这个桥还在吗？')
    await click('新建对谈')
    assert.equal(input().value, '')
    await type('未发送的独立问题')
    await act(async () => {
      scope().value = 'read'
      scope().dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await click('历史对谈')
    await act(async () => container.querySelector<HTMLElement>('.thread-list b')!.click())
    assert.equal(input().value, '这个桥还在吗？')
    assert.match(container.querySelector('.pin')!.textContent!, /小灯塔/)
    await click('新建对谈')
    assert.equal(input().value, '未发送的独立问题')
    assert.equal(scope().value, 'read')
    await act(async () => root.render(null))
    await render(edition)
    assert.equal(input().value, '未发送的独立问题')
    assert.equal(scope().value, 'read')
  } finally {
    await close()
  }
})

test('同版本生成失败仍保留预写下一问，并可恢复原问题、选文和稍后问关联', async () => {
  const { render, edition, click, fail, container, close, act } = await chatSession('parallel-drafts')
  try {
    await render(edition, { section: 0, laterId: 'pending' })
    await click('发送')
    const input = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        '后来呢？',
      )
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await fail()
    assert.equal(input.value, '后来呢？')
    await click('历史对谈')
    await click('哪一座塔？')
    assert.equal(input.value, '哪一座塔？')
    assert.match(container.querySelector('.pin')!.textContent!, /小灯塔/)
    assert.match(container.querySelector('.chat-title')!.textContent!, /稍后问/)
    await click('历史对谈')
    await click('后来呢？')
    assert.equal(input.value, '后来呢？')
  } finally {
    await close()
  }
})
test('重试读取历史能够补回首次加载失败的稍后问和指定对谈，不覆盖新输入', async () => {
  for (const what of ['指定对谈', '稍后问', '已输入']) {
    const { render, edition, saved, click, container, close, act } = await chatSession('retry-' + what)
    const read = testAPI.threads!,
      defer = testAPI.deferred!
    try {
      if (what === '指定对谈')
        testAPI.threads = async () => {
          throw Error('暂时失败')
        }
      else
        testAPI.deferred = async () => {
          throw Error('暂时失败')
        }
      await render(edition, {
        section: 0,
        ...(what === '指定对谈' ? { thread: saved[1].id } : { laterId: 'pending' }),
      })
      const input = container.querySelector('textarea')!
      if (what === '已输入')
        await act(async () => {
          Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
            input,
            '手写新内容',
          )
          input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        })
      testAPI.threads = read
      testAPI.deferred = defer
      await click('重试读取对谈')
      if (what === '指定对谈')
        assert.match(container.querySelector('.chat-title .ellip')!.textContent!, /第二轮/)
      else assert.equal(input.value, what === '已输入' ? '手写新内容' : '哪一座塔？')
    } finally {
      await close()
    }
  }
})
test('阅读模式再次提问自由回答时采用当前附近范围，不生成空选文', async () => {
  const { saved, edition, render, click, container, close } = await chatSession('free-restored')
  try {
    saved[0].turns[0] = { ...saved[0].turns[0], mode: 'free', scope: undefined, refs: [] }
    await render(edition)
    await click('再次提问')
    assert.equal(container.querySelector<HTMLSelectElement>('[aria-label="提问范围"]')!.value, 'nearby')
  } finally {
    await close()
  }
})

async function singlePage() {
  const ui = await renderSetup()
  const { act, h, root, container } = ui
  const { Stage } = await import('../src/ui/stage')
  const { defaultPrefs } = await import('../src/core/types')
  const display = globalThis as typeof globalThis & { CSS: unknown; ResizeObserver: unknown }
  const prior = { CSS: display.CSS, ResizeObserver: display.ResizeObserver }
  Object.assign(globalThis, {
    CSS: {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  })
  const pending: Array<() => void> = []
  const points: number[] = [],
    jumps: import('../src/ui/volume').Destination[] = []
  const v = {
    sections: [
      { text: '', title: '首页' },
      { text: '', title: '次页' },
    ],
    pdf: {
      render: () =>
        new Promise<HTMLElement>((resolve) => pending.push(() => resolve(document.createElement('div')))),
    },
  }
  const dest = { section: 1 }
  const render = async (zoom: number, target: import('../src/ui/volume').Destination = dest) =>
    act(async () =>
      root.render(
        h(Stage, {
          volume: v,
          dest: target,
          prefs: { ...defaultPrefs, zoom, pdfText: false },
          rotation: 0,
          rev: 0,
          marks: [],
          g: {},
          format: 'PDF',
          onPoint: (p: { fraction: number }) => points.push(p.fraction),
          onJump: (d: import('../src/ui/volume').Destination) => jumps.push(d),
        } as unknown as import('../src/ui/stage').StageProps),
      ),
    )
  const dimensions = { clientWidth: 740, clientHeight: 600, scrollHeight: 1600 }
  const old = Object.getOwnPropertyDescriptors(dom.window.HTMLElement.prototype)
  const close = async () => {
    await ui.close()
    Object.assign(globalThis, prior)
    for (const k of Object.keys(dimensions)) {
      if (old[k]) Object.defineProperty(dom.window.HTMLElement.prototype, k, old[k])
      else Reflect.deleteProperty(dom.window.HTMLElement.prototype, k)
    }
  }
  try {
    for (const [k, value] of Object.entries(dimensions))
      Object.defineProperty(dom.window.HTMLElement.prototype, k, { value, configurable: true })
    await render(1)
    await act(async () => pending.shift()!())
    const paper = container.querySelector<HTMLElement>('.paper')!
    assert.equal(paper.scrollTop, 0)
    return { points, jumps, render, act, paper, pending, close }
  } catch (e) {
    await close()
    throw e
  }
}

test('连续缩放单页 PDF 期间沿用最后一次阅读位置，后续明确跳转优先', async () => {
  const { points, paper, render, pending, act, close } = await singlePage()
  try {
    await act(async () => {
      paper.scrollTop = 620
      paper.dispatchEvent(new dom.window.Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 12))
    })
    assert.equal(points.at(-1), 0.62)
    await render(1.2)
    await render(1.4)
    await act(async () => {
      for (const finish of pending.splice(0)) finish()
    })
    assert.equal(paper.scrollTop, 620)
    assert.equal(points.at(-1), 0.62)
    await render(1.6)
    await render(1.8, { section: 1, fraction: 0.31 })
    await act(async () => {
      for (const finish of pending.splice(0)) finish()
    })
    assert.equal(paper.scrollTop, 310)
  } finally {
    await close()
  }
})

test('从长 PDF 页首向上滚轮越界时衔接上一页末尾', async () => {
  const { jumps, paper, act, close } = await singlePage()
  try {
    await act(async () => {
      paper.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -150 }))
    })
    assert.deepEqual(jumps, [{ section: 0, fraction: 1 }])
  } finally {
    await close()
  }
})

test('回答保存失败后禁用对谈切换和再次发送入口，本地保存成功后恢复', async () => {
  const { render, edition, saved, click, container, close, finish, requests } =
    await chatSession('save-failed')
  saved[0].turns[0] = {
    ...saved[0].turns[0],
    scope: 'selection',
    refs: [{ start: 0, end: 3, text: '小灯塔', section: 0, title: '本节' }],
  }
  const persist = testAPI.saveThread!
  testAPI.saveThread = async () => {
    throw Error('暂时只读')
  }
  try {
    await render(edition)
    await click('再次提问')
    await click('发送')
    await finish()
    assert.match(container.textContent!, /回答已收到，保存失败/)
    const controls = () =>
      [
        '.here-button',
        '[aria-label="新建对谈"]',
        '[aria-label="历史对谈"]',
        '[aria-label="预览发送内容"]',
        '.compare',
      ].map((selector) => container.querySelector<HTMLButtonElement>(selector)!.disabled)
    assert.deepEqual(controls(), [true, true, true, true, true])
    testAPI.saveThread = persist
    await click('重试保存')
    assert.deepEqual(controls(), [false, false, false, false, false])
    assert.equal(requests.length, 1)
  } finally {
    await close()
  }
})

test('取消单书排版后保留 PDF 视口设置，未设置的属性沿用全局值', async () => {
  const { pdfViewport } = await import('../src/ui/reader-safety')
  const view = { pdfText: true, zoom: 1.75, fitPage: false, continuous: false }
  assert.deepEqual(pdfViewport({ ...view, size: 22, theme: 'dark', font: 'kai' }), view)
  assert.deepEqual(pdfViewport({ zoom: 1.1, widthPercent: 72 }), { zoom: 1.1 })
  assert.deepEqual(pdfViewport({ size: 18 }), {})
})
test('多版本标记读取期间已完成的保存和删除优先于旧快照，跨书同 ID 互不影响', async () => {
  const { mergeMarkChanges } = await import('../src/ui/reader-safety')
  const a = { book: 'a', id: '1', body: '旧' } as import('../src/core/types').Mark
  const b = { ...a, book: 'b' },
    c = { ...a, id: '3' },
    d = { ...a, id: '4' },
    fresh = { ...a, body: '最新' }
  const snapshot = [a, b, c]
  const edits = [{ mark: a, remove: true }, { mark: c, remove: true }, { mark: d }, { mark: fresh }]
  assert.deepEqual(mergeMarkChanges(snapshot, edits), [fresh, d, b])
  assert.deepEqual(mergeMarkChanges(snapshot, [{ mark: d }, { mark: d, remove: true }]), snapshot)
  assert.deepEqual(snapshot, [a, b, c])
})
test('折叠标题内空格交还给浏览器，普通正文仍可翻页', async () => {
  const { ownsSpace } = await import('../src/ui/reader-safety')
  const el = document.createElement('div')
  el.innerHTML =
    '<details><summary><span>在原版本查看</span></summary></details><button>复制</button><p>正文</p>'
  for (const name of ['span', 'button', 'summary']) assert.equal(ownsSpace(el.querySelector(name)), true)
  assert.equal(ownsSpace(el.querySelector('p')), false)
})
test('写入本书笔记时，长笔记来源不转换为第 1 节原文链接', async () => {
  const { answerForNote } = await import('../src/ui/reader-safety')
  const md = answerForNote(
    {
      answer: '个人观点[1]，原文[2]',
      refs: [
        {
          section: 0,
          start: 0,
          end: 0,
          text: '',
          noteType: '读者长笔记',
          note: '私人记录',
          title: '本书长笔记',
        },
        { section: 2, start: 3, end: 6, text: '小灯塔', title: '第三节' },
      ],
    },
    'a'.repeat(64),
  )
  assert.doesNotMatch(md, /section=1&|无法定位|私人记录/)
  assert.match(md, /读者长笔记 1/)
  assert.match(md, /section=3&start=3&end=6/)
})

test('稍后问入口读取失败期间保留已有的独立草稿', async () => {
  const { render, root, act, edition, click, container, close } = await chatSession('restore-single-on-retry')
  const defer = testAPI.deferred!
  try {
    await render(edition)
    await click('新建对谈')
    const box = () => container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        box(),
        '此前独立草稿',
      )
      box().dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await act(async () => root.render(null))
    testAPI.deferred = async () => {
      throw Error('暂时读取失败')
    }
    await render(edition, { section: 0, laterId: 'pending' })
    testAPI.deferred = defer
    await click('重试读取对谈')
    assert.equal(box().value, '哪一座塔？')
    await click('新建对谈')
    assert.equal(box().value, '此前独立草稿')
  } finally {
    await close()
  }
})
