import { useState } from 'react'
import { ArrowUpRight, FolderOpen, MessagesSquare, Check, Copy } from 'lucide-react'
import { api, Modal, writeClipboard, type Global } from './components'
import { errText, type Book, type DesktopRequest } from '../core/types'
import './desktop.css'

type Position = NonNullable<DesktopRequest['position']>
type Props = {
  book: Book
  capture: () => Position
  sharePosition: boolean
  g: Global
}
export function DesktopButton({ book, capture, sharePosition, g }: Props) {
  const [copied, confirm] = useState('')
  const [position, at] = useState<Position>()
  const [attached, attach] = useState(true)
  const [include, share] = useState(sharePosition)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const choose = () => {
    fail('')
    confirm('')
    share(sharePosition)
    attach(true)
    at(capture())
  }
  const handoff = async (target: DesktopRequest['target']) => {
    if (!position || busy) return
    working(true)
    fail('')
    try {
      await api.desktop({
        book: attached ? book.id : null,
        target,
        position: attached && include ? position : null,
      })
      at(undefined)
      if (target !== 'finder' && attached) g.toast('本书资料已就绪，请在桌面应用中确认后发送。')
    } catch (e) {
      fail(errText(e))
    } finally {
      working(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="desktop-open row"
        aria-label="桌面讨论"
        aria-haspopup="dialog"
        title="用 Codex 或 Claude Code 打开这本书"
        onClick={choose}
      >
        <MessagesSquare size={16} />
        桌面讨论
        <ArrowUpRight size={14} />
      </button>
      {position && (
        <Modal
          title="桌面讨论"
          close={() => {
            if (!busy) at(undefined)
          }}
        >
          <div className="desktop-sheet">
            <label className="desktop-book row">
              <input
                aria-label="附上这本书"
                type="checkbox"
                checked={attached}
                onChange={(e) => attach(e.target.checked)}
                disabled={busy}
              />
              附上这本书
              <strong className="ellip" title={book.title}>
                {book.title}
              </strong>
              <span>{book.format}</span>
            </label>
            <label className="desktop-location">
              <input
                type="checkbox"
                aria-label="附上当前位置和回书链接"
                checked={attached && include}
                disabled={!attached || busy}
                onChange={(e) => share(e.target.checked)}
              />
              附上当前位置和回书链接
              <span>
                第 {position.section + 1} {book.format === 'PDF' ? '页' : '节'}
              </span>
            </label>
            <div className="desktop-choices">
              {(['codex', 'claude'] as const).map((target) => {
                const name = target === 'codex' ? 'Codex' : 'Claude Code'
                return (
                  <button
                    type="button"
                    key={target}
                    className="row"
                    aria-label={'用 ' + name + ' 打开'}
                    disabled={busy}
                    onClick={() => void handoff(target)}
                  >
                    <span aria-hidden="true" className={'agent-mark ' + target}>
                      {target === 'codex' ? 'C' : '✳'}
                    </span>
                    用 {name} 打开
                    <ArrowUpRight size={17} />
                  </button>
                )
              })}
            </div>
            {attached ? (
              <>
                <p>
                  两个应用共用本书的本机资料夹，含全书材料，不含笔记、对谈或草稿。首次打开可能需要确认文件夹。
                </p>
                <p>只预填提示词，由你发送。桌面端使用自己的模型和权限设置。</p>
              </>
            ) : (
              <p>打开独立的空白对谈目录，不附书名、原文、位置或草稿。</p>
            )}
            {error && <p role="alert">{error}</p>}
            {attached && (
              <button
                className="row desktop-reveal"
                type="button"
                disabled={busy}
                onClick={() => void handoff('finder')}
              >
                <FolderOpen size={15} />
                {busy ? '正在准备本书资料…' : '在访达中查看资料'}
              </button>
            )}
            <section className="desktop-follow">
              <strong>在已有对话里跟随阅读</strong>
              {g.agent.liveReading === false ? (
                <p>请先在「阅读设置」里开启「同步到本机阅读连接」。</p>
              ) : (
                <>
                  <p>复制命令到对话中发送一次。每次追问时，助手会重新读取当前书和位置。</p>
                  {(['Codex', 'Claude Code'] as const).map((name) => {
                    const command = name === 'Codex' ? '$connect-to-book-app' : '/connect-to-book-app'
                    return (
                      <button
                        type="button"
                        className="row"
                        key={name}
                        aria-label={'复制 ' + name + ' 连接命令'}
                        title={'复制 ' + command}
                        onClick={() =>
                          void writeClipboard(command, {
                            toast: (text) => {
                              confirm(text === '已复制' ? name : '')
                              if (text !== '已复制') fail(text)
                            },
                          })
                        }
                      >
                        <span>{name}</span>
                        <code>{command}</code>
                        {copied === name ? <Check size={15} aria-label="已复制" /> : <Copy size={14} />}
                      </button>
                    )
                  })}
                </>
              )}
            </section>
          </div>
        </Modal>
      )}
    </>
  )
}
