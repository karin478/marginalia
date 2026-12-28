import { useState, useRef } from 'react'
import { Pencil } from 'lucide-react'
import { itemTitle, type JournalItem } from '../core/journal'

export function AttachmentName({
  item,
  commit,
  compact = false,
}: {
  item: JournalItem
  commit: (name: string) => void
  compact?: boolean
}) {
  const [draft, setDraft] = useState<string>()
  const cancelled = useRef(false)
  const what = compact ? '附件' : item.kind === 'map' ? '思维导图' : '白板'
  const title = '重命名' + what + (compact ? ' ' + item.name : '')
  if (draft === undefined)
    return (
      <button
        className={compact ? 'rename-item' : 'board-title row'}
        aria-label={title}
        title={compact ? title : item.name + ' · 点按重命名'}
        onClick={() => {
          cancelled.current = false
          setDraft(item.name)
        }}
      >
        {!compact && <b className="ellip">{item.name}</b>}
        <Pencil size={13} aria-hidden="true" />
      </button>
    )
  return (
    <input
      autoFocus
      className="board-title"
      aria-label={what + '名称'}
      value={draft}
      maxLength={60}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        const value = itemTitle(e.currentTarget.value)
        if (!cancelled.current && value && value !== item.name) commit(value)
        setDraft(undefined)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape') cancelled.current = true
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
    />
  )
}
