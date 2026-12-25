// Where a tier 0 run's build and plugins came from, read from what made them rather than from the tree at test time
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { unpackZip } from '../../backend/plugins-manager/unpack.ts'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 256 * 2 ** 20 })
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

const names = (dir: string, ...args: string[]) => git(dir, 'ls-files', '-z', ...args).split('\0').filter(name => name !== '')
// The one folder the pack reads nothing from: lint:boundaries refuses an import of it by what ships and what packs it
const TESTS = 'core/test/'

// A tree's commit, whether it differs from it and a hash of what a pack reads: the name and bytes of every file there
// that git tracks or would track, all but the tests, and npm's record of the packages installed, not their own bytes.
// The plugins pin counts, its CI file being one of them
export type TreeState = { commit: string, dirty: boolean, inputs: string }
export function treeState(dir: string): TreeState {
  const hash = createHash('sha256')
  const read = new Set([...names(dir, '--cached', '--others', '--exclude-standard'), 'node_modules/.package-lock.json'])
  for (const name of [...read].filter(each => !each.startsWith(TESTS)).sort()) {
    const file = path.join(dir, name)
    // A file removed counts by its name being gone, committed or not
    if (existsSync(file)) hash.update(`${name}\0${sha256(readFileSync(file))}\0`)
  }
  return { commit: git(dir, 'rev-parse', 'HEAD').trim(), dirty: git(dir, 'status', '--porcelain') !== '', inputs: hash.digest('hex') }
}

export type BuildStamp = TreeState & { locked: boolean, packedAt: string }
const STAMP = 'tier0-build.json'

// Written beside the packed folders right after packing, from the tree the pack read
export async function stampBuild(out: string, repo: string, locked = false): Promise<BuildStamp> {
  const stamp = { ...treeState(repo), locked, packedAt: new Date().toISOString() }
  await writeFile(path.join(out, STAMP), `${JSON.stringify(stamp, null, 2)}\n`)
  return stamp
}

export async function readBuildStamp(out: string): Promise<BuildStamp> {
  const text = await readFile(path.join(out, STAMP), 'utf8').catch(() => null)
  if (text === null) throw new Error(`${out} has no ${STAMP}, so what it was packed from is unknown: pack it with npm run tier0`)
  return JSON.parse(text) as BuildStamp
}

// A packed build is reused only while everything it was packed from is the same, so an edit or a commit of tests alone
// keeps it
export function checkReuse(stamp: BuildStamp, now: TreeState): void {
  if (stamp.inputs !== now.inputs) throw new Error(`the tree changed since it was packed (from ${packedFrom(stamp)}): run npm run tier0 without --reuse`)
}

const packedFrom = ({ commit, dirty }: BuildStamp) => `${commit.slice(0, 7)}${dirty ? ' with changes' : ''}`

// Which build a run drives, said at its start
export const buildLine = (stamp: BuildStamp, reused: boolean) => `tier 0 drives the build packed from ${packedFrom(stamp)} at ${stamp.packedAt}, its inputs ${stamp.inputs.slice(0, 12)}${reused ? ', reused' : ''}`

// The folder electron-builder packed into, found as packageHetu finds it
export function drivenOutDir(out: string): string {
  const found = readdirSync(out).find(name => /-unpacked$|^mac/.test(name))
  if (found === undefined) throw new Error(`nothing packed in ${out}: run npm run tier0`)
  return path.join(out, found)
}

// The zip carries no commit of its own. It is tied to the checkout by three facts: its hash is the one pack wrote in
// SHA256SUMS beside it, every file in it is the checkout's built file of that name, and it is newer than every file
// the checkout tracks. A zip unlike its own sums is refused, the other two are recorded, consistent when all hold and
// the checkout is clean
export async function pluginsProvenance(dir: string, zip: string) {
  if ((await lstat(dir)).isSymbolicLink()) throw new Error(`${dir} is a link, and a plugin build through a link writes its source path into the zip: use a real checkout`)
  const bytes = await readFile(zip)
  const hash = sha256(bytes)
  const listed = await readFile(path.join(path.dirname(zip), 'SHA256SUMS'), 'utf8').catch(() => null)
  const line = listed?.split('\n').find(entry => entry.endsWith(`  ${path.basename(zip)}`))
  const sums = line === undefined ? 'missing' as const : 'matches' as const
  if (line !== undefined && !line.startsWith(`${hash}  `)) throw new Error(`${zip} is not the zip its SHA256SUMS names, so it was changed after it was packed`)

  const unpacked = await mkdtemp(path.join(os.tmpdir(), 'hetu-tier0-zip-'))
  let builtFiles: 'match' | 'differ' = 'match'
  try {
    const staged = await unpackZip(bytes, unpacked)
    if (staged.problem !== null) throw new Error(`${zip} didn't unpack: ${staged.problem}`)
    for (const name of await filesUnder(unpacked)) {
      const built = await readFile(path.join(dir, name)).catch(() => null)
      if (built === null || !built.equals(await readFile(path.join(unpacked, name)))) builtFiles = 'differ'
    }
  } finally {
    await rm(unpacked, { recursive: true, force: true })
  }
  const zipTime = (await stat(zip)).mtimeMs
  let newerThanTree = true
  for (const name of names(dir)) {
    const found = await stat(path.join(dir, name)).catch(() => null)
    if (found !== null && found.mtimeMs > zipTime) newerThanTree = false
  }
  const dirty = git(dir, 'status', '--porcelain') !== ''
  return {
    commit: git(dir, 'rev-parse', 'HEAD').trim(), dirty, zip, sha256: hash, sums, builtFiles, newerThanTree,
    consistent: sums === 'matches' && builtFiles === 'match' && newerThanTree && !dirty,
  }
}
export type PluginsProvenance = Awaited<ReturnType<typeof pluginsProvenance>>

export async function filesUnder(dir: string, under = ''): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(path.join(dir, under), { withFileTypes: true })) {
    const name = under === '' ? entry.name : `${under}/${entry.name}`
    if (entry.isDirectory()) found.push(...await filesUnder(dir, name))
    else found.push(name)
  }
  return found.sort()
}

export const sha256Of = async (file: string) => sha256(await readFile(file))
