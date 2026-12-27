import { mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { uptime } from 'node:os'
import path from 'node:path'
import { retried } from '../../lib/disk.ts'
import { EventLog, type Opened } from '../../lib/event-log.ts'
import { resolveDataDir } from '../lib/data-dir.ts'
import { defaultSwitches, StateStore, type Check, type SecurityState } from './state.ts'

export type BootOptions = {
  packaged: boolean
  installDir: string
  env: Record<string, string | undefined>
  platform: string
}

// gone is boot's own result: switches with no file although hetu has run here before
export type BootCheck = Omit<Check, 'result'> & { result: Check['result'] | 'gone' }

export type Booted = {
  // What to run with. After a failed check it differs from the files and must never be written back whole
  state: SecurityState
  suspect: boolean
  checks: BootCheck[]
  // The one writer of the state, passed on so no second store races it
  store: StateStore
  log: EventLog
  dataDir: string
  release: () => Promise<void>
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM is a process that exists and can't be signalled
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// The locks this process holds or is taking, so a second boot of it is refused and a lock naming its pid with none held
// is one an earlier run left
const held = new Set<string>()
// An empty lock this young may be a start that hasn't written its pid yet
const YOUNG_MS = 5000

// Who holds the lock, or null when it was left by a run that is gone. A pid is only a name: after a crash Windows can hand
// the pid to any program within seconds, so there it says nothing. Electron's single-instance lock, which main takes in
// the same folder before boot, is on Windows a file the running hetu holds open, so no other hetu gets here while it
// runs, whichever user or path it comes by. On macOS and Linux that lock is given up once its socket in the temp folder
// can't be reached, though its hetu still runs, so the pid decides. A lock from before this boot of the machine is stale
// whatever its pid. Reuse within one uptime still reads as live there
// https://source.chromium.org/chromium/chromium/src/+/refs/tags/156.0.8078.159:chrome/browser/process_singleton_posix.cc
async function holderOf(file: string, platform: string): Promise<string | null> {
  if (platform === 'win32') return null
  let text: string
  let written: number
  try {
    written = (await retried(() => stat(file), file, 'read')).mtimeMs
    text = await retried(() => readFile(file, 'utf8'), file, 'read')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    // Fails closed, a lock that can't be read may well be held
    throw new Error(`can't read ${file}: ${(err as NodeJS.ErrnoException).code ?? 'unknown'}`)
  }
  if (written < Date.now() - uptime() * 1000) return null
  if (text.trim() === '') return Date.now() - written < YOUNG_MS ? 'a hetu that is starting' : null
  const pid = Number(text)
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  // lock refused a second boot of this process already
  if (pid === process.pid) return null
  return alive(pid) ? `another hetu (pid ${pid})` : null
}

// Two hetus on one folder would write over each other's state and fork the log. A lock left by a run that is
// gone is taken over. Two starts racing over the same stale lock can both get in, if Electron's single-instance lock let
// both come this far
async function lock(dataDir: string, platform: string): Promise<() => Promise<void>> {
  const file = path.join(dataDir, 'hetu.lock')
  const inUse = (holder: string) => new Error(`${holder} is using ${dataDir}. If no hetu is running, remove ${file}`)
  if (held.has(file)) throw inUse(`this process (pid ${process.pid})`)
  held.add(file)
  try {
    await take(file, platform, inUse)
  } catch (err) {
    held.delete(file)
    throw err
  }
  let released = false
  return async () => {
    // Once only, and only its own lock, in case a takeover put someone else's there
    if (released) return
    released = true
    held.delete(file)
    let text: string
    try {
      text = await retried(() => readFile(file, 'utf8'), file, 'read')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    if (text === String(process.pid)) await retried(() => rm(file, { force: true }))
  }
}

async function take(file: string, platform: string, inUse: (holder: string) => Error): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    let handle
    try {
      handle = await open(file, 'wx')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 0) throw err
      const holder = await holderOf(file, platform)
      if (holder !== null) throw inUse(holder)
      await retried(() => rm(file, { force: true }))
      continue
    }
    try {
      await handle.writeFile(String(process.pid))
    } catch (err) {
      // The write's error is the one that goes up, a handle that won't close is held until hetu quits
      await handle.close().catch(() => {})
      // A lock left here is empty or holds a pid the write cut short. The next start takes it over, off Windows once it
      // is old or its pid is gone, while a cut pid that reads as live fails closed with the file to remove
      await rm(file, { force: true }).catch(() => {})
      throw err
    }
    await handle.close()
    return
  }
}

// The log may be down, so logging never stops a boot
async function record(log: EventLog, event: string, fields: Record<string, string | boolean> = {}): Promise<void> {
  try {
    await log.append(event, fields)
  } catch {
    // The log's own healthy says it is down
  }
}

// Holds no policy and starts nothing, it reads and checks the state and says what it found. wireCore hands what it
// found to the plugins manager and its log to the router
export async function boot(options: BootOptions): Promise<Booted> {
  const { dataDir } = resolveDataDir(options)
  await mkdir(dataDir, { recursive: true })
  const release = await lock(dataDir, options.platform)
  try {
    return await checked(dataDir, options.platform, release)
  } catch (err) {
    await release()
    throw err
  }
}

async function checked(dataDir: string, platform: string, release: () => Promise<void>): Promise<Booted> {
  const log = new EventLog(dataDir)
  let opened: Opened | null = null
  try {
    opened = await log.open()
  } catch {
    // Notes stay usable with the log down, log.healthy says so
  }

  const store = new StateStore(dataDir, platform)
  const loaded = await store.load()
  const checks: BootCheck[] = loaded.checks.map(c => ({ ...c }))
  let suspect = loaded.suspect

  // A missing switches file is a new install only if nothing says hetu ran here before. A log that couldn't be opened
  // says nothing, so a wipe then reads as a new install. A missing luoshu file is a luoshu not picked yet, never gone
  const ranBefore = (opened !== null && (opened.lastSeq > 0 || opened.broken !== null))
    || checks.some(c => c.result !== 'absent')
  const missing = checks.filter(c => c.check === 'switches' && c.result === 'absent')
  if (ranBefore) {
    for (const check of missing) check.result = 'gone'
    if (missing.length > 0) suspect = true
  }

  // Defaults loosen nothing, every core plugin on, so they go in without a confirmation. Written so the next boot can
  // tell a wipe from a new install. Written before anything is logged, so a crash in between can't leave records that
  // make the next boot read a new install as a wipe. A write that fails still does, once, accepted
  const state = loaded.state
  const written: { file: string, error?: string }[] = []
  for (const check of missing) {
    try {
      await store.writeSwitches(defaultSwitches())
      written.push({ file: check.check })
    } catch (err) {
      written.push({ file: check.check, error: (err as NodeJS.ErrnoException).code ?? 'unknown' })
    }
  }

  // With recording off nothing goes in, boot's core records included. Only switches that checked out can turn it off
  // and the defaults record, so a wipe or an edit is still recorded
  if (!state.switches.off.includes('recording')) {
    for (const check of checks) {
      const fields: Record<string, string> = { check: check.check, result: check.result }
      if (check.id !== undefined) fields.id = check.id
      await record(log, 'boot.check', fields)
    }
    if (suspect) await record(log, 'boot.suspect')
    for (const { file, error } of written) {
      await (error === undefined
        ? record(log, 'boot.default-written', { file })
        : record(log, 'boot.default-failed', { file, error }))
    }
  }

  return {
    state, suspect, checks, store, log, dataDir, release,
  }
}
