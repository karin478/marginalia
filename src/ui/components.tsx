import React, { useRef, useEffect, useState, useCallback, useLayoutEffect } from 'react'
import { X, RefreshCw, BookOpen } from 'lucide-react'
import type { AgentConfig, Book, Status, Prefs } from '../core/types'
import { providerName, defaultAgent, errText, selectProvider } from '../core/types'
import { ModelFields } from './model-fields'
import { modelID } from '../core/models'
import { Conversations } from '../core/requests'
import { LearningStore } from '../core/learning-store'
export const api = window.reader
export const conversations = new Conversations(api)
export const learning = new LearningStore(api)
export const time = (s: number) =>
  s < 60
    ? Math.floor(s) + ' 秒'
    : (s >= 3600 ? Math.floor(s / 3600) + ' 小时 ' : '') + Math.floor((s % 3600) / 60) + ' 分钟'
export const pct = (n: number) => Math.round(n * 100) + '%'
export const date = (n: number) => new Date(n).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
export const label = (p: string) => (p === 'PDF' ? '页' : '节')
export function Icon({
  name,
  children,
  className = '',
  ...attrs
}: { name: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button title={name} aria-label={name} className={'icon ' + className} {...attrs}>
      {children}
    </button>
  )
}
export const Logo = () => (
  <svg viewBox="0 0 32 32" className="logo" fill="none" aria-hidden="true">
    <path d="M4 6q6-2 11 2v20q-5-4-11-2Z" fill="currentColor" />
    <path d="M17 8q5-4 11-2v20q-6-2-11 2Z" fill="currentColor" opacity=".7" />
    <path d="M20 3h6v13l-3-2.6-3 2.6z" fill="#e7b44f" />
  </svg>
)
export function useLive<T>(value: T) {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}
export function useCommand(callback: (cmd: string) => void) {
  const ref = useLive(callback)
  useEffect(() => api.onCommand((cmd) => ref.current(cmd)), [])
}
export function useKeys(callback: (ev: KeyboardEvent) => void) {
  const ref = useLive(callback)
  useEffect(() => {
    const handle = (e: KeyboardEvent) => ref.current(e)
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  anchor,
}: {
  anchor?: DOMRect
  title: string
  close: () => void
  children: React.ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdrop = useRef(false)
  useLayoutEffect(() => {
    const dlg = ref.current!
    dlg.showModal()
    dlg.querySelector<HTMLElement>('[data-focus]')?.focus()
    const place = () => {
      if (!anchor) return
      const w = dlg.offsetWidth,
        h = dlg.offsetHeight
      const x = Math.max(10, Math.min(innerWidth - w - 10, anchor.left + anchor.width / 2 - w / 2))
      const top = anchor.bottom + 9 + h < innerHeight - 10 ? anchor.bottom + 9 : anchor.top - h - 9
      dlg.style.left = x + 'px'
      dlg.style.top = Math.max(10, Math.min(top, innerHeight - h - 10)) + 'px'
    }
    place()
    if (anchor) window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      dlg.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={anchor ? 'modal endnote-popover' : wide ? 'modal wide' : 'modal'}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      // Dragging a selection out of a field dispatches click on the shared dialog ancestor.
      onPointerDownCapture={(e) => {
        backdrop.current = e.button === 0 && e.target === e.currentTarget
      }}
      onPointerUpCapture={(e) => {
        backdrop.current &&= e.target === e.currentTarget
      }}
      onPointerCancelCapture={() => {
        backdrop.current = false
      }}
      onClick={(e) => {
        if (backdrop.current && e.target === e.currentTarget) close()
        backdrop.current = false
      }}
    >
      <div>
        <div className="row modal-heading">
          <h2>{title}</h2>
          <Icon name="关闭" onClick={close}>
            <X />
          </Icon>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function useTransient() {
  const [message, show] = useState('')
  const timer = useRef(0)
  const toast = useCallback((s: string) => {
    window.clearTimeout(timer.current)
    show(s)
    timer.current = window.setTimeout(() => show(''), 4500)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])
  return { toast, message }
}
export function Cover({ book }: { book: Book }) {
  const bg = ['#285b55', '#a96742', '#395375', '#674564', '#546241', '#9b4a4d'][
    parseInt(book.id.slice(0, 2), 16) % 6
  ]
  return (
    <span className="cover" style={{ backgroundColor: bg }}>
      {book.cover ? (
        <img draggable="false" loading="lazy" src={book.cover} alt="" />
      ) : (
        <span className="cloth">
          <b>{book.title}</b>
          <small>{book.author || book.format}</small>
        </span>
      )}
    </span>
  )
}
export type Global = {
  learn: (start?: import('../core/learning').LearningStart) => void
  night: boolean
  answerSize: number
  adjustAnswer: (delta: number) => void
  editions: Book[]
  switchEdition: (book: Book, position: import('../core/editions').EditionPosition) => void
  scan: (book: Book, pages: number) => void
  follow: (id: string, dest: import('./volume').Destination, from: import('./volume').Destination) => void
  backToChat?: () => void
  refreshLibrary: () => Promise<void>
  onShelf: boolean
  prefs: Prefs
  agent: AgentConfig
  setAgent: (a: AgentConfig) => void
  pref: (p: Partial<Prefs>) => void
  message: string
  toast: (s: string) => void
  settings: () => void
  help: () => void
}
export const themes: Record<Prefs['theme'], string> = {
  light: '晴白',
  paper: '羊皮纸',
  mint: '浅绿',
  fog: '雾蓝',
  rose: '蔷薇',
  lilac: '丁香',
  dark: '夜间',
  ocean: '星海',
  pine: '松林',
  coffee: '咖啡',
  black: '墨黑',
  auto: '跟随系统',
}
export function Themes({ theme, change }: { theme: Prefs['theme']; change: (x: Prefs['theme']) => void }) {
  return (
    <div className="themes">
      {(Object.keys(themes) as Prefs['theme'][]).map((k) => (
        <button
          key={k}
          aria-label={themes[k]}
          title={themes[k]}
          aria-pressed={theme === k}
          onClick={() => change(k)}
        >
          <span className={'swatch-' + k} />
          {themes[k]}
        </button>
      ))}
    </div>
  )
}
export function Settings({ close, g }: { close: () => void; g: Global }) {
  const [s, status] = useState<Status>()
  const [a, set] = useState(g.agent)
  const invalidModel = (['codex', 'claude'] as const).find((p) => {
    const id = selectProvider(a, p).model.trim()
    return id && !modelID.test(id)
  })
  const [refreshModels, checkModels] = useState(0)
  const [report, notify] = useState('')
  const [saved, markSaved] = useState(false)
  const [working, busy] = useState(false)
  const snapshot = async (merge: boolean) => {
    busy(true)
    markSaved(false)
    notify(merge ? '正在检查备份…' : '正在创建备份…')
    try {
      if (!(await learning.flush())) throw Error('学习空间尚未保存。' + learning.error)
      if (merge) {
        const result = await api.restore()
        if (!result) {
          notify('')
          return
        }
        await g.refreshLibrary()
        notify(
          '合并完成。新增 ' +
            result.books +
            ' 本书、' +
            result.notes +
            ' 条笔记、' +
            result.threads +
            ' 个对谈。',
        )
      } else {
        const path = await api.backup()
        markSaved(!!path)
        notify(
          path
            ? '备份完成 · ' +
                new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) +
                ' · ' +
                path
            : '',
        )
      }
    } catch (e) {
      notify('操作未完成。' + errText(e))
    } finally {
      busy(false)
    }
  }
  const refresh = () => {
    status(undefined)
    void api.status().then(status)
  }
  useEffect(refresh, [])
  return (
    <Modal title="阅读设置" close={close}>
      <div className="setting-body">
        <nav className="setting-jumps" aria-label="设置导航">
          {['外观', '问答引擎', '发送范围', '书库与备份'].map((name, i) => (
            <button
              key={name}
              onClick={(e) => {
                const section = e.currentTarget
                  .closest('.setting-body')
                  ?.querySelectorAll<HTMLHeadingElement>('[data-setting]')[i]
                section?.scrollIntoView({ block: 'start' })
                section?.focus({ preventScroll: true })
              }}
            >
              {name}
            </button>
          ))}
        </nav>
        <h3 data-setting tabIndex={-1}>
          外观
        </h3>
        <Themes theme={g.prefs.theme} change={(theme) => g.pref({ theme })} />
        <div className="row spread">
          <h3 data-setting tabIndex={-1}>
            问答引擎
          </h3>
          <Icon
            name="重新检测"
            onClick={() => {
              refresh()
              checkModels((n) => n + 1)
            }}
          >
            <RefreshCw className={!s ? 'spin' : ''} />
          </Icon>
        </div>
        <div className="choices">
          {(['codex', 'claude'] as const).map((p) => (
            <button key={p} aria-pressed={a.provider === p} onClick={() => set(selectProvider(a, p))}>
              <strong>{providerName[p]}</strong>
              <small>
                {!s
                  ? '正在检测…'
                  : s[p].loggedIn
                    ? '已登录 · ' + s[p].version
                    : s[p].available
                      ? '请到终端登录'
                      : '未检测到 CLI'}
              </small>
            </button>
          ))}
        </div>
        <ModelFields value={a} change={set} refresh={refreshModels} />
        <label>
          自定义模型名称
          <input
            aria-label="模型名称"
            maxLength={97}
            placeholder={a.provider === 'codex' ? '留空使用 Codex 默认模型' : '留空使用 Opus'}
            value={a.model}
            onChange={(e) => set({ ...a, model: e.target.value })}
          />
        </label>
        {invalidModel && (
          <p className="hint" role="alert">
            {providerName[invalidModel]} 模型名称格式有误。请从列表中选择，或填写不含空格的模型 ID。
          </p>
        )}
        <label>
          回答偏好
          <textarea
            value={a.instruction}
            rows={3}
            maxLength={1400}
            placeholder="例如，保留关键术语的英文，先用一个例子讲清楚。"
            onChange={(e) => set({ ...a, instruction: e.target.value })}
          />
        </label>
        <h3 data-setting tabIndex={-1}>
          发送范围
        </h3>
        <label className="preview-pref">
          <input
            type="checkbox"
            checked={!!a.alwaysPreview}
            onChange={(e) => set({ ...a, alwaysPreview: e.target.checked })}
          />
          普通提问也先预览
        </label>
        <label className="preview-pref">
          <input
            type="checkbox"
            checked={a.sharePosition !== false}
            onChange={(e) => set({ ...a, sharePosition: e.target.checked })}
          />
          提问时附上当前阅读位置
        </label>
        <p className="muted">
          发送时附上 PDF
          页码或电子书的分节与进度。关掉后，所选材料仍有引用出处。也可以直接点提问框里的位置标记切换。
        </p>
        <label className="preview-pref">
          <input
            type="checkbox"
            checked={a.liveReading !== false}
            onChange={(e) => set({ ...a, liveReading: e.target.checked })}
          />
          同步到本机阅读连接
        </label>
        <p className="muted">
          在本机按书整理正文，更新当前书、选文和位置，供 Codex 和 Claude Code
          按需读取。关闭后清空当前位置，已导出的书籍资料保留。
        </p>
        <p className="muted">
          输入问题时会提前启动所选引擎，预启动时不会发送草稿。发送后，问题和材料才交给对应的模型服务，使用该账号的额度。选择「自动」由
          CLI 决定。
        </p>
        <p className="muted">
          Claude 可以在同一对谈中复用材料。全书检索会提供本书目录，并允许按需补充最多六段原文。
          临时会话闲置八分钟后释放。新会话最多附最近 4 轮，选文、本屏、已读范围及笔记不附聊天记录。
          阅读问答不搜索网页。预览后只发送你核对的内容。书架上的自由对话不附书名、位置或原文。
        </p>
        {s && !s[a.provider].loggedIn && (
          <p className="hint">
            请在终端运行 <code>{a.provider === 'claude' ? 'claude auth login' : 'codex login'}</code>
            ，然后重新检测。
          </p>
        )}
        <div className="snapshot">
          <h3 data-setting tabIndex={-1}>
            书库与备份
          </h3>
          <p className="muted">
            含书籍、回收站、进度、笔记、生词、对谈、稍后问、常用问法、研读记录、学习空间与所附材料、识别结果。备份未加密，请放在私密位置。合并时保留本地已有记录。
          </p>
          <div className="row">
            <button className="outline" disabled={working} onClick={() => void snapshot(false)}>
              备份书库
            </button>
            <button className="outline" disabled={working || !g.onShelf} onClick={() => void snapshot(true)}>
              合并备份
            </button>
            {!g.onShelf && <small>返回书架后可合并</small>}
          </div>
          {report && (
            <p className="snapshot-info" role="status">
              {report}
              {saved && (
                <button className="subtle" onClick={() => void api.revealBackup()}>
                  在访达中显示
                </button>
              )}
            </p>
          )}
        </div>
      </div>
      <div className="actions">
        <button className="subtle" onClick={() => set(defaultAgent)}>
          重置问答偏好
        </button>
        <button
          className="primary"
          disabled={!!invalidModel}
          onClick={() => {
            g.setAgent({ ...a, model: a.model.trim() })
            close()
          }}
        >
          保存设置
        </button>
      </div>
    </Modal>
  )
}
export function Help({ close }: { close: () => void }) {
  return (
    <Modal title="快捷键与阅读指南" close={close}>
      <div className="help">
        <p>
          从访达拖入无 DRM 的 EPUB、PDF、MOBI 或 AZW3，也可以导入 TXT 与
          Markdown。选中文字即可划线、记笔记或提问。
        </p>
        <p>
          <b>Agent 阅读模式</b>　从书架点「Agent 阅读」选书，或在书里点「Agent
          版」。默认试读一个正文章节，可以去掉简介和序、指定章节或全选。 选好 Codex、Claude 或 DeepSeek
          后，点「分析」才会准备本地分章资料、分批发送所选原文。DeepSeek 沿用翻译服务的 OpenRouter
          配置，按量计费。先核对方案，调整讲法和篇幅，再确认生成。已分析的下一章可在章末直接生成，尚未分析的可先添加。
        </p>
        <p>
          <b>读讲解和记笔记</b>　点「查看原文」或箭头核对原句。在原书选中文字后点「更多 →
          查看对应讲解」可返回相关段落。用段落旁的「＋」或选文标记。按 ⌘ J 提问，按 ⌘ ⇧ N
          查看和导出本书的标记与问答。问答会自动查找已选原文，沿用同一条对谈。查完引文可点「返回对谈」或「返回笔记」。
        </p>
        <p>
          <b>Agent 学习模式</b>　按 ⌘ ⇧
          L，或在书架和阅读工具栏点导图图标。可以提问、从书中选文，也能点「先建画布」排好问题再发送。左侧画布栏可以建文件夹、拖动归类。设好知识地图目标后，首页和顶栏「地图」会列出下一步可以学的概念。
        </p>
        <p>
          <b>分支对谈</b>
          　「继续对谈」和「新开分支」共用输入框。选好模式后按回车，也可点「仅创建」保留首问。点节点的「＋」、从某轮回答或选文分支可单独暂存草稿。往上滚或点「上级记录」可读到分叉前的历次问答。
        </p>
        <p>
          <b>自由画布</b>
          　双击空白处新建独立问题，拖动标题移动节点。从节点下方拖出连线，或点一下连线图标再点目标。虚线只关联问题，实线表示分支继承对谈。点虚线上的名称可以改名或解除关联。
        </p>
        <p>
          <b>学习排版</b>　⌘ + 和 ⌘ − 同步缩放首页、对谈和图表，⌘ 0 恢复
          100%。在「分屏与外观」单独调行宽、字号、字体、行距和段距。窄屏可选「随窗口换行」。
        </p>
        <p>
          <b>切换问题</b>　点节点进入对谈。⌘ K
          搜索所有空间。用「上下文」查看将发送的内容，用引号图标主动引用其他对谈。点击左侧节点前的圆圈或右侧「标为弄懂」可结束一条讨论，随时可重开。点「学习笔记」选择对谈、核对预览，导出
          Markdown 或写入已连接的 Obsidian。
        </p>
        <p>
          <b>听书</b>　按 ⌘ ⇧ H
          或点耳机。点击正文换段，切换声音后会续播。窄窗口可点「声音」选音色。「听书选项」可在 0.5× 到 4× 间按
          0.05× 微调。换书和重启后沿用上次的引擎、音色和倍速，各书单独记住进度与授权。千问和 Kokoro
          在本机合成，Edge TTS 征得同意后按段发送文字至微软，含少量预读。
        </p>
        <p>
          <b>问一问</b>　原书的选文浮窗有独立的发送规则。点「问一问」立即发送选文和附近文字给
          Claude，失败时尝试 Codex。右栏按输入框上方选定的引擎发送。
          小窗沿用对谈的回答方式。选「开放讨论」时先讲一般含义，再联系本书。点旁边的小箭头可选附近几段、本页、本节或本章，预览材料，写提示词、要求画图或存成模板。「到对谈继续」会带上选文和回答。按
          ⌘ ⇧ J 可以自己写问题。点眼睛预览材料，点时钟「稍后问」可离线保存问题。
        </p>
        <p>
          <b>浮窗与回答方式</b>
          　拖动标题栏移动，沿四边或四角拉伸，右上角放大，双击标题栏恢复默认。浮窗打开时，⌘ − / +
          或标题栏的加减只调问答字号，点数字或按 ⌘ 0
          还原。点「问一问」右边的小箭头，可选「仅限本书」或「开放讨论」。解释窗底部切换方式会重新提问。
        </p>
        <p>
          <b>精读</b>
          　选中原文点「更多」，把相隔几页的文字加入对读，或查人物和概念。名字之间用顿号分隔，回翻后暂时隐藏更晚的记录。对读的选文也会成为对照表的行。可手改列名，手写的格子自动上锁。只有点分析、试填、补齐和重跑才会交给模型。
        </p>
        <p>
          <b>本书笔记</b>　所有版本共用一篇
          Markdown。实时预览下，点到哪一行就编辑哪一行，其他行显示排版。代码图标可切到整篇源码。点表格或「编辑代码」改整块。粘贴
          Mermaid 代码块后移开光标即可看图。已连接的 Obsidian 读书笔记会自动同步。划线和卡片在「摘录与批注」。
        </p>
        <p>
          <b>白板与导图</b>　在光标处插入 Excalidraw 白板或 Markmind
          导图，点标题或附件旁的铅笔重命名。导图左键拖空白或中键拖任意处平移，⌘
          滚轮缩放，准星定位选中节点。拖分支到空白处可摆放，拖到节点上可更换上级。用 Tab
          加子节点，回车加同级，空格折叠或展开。布局和改动可撤销。图里可用荧光笔选已有划线，也能选中正文把「入图」拖过去。双击摘录卡或引用节点回书。书页边的标记可预览和打开相关笔记。
        </p>
        <p>
          <b>版本与翻译</b>　在 PDF 里点「转为 EPUB」，用快速重排或双重校读生成新版本。点「关联已有
          EPUB」可接回同一份 PDF 导出的识别稿。独立导入的文件可在书架「管理 →
          关联阅读版本」配对。切换版本可接着读、看划线和续聊。 EPUB 可以直接翻译，PDF 先转 EPUB。DeepSeek
          中文和双语翻译会发送书稿，并可能产生费用。
        </p>
        <p>
          <b>原页对照</b>　读有配套 PDF 的 EPUB
          时，按住「原页」短看，单击固定。鼠标停在原文或选中文字时尝试框出对应行。可拖动分隔线，翻页后用链接图标恢复跟随。缺少原页标记时只估算位置。
        </p>
        <p>
          <b>当前阅读位置</b>　提问时按当时的页面附上位置。PDF
          可选「本页正文」，电子书可选「仅本屏」，两者都不会带上历史对话。点提问框内的位置可以关闭位置分享。点回答上的「提问时」可回到当时的原文。
        </p>
        <p>
          <b>桌面讨论</b>　点书名右边的「桌面讨论」，选择 Codex 或 Claude
          Code。两者共用本书的本机资料夹，打开后由你检查并发送草稿。 在已有对话里也可以输入{' '}
          <code>$connect-to-book-app</code>（Codex）或 <code>/connect-to-book-app</code>（Claude
          Code）。换书或翻页后，提问时会重新定位。可在「阅读设置」关闭本机阅读连接。
        </p>
        <p>
          <b>回答方式</b>
          　「仅限本书」只以本书原文或原图为依据，证据不足时说明缺什么。「开放讨论」可补充背景与推断，并与原书观点区分。两种方式都不搜索网页。想单独自由对话，可在书架的「阅读对谈」中选择「不带书，直接对谈」。
        </p>
        <p>
          <b>按需找原文</b>　用 Claude
          直接问全书时，先提供可用目录和你允许分享的位置，模型可申请相关片段。相同对谈可复用已读材料。主动预览后只发送你核对过的内容。
        </p>
        <p>
          <b>选择模型</b>　在提问框上方选 Claude 或
          Codex、具体模型和推理强度。每个模型会记住上次的选择。「自动」交给命令行工具决定。
        </p>
        <p>
          <b>同时显示对谈和笔记</b>
          　点「并排」就能边问边记，窄窗口会改成上下排列。拖动分隔线分配空间，双击恢复默认。用侧栏顶部的百分比按钮重置，按住
          ⌘ 滚动也能调整侧栏缩放。点过侧栏后，⌘ − / +
          缩放侧栏，点回书页就调书的字号。顶栏的加减只改当前栏字号。点 Aa
          可分别设置对谈字号、笔记字号、字体、行距和缩放。只改字号不会放大提问框。
        </p>
        <p>
          <b>核对材料</b>
          　预览里可取消勾选不需要的原文，也可点「查看完整发送文本」。在阅读设置勾选「普通提问也先预览」，每次按回车都能先核对。
        </p>
        <p>
          <b>找原文</b>
          　点输入框下方的放大镜，在本机搜索原词。用中文问英文书时，可以点「扩展检索词」让模型提供英文表达，会单独调用一次。找到后勾选原文，再点「加入提问」。
        </p>
        <p>
          <b>追问</b>
          　选中回答里想核对的句子，点下方「追问」。不选字时会引用整条回答。普通文字直接发送。可先点眼睛删减材料，图片或跨书原文会先预览。
        </p>
        <p>
          <b>读外文</b>
          　右键点选中文字可「用词典查询」。选文工具栏的「加入生词本」会保留词语和原句，回书架可以遮词复习。
        </p>
        {Object.entries({
          导入书籍: '⌘ O',
          按文件夹导入: '⌘ ⇧ O',
          搜索书架或书内: '⌘ F',
          打开目录: '⌘ T',
          听书: '⌘ ⇧ H',
          显示或收起对谈: '⌘ J',
          选文提问或聚焦输入框: '⌘ ⇧ J',
          常用问法: '空白提问框按 /',
          在选文或当前位置写想法: '⌘ ⇧ M',
          保存正在编辑的想法: '⌘ ↵',
          笔记: '⌘ ⇧ N',
          同时显示对谈和笔记: '⌘ ⌥ J',
          侧栏缩放: '⌘ ⌥ − / =',
          重置侧栏缩放: '⌘ ⌥ 0',
          切换书签: '⌘ D',
          专注阅读: '⌘ ⇧ F',
          '上一页 / 下一页': '← / →',
          调整字号或缩放: '⌘ − / +',
          返回书架: '⌘ L',
          设置: '⌘ ,',
          快捷键: '⌘ /',
        }).map(([k, v]) => (
          <div key={k} className="row spread">
            <span>{k}</span>
            <kbd>{v}</kbd>
          </div>
        ))}
        <p>
          「读到这里」只检索当前屏幕末尾以前的文字，不附对谈历史。选「仅选文」时只发钉住的材料和主动引用的回答，不带其他历史。
        </p>
        <p>「研读」分批阅读选定范围并查找能回到书中的原句。每一批都使用模型额度，需要你确认才开始。</p>
        <p>
          回答中的数字可跳回原文。编号表示来源位置，模型的解读仍需核对。遇到扫描件，在 PDF
          工具栏选择「识别本页文字」。
        </p>
      </div>
    </Modal>
  )
}
export function Empty({
  title,
  description,
  icon,
}: {
  title: string
  description?: string
  icon?: React.ReactNode
}) {
  return (
    <div className="empty">
      {icon ?? <BookOpen />}
      <h3>{title}</h3>
      {description && <p>{description}</p>}
    </div>
  )
}
export function Loading({ text }: { text: string }) {
  return (
    <div className="loading row">
      <RefreshCw className="spin" />
      {text}
    </div>
  )
}

export const writeClipboard = async (value: string, g: Pick<Global, 'toast'>, message = '已复制') => {
  try {
    await navigator.clipboard.writeText(value)
    g.toast(message)
  } catch {
    const temp = document.createElement('textarea')
    document.body.append(temp)
    temp.value = value
    temp.select()
    const ok = document.execCommand('copy')
    temp.remove()
    g.toast(ok ? message : '未能复制，试试 ⌘ C')
  }
}
