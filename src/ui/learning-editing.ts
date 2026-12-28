import type { StudyTurn, Topic } from '../core/learning'

// A drag ending outside an answer must never bring the adjacent question into a branch.
export function answerSelection(root: Element, selection: Selection | null) {
  if (!selection?.rangeCount || selection.isCollapsed || !root.contains(selection.anchorNode)) return
  const range = selection.getRangeAt(0).cloneRange()
  if (!root.contains(range.startContainer)) range.setStart(root, 0)
  if (!root.contains(range.endContainer)) range.setEnd(root, root.childNodes.length)
  const text = range.toString()
  const quote = text.trim()
  if (!quote) return
  const prefix = root.ownerDocument.createRange()
  prefix.selectNodeContents(root)
  prefix.setEnd(range.startContainer, range.startOffset)
  return { range, quote, offset: prefix.toString().length + text.indexOf(quote) }
}

export function refillQuestion(
  buffer: Pick<Topic, 'draft' | 'refs'>,
  turn: Pick<StudyTurn, 'question' | 'refs'>,
  confirm: (message: string) => boolean,
) {
  const replacingReferences =
    buffer.refs.length > 0 &&
    (buffer.refs.length !== turn.refs.length ||
      buffer.refs.some((v, i) => {
        const old = turn.refs[i]
        return (
          v.space !== old.space ||
          v.node !== old.node ||
          v.name !== old.name ||
          v.text !== old.text ||
          !!v.trimmed !== !!old.trimmed
        )
      }))
  const replacingText = !!buffer.draft && buffer.draft !== turn.question
  if (
    (replacingText || replacingReferences) &&
    !confirm(
      replacingReferences
        ? '当前引用与这条问题的引用不同。替换输入框中的草稿和引用？'
        : '用这条问题替换输入框中的草稿？',
    )
  )
    return false
  buffer.draft = turn.question
  buffer.refs = [...turn.refs]
  return true
}

export const questionLimit = 23000
// Browsers enforce maxlength before onChange, so reject the entire paste at the clipboard boundary.
export function guardQuestionPaste(
  e: {
    currentTarget: Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>
    clipboardData: Pick<DataTransfer, 'getData'>
    preventDefault: () => void
  },
  warn: (message: string) => void,
) {
  const { value, selectionStart, selectionEnd } = e.currentTarget
  const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
  if (value.length - (selectionEnd - selectionStart) + text.length <= questionLimit) return
  e.preventDefault()
  warn('问题最多 23,000 字。本次未粘贴，原草稿已保留。请缩短问题或用「添加材料」放入长文。')
}
