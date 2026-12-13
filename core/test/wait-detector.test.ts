import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { testFiles, unexplained, waitsIn } from './wait-detector.ts'

// A wait takes its time from waits.ts, or carries a comment saying why its number is that number. What counts as a wait
// is in wait-detector.ts. The waits already there when the check began, and those a wider rule found later (a
// setInterval, a wait through a local const), are held in waits-baseline.json, a count per file: a file may not gain
// one, and a file whose count dropped must lower its line, so the list only shrinks (EP-23.3.4 empties it)
//
// The failure prints each file's count as its baseline line, ready to paste. To write the whole baseline from what the
// detector finds instead of editing it by hand, run this test once with WAITS_BASELINE_WRITE=1 and read the diff

const repo = path.join(import.meta.dirname, '..', '..')
const baselineFile = 'core/test/waits-baseline.json'
const baseline: Record<string, number> = JSON.parse(readFileSync(path.join(repo, baselineFile), 'utf8'))
const writeBaseline = process.env.WAITS_BASELINE_WRITE === '1'

const waitsWord = (count: number) => `${count} ${count === 1 ? 'wait' : 'waits'}`
const baselineLine = (file: string, count: number) => `"${file}": ${count},`

// The baseline file as the detector's finds make it: a count per file, files in order
export function baselineOf(found: Record<string, unknown[]>): string {
  const counts: Record<string, number> = {}
  for (const file of Object.keys(found).sort()) counts[file] = found[file].length
  return `${JSON.stringify(counts, null, 2)}\n`
}

// What fails: a file with more bare waits than its baseline says, and a baseline line that is too high or names no file
export function waitProblems(found: Record<string, { line: number, text: string }[]>, held: Record<string, number>, files: readonly string[]): string[] {
  const problems: string[] = []
  for (const [file, waits] of Object.entries(found)) {
    const allowed = held[file] ?? 0
    if (waits.length > allowed) {
      const lines = waits.map(each => `  ${file}:${each.line} ${each.text}`).join('\n')
      problems.push(`${file} has ${waitsWord(waits.length)} with a bare number, its baseline holds ${allowed}. Take the time from waits.ts or say why the number is that number in a comment on its line or above it. If it must stay for now, its baseline line in ${baselineFile} is ${baselineLine(file, waits.length)}\n${lines}`)
    }
  }
  for (const [file, count] of Object.entries(held)) {
    const now = found[file]?.length ?? 0
    if (!files.includes(file)) problems.push(`${baselineFile} lists ${file}, which is not a test file any more: remove its line`)
    else if (now < count) problems.push(`${file} has ${waitsWord(now)} with a bare number and its baseline holds ${count}: ${now === 0 ? 'remove its line' : `lower its line to ${baselineLine(file, now)}`} in ${baselineFile}`)
  }
  return problems
}

describe('the waits with a bare number', () => {
  it('reads the tests folder and the vitest config', () => {
    const files = testFiles(repo)
    for (const config of ['core/vitest.config.ts', ...['e2e', 'installed', 'look', 'packaged', 'tier0'].map(dir => `core/test/${dir}/vitest.config.ts`)]) expect(files).toContain(config)
    expect(files).toContain('core/test/e2e/helpers.ts')
    expect(files).toContain('core/test/hold.ts')
    expect(files.filter(file => file.includes('/fixtures/'))).toEqual([])
  })

  it('has no wait with a bare number beyond the baseline, and the baseline only shrinks', () => {
    const found = unexplained(repo)
    if (writeBaseline) writeFileSync(path.join(repo, baselineFile), baselineOf(found))
    const held: Record<string, number> = writeBaseline ? JSON.parse(baselineOf(found)) : baseline
    expect(waitProblems(found, held, testFiles(repo))).toEqual([])
  })
})

describe('the wait check itself', () => {
  const at = 'core/test/planted.test.ts'
  const bare = (source: string) => waitsIn(at, source).filter(each => each.why === null || each.why.length < 10)
  const why = 'the fake clock ticks once a second, so this takes two ticks'

  it.each([
    ['a sleep', 'await sleep(500)'],
    ['setTimeout with its callback', 'await new Promise(resolve => setTimeout(resolve, 1000))'],
    ['setTimeout from node:timers/promises', 'await setTimeout(250)'],
    ['a member call', 'await page.waitForTimeout(300)'],
    ['an until with a limit', 'await until(() => ready(), 5000)'],
    ['an until with a message and a limit', "await until(() => ready(), 'it is ready', 5_000)"],
    ['a pollUntil with a bare number as its timeout', 'await pollUntil(() => ready(), { timeout: 5000, interval: 50 })'],
    ['a pollUntil with a number after its check', 'await pollUntil(() => ready(), 5000)'],
    ['vi.waitFor with a number', 'await vi.waitFor(() => ready(), 3000)'],
    ['a Playwright timeout', "await page.locator('p').waitFor({ timeout: 2000 })"],
    ['a vi.waitFor timeout', 'await vi.waitFor(() => ready(), { timeout: 1000, interval: 20 })'],
    ['a vitest config limit', 'export default { test: { testTimeout: 20_000, hookTimeout: 30_000 } }'],
    ['a test limit', "it('does it', async () => { await go() }, 15_000)"],
    ['a hook limit', 'beforeAll(async () => { await go() }, 60_000)'],
    ['a limit on a chained describe', "describe.runIf(onWindows)('it', () => {}, 30_000)"],
    ['a limit on a chained it', "it.skipIf(slow)('does it', async () => {}, 9000)"],
    ['a sum of numbers', 'await sleep(2 * 1000)'],
    ['a tick', 'await tick(2000)'],
    ['a later', 'await later(40)'],
    ['a wait', 'await wait(1000)'],
    ['a pause', 'await pause(300)'],
    ['a deadline from Date.now', 'const end = Date.now() + 5000'],
    ['a deadline from performance.now', 'const end = performance.now() + 2 * 1000'],
    ['a deadline with the number first', 'const end = 3000 + Date.now()'],
    ['a sleep through an arrow helper of the file', 'const nap = (ms) => new Promise(resolve => setTimeout(resolve, ms))\nawait nap(700)'],
    ['a sleep through a function helper of the file', 'async function nap(ms) { await new Promise(resolve => setTimeout(resolve, ms)) }\nawait nap(700)'],
    ['a helper that scales its parameter', 'function nap(ms) { setTimeout(() => {}, ms * 2) }\nnap(700)'],
    ['a helper that takes the time second', "function pace(label, ms) { setTimeout(() => {}, ms) }\npace('a', 300)"],
    ['a setInterval sleep', 'setInterval(() => poke(), 500)'],
    ['a setInterval from node:timers/promises', 'for await (const tick of setInterval(250)) poke(tick)'],
    ['a sleep through a local constant', 'const HALF = 500\nawait new Promise(resolve => setTimeout(resolve, HALF))'],
    ['a setInterval through a local constant', 'const EVERY = 2 * 100\nsetInterval(() => poke(), EVERY)'],
    ['a constant of a function body', 'async function go() {\n  const HALF = 500\n  await sleep(HALF)\n}'],
    ['a poll limit through a local constant', 'const LONG = 5000\nawait until(() => ready(), LONG)'],
    ['a helper called with a local constant', 'const nap = (ms) => new Promise(resolve => setTimeout(resolve, ms))\nconst HALF = 500\nawait nap(HALF)'],
    ['a top-level constant that a function only shadows by a parameter', 'const HALF = 500\nfunction other(HALF) { return HALF }\nawait sleep(HALF)'],
    ['a top-level constant that a function only shadows by a let', 'const HALF = 500\nfunction other() { let HALF = pick(); return HALF }\nawait sleep(HALF)'],
    ['a top-level constant used in a function that does not declare it', 'const HALF = 500\nfunction other(LONG) { return sleep(HALF) }'],
    ['a constant named in a shorthand limit', "const timeout = 2000\nawait page.locator('p').waitFor({ timeout })"],
    ['a constant named in a shorthand limit of a block', "function go() {\n  const timeout = 2000\n  return page.locator('p').waitFor({ timeout })\n}"],
  ])('finds %s', (_name, source) => {
    expect(bare(source)).toHaveLength(source.includes('hookTimeout') ? 2 : 1)
  })

  it('finds the same constant in two scopes with equal values at each use', () => {
    expect(bare('function a() { const HALF = 500; return sleep(HALF) }\nfunction b() { const HALF = 500; return sleep(HALF) }').map(each => each.line)).toEqual([1, 2])
  })

  it('finds only the use of a top-level constant that a function shadows', () => {
    expect(bare('const HALF = 500\nfunction other(HALF) { return sleep(HALF) }\nawait sleep(HALF)').map(each => each.line)).toEqual([3])
    expect(bare('const HALF = 500\nfunction other() { const HALF = pick(); return sleep(HALF) }\nawait sleep(HALF)').map(each => each.line)).toEqual([3])
  })

  it('finds the wait through a helper of another file', () => {
    expect(bare('await nap(700)')).toEqual([])
    expect(waitsIn(at, 'await nap(700)', new Map([['nap', 0]])).map(each => each.form)).toEqual(['delay'])
  })

  it('names the kinds of waits', () => {
    expect(waitsIn(at, "it('does it', async () => {}, 15_000)")[0].form).toBe('test-limit')
    expect(waitsIn(at, 'const end = Date.now() + 5000')[0].form).toBe('limit')
    expect(waitsIn(at, 'await until(ready, 5000)')[0].form).toBe('poll')
    expect(waitsIn(at, 'await pollUntil(ready, 5000)')[0].form).toBe('poll')
  })

  it('names the line of the use of a local constant, and takes its why at the use or at the declaration', () => {
    expect(bare('const HALF = 500\n\nawait sleep(HALF)\n')).toEqual([{ file: at, line: 3, text: 'await sleep(HALF)', form: 'delay', why: null }])
    expect(bare(`const HALF = 500\nawait sleep(HALF) // ${why}`)).toEqual([])
    expect(waitsIn(at, `const HALF = 500 // ${why}\n\nawait sleep(HALF)\n`)).toEqual([{ file: at, line: 3, text: 'await sleep(HALF)', form: 'delay', why }])
  })

  it('names the planted wait by its line', () => {
    expect(bare('const a = 1\n\nawait sleep(500)\n')).toEqual([{ file: at, line: 3, text: 'await sleep(500)', form: 'delay', why: null }])
  })

  it.each([
    ['a constant of waits.ts', 'await until(() => ready(), DRAWN)'],
    ['a sleep on a constant', 'await sleep(FIRST_IN_LINE_WAIT)'],
    ['a limit on a constant', 'await page.locator(\'p\').waitFor({ timeout: WINDOW_PAINTED })'],
    ['a test limit on a constant', "it('does it', async () => {}, HOLD_TIMEOUT)"],
    ['a yield', 'await new Promise(resolve => setTimeout(resolve, 0))'],
    ['a pollUntil on a constant', 'await pollUntil(() => ready(), { timeout: DRAWN, interval: 50 })'],
    ['an until on its default', 'await until(() => ready())'],
    ['a number that is not a wait', 'expect(rows).toHaveLength(500)\nconst timeoutMs = 500'],
    ['an it with a body only', "it('does it', async () => {})"],
    ['the fake clock', 'vi.advanceTimersByTime(5000)'],
    ['a deadline on a constant', 'const end = Date.now() + DRAWN'],
    ['a time taken from now', 'const age = Date.now() - 5000'],
    ['a helper called with a constant', 'const nap = (ms) => new Promise(resolve => setTimeout(resolve, ms))\nawait nap(DRAWN)'],
    ['a function that does not give its parameter to a timer', 'function tock(ms) { return ms }\ntock(5000)'],
    ['a constant that is a yield', 'const NONE = 0\nawait sleep(NONE)'],
    ['a constant that is not a number', 'const HALF = pick()\nawait sleep(HALF)'],
    ['a name declared as a number and as something else', 'const HALF = 500\nfunction other() { const HALF = pick(); return sleep(HALF) }'],
    ['a let that changes', 'let HALF = 500\nHALF = pick()\nawait sleep(HALF)'],
    ['an imported constant', "import { HALF } from './waits.ts'\nawait sleep(HALF)"],
    ['a parameter that shadows a top-level constant', 'const HALF = 500\nfunction other(HALF) { return sleep(HALF) }'],
    ['a shorthand limit of a parameter', "const timeout = 2000\nfunction go(timeout) { return page.locator('p').waitFor({ timeout }) }"],
  ])('leaves %s', (_name, source) => {
    expect(waitsIn(at, source)).toEqual([])
  })

  it.each([
    ['on its line', `await sleep(500) // ${why}`],
    ['on the line above', `// ${why}\nawait sleep(500)`],
    ['as two lines above', `// the fake clock ticks once a second\n// so this takes two ticks\nawait sleep(500)`],
    ['as a block comment above', `/* ${why} */\nawait sleep(500)`],
    ['on a test limit', `it('does it', async () => {}, 15_000) // ${why}`],
    ['on the first line of a call over several lines', `await page.locator('p').waitFor({ // ${why}\n  timeout: 2000,\n})`],
    ['above a call over several lines', `// ${why}\nawait page.locator('p').waitFor({\n  timeout: 2000,\n})`],
    ['above a test over several lines', `// ${why}\nit('does it', async () => {\n  await go()\n}, 15_000)`],
    ['on the first line of a test over several lines', `it('does it', async () => { // ${why}\n  await go()\n}, 15_000)`],
    ['on its declaration line', `const HALF = 500 // ${why}\nawait sleep(HALF)\nawait sleep(HALF * 2)`],
    ['on the lines above its declaration', `// ${why}\nconst HALF = 500\nawait sleep(HALF)`],
    ['on a deadline constant, on its declaration line', `const FAR = 5000 // ${why}\nconst end = Date.now() + FAR`],
    ['beside a directive on the line above', `// ${why}\n// eslint-disable-next-line no-restricted-syntax\nawait sleep(500)`],
  ])('passes a number with its why %s', (_name, source) => {
    expect(bare(source)).toEqual([])
  })

  it.each([
    ['two lines above', `// ${why}\nconst a = 1\nawait sleep(500)`],
    ['above a blank line', `// ${why}\n\nawait sleep(500)`],
    ['under 10 characters', 'await sleep(500) // slow'],
    ['above a blank line over several lines', `// ${why}\n\nawait page.locator('p').waitFor({\n  timeout: 2000,\n})`],
    ['as an eslint directive', 'await sleep(500) // eslint-disable-line no-await-in-loop'],
    ['as an eslint directive above', '// eslint-disable-next-line no-await-in-loop\nawait sleep(500)'],
    ['as a ts directive', '// @ts-expect-error the type is wrong\nawait sleep(500)'],
    ['as a prettier directive', '// prettier-ignore\nawait sleep(500)'],
    ['as an istanbul directive', '/* istanbul ignore next */\nawait sleep(500)'],
  ])('fails a number with its why %s', (_name, source) => {
    expect(bare(source)).toHaveLength(1)
  })

  it('parses a tsx file, finding a wait in its JSX at its line', () => {
    expect(waitsIn('core/test/planted.test.tsx', 'const a = (\n  <p onClick={() => sleep(500)}>hi</p>\n)\n').map(each => each.line)).toEqual([2])
  })
})

describe('the baseline check', () => {
  const wait = (line: number) => ({ line, text: `await sleep(${line})` })
  const files = ['core/test/a.test.ts', 'core/test/b.test.ts']

  it('passes when the counts match the baseline', () => {
    expect(waitProblems({ 'core/test/a.test.ts': [wait(1), wait(2)] }, { 'core/test/a.test.ts': 2 }, files)).toEqual([])
  })

  it('fails a file with a new wait, naming it', () => {
    const problems = waitProblems({ 'core/test/a.test.ts': [wait(1), wait(2)], 'core/test/b.test.ts': [wait(7)] }, { 'core/test/a.test.ts': 1 }, files)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('core/test/a.test.ts has 2 waits with a bare number, its baseline holds 1')
    expect(problems[0]).toContain('core/test/a.test.ts:2 await sleep(2)')
    expect(problems[0]).toContain('its baseline line in core/test/waits-baseline.json is "core/test/a.test.ts": 2,')
    expect(problems[1]).toContain('core/test/b.test.ts has 1 wait with a bare number, its baseline holds 0')
    expect(problems[1]).toContain('"core/test/b.test.ts": 1,')
  })

  it('fails a baseline line that no wait is left behind', () => {
    expect(waitProblems({ 'core/test/a.test.ts': [wait(1)] }, { 'core/test/a.test.ts': 3 }, files)).toEqual([
      'core/test/a.test.ts has 1 wait with a bare number and its baseline holds 3: lower its line to "core/test/a.test.ts": 1, in core/test/waits-baseline.json',
    ])
    expect(waitProblems({}, { 'core/test/a.test.ts': 1 }, files)).toEqual([
      'core/test/a.test.ts has 0 waits with a bare number and its baseline holds 1: remove its line in core/test/waits-baseline.json',
    ])
  })

  it('fails a baseline line for a file that is gone', () => {
    expect(waitProblems({}, { 'core/test/gone.test.ts': 2 }, files)).toEqual([
      'core/test/waits-baseline.json lists core/test/gone.test.ts, which is not a test file any more: remove its line',
    ])
  })
})

describe('the baseline writer', () => {
  it('writes a count per file, files in order', () => {
    expect(baselineOf({ 'core/test/b.test.ts': [1], 'core/test/a.test.ts': [1, 2] })).toBe('{\n  "core/test/a.test.ts": 2,\n  "core/test/b.test.ts": 1\n}\n')
  })
})
