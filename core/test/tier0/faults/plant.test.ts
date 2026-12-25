// The replay's copies reach no real checkout and its edits plant in one named place only
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cloneAt, cloneTree, commitPlant, copyCheckout, edited, git, plant, Refusal, removeInside } from './plant.ts'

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
// A checkout at repo with an sdk as its submodule sub
const withSubmodule = async (sdk: string, repo: string) => {
  await made(sdk, { 'sdk.ts': 'sdk\n' })
  await made(repo, { 'a.ts': 'keep()\n' })
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sdk, 'sub')
  committed(repo, 'the submodule')
}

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

// Links need a right a Windows user may not have. Every folder here is made under the test's own temp folder
describe.skipIf(process.platform === 'win32')('a copy of a checkout holding a link', () => {
  const folders = (...names: string[]) => names.map(name => path.join(root, name))

  it('made through a link to it copies the folder and keeps the real .git', async () => {
    const [repo, link, copy] = folders('repo', 'link', 'copy')
    await made(repo, { 'a.ts': 'keep()\n' })
    await symlink(repo, link)
    const before = state(repo)
    await copyCheckout(link, copy).catch(() => undefined)
    expect(existsSync(path.join(repo, '.git'))).toBe(true)
    expect(state(repo)).toBe(before)
    expect((await lstat(copy)).isDirectory()).toBe(true)
    expect(git(copy, 'status', '--porcelain')).toBe('')
  })

  it('made through a link to a checkout with a submodule copies both', async () => {
    const [sdk, repo, link, copy] = folders('sdk', 'repo', 'link', 'copy')
    await withSubmodule(sdk, repo)
    await symlink(repo, link)
    const before = state(repo)
    await copyCheckout(link, copy)
    expect(await readFile(path.join(copy, 'sub', 'sdk.ts'), 'utf8')).toBe('sdk\n')
    expect(existsSync(path.join(repo, 'sub', '.git'))).toBe(true)
    expect(state(repo)).toBe(before)
  })

  it('at a submodule path is refused and the repository behind the link keeps its .git', async () => {
    const [sdk, repo, other, copy] = folders('sdk', 'repo', 'other', 'copy')
    await withSubmodule(sdk, repo)
    await made(other, { 'sdk.ts': 'sdk\n' })
    await rm(path.join(repo, 'sub'), { recursive: true })
    await symlink(other, path.join(repo, 'sub'))
    const before = state(other)
    await expect(copyCheckout(repo, copy)).rejects.toThrow(/sub in .* is a link, so the checkout isn't copied/)
    expect(existsSync(path.join(other, '.git'))).toBe(true)
    expect(state(other)).toBe(before)
  })

  it('out of it anywhere else is refused, so no build writes through it', async () => {
    const [repo, release, copy] = folders('repo', 'release', 'copy')
    await made(repo, { 'a.ts': 'keep()\n' })
    await mkdir(release)
    await symlink(release, path.join(repo, 'release'))
    await expect(copyCheckout(repo, copy)).rejects.toThrow(/release in the copy is a link out of it/)
  })

  it('that stays inside it, or dangles inside it, is copied', async () => {
    const [repo, copy] = folders('repo', 'copy')
    await made(repo, { 'a.ts': 'keep()\n', '.gitignore': 'near\ngone\n' })
    await symlink('a.ts', path.join(repo, 'near'))
    await symlink('built/later', path.join(repo, 'gone'))
    await copyCheckout(repo, copy)
    expect(await readFile(path.join(copy, 'near'), 'utf8')).toBe('keep()\n')
  })

  it('as a whole folder to clone is copied as the folder behind it', async () => {
    const [modules, link, copy] = folders('modules', 'link', 'copy')
    await mkdir(modules)
    await symlink(modules, link)
    cloneTree(link, copy)
    expect((await lstat(copy)).isDirectory()).toBe(true)
  })

  it('deletes nothing behind it', async () => {
    const [copy, out] = folders('copy', 'out')
    await mkdir(copy)
    await mkdir(path.join(out, '.git'), { recursive: true })
    await symlink(out, path.join(copy, 'sub'))
    await expect(removeInside(copy, path.join(copy, 'sub', '.git'))).rejects.toThrow(/isn't inside/)
    expect(existsSync(path.join(out, '.git'))).toBe(true)
    // The link itself lies inside, so it goes and what it points at stays
    await removeInside(copy, path.join(copy, 'sub'))
    expect(existsSync(path.join(copy, 'sub'))).toBe(false)
    expect(existsSync(path.join(out, '.git'))).toBe(true)
  })

  it('takes no edit through it', async () => {
    const [repo, out] = folders('repo', 'out')
    await made(repo, { 'b.ts': 'b\n' })
    await mkdir(out)
    await writeFile(path.join(out, 'a.ts'), 'keep()\n')
    await symlink(out, path.join(repo, 'dir'))
    expect(() => plant(repo, { ...edit, file: 'dir/a.ts' })).toThrow(/through a link/)
    expect(() => plant(repo, { ...edit, file: '../out/a.ts' })).toThrow(/through a link|outside/)
    expect(await readFile(path.join(out, 'a.ts'), 'utf8')).toBe('keep()\n')
  })
})

describe.skipIf(process.platform === 'win32')('a copy of a checkout with changes', () => {
  it('is refused when its submodule holds one, which the copy could not show', async () => {
    const [sdk, repo, copy] = ['sdk', 'repo', 'copy'].map(name => path.join(root, name))
    await withSubmodule(sdk, repo)
    await writeFile(path.join(repo, 'sub', 'sdk.ts'), 'changed\n')
    await expect(copyCheckout(repo, copy)).rejects.toThrow(/sub has changes/)
  })

  it('is refused when its submodule is off the commit it names', async () => {
    const [sdk, repo, copy] = ['sdk', 'repo', 'copy'].map(name => path.join(root, name))
    await withSubmodule(sdk, repo)
    await writeFile(path.join(repo, 'sub', 'sdk.ts'), 'changed\n')
    git(path.join(repo, 'sub'), 'add', '-A')
    committed(path.join(repo, 'sub'), 'ahead')
    await expect(copyCheckout(repo, copy)).rejects.toThrow(/sub has changes/)
  })
})

describe('a plant in a copy', () => {
  it('refuses an edit to a file with uncommitted text, which the commit would take in', async () => {
    const repo = path.join(root, 'repo')
    await made(repo, { 'a.ts': 'keep()\n' })
    await writeFile(path.join(repo, 'a.ts'), 'keep()\nmine\n')
    expect(() => plant(repo, edit)).toThrow(/uncommitted/)
    expect(await readFile(path.join(repo, 'a.ts'), 'utf8')).toBe('keep()\nmine\n')
  })

  it('acts in the folder named whatever the environment points git at', async () => {
    const [repo, other] = ['repo', 'other'].map(name => path.join(root, name))
    await made(repo, { 'a.ts': 'keep()\n' })
    await made(other, { 'a.ts': 'keep()\n' })
    const before = state(other)
    process.env.GIT_DIR = path.join(other, '.git')
    try {
      plant(repo, edit)
      commitPlant(repo)
    } finally {
      delete process.env.GIT_DIR
    }
    expect(git(repo, 'show', 'HEAD:a.ts')).toBe('drop()\n')
    expect(state(other)).toBe(before)
  })

  it('is committed with no hook run', async () => {
    const repo = path.join(root, 'repo')
    await made(repo, { 'a.ts': 'keep()\n' })
    await writeFile(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    plant(repo, edit)
    commitPlant(repo)
    expect(git(repo, 'show', 'HEAD:a.ts')).toBe('drop()\n')
  })
})
