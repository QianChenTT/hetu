// The limits as a person reads them: grouped by what they guard, a size or a time in its own unit and the unit typed back
// with a value. The core's names and defaults are api/limits.ts and its labels api/trusted.ts, this file adds only how they read
import type { LimitName } from '../../api/limits.ts'

export type LimitUnit = 'count' | 'bytes' | 'ms'

export const limitGroups: readonly { title: string, names: readonly LimitName[] }[] = [
  { title: 'Messages', names: ['messagesPerSecond', 'bytesPerSecond', 'eventCredits', 'topicsPerHalf'] },
  { title: 'Calls', names: ['callsInFlight', 'bytesInFlight', 'argumentBytes', 'resultBytes', 'callDeadlineMs', 'parentDepth', 'guardAnswerMs', 'filterMsPerSecond'] },
  { title: 'Starting and stopping', names: ['readyMs', 'stopGraceMs', 'heartbeatMs', 'heartbeatMisses'] },
  { title: 'The log', names: ['auditQueue', 'logFailMs', 'coreRecordBacklog'] },
  { title: 'Floods', names: ['floodFactor', 'floodMs'] },
  { title: 'First use', names: ['firstUseAsks'] },
]

export const unitOf = (name: LimitName): LimitUnit => (/Ms(PerSecond)?$/.test(name) ? 'ms' : /bytes/i.test(name) ? 'bytes' : 'count')

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

function whole(value: number, size: number): string {
  const text = (value / size).toFixed(1)
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

// 4194304 as 4 MB and 30000 as 30 s. A value that isn't a whole number of a bigger unit stays in the smaller
export function valueText(unit: LimitUnit, value: number): string {
  if (unit === 'bytes') {
    if (value >= GB && value % GB === 0) return `${whole(value, GB)} GB`
    if (value >= MB && value % KB === 0) return `${whole(value, MB)} MB`
    if (value >= KB && value % KB === 0) return `${whole(value, KB)} KB`
    return `${value} B`
  }
  if (unit === 'ms') {
    if (value >= 3_600_000 && value % 60_000 === 0) return `${whole(value, 3_600_000)} h`
    if (value >= 60_000 && value % 1000 === 0) return `${whole(value, 60_000)} min`
    if (value >= 1000 && value % 100 === 0) return `${whole(value, 1000)} s`
    return `${value} ms`
  }
  return String(value)
}

// What a person may type for a limit, as a whole number in the unit's base, null for anything else. A size or a time
// takes its unit, since a bare number would read two ways
export function parseLimit(unit: LimitUnit, typed: string): number | null {
  const text = typed.trim().toLowerCase()
  if (unit === 'count') return /^[1-9][0-9]{0,15}$/.test(text) ? Number(text) : null
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([a-z]+)$/.exec(text)
  if (match === null) return null
  const sizes: Record<string, number> = unit === 'bytes'
    ? { b: 1, kb: KB, mb: MB, gb: GB }
    : { ms: 1, s: 1000, min: 60_000, h: 3_600_000 }
  const size = sizes[match[2]!]
  if (size === undefined) return null
  const value = Number(match[1]) * size
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

export const exampleFor = (unit: LimitUnit): string => (unit === 'bytes' ? 'Type a size with its unit, such as 8 MB' : unit === 'ms' ? 'Type a time with its unit, such as 30 s' : 'Type a whole number from 1 up')
