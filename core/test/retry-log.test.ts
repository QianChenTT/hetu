import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RetryLog, retryLines, summaryLines } from './e2e/retry-log.ts'

// The retry stopgap of EP-23.3.6: vitest retries a failed e2e test once on CI only, and this reporter names each test
// that needed it. The shapes below are the parts of vitest's TestModule and TestCase the reporter reads

type Attempt = { state: string; errors?: { message: string }[] }
const test = (fullName: string, attempts: Attempt[], state = attempts.at(-1)!.state) => ({
  fullName,
  result: () => ({ state }),
  attempts: () => attempts,
  diagnostic: () => ({ retryCount: attempts.length - 1 }),
})
const module = (relativeModuleId: string, tests: ReturnType<typeof test>[]) => ({
  relativeModuleId,
  children: { allTests: () => tests },
})
const failed = (...messages: string[]): Attempt => ({ state: 'failed', errors: messages.map(message => ({ message })) })
const passed: Attempt = { state: 'passed' }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('the e2e config', () => {
  // The value the config writes into each project for the environment it is loaded in
  const configFor = async (ci: string | undefined) => {
    vi.stubEnv('CI', ci)
    vi.resetModules()
    const { default: config, NO_RETRY } = await import('./e2e/vitest.config.ts')
    const projects = (config.test?.projects ?? []) as { test: { name: string; retry: number; include: string[] }}[]
    const retry = (name: string) => projects.find(project => project.test.name === name)!.test.retry
    return { retried: retry('retried'), trustPath: retry('trust-path'), NO_RETRY, projects }
  }

  it('retries once on CI and never on a local run', async () => {
    expect((await configFor('true')).retried).toBe(1)
    expect((await configFor('1')).retried).toBe(1)
    for (const ci of [undefined, '', 'false', '0']) expect((await configFor(ci)).retried).toBe(0)
  })

  it('never retries the trust path files, on CI or off', async () => {
    for (const ci of ['true', undefined]) {
      const { trustPath, projects, NO_RETRY } = await configFor(ci)
      expect(trustPath).toBe(0)
      expect(projects.find(project => project.test.name === 'trust-path')!.test.include).toEqual(NO_RETRY)
    }
  })

  it('names only files that exist', async () => {
    const { NO_RETRY } = await configFor(undefined)
    expect(NO_RETRY.length).toBeGreaterThan(0)
    for (const file of NO_RETRY) expect(existsSync(path.join(import.meta.dirname, '..', file)), file).toBe(true)
  })

  it('reports to the job log and the summary', async () => {
    const { default: config } = await import('./e2e/vitest.config.ts')
    const { RetryLog: Fresh } = await import('./e2e/retry-log.ts')
    expect(config.test?.reporters).toEqual(expect.arrayContaining(['default', expect.any(Fresh)]))
  })
})

describe('retryLines', () => {
  it('names a test that passed on its second try with its file and the error of the first', () => {
    const lines = retryLines([module('test/e2e/notes-moved.test.ts', [test('notes moved > offers theirs again', [failed('timed out'), passed])])])
    expect(lines).toEqual([{ outcome: 'retried and passed', test: 'notes moved > offers theirs again', file: 'test/e2e/notes-moved.test.ts', errors: ['timed out'] }])
  })

  it('names a test that failed both tries as such, with the error of each', () => {
    const lines = retryLines([module('test/e2e/ui.test.ts', [test('focus', [failed('first'), failed('second')])])])
    expect(lines.map(line => [line.outcome, line.errors])).toEqual([['retried and failed again', ['first', 'second']]])
  })

  it('counts every error of an attempt, showing the first', () => {
    const [line] = retryLines([module('a', [test('t', [failed('one', 'two', 'three'), passed])])])
    expect(line.errors).toEqual(['one (and 2 more)'])
  })

  it('keeps a long error to 300 characters on one line', () => {
    const [line] = retryLines([module('a', [test('t', [failed(`${'x'.repeat(400)}\nnext line`), passed])])])
    expect(line.errors[0]).toHaveLength(300)
    expect(line.errors[0]).not.toContain('\n')
  })

  it('writes nothing for tests that passed or failed without a retry', () => {
    expect(retryLines([module('test/e2e/a.test.ts', [test('ok', [passed]), test('red', [failed('x')])])])).toEqual([])
  })
})

describe('summaryLines', () => {
  it('escapes backticks, pipes and line breaks of an error for Markdown', () => {
    const lines = retryLines([module('a', [test('t', [failed('expected `a|b`\r\nto be *c*'), passed])])])
    const [text] = summaryLines(lines)
    expect(text).toBe('- retried and passed: t (a): expected \\`a\\|b\\` to be \\*c\\*')
  })
})

describe('RetryLog', () => {
  const modules = [module('test/e2e/a.test.ts', [test('flaky', [failed('boom'), passed])])]

  it('prints the lines to the job log, and appends them to the job summary when GITHUB_STEP_SUMMARY is set', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'retry-log-'))
    try {
      const summary = path.join(dir, 'summary.md')
      vi.stubEnv('GITHUB_STEP_SUMMARY', summary)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      new RetryLog().onTestRunEnd(modules)
      expect(log).toHaveBeenCalledWith('retried and passed: flaky (test/e2e/a.test.ts): boom')
      expect(readFileSync(summary, 'utf8')).toBe('### Retried e2e tests\n\n- retried and passed: flaky (test/e2e/a.test.ts): boom\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prints only to the log when there is no summary file', () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    new RetryLog().onTestRunEnd(modules)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when no test was retried', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'retry-log-'))
    try {
      const summary = path.join(dir, 'summary.md')
      vi.stubEnv('GITHUB_STEP_SUMMARY', summary)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      new RetryLog().onTestRunEnd([module('a', [test('ok', [passed])])])
      expect(log).not.toHaveBeenCalled()
      expect(existsSync(summary)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
