import { mkdir, realpath } from 'node:fs/promises'

// Makes the folders given, each inside the one before it, and looks at each once made. Ends at the first that doesn't
// resolve to itself, so nothing is made past it. Whether that one was there already, made by another write under another
// spelling since this one looked, so nothing of this call's was made through it. False when every folder was made
export async function stoppedAtAnothers(missing: string[]): Promise<boolean> {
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
