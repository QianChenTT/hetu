import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fakeExec, harness } from './plugins-manager-fakes.ts'
import { CORE_ANSWER } from './waits.ts'

// The real paths of the run's notes folders as exec is handed them, with a folder on a drive that no longer answers

const drive = vi.hoisted(() => ({ silent: '', looks: 0, answers: [] as (() => void)[] }))

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    realpath: async (...args: Parameters<typeof real.realpath>) => {
      if (drive.silent !== '' && String(args[0]) === drive.silent) {
        drive.looks++
        await new Promise<void>(resolve => drive.answers.push(resolve))
      }
      return real.realpath(...args)
    },
  }
})

function answer(): void {
  drive.silent = ''
  for (const go of drive.answers.splice(0)) go()
}

afterEach(async () => {
  answer()
  drive.looks = 0
  await cleanup()
})

async function started() {
  const exec = fakeExec()
  const made = await harness({ modules: { exec } })
  await made.pluginsManager.start()
  const base = await realpath(made.base)
  const [work, school] = [path.join(base, 'work'), path.join(base, 'school')]
  for (const folder of [work, school]) await mkdir(folder)
  const pick = (folder: string) => made.pluginsManager.apply({ kind: 'luoshu.pick', folder })
  return { work, school, pick, exec, known: () => exec.views.at(-1)!.runFolders }
}

describe('a notes folder picked on a drive that doesn\'t answer', () => {
  it('holds up no change, is handed to exec as not known and by its real path once the drive answers', async () => {
    const { work, school, pick, exec, known } = await started()
    drive.silent = work
    await pick(work)
    await pick(school)
    await expect.poll(known, { timeout: CORE_ANSWER }).toEqual([null, null, school])
    const views = exec.views.length
    answer()
    await expect.poll(known, { timeout: CORE_ANSWER }).toEqual([work, work, school])
    expect(exec.views.length).toBeGreaterThan(views)
  })

  it('counts as known when it answered at its pick and stopped before it was left, on one look however often it is picked', async () => {
    const { work, school, pick, known } = await started()
    await pick(work)
    await expect.poll(known, { timeout: CORE_ANSWER }).toEqual([work])
    drive.silent = work
    for (const folder of [school, work, school, work, school]) await pick(folder)
    expect(known()).toHaveLength(11)
    await expect.poll(() => known().filter(folder => folder === null), { timeout: CORE_ANSWER }).toEqual([])
    expect(drive.looks).toBe(1)
  })
})
