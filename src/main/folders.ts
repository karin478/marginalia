import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
export async function scanFolder(root: string, max = 1000) {
  const folders = [root]
  const paths: string[] = []
  let size = 0
  for (let index = 0; index < folders.length; index++) {
    const folder = folders[index]
    const current = await lstat(folder)
    if (!current.isDirectory() || current.isSymbolicLink()) continue
    for await (const entry of await opendir(folder)) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const path = join(folder, entry.name)
      if (
        entry.isDirectory() &&
        !/\.(app|bundle|framework|photoslibrary|pages|numbers|rtfd|key|epub|git)$/i.test(entry.name)
      ) {
        folders.push(path)
        if (folders.length > 5000) throw Error('子文件夹过多，请选择更小的书籍目录。')
      }
      if (!entry.isFile() || !/[.](epub|pdf|mobi|azw3|awz3)$/i.test(entry.name)) continue
      const f = await lstat(path)
      if (!f.isFile() || !f.size || f.isSymbolicLink()) continue
      paths.push(path)
      size += f.size
      if (paths.length > max) throw Error('书籍超过 ' + max + ' 本，请分几次选择更小的文件夹。')
    }
  }
  return { paths: paths.sort(), size }
}
