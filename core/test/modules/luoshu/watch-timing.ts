import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pollUntil } from '../../poll-until.ts'
import { SETTLED } from '../../waits.ts'

// What the luoshu watcher tests share: the settle time they give the luoshu and the wait for its watch

// The settle time the luoshu is given in these tests: a change is published once its file has been still this long. A
// fact of the code under test with no event of its own, so the waits after a change are whole multiples of it
export const SETTLE_MS = 100

const STARTED = 'watch-started.md'

// Waits until the luoshu tells an outside save. A save made before its watch began, or while it still walks the folder
// for what is there, may never be told, and on a loaded machine that takes longer than any fixed wait. So a note of its
// own is saved again, longer each time, until one is told. Its tellings are taken out of heard and any other stays
export async function watchStarted(folder: string, heard: string[][]): Promise<void> {
  const told = () => heard.some(([, at]) => at === STARTED)
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  let text = ''
  await pollUntil(async () => {
    if (told()) return true
    await writeFile(path.join(folder, STARTED), text += 'x')
    await wait(3 * SETTLE_MS)
    return told()
  }, { timeout: SETTLED, interval: 2, what: 'the watch telling an outside save' })
  // The last save can still be on its way when an earlier one is told
  await wait(3 * SETTLE_MS)
  heard.splice(0, heard.length, ...heard.filter(([, at]) => at !== STARTED))
}
