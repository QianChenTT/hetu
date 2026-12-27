import { describe, expect, it } from 'vitest'
import { publicMessage, publicPlaces, publicReport, startLine, timingLines } from './public-report.ts'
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

  it('withholds every line shaped like the words for focus that holds any other word', () => {
    const page = 'in the editor page on nothing in it'
    const said = ({ where = page, window = 'no window of hetu', log = 'hetu logged no frame.focus-taken', before = '', after = '' }) =>
      `${before}D-746: focus is ${where}, the system has it in ${window}, ${log}${after}: expected 'x' to be 'y'`
    expect(publicMessage(`AssertionError: ${said({})}`)).toBe(said({}).split(': expected')[0])
    const hostile = [
      'D-746: focus is my private words, hetu logged no frame.focus-taken: expected 1 to be 2',
      said({ where: 'my private words' }),
      said({ where: 'in the editor page on my private words' }),
      said({ where: 'in a frame of my private words' }),
      said({ where: 'in a frame of ../private' }),
      said({ where: 'in a frame of Private' }),
      said({ where: 'in /home/private/a.md' }),
      said({ where: `${page}, my private words` }),
      said({ window: 'a window of private words' }),
      said({ log: 'hetu logged private words' }),
      said({ log: 'hetu logged frame.focus-taken for my private words' }),
      said({ log: 'hetu logged frame.focus-taken for links, my private words' }),
      said({ log: 'hetu logged frame.focus-taken for C:\\private\\a.md' }),
      said({ log: 'hetu\'s log could not be read, private words' }),
      said({ before: 'private words ' }),
      said({ after: ' private words' }),
      said({ after: ', private-words' }),
      said({ where: `${page}\nprivate words` }),
      said({ after: '\nprivate words' }),
      said({}).split(': expected')[0]!,
    ]
    expect(hostile.filter(line => publicMessage(`AssertionError: ${line}`) !== WITHHELD)).toEqual([])
  })

  it('prints a whole line on typed text that did not land and nothing of a line with any other word', () => {
    const focus = 'D-746: focus is in the editor page on nothing in it, the system has it in no window of hetu, hetu logged no frame.focus-taken'
    const amounts = [
      'no read of the note finished', 'another note is in front', 'the note could not be read', 'none of 7 characters',
      'all 7 characters, but the wait gave up all the same', 'the note grew by 3 of 7 characters',
      'the note changed by -12 characters, not as the 7 typed',
    ]
    for (const amount of amounts) {
      for (const line of [amount, `${amount}, and the last read failed`, `${amount}; ${focus}`].map(end => `the typed text did not land: ${end}`)) {
        expect(publicMessage(`Error: ${line}\n    at x`), line).toBe(line)
      }
    }
    const hostile = [
      'my private words', 'none of my characters', 'none of 7 characters of private words', 'none of 7 characters; private words',
      'none of 7 characters, private words', `none of 7 characters; ${focus}, private words`, `none of 7 characters; ${focus}: private words`,
      `none of 7 characters private words; ${focus}`, 'the note grew by /home/private/a.md of 7 characters',
    ]
    expect(hostile.filter(end => publicMessage(`Error: the typed text did not land: ${end}`) !== WITHHELD)).toEqual([])
  })

  it('cuts a page\'s text and a call log off a message it knows and keeps a system error\'s code alone', () => {
    expect(publicMessage('Error: pressed 3 times and never saw the install Confirm. The page shows: Reads notes')).toBe('pressed 3 times and never saw the install Confirm')
    expect(publicMessage('TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - <div class="row">x</div> intercepts')).toBe('locator.click: Timeout 10000ms exceeded')
    expect(publicMessage('Error: EPERM: operation not permitted, unlink plugin.js')).toBe(`${WITHHELD} (EPERM)`)
  })

  it('names the system call of a file error, one of its own list and nothing of the path', () => {
    for (const [line, said] of [
      ["EBUSY: resource busy or locked, unlink 'C:\\Users\\x\\plugin.js'", 'EBUSY, unlink'],
      ["ENOTEMPTY: directory not empty, rmdir '/tmp/x'", 'ENOTEMPTY, rmdir'],
      ["EXDEV: cross-device link not permitted, rename '/a' -> '/b'", 'EXDEV, rename'],
      ['EISDIR: illegal operation on a directory, read', 'EISDIR, read'],
    ]) expect(publicMessage(`Error: ${line}`), line).toBe(`${WITHHELD} (${said})`)
  })

  it('keeps a word that is no known call, or one a plugin\'s text could put elsewhere, out', () => {
    for (const line of [
      "EBUSY: resource busy or locked, secret 'x'",
      "EBUSY: resource busy or locked, constructor 'x'",
      'EBUSY: resource busy or locked, unlink my secret note',
      "EBUSY: my Secret: text, unlink 'x'",
      "EBUSY: resource busy or locked, unlinksecret 'x'",
      "a note said EBUSY: resource busy or locked, unlink 'x'",
    ]) expect(publicMessage(`Error: ${line}`), line).toBe(`${WITHHELD} (EBUSY)`)
    expect(publicMessage("Error: resource busy or locked, unlink 'x'")).toBe(WITHHELD)
  })

  it('prints a code of its own lists and no other word shaped like one', () => {
    for (const code of ['ESECRETWORD', 'ERR_MY_NOTE', 'EDITOR', 'ERR_BLOCKED_BY_CLIENT_SECRET']) {
      expect(publicMessage(`Error: ${code}: a note said this`), code).toBe(WITHHELD)
      expect(publicMessage(`Error: a note said ${code}, then more`), code).toBe(WITHHELD)
    }
    for (const code of ['ENOENT', 'E2BIG', 'ENOTFOUND', 'ERR_CONNECTION_REFUSED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_NAME_NOT_RESOLVED', 'ERR_HTTP_REQUEST_TIMEOUT']) {
      expect(publicMessage(`Error: page.goto: net::${code} at hetu-plugin://x.views/page.html`), code).toBe(`${WITHHELD} (${code})`)
    }
    expect(publicMessage('Error: ESECRETWORD, then EPERM: no')).toBe(`${WITHHELD} (EPERM)`)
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

it('says how long the plugins took to start, naming only what is a plugin id', () => {
  const starts = [{ plugin: 'links', ms: 200 }, { plugin: 'hidden-marks', ms: 9100 }, { plugin: 'My secret note', ms: 5001 }, { plugin: 'search', ms: 100 }]
  expect(startLine(starts)).toBe('plugin starts: 4, median 5001 ms, 99% under 9100, over 5 s 2, slowest hidden-marks 9100, a plugin 5001, links 200')
  expect(startLine([])).toBe('plugin starts: none recorded')
})
