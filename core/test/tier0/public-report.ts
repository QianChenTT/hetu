// What a tier 0 run says where its log is public: each test's title, state and time, and for a failure its whole message,
// its cause's and where in hetu's own code it stands. A message may hold text of a page or a plugin, so it is printed as
// lines GitHub's runner reads no command in, and cut where it runs long
import { stripVTControlCharacters } from 'node:util'
import type { Report } from './faults/outcome.ts'
import type { StartTime } from './start-reached.ts'
import type { Sample, Summary } from './timing.ts'

// The most of one message printed, so a dump of a page's elements doesn't bury the run
const LINES = 60
const CHARACTERS = 6000

// A message's lines as a public log holds them, without the stack's frames at its end. The runner ends a line at a
// carriage return too, and reads `::name::` at a line's start past any spaces and `##[name]` anywhere in it, so every
// line starts with a bar and no `##[` is left. Colour codes go first, as one inside `##[` would hide it from that
export function publicText(message: string): string[] {
  const all = stripVTControlCharacters(message).split(/\r\n|\r|\n/)
  while (all.length > 1 && /^(?:\s+at .*)?$/.test(all.at(-1)!)) all.pop()
  const kept: string[] = []
  let room = CHARACTERS
  for (const line of all.slice(0, LINES)) {
    if (room <= 0) break
    kept.push(line.slice(0, room))
    room -= line.length
  }
  const lines = all.length - kept.length
  const characters = all.join('').length - kept.join('').length
  const cut = lines + characters > 0 ? [`cut here, ${lines} more lines and ${characters} more characters`] : []
  return [...kept, ...cut].map(line => `| ${line.replaceAll('##[', '## [')}`)
}

// The places in hetu's own code a stack names, at most 4, each a path in the repo with its line
export function publicPlaces(stack: string): string[] {
  const places = stack.matchAll(/[\\/]hetu[\\/](core[\\/](?:test|api|backend|build)[\\/][\w\\/.-]+\.ts):(\d+):\d+/g)
  return [...new Set([...places].map(([, file, line]) => `${file!.replaceAll('\\', '/')}:${line}`))].slice(0, 4)
}

// meta.causes is what cause-reporter.ts adds, each at its error's place among the failure messages
type Timed = { testResults: (Report['testResults'][number] & { assertionResults: { duration?: number | null, meta?: { causes?: (string | null)[] } }[] })[] }
type Result = Timed['testResults'][number]['assertionResults'][number]

const indented = (lines: readonly string[], by: string) => lines.map(line => `${by}${line}`)

const failureLines = ({ failureMessages = [], meta }: Result) => failureMessages.flatMap((message, at) => {
  const cause = meta?.causes?.[at]
  return [
    ...indented(publicText(message), '    '),
    ...typeof cause === 'string' ? ['    caused by:', ...indented(publicText(cause), '    ')] : [],
    ...indented(publicPlaces(message), '      '),
  ]
})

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
      if (state === 'failed') lines.push(...failureLines(test))
    }
    if (file.status === 'failed' && !file.assertionResults.some(test => test.status === 'failed')) {
      problems.push(`${name} failed outside its tests`)
      lines.push('  failed: the file', ...indented(publicText(file.message ?? ''), '    '))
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
  // A plugin id, by the grammar in api/ids.ts
  const named = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/
  const slowest = sorted.slice(-3).reverse().map(({ plugin, ms }) => `${named.test(plugin) ? plugin : 'a plugin'} ${ms}`)
  return `plugin starts: ${sorted.length}, median ${at(0.5)} ms, 99% under ${at(0.99)}, over 5 s ${sorted.filter(({ ms }) => ms > 5000).length}, slowest ${slowest.join(', ')}`
}
