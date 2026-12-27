import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DRIVEN_SHORT } from '../waits.ts'
import { publicReporters } from './cause-reporter.ts'
import { publicPlaces, publicReport, publicText, startLine, timingLines } from './public-report.ts'
import { readBaseline, summarize } from './timing.ts'

// The lines the runner would take as a command, read as its ActionCommand.TryParseV2 and TryParse read its output: a
// line ends at a carriage return or a newline, \`::\` counts at its start past any spaces and \`##[\` anywhere in it
const commands = (printed: readonly string[]) => printed.join('\n').split(/\r\n|\r|\n/).filter(line => line.trimStart().startsWith('::') || line.includes('##['))

describe('a message in a public log', () => {
  it('is printed whole, colour codes out and the stack\'s frames off its end', () => {
    const message = 'AssertionError: expected \u001b[31m\'a note said this\'\u001b[39m to be \'b\'\n    at hetu-plugin://x.views/page.js:1:1\nCall log:\n  - <div class="row">x</div>\n    at f (/x/a.ts:1:1)\n    at /x/b.ts:2:2'
    expect(publicText(message)).toEqual(['| AssertionError: expected \'a note said this\' to be \'b\'', '|     at hetu-plugin://x.views/page.js:1:1', '| Call log:', '|   - <div class="row">x</div>'])
  })

  it.each([
    '::error::x', '   ::add-mask::x', '\t\u00a0::stop-commands::x', 'a\r::error::x', 'a\r\n::warning::y', 'a\n::set-output name=x::y',
    '##[error]x', 'a page said ##[group]y', '###[error]x', '##[##[error]x', '#\u001b[31m#[error]x', '\u001b[0m::error::x', '| ::error::x',
  ])('holds no command the runner reads in %j', hostile => {
    const printed = publicText(`first\n${hostile}`)
    expect(printed.length).toBeGreaterThan(1)
    expect(commands(printed)).toEqual([])
    expect(printed.every(line => line.startsWith('| ') && !/[\r\n]/.test(line))).toBe(true)
  })

  it('cuts a long one by lines and by characters and says what it cut in one line', () => {
    const many = publicText(Array.from({ length: 100 }, (_, at) => `line ${at}`).join('\n'))
    expect(many).toHaveLength(61)
    expect(many.slice(-2)).toEqual(['| line 59', '| cut here, 40 more lines and 280 more characters'])
    expect(publicText('x'.repeat(10_000))).toEqual([`| ${'x'.repeat(6000)}`, '| cut here, 0 more lines and 4000 more characters'])
    expect(publicText(`${'x'.repeat(6000)}\nmore`)).toEqual([`| ${'x'.repeat(6000)}`, '| cut here, 1 more lines and 4 more characters'])
    expect(publicText(Array<string>(60).fill('x'.repeat(100)).join('\n'))).toHaveLength(60)
  })

  it('names places in hetu\'s own code alone, with / between names', () => {
    const stack = 'Error: x\n at f (file:///D:/a/hetu/hetu/hetu/core/test/tier0/state.ts:12:3)\n at D:\\a\\hetu\\hetu\\hetu\\core\\api\\keys.ts:4:1\n at hetu-plugin://links/dist/worker.js:9:9\n at /a/hetu-plugins/links/src/worker.ts:1:1'
    expect(publicPlaces(stack)).toEqual(['core/test/tier0/state.ts:12', 'core/api/keys.ts:4'])
  })
})

const file = (assertionResults: { fullName: string, status: string, failureMessages?: string[], duration?: number, meta?: { causes?: (string | null)[] } }[], status = 'passed', message = '') =>
  ({ testResults: [{ name: 'D:\\a\\hetu\\core\\test\\tier0\\journeys\\notes.real.test.ts', status, message, assertionResults }] })

describe('a pass in a public log', () => {
  it('prints each test and, for a failure, its message and where it stands', () => {
    const { lines, problems } = publicReport(file([
      { fullName: 'opens', status: 'passed', duration: 1500 },
      { fullName: 'saves', status: 'failed', failureMessages: ['AssertionError: expected \'plugin words\' to be 1\n at /x/hetu/core/test/tier0/state.ts:7:1'] },
    ], 'failed'), false)
    expect(lines).toEqual(['journeys/notes.real.test.ts: 2 tests', '  passed: opens (1.5 s)', '  failed: saves (0.0 s)', '    | AssertionError: expected \'plugin words\' to be 1', '      core/test/tier0/state.ts:7', '1 passed, 1 failed, 0 skipped'])
    expect(problems).toEqual(['1 failed'])
  })

  it('prints each error\'s cause after it, and no line of a message, a cause or a file is a command or a line of its own', () => {
    const forged = '12 passed, 0 failed, 0 skipped\r::error::x\nproblem: ##[error]y'
    const failed = publicReport(file([{ fullName: 'a', status: 'failed', failureMessages: ['Error: first', `Error: ${forged}`], meta: { causes: [null, forged] } }], 'failed'), false)
    const printed = ['| 12 passed, 0 failed, 0 skipped', '| ::error::x', '| problem: ## [error]y']
    expect(failed.lines.slice(2, -1)).toEqual([
      '    | Error: first', `    | Error: ${printed[0]!.slice(2)}`, ...printed.slice(1).map(line => `    ${line}`), '    caused by:', ...printed.map(line => `    ${line}`),
    ])
    const unloaded = publicReport(file([], 'failed', forged), false)
    expect(commands([...failed.lines, ...unloaded.lines])).toEqual([])
    expect(unloaded.lines.slice(2, -1)).toEqual(printed.map(line => `    ${line}`))
  })

  it('fails on a skipped test unless skips are allowed, on a file that failed to load and on no test at all', () => {
    const skipped = file([{ fullName: 'a', status: 'passed' }, { fullName: 'b', status: 'skipped' }, { fullName: 'c', status: 'pending' }])
    expect(publicReport(skipped, false).problems).toEqual(['2 skipped, so they checked nothing'])
    expect(publicReport(skipped, true).problems).toEqual([])
    expect(publicReport(file([], 'failed', 'plugin source here'), false)).toMatchObject({ lines: [expect.anything(), '  failed: the file', '    | plugin source here', expect.anything()], problems: ['journeys/notes.real.test.ts failed outside its tests', 'no test ran'] })
    expect(publicReport({ testResults: [] }, false).problems).toEqual(['no test ran'])
  })
})

// vitest's own run, so an update that stops keeping what the reporter adds shows here
it('gets an error\'s cause out of vitest\'s report of a real run', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hetu-report-'))
  try {
    await writeFile(path.join(root, 'a.test.js'), 'test(\'a\', () => { throw new Error(\'the outer words\', { cause: new Error(\'the inner words\') }) })\n')
    const report = path.join(root, 'report.json')
    const vitest = path.join(import.meta.dirname, '..', '..', '..', 'node_modules', 'vitest', 'vitest.mjs')
    spawnSync(process.execPath, [vitest, 'run', '--root', root, '--globals', ...publicReporters(report)], { cwd: root, encoding: 'utf8', timeout: DRIVEN_SHORT })
    const { lines } = publicReport(JSON.parse(await readFile(report, 'utf8')) as Parameters<typeof publicReport>[0], false)
    expect(lines).toEqual(expect.arrayContaining(['    | Error: the outer words', '    caused by:', '    | the inner words']))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, DRIVEN_SHORT)

it('says a timing with no baseline judged nothing', async () => {
  const machine = { freeGb: 6, load: 4, others: 2 }
  const samples = [100, 300, 200].map(ready => ({ kind: 'cold' as const, ms: { ready, shown: 1, editor: 1, firstNote: 1, quit: 1 }, quitTotalMs: 1, stoppingMs: 1, before: machine, after: machine, othersRose: false }))
  const baseline = await readBaseline('none')
  expect(baseline).toEqual({ status: 'pending' })
  const lines = timingLines({ baseline, samples, summary: summarize(samples) })
  expect(lines[0]).toBe('timing, a report only: no baseline is set here, so nothing was judged')
  expect(lines[1]).toBe('  cold.ready: median 200 ms, slowest 300, spread 200 (100, 300, 200)')
  expect(lines.at(-1)).toBe('  3 samples, least free memory before one 6.0 GB')
})

it('says how long the plugins took to start, naming only what is a plugin id', () => {
  const starts = [{ plugin: 'links', ms: 200 }, { plugin: 'hidden-marks', ms: 9100 }, { plugin: 'My secret note', ms: 5001 }, { plugin: 'search', ms: 100 }]
  expect(startLine(starts)).toBe('plugin starts: 4, median 5001 ms, 99% under 9100, over 5 s 2, slowest hidden-marks 9100, a plugin 5001, links 200')
  expect(startLine([])).toBe('plugin starts: none recorded')
})
