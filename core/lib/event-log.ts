import { createHash, type Hash } from 'node:crypto'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { LogSegment as Segment, LogVerification as Verification } from '../api/policy-jobs.ts'
import { retried, syncDir, writable } from './disk.ts'

// Metadata only. A caller may hand over a field that sounds like note text by mistake, so those names are refused
// and the record's own names can't be overwritten. It catches mistakes under these names only, not note text under
// any other name
const refusedNames = new Set(['seq', 'prev', 'at', 'recordedat', 'event', 'content', 'text', 'body', '__proto__'])
// A path is the longest value expected. Every open reads the newest segment back, so one huge value costs every start
const MAX_VALUE = 4096
// The longest line a read holds whole. append refuses fields that would make a longer one, so a longer line wasn't
// written by hetu and can't check out. seq, prev, at, recordedAt and the event name fit in the room left under it
const MAX_LINE = 2 ** 20
const LINE_ROOM = 512
// A read takes a file this much at a time, so a segment of any size reads with one chunk and one line in memory
const CHUNK = 2 ** 20
const eventName = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const segmentName = /^events-([1-9][0-9]*)\.jsonl$/
const ZERO = '0'.repeat(64)
const hex64 = /^[0-9a-f]{64}$/
// One file holds one batch of work: a new one starts once hetu has been idle this long. A file has no size cap
const IDLE_GAP_MS = 2 * 60 * 60 * 1000

export type Field = string | number | boolean | null
// One record as it is handed over. recordedAt is when it was made, in ms since the epoch. Without one it is now
export type LogRecord = { event: string, fields?: Record<string, Field>, recordedAt?: number }
// One record of a batch, its fields checked and the time it was made as its line carries it. Nothing is ordered or refused
// by that time, so a clock that steps back changes nothing
type Entry = { event: string, fields: Record<string, Field>, recordedAt: string }
// history and verify answer with core/api's types, which the router hands on as log.segments and log.verify
export type { Segment, Verification }
// What open found before it wrote anything. lastSeq is 0 for a log with no good line, broken is set when open started
// a new segment because the newest one didn't check out. unlinked is a newest segment that checks out but doesn't follow
// the file before it, which was cut, edited or deleted after the rotation
export type Opened = { lastSeq: number, broken: { segment: number, brokenSeq: number } | null, unlinked: number | null }

// A break at line n of a segment means line n or the one before it changed, or lines between them were taken out. The
// lines after a break still check against each other

// first is the seq the segment began with and prev is the hash of its last line or zeros before the first line. start
// is the prev its first line carries and at the time its last line was written, which decides when to rotate
type Tip = { segment: number, first: number, seq: number, prev: string, start: string, at: string | null }
// last and tip are the seq and the hash of the last line that checked out, at its time. start is the prev of the
// first line. broken means a line after those did not check out
type Walk = {
  lines: number, first: number | null, last: number | null, tip: string, start: string | null, at: string | null,
  broken: boolean,
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function checkFields(event: unknown, fields: unknown): Record<string, Field> {
  if (typeof event !== 'string' || !eventName.test(event)) throw new Error('event name is not lowercase words joined by dots or dashes')
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) throw new Error('fields is not an object')
  const checked: Record<string, Field> = {}
  // Each value is read once and the copy is what gets written, so a getter can't pass the check and then change
  for (const [name, value] of Object.entries(fields)) {
    if (refusedNames.has(name.toLowerCase())) throw new Error(`field name is not allowed: ${name}`)
    const plain = value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    if (!plain) throw new Error(`field ${name} is not a string, a finite number, a boolean or null`)
    if (typeof value === 'string' && value.length > MAX_VALUE) throw new Error(`field ${name} is longer than ${MAX_VALUE}`)
    checked[name] = value
  }
  if (Buffer.byteLength(JSON.stringify(checked)) > MAX_LINE - LINE_ROOM) throw new Error(`fields make a line longer than ${MAX_LINE} bytes`)
  return checked
}

// A line as a read hands it over: its bytes without the newline, valid only during the call, or the hash alone of a
// line past MAX_LINE
type Line = Buffer | { hash: string }

// Hands each line of a file to take, a chunk at a time, so no file is too large to read. Bytes after the last newline
// are a write that never finished and come last as null. A line past MAX_LINE comes as its hash when long is 'hash',
// counted in pieces. With 'stop' it comes as null as soon as it passes MAX_LINE and the read ends, for a reader that
// stops at the first line that doesn't check out. take returns false to stop reading. limit is how many bytes from the
// start are read, for a reader that stops where the file was when it began
async function eachLine(file: string, long: 'hash' | 'stop', take: (line: Line | null) => boolean, limit = Infinity): Promise<void> {
  const handle = await retried(() => open(file, 'r'), file, 'read')
  try {
    const chunk = Buffer.allocUnsafe(CHUNK)
    let position = 0
    // The start of the line the chunk before ended in, copied since the chunk is read into again
    let held: Buffer[] = []
    let size = 0
    // Set once the line passed MAX_LINE, its hash then counted piece by piece
    let hashing: Hash | null = null
    for (;;) {
      const wanted = Math.min(CHUNK, limit - position)
      if (wanted <= 0) break
      const { bytesRead } = await handle.read(chunk, 0, wanted, null)
      if (bytesRead === 0) break
      position += bytesRead
      const bytes = chunk.subarray(0, bytesRead)
      let at = 0
      for (;;) {
        const newline = bytes.indexOf(0x0a, at)
        const piece = bytes.subarray(at, newline === -1 ? bytes.length : newline)
        if (hashing === null && size + piece.length > MAX_LINE) {
          if (long === 'stop') {
            take(null)
            return
          }
          hashing = createHash('sha256')
          for (const part of held) hashing.update(part)
          held = []
        }
        size += piece.length
        if (newline === -1) {
          if (hashing !== null) hashing.update(piece)
          else if (piece.length > 0) held.push(Buffer.from(piece))
          break
        }
        const line: Line = hashing !== null
          ? { hash: hashing.update(piece).digest('hex') }
          : held.length === 0 ? piece : Buffer.concat([...held, piece])
        held = []
        size = 0
        hashing = null
        if (!take(line)) return
        at = newline + 1
      }
    }
    if (size > 0) take(null)
  } finally {
    await handle.close()
  }
}

const hashOf = (line: Line) => (Buffer.isBuffer(line) ? sha256(line) : line.hash)

// A line that is exactly what append writes and follows the one before, otherwise null. With prev null any hash is taken
// as the first line's prev, the link to the file before is checked on its own
function lineSeq(line: Buffer, prev: string | null, last: number | null): { seq: number, prev: string, at: string } | null {
  try {
    // ignoreBOM keeps a byte order mark in the text, where the parser refuses it
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(line)
    const record = JSON.parse(text)
    // Other spacing or a repeated key would read differently to another parser and no later line covers the last one
    if (JSON.stringify(record) !== text) return null
    const { seq } = record
    const linked = prev === null ? typeof record.prev === 'string' && hex64.test(record.prev) : record.prev === prev
    if (!linked || typeof record.at !== 'string' || typeof record.event !== 'string') return null
    if (!Number.isSafeInteger(seq) || seq < 1) return null
    return last === null || seq === last + 1 ? { seq, prev: record.prev, at: record.at } : null
  } catch {
    return null
  }
}

// Takes lines from the top until one fails, comparing raw bytes. Appends go on from the last good line, so nothing
// after a failure is taken as the tip and nothing after it is read. start is the prev the first line must carry, null
// for any hash. limit as for eachLine
async function walk(file: string, start: string | null, limit = Infinity): Promise<Walk> {
  const walked: Walk = { lines: 0, first: null, last: null, tip: ZERO, start: null, at: null, broken: false }
  await eachLine(file, 'stop', line => {
    // A write that never finished or a line too long to be hetu's
    const read = Buffer.isBuffer(line) ? lineSeq(line, walked.lines === 0 ? start : walked.tip, walked.last) : null
    if (!Buffer.isBuffer(line) || read === null) {
      walked.broken = true
      return false
    }
    walked.lines++
    walked.first ??= read.seq
    walked.start ??= read.prev
    walked.last = read.seq
    walked.at = read.at
    walked.tip = sha256(line)
    return true
  }, limit)
  return walked
}

// Reads a whole file for history, going on past a line that doesn't check out. end is the hash of the last whole line,
// whatever it holds, for the link to the file after. limit as for eachLine
async function scan(file: string, limit = Infinity): Promise<Omit<Segment, 'segment' | 'start'> & { start: string | null, end: string | null }> {
  const scanned = { lines: 0, first: null as number | null, last: null as number | null, start: null as string | null, end: null as string | null, breaks: [] as number[] }
  let last: number | null = null
  await eachLine(file, 'hash', line => {
    if (line === null) {
      scanned.breaks.push(scanned.lines + 1)
      return false
    }
    scanned.lines++
    const read = Buffer.isBuffer(line) ? lineSeq(line, scanned.lines === 1 ? null : scanned.end, last) : null
    if (read === null) scanned.breaks.push(scanned.lines)
    else {
      if (scanned.lines === 1) scanned.start = read.prev
      scanned.first ??= read.seq
      scanned.last = read.seq
    }
    last = read?.seq ?? null
    scanned.end = hashOf(line)
    return true
  }, limit)
  return scanned
}

// A file's size, 0 for one that isn't there. Anything but a file gets no limit, so reading it fails as it would have
async function sizeOf(file: string): Promise<number> {
  try {
    const found = await stat(file)
    return found.isFile() ? found.size : Infinity
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw err
  }
}

// Append only, one line per event, each carrying the hash of the line before. at is when a line was written, recordedAt
// when its record was made, which comes earlier while the log is busy or down. Lines from before recordedAt lack it. The
// hash catches edits by a tool that doesn't know hetu, not one that rewrites the whole chain. Across a restart nothing
// covers the newest segment's last line, a cut at a line boundary or a deleted newest segment, the chain alone can't see
// those. The anchor for them is a copy kept off the machine, threat 11. A new segment starts on the first append after an idle gap and its first line
// carries the hash of the last line before, so the chain goes on
export class EventLog {
  private readonly dir: string
  private tail: Promise<unknown> = Promise.resolve()
  private tip: Tip | null = null
  // The tip of a line being written, kept when its write throws, since the line may still have landed. Looking again
  // then takes it as this process's own line, not as a change made while hetu ran
  private pending: Tip | null = null
  // The id of the batch pending holds, and of the last batch whose write threw and whose lines the log then found had
  // landed. The same batch coming again under that id is already written
  private pendingId: string | null = null
  private landed: string | null = null
  // The read of each kind running now, which a caller asking meanwhile shares
  private verifying: Promise<Verification> | null = null
  private listing: Promise<Segment[]> | null = null
  private ok = false
  private tried = false
  private quietUntil = 0
  private readonly retryAfterMs: number
  private readonly idleGapMs: number

  // retryAfterMs is how long appends are refused at once after a failure before one looks at the file again, so a
  // file that stays locked costs one wait in the retry and not one per event. idleGapMs decides when a new segment
  // starts
  constructor(stateDir: string, options: { retryAfterMs?: number, idleGapMs?: number } = {}) {
    this.dir = path.join(stateDir, 'events')
    this.retryAfterMs = options.retryAfterMs ?? 5000
    this.idleGapMs = options.idleGapMs ?? IDLE_GAP_MS
  }

  // False until open succeeds and after a failure until an append or open has looked at the file again
  get healthy(): boolean {
    return this.ok
  }

  // Ends the time appends are refused at once, for a caller with no time to wait it out. Reads nothing itself: the next
  // append looks at the file, and a failure starts that time again
  lookAgain(): void {
    this.quietUntil = 0
  }

  private file(segment: number) {
    return path.join(this.dir, `events-${segment}.jsonl`)
  }

  // Overlapping appends would take the same seq and the same prev
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work)
    // The caller gets run and its error, the tail only waits for it so a failed append never holds back the next
    this.tail = run.catch(() => {})
    return run
  }

  // Continues the chain from the newest segment. A segment that doesn't check out is left as found and a new one
  // opens with a record of the break, so a damaged log never stops new events
  open(): Promise<Opened> {
    this.tried = true
    return this.serial(() => this.reopen())
  }

  private async reopen(): Promise<Opened> {
    this.ok = false
    try {
      await mkdir(this.dir, { recursive: true })
      const { tip, opened } = await this.resume(this.tip)
      this.tip = tip
      this.pending = null
      this.ok = true
      return opened
    } catch (err) {
      this.quietUntil = performance.now() + this.retryAfterMs
      throw err
    }
  }

  private async numbers(): Promise<number[]> {
    return (await readdir(this.dir))
      .flatMap(name => {
        const match = segmentName.exec(name)
        // Below the largest safe integer, so the segment after it is one the next open can see too
        return match && Number(match[1]) < Number.MAX_SAFE_INTEGER ? [Number(match[1])] : []
      })
      .sort((a, b) => a - b)
  }

  // before is the tip of the last line this process wrote, null at the first open. It is the anchor the chain alone
  // lacks: a newest segment that isn't the one written to, or ends at another seq or with another last line, was cut,
  // edited, deleted or put back while hetu ran. Every seq goes on from before, so none is used twice
  private async resume(before: Tip | null): Promise<{ tip: Tip, opened: Opened }> {
    const numbers = await this.numbers()
    const newest = numbers.at(-1)
    // Nothing written yet, or a first line that never landed and was removed, is still a new log
    if (newest === undefined && (before === null || before.seq < before.first)) {
      const tip = { segment: 1, first: 1, seq: 0, prev: ZERO, start: ZERO, at: null }
      return { tip, opened: { lastSeq: 0, broken: null, unlinked: null } }
    }

    const found = newest === undefined ? null : await this.read(newest)
    // An empty segment after the first means a crash before the record of a break was written
    if (newest !== undefined && found && !found.broken && (found.lines > 0 || newest === 1)) {
      const tip: Tip = {
        segment: newest, first: found.first ?? 1, seq: found.last ?? 0, prev: found.tip, start: found.start ?? ZERO, at: found.at,
      }
      const at = (other: Tip | null) => other !== null && tip.segment === other.segment && tip.seq === other.seq && tip.prev === other.prev
      if (at(this.pending) && !at(before)) this.landed = this.pendingId
      if (at(before) || at(this.pending)) return { tip, opened: { lastSeq: tip.seq, broken: null, unlinked: null } }
      if (before === null) {
        // At the first open the newest segment is checked against the file before it once. A healthy rotation is the
        // only way a first line carries anything but zeros
        if (tip.start === ZERO || await this.follows(numbers.at(-2), tip)) {
          return { tip, opened: { lastSeq: tip.seq, broken: null, unlinked: null } }
        }
        const next = await this.write(tip, [{ event: 'log.unlinked', fields: { segment: newest }, recordedAt: new Date().toISOString() }])
        return { tip: next, opened: { lastSeq: tip.seq, broken: null, unlinked: newest } }
      }
    }
    // The last good seq, looking back through earlier segments when the newest has none
    let last = found?.last ?? null
    for (let i = numbers.length - 2; last === null && i >= 0; i--) last = (await this.read(numbers[i]))?.last ?? null
    // A last line this process wrote that is still there under another hash was edited, otherwise the first seq missing
    // or broken is the one after the last good line
    const edited = before !== null && newest === before.segment && found?.last === before.seq && found.tip !== before.prev
    const segment = Math.max(newest ?? 0, before?.segment ?? 0)
    const seq = Math.max(last ?? 0, before?.seq ?? 0)
    const broken = { segment, brokenSeq: edited ? before.seq : (last ?? 0) + 1 }
    const start = { segment: segment + 1, first: seq + 1, seq, prev: ZERO, start: ZERO, at: null }
    const tip = await this.write(start, [{ event: 'log.chain-broken', fields: broken, recordedAt: new Date().toISOString() }])
    return { tip, opened: { lastSeq: seq, broken, unlinked: null } }
  }

  // Whether the segment before checks out whole and ends on the line the newest one's first line points at. A file that
  // can't be read for a lock or a permission says nothing about the chain, so the link counts as kept until next open
  private async follows(before: number | undefined, tip: Tip): Promise<boolean> {
    if (before === undefined) return false
    let found: Walk | null
    try {
      found = await this.read(before)
    } catch {
      return true
    }
    return found !== null && !found.broken && found.tip === tip.start && found.last === tip.first - 1
  }

  // A folder in a segment's place counts as broken. Any other read error is a lock or a permission and says nothing
  // about the chain, so it fails open instead of starting a segment that would reuse the seqs the file holds
  private async read(segment: number): Promise<Walk | null> {
    const file = this.file(segment)
    try {
      return await walk(file, null)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EISDIR' || (await stat(file).catch(() => null))?.isDirectory()) return null
      throw err
    }
  }

  // A segment with lines in it is left for a new one once the clock has moved past the idle gap since its last line.
  // The clock only picks the file, the chain doesn't depend on it
  private rotates(tip: Tip, at: string): boolean {
    if (tip.seq < tip.first || tip.at === null) return false
    return Date.parse(at) - Date.parse(tip.at) >= this.idleGapMs
  }

  // Gives back the tip after the batch's lines are on disk, so a failed write leaves the old one as it was. One write and
  // one fsync for the whole batch, every line chained to the one before it and all of them in one segment
  private async write(tip: Tip, batch: readonly Entry[]): Promise<Tip> {
    const firstSeq = tip.seq + 1
    const at = new Date().toISOString()
    let seq = tip.seq
    let prev = tip.prev
    const lines: string[] = []
    for (const { event, fields, recordedAt } of batch) {
      seq++
      const line = JSON.stringify({ seq, prev, at, recordedAt, event, ...fields })
      lines.push(line)
      prev = sha256(line)
    }
    // The lines are the same in either file, a rotation only moves where they go
    const into = this.rotates(tip, at)
      ? { segment: tip.segment + 1, first: firstSeq, seq: tip.seq, prev: tip.prev, start: tip.prev, at: tip.at }
      : tip
    // Nothing is written before the file opens, so a lock there is safe to wait out
    const file = this.file(into.segment)
    const next = { ...into, seq, prev, at }
    this.pending = next
    await writable(file)
    const handle = await retried(() => open(file, 'a'), file)
    try {
      await handle.writeFile(lines.map(line => `${line}\n`).join(''))
      await handle.sync()
    } catch (err) {
      // A new segment whose first line never landed is removed, or each failed retry on a full disk leaves another
      // empty segment behind and the next open blames the wrong one
      const empty = firstSeq === into.first && (await handle.stat().catch(() => null))?.size === 0
      // The append's error is the one that goes up, a handle that won't close stays open until hetu quits
      await handle.close().catch(() => {})
      // An empty segment that can't be removed stays and the next open reads it as the newest
      if (empty) await rm(file, { force: true }).catch(() => {})
      throw err
    }
    await handle.close()
    // The segment's first line made the file, which is only on disk once its folder is
    if (firstSeq === into.first) await syncDir(this.dir)
    this.pending = null
    return next
  }

  async append(event: string, fields: Record<string, Field> = {}, recordedAt?: number): Promise<void> {
    await this.appendMany([{ event, fields, recordedAt }])
  }

  // A batch of records with one fsync, as the core's audit writer writes the audit queue. Each is checked first, so
  // one the log wouldn't take refuses the whole batch and none of it is written. id names the batch for a writer that
  // tries it again after a failure: a write can throw after its lines landed, which the log finds when it looks at the
  // file again and takes as its own, so the same batch under the same id then resolves without writing it twice
  async appendMany(batch: readonly LogRecord[], options: { id?: string } = {}): Promise<void> {
    const now = Date.now()
    // A recordedAt that is no time throws here, before anything is written
    const checked = batch.map(({ event, fields, recordedAt }) => ({
      event, fields: checkFields(event, fields === undefined ? {} : fields), recordedAt: new Date(recordedAt ?? now).toISOString(),
    }))
    if (checked.length === 0) return
    await this.serial(async () => {
      // After a failed open or write the file is looked at again, so a lock that has passed doesn't keep the log off.
      // A half written line then reads as a break. Until retryAfterMs has passed appends are refused at once
      if (!this.ok && this.tried && performance.now() >= this.quietUntil) await this.reopen()
      if (!this.ok || this.tip === null) throw new Error('event log is not healthy')
      if (options.id !== undefined && options.id === this.landed) {
        this.landed = null
        return
      }
      this.pendingId = options.id ?? null
      try {
        this.tip = await this.write(this.tip, checked)
      } catch (err) {
        // A half written line may be on disk, so nothing more is added until the file has been looked at again
        this.ok = false
        this.quietUntil = performance.now() + this.retryAfterMs
        throw err
      }
    })
  }

  // The current segment only. The last line written in this process is checked too, since no later line covers it
  // and a cut tail or an edited last line would otherwise pass. The tip and the file's size are taken in the append
  // queue, so they wait for appends called before the read. The lines up to that size never change, so they are read
  // outside it and no append waits for a read. One read runs at a time, shared by the callers who ask while it runs, so
  // many callers cost main one read
  verify(): Promise<Verification> {
    this.verifying ??= this.verifyOnce().finally(() => {
      this.verifying = null
    })
    return this.verifying
  }

  private async verifyOnce(): Promise<Verification> {
    const { tip, size } = await this.serial(async () => {
      const tip = this.tip
      if (tip === null) throw new Error('event log is not open')
      return { tip, size: await sizeOf(this.file(tip.segment)) }
    })
    let walked: Walk = { lines: 0, first: null, last: null, tip: ZERO, start: null, at: null, broken: false }
    try {
      walked = await walk(this.file(tip.segment), tip.start, size)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const last = walked.last ?? tip.first - 1
    if (walked.broken) return { ok: false, seq: last + 1 }
    if (last !== tip.seq) return { ok: false, seq: Math.min(last, tip.seq) + 1 }
    if (walked.tip !== tip.prev) return { ok: false, seq: tip.seq }
    return { ok: true }
  }

  // Every segment in order, each read through. Checking a file as it is read costs little next to parsing it, so history
  // is checked where it is used and not by a separate pass. A chain runs from a zero start through the files that
  // continue it and a break ends it. The segments below the one appends go to take no more lines, so they are read
  // outside the append queue. The rest are read as far as each file went when the read began, which is taken in the
  // queue so it waits for appends called before the read, and read outside it, so no append waits for a read and no
  // line is read half written. One read runs at a time, shared as verify's is
  history(): Promise<Segment[]> {
    this.listing ??= this.historyOnce().finally(() => {
      this.listing = null
    })
    return this.listing
  }

  private async historyOnce(): Promise<Segment[]> {
    const below = this.tip?.segment ?? 0
    const closed = await this.segments(await this.chosen(number => number < below), { segments: [], before: null })
    const open = await this.serial(async () => {
      const sizes = new Map<number, number>()
      for (const number of await this.chosen(number => number >= below)) sizes.set(number, await sizeOf(this.file(number)))
      return sizes
    })
    return (await this.segments([...open.keys()], closed, open)).segments
  }

  // The segment numbers chosen, none for a log with no folder yet
  private async chosen(choose: (number: number) => boolean): Promise<number[]> {
    try {
      return (await this.numbers()).filter(choose)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
  }

  // The segments given, each read through or as far as limits says, going on from what was read so far
  private async segments(numbers: readonly number[], from: Read, limits?: ReadonlyMap<number, number>): Promise<Read> {
    const segments = [...from.segments]
    let before = from.before
    for (const segment of numbers) {
      let found: Awaited<ReturnType<typeof scan>>
      try {
        found = await scan(this.file(segment), limits?.get(segment))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EISDIR') throw err
        segments.push({ segment, lines: 0, first: null, last: null, start: null, breaks: [1] })
        before = null
        continue
      }
      const { start, end, ...scanned } = found
      const follows = before !== null && before.end === start && (before.last === null || scanned.first === null || scanned.first === before.last + 1)
      const kind = start === null ? null : start === ZERO ? 'zero' : follows ? 'continues' : 'unlinked'
      segments.push({ segment, ...scanned, start: kind })
      before = { last: scanned.last, end }
    }
    return { segments, before }
  }
}

// What history has read so far, and how the last segment it read ended
type Read = { segments: Segment[], before: { last: number | null, end: string | null } | null }
