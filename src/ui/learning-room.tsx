import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { typeShortcut } from './floating'
import { zoomOpenDiagram } from './diagrams'
import {
  ArrowLeft,
  ChevronDown,
  Columns2,
  FileText,
  Network,
  Plus,
  Search,
  Settings2,
  SquarePen,
  ArrowUp,
  Paperclip,
  X,
  Waypoints,
  Map as MapIcon,
} from 'lucide-react'
import {
  byID,
  blankCard,
  blankName,
  branchInput,
  nameLimit,
  removeCard,
  topicTitle,
  rememberBranch,
  discardBranch,
  type BranchDraft,
  child,
  here,
  lastOrigin,
  requestFor,
  newSpace,
  addRoot,
  pointTo,
  addMaterial,
  type Space,
  type Topic,
  type Origin,
  type LearningStart,
  type MaterialInput,
} from '../core/learning'
import { clamp, errText, providerName } from '../core/types'
import { placeBranch, rootPosition } from '../core/learning-graph'
import { requestDefaults } from '../core/models'
import { firstQuestion, type ConceptStep } from '../core/concepts'
import { Icon, Loading, Modal, useCommand, useKeys, useLive } from './components'
import {
  learning,
  pending,
  type BaseControls,
  type StudyControls,
  type DraftStart,
  type Dialog,
} from './learning-state'
import { MindMap } from './learning-map'
import { RootForm } from './learning-canvas'
import { ConceptDialog, NextSteps, conversation, useConcepts } from './learning-next'
import { LearningSidebar, SidebarToggle, useSidebar } from './learning-sidebar'
import { Thread, Opposite, ContextPreview, RequestSummary, useStudySelection } from './learning-thread'
import { useIntroDraft } from './learning-intro'
import { guardQuestionPaste, questionLimit } from './learning-editing'
import {
  Look,
  Model,
  MaterialForm,
  Records,
  SavedForks,
  Connections,
  Notebook,
  SpaceList,
  readTextFile,
} from './learning-dialogs'

const choice = (g: BaseControls['g'], web: boolean) => ({
  provider: g.agent.provider,
  ...requestDefaults(g.agent),
  web: g.agent.provider === 'claude' && web,
})

type StartKind = 'ask' | 'material' | 'canvas'
type Props = Omit<BaseControls, 'dialog' | 'open' | 'fresh' | 'concepts' | 'study'> & {
  start: LearningStart
  fromBook: boolean
  leave: () => void
}
export function LearningRoom({ g, start, books, prefs, setPrefs, original, fromBook, leave }: Props) {
  useStudySelection()
  useSyncExternalStore(learning.subscribe, learning.snapshot)
  const [loadError, failure] = useState('')
  const [loaded, ready] = useState(false)
  const [attempt, retry] = useState(0)
  const [current, select] = useState<Space>()
  const { draft, begin, resume, consume, recovery } = useIntroDraft(g.toast)
  const [dialog, show] = useState<Dialog>()
  const [drop, setDrop] = useState<MaterialInput>()
  const [armed, setFork] = useState<{
    target: Topic
    origin: Origin
    buffer?: BranchDraft
    followup?: boolean
    omitQuote?: boolean
  }>()
  const [single, expand] = useState<StudyControls['single']>('')
  const [other, opposite] = useState<StudyControls['opposite']>()
  const [source, setSource] = useState(false)
  const [web, useWeb] = useState(false)
  const bar = useSidebar(prefs.side, (side) => setPrefs({ side }))
  const concepts = useConcepts(g.toast)
  const approved = useRef<{ topic: Topic; excerpt: string; destination: string; material: string }>(undefined)
  const destination = JSON.stringify(choice(g, web))
  const approvalFor = (topic: Topic) => {
    const saved = approved.current
    return saved?.topic === topic && saved.material === topic.material && saved.destination === destination
      ? saved
      : undefined
  }
  const rememberExcerpt = (topic: Topic, excerpt?: string) => {
    approved.current =
      excerpt && topic.material ? { topic, excerpt, destination, material: topic.material } : undefined
  }
  const [drag, dragging] = useState(false)
  const [preview, setPreview] = useState<Pick<ReturnType<typeof requestFor>, 'prompt' | 'trimmed'>>()
  const lastPlace = useRef<Array<{ space: Space; node: Topic }>>([])
  const more = learning.spaces.filter((x) => !x.archived)
  const reset = () => {
    show(undefined)
    setFork(undefined)
    opposite(undefined)
    setSource(false)
    expand('')
    useWeb(false)
    setDrop(undefined)
    setPreview(undefined)
  }
  const fresh = () => {
    reset()
    select(undefined)
    resume()
    concepts.refresh()
  }
  const study = (step: ConceptStep, goal: string, here = false) => {
    const past = conversation(step)
    if (past) {
      open(past.space, past.node)
      return
    }
    const question = firstQuestion(step, goal)
    if (here && c) {
      try {
        c.newRoot(question, c.s.nodes[0].xy ?? { x: 0, y: 0 }, step.id)
      } catch (e) {
        g.toast(errText(e))
      }
      return
    }
    reset()
    select(undefined)
    resume({ initialQuestion: question, concept: step.id })
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('.learn-intro textarea')
      box?.focus()
      box?.setSelectionRange(box.value.length, box.value.length)
    })
  }
  const open = (s: Space, n?: Topic, track = true) => {
    if (track && current && (current !== s || (n && n !== here(s)))) {
      lastPlace.current.push({ space: current, node: here(current) })
      if (lastPlace.current.length > 100) lastPlace.current.shift()
    }
    reset()
    select(s)
    if (n) pointTo(s, n.id)
    if (s.archived) s.archived = false
    if (prefs.last !== s.id) setPrefs({ last: s.id })
    learning.change(s)
  }
  const leaveRoom = () => {
    void learning.flush()
    leave()
  }
  useEffect(() => {
    let gone = false
    failure('')
    void learning
      .load()
      .then(() => {
        if (gone) return
        ready(true)
        reset()
        const active = learning.spaces.filter((s) => !s.archived)
        resume(start)
        if (start.material || start.initialQuestion) {
          select(undefined)
          return
        }
        const dest = start.space && learning.spaces.find((x) => x.id === start.space)
        const target = dest && start.node && byID(dest, start.node)
        if (dest && target) {
          open(dest, target)
          return
        }
        if (start.space) g.toast('这条对谈没有保存在当前书库。')
        select(active.find((s) => s.id === prefs.last) ?? active.sort((a, b) => b.modified - a.modified)[0])
      })
      .catch((e) => {
        if (!gone) failure(errText(e))
      })
    return () => {
      gone = true
      void learning.flush()
    }
  }, [start, attempt])
  useEffect(() => {
    if (g.agent.provider !== 'claude') useWeb(false)
  }, [g.agent.provider])
  const base: BaseControls = {
    g,
    books,
    prefs,
    setPrefs,
    dialog: show,
    open,
    fresh,
    original,
    concepts,
    study,
  }
  const setMaterial = (m?: MaterialInput) => {
    if (current) {
      const n = here(current)
      if (m) addMaterial(current, n, m)
      else n.material = undefined
      learning.change(current)
    } else begin({ ...draft, material: m })
    setDrop(undefined)
    show(undefined)
  }
  const startQuestion = (kind: StartKind, confirmed = false, question = draft.question) => {
    const q = question.trim()
    const send = kind === 'ask'
    const m = draft.material
    if (kind === 'canvas' && !q && !m) {
      show('canvas')
      return
    }
    if ((send && !q) || (kind === 'material' && !m)) return
    try {
      const s = newSpace(q || m!.title)
      const n = here(s)
      if (m) addMaterial(s, n, m)
      if (draft.concept) n.name = n.concept = draft.concept
      if (send) {
        const request = requestFor(s, n, q)
        if (!confirmed && (g.agent.alwaysPreview || request.trimmed)) {
          setPreview({ prompt: request.prompt, trimmed: request.trimmed })
          show('confirm')
          return
        }
        if (confirmed) rememberExcerpt(n, request.materialExcerpt)
      } else {
        n.draft = question
        if (kind === 'canvas') {
          s.free = true
          n.xy = { x: 0, y: 0 }
        }
      }
      learning.spaces.unshift(s)
      open(s)
      if (send) void learning.send(s, n, q, choice(g, web)).catch((e) => g.toast(errText(e)))
      consume(s)
    } catch (e) {
      g.toast(errText(e))
    }
  }
  const room = (): StudyControls | undefined => {
    if (!current) return
    const s = current,
      n = here(s),
      active = armed?.target === n ? armed : undefined,
      editing = active?.buffer,
      input = editing ?? n,
      fork = active?.followup ? undefined : active?.origin,
      focus = active?.followup && active.origin.quote && !active.omitQuote ? active.origin : undefined
    const saveInput = (wait = false) => {
      if (editing) rememberBranch(n, editing)
      learning.change(s, wait)
    }
    const disarm = () => {
      setFork(undefined)
      useWeb(false)
    }
    const save = (wait = false) => learning.change(s, wait)
    const go = (target: Topic) => {
      if (n !== target) {
        lastPlace.current.push({ space: s, node: n })
        if (lastPlace.current.length > 100) lastPlace.current.shift()
        pointTo(s, target.id)
        setFork(undefined)
        opposite(undefined)
        // Without this, the source would jump back over the map later on.
        if (!target.material && !target.origin) setSource(false)
        useWeb(false)
        save()
      }
      show(undefined)
    }
    const arm = (target: Topic, from = lastOrigin(target), followup = false) => {
      if (target.done) {
        g.toast('先重新打开这个问题，再从这里分支。')
        return
      }
      go(target)
      const buffer = branchInput(target, from)
      if (editing !== buffer) useWeb(false)
      setFork({ target, origin: from, buffer, followup })
      if (single === 'left') expand('')
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>('.learn-compose textarea')?.focus(),
      )
    }
    // Switching the destination does not switch editors. Only explicit node,
    // answer and selection actions open a separately saved, anchored draft.
    const mode = (branch: boolean) => {
      if (n.done || branch === !!fork) return
      if (editing && active) setFork({ ...active, followup: !branch })
      else setFork(branch ? { target: n, origin: lastOrigin(n) } : undefined)
    }
    const toggleDone = (node: Topic) => {
      if (pending(node)) return
      node.done = !node.done
      if (node === n) disarm()
      save()
    }
    // Source reading covers the map for now and is never saved with the canvas.
    const showSource = (open: boolean) => {
      setSource(open)
      if (open) expand('')
      else opposite(undefined)
    }
    const makeBranch = (from: Origin, q: string) => {
      const target = child(s, n.id, from, q)
      placeBranch(s, target)
      target.refs = input.refs
      if (editing) discardBranch(n, editing)
      else {
        n.draft = ''
        n.refs = []
      }
      lastPlace.current.push({ space: s, node: n })
      if (lastPlace.current.length > 100) lastPlace.current.shift()
      setFork(undefined)
      opposite(undefined)
      return target
    }
    const park = () => {
      const q = input.draft.trim()
      if (!q || !fork || n.done) return
      try {
        const target = makeBranch(fork, q)
        target.draft = q
        useWeb(false)
        save()
      } catch (e) {
        g.toast(errText(e))
      }
    }
    const send = (confirmed = false) => {
      const q = input.draft.trim()
      if (!q || n.done || (!fork && n.turns.some((t) => t.state === 'pending'))) return
      try {
        const preview = requestFor(s, n, q, fork, input.refs, focus)
        const sameExcerpt =
          !fork && !!preview.materialExcerpt && approvalFor(n)?.excerpt === preview.materialExcerpt
        if (!confirmed && (g.agent.alwaysPreview || (preview.trimmed && !sameExcerpt))) {
          show('confirm')
          return
        }
        let target = n
        if (fork) target = makeBranch(fork, q)
        else if (n.name === blankName) n.name = topicTitle(q)
        if (confirmed) rememberExcerpt(target, preview.materialExcerpt)
        show(undefined)
        disarm()
        void learning
          .send(s, target, q, choice(g, web), fork ? undefined : editing, focus)
          .catch((e) => g.toast(errText(e)))
      } catch (e) {
        g.toast(errText(e))
      }
    }
    return {
      ...base,
      s,
      n,
      input,
      approvedExcerpt: !fork && !focus && !input.refs.length && !!approvalFor(n),
      saveInput,
      save,
      go,
      arm,
      mode,
      anchored: !!editing,
      toggleDone,
      addCard: (parent) => {
        try {
          const card = blankCard(s, parent.id, lastOrigin(parent))
          placeBranch(s, card)
          go(card)
          return card
        } catch (e) {
          g.toast(errText(e))
        }
      },
      removeCard: (node) => {
        try {
          removeCard(learning.spaces, s, node)
          lastPlace.current = lastPlace.current.filter((place) => place.node !== node)
          if (node === n) disarm()
          save()
        } catch (e) {
          g.toast(errText(e))
        }
      },
      newRoot: (question, at, concept) => {
        const root = addRoot(s, question, rootPosition(s, at))
        if (concept) root.name = root.concept = concept
        go(root)
      },
      source: source && (!!n.material || !!n.origin || !!other),
      showSource,
      send,
      park,
      fork,
      focus,
      omitFocus: () => {
        if (active) setFork({ ...active, omitQuote: true })
      },
      disarm,
      single,
      expand,
      web,
      useWeb,
      opposite: other,
      compare: (space, node) => {
        opposite(space && node ? { space, node } : undefined)
        show(undefined)
        showSource(true)
      },
    }
  }
  const c = room()
  const zoom = useLive(prefs.zoom)
  const adjust = (delta: number) => {
    if (zoomOpenDiagram(delta)) return true
    if (document.querySelector('dialog[open]')) return false
    zoom.current = delta ? clamp(zoom.current + delta * 10, 60, 250) : 100
    setPrefs({ zoom: zoom.current })
    return true
  }
  useCommand((cmd) => {
    if (cmd === 'plus' || cmd === 'minus') {
      adjust(cmd === 'plus' ? 1 : -1)
      return
    }
    if (document.querySelector('dialog[open]')) return
    if (cmd === 'search') show('spaces')
    if (cmd === 'notes' && c) show('notes')
  })
  useKeys((e) => {
    const delta = typeShortcut(e)
    if (delta != null && adjust(delta)) {
      e.preventDefault()
      return
    }
    if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return
    if (e.key === 'Escape') {
      if (armed) c?.disarm()
      else if (single) expand('')
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      show('spaces')
    }
  })
  const file = async (f?: File) => {
    if (!f || document.querySelector('dialog[open]')) return
    try {
      setDrop(await readTextFile(f))
      show('material')
    } catch (e) {
      g.toast(errText(e))
    }
  }
  if (loadError)
    return (
      <div className="empty">
        <p>{loadError}</p>
        <button className="subtle" onClick={() => retry(attempt + 1)}>
          重试
        </button>
        <button className="subtle" onClick={leave}>
          返回
        </button>
      </div>
    )
  if (!loaded) return <Loading text="正在打开学习空间…" />
  const mat = c?.s.materials.find((m) => m.id === c.n.material)
  return (
    <main
      className="learn-room"
      style={
        {
          '--study-zoom': prefs.zoom / 100,
          '--study-font': prefs.size + 'px',
          '--study-leading': prefs.leading,
          '--study-gap': prefs.gap + 'em',
          '--study-face': prefs.face === 'serif' ? 'var(--serif)' : 'var(--sans, system-ui)',
        } as CSSProperties
      }
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.stopPropagation()
        e.preventDefault()
        if (!dialog) dragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) dragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        dragging(false)
        void file(e.dataTransfer.files[0])
      }}
    >
      <header className="learn-top">
        <div className="row learn-brand">
          <Icon name={fromBook ? '返回阅读' : '返回书架'} onClick={leaveRoom}>
            <ArrowLeft />
          </Icon>
          <SidebarToggle bar={bar} />
          <strong>
            Agent 学习<span>模式</span>
          </strong>
          <i />
          <button
            className="row learn-title"
            aria-label="切换学习空间"
            onClick={() => show('spaces')}
            title={current?.nodes[0].name ?? '学习空间'}
          >
            <span className="ellip">{current?.nodes[0].name ?? '学习空间'}</span>
            <ChevronDown />
          </button>
        </div>
        <div className="row learn-tools">
          {learning.unread > 0 && (
            <button
              className="learn-unread"
              aria-label="查看未读回答"
              title="未读回答"
              onClick={() => show('unread')}
            >
              {learning.unread}
            </button>
          )}
          <Icon name="搜索问题" onClick={() => show('spaces')}>
            <Search />
          </Icon>
          {concepts.map && (
            <button
              className="learn-btn"
              aria-label="知识地图"
              title="知识地图：下一步学什么"
              onClick={() => show('concepts')}
            >
              <MapIcon />
              <span>地图</span>
            </button>
          )}
          {c && (
            <button
              className="learn-btn"
              aria-label="材料"
              title={mat?.title ?? '材料'}
              data-active={!!mat || undefined}
              onClick={() => show('material')}
            >
              <FileText />
              <span>材料</span>
            </button>
          )}
          {c && (
            <Icon name="学习笔记" onClick={() => show('notes')}>
              <SquarePen />
            </Icon>
          )}
          {prefs.zoom !== 100 && (
            <button
              className="learn-btn learn-reset-zoom"
              aria-label="重置学习缩放"
              title="恢复 100% · ⌘ 0"
              onClick={() => adjust(0)}
            >
              {prefs.zoom}%
            </button>
          )}
          <Icon name="分屏与外观" onClick={() => show('look')}>
            <Settings2 />
          </Icon>
          {c && (
            <button className="learn-btn learn-new" aria-label="新探索" onClick={fresh}>
              <Plus />
              <span>新探索</span>
            </button>
          )}
        </div>
      </header>
      {learning.error && (
        <div role="alert" className="row learn-error">
          <span className="ellip">尚未保存 · {learning.error}</span>
          <button onClick={() => void learning.flush()}>重试保存</button>
        </div>
      )}
      <div className="learn-body">
        {bar.open && (
          <LearningSidebar
            bar={bar}
            active={current}
            open={open}
            fresh={fresh}
            archive={() => show('archived')}
            toast={g.toast}
          />
        )}
        {c ? (
          <Split
            c={c}
            back={
              lastPlace.current.length
                ? () => {
                    const dest = lastPlace.current.pop()
                    if (dest) open(dest.space, dest.node, false)
                  }
                : undefined
            }
          />
        ) : (
          <Intro
            {...base}
            recent={bar.open ? [] : more}
            draft={draft}
            edit={begin}
            send={startQuestion}
            recovery={recovery}
          />
        )}
      </div>
      {drag && (
        <div className="drag-shade">
          <Paperclip />
          松开以预览 TXT 或 Markdown 材料
        </div>
      )}
      {(dialog === 'spaces' || dialog === 'unread' || dialog === 'archived') && (
        <SpaceList {...base} active={current} show={dialog} />
      )}
      {dialog === 'concepts' && <ConceptDialog base={base} c={c} />}
      {dialog === 'look' && <Look {...base} />}
      {dialog === 'model' && <Model {...base} web={web} useWeb={useWeb} current={!!c} />}
      {dialog === 'material' && (
        <MaterialForm
          {...base}
          initial={drop ?? (c ? mat : draft.material)}
          imported={drop?.title}
          existing={c?.s.materials}
          apply={setMaterial}
          close={() => {
            show(undefined)
            setDrop(undefined)
          }}
        />
      )}
      {dialog === 'canvas' && !c && (
        <RootForm onCreate={(text) => startQuestion('canvas', false, text)} close={() => show(undefined)} />
      )}
      {dialog === 'confirm' && !c && preview && (
        <Modal wide title="确认发送" close={() => show(undefined)}>
          <div className="learn-context">
            <RequestSummary
              g={g}
              web={web}
              question={draft.question}
              target="新建学习空间"
              length={preview.prompt.length}
              material={draft.material?.title}
              trimmed={preview.trimmed}
            />
            <pre className="learn-raw" aria-label="发送原文">
              {preview.prompt}
            </pre>
            <div className="actions">
              <button data-focus className="subtle" onClick={() => show(undefined)}>
                继续编辑
              </button>
              <button className="primary" onClick={() => startQuestion('ask', true)}>
                确认发送
              </button>
            </div>
          </div>
        </Modal>
      )}
      {c && (
        <>
          {(dialog === 'context' || dialog === 'confirm') && (
            <ContextPreview c={c} confirm={dialog === 'confirm'} />
          )}
          {dialog === 'rename' && <Rename c={c} />}
          {dialog === 'drafts' && <SavedForks c={c} />}
          {(dialog === 'refs' || dialog === 'compare') && <Records c={c} mode={dialog} />}
          {dialog === 'links' && <Connections c={c} />}
          {(dialog === 'notes' || dialog === 'export') && <Notebook c={c} preview={dialog === 'export'} />}
        </>
      )}
    </main>
  )
}

function Rename({ c }: { c: StudyControls }) {
  const [value, set] = useState(c.n.name)
  const done = () => {
    if (!value.trim()) return
    c.n.name = value.trim()
    c.save()
    c.dialog()
  }
  return (
    <Modal title="重命名问题" close={() => c.dialog()}>
      <input
        className="learn-field"
        data-focus
        aria-label="问题标题"
        value={value}
        onFocus={(e) => e.target.select()}
        maxLength={nameLimit}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          // Closing returns focus to the opener, which would take the same Enter as a click.
          e.preventDefault()
          done()
        }}
      />
      <p className="hint">只改导图标题，原来的提问和回答都会保留。</p>
      <div className="actions">
        <button className="primary" disabled={!value.trim()} onClick={done}>
          保存标题
        </button>
      </div>
    </Modal>
  )
}

function Intro({
  g,
  draft,
  recovery,
  edit,
  recent,
  open,
  dialog,
  send,
  ...base
}: BaseControls & {
  draft: DraftStart
  recovery: ReturnType<typeof useIntroDraft>['recovery']
  edit: (d: DraftStart) => void
  recent: Space[]
  send: (kind: StartKind) => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    box.current?.focus()
  }, [])
  return (
    <div className="learn-intro">
      <div>
        <div className="learn-sigil">
          <Waypoints />
        </div>
        <h1>今天想弄懂什么？</h1>
        <p>从一个问题开始。想深入某一点时，再把它分出去聊。</p>
        <div className="learn-input">
          {draft.material && (
            <div className="row learn-pill">
              <button className="ellip" onClick={() => dialog('material')}>
                {draft.material.title} · {draft.material.text.length.toLocaleString()} 字
              </button>
              <Icon name="移除材料" onClick={() => edit({ ...draft, material: undefined })}>
                <X />
              </Icon>
            </div>
          )}
          {draft.concept && (
            <div className="row learn-pill">
              <button className="ellip" onClick={() => dialog('concepts')}>
                知识地图 · {draft.concept}
              </button>
              <Icon name="不关联知识地图" onClick={() => edit({ ...draft, concept: undefined })}>
                <X />
              </Icon>
            </div>
          )}
          <textarea
            aria-label="第一个问题"
            placeholder="输入第一个问题…"
            ref={box}
            maxLength={questionLimit}
            onPaste={(e) => guardQuestionPaste(e, (message) => g.toast(message))}
            value={draft.question}
            rows={3}
            onChange={(e) => edit({ ...draft, question: e.target.value })}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault()
                send('ask')
              }
            }}
          />
          <div className="row">
            <button className="learn-btn" aria-label="添加材料" onClick={() => dialog('material')}>
              <Paperclip />
              {draft.material ? '更换材料' : '添加材料'}
            </button>
            <button className="learn-btn ellip" aria-label="模型设置" onClick={() => dialog('model')}>
              {providerName[g.agent.provider]}
              <ChevronDown />
            </button>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="learn-btn learn-board-start"
              title="先把问题放到自由画布，稍后再发送"
              aria-label="先建画布，不发送"
              onClick={() => send('canvas')}
            >
              <Waypoints />
              先建画布
            </button>
            {draft.material && (
              <button className="learn-btn" onClick={() => send('material')}>
                仅用材料开始
              </button>
            )}
            <Icon
              name="开始探索"
              className="learn-submit"
              disabled={!draft.question.trim()}
              onClick={() => send('ask')}
            >
              <ArrowUp />
            </Icon>
          </div>
        </div>
        <div className="row spread learn-meta">
          {draft.question || draft.material ? (
            <button
              type="button"
              className="learn-btn"
              onClick={() => {
                if (window.confirm('清空还没有发送的问题和材料？')) edit({ question: '' })
              }}
            >
              清空首问草稿
            </button>
          ) : (
            <span>可选用书架选文、TXT 或 Markdown</span>
          )}
          <span>↵ 发送　⇧ ↵ 换行</span>
        </div>
        {recovery.saved.length > 0 && (
          <div className="learn-recents learn-recover">
            <div className="row spread">
              <strong>其他未发送的首问 · {recovery.saved.length}</strong>
              <span>恢复后可编辑或清空</span>
            </div>
            {recovery.saved.map(({ id, question, source }) => (
              <button
                key={id}
                type="button"
                className="row"
                aria-label={'恢复首问 ' + question}
                title={source}
                onClick={() => {
                  recovery.restore(id)
                  box.current?.focus()
                }}
              >
                <SquarePen />
                <span className="ellip">{question}</span>
                <small className="ellip">{source || '无材料'}</small>
              </button>
            ))}
          </div>
        )}
        <NextSteps {...base} g={g} open={open} dialog={dialog} />
        {recent.length > 0 && (
          <div className="learn-recents">
            <div className="row spread">
              <strong>继续探索</strong>
              <button className="learn-btn" onClick={() => dialog('spaces')}>
                所有空间
              </button>
            </div>
            {[...recent]
              .sort((a, b) => b.modified - a.modified)
              .slice(0, 4)
              .map((s) => (
                <button key={s.id} className="row" onClick={() => open(s)}>
                  <Network />
                  <span className="ellip">{s.nodes[0].name}</span>
                  <small>
                    {s.nodes.filter((n) => n.done).length} / {s.nodes.length} 已弄懂
                  </small>
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Split({ c, back }: { c: StudyControls; back?: () => void }) {
  const { s, single, prefs: p } = c
  const ref = useRef<HTMLDivElement>(null)
  const stacked = p.stacked
  const key = stacked ? 'height' : 'ratio'
  const [live, update] = useState<number>()
  const [size, measure] = useState({ w: innerWidth, h: innerHeight - 57 })
  const compact = stacked && !single && size.h < 630
  const [nav, showNav] = useState(false)
  const showLeft = compact && nav
  const reading = single !== 'left' && !showLeft
  useLayoutEffect(() => showNav(false), [compact, c.n, c.fork])
  useLayoutEffect(() => showNav(c.source), [c.source])
  useLayoutEffect(() => {
    if (reading) learning.present(s, c.n)
    return () => learning.present()
  }, [s, c.n, reading])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => measure({ w: e.contentRect.width, h: e.contentRect.height }))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const extent = stacked ? size.h : size.w
  const bound = (x: number) =>
    clamp(
      x,
      Math.max(0.16, (stacked ? 178 : 262) / extent),
      Math.min(0.78, 1 - (stacked ? 300 : 352) / extent),
    )
  const ratio = bound(live ?? p[key])
  const commit = (v: number) => {
    c.setPrefs({ [key]: bound(v) })
    update(undefined)
  }
  const position = (e: React.PointerEvent) => {
    const box = ref.current!.getBoundingClientRect()
    return bound(stacked ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width)
  }
  return (
    <div
      ref={ref}
      className={'learn-split ' + (stacked ? 'stacked ' : '') + (single ? 'single' : '')}
      data-compact={compact ? (showLeft ? 'nav' : 'thread') : undefined}
    >
      {compact && (
        <div className="learn-switch row" role="group" aria-label="切换阅读区">
          <button aria-pressed={showLeft} onClick={() => showNav(true)}>
            {c.source ? '查看原文页' : '查看导图'}
          </button>
          <button aria-pressed={!showLeft} onClick={() => showNav(false)}>
            当前问题
          </button>
        </div>
      )}
      {single !== 'right' && (
        <section className="learn-nav" style={{ flexBasis: single ? '100%' : ratio * 100 + '%' }}>
          {c.source ? <Opposite key={c.n.id} c={c} /> : <MindMap key={s.id} c={c} />}
        </section>
      )}
      {!single && !compact && (
        <div
          role="separator"
          aria-label="调整分屏比例"
          aria-orientation={stacked ? 'horizontal' : 'vertical'}
          aria-valuenow={Math.round(ratio * 100)}
          className="learn-handle"
          tabIndex={0}
          title="拖动调整比例，双击恢复"
          onDoubleClick={() => commit(stacked ? 0.43 : 0.54)}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            e.preventDefault()
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) update(position(e))
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) commit(position(e))
          }}
          onLostPointerCapture={() => update(undefined)}
          onKeyDown={(e) => {
            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault()
              commit(ratio + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -0.035 : 0.035))
            }
          }}
        >
          <Columns2 />
        </div>
      )}
      {single !== 'left' && <Thread key={c.n.id} c={c} back={back} />}
    </div>
  )
}
