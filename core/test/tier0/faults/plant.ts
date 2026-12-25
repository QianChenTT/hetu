// The replay's throwaway copies and the plants in them. A copy has a git repository of its own with no remote, which
// reads the objects of the checkout it was made from and writes none there, so nothing planted or committed in it can
// reach a branch of that checkout, and a run cut off leaves nothing in it
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { patchFile, type Plant } from './faults.ts'

export class Refusal extends Error {}

// A git call that names its folder must act there, whatever the caller's environment points git at
function ownEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete env[name]
  return env
}

export const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: ownEnv(), maxBuffer: 256 * 2 ** 20, stdio: ['ignore', 'pipe', 'pipe'] })

// node_modules cloned in place of installed, as copy-on-write on APFS, so a copy costs seconds
export function cloneTree(from: string, to: string): void {
  if (process.platform === 'darwin') execFileSync('cp', ['-cR', from, to])
  else execFileSync('cp', ['-R', from, to])
}

function bareOfRemotes(from: string, to: string): void {
  execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', from, to], { env: ownEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  git(to, 'remote', 'remove', 'origin')
}

// The repository at one commit, its tracked files alone
export function cloneAt(from: string, to: string, commit: string): void {
  bareOfRemotes(from, to)
  git(to, 'checkout', '--quiet', '--detach', commit)
}

// A checkout with its files as they are, built and ignored ones too, as a repository of its own. The checkout may be a
// git worktree: the copied .git, its own and each submodule's, would point back at the real repository, so none is kept
export async function copyCheckout(from: string, to: string): Promise<void> {
  cloneTree(from, to)
  const submodules = git(from, 'ls-files', '--stage', '-z').split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1))
  for (const dir of ['.', ...submodules]) await rm(path.join(to, dir, '.git'), { recursive: true, force: true })
  const clone = `${to}.clone`
  bareOfRemotes(from, clone)
  await rename(path.join(clone, '.git'), path.join(to, '.git'))
  await rm(clone, { recursive: true, force: true })
  git(to, 'update-ref', '--no-deref', 'HEAD', git(from, 'rev-parse', 'HEAD').trim())
  // The index of that commit, the files left as copied
  git(to, 'reset', '--quiet')
  const exclude = path.join('info', 'exclude')
  await mkdir(path.join(to, '.git', 'info'), { recursive: true })
  await copyFile(path.resolve(from, git(from, 'rev-parse', '--git-path', exclude).trim()), path.join(to, '.git', exclude)).catch(() => undefined)
}

export const describePlant = (plant: Plant) => 'revert' in plant
  ? `${plant.repo} revert ${plant.revert}${plant.paths === undefined ? '' : ` on ${plant.paths.join(', ')}`}`
  : 'patch' in plant ? `${plant.repo} patch ${plant.patch}` : `${plant.repo} edit of ${plant.file} at ${plant.find}`

// The text with the one place an edit names replaced. No such place or more than one is refused, so an edit never
// plants somewhere it didn't mean
export function edited(text: string, what: Extract<Plant, { find: unknown }>): string {
  const places = typeof what.find === 'string' ? text.split(what.find).length - 1 : [...text.matchAll(new RegExp(what.find, `${what.find.flags.replace('g', '')}g`))].length
  if (places !== 1) throw new Refusal(`${describePlant(what)} doesn't apply: ${places} places match, not one`)
  const { replace } = what
  return typeof what.find === 'string' ? text.replace(what.find, () => replace) : text.replace(what.find, replace)
}

// A patch or revert goes in through git apply's three-way merge, as git revert would, and anything it can't merge is
// refused. Every plant is left staged
export function plant(dir: string, what: Plant): void {
  if ('find' in what) {
    const file = path.join(dir, what.file)
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      throw new Refusal(`${describePlant(what)} doesn't apply: there is no such file`)
    }
    writeFileSync(file, edited(text, what))
    git(dir, 'add', '--', what.file)
    return
  }
  // A copied checkout's index holds the stat of the files it was copied from
  spawnSync('git', ['-C', dir, 'update-index', '-q', '--refresh'], { env: ownEnv() })
  const input = 'revert' in what ? git(dir, 'diff', what.revert, `${what.revert}^`, '--', ...(what.paths ?? [])) : readFileSync(patchFile(what.patch))
  const applied = spawnSync('git', ['-C', dir, 'apply', '--3way', '--whitespace=nowarn'], { input, encoding: 'utf8', env: ownEnv() })
  const unmerged = git(dir, 'diff', '--name-only', '--diff-filter=U').trim()
  if (applied.status !== 0 || unmerged !== '') {
    const said = `${applied.stderr}`.split('\n').filter(line => /conflict|error|does not/i.test(line)).join(', ')
    throw new Refusal(`${describePlant(what)} doesn't apply cleanly: ${said || unmerged || 'git apply failed'}`)
  }
}

// Tier 0 refuses plugins built from a checkout with changes, so a plugin plant is committed in the copy, which must be
// one copyCheckout made
export function commitPlant(copy: string): void {
  git(copy, '-c', 'user.name=replay', '-c', 'user.email=replay@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'planted')
}
