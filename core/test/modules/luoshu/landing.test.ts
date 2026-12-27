import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { link, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call, Prepared } from '../../../api/policy-jobs.ts'
import { createLuoshu, type Luoshu } from '../../../backend/providers/luoshu/luoshu.ts'
import { actionPathProblem } from '../../../api/paths.ts'
import { canonical } from '../../../lib/canonical.ts'
import { TEST_BODY } from '../../waits.ts'

// What another program does to the disk once a write's temp file is open, after the version check and before the note
// lands, and what the disk answers a link or an unlink with
const disk = {
  onTemp: null as null | (() => Promise<void>),
  noLinks: false,
  // An unlink of a temp file that fails, as a crash right after the link leaves it
  keepTemp: false,
  // A rename of a write's own temp file that fails
  renameFails: false,
  // What another program does right before a rename of any other file
  beforeRename: null as null | (() => Promise<void>),
  // What another program does right after a create of a name that is no temp file's, the claim on a new note's name
  onClaim: null as null | (() => Promise<void>),
  // What another program does right before the rename of a temp file, after every look at the claim
  beforeLanding: null as null | (() => Promise<void>),
  // What another program does right after the rename of a temp file
  afterLanding: null as null | (() => Promise<void>),
  // What another program does once the first rename of a temp file is refused, as Windows refuses one over a file held
  // open on exFAT and FAT32. Each later one goes through
  onRefused: null as null | (() => Promise<void>),
  // What another program does once hetu has closed its claim on a new note's name
  onClosed: null as null | (() => Promise<void>),
  // What another program does while a folder is opened to be synced
  onSync: null as null | (() => Promise<void>),
  // What another program does right after a rename of any other file
  afterRename: null as null | (() => Promise<void>),
  // A volume that answers an open handle by its path
  handlesByPath: false,
  // The step towards a visible file for text that can't be put back that fails, as on a full disk
  shownFails: null as null | 'create' | 'rename',
  // Whether hetu's hidden file can't be made
  hiddenRefused: false,
  // How many times the copy into the hidden file fails, as on a full disk, and how many bytes of it get there first
  copyFails: 0,
  copyRoom: 0,
  // What hetu's hidden copy of that text holds right before each of those steps, what a crash there would leave
  hiddenAt: [] as string[],
}

// Runs what another program does once
async function once(hook: 'onTemp' | 'beforeRename' | 'onClaim' | 'beforeLanding' | 'afterLanding' | 'onRefused' | 'onSync' | 'onClosed' | 'afterRename'): Promise<void> {
  const act = disk[hook]
  disk[hook] = null
  await act?.()
}

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const temp = (name: unknown) => String(name).endsWith('.hetu-tmp')
  const towardsShown = async (step: 'create' | 'rename', shown: string) => {
    if (!path.basename(shown).includes('(kept by hetu')) return
    const dir = path.dirname(shown)
    for (const name of await real.readdir(dir)) {
      if (!name.endsWith('.kept.hetu-tmp') || name.startsWith('._')) continue
      // Past the empty one each landing makes before its claim
      const text = await real.readFile(path.join(dir, name), 'utf8')
      if (text !== '') disk.hiddenAt.push(text)
    }
    if (disk.shownFails === step) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
  }
  return {
    ...real,
    open: (async (...args: Parameters<typeof real.open>) => {
      if (args[1] === 'wx+') await towardsShown('create', String(args[0]))
      const hidden = String(args[0]).endsWith('.kept.hetu-tmp')
      if (hidden && disk.hiddenRefused) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
      const handle = await real.open(...args)
      if (hidden && String(args[1]).startsWith('w')) {
        const whole = handle.writeFile.bind(handle)
        handle.writeFile = (async (data: Buffer) => {
          if (disk.copyFails === 0) return whole(data)
          disk.copyFails--
          await whole(data.subarray(0, disk.copyRoom))
          throw Object.assign(new Error('full'), { code: 'ENOSPC' })
        }) as unknown as typeof handle.writeFile
      }
      if (args[1] === 'wx' && temp(args[0])) await once('onTemp')
      if (String(args[1]).startsWith('wx') && !temp(args[0])) await once('onClaim')
      if (args[1] === 'r' && (await handle.stat()).isDirectory()) await once('onSync')
      if (args[1] === 'wx+' && !temp(args[0])) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          await close()
          await once('onClosed')
        }
      }
      if (disk.handlesByPath && args[1] === 'wx+') {
        const name = String(args[0])
        handle.stat = ((options: { bigint: true }) => real.stat(name, options)) as unknown as typeof handle.stat
        handle.read = (async (into: Buffer, offset: number, length: number, from: number) => {
          const now = await real.open(name, 'r')
          return now.read(into, offset, length, from).finally(() => now.close())
        }) as unknown as typeof handle.read
      }
      return handle
    }) as typeof real.open,
    link: (async (from: string, to: string) => {
      if (disk.noLinks) throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
      return real.link(from, to)
    }) as typeof real.link,
    unlink: (async (file: string) => {
      if (disk.keepTemp && temp(file)) throw Object.assign(new Error('crashed'), { code: 'EIO' })
      return real.unlink(file)
    }) as typeof real.unlink,
    rename: (async (from: string, to: string) => {
      if (disk.renameFails && temp(from) && !from.endsWith('.kept.hetu-tmp')) throw Object.assign(new Error('refused'), { code: 'EIO' })
      if (temp(from) && disk.onRefused !== null) {
        await once('onRefused')
        throw Object.assign(new Error('held'), { code: 'EPERM' })
      }
      if (temp(from)) await towardsShown('rename', to)
      await once(temp(from) ? 'beforeLanding' : 'beforeRename')
      await real.rename(from, to)
      await once(temp(from) ? 'afterLanding' : 'afterRename')
    }) as typeof real.rename,
  }
})

const onWindows = process.platform === 'win32'
const foldsCase = onWindows || process.platform === 'darwin'
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const run = promisify(execFile)
const stale = { refused: { code: 'stale' } }

let base: string
let folder: string
let n = 0
const live: Luoshu[] = []

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-landing-')))
  folder = path.join(base, 'notes')
  for (const dir of [path.join(folder, 'box'), path.join(base, 'data'), path.join(base, 'install')]) await mkdir(dir, { recursive: true })
})

afterEach(async () => {
  Object.assign(disk, { onTemp: null, noLinks: false, keepTemp: false, renameFails: false, beforeRename: null, onClaim: null, beforeLanding: null, afterLanding: null, onRefused: null, onSync: null, onClosed: null, afterRename: null, handlesByPath: false, shownFails: null, hiddenRefused: false, copyFails: 0, copyRoom: 0, hiddenAt: [] })
  for (const made of live.splice(0)) made.close()
  await rm(base, { recursive: true, force: true })
})

function opened(): Luoshu {
  const made = createLuoshu({ settleMs: 50 })
  live.push(made)
  made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
  return made
}

// A write through prepare and perform with a judge that allows the path prepare gave only. A refusal comes back as
// { refused }
async function write(luoshu: Luoshu, file: string, text: string, baseVersion?: string): Promise<unknown> {
  const call: Call = {
    callId: `c${++n}`, caller: { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }, root: { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }, action: 'luoshu.write',
    args: baseVersion === undefined ? { path: file, text } : { path: file, text, baseVersion }, deadline: Date.now() + TEST_BODY,
    judge: () => ({ code: 'not-granted' }),
  }
  const prepared = await luoshu.provider.prepare(call)
  if (!('scope' in prepared)) return { refused: prepared }
  try {
    return await luoshu.provider.perform(call, prepared as Prepared)
  } catch (err) {
    return { refused: err }
  }
}

// A move through prepare and perform, a refusal back as { refused }
async function move(luoshu: Luoshu, from: string, to: string): Promise<unknown> {
  const call: Call = {
    callId: `c${++n}`, caller: { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }, root: { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }, action: 'luoshu.move',
    args: { from, to }, deadline: Date.now() + TEST_BODY, judge: () => ({ code: 'not-granted' }),
  }
  const prepared = await luoshu.provider.prepare(call) as Prepared
  try {
    return await luoshu.provider.perform(call, prepared)
  } catch (err) {
    return { refused: err }
  }
}

const at = (...names: string[]) => path.join(folder, ...names)
// Past the ._ files macOS keeps attributes in on a volume that has no place for them, so this file runs on exFAT too
const names = async (...dir: string[]) => (await readdir(at(...dir))).filter(name => !name.startsWith('._')).sort()
const until = async (check: () => Promise<boolean>) => {
  for (const begun = Date.now(); !(await check()); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() - begun > 5000) throw new Error('timed out')
  }
}

// The 8.3 short name Windows made for a name in a folder, as dir /x shows it. null when the volume makes none
async function shortName(dir: string, name: string): Promise<string | null> {
  const { stdout } = await run('cmd.exe', ['/d', '/c', 'dir', '/x', '/a'], { cwd: dir })
  for (const line of stdout.split(/\r?\n/).map(l => l.trimEnd())) {
    if (!line.endsWith(` ${name}`)) continue
    const short = line.slice(0, -name.length).trimEnd().split(/\s+/).at(-1)
    if (short?.includes('~')) return short
  }
  return null
}

// Whether this volume gives secretnote.md the short name SECRET~1.MD in an empty folder
async function shortNames(): Promise<boolean> {
  const dir = path.join(base, 'probe')
  await mkdir(dir)
  await writeFile(path.join(dir, 'secretnote.md'), '')
  const short = await shortName(dir, 'secretnote.md')
  await rm(dir, { recursive: true })
  return short === 'SECRET~1.MD'
}

describe('a new note', () => {
  it('lands with the bytes sent and leaves no temp file', async () => {
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual({ version: sha('MINE') })
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('MINE')
  })

  // Whichever prepare takes the key's latch first lands
  it('refuses the later of two creates of one name sent together stale and keeps the earlier one\'s note', async () => {
    const luoshu = opened()
    const answers = await Promise.all([write(luoshu, 'box/n.md', 'ONE'), write(luoshu, 'box/n.md', 'TWO')])
    const first = answers.findIndex(answer => (answer as { version?: string }).version !== undefined)
    expect(answers).toEqual(first === 0 ? [{ version: sha('ONE') }, stale] : [stale, { version: sha('TWO') }])
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe(first === 0 ? 'ONE' : 'TWO')
  })

  it('refuses stale and makes nothing when a folder takes the name after the version check', async () => {
    disk.onTemp = () => mkdir(at('box', 'n.md'))
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['n.md'])
    expect((await lstat(at('box', 'n.md'))).isDirectory()).toBe(true)
  })

  it('keeps a note another program makes under the other normal form of the name after the version check', async () => {
    const nfd = 'café.md'
    disk.onTemp = () => writeFile(at('box', nfd), 'OTHER')
    const answer = await write(opened(), 'box/café.md', 'MINE')
    // NTFS and ext4 keep the two forms apart and the write lands beside it. APFS reads them as one name
    expect([{ version: sha('MINE') }, stale]).toContainEqual(answer)
    expect(await readFile(at('box', nfd), 'utf8')).toBe('OTHER')
    expect((await names('box')).filter(name => name.startsWith('.'))).toEqual([])
  })

  it.runIf(foldsCase)('refuses stale and leaves a note another program makes under another case of the name after the version check', async () => {
    disk.onTemp = () => writeFile(at('box', 'N.md'), 'OTHER')
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['N.md'])
    expect(await readFile(at('box', 'N.md'), 'utf8')).toBe('OTHER')
  })

  it.runIf(onWindows)('refuses stale and leaves a note whose 8.3 short name is the name, made after the version check', async ({ skip }) => {
    if (!(await shortNames())) {
      if (process.env.CI) throw new Error('no 8.3 short names on this CI volume, the landing through one unproven')
      return skip('this volume makes no 8.3 short names')
    }
    disk.onTemp = () => writeFile(at('box', 'secretnote.md'), 'OTHER')
    expect(await write(opened(), 'box/SECRET~1.MD', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['secretnote.md'])
    expect(await readFile(at('box', 'secretnote.md'), 'utf8')).toBe('OTHER')
  })

  // Two writes under two keys through one luoshu, sent a few milliseconds apart with no hook: one spelled as the 8.3
  // short name the other's new note gets
  it.runIf(onWindows)('never lands on another write\'s new note through its 8.3 short name', async ({ skip }) => {
    if (!(await shortNames())) {
      if (process.env.CI) throw new Error('no 8.3 short names on this CI volume, the landing through one unproven')
      return skip('this volume makes no 8.3 short names')
    }
    const luoshu = opened()
    const lost: number[] = []
    for (let i = 0; i < 60; i++) {
      await mkdir(at(`s${i}`))
      const delay = (i % 8) - 2
      const later = (ms: number, act: () => Promise<unknown>) => (ms <= 0 ? act() : new Promise(resolve => setTimeout(resolve, ms)).then(act))
      const [, other] = await Promise.all([
        later(-delay, () => write(luoshu, `s${i}/SECRET~1.MD`, 'x'.repeat(64 * 1024))),
        later(delay, () => write(luoshu, `s${i}/secretnote.md`, `OTHER ${i}`)),
      ])
      const held = await readFile(at(`s${i}`, 'secretnote.md'), 'utf8').catch(() => null)
      if ((other as { version?: string }).version !== undefined && held !== `OTHER ${i}`) lost.push(i)
    }
    expect(lost).toEqual([])
  }, 60_000)
})

describe('a crash between the link and the removal of the temp file', () => {
  it('still answers the write, whose note holds the bytes sent, and leaves the temp file as a second name of it', async () => {
    disk.keepTemp = true
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual({ version: sha('MINE') })
    const left = (await names('box')).filter(name => name.endsWith('.hetu-tmp'))
    expect(left).toHaveLength(1)
    expect((await lstat(at('box', left[0]), { bigint: true })).ino).toBe((await lstat(at('box', 'n.md'), { bigint: true })).ino)
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('MINE')
  })

  it('has its temp files removed when the folder is opened again a minute later, and keeps the notes and a younger one', async () => {
    await writeFile(at('box', 'n.md'), 'NOTE')
    const old = at('box', '.n.md.0123456789ab.hetu-tmp')
    const young = at('box', '.m.md.ba9876543210.hetu-tmp')
    await link(at('box', 'n.md'), old)
    await writeFile(young, 'YOUNG')
    const hour = Date.now() / 1000 - 3600
    await utimes(old, hour, hour)
    opened()
    await until(async () => !(await names('box')).includes(path.basename(old)))
    expect(await names('box')).toEqual([path.basename(young), 'n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('NOTE')
  })

  it('leaves a dot file whose name only looks like a temp file\'s and anything in a dot folder', async () => {
    const hour = Date.now() / 1000 - 3600
    await mkdir(at('.obsidian'))
    const kept = [at('box', '.n.md.hetu-tmp'), at('box', '.n.md.0123456789AB.hetu-tmp'), at('.obsidian', '.n.md.0123456789ab.hetu-tmp')]
    for (const file of kept) {
      await writeFile(file, 'KEEP')
      await utimes(file, hour, hour)
    }
    const swept = at('box', '.s.md.0123456789ab.hetu-tmp')
    await writeFile(swept, 'GO')
    await utimes(swept, hour, hour)
    opened()
    await until(async () => !(await names('box')).includes(path.basename(swept)))
    for (const file of kept) expect(await readFile(file, 'utf8')).toBe('KEEP')
  })
})

describe('on a volume with no hard links', () => {
  it('lands a new note by claiming its name and leaves no temp file', async () => {
    disk.noLinks = true
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual({ version: sha('MINE') })
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('MINE')
  })

  it.runIf(foldsCase)('refuses stale and leaves a note another program makes under another case of the name after the version check', async () => {
    disk.noLinks = true
    disk.onTemp = () => writeFile(at('box', 'N.md'), 'OTHER')
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['N.md'])
    expect(await readFile(at('box', 'N.md'), 'utf8')).toBe('OTHER')
  })

  it.runIf(onWindows)('refuses stale and leaves a note whose 8.3 short name is the name, made after the version check', async ({ skip }) => {
    if (!(await shortNames())) {
      if (process.env.CI) throw new Error('no 8.3 short names on this CI volume, the landing through one unproven')
      return skip('this volume makes no 8.3 short names')
    }
    disk.noLinks = true
    disk.onTemp = () => writeFile(at('box', 'secretnote.md'), 'OTHER')
    expect(await write(opened(), 'box/SECRET~1.MD', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['secretnote.md'])
    expect(await readFile(at('box', 'secretnote.md'), 'utf8')).toBe('OTHER')
  })

  it.runIf(foldsCase)('moves a note only onto a to end nothing answers to, so another program\'s new note under another case of it is never replaced', async () => {
    disk.noLinks = true
    await writeFile(at('box', 'm.md'), 'OWN')
    let other = ''
    disk.beforeRename = async () => {
      other = await writeFile(at('TAKEN.md'), 'OTHER', { flag: 'wx' }).then(() => 'made', err => (err as NodeJS.ErrnoException).code ?? '')
    }
    expect(await move(opened(), 'box/m.md', 'taken.md')).toBeNull()
    // The other program's create found the name taken, so no note of its was there to replace
    expect(other).toBe('EEXIST')
    expect(await names()).toEqual(['box', 'taken.md'])
    expect(await readFile(at('taken.md'), 'utf8')).toBe('OWN')
  })

  it('takes its claim on the name back when the rename onto it fails', async () => {
    disk.noLinks = true
    disk.renameFails = true
    expect(await write(opened(), 'box/n.md', 'MINE')).toMatchObject({ refused: { code: 'EIO' } })
    expect(await names('box')).toEqual([])
  })

  // Another program opens the empty file at the claimed name and writes into it, or saves a file of its own over it
  const inPlace = (...name: string[]) => () => writeFile(at(...name), 'OTHER')
  const inPlaceOf = (text: string, ...name: string[]) => () => writeFile(at(...name), text)
  const swapped = (...name: string[]) => async () => {
    await writeFile(path.join(base, 'theirs'), 'OTHER')
    await rename(path.join(base, 'theirs'), at(...name))
  }

  // As a program does that first renames the file it replaces away, which Windows allows while hetu holds it open
  const swappedAway = (...name: string[]) => async () => {
    await rename(at(...name), path.join(base, 'away'))
    await swapped(...name)()
  }

  it.each([['in place', inPlace], ['by a file of its own, the claim renamed away first', swappedAway]])('refuses stale and leaves what another program writes %s at the name once it is claimed', async (_how, other) => {
    disk.noLinks = true
    disk.onClaim = other('box', 'n.md')
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
  })

  // Windows refuses the other program's rename over the claim while hetu holds it open, so that program is told and
  // keeps its file. Elsewhere the rename goes through and its text stays at the name
  it('loses no file another program renames straight over the claim', async () => {
    disk.noLinks = true
    let other = ''
    disk.onClaim = async () => {
      other = await swapped('box', 'n.md')().then(() => 'saved', err => (err as NodeJS.ErrnoException).code ?? '')
    }
    const answer = await write(opened(), 'box/n.md', 'MINE')
    expect({ other, answer }).toEqual(onWindows ? { other: 'EPERM', answer: { version: sha('MINE') } } : { other: 'saved', answer: stale })
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe(onWindows ? 'MINE' : 'OTHER')
    if (onWindows) expect(await readFile(path.join(base, 'theirs'), 'utf8')).toBe('OTHER')
  })

  it('refuses a move stale, both notes left, when another program writes into the to end once it is claimed', async () => {
    disk.noLinks = true
    await writeFile(at('box', 'm.md'), 'OWN')
    disk.onClaim = inPlace('taken.md')
    expect(await move(opened(), 'box/m.md', 'taken.md')).toEqual(stale)
    expect(await names('box')).toEqual(['m.md'])
    expect(await readFile(at('box', 'm.md'), 'utf8')).toBe('OWN')
    expect(await readFile(at('taken.md'), 'utf8')).toBe('OTHER')
  })

  it('leaves what another program writes into the claimed name when the rename onto it fails', async () => {
    disk.noLinks = true
    disk.renameFails = true
    disk.onClaim = inPlace('box', 'n.md')
    expect(await write(opened(), 'box/n.md', 'MINE')).toHaveProperty('refused')
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
  })

  it.each([['in place', inPlace], ['by a file of its own', swapped]])('gives back what another program writes %s right before the claim is taken back', async (_how, other) => {
    disk.noLinks = true
    disk.renameFails = true
    let ran = false
    disk.beforeRename = async () => {
      ran = true
      await other('box', 'n.md')()
    }
    expect(await write(opened(), 'box/n.md', 'MINE')).toMatchObject({ refused: { code: 'EIO' } })
    expect(ran).toBe(true)
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
  })

  it('lands a new note once a rename over the claim held open is refused and the claim closed', async () => {
    disk.noLinks = true
    disk.onRefused = async () => {}
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual({ version: sha('MINE') })
    expect(disk.onRefused).toBeNull()
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('MINE')
  })

  it.each([['in place', inPlace], ['by a file of its own', swapped]])('refuses stale and leaves what another program writes %s once the claim is closed after a refused rename', async (_how, other) => {
    disk.noLinks = true
    disk.onRefused = async () => {
      disk.onClosed = other('box', 'n.md')
    }
    expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
    expect(disk.onRefused).toBeNull()
    expect(disk.onClosed).toBeNull()
    expect(await names('box')).toEqual(['n.md'])
    expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
  })

  it('lands a new note and a move on a volume that answers an open handle by its path', async () => {
    disk.noLinks = true
    disk.handlesByPath = true
    const luoshu = opened()
    expect(await write(luoshu, 'box/n.md', 'MINE')).toEqual({ version: sha('MINE') })
    expect(await move(luoshu, 'box/n.md', 'moved.md')).toBeNull()
    expect(await names('box')).toEqual([])
    expect(await names()).toEqual(['box', 'moved.md'])
    expect(await readFile(at('moved.md'), 'utf8')).toBe('MINE')
  })

  // Windows without POSIX renames refuses a rename over a file held open, so there the look before it is the last one
  describe.runIf(!onWindows)('when another program writes into the claimed name after the last look at it', () => {
    it.each(['MINE', ''])('puts its text back and refuses a new note of %j stale', async text => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      expect(await write(opened(), 'box/n.md', text)).toEqual(stale)
      expect(await names('box')).toEqual(['n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
    })

    it('puts its text back and the moved note back at its from end', async () => {
      disk.noLinks = true
      await writeFile(at('box', 'm.md'), 'OWN')
      disk.beforeRename = inPlace('taken.md')
      expect(await move(opened(), 'box/m.md', 'taken.md')).toEqual(stale)
      expect(await names('box')).toEqual(['m.md'])
      expect(await readFile(at('box', 'm.md'), 'utf8')).toBe('OWN')
      expect(await names()).toEqual(['box', 'taken.md'])
      expect(await readFile(at('taken.md'), 'utf8')).toBe('OTHER')
    })

    // The newer save lands before hetu looks at the name, then after that look and right before hetu's file leaves the
    // name. THEM is as long as MINE, so no size tells the two apart
    const saved = (text: string) => ({
      'in place': () => writeFile(at('box', 'n.md'), text),
      'by a file of its own': async () => {
        await writeFile(path.join(base, 'newer'), text)
        await rename(path.join(base, 'newer'), at('box', 'n.md'))
      },
    })
    it.each((['afterLanding', 'beforeRename'] as const).flatMap(when => (['in place', 'by a file of its own'] as const).flatMap(how => ['NEWER', 'THEM'].map(text => [when, how, text] as const))))('keeps both of another program\'s saves, the second %s %s with %s', async (when, how, text) => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      disk[when] = saved(text)[how]
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe(text)
      const kept = (await names('box')).filter(name => name !== 'n.md')
      expect(kept).toEqual(['n (kept by hetu).md'])
      expect(await readFile(at('box', kept[0]), 'utf8')).toBe('OTHER')
      expect(answer.refused).toBeInstanceOf(Error)
      expect(answer.refused.message).toContain(kept[0])
    })

    it('puts back what the other program writes after the rename through a handle it opened before', async () => {
      disk.noLinks = true
      disk.onClaim = async () => {
        const theirs = await open(at('box', 'n.md'), 'r+')
        disk.onSync = async () => {
          await theirs.writeFile('OTHER')
          await theirs.close()
        }
      }
      expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
      expect(await names('box')).toEqual(['n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
    })

    it('refuses stale and leaves no copy when the other program saves the same text again', async () => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      disk.afterLanding = inPlace('box', 'n.md')
      expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
      expect(await names('box')).toEqual(['n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
    })

    it.each(['in place', 'by a file of its own'])('fails a move and keeps the newer of another program\'s two saves at the to end, the second %s', async how => {
      disk.noLinks = true
      await writeFile(at('box', 'm.md'), 'OWN')
      disk.beforeRename = inPlace('taken.md')
      disk.onSync = async () => {
        if (how === 'in place') return writeFile(at('taken.md'), 'NEWER')
        await writeFile(path.join(base, 'newer'), 'NEWER')
        await rename(path.join(base, 'newer'), at('taken.md'))
      }
      const answer = await move(opened(), 'box/m.md', 'taken.md') as { refused: Error }
      expect(await readFile(at('taken.md'), 'utf8')).toBe('NEWER')
      expect(await names('box')).toEqual([])
      const kept = (await names()).filter(name => name !== 'box' && name !== 'taken.md')
      expect(kept).toEqual(['taken (kept by hetu).md'])
      expect(await readFile(at(kept[0]), 'utf8')).toBe('OTHER')
      expect(answer.refused).toBeInstanceOf(Error)
      expect(answer.refused.message).toContain(kept[0])
    })

    it('fails a move with no refusal and removes no text when a third note took the from end meanwhile', async () => {
      disk.noLinks = true
      await writeFile(at('box', 'm.md'), 'OWN')
      disk.beforeRename = async () => {
        await writeFile(at('taken.md'), 'OTHER')
        disk.onClaim = () => writeFile(at('box', 'm.md'), 'THIRD')
      }
      expect(await move(opened(), 'box/m.md', 'taken.md')).toEqual({ refused: expect.any(Error) })
      expect(await readFile(at('box', 'm.md'), 'utf8')).toBe('THIRD')
      expect(await readFile(at('taken.md'), 'utf8')).toBe('OWN')
      const kept = (await names()).filter(name => name !== 'box' && name !== 'taken.md')
      expect(kept).toEqual(['taken (kept by hetu).md'])
      expect(await readFile(at(kept[0]), 'utf8')).toBe('OTHER')
    })

    // Another program writes OTHER into the claim and NEWER over the note landed there, so OTHER can't go back
    const twoSaves = (...name: string[]) => {
      disk.noLinks = true
      disk.beforeLanding = inPlace(...name)
      disk.afterLanding = () => writeFile(at(...name), 'NEWER')
    }
    // The same for a move, whose rename is of no temp file
    const twoSavesOnMove = (...name: string[]) => {
      disk.noLinks = true
      disk.beforeRename = inPlace(...name)
      disk.afterRename = () => writeFile(at(...name), 'NEWER')
    }

    it('replaces no file with the text it can\'t put back, one at each name it would take', async () => {
      await writeFile(at('box', 'n (kept by hetu).md'), 'FIRST')
      await mkdir(at('box', 'n (kept by hetu 2).md'))
      twoSaves('box', 'n.md')
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await names('box')).toEqual(['n (kept by hetu 2).md', 'n (kept by hetu 3).md', 'n (kept by hetu).md', 'n.md'])
      expect(await readFile(at('box', 'n (kept by hetu).md'), 'utf8')).toBe('FIRST')
      expect(await readdir(at('box', 'n (kept by hetu 2).md'))).toEqual([])
      expect(await readFile(at('box', 'n (kept by hetu 3).md'), 'utf8')).toBe('OTHER')
      expect(answer.refused.message).toContain('n (kept by hetu 3).md')
    })

    it.each(['onClaim', 'beforeLanding'] as const)('takes the next name when another program writes at the visible one, %s', async when => {
      twoSaves('box', 'n.md')
      disk.afterLanding = async () => {
        await writeFile(at('box', 'n.md'), 'NEWER')
        disk[when] = inPlaceOf('THIRD', 'box', 'n (kept by hetu).md')
      }
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(disk[when]).toBeNull()
      expect(await names('box')).toEqual(['n (kept by hetu 2).md', 'n (kept by hetu).md', 'n.md'])
      expect(await readFile(at('box', 'n (kept by hetu).md'), 'utf8')).toBe('THIRD')
      expect(await readFile(at('box', 'n (kept by hetu 2).md'), 'utf8')).toBe('OTHER')
      expect(answer.refused.message).toContain('n (kept by hetu 2).md')
    })

    it.each(['create', 'rename'] as const)('leaves the text in the hidden file and names it when the %s of the visible one fails', async step => {
      twoSaves('box', 'n.md')
      disk.shownFails = step
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      const kept = (await names('box')).filter(name => name !== 'n.md')
      expect(kept).toEqual([expect.stringMatching(/^\.n\.md\.[0-9a-f]{12}\.kept\.hetu-tmp$/)])
      expect(await readFile(at('box', kept[0]), 'utf8')).toBe('OTHER')
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('NEWER')
      expect(answer.refused.message).toContain(kept[0])
    })

    it('holds the whole text in the hidden file at every step until the visible one holds it', async () => {
      twoSaves('box', 'n.md')
      await write(opened(), 'box/n.md', 'MINE')
      expect(disk.hiddenAt).toEqual(['OTHER', 'OTHER'])
      expect(await names('box')).toEqual(['n (kept by hetu).md', 'n.md'])
    })

    it('shows both texts when a third save takes the name while the second is on its way back', async () => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      disk.beforeRename = async () => {
        await writeFile(at('box', 'n.md'), 'SECOND')
        disk.afterRename = () => writeFile(at('box', 'n.md'), 'NEWEST')
      }
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await names('box')).toEqual(['n (kept by hetu 2).md', 'n (kept by hetu).md', 'n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('NEWEST')
      const texts = await Promise.all(['n (kept by hetu).md', 'n (kept by hetu 2).md'].map(name => readFile(at('box', name), 'utf8')))
      expect(texts.sort()).toEqual(['OTHER', 'SECOND'])
      for (const name of ['n (kept by hetu).md', 'n (kept by hetu 2).md']) expect(answer.refused.message).toContain(name)
    })

    it('shows text found in a claim taken back when the name was taken meanwhile', async () => {
      disk.noLinks = true
      disk.renameFails = true
      disk.beforeRename = inPlace('box', 'n.md')
      disk.afterRename = () => writeFile(at('box', 'n.md'), 'NEWER')
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await names('box')).toEqual(['n (kept by hetu).md', 'n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('NEWER')
      expect(await readFile(at('box', 'n (kept by hetu).md'), 'utf8')).toBe('OTHER')
      expect(answer.refused.message).toContain('n (kept by hetu).md')
    })

    // By a move, since a write's own temp file already needs a shorter name
    const folders = `${'d'.repeat(200)}/${'e'.repeat(200)}`
    it.each([
      ['no extension', 'note', 'note (kept by hetu)'],
      ['the longest name', `${'a'.repeat(252)}.md`, `${'a'.repeat(237)} (kept by hetu).md`],
      ['a long name in CJK', `${'\u5b57'.repeat(84)}.md`, `${'\u5b57'.repeat(79)} (kept by hetu).md`],
      ['a long name in emoji', `${'\u{1f4d3}'.repeat(63)}.md`, `${'\u{1f4d3}'.repeat(59)} (kept by hetu).md`],
      ['an extension that leaves no room', `n.${'x'.repeat(250)}`, `n.${'x'.repeat(238)} (kept by hetu)`],
      ['a path near the longest a note may have', `${folders}/${'b'.repeat(105)}.md`, `${folders}/${'b'.repeat(92)} (kept by hetu).md`],
    ])('gives the visible file a name the disk and the path rules take: %s', async (_what, to, shown) => {
      await mkdir(at(path.dirname(to)), { recursive: true })
      await writeFile(at('box', 'm.md'), 'OWN')
      twoSavesOnMove(to)
      const luoshu = opened()
      const answer = await move(luoshu, 'box/m.md', to) as { refused: Error }
      expect(await names(path.dirname(to))).toEqual(expect.arrayContaining([path.basename(shown), path.basename(to)]))
      expect((await names(path.dirname(to))).filter(name => name.startsWith('.'))).toEqual([])
      expect(await readFile(at(shown), 'utf8')).toBe('OTHER')
      expect(await readFile(at(to), 'utf8')).toBe('NEWER')
      expect(actionPathProblem(shown)).toBeNull()
      expect(await canonical(folder, shown)).toMatchObject({ ok: true, relative: shown })
      expect(answer.refused.message).toContain(path.basename(shown))
    })

    it('leaves the text in the hidden file when no visible name in a folder that deep is one a note may have', async () => {
      const to = `${folders}/${'f'.repeat(98)}/n.md`
      await mkdir(at(path.dirname(to)), { recursive: true })
      await writeFile(at('box', 'm.md'), 'OWN')
      twoSavesOnMove(to)
      const answer = await move(opened(), 'box/m.md', to) as { refused: Error }
      const kept = (await names(path.dirname(to))).filter(name => name !== 'n.md')
      expect(kept).toEqual([expect.stringMatching(/\.kept\.hetu-tmp$/)])
      expect(await readFile(at(path.dirname(to), kept[0]), 'utf8')).toBe('OTHER')
      expect(answer.refused.message).toContain(kept[0])
    })

    it.each([0, 2])('gives the text back when its copy fails once after %i bytes', async room => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      Object.assign(disk, { copyFails: 1, copyRoom: room })
      expect(await write(opened(), 'box/n.md', 'MINE')).toEqual(stale)
      expect(disk.copyFails).toBe(0)
      expect(await names('box')).toEqual(['n.md'])
      expect(await readFile(at('box', 'n.md'), 'utf8')).toBe('OTHER')
    })

    // Another program renames the note's folder away, so hetu finds no hidden file and can't say what became of it
    it.each([
      ['lost', 'the landing', 'afterLanding', /^text another program wrote at a claimed name is lost: ENOENT$/, []],
      ['last seen in the hidden file', 'the copy', 'beforeRename', /^text another program wrote at a claimed name was last seen in (\.n\.md\.\w+\.kept\.hetu-tmp): \w+$/, ['OTHER']],
    ] as const)('says the text is %s, never that it was put back, when the folder is renamed right after %s', async (_where, _when, hook, words, texts) => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      disk[hook] = () => rename(at('box'), at('away'))
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(answer.refused.message).toMatch(words)
      const hidden = (await names('away')).filter(name => name.endsWith('.kept.hetu-tmp'))
      const held = await Promise.all(hidden.map(async name => ({ name, text: await readFile(at('away', name), 'utf8') })))
      expect(held.filter(({ text }) => text !== '').map(({ text }) => text)).toEqual(texts)
      const named = words.exec(answer.refused.message)?.[1]
      if (named !== undefined) expect(held.find(({ text }) => text === 'OTHER')?.name).toBe(named)
    })

    it('says the text is lost and names no file when none of it can be copied', async () => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      Object.assign(disk, { copyFails: 9, copyRoom: 0 })
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(answer.refused.message).toBe('text another program wrote at a claimed name is lost: ENOSPC')
      expect(await names('box')).toEqual(['n.md'])
    })

    it('says so in the name and the error when only a part of the text can be copied', async () => {
      disk.noLinks = true
      disk.beforeLanding = inPlace('box', 'n.md')
      Object.assign(disk, { copyFails: 9, copyRoom: 2 })
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await names('box')).toEqual(['n (kept by hetu, cut short).md', 'n.md'])
      expect(await readFile(at('box', 'n (kept by hetu, cut short).md'), 'utf8')).toBe('OT')
      expect(answer.refused.message).toBe('text another program wrote at a claimed name is cut short in n (kept by hetu, cut short).md: ENOSPC')
    })

    it('names the file of a text another program wrote at the visible name and wrote over there', async () => {
      twoSaves('box', 'n.md')
      disk.afterLanding = async () => {
        await writeFile(at('box', 'n.md'), 'NEWER')
        disk.beforeLanding = inPlaceOf('THIRD', 'box', 'n (kept by hetu).md')
        disk.afterLanding = inPlaceOf('FOURTH', 'box', 'n (kept by hetu).md')
      }
      const answer = await write(opened(), 'box/n.md', 'MINE') as { refused: Error }
      expect(await names('box')).toEqual(['n (kept by hetu) (kept by hetu).md', 'n (kept by hetu).md', 'n.md'])
      expect(await readFile(at('box', 'n (kept by hetu) (kept by hetu).md'), 'utf8')).toBe('THIRD')
      expect(await readFile(at('box', 'n (kept by hetu).md'), 'utf8')).toBe('FOURTH')
      expect(answer.refused.message).toContain('n (kept by hetu) (kept by hetu).md')
    })

    // macOS takes a path of 1,023 bytes. The folders leave the name what is asked of it
    const deep = (last: string, bytes = 1010) => {
      let left = bytes - Buffer.byteLength(folder) - 1 - Buffer.byteLength(last) - 1
      const dirs: string[] = []
      for (; left > 250; left -= 241) dirs.push('\u5b57'.repeat(80))
      dirs.push('d'.repeat(left))
      return [...dirs, last].join('/')
    }
    it.runIf(process.platform === 'darwin')('gives the text back at a path that has no room for the longer hidden name', async () => {
      const to = deep(`${'\u5b57'.repeat(20)}.md`)
      expect(Buffer.byteLength(at(to))).toBe(1010)
      await mkdir(at(path.dirname(to)), { recursive: true })
      await writeFile(at('box', 'm.md'), 'OWN')
      disk.noLinks = true
      disk.beforeRename = inPlace(to)
      expect(await move(opened(), 'box/m.md', to)).toEqual(stale)
      expect(await names(path.dirname(to))).toEqual([path.basename(to)])
      expect(await readFile(at(to), 'utf8')).toBe('OTHER')
      expect(await readFile(at('box', 'm.md'), 'utf8')).toBe('OWN')
    })

    it.runIf(process.platform === 'darwin')('refuses a move before anything changes at a path that has room for no hidden name', async () => {
      const to = deep('n.md')
      await mkdir(at(path.dirname(to)), { recursive: true })
      await writeFile(at('box', 'm.md'), 'OWN')
      disk.noLinks = true
      disk.beforeRename = inPlace(to)
      expect(await move(opened(), 'box/m.md', to)).toMatchObject({ refused: { code: 'ENAMETOOLONG' } })
      expect(await names(path.dirname(to))).toEqual([])
      expect(await readFile(at('box', 'm.md'), 'utf8')).toBe('OWN')
    })
  })

  it('lands nothing and leaves nothing when its hidden file can\'t be made', async () => {
    disk.noLinks = true
    disk.hiddenRefused = true
    expect(await write(opened(), 'box/n.md', 'MINE')).toMatchObject({ refused: { code: 'ENOSPC' } })
    expect(await names('box')).toEqual([])
  })
})
