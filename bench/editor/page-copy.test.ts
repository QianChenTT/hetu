import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { pollUntil } from '../../core/test/poll-until.ts'
import { tempDir } from '../../core/test/temp-dir.ts'
import { SETTLED } from '../../core/test/waits.ts'
import { pageCopier } from './page-copy.ts'

// One save fires several file system events on Windows, so the copy runs again before the last one is done. The stamp
// must end as the hash of what the page is made of now, never of an older read that finished last
// A write while a copy has the file open is refused on Windows, as it is for an editor saving then: tried again, by the
// clock, as Windows can hold a file longer than any count of turns takes
async function save(file: string, text: string): Promise<void> {
  const held = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EBUSY' && error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    return false
  }
  await pollUntil(() => writeFile(file, text).then(() => true, held), { timeout: SETTLED, interval: 1, what: 'the file to be free' })
}

describe('the bench copying its page', () => {
  it('ends with the stamp of the newest content when copies overlap', async () => {
    const root = await tempDir('page-copy-', { retry: true })
    const folders = { sdk: path.join(root, 'sdk'), editor: path.join(root, 'editor'), out: path.join(root, 'out'), stamp: path.join(root, 'stamp.ts') }
    for (const folder of [folders.sdk, folders.editor, folders.out]) await mkdir(folder)
    const copy = pageCopier(folders)
    await writeFile(path.join(folders.sdk, 'hetu.css'), 'a {}')
    await writeFile(path.join(folders.editor, 'index.html'), 'first')
    await copy()
    const wrong: number[] = []
    // With the queue taken out of page-copy.ts a run of 200 rounds ends several of them wrong
    for (let round = 0; round < 200; round++) {
      // Each save is followed by an event and a second event before the first copy is done
      const pending: Promise<void>[] = []
      for (let n = 0; n < 5; n++) {
        await save(path.join(folders.editor, 'index.html'), `round ${round} save ${n}`)
        pending.push(copy().catch(() => {}))
        if (n < 4) await new Promise(resolve => setImmediate(resolve))
      }
      await Promise.all(pending)
      const now = createHash('sha256').update(await readFile(path.join(folders.editor, 'index.html'))).update('a {}').digest('hex')
      if (!(await readFile(folders.stamp, 'utf8')).includes(now)) wrong.push(round)
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it('writes the same stamp for a touch that changes nothing', async () => {
    const root = await tempDir('page-copy-', { retry: true })
    const folders = { sdk: path.join(root, 'sdk'), editor: path.join(root, 'editor'), out: path.join(root, 'out'), stamp: path.join(root, 'stamp.ts') }
    for (const folder of [folders.sdk, folders.editor, folders.out]) await mkdir(folder)
    await writeFile(path.join(folders.sdk, 'hetu.css'), 'a {}')
    await writeFile(path.join(folders.editor, 'index.html'), 'page')
    const copy = pageCopier(folders)
    await copy()
    const first = await readFile(folders.stamp, 'utf8')
    await copy()
    expect(await readFile(folders.stamp, 'utf8')).toBe(first)
    await writeFile(path.join(folders.editor, 'index.html'), 'changed')
    await copy()
    expect(await readFile(folders.stamp, 'utf8')).not.toBe(first)
  })
})
