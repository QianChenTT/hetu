import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytesOf, mingw, says, ucrt } from '../../git-launcher.ts'
import { ask, cleanup, place, started, type Place } from './helpers.ts'

// Which program history starts, on any system: git is looked up as on Windows over an install the test lays out, and each
// start is kept and none made. A stand-in answers for git: the repo is made and holds no commit, so rev-parse exits 1 and
// rev-list ends well with nothing
const { asked, ran, during } = vi.hoisted(() => ({
  asked: [] as { found: string, outside: readonly string[] }[],
  ran: [] as { program: string, path: string | undefined, init: boolean }[],
  // What happens while a call looks its git up
  during: { lookup: () => {} },
}))
vi.mock('../../../lib/clean-env.ts', async original => {
  const real = await original<typeof import('../../../lib/clean-env.ts')>()
  return {
    ...real,
    findProgram: (_name: string, options: Parameters<typeof real.findProgram>[1]) => real.findProgram('git.exe', options),
    behindLauncher: async (found: string, options: Parameters<typeof real.behindLauncher>[1]) => {
      asked.push({ found, outside: options.outside })
      during.lookup()
      return real.behindLauncher(found, { ...options, platform: 'win32' })
    },
    runClean: async (program: string, args: readonly string[], { env }: Parameters<typeof real.runClean>[2]) => {
      const init = args.includes('init')
      ran.push({ program, path: env.PATH?.split(path.delimiter)[0], init })
      return { code: init || args.includes('rev-list') ? 0 : 1, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false, timedOut: false }
    },
  }
})

let where: Place
let launcher: string
const gitIn = (system: string) => path.join(where.base, 'Git', system, 'bin', 'git.exe')
async function put(file: string, bytes: Buffer | string = ''): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, bytes, { mode: 0o755 })
}
// The programs started since the last look, each with the first folder of its PATH and whether it made the repo
const startsSince = () => ran.splice(0).map(each => [each.program, each.path, each.init])

beforeEach(async () => {
  where = await place()
  launcher = path.join(where.base, 'Git', 'cmd', 'git.exe')
  await put(launcher, bytesOf([says, mingw]))
  await put(gitIn('mingw64'))
})
afterEach(async () => {
  asked.length = 0
  ran.length = 0
  during.lookup = () => {}
  await cleanup()
})

const log = { path: 'a.md' }
const none = { commits: [] }

it('runs the git behind a launcher, with that git\'s folder first on its PATH and never one from the notes or data folder', async () => {
  const history = await started(where, { path: path.dirname(launcher) })
  expect(await ask(history, 'history.log', log)).toEqual(none)
  expect(asked).toEqual([{ found: launcher, outside: [where.dataDir, where.notes] }])
  const [real, own] = [gitIn('mingw64'), path.dirname(gitIn('mingw64'))]
  expect(startsSince()).toEqual([[real, own, true], [real, own, false], [real, own, false]])
})

// An update of Git for Windows from 2.55 to 2.56 while hetu has the notes folder open
it('runs the git of an install updated between two calls, and never one put where the git before it was', async () => {
  const history = await started(where, { path: path.dirname(launcher) })
  expect(await ask(history, 'history.log', log)).toEqual(none)
  startsSince()
  await rm(path.join(where.base, 'Git', 'mingw64'), { recursive: true })
  await put(launcher, bytesOf([says, ucrt]))
  await put(gitIn('ucrt64'))
  // The repo stays as it was made, so only the call's own git runs
  const each = [gitIn('ucrt64'), path.dirname(gitIn('ucrt64')), false]
  const updated = [each, each]
  expect(await ask(history, 'history.log', log)).toEqual(none)
  expect(startsSince()).toEqual(updated)
  await put(gitIn('mingw64'))
  expect(await ask(history, 'history.log', log)).toEqual(none)
  expect(startsSince()).toEqual(updated)
})

it('answers unavailable while the git is gone from the PATH and serves again once it is back', async () => {
  const history = await started(where, { path: path.dirname(launcher) })
  expect(await ask(history, 'history.log', log)).toEqual(none)
  startsSince()
  await rm(launcher)
  expect(await ask(history, 'history.log', log)).toEqual({ refused: { code: 'unavailable' } })
  expect(startsSince()).toEqual([])
  await put(launcher, bytesOf([says, mingw]))
  expect(await ask(history, 'history.log', log)).toEqual(none)
  expect(startsSince()).toHaveLength(2)
})

it('runs no git for a call whose history closed, or whose notes folder changed, while it looked one up', async () => {
  const opening = { folder: where.notes, dataDir: where.dataDir, installDir: where.installDir }
  for (const change of ['open', 'close'] as const) {
    const history = await started(where, { path: path.dirname(launcher) })
    expect(await ask(history, 'history.log', log)).toEqual(none)
    startsSince()
    during.lookup = () => { if (change === 'close') history.close(); else history.role.open(opening) }
    expect(await ask(history, 'history.log', log)).toEqual({ refused: { code: 'unavailable' } })
    expect(startsSince()).toEqual([])
    during.lookup = () => {}
  }
})
