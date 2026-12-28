import { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, CircleCheck, Download, FileScan, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { api, Icon, Modal } from './components'
import { errText, sameEdition, type Book, type ScanProgress, type ScanOptions } from '../core/types'
import './scan.css'

import { editionLabel, phases, conversionValue } from '../core/editions'
function options({ source, language, paired, profile, target, translation }: Choice): ScanOptions {
  return {
    source,
    language,
    paired,
    ...(profile ? { profile } : {}),
    ...(target ? { target } : {}),
    ...(translation ? { translation } : {}),
  }
}
type Choice = ScanOptions & { selected?: string; title: string; pages: number }
const editionName = (paired: boolean) => (paired ? '原页对照版' : '通读版')
function status(p: ScanProgress) {
  const showCount = p.total > 0 && !['epub', 'import', 'glossary', 'deepseek', 'qa'].includes(p.phase)
  return phases[p.phase] + (showCount ? ' · ' + p.done + ' / ' + p.total + ' 页' : '')
}

export function useScan(books: Book[], add: (book: Book) => void, open: (book: Book, page?: number) => void) {
  const [alternatives, showChoices] = useState(false)
  const [visible, setVisible] = useState(false)
  const [choice, choose] = useState<Choice>()
  const [task, setTask] = useState<ScanProgress>()
  const [stopping, setStopping] = useState(false)
  const keepProgress = useRef(false)
  const [notice, note] = useState('')
  const [error, fail] = useState('')
  const [ready, setReady] = useState<boolean>()
  const [canTranslate, setCanTranslate] = useState<boolean>()
  const translating = choice?.target === 'zh-Hans'
  useEffect(() => {
    if (!translating || !visible) return
    let current = true
    setCanTranslate(undefined)
    void api.translatorReady().then(
      (ok) => {
        if (current) setCanTranslate(ok)
      },
      () => {
        if (current) setCanTranslate(false)
      },
    )
    return () => {
      current = false
    }
  }, [translating, visible])
  const [online, setOnline] = useState(false)
  const [resumable, canResume] = useState(false)
  useEffect(() => {
    if (!visible || !choice || task) return
    let active = true
    canResume(false)
    void api.resumable(options(choice)).then(
      (ok) => {
        if (active) canResume(ok)
      },
      () => {},
    )
    void api.deepseekReady().then(
      (ok) => {
        if (active) setOnline(ok)
      },
      () => setOnline(false),
    )
    return () => {
      active = false
    }
  }, [visible, choice, task])
  const [unread, badge] = useState(false)
  const [saving, save] = useState(false)
  useEffect(() => api.onScan((p) => setTask((old) => (old?.source === p.source ? p : old))), [])
  const source = books.find((b) => b.id === choice?.source && !b.archived)
  const epub = source?.format === 'EPUB'
  const remote = !!choice?.translation
  const edition =
    choice &&
    books.find(
      (b) =>
        b.format === 'EPUB' &&
        !b.archived &&
        (!choice.selected || b.id === choice.selected) &&
        sameEdition(b.scan, choice),
    )
  const show = (book: Book, pages: number) => {
    showChoices(false)
    if (!task) {
      const scan = book.scan
      const id = scan?.source ?? book.id
      const original = books.find((b) => b.id === id) ?? book
      const isEpub = original.format === 'EPUB'
      const last =
        scan ?? books.find((b) => !b.archived && b.scan?.source === id && !b.scan.translation)?.scan
      choose({
        source: id,
        selected: scan ? book.id : undefined,
        title: book.title,
        pages: scan?.pages ?? pages,
        language: last?.language ?? (isEpub ? 'en' : 'zh'),
        target: scan?.target,
        profile: isEpub ? undefined : (last?.profile ?? (scan ? 'detailed' : 'smart')),
        translation: scan?.translation ?? (isEpub ? 'chinese' : undefined),
        paired: last?.paired ?? false,
      })
      note('')
      fail('')
      setReady(undefined)
      void api.scanReady().then(setReady, () => setReady(false))
    }
    badge(false)
    setVisible(true)
  }
  const close = () => {
    setVisible(false)
    badge(false)
  }
  function select(next: Choice) {
    choose({ ...next, selected: undefined })
    fail('')
    note('')
  }
  async function start(job: Choice) {
    if (task || !source) return
    const { source: id } = job
    showChoices(false)
    keepProgress.current = false
    setTask({ source: id, phase: 'prepare', done: 0, total: job.pages })
    fail('')
    note('')
    try {
      const result = await api.scanBook(options(job), !!job.translation)
      if (result) {
        add(result)
        note('已归入本书版本')
      } else
        note(
          keepProgress.current
            ? (await api.resumable(options(job)))
              ? '已暂停，进度保留七天。'
              : '已停止，尚无可保留的进度。'
            : '已取消转换，原书未改动。',
        )
    } catch (e) {
      fail(errText(e))
    } finally {
      if (job.translation && !epub)
        void api.list().then((all) => {
          for (const book of all) if (book.scan?.source === job.source && !book.archived) add(book)
        })
      setTask(undefined)
      setStopping(false)
      badge(true)
    }
  }
  async function attach(pdf: Book) {
    fail('')
    save(true)
    try {
      const book = await api.attachScan(pdf.id)
      if (!book?.scan) return
      add(book)
      const { source, language, target, profile, paired, pages } = book.scan
      showChoices(false)
      choose({ source, language, target, profile, paired, pages, title: pdf.title, selected: book.id })
      note('已关联到本书')
    } catch (e) {
      fail(errText(e))
    } finally {
      save(false)
    }
  }
  async function download(book: Book) {
    fail('')
    save(true)
    try {
      if (await api.exportScan(book.id)) note('已导出 EPUB')
    } catch (e) {
      fail(errText(e))
    } finally {
      save(false)
    }
  }
  async function cancel(id: string, keep = false) {
    keepProgress.current = keep
    setStopping(true)
    try {
      if (!(await api.cancelScan(id, keep))) setStopping(false)
    } catch (e) {
      setStopping(false)
      fail(errText(e))
    }
  }
  function visit(book: Book, page?: number) {
    close()
    open(book, page)
  }
  const info = edition?.scan
  const title = source?.title ?? choice?.title
  const value = task && choice ? conversionValue(task, choice, epub) : undefined
  const summary = task
    ? status(task) + (value === undefined ? '' : value === 100 ? ' · 100%' : ' · 约 ' + value + '%')
    : error
      ? '转换未完成'
      : notice
  const progress =
    task && choice ? (
      <progress
        aria-label={phases[task.phase]}
        max={100}
        title="总体进度按处理阶段估计。线上翻译等待脚本报告当前步骤。"
        value={value}
      />
    ) : null
  const view =
    choice &&
    (visible ? (
      <Modal title={epub ? '翻译 EPUB' : '扫描 PDF 转 EPUB'} close={close}>
        <div className="scan-sheet">
          <div className="row scan-book">
            <FileScan />
            <b className="ellip" title={title}>
              {title}
            </b>
            <span>{epub ? 'EPUB' : choice.pages ? choice.pages + ' 页' : 'PDF'}</span>
            {source && !epub && !task && (
              <button
                className="subtle"
                disabled={saving}
                onClick={() => void attach(source)}
                title="选择从这份 PDF 导出的页边 EPUB，共用笔记和白板"
              >
                关联已有 EPUB
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          {task ? (
            <div className="scan-batch">
              <b role="status">{stopping ? '正在停止转换…' : summary}</b>
              {progress}
              <p>
                可以继续阅读或回到书架。
                {remote
                  ? '线上已完成的部分可能产生费用。'
                  : '失败或退出会保留已完成的识别工作，七天内可继续。'}
              </p>
              <div className="actions">
                <button
                  className="subtle"
                  onClick={() => void cancel(choice.source)}
                  disabled={stopping || task.phase === 'import'}
                >
                  取消转换
                </button>
                <button
                  className="subtle"
                  disabled={stopping || task.phase === 'import'}
                  onClick={() => void cancel(choice.source, true)}
                >
                  暂停并保留
                </button>
                <button className="primary" onClick={close}>
                  后台运行
                </button>
              </div>
            </div>
          ) : (
            <>
              {edition && (
                <div className="row spread scan-reuse">
                  <strong>{editionLabel(edition)}</strong>
                  <button
                    aria-expanded={alternatives}
                    className="subtle"
                    onClick={() => showChoices(!alternatives)}
                  >
                    {alternatives ? '收起版本选项' : '生成其他版本'}
                  </button>
                </div>
              )}
              {(!edition || alternatives) && (
                <>
                  {!epub && (
                    <>
                      <div className="row scan-switch">
                        <strong>原书文字</strong>
                        <div className="row" role="group" aria-label="原书文字">
                          {(['zh', 'zh-Hant', 'en'] as const).map((v, i) => (
                            <button
                              key={v}
                              aria-pressed={choice.language === v}
                              onClick={() =>
                                select({
                                  ...choice,
                                  language: v,
                                  target: v === choice.language ? choice.target : undefined,
                                  translation: v === choice.language ? choice.translation : undefined,
                                })
                              }
                            >
                              {['简体中文', '繁体中文', '英文'][i]}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="row scan-switch">
                        <strong>处理方式</strong>
                        <div className="row" role="group" aria-label="处理方式">
                          {(['smart', 'proof', 'detailed'] as const).map((profile, i) => (
                            <button
                              key={profile}
                              aria-pressed={choice.profile === profile}
                              onClick={() => select({ ...choice, profile })}
                            >
                              {['快速重排', '双重校读', '复杂版面'][i]}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                  <div className="row scan-switch scan-target">
                    <strong>{epub ? '译本' : '输出语言'}</strong>
                    <div className="row" role="group" aria-label="输出语言">
                      {!epub && (
                        <button
                          aria-pressed={!translating && !remote}
                          onClick={() => select({ ...choice, translation: undefined, target: undefined })}
                        >
                          {choice.language === 'en' ? '保留英文' : '保留原文'}
                        </button>
                      )}
                      {!epub && choice.language === 'en' && (
                        <button
                          aria-pressed={translating}
                          title="本机离线英译中"
                          onClick={() => select({ ...choice, target: 'zh-Hans', translation: undefined })}
                        >
                          本机中译
                        </button>
                      )}
                      <button
                        aria-pressed={choice.translation === 'chinese'}
                        aria-label="DeepSeek 中文 · 联网计费"
                        className="online-option"
                        onClick={() =>
                          select({ ...choice, target: undefined, paired: false, translation: 'chinese' })
                        }
                      >
                        DeepSeek 中文<small>联网计费</small>
                      </button>
                      <button
                        aria-pressed={choice.translation === 'bilingual'}
                        aria-label="DeepSeek 双语 · 联网计费"
                        className="online-option"
                        onClick={() =>
                          select({ ...choice, target: undefined, paired: false, translation: 'bilingual' })
                        }
                      >
                        DeepSeek 双语<small>联网计费</small>
                      </button>
                    </div>
                  </div>
                  {!remote && (
                    <div className="scan-editions" role="group" aria-label="电子书版本">
                      {[false, true].map((paired) => (
                        <button
                          key={String(paired)}
                          aria-label={editionName(paired)}
                          aria-pressed={choice.paired === paired}
                          onClick={() => select({ ...choice, paired })}
                        >
                          <b className="row">
                            {editionName(paired)}
                            {choice.paired === paired && <Check />}
                          </b>
                          <span>{paired ? '随时回看原始扫描页' : '可调字号，保留图表'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {edition && info ? (
                <div className="scan-result">
                  <div className="row">
                    <CircleCheck />
                    <strong>{notice || '书架已有此版本'}</strong>
                    <span>{(edition.size / 1048576).toFixed(1)} MB</span>
                  </div>
                  <p>
                    {remote
                      ? (info.translationModel?.slice(9) ?? 'DeepSeek') +
                        ' 译稿 · 覆盖率 ' +
                        (info.coverage ?? '—') +
                        '%' +
                        (info.cost != null ? ' · 账户估算 $' + info.cost : '')
                      : translating
                        ? '本机中译稿，请核对专业术语、公式和数字。'
                        : '本机识别稿，请与原 PDF 核对。'}
                    {info.plates > 0 ? ' 有 ' + info.plates + ' 页保留整页图像。' : ''}
                    {!!info.variants && ' 两套引擎检出 ' + info.variants + ' 处差异。'}
                  </p>
                  {!!info.retained && (
                    <p className="scan-warning">
                      有 {info.retained} 段译文未通过检查，已保留英文。可在「核对原页」查看相关页面。
                    </p>
                  )}
                  {info.alerts.length > 0 && (
                    <p className="scan-warning">
                      有 {info.alerts.length} 页可能含个人信息，导出前请核对原图。
                    </p>
                  )}
                  {(info.review.length > 0 || info.alerts.length > 0) && source && (
                    <details>
                      <summary>核对原页</summary>
                      <p>点击页码回到原 PDF。优先列出隐私提示、数字差异和可能漏识别的页面。</p>
                      <div className="scan-pages">
                        {[...new Set([...info.alerts, ...info.review])].map((n) => (
                          <button key={n} aria-label={'核对第 ' + n + ' 页'} onClick={() => visit(source, n)}>
                            {n}
                          </button>
                        ))}
                      </div>
                    </details>
                  )}
                  <div className="actions">
                    {source && (
                      <button className="subtle" onClick={() => visit(source)}>
                        {epub ? '查看原 EPUB' : '查看原 PDF'}
                      </button>
                    )}
                    <button className="secondary" disabled={saving} onClick={() => void download(edition)}>
                      <Download />
                      导出 EPUB
                    </button>
                    <button className="primary" onClick={() => visit(edition)}>
                      打开 EPUB
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {remote ? (
                    <div className="scan-local">
                      <strong>DeepSeek 在线翻译 · 使用本机 book-translate</strong>
                      <p>
                        {epub ? '直接处理这本 EPUB。' : '先在本机生成或复用原文 EPUB，再翻译。'}
                        {choice.translation === 'bilingual'
                          ? '原文和中文逐段对照。'
                          : '生成独立的简体中文版。'}
                      </p>
                      <p>
                        正文和术语将经 OpenRouter 发送给
                        DeepSeek，按你的账户计费。翻译后检查术语表和译文覆盖率。
                      </p>
                      {!online && <p role="alert">未找到 ~/bin/book-translate，请先安装翻译脚本。</p>}
                    </div>
                  ) : (
                    <div className="scan-local">
                      <strong className="row">
                        <ShieldCheck />
                        {translating ? '本机翻译为简体中文' : '仅在本机识别'}
                      </strong>
                      <p>
                        {translating
                          ? '离线翻译可识别的英文，图表和复杂公式保留原图。术语、数字和漏译需核对。'
                          : choice.profile === 'proof'
                            ? '扫描行做两次独立识别，校对易错字，耗时更长。'
                            : choice.profile === 'detailed'
                              ? '用 MinerU 逐页分析多栏版面、表格和公式，耗时较长。'
                              : '优先提取已有文字，仅识别扫描页和疑似插图区域。'}
                      </p>
                      <p>全程离线。新版本归入这本书。原 PDF、笔记和阅读进度都会保留。</p>
                    </div>
                  )}
                  {!source ? (
                    <p role="alert">请先从回收站恢复原书。</p>
                  ) : !epub && ready === false ? (
                    <p role="alert">
                      缺少本地扫描组件。请按使用手册配置 Python 环境和 MinerU
                      模型。仍可用原有的“识别本页文字”。
                    </p>
                  ) : translating && canTranslate === false ? (
                    <p role="alert">缺少本机英译中组件。请按使用手册安装，或选择「保留英文」。</p>
                  ) : null}
                  {resumable && (
                    <p className="scan-resume">
                      发现本机进度，可以继续上次任务。{remote && '尚未保存的译文可能再次计费。'}
                    </p>
                  )}
                  {notice && <p role="status">{notice}</p>}
                  <div className="actions">
                    <button className="subtle" onClick={close}>
                      关闭
                    </button>
                    <button
                      className="primary"
                      disabled={
                        (!epub && !ready) || !source || (translating && !canTranslate) || (remote && !online)
                      }
                      onClick={() => void start(choice)}
                    >
                      <BookOpen />
                      {remote
                        ? resumable
                          ? '用 DeepSeek 继续翻译'
                          : '用 DeepSeek 开始翻译'
                        : resumable
                          ? '继续转换'
                          : '开始转换'}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </Modal>
    ) : task || unread ? (
      <aside className="scan-pill row">
        <button
          aria-label="查看转换任务"
          className="row"
          title={title}
          onClick={() => {
            setVisible(true)
            badge(false)
          }}
        >
          {task ? <LoaderCircle /> : error ? <FileScan /> : <CircleCheck />}
          <span className="ellip">{title}</span>
          {summary}
          {progress}
        </button>
        {!task && (
          <Icon name="收起转换提醒" onClick={() => badge(false)}>
            <X />
          </Icon>
        )}
      </aside>
    ) : null)
  return { show, view }
}
