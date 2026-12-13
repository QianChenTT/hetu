import { mkdir, mkdtemp, realpath, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Call, Prepared } from '../../../api/policy-jobs.ts'
import { createLuoshu, type Luoshu } from '../../../backend/providers/luoshu/luoshu.ts'
import { pollUntil } from '../../poll-until.ts'
import { SETTLED, TEST_BODY } from '../../waits.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
// The settle time the luoshu is given in these tests: a change is published once its file has been still this long. The
// waits below are whole multiples of it, since it is a fact of the code under test and no event says it has passed
const SETTLE_MS = 100

let base: string
let folder: string
let made: (Luoshu & { heard: [string, string][] }) | null = null
let n = 0

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-watch-')))
  folder = path.join(base, 'notes')
  for (const dir of [path.join(folder, '.git'), path.join(folder, 'journal'), path.join(base, 'data'), path.join(base, 'install')]) {
    await mkdir(dir, { recursive: true })
  }
  await writeFile(path.join(folder, 'a.md'), 'note a')
})

afterEach(async () => {
  made?.close()
  made = null
  await rm(base, { recursive: true, force: true })
})

async function watching(): Promise<Luoshu & { heard: [string, string][] }> {
  const heard: [string, string][] = []
  made = Object.assign(createLuoshu({ publish: (topic, at) => heard.push([topic, at]), settleMs: SETTLE_MS }), { heard })
  made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
  // The watch starts once the folder is open, and nothing says when it has
  await tick(2 * SETTLE_MS)
  return made
}

// Waits until check holds, by the clock. A failure names the check's source text and the limit
const until = (check: () => boolean, ms = SETTLED): Promise<void> => pollUntil(check, { timeout: ms, interval: 25 })

async function write(luoshu: Luoshu, at: string, text: string, baseVersion?: string): Promise<unknown> {
  const call: Call = { callId: `w${++n}`, caller: { kind: 'window', role: 'editor', n: 0 }, root: { kind: 'window', role: 'editor', n: 0 }, action: 'luoshu.write', args: { path: at, text, baseVersion }, deadline: Date.now() + TEST_BODY }
  const prepared = await luoshu.provider.prepare(call)
  return luoshu.provider.perform(call, prepared as Prepared)
}

describe('the watcher', () => {
  it('publishes an outside save once it settles, as luoshu.outside with the path', async () => {
    const luoshu = await watching()
    await writeFile(path.join(folder, 'journal', 'b.md'), 'from obsidian')
    await until(() => luoshu.heard.length > 0)
    await tick(3 * SETTLE_MS)
    expect(luoshu.heard).toEqual([['outside', 'journal/b.md']])
  })

  it('publishes an outside delete', async () => {
    const luoshu = await watching()
    await unlink(path.join(folder, 'a.md'))
    await until(() => luoshu.heard.length > 0)
    expect(luoshu.heard).toEqual([['outside', 'a.md']])
  })

  it('takes hetu\'s own write for its own, then an outside save over it for outside', async () => {
    const luoshu = await watching()
    await write(luoshu, 'a.md', 'from hetu', sha('note a'))
    await tick(5 * SETTLE_MS)
    expect(luoshu.heard).toEqual([['changed', 'a.md']])
    await writeFile(path.join(folder, 'a.md'), 'from obsidian')
    await until(() => luoshu.heard.length > 1)
    expect(luoshu.heard).toEqual([['changed', 'a.md'], ['outside', 'a.md']])
  })

  it('hears an outside save of the bytes hetu wrote last once an outside save came between', async () => {
    const luoshu = await watching()
    await write(luoshu, 'a.md', 'v2', sha('note a'))
    await tick(4 * SETTLE_MS)
    await writeFile(path.join(folder, 'a.md'), 'v1')
    await until(() => luoshu.heard.length > 1)
    await tick(4 * SETTLE_MS)
    await writeFile(path.join(folder, 'a.md'), 'v2')
    await until(() => luoshu.heard.length > 2)
    expect(luoshu.heard).toEqual([['changed', 'a.md'], ['outside', 'a.md'], ['outside', 'a.md']])
  })

  it('publishes nothing for .git, a temp file or hetu\'s own folders', async () => {
    const luoshu = await watching()
    await writeFile(path.join(folder, '.git', 'index'), 'x')
    await writeFile(path.join(folder, 'journal', '.c.md.1234.hetu-tmp'), 'x')
    await mkdir(path.join(folder, 'empty'))
    await tick(6 * SETTLE_MS)
    expect(luoshu.heard).toEqual([])
  })

  // So no event names a path the dot rule keeps from every plugin, the gate on or off. The plain save after shows the
  // watch was hearing
  it('publishes nothing for a save or a delete in a dot folder or of a dot file at any depth', async () => {
    await mkdir(path.join(folder, '.obsidian'))
    await writeFile(path.join(folder, '.obsidian', 'gone.json'), '{}')
    const luoshu = await watching()
    await writeFile(path.join(folder, '.obsidian', 'workspace.json'), '{}')
    await unlink(path.join(folder, '.obsidian', 'gone.json'))
    await mkdir(path.join(folder, 'journal', 'deep', '.config'), { recursive: true })
    await writeFile(path.join(folder, 'journal', 'deep', '.config', 'x.md'), 'x')
    await writeFile(path.join(folder, 'journal', '.todo.md'), 'todo')
    await writeFile(path.join(folder, '.hidden.md'), 'hidden')
    await tick(6 * SETTLE_MS)
    await writeFile(path.join(folder, 'a.md'), 'from obsidian')
    await until(() => luoshu.heard.length > 0)
    await tick(3 * SETTLE_MS)
    expect(luoshu.heard).toEqual([['outside', 'a.md']])
  })

  // macOS hands the watch changes from just before it began, such as the setup's own writes. Only a note that differs
  // from what was on disk once the watch began is news
  it('publishes nothing for an event on a note whose size and modified time are as they were when the watch began', async () => {
    // A whole second, so setting it again leaves it exactly as it was
    const file = path.join(folder, 'a.md')
    const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    await utimes(file, mtime, mtime)
    const luoshu = await watching()
    await utimes(file, new Date(), mtime)
    expect((await stat(file)).mtimeMs).toBe(mtime.getTime())
    await tick(6 * SETTLE_MS)
    expect(luoshu.heard).toEqual([])
  })

  it('publishes nothing for a note made and removed again before it settled', async () => {
    const luoshu = await watching()
    await writeFile(path.join(folder, 'c.md'), 'brief')
    await unlink(path.join(folder, 'c.md'))
    await tick(6 * SETTLE_MS)
    expect(luoshu.heard).toEqual([])
  })

  it('stops publishing once closed or given no folder', async () => {
    const luoshu = await watching()
    luoshu.role.open({ folder: null, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    await writeFile(path.join(folder, 'a.md'), 'later')
    await tick(5 * SETTLE_MS)
    expect(luoshu.heard).toEqual([])
  })
})
