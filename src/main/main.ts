import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  protocol,
  session,
  shell,
  powerSaveBlocker,
} from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { join, basename, extname } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { SpeechService } from './speech'
import { SpeechWorker } from './speech-worker'
import { GenerationPower } from './generation-power'
import { GuideService } from './guide-service'
import { ReadingLink } from './reading-link'
import { DesktopDiscussion } from './desktop'
import { saveSnapshot, mergeSnapshot } from './backup'
import { scanFolder } from './folders'
import { readMap } from '../core/mindmap'
import { NotebookVault, detectVault, saveLearningNote } from './vault'
import { parseLearningUrl } from '../core/learning'
import { Library, supported } from './library'
import { ShelfSearch } from './search'
import { bookTranslate, deepseekReady } from './translate'
import { ScanService, editionForExport, exportEdition, attachEdition } from './scan'
import { defaultRuntime, engineReady, localWorker, translatorReady } from './scan-worker'
import { PdfPages } from './pdf-pages'
import { pageVision } from './vision'
import { localBooks } from './dialog'
import { AgentRunner, checkAgent, modelCatalog } from './agents'
import { ConceptBook } from './concepts'
import type { Imported } from '../core/bridge'
import { parseReaderUrl } from '../core/links'
import { errText } from '../core/types'
const testRoot = !app.isPackaged && process.env.MARGINALIA_TEST
app.setName('页边')
app.setPath('userData', testRoot || join(app.getPath('appData'), 'Marginalia'))
const root = app.getPath('userData')
const generationPower = new GenerationPower(powerSaveBlocker)
const speechScript = join(app.isPackaged ? process.resourcesPath : __dirname, 'tts', 'speech.py')
const speech = new SpeechService(root, new SpeechWorker(speechScript))
const scanResources = join(app.isPackaged ? process.resourcesPath : __dirname, 'scan')
const vision = pageVision(
  join(app.isPackaged ? process.resourcesPath : __dirname, 'vision'),
  scanResources,
  defaultRuntime,
)
const homeURL = 'margin://app/index.html'
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'margin',
    privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])
let win: BrowserWindow | null = null,
  library: Library,
  reading: ReadingLink,
  notebooks: NotebookVault,
  searches: ShelfSearch,
  runner: AgentRunner,
  guides: GuideService,
  scans: ScanService,
  rendererReady = false,
  booted = false
let retryWindow: (() => void) | undefined
const completed: Imported[] = []
const pending: string[] = []
let pendingLink = ''
const receiver = () => {
  if (!win || win.isDestroyed()) return
  const contents = win.webContents
  if (!contents.isDestroyed() && !contents.isCrashed()) return contents
}
const command = (name: string) => receiver()?.send('command', name)
async function ingest(paths: string[]) {
  const result: Imported = { books: [], errors: [] }
  for (const path of paths) {
    try {
      result.books.push(await library.ingest(path))
    } catch (e) {
      result.errors.push(basename(path) + ' · ' + errText(e))
    }
  }
  return result
}
async function drain() {
  if (!rendererReady || !win) return
  if (pendingLink) {
    command(pendingLink)
    pendingLink = ''
  }
  if (pending.length) completed.push(await ingest(pending.splice(0)))
  const target = rendererReady && receiver()
  if (target) for (const result of completed.splice(0)) target.send('imported', result)
}
function register() {
  function handle(key: string, fn: (...args: any[]) => unknown) {
    ipcMain.handle(key, (e, ...args) => {
      if (
        !win ||
        e.sender !== win.webContents ||
        e.senderFrame !== win.webContents.mainFrame ||
        e.senderFrame.url !== homeURL
      )
        throw Error('未知的应用窗口')
      return fn(...args)
    })
  }
  handle('ready', () => {
    rendererReady = true
    void drain()
  })
  handle('choose', async () => {
    const result = await dialog.showOpenDialog(win!, {
      title: '添加到书架',
      buttonLabel: '导入',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '电子书与文档', extensions: supported }],
    })
    return ingest(result.filePaths)
  })
  handle('organize', (ids, p) => library.organize(ids, p))
  handle('folder', async () => {
    const result = await dialog.showOpenDialog(win!, {
      title: '选择电子书文件夹',
      buttonLabel: '查看数量',
      properties: ['openDirectory'],
    })
    const none: Imported = { books: [], errors: [] }
    if (result.canceled || !result.filePaths.length) return none
    const { paths, size } = await scanFolder(result.filePaths[0])
    if (!paths.length)
      return { ...none, errors: ['这个目录里没有可导入的电子书。文件夹导入仅查找 EPUB、PDF、MOBI 和 AZW3。'] }
    const answer = await dialog.showMessageBox(win!, {
      type: 'question',
      message: '将 ' + paths.length + ' 本书加入书架？',
      detail:
        '共 ' +
        (size / (1024 * 1024)).toFixed(1) +
        ' MB，含子目录。文件将复制到本机书库，重复书籍会合并。跳过隐藏文件、链接和 TXT、Markdown 文档。',
      buttons: ['取消', '导入书籍'],
      cancelId: 0,
      defaultId: 1,
    })
    if (answer.response !== 1) return none
    return ingest(paths)
  })
  handle('drop', (paths: string[]) => ingest(paths))
  handle('list', () => library.list())
  handle('learning', () => library.learning())
  handle('saveLearning', (s, rev) => library.saveLearning(s, rev))
  handle('saveLearningNote', (title, body) => saveLearningNote(notebooks.config, title, body))
  const clone = join(app.isPackaged ? process.resourcesPath : __dirname, 'book-clone')
  const discussion = new DesktopDiscussion(
    library,
    async (src, dest) => {
      await promisify(execFile)(clone, [src, dest], { timeout: 10000 })
    },
    async (url) => {
      const name = url.startsWith('codex:') ? 'Codex' : 'Claude'
      try {
        if (!app.getApplicationNameForProtocol(url)) throw Error()
        await shell.openExternal(url)
      } catch {
        throw Error('无法打开 ' + name + '，请检查桌面应用是否已安装，或在访达中查看资料。')
      }
    },
    async (folder) => {
      if (await shell.openPath(folder)) throw Error('无法在访达中打开本书资料。')
    },
    (id, dir) => void reading.sourceReady(id, dir),
  )
  reading = new ReadingLink(library, (id) => void discussion.syncSource(id))
  let connected = library.settings().agent?.liveReading !== false
  discussion.setAutoExport(connected)
  handle('reading', (signal) => (connected ? reading.update(signal) : undefined))
  handle('speech', (req) => {
    if (library.get(req?.book).archived) throw Error('请先从回收站恢复这本书。')
    return speech.clip(req)
  })
  handle('stopSpeech', (release) => speech.stop(!!release))
  handle('clearSpeech', (id) => speech.clear(id))
  handle('desktop', (request) => discussion.open(request))
  guides = new GuideService(library, runner, discussion, (book, activity) => {
    generationPower.update(!!win && !!(activity ?? guides.currentActivity()))
    if (activity) receiver()?.send('guideProgress', activity)
    else receiver()?.send('guideChanged', book)
  })
  handle('guide', (book, cmd) => guides.command(book, cmd))
  handle('guideDeepSeek', () => guides.deepSeekStatus())
  handle('guideActivity', () => guides.currentActivity())
  handle('guideBooks', () => library.guideBooks())
  handle('guidePosition', (book, position) => guides.position(book, position))
  handle('revealGuide', (book) => discussion.revealGuide(book))
  handle('scanReady', () => engineReady(scanResources))
  handle('translatorReady', () => translatorReady(scanResources))
  handle('deepseekReady', deepseekReady)
  handle('resumable', (opts) => scans.resumable(opts))
  handle('scanBook', (options, acceptCost) => scans.start(options, acceptCost === true))
  handle('cancelScan', (id, keep) => scans.cancel(id, keep === true))
  handle('attachScan', async (id) => {
    const original = library.get(id)
    if (original.format !== 'PDF' || original.archived) throw Error('请选择书架上的 PDF。')
    const { filePaths, canceled } = await dialog.showOpenDialog(win!, {
      title: '关联《' + original.title + '》的已有 EPUB',
      message:
        '仅支持本版页边从这份 PDF 转换的 EPUB。关联后，共用本书的长笔记和白板，各版本保留自己的划线和进度。',
      buttonLabel: '关联为同书版本',
      properties: ['openFile'],
      filters: [{ name: '页边 EPUB 识别稿', extensions: ['epub'] }],
    })
    if (canceled || !filePaths[0]) return null
    return attachEdition(library, id, filePaths[0])
  })
  handle('exportScan', async (id) => {
    const book = editionForExport(library, id)
    const { filePath, canceled } = await dialog.showSaveDialog(win!, {
      title: '导出 EPUB 识别稿',
      defaultPath: book.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 64) + '.epub',
      filters: [{ name: 'EPUB 电子书', extensions: ['epub'] }],
    })
    if (canceled || !filePath) return false
    await exportEdition(library, id, filePath)
    return true
  })
  handle('describe', (id, p) => {
    const book = library.describe(id, p)
    void discussion.syncSource(id)
    return book
  })
  handle('change', (id, p) => {
    const book = library.change(id, p)
    if (p.indexed !== undefined && book.indexed >= book.count) void discussion.syncSource(id)
    return book
  })
  handle('bytes', (id) => {
    if (!['TXT', 'MD'].includes(library.get(id).format)) throw Error('该格式需要分段读取')
    return library.bytes(id)
  })
  handle('ebookRange', (id, from, to) => library.ebookRange(id, from, to))
  handle('pdfRange', (id, from, to) => library.pdfRange(id, from, to))
  handle('pair', (pdf, epub, link) => notebooks.pair(pdf, epub, link))
  handle('journal', (id) => notebooks.open(id))
  handle('notebookAction', async (id, action, revision) => {
    if (action === 'merge' && typeof revision === 'string') return notebooks.reconcile(id, revision)
    if (action === 'create') return notebooks.create(id)
    if (action === 'choose') {
      const folder = await notebooks.folder()
      const answer = await dialog.showOpenDialog(win!, {
        title: '关联本书笔记',
        defaultPath: folder,
        properties: ['openFile'],
        filters: [{ name: 'Markdown 笔记', extensions: ['md'] }],
      })
      if (!answer.canceled && answer.filePaths[0]) return notebooks.bind(id, answer.filePaths[0])
    }
    if (action === 'open') {
      const url = await notebooks.uri(id)
      if (!testRoot) await shell.openExternal(url)
    }
    return notebooks.open(id)
  })
  handle('journals', () => library.journals())
  handle('saveJournal', (id, p, version) => notebooks.save(id, p, version))
  handle('exportBoard', async (id, itemId) => {
    const journal = library.journal(id)
    const drawing = itemId
      ? journal.items?.find((x) => x.kind === 'board' && x.id === itemId)?.content
      : journal.drawing
    if (!drawing) throw Error('请先在白板上画点内容。')
    const title = library
      .get(id)
      .title.replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 90)
    const { filePath, canceled } = await dialog.showSaveDialog(win!, {
      title: '导出白板',
      defaultPath: title + '.excalidraw',
      filters: [{ name: 'Excalidraw', extensions: ['excalidraw'] }],
    })
    if (!filePath || canceled) return false
    if (extname(filePath).toLowerCase() !== '.excalidraw') throw Error('请选择 .excalidraw 文件名。')
    await writeFile(filePath, drawing, { encoding: 'utf8', mode: 0o600 })
    return true
  })
  handle('marks', (id) => library.marks(id))
  handle('saveMark', (m) => library.mark(m))
  handle('removeMark', (book, id) => library.removeMark(book, id))
  handle('later', () => library.later())
  handle('defer', (q) => library.defer(q))
  handle('deferred', (book, id) => library.deferred(book, id))
  handle('removeLater', (book, id) => library.removeLater(book, id))
  handle('dialogues', (q, limit, offset) => library.dialogues(q, limit, offset))
  handle('threads', (book) => library.threads(book))
  handle('saveThread', (t) => library.thread(t))
  handle('removeThread', (book, id) => library.removeThread(book, id))
  handle('index', (book, entries) => {
    library.index(book, entries)
    discussion.sourceChanged(book)
  })
  handle('content', (book) => library.content(book, true))
  handle('search', (q) => searches.search(q))
  handle('excerpts', (except, q) => searches.excerpts(except, q))
  handle('tick', (id, n) => library.tick(id, n))
  handle('days', () => library.days())
  handle('study', (book) => library.study(book))
  handle('desk', (book) => library.desk(book))
  handle('saveDesk', (book, d) => library.saveDesk(book, d))
  handle('saveStudy', (book, state) => library.saveStudy(book, state))
  handle('settings', () => library.settings())
  handle('setting', (k, value) => {
    library.setting(k, value)
    if (k === 'agent') {
      connected = value?.liveReading !== false
      discussion.setAutoExport(connected)
      if (!connected) reading.clear()
    }
  })
  // Tests never reach the real vault, only a stand-in they name themselves.
  const concepts = new ConceptBook(
    testRoot ? process.env.MARGINALIA_KMAP : join(app.getPath('home'), 'bin', 'kmap'),
  )
  handle('conceptMap', () => concepts.map())
  handle('conceptLearned', (id, talk) => concepts.learned(id, talk))
  handle('exportVocabulary', async (text: string) => {
    const { filePath, canceled } = await dialog.showSaveDialog(win!, {
      title: '导出生词本',
      defaultPath: '页边生词本.tsv',
      filters: [{ name: '制表符分隔文本', extensions: ['tsv'] }],
    })
    if (!filePath || canceled) return false
    if (extname(filePath).toLowerCase() !== '.tsv') throw Error('请选择 .tsv 文件名')
    await writeFile(filePath, text, { encoding: 'utf8', mode: 0o600 })
    return true
  })
  handle('exportMd', async (title: string, text: string, kind?: 'map') => {
    if (kind === 'map') readMap(text)
    const { filePath, canceled } = await dialog.showSaveDialog(win!, {
      title: kind === 'map' ? '导出 Markmind 文件' : '导出阅读笔记',
      defaultPath:
        title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) + (kind === 'map' ? '.md' : ' · 页边笔记.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (!filePath || canceled) return false
    if (extname(filePath).toLowerCase() !== '.md') throw Error('请选择 .md 文件名')
    await writeFile(filePath, text, { encoding: 'utf8', mode: 0o600 })
    return true
  })
  let latestBackup = ''
  handle('revealBackup', () => {
    if (latestBackup) shell.showItemInFolder(latestBackup)
  })
  handle('backup', async () => {
    const result = await dialog.showOpenDialog(win!, {
      title: '选择保存备份的位置',
      buttonLabel: '新建备份文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return ''
    const saved = await saveSnapshot(library, result.filePaths[0], async (names) => {
      const choice = await dialog.showMessageBox(win!, {
        message: names.length + ' 本书的原文件缺失或损坏',
        detail:
          '《' +
          names.slice(0, 6).join('》《') +
          '》\n仍可备份其他书的原文件和全部笔记、对谈。恢复后请重新导入缺失的书。',
        type: 'warning',
        buttons: ['取消', '保留笔记并继续备份'],
        defaultId: 1,
        cancelId: 0,
      })
      return choice.response === 1
    })
    if (saved) latestBackup = saved
    return saved ? basename(saved) : ''
  })
  handle('restore', async () => {
    const result = await dialog.showOpenDialog(win!, {
      title: '选择含 pages.json 的页边备份文件夹',
      buttonLabel: '选择备份',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return null
    const ok = await dialog.showMessageBox(win!, {
      message: '将这份备份合并到当前书库？',
      detail: '只添加缺少的书籍、笔记、对谈与学习空间。同一条记录保留本地版本。请仅合并你自己创建的备份。',
      type: 'question',
      buttons: ['取消', '合并'],
      cancelId: 0,
      defaultId: 1,
    })
    if (ok.response !== 1) return null
    return await mergeSnapshot(library, result.filePaths[0])
  })
  const pages = new PdfPages(
    library,
    join(app.isPackaged ? process.resourcesPath : __dirname, 'pdf-pages-worker.cjs'),
    (id) => discussion.sourceChanged(id),
  )
  handle('pdfPages', (book, count) => pages.prepare(book, count))
  handle('pdfLayer', (book, i) => pages.layout(book, i))
  handle('ocr', async (book, i, image) => {
    const cached = pages.layout(book, i)
    if (cached?.length) return cached
    const lines = await vision.recognize(image)
    pages.remember(book, i, lines)
    return lines
  })
  handle('modelCatalog', modelCatalog)
  handle('status', async () => {
    const [codex, claude] = await Promise.all([checkAgent('codex'), checkAgent('claude')])
    return { claude, codex }
  })
  handle('ask', (req) => {
    const target = receiver()
    return runner.run(req, (e) => {
      if (target && target === receiver()) target.send('reply', e)
    })
  })
  handle('warm', (choice) => runner.warm(choice))
  handle('stop', (id) => runner.cancel(id))
}
function installMenu() {
  const action = (label: string, accelerator: string, cmd: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => command(cmd),
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '页边',
        submenu: [
          { label: '关于页边', role: 'about' },
          action('设置…', 'CmdOrCtrl+,', 'settings'),
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { role: 'hide', label: '隐藏页边' },
          { role: 'quit', label: '退出页边' },
        ],
      },
      {
        label: '文件',
        submenu: [
          action('导入书籍…', 'CmdOrCtrl+O', 'import'),
          action('导入文件夹…', 'CmdOrCtrl+Shift+O', 'folder'),
          action('Agent 学习模式', 'CmdOrCtrl+Shift+L', 'learn'),
          action('返回书架', 'CmdOrCtrl+L', 'shelf'),
          { label: '打开本地数据目录', click: () => void shell.openPath(root) },
          { type: 'separator' },
          { role: 'close', label: '关闭窗口' },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '拷贝' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
          action('搜索', 'CmdOrCtrl+F', 'search'),
        ],
      },
      {
        label: '阅读',
        submenu: [
          action('听书', 'CmdOrCtrl+Shift+H', 'listen'),
          action('目录', 'CmdOrCtrl+T', 'contents'),
          action('对谈', 'CmdOrCtrl+J', 'chat'),
          action('选文提问', 'CmdOrCtrl+Shift+J', 'askSelection'),
          action('写想法', 'CmdOrCtrl+Shift+M', 'writeNote'),
          action('笔记', 'CmdOrCtrl+Shift+N', 'notes'),
          action('同时显示对谈和笔记', 'CmdOrCtrl+Alt+J', 'dual'),
          action('放大侧栏', 'CmdOrCtrl+Alt+=', 'sidePlus'),
          action('缩小侧栏', 'CmdOrCtrl+Alt+-', 'sideMinus'),
          action('重置侧栏缩放', 'CmdOrCtrl+Alt+0', 'sideReset'),
          action('书签', 'CmdOrCtrl+D', 'bookmark'),
          action('专注阅读', 'CmdOrCtrl+Shift+F', 'focus'),
          action('放大', 'CmdOrCtrl+=', 'plus'),
          action('缩小', 'CmdOrCtrl+-', 'minus'),
          { role: 'togglefullscreen', label: '切换全屏' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { role: 'front', label: '前置全部窗口' },
        ],
      },
      { label: '帮助', submenu: [action('快捷键与阅读指南', 'CmdOrCtrl+/', 'help')] },
    ]),
  )
}
async function createWindow(retry = false) {
  if (!booted) return
  if (win) {
    if (retry) retryWindow?.()
    win.show()
    win.focus()
    return
  }
  rendererReady = false
  const w = (win = new BrowserWindow({
    title: '页边',
    width: 1340,
    height: 870,
    minWidth: 820,
    minHeight: 580,
    backgroundColor: '#ffffff',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 },
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
    },
  }))
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
  w.webContents.on('context-menu', (_, params) => {
    if (params.isEditable)
      Menu.buildFromTemplate([
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ]).popup({ window: w })
    else if (params.selectionText)
      Menu.buildFromTemplate([
        { role: 'copy', label: '复制' },
        { label: '用词典查询', click: () => w.webContents.showDefinitionForSelection() },
      ]).popup({ window: w })
  })
  w.once('ready-to-show', () => w.show())
  let lastLoss = 0
  let asking = false
  const reload = () => {
    if (!booted || w.isDestroyed() || win !== w) return
    retryWindow = undefined
    void w.loadURL(homeURL).catch(() => {
      if (booted && win === w && !w.isDestroyed()) retryWindow = reload
    })
  }
  w.webContents.on('render-process-gone', (_, details) => {
    if (!booted || win !== w || w.isDestroyed()) return
    rendererReady = false
    reading.clear()
    vision.close()
    speech.stop()
    generationPower.update(false)
    guides?.stopActive()
    runner?.stop()
    if (details.reason === 'clean-exit' || asking) return
    const now = Date.now()
    const recent = now - lastLoss < 60_000
    lastLoss = now
    if (!recent) return reload()
    asking = true
    void dialog
      .showMessageBox(w, {
        type: 'warning',
        message: '阅读窗口连续两次意外关闭',
        detail: '已保存的内容仍在本机，讲解和问答已暂停。选择稍后再试，可点程序坞里的页边重新载入。',
        buttons: ['重新载入', '稍后再试'],
        cancelId: 1,
        defaultId: 0,
      })
      .then(({ response }) => {
        asking = false
        if (response === 0) reload()
        else if (win === w) retryWindow = reload
      })
  })
  w.webContents.on('did-start-loading', () => {
    reading.clear()
    rendererReady = false
    speech.stop()
  })
  w.on('closed', () => {
    // Stopping a running CLI synchronously emits its terminal event.
    if (win !== w) return
    win = null
    reading.clear()
    retryWindow = undefined
    vision.close()
    rendererReady = false
    speech.stop()
    generationPower.update(false)
    guides?.stopActive()
    runner.stop()
  })
  await w.loadURL(homeURL)
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  if (!parseReaderUrl(url) && !parseLearningUrl(url)) return
  pendingLink = url
  if (booted) void createWindow(true).then(drain)
})
app.on('open-file', (event, path) => {
  event.preventDefault()
  pending.push(path)
  if (booted) void createWindow(true).then(drain)
})
app.on('window-all-closed', () => app.quit())
// will-quit fires only once unsaved note guards have accepted window closure.
app.on('will-quit', (event) => {
  if (notebooks?.pending) {
    event.preventDefault()
    void notebooks.drain().finally(() => app.quit())
    return
  }
  const pendingScan = scans?.stop()
  if (pendingScan) {
    event.preventDefault()
    void pendingScan.then(() => app.quit())
    return
  }
  booted = false
  vision.close()
  speech.close()
  generationPower.update(false)
  guides?.shutdown()
  runner?.stop()
  searches?.close()
  library?.close()
})
app.on('activate', () => {
  if (booted) void createWindow(true)
})
if (!testRoot && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (booted) void createWindow(true)
  })
  app
    .whenReady()
    .then(async () => {
      const mime: Record<string, string> = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
        '.woff2': 'font/woff2',
        '.wasm': 'application/wasm',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
      }
      protocol.handle('margin', async (req) => {
        const url = new URL(req.url)
        const name = url.pathname.slice(1)
        if (url.host === 'app' && name.startsWith('covers/')) {
          const cover = library?.thumbnail(name.slice(7))
          if (!cover) return new Response('Missing', { status: 404 })
          return new Response(new Uint8Array(cover.data), {
            headers: {
              'Content-Type': cover.type,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'private, max-age=1800',
            },
          })
        }
        if (
          url.host !== 'app' ||
          !/^(?:index\.(?:html|css|js)|folio\.webp|text-layer\.css|board\.css|diagram-worker\.js|fonts\/[\w-]+\/[\w.-]+\.woff2|pdf\.(?:worker|renderer)\.mjs|(?:lib|cmaps|standard_fonts|wasm|iccs)\/[\w.-]+)$/.test(
            name,
          ) ||
          name.includes('..')
        )
          return new Response('Forbidden', { status: 403 })
        try {
          const b = await readFile(join(__dirname, name))
          return new Response(new Uint8Array(b), {
            headers: {
              'Content-Type': mime[extname(name)] || 'application/octet-stream',
              'X-Content-Type-Options': 'nosniff',
            },
          })
        } catch {
          return new Response('Missing', { status: 404 })
        }
      })
      session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
      session.defaultSession.setPermissionCheckHandler(() => false)
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'file://*/*'] },
        (_r, cb) => cb({ cancel: true }),
      )
      library = new Library(root)
      notebooks = new NotebookVault(library, await detectVault(app.getPath('home'), testRoot || undefined))
      searches = new ShelfSearch(
        root,
        join(app.isPackaged ? process.resourcesPath : __dirname, 'search-worker.cjs'),
      )
      scans = new ScanService(
        library,
        localWorker(scanResources),
        (event) => receiver()?.send('scanProgress', event),
        bookTranslate(
          undefined,
          join(app.isPackaged ? process.resourcesPath : __dirname, 'edition-worker.cjs'),
        ),
        (fraction) => {
          if (win && !win.isDestroyed()) win.setProgressBar(fraction)
        },
      )
      runner = new AgentRunner(
        join(app.getPath('temp'), 'Marginalia-' + process.getuid?.() + '-reading'),
        undefined,
        { source: localBooks(library.sql) },
      )
      if (!library.settings().seeded) {
        for (const name of ['margin', 'city', 'tide'])
          await library.ingest(join(__dirname, 'samples', name + '.epub'), true)
        library.setting('seeded', true)
      }
      register()
      installMenu()
      booted = true
      await createWindow()
    })
    .catch((e) => {
      console.error(e)
      dialog.showErrorBox('页边未能启动', errText(e))
      app.quit()
    })
}
