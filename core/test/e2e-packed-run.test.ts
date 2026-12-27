import { existsSync, globSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Which end to end files each run holds: npm run test:e2e every one, npm run test:e2e:packaged all but the ones the
// config names in NOT_PACKED

const core = path.join(import.meta.dirname, '..')
const files = globSync('test/e2e/**/*.test.ts', { cwd: core }).map(file => file.split(path.sep).join('/')).sort()

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

// The config as a run of this app loads it, undefined the built one, with the files its projects run, one entry for
// each project that runs a file
async function loaded(app: string | undefined) {
  vi.stubEnv('HETU_E2E_APP', app)
  vi.resetModules()
  const { default: config, NO_RETRY, NOT_PACKED } = await import('./e2e/vitest.config.ts')
  // Either on the whole run would take files or cases from every project
  expect([config.test?.exclude, config.test?.testNamePattern]).toEqual([undefined, undefined])
  const projects = (config.test?.projects ?? []) as { test: { include: string[], exclude?: string[] } }[]
  const matches = (file: string, globs: string[] = []) => globs.some(glob => path.matchesGlob(file, glob))
  const ran = projects.flatMap(({ test }) => files.filter(file => matches(file, test.include) && !matches(file, test.exclude)))
  return { ran: ran.sort(), NO_RETRY, notPacked: Object.entries(NOT_PACKED) }
}

describe('the end to end files', () => {
  it('all run on the built app, each once', async () => {
    expect(files.length).toBeGreaterThan(0)
    expect((await loaded(undefined)).ran).toEqual(files)
  })

  it('all run on the packed app too, but for the ones named', async () => {
    const { ran, notPacked } = await loaded('packed/hetu')
    const named = notPacked.map(([file]) => file)
    expect(named.length).toBeGreaterThan(0)
    expect(ran).toEqual(files.filter(file => !named.includes(file)))
  })

  it('named are files that exist, each with a reason and none of NO_RETRY', async () => {
    const { NO_RETRY, notPacked } = await loaded(undefined)
    for (const [file, why] of notPacked) {
      expect(existsSync(path.join(core, file)), file).toBe(true)
      expect(why.trim(), file).not.toBe('')
      expect(NO_RETRY, file).not.toContain(file)
    }
  })
})
