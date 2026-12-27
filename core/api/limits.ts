import { frozen, table } from './frozen.ts'

const MiB = 1024 * 1024

// Fixed constants that protect main, starting values until they are measured in Electron. Only the human may set one,
// per plugin or for all, raised or lowered with a Confirm, since a lower value can starve hetu's own controls or its
// audit. A window's own way never runs below these
export const defaultLimits = table({
  messagesPerSecond: 1000, // per port
  bytesPerSecond: 4 * MiB, // per port, what a worker's messages may weigh in a second, see weigh in rate.ts
  callsInFlight: 64, // per caller
  bytesInFlight: 32 * MiB, // per caller
  argumentBytes: MiB, // per call
  resultBytes: 16 * MiB, // per call, past this the call answers failed with too-large
  callDeadlineMs: 30000, // shrinking along parent
  guardAnswerMs: 2000, // timed once the answer returns, a late one counts as guard-down
  parentDepth: 4,
  // What a plugin has to start. The editor opens without waiting for it, so a busy machine gets the time. The core's own
  // parts have coreReadyMs
  readyMs: 30000,
  stopGraceMs: 3000,
  heartbeatMs: 5000,
  heartbeatMisses: 3, // then unresponsive
  eventCredits: 256, // per subscriber
  topicsPerHalf: 64,
  filterMsPerSecond: 100, // per plugin, the gate's time its gate.filterReadable calls may take in a second
  auditQueue: 10000, // records
  // How long the oldest record the audit queue holds may wait to be written before the core's log counts as failed:
  // six of the event log's 5 s retries after a failed write, so a disk locked for a moment costs nothing. The human may
  // raise it for all, since it is no plugin's
  logFailMs: 30000,
  coreRecordBacklog: 1000, // records
  floodFactor: 10, // the flood cap: this many times the message rate
  floodMs: 5000, // for this long
  firstUseAsks: 1, // open at once per plugin
} as const)

// The readyMs of a core module and of the door while the human set none for all. hetu does wait for these: each module
// starts before the next, the plugins start after the door and an update waits this long for its record to land
export const coreReadyMs = 10000

export type LimitName = keyof typeof defaultLimits

export const limitNames = frozen(Object.keys(defaultLimits) as LimitName[])

// The longest delay a timer takes, about 24.8 days. Node fires a longer one at once, so a raised deadline would time
// every call out
export const MAX_TIMER_MS = 2 ** 31 - 1

// The constants that are times in ms, none of which the human may raise past MAX_TIMER_MS
export const timeLimitNames = frozen(limitNames.filter(name => name.endsWith('Ms')))
