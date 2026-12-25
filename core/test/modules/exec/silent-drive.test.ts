import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '../../../api/envelope.ts'
import type { Call, ExecView, Prepared } from '../../../api/policy-jobs.ts'
import { createExec, type Exec } from '../../../backend/providers/exec/exec.ts'
import { TEST_BODY } from '../../waits.ts'

// Notes folders on a drive that no longer answers. Each look at one never ends and keeps a file thread, which all of
// main's file work shares, so what counts is how many looks are begun

const drive = vi.hoisted(() => ({ silent: '', looks: [] as string[], answers: [] as (() => void)[] }))

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const slow = <T extends (...args: never[]) => unknown>(act: T) =>
    (async (...args: Parameters<T>) => {
      const name = String(args[0])
      if (drive.silent !== '' && name.startsWith(drive.silent)) {
        drive.looks.push(name)
        await new Promise<void>(resolve => drive.answers.push(resolve))
      }
      return act(...args)
    }) as unknown as T
  return { ...real, realpath: slow(real.realpath), stat: slow(real.stat), access: slow(real.access) }
})

const LOOK_MS = 50
const git: Caller = { kind: 'plugin', id: 'git', half: 'worker', incarnation: 1 }
const node = process.execPath
const say = [node, '-e', 'process.stdout.write("ran")']

let base: string
let work: string
let school: string
let exec: Exec
let n = 0

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-silent-')))
  work = path.join(base, 'work')
  school = path.join(base, 'school')
  for (const name of ['work', 'school', 'data', 'install']) await mkdir(path.join(base, name))
  await writeFile(path.join(work, 'x.js'), '')
  exec = createExec({ lookMs: LOOK_MS })
  await exec.start(path.join(base, 'data'))
})

afterEach(async () => {
  answer()
  exec.close()
  await rm(base, { recursive: true, force: true })
})

function answer(): void {
  drive.silent = ''
  for (const go of drive.answers.splice(0)) go()
  drive.looks.length = 0
}

function view(folder: string, runFolders: ExecView['runFolders'], commands: string[][] = [say]): void {
  const opening = { folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') }
  exec.role.stateChanged({ plugins: { git: [{ commands, env: [] }] }, any: [], opening, runFolders })
}

async function run(command: string[] = say): Promise<unknown> {
  const call: Call = { callId: `c${++n}`, caller: git, root: git, action: 'exec.run', args: { command }, deadline: Date.now() + TEST_BODY }
  const prepared = await exec.provider.prepare(call)
  if (!('scope' in prepared)) return prepared.code
  return (await exec.provider.perform(call, prepared as Prepared) as { stdout: string }).stdout
}

describe('a notes folder of the run on a drive that never answers', () => {
  it('refuses every command while its real path isn\'t known, with no look at it, and runs them once it is', async () => {
    drive.silent = work
    view(school, [null, school])
    expect(await Promise.all([run(), run(), run()])).toEqual(['unavailable', 'unavailable', 'unavailable'])
    expect(drive.looks).toEqual([])
    view(school, [work, school])
    expect(await run()).toBe('ran')
  })

  it('goes on once the drive of a folder left stops answering, and refuses a file in it with no look at it', async () => {
    const commands = [say, [node, path.join(work, 'x.js')], [node, `--require=${path.join(work, 'x.js')}`], [path.join(work, 'tool')]]
    drive.silent = work
    view(school, [work, school], commands)
    expect(await Promise.all(commands.map(run))).toEqual(['ran', 'not-granted', 'not-granted', 'not-granted'])
    expect(drive.looks).toEqual([])
  })

  it('refuses every command while the folder open now doesn\'t answer, on one look, and none once it is left', async () => {
    drive.silent = work
    view(work, [work])
    expect(await Promise.all([run(), run(), run()])).toEqual(['unavailable', 'unavailable', 'unavailable'])
    expect(await run()).toBe('unavailable')
    expect(drive.looks).toEqual([work])
    view(school, [work, school])
    expect(await run()).toBe('ran')
    expect(drive.looks).toEqual([work])
  })

  it('keeps one look at a file reached another way, refuses what comes after it and goes on once the drive answers', async () => {
    const link = path.join(base, 'link')
    await symlink(work, link, 'junction')
    const through = [node, path.join(link, 'x.js')]
    drive.silent = link
    view(school, [work, school], [say, through])
    expect([await run(through), await run(through), await run()]).toEqual(['unavailable', 'unavailable', 'unavailable'])
    expect(drive.looks).toEqual([path.join(link, 'x.js')])
    answer()
    expect([await run(through), await run()]).toEqual(['not-granted', 'ran'])
  })
})
