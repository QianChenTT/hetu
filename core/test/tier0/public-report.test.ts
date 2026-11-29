import { describe, expect, it } from 'vitest'
import { publicMessage, publicPlaces, publicReport, timingLines } from './public-report.ts'
import { readBaseline, summarize } from './timing.ts'

const WITHHELD = 'message withheld, it may hold plugin text'

describe('a message in a public log', () => {
  it('keeps what the harness wrote', () => {
    for (const line of [
      'waited 30 s for the Welcome row',
      'waited 30 s for hetu://trusted/',
      'waited 60 s for start.lock',
      'main dropped the click on hetu://trusted/',
      'locator.click: Timeout 30000ms exceeded',
      'Test timed out in 120000ms',
      'expected +0 to be 1',
    ]) expect(publicMessage(`Error: ${line}${line.endsWith('lock') ? ', held by {"pid":1}' : ''}\n    at x`), line).toBe(line)
  })

  it('withholds page text, markup, frame paths and anything it doesn\'t know', () => {
    for (const line of [
      'expected \'a worker said this\' to be \'b\'',
      'expected [ \'row\' ] to deeply equal []',
      'the middle of the target hits div, outside the box of the frame hetu-plugin://x.views/page.html',
      'strict mode violation: locator resolved to 2 elements:\n 1) <div class="row">x</div>',
      'never saw the Confirm. The trusted window shows: Reads notes to list them',
      'waited 30 s for <b>the row</b>',
      'const secret = 1',
    ]) expect(publicMessage(`Error: ${line}`), line).toBe(WITHHELD)
  })

  it('cuts a page\'s text and a call log off a message it knows and keeps a system error\'s code alone', () => {
    expect(publicMessage('Error: pressed 3 times and never saw the install Confirm. The page shows: Reads notes')).toBe('pressed 3 times and never saw the install Confirm')
    expect(publicMessage('TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - <div class="row">x</div> intercepts')).toBe('locator.click: Timeout 10000ms exceeded')
    expect(publicMessage('Error: EPERM: operation not permitted, unlink plugin.js')).toBe(`${WITHHELD} (EPERM)`)
  })

  it('names places in hetu\'s own code alone, with / between names', () => {
    const stack = 'Error: x\n at f (file:///D:/a/hetu/hetu/hetu/core/test/tier0/state.ts:12:3)\n at D:\\a\\hetu\\hetu\\hetu\\core\\api\\keys.ts:4:1\n at hetu-plugin://links/dist/worker.js:9:9\n at /a/hetu-plugins/links/src/worker.ts:1:1'
    expect(publicPlaces(stack)).toEqual(['core/test/tier0/state.ts:12', 'core/api/keys.ts:4'])
  })
})

const file = (assertionResults: { fullName: string, status: string, failureMessages?: string[], duration?: number }[], status = 'passed', message = '') =>
  ({ testResults: [{ name: 'D:\\a\\hetu\\core\\test\\tier0\\journeys\\notes.real.test.ts', status, message, assertionResults }] })

describe('a pass in a public log', () => {
  it('prints each test and its failure with nothing but public text', () => {
    const { lines, problems } = publicReport(file([
      { fullName: 'opens', status: 'passed', duration: 1500 },
      { fullName: 'saves', status: 'failed', failureMessages: ['AssertionError: expected \'plugin words\' to be 1\n at /x/hetu/core/test/tier0/state.ts:7:1'] },
    ], 'failed'), false)
    expect(lines).toEqual(['journeys/notes.real.test.ts: 2 tests', '  passed: opens (1.5 s)', '  failed: saves (0.0 s)', `    ${WITHHELD}`, '      core/test/tier0/state.ts:7', '1 passed, 1 failed, 0 skipped'])
    expect(problems).toEqual(['1 failed'])
  })

  it('fails on a skipped test unless skips are allowed, on a file that failed to load and on no test at all', () => {
    const skipped = file([{ fullName: 'a', status: 'passed' }, { fullName: 'b', status: 'skipped' }, { fullName: 'c', status: 'pending' }])
    expect(publicReport(skipped, false).problems).toEqual(['2 skipped, so they checked nothing'])
    expect(publicReport(skipped, true).problems).toEqual([])
    expect(publicReport(file([], 'failed', 'plugin source here'), false)).toMatchObject({ lines: [expect.anything(), `  failed: the file, ${WITHHELD}`, expect.anything()], problems: ['journeys/notes.real.test.ts failed outside its tests', 'no test ran'] })
    expect(publicReport({ testResults: [] }, false).problems).toEqual(['no test ran'])
  })
})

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
