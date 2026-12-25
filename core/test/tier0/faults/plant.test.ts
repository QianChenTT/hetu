// The replay's copies reach no real checkout and its edits plant in one named place only
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cloneAt, commitPlant, copyCheckout, edited, git, plant, Refusal } from './plant.ts'

const committed = (dir: string, message: string) => git(dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', message)
const made = async (dir: string, files: Record<string, string>) => {
  await mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text)
  git(dir, 'add', '-A')
  committed(dir, 'first')
}
// Everything a commit, a branch or a staged change would move
const state = (dir: string) => [git(dir, 'rev-parse', 'HEAD'), git(dir, 'for-each-ref'), git(dir, 'status', '--porcelain'), git(dir, 'worktree', 'list')].join('')
const edit = { repo: 'plugins' as const, file: 'a.ts', find: 'keep()', replace: 'drop()' }

let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hetu-plant-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }) })

describe('an edit plant', () => {
  const what = { repo: 'hetu' as const, file: 'a.ts', find: /^([ \t]*async gone\(.*\{)$/m, replace: '$1\n    return' }

  it('replaces the one place it names, whatever the lines around it', () => {
    expect(edited('class A {\n  async gone(a: B): Promise<void> {\n    mark()\n  }\n}\n', what)).toBe('class A {\n  async gone(a: B): Promise<void> {\n    return\n    mark()\n  }\n}\n')
    expect(edited('a(); keep(); b()', edit)).toBe('a(); drop(); b()')
  })

  it('is refused where no place matches or more than one does', () => {
    expect(() => edited('nothing', what)).toThrow(Refusal)
    expect(() => edited('keep() keep()', edit)).toThrow(/2 places match, not one/)
  })
})

// The copies use cp, which a Windows machine may not have on its path
describe.skipIf(process.platform === 'win32')('a throwaway copy', () => {
  it('of a worktree with a submodule commits a plant to a repository of its own, the real one left as it was', async () => {
    const [sdk, repo, worktree, copy] = ['sdk', 'repo', 'worktree', 'copy'].map(name => path.join(root, name))
    await made(sdk, { 'sdk.ts': 'sdk\n' })
    await made(repo, { 'a.ts': 'keep()\n', '.gitignore': 'built\n' })
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sdk, 'sub')
    committed(repo, 'the submodule')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree)
    git(worktree, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init')
    await writeFile(path.join(worktree, 'built'), 'ignored but copied\n')
    const before = state(repo) + state(worktree)

    await copyCheckout(worktree, copy)
    expect(git(copy, 'status', '--porcelain')).toBe('')
    expect(git(copy, 'rev-parse', '--absolute-git-dir').trim()).toBe(path.join(copy, '.git'))
    expect(git(copy, 'remote')).toBe('')
    expect(existsSync(path.join(copy, 'sub', '.git'))).toBe(false)
    expect(await readFile(path.join(copy, 'sub', 'sdk.ts'), 'utf8')).toBe('sdk\n')
    expect(existsSync(path.join(copy, 'built'))).toBe(true)

    plant(copy, edit)
    commitPlant(copy)
    expect(git(copy, 'status', '--porcelain')).toBe('')
    expect(git(copy, 'show', 'HEAD:a.ts')).toBe('drop()\n')
    expect(state(repo) + state(worktree)).toBe(before)
  })

  it('at a commit holds a plant without the repository it reads from hearing of it', async () => {
    const [repo, copy] = ['repo', 'copy'].map(name => path.join(root, name))
    await made(repo, { 'a.ts': 'keep()\n' })
    const before = state(repo)
    cloneAt(repo, copy, git(repo, 'rev-parse', 'HEAD').trim())
    plant(copy, edit)
    expect(await readFile(path.join(copy, 'a.ts'), 'utf8')).toBe('drop()\n')
    expect(git(copy, 'remote')).toBe('')
    expect(state(repo)).toBe(before)
  })
})
