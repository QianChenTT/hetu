import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call, Prepared } from '../../../api/policy-jobs.ts'
import { createLuoshu, type Luoshu } from '../../../backend/providers/luoshu/luoshu.ts'
import { retried } from '../../../lib/disk.ts'
import { untilWithin } from '../../until.ts'
import { SETTLED, TEST_BODY } from '../../waits.ts'
import { SETTLE_MS, WATCH_START_MS } from './watch-timing.ts'

// A disk that stalls right after hetu changed a name: the change is there and the call that made it goes on only once
// the test lets it. A slow folder sync does the same on a loaded machine
const stall = { name: '', reached: null as null | (() => void), go: Promise.resolve() }
// Runs once a save made its temp file, after its version check and before its look right before the rename
const meanwhile = { act: null as null | (() => Promise<void>) }

async function stalled(name: unknown): Promise<void> {
  if (stall.reached === null || path.basename(String(name)) !== stall.name) return
  const reached = stall.reached
  stall.reached = null
  reached()
  await stall.go
}

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: (async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args)
      const { act } = meanwhile
      if (act !== null && String(args[0]).endsWith('.hetu-tmp')) {
        meanwhile.act = null
        await act()
      }
      return handle
    }) as typeof real.open,
    link: (async (from: string, to: string) => {
      await real.link(from, to)
      await stalled(to)
    }) as typeof real.link,
    unlink: (async (file: string) => {
      await real.unlink(file)
      await stalled(file)
    }) as typeof real.unlink,
    rename: (async (from: string, to: string) => {
      await real.rename(from, to)
      await stalled(to)
    }) as typeof real.rename,
  }
})

const until = untilWithin(SETTLED)
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const foldsCase = process.platform === 'win32' || process.platform === 'darwin'

let base: string
let folder: string
let calls = 0
let luoshu: Luoshu
let heard: string[][]
let release = () => {}

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-own-')))
  folder = path.join(base, 'notes')
  for (const dir of [path.join(folder, 'journal'), path.join(base, 'data'), path.join(base, 'install')]) await mkdir(dir, { recursive: true })
  await writeFile(path.join(folder, 'a.md'), 'note a')
  heard = []
  luoshu = createLuoshu({ publish: (topic, at) => heard.push([topic, at]), settleMs: SETTLE_MS })
  await pick(folder)
})

afterEach(async () => {
  release()
  stall.reached = null
  meanwhile.act = null
  luoshu.close()
  await rm(base, { recursive: true, force: true })
})

async function pick(picked: string): Promise<void> {
  folder = picked
  // The bin is on the same mocked disk, so a remove stalls once the note is in it
  const trash = (file: string) => rename(file, path.join(base, 'binned.md'))
  luoshu.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install'), trash })
  // The watch starts once the folder is open, and nothing says when it has
  await new Promise(resolve => setTimeout(resolve, WATCH_START_MS))
}

async function started(action: string, args: unknown): Promise<{ ended: Promise<unknown> }> {
  const window = { kind: 'window', role: 'editor', n: 0 } as const
  const call: Call = { callId: `c${++calls}`, caller: window, root: window, action, args, deadline: Date.now() + TEST_BODY }
  const prepared = await luoshu.provider.prepare(call)
  return { ended: luoshu.provider.perform(call, prepared as Prepared) }
}

// Starts the call and answers once the disk stalls on the name. end lets the disk go on and waits the call out
async function stallAt(name: string, action: string, args: unknown): Promise<{ end: () => Promise<unknown> }> {
  let go!: () => void
  stall.go = new Promise(resolve => {
    go = resolve
  })
  // A call still stalled from before is let go too once the test is over
  const before = release
  release = () => {
    before()
    go()
  }
  const reached = new Promise<void>(resolve => {
    stall.reached = resolve
  })
  stall.name = name
  const { ended } = await started(action, args)
  await Promise.race([reached, ended.then(() => Promise.reject(new Error(`the call never reached ${name}`)))])
  return {
    end: () => {
      go()
      return ended
    },
  }
}

// Another program's save, heard. Its event comes after every one before it, so what those had to say is said
async function heardAfter(name: string): Promise<void> {
  // Made beside the folder and moved in, so it is one change and is told once
  await writeFile(path.join(base, name), name)
  await rename(path.join(base, name), path.join(folder, name))
  await until(() => heard.some(([, at]) => at === name))
}

describe('a change of hetu\'s own on a disk that stalls past the settle time', () => {
  const changes: { title: string, stalls: string, action: string, args: unknown, changed: string[] }[] = [
    { title: 'a new note', stalls: 'new.md', action: 'luoshu.write', args: { path: 'new.md', text: 'new' }, changed: ['new.md'] },
    { title: 'a save', stalls: 'a.md', action: 'luoshu.write', args: { path: 'a.md', text: 'v2', baseVersion: sha('note a') }, changed: ['a.md'] },
    { title: 'a remove', stalls: 'binned.md', action: 'luoshu.remove', args: { path: 'a.md', baseVersion: sha('note a') }, changed: ['a.md'] },
    { title: 'a move, both ends', stalls: 'a.md', action: 'luoshu.move', args: { from: 'a.md', to: 'journal/b.md' }, changed: ['a.md', 'journal/b.md'] },
    // In place where names fold case, a link and an unlink where they don't
    { title: 'a move that changes only case', stalls: foldsCase ? 'A.md' : 'a.md', action: 'luoshu.move', args: { from: 'a.md', to: 'A.md' }, changed: ['a.md', 'A.md'] },
  ]
  for (const { title, stalls, action, args, changed } of changes) {
    it(`tells ${title} as changed alone, never as outside`, async () => {
      const call = await stallAt(stalls, action, args)
      await heardAfter('during.md')
      expect(heard).toEqual([['outside', 'during.md']])
      await call.end()
      await heardAfter('after.md')
      expect(heard).toEqual([['outside', 'during.md'], ...changed.map(at => ['changed', at]), ['outside', 'after.md']])
    })
  }

  // Only what hetu itself is making waits for the call, so nobody else's save is hidden behind it
  it.each([
    { title: 'a save', stalls: 'a.md', action: 'luoshu.write', args: { path: 'a.md', text: 'v2', baseVersion: sha('note a') }, at: 'a.md' },
    { title: 'a move', stalls: 'a.md', action: 'luoshu.move', args: { from: 'a.md', to: 'journal/b.md' }, at: 'journal/b.md' },
    { title: 'a remove', stalls: 'binned.md', action: 'luoshu.remove', args: { path: 'a.md', baseVersion: sha('note a') }, at: 'a.md' },
  ])('tells another program\'s save over $title as outside before the call ended', async ({ stalls, action, args, at }) => {
    const call = await stallAt(stalls, action, args)
    await writeFile(path.join(base, 'theirs.md'), 'from another program')
    await rename(path.join(base, 'theirs.md'), path.join(folder, at))
    await until(() => heard.length > 0)
    expect(heard).toEqual([['outside', at]])
    await call.end()
    expect(await readFile(path.join(folder, at), 'utf8')).toBe('from another program')
  })

  // hetu's record is of the file it made and not of what the name holds once the call ends. Which of the two is told
  // first is the disk's to say
  it('tells another program\'s save right before the call ended as outside', async () => {
    const call = await stallAt('a.md', 'luoshu.write', { path: 'a.md', text: 'v2', baseVersion: sha('note a') })
    await writeFile(path.join(base, 'theirs.md'), 'from another program')
    await rename(path.join(base, 'theirs.md'), path.join(folder, 'a.md'))
    await call.end()
    await until(() => heard.some(([topic]) => topic === 'outside'))
    expect(heard).toContainEqual(['changed', 'a.md'])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('from another program')
  })

  // The very bytes the save was making too, which hetu never landed, so they are no write of its own
  it.each([['other bytes', 'theirs'], ['the save\'s own bytes', 'v2']])('tells another program\'s write in place of %s as outside once when it refuses the save', async (_what, text) => {
    meanwhile.act = () => writeFile(path.join(folder, 'a.md'), text)
    const { ended } = await started('luoshu.write', { path: 'a.md', text: 'v2', baseVersion: sha('note a') })
    await expect(ended).rejects.toEqual({ code: 'stale' })
    await until(() => heard.length > 0)
    await heardAfter('after.md')
    expect(heard).toEqual([['outside', 'a.md'], ['outside', 'after.md']])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe(text)
  })
})

describe('a change of hetu\'s own still stalled in the folder left when another is picked', () => {
  const save = (text: string, was: string) => ({ path: 'a.md', text, baseVersion: sha(was) })
  // Moved in whole, so it is one change, tried again on Windows, where a look at the note can still hold it
  const savedOver = async (at: string) => {
    await writeFile(path.join(base, 'theirs.md'), 'v2')
    await retried(() => rename(path.join(base, 'theirs.md'), at))
  }

  beforeEach(async () => {
    await mkdir(path.join(base, 'other'))
    await writeFile(path.join(base, 'other', 'a.md'), 'other a')
  })

  // The same name in the two folders is two notes, so what the call makes of one says nothing of the other
  it.each([
    { title: 'delete', stalls: 'binned.md', action: 'luoshu.remove', args: { path: 'a.md', baseVersion: sha('note a') }, act: (at: string) => rm(at) },
    { title: 'save of the same bytes', stalls: 'a.md', action: 'luoshu.write', args: save('v2', 'note a'), act: savedOver },
  ])('tells another program\'s $title in the folder picked before the call ended', async ({ stalls, action, args, act }) => {
    const call = await stallAt(stalls, action, args)
    await pick(path.join(base, 'other'))
    await act(path.join(folder, 'a.md'))
    await until(() => heard.length > 0)
    expect(heard).toEqual([['outside', 'a.md']])
    await call.end()
    await heardAfter('after.md')
    expect(heard).toEqual([['outside', 'a.md'], ['outside', 'after.md']])
  })

  it('takes no mark with it of a change to the same name in the folder picked', async () => {
    const left = await stallAt('a.md', 'luoshu.write', save('v2', 'note a'))
    await pick(path.join(base, 'other'))
    const call = await stallAt('a.md', 'luoshu.write', save('v3', 'other a'))
    await left.end()
    await heardAfter('during.md')
    expect(heard).toEqual([['outside', 'during.md']])
    await call.end()
    expect(heard).toEqual([['outside', 'during.md'], ['changed', 'a.md']])
  })

  // Its own folder is the one picked again, so the call is told there as any other. The new watch began after the save
  // landed, so a touch that keeps its bytes stands for the late event a disk may still send of it
  it('tells the call as changed alone once its own folder is picked again before it ended', async () => {
    const work = folder
    const call = await stallAt('a.md', 'luoshu.write', save('v2', 'note a'))
    await pick(path.join(base, 'other'))
    await pick(work)
    await utimes(path.join(work, 'a.md'), new Date(), new Date())
    await heardAfter('during.md')
    expect(heard).toEqual([['outside', 'during.md']])
    await call.end()
    await heardAfter('after.md')
    expect(heard).toEqual([['outside', 'during.md'], ['changed', 'a.md'], ['outside', 'after.md']])
  })
})
