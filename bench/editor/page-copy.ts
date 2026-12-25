import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

export type PageFolders = { sdk: string, editor: string, out: string, stamp: string }

// The real index.html and the sheet it links as the build would copy them beside the page (the SDK's, V2), then the stamp
// the bundle imports: a hash of what the page is made of, so a touch that changes neither, or a second server started in
// this worktree, writes the same stamp and reloads no page that a run is reading. One save fires several file system events
// on Windows, so the copies run one after another and each is compared with the hash the last one wrote, kept here and not
// read back from the file: the newest content is always the last to be written
export function pageCopier({ sdk, editor, out, stamp }: PageFolders): () => Promise<void> {
  let last: string | null = null
  let queue: Promise<void> = Promise.resolve()
  const copy = async () => {
    await copyFile(path.join(sdk, 'hetu.css'), path.join(out, 'hetu.css'))
    await copyFile(path.join(editor, 'index.html'), path.join(out, 'editor.html'))
    const made = createHash('sha256').update(await readFile(path.join(out, 'editor.html'))).update(await readFile(path.join(out, 'hetu.css'))).digest('hex')
    const text = `;(globalThis as { benchPageHash?: string }).benchPageHash = '${made}'\n`
    last ??= await readFile(stamp, 'utf8').catch(() => '')
    if (last === text) return
    await writeFile(stamp, text)
    last = text
  }
  return () => {
    const run = queue.then(copy)
    queue = run.catch(() => {})
    return run
  }
}
