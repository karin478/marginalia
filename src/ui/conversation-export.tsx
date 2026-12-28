import { useMemo, useState } from 'react'
import { conversationMarkdown, type TranscriptMode } from '../core/conversation-md'
import { type Book, type Turn, errText, providerName } from '../core/types'
import { api, Modal } from './components'

type Props = {
  book: Pick<Book, 'id' | 'title'>
  turns: Turn[]
  toast: (s: string) => void
  close: () => void
}
export function ConversationExport({ book, turns, toast, close }: Props) {
  const available = useMemo(() => turns.filter((t) => !t.error && t.answer.trim()), [turns])
  const [picked, pick] = useState(() => available.map(() => true))
  const [mode, choose] = useState<TranscriptMode>('links')
  const [preview, inspect] = useState(false)
  const [error, fail] = useState('')
  const [saving, busy] = useState(false)
  const selected = available.filter((_, i) => picked[i])
  const all = selected.length === available.length
  const content = useMemo(
    () =>
      preview
        ? conversationMarkdown(
            book,
            available.filter((_, i) => picked[i]),
            mode,
          )
        : '',
    [preview, book, available, picked, mode],
  )
  async function write() {
    if (!content || saving) return
    busy(true)
    fail('')
    try {
      if (await api.exportMd(book.title + ' · 对谈', content)) {
        toast('已导出 ' + selected.length + ' 轮对谈')
        close()
      }
    } catch (e) {
      fail('保存失败，' + errText(e))
    } finally {
      busy(false)
    }
  }
  return (
    <Modal
      title={preview ? '预览对谈文件' : '导出本次对谈'}
      close={() => {
        if (!saving) close()
      }}
      wide
    >
      <div className="prompt-review transcript">
        {preview ? (
          <pre className="preview">{content}</pre>
        ) : (
          <>
            <div className="row spread transcript-meta">
              <span className="ellip">
                《{book.title}》 · 已选 {selected.length} / {available.length} 轮
              </span>
              <button className="subtle" onClick={() => pick(available.map(() => !all))}>
                {all ? '取消全选' : '全选'}
              </button>
            </div>
            <div className="transcript-list">
              {available.map((turn, i) => (
                <label className="source-option" key={i}>
                  <input
                    type="checkbox"
                    checked={picked[i]}
                    aria-label={'导出第 ' + (i + 1) + ' 轮'}
                    onChange={() => pick(picked.map((v, j) => (i === j ? !v : v)))}
                  />
                  <div>
                    <b>
                      第 {i + 1} 轮 · {providerName[turn.provider]}
                    </b>
                    <span>{turn.question}</span>
                  </div>
                </label>
              ))}
            </div>
            <div className="row spread transcript-mode">
              <b>导出内容</b>
              <select
                aria-label="导出内容"
                value={mode}
                onChange={(e) => choose(e.target.value as TranscriptMode)}
              >
                <option value="text">仅问答</option>
                <option value="links">问答与回书链接</option>
                <option value="evidence">附原文与笔记</option>
              </select>
            </div>
            <p className="muted">
              {mode === 'links'
                ? '附上本机定位链接和引用书名，不附整段材料。'
                : mode === 'text'
                  ? '仅保留书名、问题、回答及检索说明。'
                  : '包含回书链接、本轮附带的原文、笔记和追问引用。'}
              问答本身也可能含有摘录或个人内容。不会附上图片文件。
            </p>
          </>
        )}
      </div>
      {error && (
        <p className="warn transcript-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions review-actions">
        {preview && (
          <button
            className="subtle"
            disabled={saving}
            onClick={() => {
              fail('')
              inspect(false)
            }}
          >
            返回选择
          </button>
        )}
        {preview ? (
          <button className="primary" disabled={!content || saving} onClick={() => void write()}>
            保存 Markdown
          </button>
        ) : (
          <button className="primary" disabled={!selected.length} onClick={() => inspect(true)}>
            预览文件
          </button>
        )}
      </div>
    </Modal>
  )
}
