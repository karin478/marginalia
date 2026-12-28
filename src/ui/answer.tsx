import { useMemo, useState } from 'react'
import type { Passage, Turn } from '../core/types'
import type { QuoteCheck } from '../core/provenance'
import { Modal } from './components'
import { useDiagrams } from './diagrams'
import { renderAnswer } from './text'

function Sites({ text }: { text: string }) {
  const [done, copied] = useState('')
  const urls = new Set<string>()
  for (const m of text.matchAll(/https:\/\/[^\s<>"'\u3000-\u303f\uFF00-\uFFEF]+/giu)) {
    const s = m[0].replace(/[.,;:!?\]}]+$/, '')
    if (s.length > 2048) continue
    try {
      const url = new URL(s.endsWith(')') && s.split(')').length > s.split('(').length ? s.slice(0, -1) : s)
      if (!url.username && !url.password && url.hostname.includes('.')) urls.add(url.href)
    } catch {}
    if (urls.size === 12) break
  }
  if (!urls.size) return null
  return (
    <div className="web-refs" aria-label="回答中的网址">
      <small>回答列出的网址 · 点击复制</small>
      {[...urls].map((url) => (
        <button
          className="ellip"
          title={url}
          key={url}
          onClick={() =>
            void navigator.clipboard
              .writeText(url)
              .then(() => copied(url))
              .catch(() => copied('error'))
          }
        >
          {done === url ? '已复制 · ' : ''}
          {url.slice(8)}
        </button>
      ))}
      {done === 'error' && <small>系统未允许复制，可复制整条回答。</small>}
    </div>
  )
}
function citationLabel(c: QuoteCheck) {
  switch (c.status) {
    case 'image':
      return '看附图 [' + c.source + ']'
    case 'absent':
      return '文字材料中未找到'
    case 'mismatch':
      return '编号不符，可能来自 [' + c.source + ']'
    case 'match':
      return '原文 [' + c.source + ']'
  }
}

export function Answer({
  turn: t,
  locate,
  saved = false,
}: {
  turn: Pick<Turn, 'answer' | 'refs' | 'web'>
  locate: (r: Passage) => void
  saved?: boolean
}) {
  const { html, checks, invalid, resolve } = useMemo(() => renderAnswer(t.answer, t.refs), [t.answer, t.refs])
  const diagram = useDiagrams(html)
  const [picture, show] = useState<QuoteCheck>()
  const visual = checks.filter((c) => c.status === 'image').length
  const missed = checks.filter((c) => c.status === 'absent' || c.status === 'mismatch').length
  const label =
    [missed ? missed + ' 处引文未核对' : '', visual ? visual + ' 处引文需看图核对' : '']
      .filter(Boolean)
      .join(' · ') || checks.length + ' 处引文匹配原字句'
  return (
    <>
      <div
        ref={diagram}
        className="answer"
        onClick={(e) => {
          const r = resolve(e.target as Element)
          if (r) locate(r)
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {t.web && <Sites text={t.answer} />}
      {!saved && !!checks.length && (
        <details className="proof">
          <summary className={missed ? 'warn' : ''}>{label}</summary>
          {checks.length > visual && <p>只比对引号内的字句，忽略空白。观点和推论需要自行判断。</p>}
          {!!visual && <p>图片中的字需要你对照查看。只打开本次发送的附图。</p>}
          {checks.map((c, i) => (
            <button
              key={i}
              onClick={() => {
                if (c.status === 'image') show(c)
                else if (c.ref) locate(c.ref)
              }}
              disabled={!c.ref}
            >
              <strong>{citationLabel(c)}</strong>“{c.quote}”
            </button>
          ))}
        </details>
      )}
      {!saved && invalid.length > 0 && (
        <small className="warn">无法核对的编号 {invalid.map((n) => '[' + n + ']').join(' ')}</small>
      )}
      {picture?.ref?.image && (
        <Modal title="看图核对引文" wide close={() => show(undefined)}>
          <div className="picture-quote">
            <small>
              {picture.ref.sourceTitle && '《' + picture.ref.sourceTitle + '》 · '}
              {picture.ref.title}
            </small>
            <blockquote>“{picture.quote}”</blockquote>
            <img src={picture.ref.image} alt="这条回答实际收到的附图" />
          </div>
          <div className="actions">
            <button
              className="subtle"
              onClick={() => {
                show(undefined)
                locate(picture.ref!)
              }}
            >
              定位原页
            </button>
            <button className="primary" onClick={() => show(undefined)}>
              回到对谈
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
