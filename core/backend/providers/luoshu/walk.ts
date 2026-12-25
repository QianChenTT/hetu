import { readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Opening } from '../../../api/policy-jobs.ts'
import { isDotName } from '../../../api/scope.ts'

// Windows and macOS compare names without case, so hetu's own folders are found in any spelling there
export const fold = process.platform === 'win32' || process.platform === 'darwin' ? (name: string) => name.toLowerCase() : (name: string) => name
export const within = (folder: string, target: string) => {
  const [inside, outer] = [fold(target), fold(folder)]
  return inside === outer || inside.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep)
}

// A temp file as a write names it, which a crash can leave: the note's name, then six random bytes
const LEFT = /^\..+\.[0-9a-f]{12}\.hetu-tmp$/

// The most pages createPages keeps. Past it the oldest goes, so a caller that lists under many names fills nothing
const PAGES = 1024

// The folder each next of a listing came from, by who asked for what. A caller pages on by sending the last name it
// got, a plain name that would go on in any folder. No secret hangs on it, since each name is judged where it is listed
export function createPages(): { gave(asked: string, folder: string): void, from(asked: string): string | undefined } {
  const pages = new Map<string, string>()
  return {
    gave(asked, folder) {
      pages.delete(asked)
      pages.set(asked, folder)
      if (pages.size > PAGES) pages.delete(pages.keys().next().value!)
    },
    from: asked => pages.get(asked),
  }
}

// Every file under start, relative to root, past dot files and dot folders at any depth (.git and the temp files a
// write makes among them), links, junctions and hetu's own folders. The dot check is the walk's own, since canList
// lets every name through with the gate off by the human. readdir's entries name a link or junction as a link and
// never as a folder, so the walk can't follow one even without the check. The temp files a write names that the walk
// passes by go into left when it is given
export async function filesUnder(root: string, start: string, opened: Opening, left?: string[]): Promise<string[]> {
  // Resolved as the walk is, so a link or another spelling of a folder still matches
  const skip = await Promise.all([opened.dataDir, opened.installDir].map(folder => realpath(folder).catch(() => folder)))
  const found: string[] = []
  async function walk(dir: string): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return
      throw err
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (isDotName(entry.name)) {
        if (entry.isFile() && LEFT.test(entry.name)) left?.push(full)
        continue
      }
      if (entry.isDirectory()) {
        if (skip.some(folder => within(folder, full))) continue
        await walk(full)
      } else if (entry.isFile()) {
        found.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
  }
  await walk(start)
  return found
}

// Every file under start in name order, as filesUnder finds them
export async function list(
  root: string, start: string, opened: Opening, after: string | undefined, canList: (path: string) => boolean, pageSize: number,
): Promise<{ paths: string[], next: string | null }> {
  const found = await filesUnder(root, start, opened)
  found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  // Only names the caller may list, so the page and next say nothing of the others. One more than a page tells
  // whether another page follows
  const kept: string[] = []
  for (const name of found) {
    if (after !== undefined && name <= after) continue
    if (!canList(name)) continue
    kept.push(name)
    if (kept.length > pageSize) break
  }
  const paths = kept.slice(0, pageSize)
  return { paths, next: kept.length > pageSize ? paths.at(-1)! : null }
}
