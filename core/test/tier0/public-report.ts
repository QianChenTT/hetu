// What a tier 0 run says where its log is public: each test's title, state and time, where in hetu's own code a failure
// stands and a message only when its first line is of a kind hetu's own code writes. Anything else in a failure (page
// text, an element's markup, a page's stack) may come from the plugins and is withheld
import { constants } from 'node:os'
import type { Report } from './faults/outcome.ts'
import { REACHED_WORDS } from './quit-reached.ts'
import type { StartTime } from './start-reached.ts'
import type { Sample, Summary } from './timing.ts'

const plain = '(?:[+-]?\\d+(?:\\.\\d+)?|true|false|null|undefined|\\[\\]|\'\'|"")'
// Every sentence focusWords in journeys/steps.ts can say, each phrase spelled out and a plugin id held to the grammar in
// api/ids.ts, up to the comparison vitest adds, so no other word gets through
const id = '[a-z0-9]+(?:[_-][a-z0-9]+)*'
const note = 'in the note in front|in a note not in front'
const window = 'the (?:editor|trusted) window'
const FOCUS_WORDS = `D-746: focus is (?:${[
  'unknown, main names no editor window',
  'in no frame of the editor window',
  `in the editor page (?:${note}|on the note's title|on nothing in it|which could not be read|on another part of it)`,
  `in Files for main and (?:${note}|nowhere else) for the page`,
  'in a frame of no plugin',
  `in (?:a|another) frame of ${id}`,
].join('|')}), the system has it in (?:no window of hetu|${window}(?: and ${window})?), hetu(?:${[
  '\'s log could not be read',
  ' logged no frame\\.focus-taken',
  ` logged frame\\.focus-taken for (?:${id}|no plugin)(?:, (?:${id}|no plugin))*`,
].join('|')})`
const FOCUS = new RegExp(`^${FOCUS_WORDS}(?=: expected )`)

// Every line typeInNote in journeys/steps.ts fails with, the whole line, so nothing added to it gets through
const TYPED = new RegExp(`^the typed text did not land: (?:${[
  'no read of the note finished',
  'another note is in front',
  'the note could not be read',
  'none of \\d+ characters',
  'all \\d+ characters, but the wait gave up all the same',
  'the note grew by \\d+ of \\d+ characters',
  'the note changed by -?\\d+ characters, not as the \\d+ typed',
].join('|')})(?:, and the last read failed)?(?:; ${FOCUS_WORDS})?$`)

// Words the harness's and Playwright's own code write, with no text read from a page
const PUBLIC = [
  /^Test timed out in \d+ms/,
  /^[\w.]+: (?:Timeout \d+ms exceeded|Target page, context or browser has been closed|Process failed to launch!)/,
  /^waited [\d.]+ s for [\w ,/'-]+$/,
  /^waited [\d.]+ s for \w+\.lock/,
  /^waited [\d.]+ s for hetu:\/\/(?:editor|trusted)\/$/,
  /^main (?:dropped|never heard) the click on hetu:\/\/(?:editor|trusted)\/$/,
  /^main heard the click at \{[-\w":,.]+\} on the page, not at \{[-\w":,.]+\}$/,
  /^main heard the click but the target got \d pointerdown and \d pointerup/,
  /^main heard [a-zA-Z, ]+ for one click on hetu:\/\/(?:editor|trusted)\/$/,
  /^the target (?:stayed disabled|never held still|left the page)/,
  /^the action never landed$/,
  /^the places showing hetu's state disagree:$/,
  /^a read failed: /,
  /^Search found nothing for Migrated/,
  FOCUS,
  TYPED,
  /^a harness miss: /,
  /^the delay never armed: /,
  /^pressed 3 times and never saw [\w ,'-]+(?=\. The page shows)/,
  /^a (?:cold|warm) run timed [\w ,]+/,
  new RegExp(`^the quit took over 20 s and the app was killed: ${REACHED_WORDS}(?=\\. The log's last records: )`),
  /^(?:cold|warm)\.\w+: /,
  new RegExp(`^expected ${plain} (?:not )?to (?:be|equal|deeply equal|strictly equal|be (?:greater|less) than(?: or equal to)?|be at (?:least|most)) ${plain}(?: //|$)`),
]

// The system calls Node's own file errors name. One is printed from this list and never from the message, which may hold
// plugin text
const CALLS = [
  'access', 'chmod', 'close', 'copyfile', 'fstat', 'fsync', 'ftruncate', 'futime', 'link', 'lstat', 'mkdir', 'mkdtemp',
  'open', 'opendir', 'read', 'readlink', 'realpath', 'rename', 'rm', 'rmdir', 'scandir', 'stat', 'symlink', 'unlink', 'utime', 'watch', 'write',
]

// The error codes printed, the system's as Node names them and those hetu's tests meet from Node and Chromium. A
// word only shaped like a code may be a plugin's
const CODES = new Set([
  ...Object.keys(constants.errno), 'ENOTFOUND', 'ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_CONNECTION_REFUSED', 'ERR_FAILED',
  'ERR_FILE_NOT_FOUND', 'ERR_HTTP_REQUEST_TIMEOUT', 'ERR_NAME_NOT_RESOLVED',
])

// What its kind matched of a message's first line, or that the line is withheld, with the system error code it names and
// the system call that failed
export function publicMessage(message: string): string {
  const line = (message.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0] ?? '').replace(/^\w*Error: /, '').trim()
  for (const kind of PUBLIC) {
    const match = kind.exec(line)
    if (match !== null) return match[0].trim()
  }
  const code = line.match(/\bE[A-Z0-9_]+\b(?=[:, ])/g)?.find(word => CODES.has(word))
  if (code === undefined) return 'message withheld, it may hold plugin text'
  // Node writes a file error as "EBUSY: resource busy or locked, unlink 'the path'", with no path for a call on an open file
  const named = /^E[A-Z]{3,12}: [a-z][a-z ()/-]*, ([a-z]+)(?: '|$)/.exec(line)?.[1]
  const call = CALLS.find(known => known === named)
  return `message withheld, it may hold plugin text (${code}${call === undefined ? '' : `, ${call}`})`
}

// The places in hetu's own code a stack names, at most 4, each a path in the repo with its line
export function publicPlaces(stack: string): string[] {
  const places = stack.matchAll(/[\\/]hetu[\\/](core[\\/](?:test|api|backend|build)[\\/][\w\\/.-]+\.ts):(\d+):\d+/g)
  return [...new Set([...places].map(([, file, line]) => `${file!.replaceAll('\\', '/')}:${line}`))].slice(0, 4)
}

type Timed = { testResults: (Report['testResults'][number] & { assertionResults: { duration?: number | null }[] })[] }

// A pass's lines and why it can't count as passed. A skipped test checked nothing, so it is a problem unless allowed
export function publicReport(report: Timed, allowSkips: boolean): { lines: string[], problems: string[] } {
  const lines: string[] = []
  const problems: string[] = []
  const count = { passed: 0, failed: 0, skipped: 0 }
  for (const file of report.testResults) {
    const name = file.name.replaceAll('\\', '/').split('/test/tier0/').at(-1)!
    lines.push(`${name}: ${file.assertionResults.length} tests`)
    for (const test of file.assertionResults) {
      const state = test.status === 'passed' || test.status === 'failed' ? test.status : 'skipped'
      count[state]++
      lines.push(`  ${state}: ${test.title ?? test.fullName} (${((test.duration ?? 0) / 1000).toFixed(1)} s)`)
      if (state === 'failed') for (const message of test.failureMessages ?? []) lines.push(`    ${publicMessage(message)}`, ...publicPlaces(message).map(place => `      ${place}`))
    }
    if (file.status === 'failed' && !file.assertionResults.some(test => test.status === 'failed')) {
      problems.push(`${name} failed outside its tests`)
      lines.push(`  failed: the file, ${publicMessage(file.message ?? '')}`)
    }
  }
  lines.push(`${count.passed} passed, ${count.failed} failed, ${count.skipped} skipped`)
  if (count.failed > 0) problems.push(`${count.failed} failed`)
  if (count.skipped > 0 && !allowSkips) problems.push(`${count.skipped} skipped, so they checked nothing`)
  if (count.passed + count.failed === 0 && !allowSkips) problems.push('no test ran')
  return { lines, problems }
}

// The timing record's numbers, for a person to set a baseline from
export function timingLines(record: { baseline: { status: string }, samples: Sample[], summary: Summary }): string[] {
  const lines = [record.baseline.status === 'set' ? 'timing, judged against its baseline' : 'timing, a report only: no baseline is set here, so nothing was judged']
  for (const [name, { values, median, max, spread }] of Object.entries(record.summary)) lines.push(`  ${name}: median ${median} ms, slowest ${max}, spread ${spread} (${values.join(', ')})`)
  const free = record.samples.map(sample => sample.before.freeGb)
  if (free.length > 0) lines.push(`  ${free.length} samples, least free memory before one ${Math.min(...free).toFixed(1)} GB`)
  return lines
}

// How long the plugins of a run took to start, the slowest by name when its id is one, for telling a slow runner from a
// plugin that is stuck
export function startLine(starts: readonly StartTime[]): string {
  if (starts.length === 0) return 'plugin starts: none recorded'
  const sorted = [...starts].sort((a, b) => a.ms - b.ms)
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!.ms
  const named = new RegExp(`^${id}$`)
  const slowest = sorted.slice(-3).reverse().map(({ plugin, ms }) => `${named.test(plugin) ? plugin : 'a plugin'} ${ms}`)
  return `plugin starts: ${sorted.length}, median ${at(0.5)} ms, 99% under ${at(0.99)}, over 5 s ${sorted.filter(({ ms }) => ms > 5000).length}, slowest ${slowest.join(', ')}`
}
