import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '../../../api/envelope.ts'
import type { Call, Prepared } from '../../../api/policy-jobs.ts'
import { createLuoshu, type Luoshu } from '../../../backend/providers/luoshu/luoshu.ts'
import { retried } from '../../../lib/disk.ts'
import { pollUntil } from '../../poll-until.ts'
import { CORE_ANSWER, SETTLED, TEST_BODY } from '../../waits.ts'
import { SETTLE_MS, WATCH_START_MS } from './watch-timing.ts'

// Another notes folder picked while a call runs. The call is held to the folder it was prepared under

// Runs once, right before the first disk step named on a path that matches, or right after it for renamed, on the name
// landed on, and unlinked
const at: { step: string, path: (name: string) => boolean, then: (() => Promise<void> | void) | null } = { step: '', path: () => false, then: null }
const met = async (step: string, name: unknown) => {
  if (at.then === null || at.step !== step || !at.path(String(name))) return
  const then = at.then
  at.then = null
  await then()
}

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const before = <T extends (...args: never[]) => unknown>(step: string, act: T) =>
    (async (...args: Parameters<T>) => {
      await met(step, args[0])
      return act(...args)
    }) as unknown as T
  const rename = before('rename', real.rename)
  return {
    ...real, open: before('open', real.open), realpath: before('realpath', real.realpath), readdir: before('readdir', real.readdir),
    link: before('link', real.link),
    rename: (async (from: string, to: string) => {
      await rename(from, to)
      await met('renamed', to)
    }) as typeof real.rename,
    unlink: (async (file: string) => {
      await real.unlink(file)
      await met('unlinked', file)
    }) as typeof real.unlink,
  }
})

const editor: Caller = { kind: 'window', role: 'editor', n: 0 }
const versionOf = (text: string) => createHash('sha256').update(text).digest('hex')

let base: string
let work: string
let school: string
let luoshu: Luoshu
let told: string[]
let binned: string[]
let n = 0

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-prepared-')))
  work = path.join(base, 'work')
  school = path.join(base, 'school')
  for (const dir of ['data', 'install', 'work/journal', 'school/journal']) await mkdir(path.join(base, dir), { recursive: true })
  for (const name of ['a.md', 'journal/b.md', 'journal/c.md']) {
    await writeFile(path.join(work, name), `work ${name}`)
    await writeFile(path.join(school, name), `school ${name}`)
  }
  told = []
  binned = []
  // A page of two names. The watch is let settle long after the test, so what is told is told by the call
  luoshu = createLuoshu({ pageSize: 2, settleMs: 60_000, publish: (topic, name) => told.push(`${topic} ${name}`) })
  pick(work)
})

afterEach(async () => {
  at.then = null
  luoshu.close()
  await rm(base, { recursive: true, force: true })
})

function pick(folder: string): void {
  luoshu.role.open({
    folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install'),
    trash: async file => {
      binned.push(file)
      await rm(file)
    },
  })
}

const callOf = (action: string, args: unknown, caller: Caller = editor): Call =>
  ({ callId: `c${++n}`, caller, root: caller, action, args, deadline: Date.now() + TEST_BODY, canList: () => true, judge: () => null })

// The call prepared, then performed with then run at the step given
async function ran(action: string, args: unknown, step = '', on: (name: string) => boolean = () => false, then: () => Promise<void> | void = () => {}): Promise<unknown> {
  const call = callOf(action, args)
  const prepared = await luoshu.provider.prepare(call) as Prepared
  if (step !== '') Object.assign(at, { step, path: on, then })
  const answer = await luoshu.provider.perform(call, prepared).catch(err => ({ refused: err }))
  // The step was reached, so the test tests it
  expect(at.then).toBeNull()
  return answer
}

const isTemp = (name: string) => name.endsWith('.hetu-tmp')
const ends = (end: string) => (name: string) => name.endsWith(end.split('/').join(path.sep))
const unavailable = { refused: { code: 'unavailable' } }
const inSchool = async () => (await readdir(school, { recursive: true })).map(name => name.split(path.sep).join('/')).sort()
const asItWas = ['a.md', 'journal', 'journal/b.md', 'journal/c.md']

// Renames a folder, tried again on Windows, where the luoshu's walk at open can still hold it
const renamed = (from: string, to: string) => retried(() => rename(from, to))

// Work's journal moved away with a link in its place, so a look at it reads it as moved
async function swapped(): Promise<void> {
  await renamed(path.join(work, 'journal'), path.join(work, 'was'))
  await symlink(path.join(work, 'was'), path.join(work, 'journal'), 'junction')
}

describe('a write running when another folder is picked', () => {
  // The look before the note lands reads Work's folder as moved and resolves the spelling once more
  it('never lands its note in the folder picked when its own folder reads as moved', async () => {
    const answer = await ran('luoshu.write', { path: 'journal/new.md', text: 'of work' }, 'open', isTemp, async () => {
      await swapped()
      pick(school)
    })
    expect(answer).toEqual({ refused: { code: 'not-granted' } })
    expect(await inSchool()).toEqual(asItWas)
  })

  // The making of the folders it needs resolves the spelling once more
  it('makes no folder and no note in the folder picked', async () => {
    const answer = await ran('luoshu.write', { path: 'journal/deep/new.md', text: 'of work' }, 'open', ends('deep/new.md'), async () => {
      await swapped()
      pick(school)
    })
    expect(answer).toEqual({ refused: { code: 'not-granted' } })
    expect(await inSchool()).toEqual(asItWas)
  })

  it.each([['before its note is opened', 'open', ends('work/a.md')], ['once its note landed', 'renamed', ends('work/a.md')]] as const)(
    'ends in its own folder, answers its version and tells nothing, picked %s', async (_, step, on) => {
      const answer = await ran('luoshu.write', { path: 'a.md', text: 'of work', baseVersion: versionOf('work a.md') }, step, on, () => pick(school))
      expect(answer).toEqual({ version: versionOf('of work') })
      expect(await readFile(path.join(work, 'a.md'), 'utf8')).toBe('of work')
      expect(await readFile(path.join(school, 'a.md'), 'utf8')).toBe('school a.md')
      expect(told).toEqual([])
    })

  it('is told when the folder picked is the same one again', async () => {
    const answer = await ran('luoshu.write', { path: 'a.md', text: 'of work', baseVersion: versionOf('work a.md') }, 'open', isTemp, () => pick(work))
    expect(answer).toEqual({ version: versionOf('of work') })
    expect(told).toEqual(['changed a.md'])
  })
})

describe('a remove or a move running when another folder is picked', () => {
  it('removes the note of its own folder and tells nothing', async () => {
    const answer = await ran('luoshu.remove', { path: 'a.md', baseVersion: versionOf('work a.md') }, 'open', ends('work/a.md'), () => pick(school))
    expect(answer).toBeNull()
    expect(binned).toEqual([path.join(work, 'a.md')])
    expect(await inSchool()).toEqual(asItWas)
    expect(told).toEqual([])
  })

  it.each([['before its link', 'link', ends('work/a.md')], ['once it landed', 'unlinked', ends('work/a.md')]] as const)(
    'moves the note inside its own folder and tells nothing, picked %s', async (_, step, on) => {
      expect(await ran('luoshu.move', { from: 'a.md', to: 'journal/z.md' }, step, on, () => pick(school))).toBeNull()
      expect(await readFile(path.join(work, 'journal', 'z.md'), 'utf8')).toBe('work a.md')
      expect(await inSchool()).toEqual(asItWas)
      expect(told).toEqual([])
    })
})

describe('what the luoshu knows of its own writes in the folder picked', () => {
  // The bytes a late write left in Work are no write of hetu's in School, so a program that saves them there is told
  it('holds nothing of a write that ended in the folder before', async () => {
    luoshu.close()
    luoshu = createLuoshu({ settleMs: SETTLE_MS, publish: (topic, name) => told.push(`${topic} ${name}`) })
    pick(work)
    await ran('luoshu.write', { path: 'a.md', text: 'same bytes', baseVersion: versionOf('work a.md') }, 'rename', isTemp, () => pick(school))
    await new Promise(resolve => setTimeout(resolve, WATCH_START_MS)) // no event says the watch is up
    await writeFile(path.join(school, 'a.md'), 'same bytes')
    await pollUntil(() => told.includes('outside a.md'), { timeout: SETTLED, interval: 20, what: 'the outside save in school told' })
    expect(told).toEqual(['outside a.md'])
  })
})

describe('a read or a listing running when another folder is picked', () => {
  it('answers a read unavailable and never the text of the folder before', async () => {
    expect(await ran('luoshu.read', { path: 'a.md' }, 'open', ends('work/a.md'), () => pick(school))).toEqual(unavailable)
  })

  it('answers a read unavailable too when its note is gone', async () => {
    expect(await ran('luoshu.read', { path: 'a.md' }, 'open', ends('work/a.md'), async () => {
      await rm(path.join(work, 'a.md'))
      pick(school)
    })).toEqual(unavailable)
  })

  it.each([
    ['of everything while it walks', {}, 'readdir', ends('work')], ['of a folder while it walks', { folder: 'journal' }, 'readdir', ends('journal')],
    ['of a folder while its folder is looked at', { folder: 'journal' }, 'realpath', ends('journal')],
  ] as const)('answers a listing %s unavailable and reads no name of the folder picked', async (_, args, step, on) => {
    const seen: string[] = []
    const call = { ...callOf('luoshu.list', args), canList: (name: string) => (seen.push(name), true) }
    const prepared = await luoshu.provider.prepare(call) as Prepared
    Object.assign(at, { step, path: on, then: () => pick(school) })
    await expect(luoshu.provider.perform(call, prepared)).rejects.toEqual({ code: 'unavailable' })
    expect(at.then).toBeNull()
    // Judged as Work's own names, never as a path that climbs from School into Work
    expect(seen.filter(name => name.startsWith('..'))).toEqual([])
  })

  it('answers both unavailable when the luoshu is switched off while they run, the pick coming after', async () => {
    expect(await ran('luoshu.read', { path: 'a.md' }, 'open', ends('work/a.md'), () => luoshu.close())).toEqual(unavailable)
    pick(work)
    expect(await ran('luoshu.list', {}, 'readdir', ends('work'), () => luoshu.close())).toEqual(unavailable)
  })

  it('answers when the same folder is picked again', async () => {
    expect(await ran('luoshu.read', { path: 'a.md' }, 'open', ends('work/a.md'), () => pick(work))).toMatchObject({ text: 'work a.md' })
  })
})

// Work renamed on the disk and a link to School put in its place, no pick in it
async function replaced(): Promise<void> {
  await renamed(work, path.join(base, 'was'))
  await symlink(school, work, 'junction')
}
const notGranted = { refused: { code: 'not-granted' } }

describe('a call running when its notes folder is renamed and a link to another put in its place', () => {
  it('lands no new note in the folder the link leads to', async () => {
    expect(await ran('luoshu.write', { path: 'new.md', text: 'of work' }, 'open', ends('work/new.md'), replaced)).toEqual(notGranted)
    expect(await inSchool()).toEqual(asItWas)
  })

  it('answers no text of the folder the link leads to', async () => {
    expect(await ran('luoshu.read', { path: 'a.md' }, 'open', ends('work/a.md'), replaced)).toEqual(notGranted)
  })

  it('moves no note between the two when the link came between the looks at its ends', async () => {
    Object.assign(at, { step: 'realpath', path: ends('install'), then: replaced })
    expect(await luoshu.provider.prepare(callOf('luoshu.move', { from: 'a.md', to: 'z.md' }))).toEqual({ code: 'not-granted' })
    expect(at.then).toBeNull()
  })

  it.each([['while it walks', 'readdir', ends('work')], ['before it walks', 'realpath', ends('work')]] as const)(
    'lists no name of the folder the link leads to, put %s', async (_, step, on) => {
      expect(await ran('luoshu.list', {}, step, on, replaced)).toEqual(notGranted)
    })
})

describe('a write that never ends', () => {
  // Resolves the write's step once the test is done with it
  let ended: () => void
  const stuck = () => new Promise<void>(resolve => { ended = resolve })
  // A write of a.md in the folder open now, stopped at its temp file, once it is there
  async function held(): Promise<{ running: Promise<unknown> }> {
    const call = callOf('luoshu.write', { path: 'a.md', text: 'of work', baseVersion: versionOf('work a.md') })
    const prepared = await luoshu.provider.prepare(call) as Prepared
    const reached = new Promise<void>(resolve => {
      Object.assign(at, { step: 'open', path: isTemp, then: () => (resolve(), stuck()) })
    })
    const running = luoshu.provider.perform(call, prepared)
    await reached
    return { running }
  }
  const write = (text: string, was: string) => {
    const call = callOf('luoshu.write', { path: 'a.md', text, baseVersion: versionOf(was) })
    return luoshu.provider.prepare(call).then(prepared => luoshu.provider.perform(call, prepared as Prepared))
  }

  it('holds up no write to the same name in another folder', async () => {
    const { running } = await held()
    pick(school)
    const waited = new Promise(resolve => setTimeout(() => resolve('still waits'), CORE_ANSWER))
    expect(await Promise.race([write('of school', 'school a.md'), waited])).toEqual({ version: versionOf('of school') })
    ended()
    await running
  })

  it('holds up one to the same note through a link to its folder, picked after it', async () => {
    const link = path.join(base, 'link')
    await symlink(work, link, 'junction')
    const { running } = await held()
    pick(link)
    const second = write('later', 'of work')
    const first = await Promise.race([second.then(() => 'second', () => 'second'), new Promise(resolve => setTimeout(() => resolve('waits'), SETTLE_MS))])
    ended()
    expect(first).toBe('waits')
    expect(await running).toEqual({ version: versionOf('of work') })
    expect(await second).toEqual({ version: versionOf('later') })
  })
})

describe('a write running when the luoshu is switched off', () => {
  const written = (then: () => void) => ran('luoshu.write', { path: 'a.md', text: 'of work', baseVersion: versionOf('work a.md') }, 'open', isTemp, then)

  it('is told once it lands', async () => {
    expect(await written(() => luoshu.close())).toEqual({ version: versionOf('of work') })
    expect(told).toEqual(['changed a.md'])
  })

  it('tells nothing when its folder is left meanwhile', async () => {
    await written(() => {
      luoshu.close()
      luoshu.role.open({ folder: null, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    })
    expect(told).toEqual([])
  })
})
