import { uid } from './types'

// Folders live beside the canvases, not inside them. Filing a canvas never
// counts as editing it and cannot conflict with an answer still being saved.
export type Folder = { id: string; name: string; parent?: string; fold?: boolean }
export type LearningTree = { folders: Folder[]; places: Record<string, string> }
export type TreeRow<S> =
  | { folder: Folder; count: number; depth: number; space?: undefined }
  | { space: S; depth: number; folder?: undefined }

const nameLimit = 80
const clean = (name: string) => Array.from(name.replace(/\s+/g, ' ').trim()).slice(0, nameLimit).join('')
const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id)
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const emptyTree = (): LearningTree => ({ folders: [], places: {} })

function within(folders: Folder[], id: string, ancestor: string) {
  const index = new Map(folders.map((f) => [f.id, f]))
  const seen = new Set<string>()
  for (let at: string | undefined = id; at && !seen.has(at); at = index.get(at)?.parent) {
    if (at === ancestor) return true
    seen.add(at)
  }
  return false
}
// Saved data can be damaged or come from another version. Whatever cannot be
// placed returns to the top level, so no canvas is ever lost from the list.
export function readTree(raw: unknown): LearningTree {
  if (!object(raw)) return emptyTree()
  const folders: Folder[] = []
  for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
    if (!object(f) || typeof f.id !== 'string' || !f.id || typeof f.name !== 'string') continue
    const name = clean(f.name)
    if (!name || folders.some((x) => x.id === f.id)) continue
    folders.push({
      id: f.id,
      name,
      ...(typeof f.parent === 'string' ? { parent: f.parent } : {}),
      ...(f.fold === true ? { fold: true } : {}),
    })
  }
  const ids = new Set(folders.map((f) => f.id))
  for (const f of folders)
    if (f.parent && (!ids.has(f.parent) || within(folders, f.parent, f.id))) delete f.parent
  const places = Object.fromEntries(
    Object.entries(object(raw.places) ? raw.places : {}).filter(
      (e): e is [string, string] => typeof e[1] === 'string' && ids.has(e[1]),
    ),
  )
  return { folders, places }
}
export function treeRows<S extends { id: string }>(tree: LearningTree, spaces: S[]): TreeRow<S>[] {
  const inside = (id?: string) => spaces.filter((s) => tree.places[s.id] === id)
  const children = (id?: string) => tree.folders.filter((f) => f.parent === id).sort(byName)
  const count = (id: string): number =>
    inside(id).length + children(id).reduce((sum, f) => sum + count(f.id), 0)
  const list = (id: string | undefined, depth: number): TreeRow<S>[] => [
    ...children(id).flatMap((folder) => [
      { folder, count: count(folder.id), depth },
      ...(folder.fold ? [] : list(folder.id, depth + 1)),
    ]),
    ...inside(id).map((space) => ({ space, depth })),
  ]
  return list(undefined, 0)
}
export function folderChoices(tree: LearningTree, moving?: string) {
  const open = { ...tree, folders: tree.folders.map((f) => ({ ...f, fold: false })) }
  return treeRows(open, []).flatMap((r) =>
    r.folder && !(moving && within(tree.folders, r.folder.id, moving))
      ? [{ folder: tree.folders.find((f) => f.id === r.folder.id)!, depth: r.depth }]
      : [],
  )
}
export function addFolder(tree: LearningTree, name: string, parent?: string) {
  const title = clean(name)
  if (!title) throw Error('请填写文件夹名称。')
  const id = uid()
  const known = parent && tree.folders.some((f) => f.id === parent)
  const folder: Folder = { id, name: title, ...(known ? { parent } : {}) }
  return { tree: { ...tree, folders: [...tree.folders, folder] }, id }
}
export function patchFolder(tree: LearningTree, id: string, patch: { name?: string; fold?: boolean }) {
  const name = patch.name === undefined ? undefined : clean(patch.name)
  if (name === '') return tree
  return {
    ...tree,
    folders: tree.folders.map((f) =>
      f.id === id
        ? { ...f, ...(name ? { name } : {}), ...(patch.fold === undefined ? {} : { fold: patch.fold }) }
        : f,
    ),
  }
}
export function moveFolder(tree: LearningTree, id: string, parent?: string): LearningTree {
  if (parent && (!tree.folders.some((f) => f.id === parent) || within(tree.folders, parent, id))) return tree
  return {
    ...tree,
    folders: tree.folders.map((f) => {
      if (f.id !== id) return f
      const { parent: _, ...rest } = f
      return parent ? { ...rest, parent } : rest
    }),
  }
}
export function placeSpace(tree: LearningTree, space: string, folder?: string): LearningTree {
  if (folder && !tree.folders.some((f) => f.id === folder)) return tree
  const { [space]: _, ...places } = tree.places
  return { ...tree, places: folder ? { ...places, [space]: folder } : places }
}
export function removeFolder(tree: LearningTree, id: string): LearningTree {
  const gone = tree.folders.find((f) => f.id === id)
  if (!gone) return tree
  let next = tree
  for (const f of tree.folders) if (f.parent === id) next = moveFolder(next, f.id, gone.parent)
  for (const [space, folder] of Object.entries(tree.places))
    if (folder === id) next = placeSpace(next, space, gone.parent)
  return { ...next, folders: next.folders.filter((f) => f.id !== id) }
}
export function mergeTree(local: LearningTree, incoming: LearningTree): LearningTree {
  const known = new Set(local.folders.map((f) => f.id))
  return readTree({
    folders: [...local.folders, ...incoming.folders.filter((f) => !known.has(f.id))],
    places: { ...incoming.places, ...local.places },
  })
}
