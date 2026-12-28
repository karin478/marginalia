import { useState } from 'react'
import { BookA, BookOpen, Check, Download, MessageCircleQuestion, PenLine, Search } from 'lucide-react'
import type { Book, Mark } from '../core/types'
import { errText } from '../core/types'
import { clozeWord, vocabularyTsv } from '../core/vocabulary'
import { api, conversations, Empty, Icon, Modal, type Global } from './components'
import { NoteEditor } from './panels'
import type { Destination } from './volume'

type Props = {
  words: Mark[]
  books: Book[]
  open: (b: Book, d: Destination) => void
  update: (m: Mark, drop?: boolean) => void
  g: Global
}
type Filter = 'all' | 'pending' | 'learned'
export function Vocabulary({ words, books, open, update, g }: Props) {
  const [filter, sort] = useState<Filter>('all')
  const [text, search] = useState('')
  const [editing, edit] = useState<Mark>()
  const [cards, review] = useState<Mark[]>([])
  const [pos, advance] = useState(0)
  const [answer, reveal] = useState(false)
  const [busy, saving] = useState(false)
  const card = cards[pos]
  const titles = new Map(books.map((b) => [b.id, b]))
  const q = text.trim().toLocaleLowerCase()
  const matches = words.filter(
    (w) =>
      !q ||
      [w.text, w.body, w.context?.text, w.title, titles.get(w.book)?.title, ...(w.tags ?? [])]
        .join(' ')
        .toLocaleLowerCase()
        .includes(q),
  )
  const waiting = matches.filter((w) => !w.learned)
  const mastered = matches.filter((w) => w.learned)
  const visible = filter === 'all' ? matches : filter === 'learned' ? mastered : waiting
  const round = filter === 'all' && waiting.length ? waiting : visible
  const change = async (n: Mark, drop = false) => {
    if (busy) return false
    saving(true)
    try {
      if (drop) await api.removeMark(n.book, n.id)
      else await api.saveMark(n)
      update(n, drop)
      edit(undefined)
      return true
    } catch (e) {
      g.toast(errText(e))
      return false
    } finally {
      saving(false)
    }
  }
  const next = async (learned: boolean) => {
    if (!card || !(await change({ ...card, learned }))) return
    if (pos + 1 === cards.length) {
      review([])
      g.toast('这一轮复习了 ' + cards.length + ' 个词')
    } else advance(pos + 1)
    reveal(false)
  }
  const download = async () => {
    if (await api.exportVocabulary(vocabularyTsv(books, visible)))
      g.toast('已导出 ' + visible.length + ' 个词和例句')
  }
  const go = (n: Mark, ask = false) => {
    const book = titles.get(n.book)
    if (!book) return
    if (ask && conversations.get(n.book)) {
      g.toast('请先打开这本书查看上一条对谈，再问用法。')
      return
    }
    open(book, { section: n.section, start: n.start, end: n.end, ...(ask ? { word: n } : {}) })
  }
  if (!words.length)
    return (
      <Empty
        icon={<BookA />}
        title="从书里收集词句"
        description="选中一个词或短语，点「加入生词本」。这里会保留原句、出处和你写下的词义。"
      />
    )
  const gap = card ? clozeWord(card) : null
  return (
    <section className="vocabulary">
      <div className="row word-tools">
        <div className="search row">
          <Search />
          <input value={text} placeholder="在生词本中查找" onChange={(e) => search(e.target.value)} />
        </div>
        <button
          className="outline"
          disabled={!visible.length}
          onClick={() => void download()}
          title="按词语、原句、释义、书名和原文链接的顺序导出当前列表"
        >
          <Download />
          导出 TSV
        </button>
        <button
          className="primary"
          disabled={!round.length}
          onClick={() => {
            review(round)
            advance(0)
            reveal(false)
          }}
        >
          <BookA />
          开始复习
        </button>
      </div>
      <div className="row word-tabs">
        {(
          [
            ['all', '全部', matches],
            ['pending', '待复习', waiting],
            ['learned', '已掌握', mastered],
          ] as const
        ).map(([key, title, list]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            aria-label={'查看' + title}
            onClick={() => sort(key)}
          >
            {title} <span>{list.length}</span>
          </button>
        ))}
      </div>
      {visible.length === 0 ? (
        <Empty icon={<BookA />} title="这里还没有词条" description="换个关键词，或看看其他分组。" />
      ) : (
        visible.map((n) => (
          <article className="word-entry" key={n.book + n.id}>
            <div className="word-name">
              <h2>{n.text}</h2>
              <button
                title="更改复习状态"
                className="word-state row"
                aria-pressed={!!n.learned}
                disabled={busy}
                onClick={() => void change({ ...n, learned: !n.learned })}
              >
                {n.learned ? (
                  <>
                    <Check />
                    已掌握
                  </>
                ) : (
                  '待复习'
                )}
              </button>
            </div>
            <div className="word-detail">
              {n.context?.text && n.context.text !== n.text && (
                <p className="word-sentence">{n.context.text}</p>
              )}
              {n.body && <p>{n.body}</p>}
              <button className="word-source row" title="回到原文" onClick={() => go(n)}>
                <BookOpen />
                <span className="ellip">
                  {titles.get(n.book)?.title} · {n.title}
                </span>
              </button>
            </div>
            <div className="row word-actions">
              <button className="subtle row" onClick={() => go(n, true)}>
                <MessageCircleQuestion />
                问用法
              </button>
              <Icon name={'编辑生词 ' + n.text} onClick={() => edit(n)}>
                <PenLine />
              </Icon>
            </div>
          </article>
        ))
      )}
      {editing && (
        <NoteEditor
          note={editing}
          save={(n) => void change(n)}
          remove={(n) => void change(n, true)}
          close={() => edit(undefined)}
        />
      )}
      {card && (
        <Modal title={'复习生词  ·  ' + (pos + 1) + ' / ' + cards.length} close={() => review([])}>
          <div className="word-practice" aria-live="polite">
            <small>
              {answer
                ? titles.get(card.book)?.title + ' · ' + card.title
                : '第 ' + (card.section + 1) + ' 节'}
            </small>
            <p>{answer ? (card.context?.text ?? card.text) : (gap ?? card.text)}</p>
            {answer ? (
              <>
                <h3>{card.text}</h3>
                <div>{card.body || '还没有写下词义。'}</div>
              </>
            ) : (
              <div className="muted">{gap ? '回忆空白处的词和用法。' : '回忆这个词的含义。'}</div>
            )}
          </div>
          <div className="actions">
            <button className="subtle" onClick={() => go(card)}>
              回到原文
            </button>
            {answer ? (
              <>
                <button disabled={busy} className="outline" onClick={() => void next(false)}>
                  留待复习
                </button>
                <button disabled={busy} className="primary" onClick={() => void next(true)}>
                  已掌握
                </button>
              </>
            ) : (
              <button className="primary" data-focus="1" onClick={() => reveal(true)}>
                显示答案
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  )
}
