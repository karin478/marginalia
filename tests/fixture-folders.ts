import { mkdtempDisposableSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// Only dispose folders created by this worker. Another process can run the same
// suite without either test runner enumerating or touching its neighbour.
export class FixtureFolders {
  private owned: Array<() => void> = []
  make(prefix: string) {
    if (!/^[a-z][a-z0-9-]*-$/.test(prefix)) throw Error('Invalid fixture name')
    const fixture = mkdtempDisposableSync(join(tmpdir(), prefix))
    const original = lstatSync(fixture.path, { bigint: true })
    this.owned.push(() => {
      const now = lstatSync(fixture.path, { bigint: true, throwIfNoEntry: false })
      if (
        now?.isDirectory() &&
        now.dev === original.dev &&
        now.ino === original.ino &&
        now.birthtimeNs === original.birthtimeNs
      )
        fixture.remove()
    })
    return fixture.path
  }
  clean() {
    for (const remove of this.owned.splice(0)) remove()
  }
}
