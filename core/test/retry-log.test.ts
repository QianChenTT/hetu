import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import e2e from './e2e/vitest.config.ts'
import { RetryLog, retryFor, retryLines } from './e2e/retry-log.ts'

// The retry stopgap of EP-23.3.6: vitest retries a failed e2e test once on CI only, and this reporter names each test
// that needed it. The shapes below are the parts of vitest's TestModule and TestCase the reporter reads

type Attempt = { state: 'passed' | 'failed'; errors?: { message: string }[] }
const test = (fullName: string, attempts: Attempt[], state = attempts.at(-1)!.state) => ({
  fullName,
  result: () => ({ state }),
  attempts: () => attempts,
  diagnostic: () => ({ retryCount: attempts.length - 1 }),
})
const module = (relativeModuleId: string, tests: ReturnType<typeof test>[]) => ({
  relativeModuleId,
  children: { allTests: function* () { yield* tests } },
})
const failed = (message: string): Attempt => ({ state: 'failed', errors: [{ message }] })
const passed: Attempt = { state: 'passed' }

describe('retryFor', () => {
  it('retries once on CI and never on a local run', () => {
    expect(retryFor({ CI: 'true' })).toBe(1)
    expect(retryFor({ CI: '1' })).toBe(1)
    for (const CI of ['', 'false', '0']) expect(retryFor({ CI })).toBe(0)
    expect(retryFor({})).toBe(0)
  })

  it('is what the e2e config sets for the environment it runs in', () => {
    expect(e2e.test?.retry).toBe(retryFor(process.env))
    expect(e2e.test?.reporters).toEqual(expect.arrayContaining(['default', expect.any(RetryLog)]))
  })
})

describe('retryLines', () => {
  it('names a test that passed on its second try with its file and the error of the first', () => {
    const lines = retryLines([module('test/e2e/notes-moved.test.ts', [test('notes moved > offers theirs again', [failed('timed out\nsecond line'), passed])])] as never)
    expect(lines).toEqual(['retried and passed: notes moved > offers theirs again (test/e2e/notes-moved.test.ts): timed out'])
  })

  it('names a test that failed both tries as such, with the error of each', () => {
    const lines = retryLines([module('test/e2e/ui.test.ts', [test('focus', [failed('first'), failed('second')])])] as never)
    expect(lines).toEqual(['retried and failed again: focus (test/e2e/ui.test.ts): first, then second'])
  })

  it('writes nothing for tests that passed or failed without a retry', () => {
    const lines = retryLines([module('test/e2e/a.test.ts', [test('ok', [passed]), test('red', [failed('x')])])] as never)
    expect(lines).toEqual([])
  })
})

describe('RetryLog', () => {
  const run = (env: NodeJS.ProcessEnv, modules: unknown[]) => {
    const out: string[] = []
    new RetryLog(env, line => out.push(line)).onTestRunEnd(modules as never)
    return out
  }
  const modules = [module('test/e2e/a.test.ts', [test('flaky', [failed('boom'), passed])])]

  it('prints the lines to the job log, and appends them to the job summary when GITHUB_STEP_SUMMARY is set', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'retry-log-'))
    try {
      const summary = path.join(dir, 'summary.md')
      const out = run({ GITHUB_STEP_SUMMARY: summary }, modules)
      expect(out.join('\n')).toContain('retried and passed: flaky (test/e2e/a.test.ts): boom')
      const text = readFileSync(summary, 'utf8')
      expect(text).toContain('Retried e2e tests')
      expect(text).toContain('flaky')
      expect(text).toContain('boom')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prints only to the log when there is no summary file', () => {
    expect(run({}, modules)).not.toEqual([])
  })

  it('writes nothing when no test was retried', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'retry-log-'))
    try {
      const summary = path.join(dir, 'summary.md')
      expect(run({ GITHUB_STEP_SUMMARY: summary }, [module('a', [test('ok', [passed])])])).toEqual([])
      expect(() => readFileSync(summary, 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
