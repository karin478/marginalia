import { useState, useRef, useEffect } from 'react'
import { Plus, PenLine, ArrowDownLeft, Search } from 'lucide-react'
import { saveQuestion, insertQuestion, builtInQuestions, type QuestionForm } from '../core/prompts'
import { uid, errText } from '../core/types'
import { api, Icon, Modal } from './components'

type Props = { draft: string; take: (value: string) => void; close: () => void }
export function QuestionForms({ draft, take, close }: Props) {
  const [forms, setForms] = useState<QuestionForm[]>()
  const [q, search] = useState('')
  const [editing, edit] = useState<QuestionForm>()
  const [confirm, warn] = useState<'leave' | 'delete'>()
  const [error, fail] = useState('')
  const [busy, write] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    void api
      .settings()
      .then((s) => setForms(s.savedQuestions ?? []))
      .catch((e) => fail(errText(e)))
  }, [])
  useEffect(() => {
    input.current?.focus()
  }, [editing?.id])
  const old = forms?.find((x) => x.id === editing?.id)
  const dirty = editing && (editing.title !== (old?.title ?? '') || editing.body !== (old?.body ?? draft))
  const cancel = () => {
    if (!editing) return close()
    if (dirty && confirm !== 'leave') return warn('leave')
    edit(undefined)
    warn(undefined)
    fail('')
  }
  const save = async (drop = false) => {
    if (!editing || !forms || busy) return
    if (drop && confirm !== 'delete') return warn('delete')
    write(true)
    try {
      const list = drop ? forms.filter((q) => q.id !== editing.id) : saveQuestion(forms, editing)
      await api.setting('savedQuestions', list)
      setForms(list)
      search('')
      edit(undefined)
      warn(undefined)
      fail('')
    } catch (e) {
      fail(errText(e))
    } finally {
      write(false)
    }
  }
  const keyword = q.trim().toLocaleLowerCase()
  const shown = [...(forms ?? []), ...builtInQuestions].filter((t) =>
    [t.title, t.body].join(' ').toLocaleLowerCase().includes(keyword),
  )
  const use = (item: QuestionForm) => {
    try {
      take(insertQuestion(item.body, draft))
    } catch (e) {
      fail(errText(e))
    }
  }
  return (
    <Modal title={editing ? (old ? '编辑问法' : '新建问法') : '常用问法'} close={cancel} wide={!editing}>
      {editing ? (
        <form
          className="question-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <label>
            问法名称
            <input
              ref={input}
              placeholder="例如，作者如何排除其他解释"
              maxLength={48}
              value={editing.title}
              onChange={(e) => edit({ ...editing, title: e.target.value })}
            />
          </label>
          <label>
            问法内容
            <textarea
              rows={6}
              maxLength={6000}
              placeholder="写下希望重复使用的问题"
              value={editing.body}
              onChange={(e) => edit({ ...editing, body: e.target.value })}
            />
          </label>
          <p className="hint">只保存名称和问题文字，随书库备份。不会保存当前选文或模型设置。</p>
          {confirm === 'leave' && <p className="warn">尚有未保存的修改。</p>}
          <div className="actions">
            {old && (
              <button className="danger" disabled={busy} type="button" onClick={() => void save(true)}>
                {confirm === 'delete' ? '确认删除' : '删除问法'}
              </button>
            )}
            <button className="outline" disabled={busy} type="button" onClick={cancel}>
              {confirm === 'leave' ? '放弃修改' : '取消'}
            </button>
            <button className="primary" disabled={busy} type="submit">
              保存问法
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="row forms-tools">
            <div className="search row">
              <Search />
              <input
                ref={input}
                data-focus="1"
                placeholder="搜索常用问法"
                value={q}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && shown[0] && forms) {
                    e.preventDefault()
                    use(shown[0])
                  }
                }}
              />
            </div>
            <button
              className="primary"
              disabled={!forms}
              onClick={() => {
                fail('')
                edit({ id: uid(), title: '', body: draft })
              }}
            >
              <Plus />
              新建问法
            </button>
          </div>
          <p className="hint">
            {draft ? '选中的问法会放在草稿前面，原问题会保留。' : '选择问法填入输入框，回车可选第一条。'}
            保留当前范围和选文，不自动发送。
          </p>
          <div className="form-list">
            {forms && !shown.length && <p className="muted">没有找到相符的问法。</p>}
            {shown.map((item) => {
              const builtIn = builtInQuestions.includes(item)
              return (
                <div className="form-choice row" key={item.id}>
                  <button
                    className="form-use row"
                    aria-label={'使用 ' + item.title}
                    onClick={() => use(item)}
                  >
                    <strong>
                      {item.title}
                      {!builtIn && <small>我的</small>}
                    </strong>
                    <span>{item.body}</span>
                  </button>
                  {builtIn ? (
                    <ArrowDownLeft />
                  ) : (
                    <Icon
                      name={'编辑问法 ' + item.title}
                      onClick={() => {
                        edit(item)
                        fail('')
                      }}
                    >
                      <PenLine />
                    </Icon>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
      {error && (
        <p className="warn hint" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
