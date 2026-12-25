import type { ChildProcess, execFile as ExecFile, SpawnOptions } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findProgram } from '../../../lib/clean-env.ts'
import { LONG_TEST_BODY } from '../../waits.ts'
import { ask, cleanup, commitOf, logOf, place, started } from './helpers.ts'

// History on the Git for Windows this machine has, with nothing of it faked: which git it runs, and what a close in the
// middle of one leaves (EP-23.26). Every program started is kept. A cat-file is held at work: nobody reads its output, so
// it stops on a full pipe, and so would the git behind a launcher once the launcher is ended
const { starts, how } = vi.hoisted(() => ({ starts: [] as { program: string, args: readonly string[], child: ChildProcess }[], how: { hold: false, launcher: false } }))

vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (program: string, args: readonly string[], options: SpawnOptions) => {
      const child = real.spawn(program, args, options)
      if (how.hold && args.includes('cat-file')) {
        child.stdout!.pause()
        // Node reads on by itself once the program it started has ended
        child.stdout!.resume = () => child.stdout!
      }
      starts.push({ program, args, child })
      return child
    },
  }
})
vi.mock('../../../lib/clean-env.ts', async original => {
  const real = await original<typeof import('../../../lib/clean-env.ts')>()
  return { ...real, behindLauncher: (found: string, options: Parameters<typeof real.behindLauncher>[1]) => (how.launcher ? found : real.behindLauncher(found, options)) }
})

afterEach(async () => {
  Object.assign(how, { hold: false, launcher: false })
  for (const { child } of starts.splice(0)) child.stdout!.destroy()
  await cleanup()
})

// The files of the gits that run now with this text on their command line
async function gitsWith(text: string): Promise<string[]> {
  const { execFile } = await vi.importActual<{ execFile: typeof ExecFile }>('node:child_process')
  // Encoded, so no quote of it is read twice
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'git.exe\'" | ForEach-Object { [Console]::Out.WriteLine(($_.ExecutablePath, $_.CommandLine) -join "`t") }'
  const out = await new Promise<string>((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true },
      (err, stdout) => { if (err === null) resolve(stdout); else reject(err) })
  })
  return out.split(/\r?\n/).filter(line => line.includes(text)).map(line => line.split('\t')[0])
}

// The install the first git on the PATH belongs to, and a PATH of its cmd folder alone. In Git Bash that first git is the
// real one in ucrt64 or mingw64, so history given the whole PATH would meet no launcher
async function installed(): Promise<{ root: string, cmd: string }> {
  const found = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
  const above = path.dirname(path.dirname(found))
  const root = ['ucrt64', 'mingw64'].includes(path.basename(above).toLowerCase()) ? path.dirname(above) : above
  return { root, cmd: path.join(root, 'cmd') }
}

describe.skipIf(process.platform !== 'win32')('history on the Git for Windows installed', () => {
  it('runs the git in ucrt64 or mingw64 and never the launcher on the PATH', async () => {
    const { root, cmd } = await installed()
    const where = await place()
    await writeFile(path.join(where.notes, 'a.md'), 'one')
    const history = await started(where, { path: cmd })
    const commit = await commitOf(history, ['a.md'], 'first')
    expect(await ask(history, 'history.read', { path: 'a.md', commit })).toMatchObject({ text: 'one' })
    expect((await logOf(history, 'a.md')).map(({ message }) => message)).toEqual(['first'])
    const ran = [...new Set(starts.map(({ program }) => program.toLowerCase()))]
    expect(ran).toHaveLength(1)
    expect(['ucrt64', 'mingw64'].map(system => path.join(root, system, 'bin', 'git.exe').toLowerCase())).toContain(ran[0])
  }, LONG_TEST_BODY)

  // The launcher run as it is shows that the hold would tell: its git outlives the close
  it.each([{ launcher: false, left: 0 }, { launcher: true, left: 1 }])('leaves $left running after a close in the middle of one, launcher: $launcher', async ({ launcher, left }) => {
    how.launcher = launcher
    const { cmd } = await installed()
    const where = await place()
    await writeFile(path.join(where.notes, 'a.md'), 'x'.repeat(4 * 1024 * 1024))
    const history = await started(where, { path: cmd })
    const commit = await commitOf(history, ['a.md'])
    how.hold = true
    const reading = ask(history, 'history.read', { path: 'a.md', commit })
    const held = await vi.waitUntil(() => starts.find(({ args }) => args.includes('cat-file')), LONG_TEST_BODY)
    const marker = held.args.find(arg => arg.startsWith('--git-dir='))!
    // Its first bytes are here, so the git that writes them is at work and not only a launcher
    await vi.waitUntil(() => held.child.stdout!.readableLength > 0, LONG_TEST_BODY)
    expect(await gitsWith(marker)).toHaveLength(launcher ? 2 : 1)
    history.close()
    expect(await reading).toHaveProperty('refused')
    expect(await gitsWith(marker)).toHaveLength(left)
  }, LONG_TEST_BODY)
})
