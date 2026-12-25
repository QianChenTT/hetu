import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { waitForMemory } from './memory.ts'
import { buildLine, checkReuse, drivenOutDir, pluginsProvenance, readBuildStamp, stampBuild, treeState } from './provenance.ts'
import { makeZip } from '../zip-maker.ts'
import { tempDir } from '../temp-dir.ts'
async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await tempDir('hetu-provenance-')
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  git('init', '-q')
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
  git('add', '-A')
  git('commit', '-qm', 'one')
  return dir
}
const head = (dir: string) => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

describe('the build a tier 0 run drives', () => {
  it('stamps the commit and whether the tree was dirty when packed, and refuses a reuse once a shipped file changed, committed or not', async () => {
    const repo = await repoWith({ 'a.ts': 'one' })
    const out = await tempDir('hetu-driven-')
    await mkdir(path.join(out, 'mac-arm64'), { recursive: true })
    await stampBuild(out, repo)
    const clean = await readBuildStamp(out)
    expect(clean).toMatchObject({ commit: head(repo), dirty: false, locked: false })
    expect(() => checkReuse(clean, treeState(repo))).not.toThrow()

    await writeFile(path.join(repo, 'a.ts'), 'two')
    expect(treeState(repo).dirty).toBe(true)
    expect(() => checkReuse(clean, treeState(repo))).toThrow(/changed since it was packed/)
    await stampBuild(out, repo)
    expect(await readBuildStamp(out)).toMatchObject({ dirty: true })

    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'two'])
    expect(() => checkReuse(clean, treeState(repo))).toThrow(/changed since it was packed/)
    expect(drivenOutDir(out)).toBe(path.join(out, 'mac-arm64'))
  })

  it('reuses a build after an edit, a new file or a commit of tests alone', async () => {
    const repo = await repoWith({ 'core/backend/a.ts': 'one', 'core/test/a.test.ts': 'one', '.gitignore': 'node_modules/\n' })
    const out = await tempDir('hetu-driven-')
    const stamp = await stampBuild(out, repo)
    await writeFile(path.join(repo, 'core/test/a.test.ts'), 'two')
    await writeFile(path.join(repo, 'core/test/b.test.ts'), 'new')
    expect(() => checkReuse(stamp, treeState(repo))).not.toThrow()
    execFileSync('git', ['-C', repo, 'add', '-A'])
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tests'])
    expect(treeState(repo).commit).not.toBe(stamp.commit)
    expect(() => checkReuse(stamp, treeState(repo))).not.toThrow()
  })

  it('names the build a run drives by its commit, its time and its inputs', () => {
    const stamp = { commit: '0123456789abcdef', dirty: false, inputs: 'fedcba9876543210', locked: false, packedAt: '2026-12-25T06:00:00.000Z' }
    expect(buildLine(stamp, true)).toBe('tier 0 drives the build packed from 0123456 at 2026-12-25T06:00:00.000Z, its inputs fedcba987654, reused')
    expect(buildLine({ ...stamp, dirty: true }, false)).toBe('tier 0 drives the build packed from 0123456 with changes at 2026-12-25T06:00:00.000Z, its inputs fedcba987654')
  })

  it.each([
    ['a shipped file', 'core/backend/a.ts'],
    ['a new file beside it', 'core/backend/b.ts'],
    ['a folder named like the tests', 'core/test-kit/a.ts'],
    ['the plugins pin', '.github/workflows/ci.yml'],
    ['the lock file', 'package-lock.json'],
    ['the installed packages', 'node_modules/.package-lock.json'],
  ])('refuses a reuse after a change to %s, tests changed or not', async (_what, file) => {
    const repo = await repoWith({ 'core/backend/a.ts': 'one', 'core/test/a.test.ts': 'one', '.github/workflows/ci.yml': 'PLUGINS_COMMIT: one', 'package-lock.json': 'one', '.gitignore': 'node_modules/\n' })
    const stamp = await stampBuild(await tempDir('hetu-driven-'), repo)
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true })
    await writeFile(path.join(repo, file), 'two')
    expect(() => checkReuse(stamp, treeState(repo))).toThrow(/changed since it was packed/)
    await writeFile(path.join(repo, 'core/test/a.test.ts'), 'two')
    expect(() => checkReuse(stamp, treeState(repo))).toThrow(/changed since it was packed/)
  })

  it('refuses a reuse after a shipped file is removed', async () => {
    const repo = await repoWith({ 'core/backend/a.ts': 'one', 'core/backend/b.ts': 'one' })
    const stamp = await stampBuild(await tempDir('hetu-driven-'), repo)
    await rm(path.join(repo, 'core/backend/b.ts'))
    expect(() => checkReuse(stamp, treeState(repo))).toThrow(/changed since it was packed/)
    // Packed without the file, the build stays good once the removal is committed
    const without = await stampBuild(await tempDir('hetu-driven-'), repo)
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'removed'])
    expect(() => checkReuse(without, treeState(repo))).not.toThrow()
  })

  it('refuses a build with no stamp', async () => {
    const repo = await repoWith({ 'a.ts': 'one' })
    await expect(readBuildStamp(repo)).rejects.toThrow(/npm run tier0/)
  })
})

describe('the plugin zip a tier 0 run installs', () => {
  async function checkout(): Promise<{ dir: string, zip: string, bytes: Buffer }> {
    const dir = await repoWith({ 'one/hetu-plugin.json': '{"id":"one"}', 'one/src/a.ts': 'x', '.gitignore': 'release/\ndist/\n' })
    await mkdir(path.join(dir, 'one', 'dist'), { recursive: true })
    await writeFile(path.join(dir, 'one', 'dist', 'worker.js'), 'built')
    const bytes = makeZip([{ name: 'one/dist/worker.js', data: Buffer.from('built') }, { name: 'one/hetu-plugin.json', data: Buffer.from('{"id":"one"}') }])
    const zip = path.join(dir, 'release', 'hetu-plugins.zip')
    await mkdir(path.dirname(zip), { recursive: true })
    await writeFile(zip, bytes)
    await writeFile(path.join(dir, 'release', 'SHA256SUMS'), `${createHash('sha256').update(bytes).digest('hex')}  hetu-plugins.zip\n`)
    return { dir, zip, bytes }
  }

  it('ties the zip to its sums, the checkout\'s built files and a tree no newer than it', async () => {
    const { dir, zip, bytes } = await checkout()
    expect(await pluginsProvenance(dir, zip)).toEqual({
      commit: head(dir), dirty: false, zip, sha256: createHash('sha256').update(bytes).digest('hex'),
      sums: 'matches', builtFiles: 'match', newerThanTree: true, consistent: true,
    })
  })

  it('marks a zip older than the tree or unlike the built files, and refuses one unlike its sums', async () => {
    const { dir, zip } = await checkout()
    const old = new Date(Date.now() - 60_000)
    await utimes(zip, old, old)
    await writeFile(path.join(dir, 'one', 'dist', 'worker.js'), 'built again')
    expect(await pluginsProvenance(dir, zip)).toMatchObject({ builtFiles: 'differ', newerThanTree: false, consistent: false })
    await writeFile(path.join(dir, 'release', 'SHA256SUMS'), `${'0'.repeat(64)}  hetu-plugins.zip\n`)
    await expect(pluginsProvenance(dir, zip)).rejects.toThrow(/SHA256SUMS/)
  })
})

describe('the memory gate', () => {
  it('waits for memory and answers low once the wait runs out under the floor', async () => {
    expect(await waitForMemory({ free: () => 1.0, floor: 1.5, waitMs: 120, poll: 20 })).toEqual({ ok: false, free: 1.0 })
    const rising = [1.0, 1.2, 1.6]
    expect(await waitForMemory({ free: () => rising.shift() ?? 1.6, floor: 1.5, waitMs: 1000, poll: 10 })).toEqual({ ok: true, free: 1.6 })
  })
})
