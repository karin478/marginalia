import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideChapters, guidePassages } from '../src/core/guide-source'
import { firstGuideChapter, isGuidePreface, nextGuideChapter } from '../src/core/guide-scope'
import { selectedGuideChapters, type GuideChapter } from '../src/core/guide'
import { chapterRange, type Toc, type Volume } from '../src/ui/volume'

async function discover(texts: string[], toc: Toc[]) {
  const sections = texts.map((text, section) => ({ text, section, title: '第 ' + (section + 1) + ' 节' }))
  const volume = { sections, toc } as unknown as Volume
  const chapters = await guideChapters(volume, chapterRange)
  return chapters.map((c) => ({
    id: c.id,
    title: c.title,
    body: guidePassages(c, sections)
      .map((p) => p.text)
      .join(''),
  }))
}

test('编分隔页不计章，编内各章可单独选取，章下小节归入本章', async () => {
  const texts = [
    '第一编',
    '第一章 雾起',
    '第一节 海面',
    '第二节 雾中',
    '第二章 灯塔',
    '第二编',
    '第一章 归航',
  ]
  const toc = texts.map((title, section) => ({ title, section, depth: [0, 1, 2, 2, 1, 0, 1][section] }))
  assert.deepEqual(await discover(texts, toc), [
    { id: 'c1', title: '第一编 · 第一章 雾起', body: texts.slice(1, 4).join('') },
    { id: 'c2', title: '第一编 · 第二章 灯塔', body: texts[4] },
    { id: 'c3', title: '第二编 · 第一章 归航', body: texts[6] },
  ])
})

test('封面和版权与正文同级，对正文下的同文件锚点逐章分割，保留多层目录', async () => {
  const text = '第一章 晨光\n第一节 甲\n第二章 暮色\n乙'
  assert.deepEqual(
    await discover(
      ['封面', '版权页', text, '附录'],
      [
        { title: '封面', section: 0, depth: 0 },
        { title: '版权页', section: 1, depth: 0 },
        { title: '正文', section: 2, depth: 0 },
        { title: '第一卷', section: 2, depth: 1 },
        { title: '第一章 晨光', section: 2, depth: 2 },
        { title: '第一节 甲', section: 2, depth: 3, start: text.indexOf('第一节') },
        { title: '第二章 暮色', section: 2, depth: 2, start: text.indexOf('第二章') },
        { title: '注释', section: 3, depth: 0 },
      ],
    ),
    [
      { id: 'c1', title: '第一章 晨光', body: text.slice(0, text.indexOf('第二章')) },
      { id: 'c2', title: '第二章 暮色', body: text.slice(text.indexOf('第二章')) },
    ],
  )
})

test('直属章节不必恰好排在第一个子项，且不会下钻到章内目录', async () => {
  const texts = ['版权', '正文', '导论', '第一章 起航', '第一节', '第二章 靠岸']
  const toc = texts.map((title, section) => ({ title, section, depth: [0, 0, 1, 1, 2, 1][section] }))
  assert.deepEqual(
    (await discover(texts, toc)).map((c) => c.title),
    ['导论', '第一章 起航', '第二章 靠岸'],
  )
})

test('扁平目录中章后的同级编号小节仍归原章', async () => {
  const texts = ['封面', '正文', '第一章 启程', '第一节 起风', '第二节 下雨', '第二章 回家', '§ 1']
  const toc = texts.map((title, section) => ({ title, section, depth: section < 2 ? 0 : 1 }))
  assert.deepEqual(await discover(texts, toc), [
    { id: 'c1', title: texts[2], body: texts.slice(2, 5).join('') },
    { id: 'c2', title: texts[5], body: texts.slice(5).join('') },
  ])
})

test('多卷书优先试读第一章，按卷识别序言并允许手选卷首导语', async () => {
  for (const unit of ['编', '篇', '卷', '冊', '部分']) {
    const titles = [
      '出版说明',
      '第一' + unit + ' 起航',
      '序言',
      '第一章 风',
      '第二' + unit + ' 返航',
      '序言',
      '第一章 雨',
    ]
    const toc = titles.map((title, section) => ({ title, section, depth: [0, 0, 1, 1, 0, 1, 1][section] }))
    const sections = titles.map((title, section) => ({
      section,
      title,
      text: title + '\n这里有独立的正文。',
    }))
    const chapters: GuideChapter[] = (
      await guideChapters({ toc, sections } as unknown as Volume, chapterRange)
    ).map((source) => ({ source }))
    assert.equal(firstGuideChapter(chapters), 'c4', unit)
    assert.equal(isGuidePreface(chapters[2].source.title), true, unit)
    assert.deepEqual(
      selectedGuideChapters({ chapters, selection: ['c2'] }).map((c) => c.source.title),
      [titles[1] + ' · 卷首导语'],
    )
    chapters[3].rounds = []
    assert.equal(nextGuideChapter(chapters)?.source.id, 'c7', unit)
  }
})

test('没有编号的正文也优先于出版说明和自动保留的导语，正常导言仍可试读', async () => {
  const titles = ['出版说明', '上篇', '导言', '风', '下篇', '雨']
  const toc = titles.map((title, section) => ({ title, section, depth: [0, 0, 1, 1, 0, 1][section] }))
  const sections = titles.map((title, section) => ({ section, title, text: title + '\n这里有独立的正文。' }))
  const chapters = (await guideChapters({ toc, sections } as unknown as Volume, chapterRange)).map(
    (source) => ({ source }),
  )
  assert.equal(firstGuideChapter(chapters), 'c3')
  assert.equal(chapters[2].source.title, '上篇 · 导言')
  assert.equal(isGuidePreface('上篇 · 第一章 简介'), false)
  assert.equal(isGuidePreface('下篇 · 序列的检测'), false)
})

test('卷首导语可单独选，不丢原文或把纯标题当导语', async () => {
  const intro = '第一部分\n🌊 这里有卷首的必要说明。\n'
  const rows = await discover(
    [intro + '第一章 风', '## 第 二 部 分\n', '第二章 雨'],
    [
      { title: '第一部分', section: 0, depth: 0 },
      { title: '第一章 风', section: 0, depth: 1, start: intro.length },
      { title: '第二部分', section: 1, depth: 0 },
      { title: '第二章 雨', section: 2, depth: 1 },
    ],
  )
  assert.equal(rows.length, 3)
  assert.match(rows[0].title, /第一部分.*导语/)
  assert.deepEqual(
    rows.map((r) => r.body),
    [intro, '第一章 风', '第二章 雨'],
  )
})

test('单一无章号的标题只含节、小节或编号标题时，整章仍是一章', async () => {
  for (const children of [
    ['第一节 起因', '第二节 经过'],
    ['§ 1', '§ 2'],
    ['1.1 起因', '1.2 经过'],
    ['Section 1', 'Section 2'],
  ]) {
    const texts = ['海上的一天', ...children]
    const toc = texts.map((title, section) => ({ title, section, depth: section ? 1 : 0 }))
    assert.deepEqual(await discover(texts, toc), [{ id: 'c1', title: texts[0], body: texts.join('') }])
  }
})
