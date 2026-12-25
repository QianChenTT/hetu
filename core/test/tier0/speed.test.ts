import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CORE_ANSWER } from '../waits.ts'
import { slowRunnerReason } from './speed.ts'

const ci = { GITHUB_ACTIONS: 'true' }

describe('the runner speed check', () => {
  it('passes the usual stage and the slowest a healthy runner took', () => {
    for (const seconds of [1.6, 2.3, 4.8]) expect(slowRunnerReason(seconds, 'win32', ci)).toBeNull()
    for (const seconds of [2.1, 3.3, 6.3]) expect(slowRunnerReason(seconds, 'darwin', ci)).toBeNull()
  })

  it('refuses a runner past 3 times the usual, naming what it took, the usual and the mark', () => {
    expect(slowRunnerReason(8, 'win32', ci)).toMatch(/took 8\.0 s, usually 1\.6 s .* the mark is 4\.8 s/)
    expect(slowRunnerReason(6.4, 'darwin', ci)).toMatch(/took 6\.4 s, usually 2\.1 s .* the mark is 6\.3 s/)
  })

  it('judges nothing off a GitHub runner or on a system with no usual', () => {
    expect(slowRunnerReason(60, 'win32', {})).toBeNull()
    expect(slowRunnerReason(60, 'linux', ci)).toBeNull()
  })
})

// scripts/tier0.ts itself, on a machine whose clock says 8 s when the stage is done and 60 s once packed, with the pack
// and the build stamp stood in so nothing is packed or written. The clock moves, so a time read after the pack shows
const faked = `
import { registerHooks } from 'node:module'
globalThis.clock = 8
process.uptime = () => globalThis.clock
const fakes = {
  '/core/build/package.ts': 'export async function packageHetu(kind, staged) { if (process.env.FAKE_SILENT !== "1") staged?.(); globalThis.clock = 60 }',
  '/core/test/tier0/provenance.ts': 'export const treeState = () => ({}); export const stampBuild = () => { throw new Error("the run went on") }; export const readBuildStamp = stampBuild, checkReuse = stampBuild, buildLine = stampBuild',
}
registerHooks({ load(url, context, next) {
  const found = Object.keys(fakes).find(end => url.endsWith(end))
  return found === undefined ? next(url, context) : { format: 'module', source: fakes[found], shortCircuit: true }
} })`

function runTier0(env: NodeJS.ProcessEnv = {}) {
  const script = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'tier0.ts')
  const run = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(faked)}`, script, '--public-log'], {
    encoding: 'utf8', env: { ...process.env, ...ci, ...env }, timeout: CORE_ANSWER,
  })
  return { status: run.status, output: `${run.stdout}${run.stderr}` }
}

it.runIf(process.platform !== 'linux')('ends a tier 0 run on a slow runner with one failure naming the measured and the usual time', () => {
  const { status, output } = runTier0()
  expect(output.match(/^::error::.*$/gm)).toEqual([expect.stringMatching(/too slow to judge hetu.* took 8\.0 s, usually (?:1\.6|2\.1) s/)])
  expect(output).not.toMatch(/the run went on|tier 0 run folder/)
  expect(status).toBe(1)
})

it('fails a tier 0 run whose pack never says its first stage is done', () => {
  const { status, output } = runTier0({ FAKE_SILENT: '1' })
  expect(output).toMatch(/the runner was not timed/)
  expect(output).not.toMatch(/the run went on|tier 0 run folder/)
  expect(status).toBe(1)
})
