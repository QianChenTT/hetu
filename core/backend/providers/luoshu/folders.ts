import { mkdir, realpath } from 'node:fs/promises'

// Makes the folders given, each inside the one before it, and looks at each once made. Ends at the first that doesn't
// resolve to itself, so nothing is made past it. True when that one was there already, a folder another write made under
// another case or a link, so nothing of this call's was made through it. False when every folder resolved to itself and
// when the one that didn't was made by this call
export async function stoppedAtExisting(missing: string[]): Promise<boolean> {
  for (const dir of missing) {
    let there = false
    await mkdir(dir).catch(err => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      there = true
    })
    if ((await realpath(dir).catch(() => null)) !== dir) return there
  }
  return false
}
