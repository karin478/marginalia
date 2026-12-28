import { constants } from 'node:fs'
import { open, readFile, lstat, realpath, readdir, link, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, basename, dirname, resolve, isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { Book } from '../core/types'
import {
  newItem,
  type Journal,
  type JournalPatch,
  type JournalItem,
  type NoteLink,
  validItem,
  embed,
  itemLink,
  drawingLimit,
  itemTitle,
  pageEmbeds,
} from '../core/journal'
import { readMap } from '../core/mindmap'
import type { Library } from './library'

export type VaultConfig = {
  root: string
  books: string
  maps: string
  boards: string
  section: string
  template?: string
}
const defaults = {
  books: 'Marginalia/书籍',
  maps: 'Marginalia/思维导图',
  boards: 'Marginalia/Canvas',
  section: '边读边想',
}
export const fixtureVault = (dir: string): VaultConfig => ({ root: join(dir, 'Obsidian'), ...defaults })
const safeRelative = (s: unknown): s is string =>
  typeof s === 'string' &&
  !isAbsolute(s) &&
  s
    .split('/')
    .every(
      (p) =>
        !!p && !p.startsWith('.') && !/[\x00-\x1f\\]/.test(p) && !['私密', 'Diary', '_trash'].includes(p),
    )
const same = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC')
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const normalized = (s: string) => s.replace(/\r\n/g, '\n')
const missing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT'
class Blocked extends Error {}
const blocked = () => new Blocked('此文件无法安全关联，已保留本机笔记。')
async function json(path: string) {
  return JSON.parse(await readFile(path, 'utf8'))
}
async function checkedPath(c: VaultConfig, folder: string) {
  if (!safeRelative(folder)) throw blocked()
  const root = await realpath(c.root)
  const dest = join(root, folder)
  if (!same(await realpath(dest), dest) || !(await lstat(dest)).isDirectory()) throw blocked()
  return dest
}
// Use the same explicitly configured book folder and template as the local note panel.
// A test profile never resolves the installed personal vault.
export async function detectVault(home = homedir(), testDir?: string): Promise<VaultConfig | undefined> {
  try {
    if (testDir) {
      const cfg = fixtureVault(testDir)
      const parent = await realpath(testDir)
      if (!same(await realpath(cfg.root), join(parent, 'Obsidian'))) return
      await checkedPath(cfg, cfg.books)
      return cfg
    }
    const cfg = await json(join(home, '.config/daily-note-capture/config.json'))
    if (!safeRelative(cfg.books?.folder)) return
    let root = cfg.vault
    if (!root) {
      const settings = await json(join(home, 'Library/Application Support/obsidian/obsidian.json'))
      const known = Object.values(settings.vaults ?? {}) as { path: string }[]
      if (known.length !== 1) return
      root = known[0].path
    }
    if (typeof root !== 'string') return
    if (root.startsWith('~/')) root = join(home, root.slice(2))
    if (!isAbsolute(root)) return
    const template = cfg.books.template
    const result: VaultConfig = {
      root: await realpath(root),
      books: cfg.books.folder,
      section: cfg.books.section || defaults.section,
      boards: cfg.canvas_folder || defaults.boards,
      maps: cfg.mindmap_folder || defaults.maps,
      template: safeRelative(template) ? template.replace(/(?:\.md)?$/, '.md') : undefined,
    }
    await checkedPath(result, result.books)
    return result
  } catch {
    return
  }
}
export const bookName = (s: string) =>
  Array.from(
    s
      .normalize('NFC')
      .replace(/[《》“”‘’"'「」（）()\[\]【】]/g, '')
      .replace(/:/g, '：')
      .replace(/[\\/<>|?*#^{}\x60\x00-\x1f\x7f]|\.{2,}/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .trim(),
  )
    .slice(0, 65)
    .join('') || '未命名'
const key = (s: string) => bookName(s).normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const author = (s: string) =>
  s
    .split('/')[0]
    .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）|\s+/g, '')
    .replace(/[.•・]/g, '·')
    .toLowerCase()
const validLeaf = (name: string) =>
  !!name && name === basename(name) && !name.startsWith('.') && !/[\\\r\n\0]/.test(name)
const defaultTemplate =
  '---\ntype: book-moc\ntopic: 阅读\ncreated: {{date}}\nupdated: {{date}}\ntitle: {{title}}\nauthor: {{author}}\n---\n\n# {{title}}\n\n## {{section}}\n\n## 我的原子笔记\n\n## 阅读状态\n- 状态：在读\n'
function metadata(s: string) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(s)
  if ((!match || match.index) && /^\uFEFF?---[ \t]*\r?\n/.test(s)) throw blocked()
  const header = match && match.index === 0 ? match[0] : ''
  const fields = header ? match![1] : ''
  const privacy = fields.split(/\r?\n/).filter((line) => /^\s*["']?private["']?\s*:/i.test(line))
  if (
    privacy.length > 1 ||
    (privacy.length === 1 && !/^private:[ \t]*(?:false|no|0)[ \t]*$/i.test(privacy[0]))
  )
    throw blocked()
  if (/^\s*[<{!]|^\s*<<\s*:/m.test(fields)) throw blocked()
  const value = (k: string) => {
    const raw = fields.match(new RegExp('^' + k + ':[ \\t]*([^\\r\\n]*)', 'im'))?.[1].trim() ?? ''
    if (/^(?:null|~)$/i.test(raw)) return ''
    if (raw.startsWith('"')) {
      try {
        return String(JSON.parse(raw))
      } catch {}
    }
    return raw.replace(/^['"]|['"]$/g, '')
  }
  return { header, body: normalized(s.slice(header.length)), eol: s.includes('\r\n') ? '\r\n' : '\n', value }
}
function populate(template: string, c: VaultConfig, b: Book, legacy: string) {
  const { header, body } = metadata(template)
  const now = new Date()
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const title = bookName(b.title)
  const cleanAuthor = (b.author || '').replace(/[\x00-\x1f]/g, ' ').slice(0, 220)
  const render = (s: string, yaml: boolean) =>
    s.replace(/\{\{(title|author|section|date|cover|douban_id|douban_url)\}\}/g, (_, k: string) => {
      if (k === 'date') return today
      if (k === 'section') return c.section
      const value = k === 'title' ? title : k === 'author' ? cleanAuthor : ''
      return yaml ? (value ? JSON.stringify(value) : 'null') : value
    })
  const prefix = render(header, true),
    text = render(body, false)
  const heading = '## ' + c.section
  const pos = text.indexOf(heading)
  const at = pos < 0 ? text.length : pos + heading.length
  return {
    header: prefix,
    body: legacy ? text.slice(0, at) + '\n\n' + legacy + text.slice(at) : text,
    eol: '\n',
  }
}

async function safeRead(folder: string, name: string, limit = 16_400_000, headerOnly = false) {
  if (!validLeaf(name)) throw blocked()
  const path = join(folder, name)
  try {
    const st = await lstat(path)
    if (!st.isFile() || st.nlink !== 1 || st.size > limit) throw blocked()
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const current = await fd.stat()
      if (
        !current.isFile() ||
        current.ino !== st.ino ||
        current.dev !== st.dev ||
        current.nlink !== 1 ||
        current.size > limit
      )
        throw blocked()
      if (name.endsWith('.md')) {
        // Check the metadata before loading any Markdown body into the application.
        const prefix = Buffer.alloc(Math.min(32768, current.size))
        const { bytesRead } = await fd.read(prefix, 0, prefix.length, 0)
        const checked = metadata(prefix.toString('utf8', 0, bytesRead))
        if (headerOnly) return checked.header
      }
      const text = await fd.readFile('utf8')
      if (text.includes('\x00') || text.includes('\ufffd')) throw blocked()
      return text
    } finally {
      await fd.close()
    }
  } catch (e) {
    if (!missing(e)) throw e
  }
  // Do not create a duplicate of an iCloud placeholder that has not downloaded.
  if (
    await lstat(join(folder, '.' + name + '.icloud')).then(
      () => true,
      (e) => {
        if (!missing(e)) throw e
        return false
      },
    )
  )
    throw blocked()
}
// The reading panel accepts a renamed book file whose frontmatter still names this book.
// Search metadata only, never descend into subfolders, materialize placeholders or follow aliases.
async function findBookFiles(folder: string, b: Book) {
  const needle = key(b.title)
  const all = await readdir(folder, { withFileTypes: true })
  const candidates = all.filter((f) => validLeaf(f.name) && f.name.endsWith('.md'))
  const exact = candidates.map((f) => f.name).filter((name) => key(name.slice(0, -3)) === needle)
  if (exact.length) return exact
  const names: string[] = []
  const writer = author(b.author)
  for (const candidate of candidates) {
    if (!candidate.isFile()) continue
    const header = await safeRead(folder, candidate.name, 16_400_000, true).catch(() => undefined)
    if (!header) continue
    const { value } = metadata(header),
      name = value('title'),
      owner = author(value('author'))
    if (
      name &&
      key(name) === needle &&
      (!value('type') || value('type') === 'book-moc') &&
      (!owner || !writer || owner === writer)
    )
      names.push(candidate.name)
    if (names.length > 1) break
  }
  return names
}

// Rehydrate only explicit embeds created by this app in its dedicated drawing folders.
// Unrelated links or arbitrary paths in a book note must never confer access to other notes.
async function linkedPages(cfg: VaultConfig, raw: string, known: JournalItem[]) {
  const owned = new Set(known.map((p) => p.file)),
    ids = new Set(known.map((p) => p.id.slice(0, 12)))
  const found: JournalItem[] = []
  for (const ref of pageEmbeds(raw)) {
    if (found.length >= 200) break
    const match = /^(.+) · (.+) · ([a-f0-9]{8}[-a-f0-9][a-f0-9]{3})(\.excalidraw|\.md)?$/.exec(ref.file)
    if (!match || !validLeaf(ref.file) || ids.has(match[3])) continue
    const kind = match[4] === '.excalidraw' ? 'board' : 'map'
    const file = match[4] ? ref.file : ref.file + '.md'
    if (owned.has(file)) continue
    try {
      const dir = await checkedPath(cfg, kind === 'map' ? cfg.maps : cfg.boards)
      const content = await safeRead(dir, file, drawingLimit * 4)
      if (!content) continue
      const item: JournalItem = { kind, file, name: itemTitle(ref.label ?? match[2]), id: match[3], content }
      if (!validItem(item)) continue
      found.push(item)
      ids.add(item.id)
    } catch {
      /* Leave a missing, private or unsupported embed as written. */
    }
  }
  return found
}

async function atomic(folder: string, name: string, expected: string | undefined, next: string) {
  if (expected === next) return
  if (!validLeaf(name) || !same(await realpath(folder), folder)) throw blocked()
  const target = join(folder, name),
    pending = join(folder, '.yebian-' + randomUUID() + '.tmp')
  const fd = await open(pending, 'wx', 0o600)
  try {
    try {
      await fd.writeFile(next, 'utf8')
      await fd.sync()
    } finally {
      await fd.close()
    }
    if (
      !same(await realpath(folder), folder) ||
      (await safeRead(folder, name, drawingLimit * 4)) !== expected
    )
      throw new Error('文件已更新，请重新核对。')
    if (expected === undefined) await link(pending, target)
    else await rename(pending, target)
  } finally {
    await unlink(pending).catch(() => {})
  }
}

type Binding = {
  inherited?: string
  vault: string
  file: string
  manual?: boolean
  hash?: string
  pages: Record<string, string>
}
type Request = { choose?: string; merge?: string; create?: boolean }
const blank = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'yebian',
  elements: [],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
})
const pageContent = (p: JournalItem) => (p.kind === 'board' ? p.content || blank : p.content)
const mergeBodies = (remote: string, local: string) => {
  if (!local || remote === local || remote.includes(local)) return remote
  if (local.includes(remote)) return local
  let shared = 0
  while (shared < remote.length && remote[shared] === local[shared]) shared++
  const p = local.lastIndexOf('\n', shared - 1)
  const remainder = p > 0 ? local.slice(p + 1) : local
  return remote + '\n\n---\n\n## 页边本机稿\n\n' + (remainder.trim() ? remainder : local)
}

export class NotebookVault {
  private queue = Promise.resolve()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private generations = new Map<string, number>()
  // A renderer may still be displaying the old text when a background pull has just completed.
  private incoming = new Map<string, { version: number; body: number; pages: Map<string, number> }>()
  private jobs = 0
  constructor(
    private db: Library,
    readonly config?: VaultConfig,
  ) {
    db.sql.exec(
      'CREATE TABLE IF NOT EXISTS notebook_links(book TEXT PRIMARY KEY REFERENCES books(id),data TEXT NOT NULL);CREATE TABLE IF NOT EXISTS notebook_pending(book TEXT PRIMARY KEY REFERENCES books(id),authored INTEGER DEFAULT 0)',
    )
  }
  get pending() {
    return this.jobs > 0 || this.timers.size > 0
  }
  private binding(book: string) {
    const row = this.db.sql.prepare('SELECT data FROM notebook_links WHERE book=?').get(book)
    return row ? (JSON.parse(String(row.data)) as Binding) : undefined
  }
  private remember(book: string, b: Binding) {
    if (JSON.stringify(this.binding(book)) !== JSON.stringify(b))
      this.db.sql.prepare('INSERT OR REPLACE INTO notebook_links VALUES(?,?)').run(book, JSON.stringify(b))
  }
  private cancel(book: string) {
    clearTimeout(this.timers.get(book))
    this.timers.delete(book)
  }
  save(id: string, patch: JournalPatch, version?: number) {
    const book = this.db.original(id)
    const modified = this.db.saveJournal(id, patch)
    const newest = this.incoming.get(book)
    if (version != null && newest && version < newest.version) {
      const binding = this.binding(book)
      if (binding) {
        if (patch.body !== undefined && version < newest.body) binding.hash = 'unseen'
        if (patch.item && version < (newest.pages.get(patch.item.id) ?? 0))
          binding.pages[patch.item.id] = 'unseen'
        this.remember(book, binding)
      }
    }
    if (!this.config && !this.binding(book)) return modified
    this.db.sql
      .prepare(
        'INSERT INTO notebook_pending(book,authored) VALUES(?,?) ON CONFLICT(book) DO UPDATE SET authored=max(authored,excluded.authored)',
      )
      .run(book, Number(patch.body !== undefined))
    if (!this.config) return modified
    this.generations.set(book, (this.generations.get(book) ?? 0) + 1)
    this.cancel(book)
    this.timers.set(
      book,
      setTimeout(() => void this.open(book).catch(() => {}), 540),
    )
    return modified
  }
  async drain() {
    for (const id of [...this.timers.keys()]) await this.open(id)
    await this.queue
  }
  async pair(pdf: string, epub: string, joinEditions: boolean) {
    await this.drain()
    // Keep the independent EPUB's binding dormant while paired. No note or attachment is moved.
    const target = this.binding(pdf),
      source = this.binding(epub)
    return this.db.pair(pdf, epub, joinEditions, () => {
      if (joinEditions && !target?.hash && (source?.hash || source?.manual)) {
        this.remember(pdf, { ...source, inherited: epub })
      } else if (!joinEditions && target?.inherited === epub) {
        this.db.sql.prepare('DELETE FROM notebook_links WHERE book=?').run(pdf)
      }
    })
  }
  async folder() {
    if (!this.config) throw Error('未配置 Obsidian 读书笔记目录。')
    return checkedPath(this.config, this.config.books)
  }
  async bind(id: string, path: string) {
    const folder = await this.folder()
    const file = basename(path)
    if (!same(await realpath(resolve(dirname(path))), folder) || !validLeaf(file) || !file.endsWith('.md'))
      throw Error('请在读书笔记目录中选择 Markdown 文件。')
    const raw = await safeRead(folder, file)
    if (raw === undefined) throw Error('未找到笔记。')
    const type = metadata(raw).value('type')
    if (type && type !== 'book-moc') throw Error('请选择书籍笔记。')
    return this.request(id, { choose: file })
  }
  async uri(id: string) {
    const j = await this.open(id)
    if (j.link?.state !== 'linked' || !j.link.path || !this.config) throw Error('请先完成笔记同步。')
    return (
      'obsidian://open?vault=' +
      encodeURIComponent(basename(this.config.root)) +
      '&file=' +
      encodeURIComponent(j.link.path)
    )
  }
  reconcile(id: string, version: string) {
    return this.request(id, { merge: version })
  }
  create(id: string) {
    return this.request(id, { create: true })
  }
  open(id: string) {
    return this.request(id, {})
  }
  private request(id: string, options: Request) {
    const book = this.db.original(id)
    this.cancel(book)
    this.jobs++
    const result = this.queue
      .then(async () => {
        if (!this.config) {
          const local = this.db.journal(book),
            prior = this.binding(book)
          if (!prior) return local
          return {
            ...local,
            link: { state: 'offline', message: '未连接到 Obsidian，改动会保存在本机。' } as NoteLink,
          }
        }
        try {
          return await this.sync(book, this.config, options)
        } catch (err) {
          const denied = err instanceof Blocked
          return {
            ...this.db.journal(book),
            link: {
              state: denied ? 'blocked' : 'offline',
              message: denied ? err.message : 'Obsidian 暂未同步，改动已保存在本机。',
            } as NoteLink,
          }
        }
      })
      .then((j) => {
        if (j.link) j.link.version = this.incoming.get(book)?.version ?? 0
        return j
      })
      .finally(() => {
        this.jobs--
      })
    this.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }
  private async sync(id: string, cfg: VaultConfig, options: Request): Promise<Journal> {
    const generation = this.generations.get(id)
    const current = () => generation === this.generations.get(id)
    const dirty = this.db.sql.prepare('SELECT authored FROM notebook_pending WHERE book=?').get(id)
    const local = this.db.journal(id)
    const b = this.db.get(id)
    const folder = await checkedPath(cfg, cfg.books)
    const vault = digest(folder)
    const stored = this.binding(id)
    if (stored && stored.vault !== vault && !options.choose) throw blocked()
    let file = options.choose ?? stored?.file
    if (!file) {
      const names = await findBookFiles(folder, b)
      if (names.length > 1)
        return { ...local, link: { state: 'blocked', message: '有多份同名笔记，请手动关联。' } }
      file = names[0] ?? bookName(b.title) + '.md'
    }
    const binding: Binding =
      stored && !options.choose ? stored : { vault, file, manual: !!options.choose, pages: {} }
    if (!validLeaf(file) || !file.endsWith('.md')) throw blocked()
    const path = cfg.books + '/' + file
    const status = (state: NoteLink['state'], message?: string, extra: Partial<NoteLink> = {}): Journal => ({
      ...this.db.journal(id),
      link: { state, path, message, ...extra },
    })
    const claimed = this.db.sql
      .prepare(
        "SELECT book FROM notebook_links WHERE book<>? AND json_extract(data,'$.vault')=? AND json_extract(data,'$.file')=?",
      )
      .all(id, vault, file)
      .some((row) => this.db.original(String(row.book)) !== id)
    if (claimed) return status('blocked', '这份笔记已关联另一本书，请先核对阅读版本。')
    const raw = await safeRead(folder, file)
    let meta: Pick<ReturnType<typeof metadata>, 'header' | 'body' | 'eol'>
    if (raw === undefined) {
      if (binding.hash || binding.manual)
        return status('missing', '找不到原笔记，已保留本机内容。若移动过文件，请重新关联。')
      let template = defaultTemplate
      if (cfg.template) {
        const dir = dirname(cfg.template)
        const templateFolder = dir === '.' ? await realpath(cfg.root) : await checkedPath(cfg, dir)
        template = (await safeRead(templateFolder, basename(cfg.template))) ?? defaultTemplate
      }
      meta = populate(template, cfg, b, local.body)
      if (!dirty && !options.create) {
        this.remember(id, binding)
        return {
          ...local,
          body: meta.body,
          link: { state: 'ready', path, message: '首次保存时写入读书笔记' },
        }
      }
    } else {
      const parsed = metadata(raw)
      if (parsed.value('type') && parsed.value('type') !== 'book-moc') throw blocked()
      const attributed = author(parsed.value('author')),
        writer = author(b.author)
      if (
        !binding.manual &&
        !binding.hash &&
        ((parsed.value('title') && key(parsed.value('title')) !== key(b.title)) ||
          (attributed && writer && writer !== attributed))
      )
        return status('blocked', '同名笔记的作者或书名不同，请手动关联。')
      meta = parsed
    }
    if (!current()) return status('pending')
    const remote = digest(meta.body),
      here = digest(local.body)
    let body = local.body,
      bodyConflict = false
    const collisions: { item: JournalItem; revision: string }[] = []
    if (raw === undefined) {
      // A legacy, unlinked note can be attached explicitly, or on its first edit.
      if (!dirty?.authored) body = meta.body
    } else if (remote !== here) {
      const onlyRemote = binding.hash ? here === binding.hash : !local.body
      if (onlyRemote) body = meta.body
      else if (!binding.hash || remote !== binding.hash) {
        bodyConflict = true
      }
    }
    if (body.length > 4_000_000) throw blocked()
    const updates: JournalItem[] =
      raw === undefined ? [] : await linkedPages(cfg, meta.body, local.items ?? [])
    for (const item of updates) binding.pages[item.id] = digest(pageContent(item))
    const files: { folder: string; item: JournalItem; existing?: string; next: string }[] = []
    for (const item of local.items ?? []) {
      if (!validItem(item)) throw blocked()
      const dir = await checkedPath(cfg, item.kind === 'map' ? cfg.maps : cfg.boards)
      const existing = await safeRead(dir, item.file, drawingLimit * 4)
      const seen = binding.pages[item.id]
      let next = pageContent(item)
      if (existing === undefined && seen)
        return status('missing', '未找到附件「' + item.name + '」，请在 Obsidian 核对文件位置。')
      if (existing !== undefined && existing !== next) {
        const incoming = digest(existing),
          cached = digest(next)
        if (seen === cached) {
          const changed = { ...item, content: existing }
          if (!validItem(changed)) throw blocked()
          if (changed.kind === 'map') readMap(changed.content)
          updates.push(changed)
          next = existing
        } else if (seen !== incoming) {
          const revision = digest([item.id, here, remote, incoming, cached].join(':'))
          const theirs = { ...item, content: existing }
          if (!validItem(theirs)) throw blocked()
          collisions.push({ item, revision })
          updates.push(theirs)
          next = existing
        }
      }
      files.push({ folder: dir, item, existing, next })
      if (item.id === id.slice(0, 32) && !seen && !body.includes(itemLink(item)))
        body += '\n\n' + embed(item) + '\n'
    }
    if (!current()) return status('pending')
    if (collisions.length || bodyConflict) {
      const revision = digest(
        [path, here, remote, String(bodyConflict), ...collisions.map((c) => c.revision)].join('\0'),
      )
      if (options.merge !== revision) {
        this.remember(id, binding)
        const attachments = collisions.map((c) => c.item.name)
        const message = collisions.length
          ? (bodyConflict ? '正文和' : '') + collisions.length + ' 个附件有不同的修改，已保留两份。'
          : '两边都有改动，已保留两份。'
        return status('conflict', message, {
          external: bodyConflict ? meta.body : undefined,
          revision,
          attachment: collisions[0]?.item.id,
          attachments,
        })
      }
      if (bodyConflict) body = mergeBodies(meta.body, body)
      for (const { item } of collisions) {
        const ours = { ...newItem(item.kind, b.title, '本机稿 ' + item.name), content: item.content }
        if (!validItem(ours)) throw blocked()
        updates.push(ours)
        files.push({
          folder: await checkedPath(cfg, item.kind === 'map' ? cfg.maps : cfg.boards),
          item: ours,
          next: pageContent(ours),
        })
        body += '\n\n' + embed(ours) + '\n'
      }
    }
    if (body.length > 4_000_000) throw blocked()
    if (!current()) return status('pending')
    for (const f of files) {
      if (f.existing !== f.next) await atomic(f.folder, f.item.file, f.existing, f.next)
      binding.pages[f.item.id] = digest(f.next)
    }
    const next = raw !== undefined && body === meta.body ? raw : meta.header + body.replace(/\n/g, meta.eol)
    if (next !== raw) await atomic(folder, file, raw, next)
    else if ((await safeRead(folder, file)) !== raw) return status('pending')
    if (body !== local.body || updates.length) {
      // Do not acknowledge incoming data in the sync baseline until the local copy has it.
      if (!current()) return status('pending')
      const revision = this.incoming.get(id) ?? { version: 0, body: 0, pages: new Map<string, number>() }
      revision.version++
      if (body !== local.body) {
        this.db.saveJournal(id, { body })
        revision.body = revision.version
      }
      for (const item of updates) {
        this.db.saveJournal(id, { item })
        revision.pages.set(item.id, revision.version)
      }
      this.incoming.set(id, revision)
    }
    binding.hash = digest(body)
    this.remember(id, binding)
    if (current()) {
      this.db.sql.prepare('DELETE FROM notebook_pending WHERE book=?').run(id)
      return status('linked')
    }
    return status('pending')
  }
}

// A deliberate, create-only handoff. No file names, directories or commands
// supplied in model output are ever interpreted as destinations.
export async function saveLearningNote(cfg: VaultConfig | undefined, title: string, markdown: string) {
  if (!cfg) throw Error('未连接 Obsidian。可先导出 Markdown。')
  if (
    typeof title !== 'string' ||
    typeof markdown !== 'string' ||
    markdown.length > 16000000 ||
    !/^---\ntype: session\ntopic: 学习记录\ncreated: \d{4}-\d\d-\d\d\n/.test(markdown)
  )
    throw Error('记录格式或长度无效。')
  const folder = await checkedPath(cfg, 'Marginalia/学习记录').catch(() => {
    throw Error('未找到笔记库里的 Marginalia/学习记录 文件夹。可先导出 Markdown。')
  })
  const date = markdown.split('\n')[3].slice('created: '.length)
  const file = date + ' ' + bookName(title) + ' · 页边 ' + randomUUID().slice(0, 8) + '.md'
  await atomic(folder, file, undefined, markdown)
  return file
}
