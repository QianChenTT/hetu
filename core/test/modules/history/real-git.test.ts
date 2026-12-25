import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ask, cleanup, place, started } from './helpers.ts'

// Which program history starts, on any system: behindLauncher gives another program than the one found, as it does for
// Git for Windows' launcher, and each start is kept and none made
const { asked, ran } = vi.hoisted(() => ({ asked: [] as { found: string, outside: readonly string[] }[], ran: [] as { program: string, path: string | undefined }[] }))
vi.mock('../../../lib/clean-env.ts', async original => {
  const real = await original<typeof import('../../../lib/clean-env.ts')>()
  return {
    ...real,
    behindLauncher: async (found: string, { outside }: { outside: readonly string[] }) => {
      asked.push({ found, outside })
      return path.join(path.dirname(path.dirname(found)), 'mingw64', 'bin', path.basename(found))
    },
    runClean: async (program: string, _args: readonly string[], { env }: Parameters<typeof real.runClean>[2]) => {
      ran.push({ program, path: env.PATH })
      throw new Error('no program is started here')
    },
  }
})

afterEach(cleanup)

it('runs the git behind a launcher, with that git\'s folder first on its PATH and never one from the notes or data folder', async () => {
  const where = await place()
  const name = process.platform === 'win32' ? 'git.exe' : 'git'
  const [launcher, real] = [path.join(where.base, 'Git', 'cmd', name), path.join(where.base, 'Git', 'mingw64', 'bin', name)]
  await mkdir(path.dirname(launcher), { recursive: true })
  await writeFile(launcher, '', { mode: 0o755 })
  const history = await started(where, { path: path.dirname(launcher) })
  await ask(history, 'history.log', { path: 'a.md' })
  expect(asked).toEqual([{ found: launcher, outside: [where.dataDir, where.notes] }])
  expect(ran.map(each => [each.program, each.path?.split(path.delimiter)[0]])).toEqual([[real, path.dirname(real)]])
})
