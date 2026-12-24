import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import setup from './e2e/build-first.ts'
import config from './e2e/vitest.config.ts'

// Node's process runner stands in, so no build runs and core/dist is left as it is
vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(execFileSync).mockReset()
})

describe('the build before the e2e tests', () => {
  it('runs the build of main.js from the repo root', () => {
    vi.stubEnv('HETU_E2E_APP', undefined)
    setup()
    const repo = path.join(import.meta.dirname, '..', '..')
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith(process.execPath, [path.join(repo, 'core', 'build', 'main.ts')], { cwd: repo, stdio: 'inherit' })
  })

  it('does nothing for a run of a packed build', () => {
    vi.stubEnv('HETU_E2E_APP', 'packed/hetu')
    setup()
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it('lets a failed build end the run', () => {
    vi.stubEnv('HETU_E2E_APP', undefined)
    vi.mocked(execFileSync).mockImplementation(() => { throw new Error('build failed') })
    expect(() => setup()).toThrow('build failed')
  })

  // Vitest runs a root globalSetup once a run, one named in a project would run beside it
  it('is named once for the whole run, by no project', () => {
    expect(config.test?.globalSetup).toEqual(['test/e2e/build-first.ts'])
    const projects = (config.test?.projects ?? []) as { test: { globalSetup?: string[] } }[]
    expect(projects.map(project => project.test.globalSetup)).toEqual([undefined, undefined])
  })
})
