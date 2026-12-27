import { mkdirSync, renameSync } from 'node:fs'
import { mkdtemp, readdir, readFile, realpath, rename, rm, symlink } from 'node:fs/promises'
import * as disk from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '../../../api/envelope.ts'
import type { Prepared } from '../../../api/policy-jobs.ts'
import { createLuoshu } from '../../../backend/providers/luoshu/luoshu.ts'
import { retried } from '../../../lib/disk.ts'
import { TEST_BODY } from '../../waits.ts'

// Each runs once: the next time the luoshu makes a folder, just before or just after it, the next time it opens a
// write's temp file, just before, or the next time it reads a folder's names, just before
let beforeMkdir: (() => Promise<void>) | null = null
let duringMkdir: (() => Promise<void>) | null = null
let beforeTemp: (() => Promise<void>) | null = null
let beforeReaddir: (() => Promise<void>) | null = null
// Every folder whose names the luoshu reads
const read: string[] = []
const once = async (hook: 'before' | 'during' | 'temp' | 'readdir') => {
  const then = { before: beforeMkdir, during: duringMkdir, temp: beforeTemp, readdir: beforeReaddir }[hook]
  if (hook === 'before') beforeMkdir = null
  else if (hook === 'during') duringMkdir = null
  else if (hook === 'temp') beforeTemp = null
  else beforeReaddir = null
  await then?.()
}

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      await once('before')
      const made = await real.mkdir(...args)
      await once('during')
      return made
    },
    open: async (...args: Parameters<typeof real.open>) => {
      if (String(args[0]).endsWith('.hetu-tmp')) await once('temp')
      return real.open(...args)
    },
    readdir: (async (...args: Parameters<typeof real.readdir>) => {
      await once('readdir')
      read.push(String(args[0]))
      return real.readdir(...args)
    }) as typeof real.readdir,
  }
})

const caller: Caller = { kind: 'window', role: 'editor', n: 0 }
let base: string
let folder: string
let n = 0

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-swap-')))
  folder = path.join(base, 'notes')
  for (const dir of [path.join(folder, '.obsidian', 'plugins', 'x'), path.join(folder, 'journal'), path.join(base, 'data'), path.join(base, 'install')]) {
    await disk.mkdir(dir, { recursive: true })
  }
  await disk.writeFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'plugin code')
  await disk.writeFile(path.join(folder, 'a.md'), 'note a')
})

afterEach(async () => {
  beforeMkdir = null
  duringMkdir = null
  beforeTemp = null
  beforeReaddir = null
  read.length = 0
  await rm(base, { recursive: true, force: true })
})

// journal swapped for a junction into the dot folder, as another program racing the call could. Windows can hold a name
// busy for a moment, so each step is tried again until it lands, before the luoshu's own call goes on
async function swap(): Promise<void> {
  await retried(() => rename(path.join(folder, 'journal'), path.join(folder, 'journal-was')))
  await retried(() => symlink(path.join(folder, '.obsidian', 'plugins', 'x'), path.join(folder, 'journal'), 'junction'))
}

async function performed(action: string, args: unknown): Promise<unknown> {
  const made = createLuoshu()
  made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
  const call = { callId: `c${++n}`, caller, root: caller, action, args, deadline: Date.now() + TEST_BODY }
  const prepared = await made.provider.prepare(call) as Prepared
  try {
    return await made.provider.perform(call, prepared)
  } catch (err) {
    return { refused: err }
  } finally {
    made.close()
  }
}

const dotFolder = () => readdir(path.join(folder, '.obsidian', 'plugins', 'x'))

// The looks before the folders are made passed, so only the looks once they are made stand between the swap and the
// temp file
describe('a folder swapped for a junction while a write runs', () => {
  it('refuses the write once the folders it needs exist and writes nothing into the dot folder', async () => {
    duringMkdir = swap
    expect(await performed('luoshu.write', { path: 'journal/new/planted.js', text: 'planted' })).toEqual({ refused: { code: 'not-granted' } })
    expect(duringMkdir).toBeNull()
    expect(await dotFolder()).toEqual(['main.js'])
    expect(await readFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'utf8')).toBe('plugin code')
  })

  // The first folder made lands in the dot folder through the junction. The look after it ends the making there
  it('makes the folders one level at a time and none past the first one made through the swapped folder', async () => {
    beforeMkdir = swap
    expect(await performed('luoshu.write', { path: 'journal/new/deeper/planted.js', text: 'planted' })).toEqual({ refused: { code: 'not-granted' } })
    expect(beforeMkdir).toBeNull()
    expect((await dotFolder()).sort()).toEqual(['main.js', 'new'])
    expect(await readdir(path.join(folder, '.obsidian', 'plugins', 'x', 'new'))).toEqual([])
  })

  it('makes no folder past the first one made through the swapped folder for the to end of a move', async () => {
    beforeMkdir = swap
    expect(await performed('luoshu.move', { from: 'a.md', to: 'journal/new/deeper/a.md' })).toEqual({ refused: { code: 'not-granted' } })
    expect(await readdir(path.join(folder, '.obsidian', 'plugins', 'x', 'new'))).toEqual([])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('note a')
  })

  // The temp file is made in the dot folder through the junction. The look before the rename refuses the write and the
  // temp file is removed by the same path, so neither the note nor the temp file stays there
  it('refuses the write once the temp file is written and leaves neither it nor the note in the dot folder', async () => {
    beforeTemp = swap
    expect(await performed('luoshu.write', { path: 'journal/planted.js', text: 'planted' })).toEqual({ refused: { code: 'not-granted' } })
    expect(beforeTemp).toBeNull()
    expect(await dotFolder()).toEqual(['main.js'])
  })
})

describe('a folder swapped for a junction while a listing walks it', () => {
  // The look before the walk refuses it, so the dot folder's names are never read
  it('refuses a listing of a folder swapped before perform without reading any names', async () => {
    const made = createLuoshu()
    made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    await new Promise(resolve => setTimeout(resolve, 100))
    const call = { callId: `c${++n}`, caller, root: caller, action: 'luoshu.list', args: { folder: 'journal' }, deadline: Date.now() + TEST_BODY, canList: () => true }
    const prepared = await made.provider.prepare(call) as Prepared
    await swap()
    read.length = 0
    await expect(made.provider.perform(call, prepared)).rejects.toEqual({ code: 'not-granted' })
    made.close()
    expect(read).toEqual([])
  })

  // The look before the walk passed, so only the look once the walk is done stands between the swap and the names
  it('refuses the listing and names nothing in the dot folder', async () => {
    await disk.writeFile(path.join(folder, 'journal', 'b.md'), 'note b')
    const made = createLuoshu()
    made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    // The walk of the whole folder that opening starts reads names too, so the hook waits for it
    await new Promise(resolve => setTimeout(resolve, 100))
    const call = { callId: `c${++n}`, caller, root: caller, action: 'luoshu.list', args: { folder: 'journal' }, deadline: Date.now() + TEST_BODY, canList: () => true }
    const prepared = await made.provider.prepare(call) as Prepared
    beforeReaddir = swap
    await expect(made.provider.perform(call, prepared)).rejects.toEqual({ code: 'not-granted' })
    made.close()
    expect(beforeReaddir).toBeNull()
  })
})

// The folder another program renames in case once the looks before the temp file passed, so only the look before the
// rename finds the path the write lands on
describe.runIf(process.platform === 'win32' || process.platform === 'darwin')('a folder renamed in case while a write runs', () => {
  const written = async (answer: { code: 'not-granted' } | null) => {
    const heard: string[] = []
    const asked: string[][] = []
    const made = createLuoshu({ publish: (_topic, at) => heard.push(at) })
    made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    const call = {
      callId: `c${++n}`, caller, root: caller, action: 'luoshu.write', args: { path: 'journal/x.md', text: 'x' }, deadline: Date.now() + TEST_BODY,
      judge: (paths: readonly string[]) => {
        asked.push([...paths])
        return answer
      },
    }
    const prepared = await made.provider.prepare(call) as Prepared
    beforeTemp = () => rename(path.join(folder, 'journal'), path.join(folder, 'Journal'))
    let got: unknown
    try {
      got = await made.provider.perform(call, prepared)
    } catch (err) {
      got = { refused: err }
    } finally {
      made.close()
    }
    return { got, heard, asked }
  }

  it('lands the note on the path the look before the rename gives and names it by that path', async () => {
    const { got, heard, asked } = await written(null)
    expect(got).toHaveProperty('version')
    expect(asked).toEqual([['Journal/x.md']])
    expect(heard).toEqual(['Journal/x.md'])
    expect(await readdir(path.join(folder, 'Journal'))).toEqual(['x.md'])
  })

  it('refuses the write and leaves no note or temp file when the judge refuses the path', async () => {
    const { got, heard, asked } = await written({ code: 'not-granted' })
    expect(got).toEqual({ refused: { code: 'not-granted' } })
    expect(asked).toEqual([['Journal/x.md']])
    expect(heard).toEqual([])
    expect(await readdir(path.join(folder, 'Journal'))).toEqual([])
  })
})

// Another write makes a folder this one needs, under another case, between this one's look for it and its own mkdir
describe.runIf(process.platform === 'win32' || process.platform === 'darwin')('a new folder another write makes first under another case', () => {
  // between runs after prepare and onAsk each time the gate is asked, which is while a look runs
  const acted = async (action: string, args: unknown, { allowed = () => true, between, onAsk }: { allowed?: (asked: string) => boolean, between?: () => Promise<unknown>, onAsk?: (asked: string) => void } = {}) => {
    const asked: string[] = []
    const made = createLuoshu()
    made.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
    const call = {
      callId: `c${++n}`, caller, root: caller, action, args, deadline: Date.now() + TEST_BODY,
      judge: (paths: readonly string[]) => {
        asked.push(paths.at(-1)!)
        onAsk?.(paths.at(-1)!)
        return paths.every(allowed) ? null : { code: 'not-granted' as const }
      },
    }
    try {
      const prepared = await made.provider.prepare(call) as Prepared
      await between?.()
      return { got: await made.provider.perform(call, prepared), asked }
    } catch (err) {
      return { got: { refused: err }, asked }
    } finally {
      made.close()
    }
  }
  const written = (to: string, options?: Parameters<typeof acted>[2]) => acted('luoshu.write', { path: to, text: 'x' }, options)
  const makes = (...names: string[]) => disk.mkdir(path.join(folder, ...names))

  it('has the folders below it made in it and the note landed there', async () => {
    beforeMkdir = () => makes('Area')
    const { got, asked } = await written('area/sub/b.md')
    expect(got).toHaveProperty('version')
    expect(new Set(asked)).toEqual(new Set(['Area/sub/b.md']))
    expect(await readdir(path.join(folder, 'Area', 'sub'))).toEqual(['b.md'])
  })

  it('lands the note when it happens again at the folder below', async () => {
    beforeMkdir = async () => {
      await makes('Area')
      beforeMkdir = () => makes('Area', 'Sub')
    }
    const { got } = await written('area/sub/b.md')
    expect(got).toHaveProperty('version')
    expect(await readdir(path.join(folder, 'Area'))).toEqual(['Sub'])
    expect(await readdir(path.join(folder, 'Area', 'Sub'))).toEqual(['b.md'])
  })

  it('refuses the write and makes nothing in it when the gate allows the case prepare kept only', async () => {
    beforeMkdir = () => makes('Area')
    const { got, asked } = await written('area/sub/b.md', { allowed: at => at.startsWith('area/') })
    expect(got).toEqual({ refused: { code: 'not-granted' } })
    expect(new Set(asked)).toEqual(new Set(['Area/sub/b.md']))
    expect(await readdir(path.join(folder, 'Area'))).toEqual([])
  })

  it('refuses the write and makes nothing through it when what was made is a junction into the dot folder', async () => {
    beforeMkdir = () => symlink(path.join(folder, '.obsidian', 'plugins', 'x'), path.join(folder, 'area'), 'junction')
    const { got } = await written('area/sub/b.md')
    expect(got).toEqual({ refused: { code: 'not-granted' } })
    expect(await dotFolder()).toEqual(['main.js'])
  })

  it('has the folders for the to end of a move made in it', async () => {
    beforeMkdir = () => makes('Area')
    const { got } = await acted('luoshu.move', { from: 'a.md', to: 'area/sub/a.md' })
    expect(got ?? {}).not.toHaveProperty('refused')
    expect(await readFile(path.join(folder, 'Area', 'sub', 'a.md'), 'utf8')).toBe('note a')
  })

  it.each([
    ['a write', 'luoshu.write', { path: 'area/sub/a.md', text: 'x' }],
    ['a move', 'luoshu.move', { from: 'a.md', to: 'area/sub/a.md' }],
  ])('has the gate asked about the first path again when the folder goes back to its case, for %s', async (_what, action, args) => {
    beforeMkdir = () => makes('Area')
    let back = false
    const { got, asked } = await acted(action, args, {
      onAsk: () => {
        if (!back) renameSync(path.join(folder, 'Area'), path.join(folder, 'area'))
        back = true
      },
    })
    expect(got ?? {}).not.toHaveProperty('refused')
    expect(asked).toEqual(['Area/sub/a.md', 'area/sub/a.md'])
    expect(await readdir(path.join(folder, 'area', 'sub'))).toEqual(['a.md'])
  })

  it('lands the note when the folder below is made under another case during the first look', async () => {
    let made = false
    const { got } = await written('area/sub/b.md', {
      between: () => makes('Area'),
      onAsk: () => {
        if (!made) mkdirSync(path.join(folder, 'Area', 'Sub'))
        made = true
      },
    })
    expect(got).toHaveProperty('version')
    expect(await readdir(path.join(folder, 'Area', 'Sub'))).toEqual(['b.md'])
  })

  it('puts at most one empty folder through a junction swapped in once the making went on', async () => {
    beforeMkdir = async () => {
      await makes('Area')
      beforeMkdir = async () => {
        await retried(() => rename(path.join(folder, 'Area'), path.join(folder, 'was')))
        await retried(() => symlink(path.join(folder, '.obsidian', 'plugins', 'x'), path.join(folder, 'Area'), 'junction'))
      }
    }
    const { got } = await written('area/sub/deeper/b.md')
    expect(got).toEqual({ refused: { code: 'not-granted' } })
    expect((await dotFolder()).sort()).toEqual(['main.js', 'sub'])
    expect(await readdir(path.join(folder, '.obsidian', 'plugins', 'x', 'sub'))).toEqual([])
  })
})
