import { coreModuleIds, failSafeControls, LOCK_GUARD, providers, type CoreModuleId } from '../../api/ids.ts'
import { defaultLimits, MAX_TIMER_MS } from '../../api/limits.ts'
import type { GrantRiskClassifier } from '../../api/classes.ts'
import type { Gate, Guard, Opening, Provider, StorageRole } from '../../api/policy-jobs.ts'
import type { FloodControl } from '../flood-control/header.ts'
import type { Beating, Heartbeat, HeartbeatModule } from '../heartbeat/header.ts'
import type { Lock } from '../lock/header.ts'
import type { SecurityView } from '../security-view/header.ts'
import type { Exec } from '../providers/exec/header.ts'
import type { History } from '../providers/history/header.ts'
import type { Luoshu } from '../providers/luoshu/header.ts'
import {
  luoshuTopics, moduleRequires, type LuoshuPublish, type CoreModules as Holder, type CoreModulesOptions, type Handed, type ModuleChange, type ModuleReason,
  type ModuleState, type StorageModule,
} from './header.ts'

// The order the modules close in, the reverse of their start, so history closes before the luoshu it reads from and
// the gate closes last
const closing = [...coreModuleIds].reverse()

// The modules that run on through shutdown and the stopped mode until hetu ends, since they hold nothing open and the
// human's way back in needs them: flood control, recording, which writes the last records, the security view, which
// holds the stopped mode's choices for the Confirm and the lock, whose guard answers every write that still comes
const lasting: ReadonlySet<CoreModuleId> = new Set(['flood-control', 'recording', 'security-view', 'lock'])

const isModule = (id: string): id is CoreModuleId => (coreModuleIds as readonly string[]).includes(id)
// The modules among the controls the fail-safe at start covers: the judging modules and every expected guard a module
// holds
const failSafe = (id: CoreModuleId) => failSafeControls().includes(id)

// The one place the core modules are held, made by the join. The router reads the gate and the providers through here
// and the plugins manager the grant risk classifier and storage's clear, each null while its module is off or failed. A
// module that throws is refused per call and stops nothing
export class CoreModules implements Holder {
  private readonly dataDir: string
  private readonly installDir: string
  private readonly trash: CoreModulesOptions['trash']
  private readonly gateOf: Gate
  private readonly classifierOf: GrantRiskClassifier
  private readonly storageOf: StorageModule
  private readonly luoshuOf: Luoshu
  private readonly historyOf: History
  private readonly execOf: Exec
  private readonly floodControlOf: FloodControl
  private readonly heartbeatOf: HeartbeatModule
  // The heartbeat as the plugins manager tells it, each thing kept from throwing: a throw skips that beat with a fault.
  // Made once, since it is told on every message heard from a plugin
  private readonly heartbeatTold: Heartbeat
  private readonly securityViewOf: SecurityView
  private readonly lockOf: Lock
  private off = new Set<string>()
  // The modules whose last start threw or ran out of time and those whose last push threw
  private readonly startFailed = new Set<CoreModuleId>()
  private readonly pushFailed = new Set<CoreModuleId>()
  // The modules whose start runs now and each module's latest start, so a start that ran out of time and finishes late
  // can tell it was not the latest
  private readonly beginning = new Set<CoreModuleId>()
  private readonly attempts = new Map<CoreModuleId, number>()
  // Why a module was stopped, by shutdown or by the stopped mode. A stopped module stays stopped for the run
  private readonly stoppedFor = new Map<CoreModuleId, 'shutdown' | 'stopped-mode'>()
  private handed: Handed | null = null
  // True while start runs: every module reads starting until all are started and handed what they need
  private booting = false
  // The modules a fail-safe control failed at start left never begun, which read starting, are handed nothing and are
  // closed by nothing until the stopped mode. The lasting modules have no start and serve the stopped mode, so none is
  // among them
  private readonly unbegun = new Set<CoreModuleId>()
  // Shutdown began or the stopped mode: no module is started, handed anything or switched from then on
  private closed = false
  private halted = false
  // The notes folder the luoshu was last handed
  private luoshuHas: string | null = null
  // Whether exec was handed a view in this run
  private execHanded = false

  constructor(options: CoreModulesOptions) {
    this.off = new Set(options.off ?? [])
    this.dataDir = options.dataDir
    this.installDir = options.installDir
    this.trash = options.trash
    this.gateOf = options.gate
    this.classifierOf = options.grantRiskClassifier
    this.storageOf = options.storage
    this.luoshuOf = options.luoshu
    this.historyOf = options.history
    this.execOf = options.exec
    this.floodControlOf = options.floodControl
    this.heartbeatOf = options.heartbeat
    const told = (step: keyof Heartbeat) => (plugin: Beating) => {
      try {
        this.heartbeatOf[step](plugin)
      } catch {
        this.fault('heartbeat', step)
      }
    }
    this.heartbeatTold = Object.freeze({ started: told('started'), heard: told('heard'), stopped: told('stopped') })
    this.securityViewOf = options.securityView
    this.lockOf = options.lock
  }

  state(id: CoreModuleId): ModuleState {
    if (this.off.has(id)) return 'off'
    if (this.stoppedFor.has(id)) return 'stopped'
    if (this.handed === null || this.booting || this.beginning.has(id) || this.unbegun.has(id)) return 'starting'
    return this.startFailed.has(id) || this.pushFailed.has(id) ? 'failed' : 'on'
  }

  // Why a module reads as it does, null while on or starting: its switch, a start that threw or ran out of time, a push
  // that threw, shutdown or the stopped mode
  reason(id: CoreModuleId): ModuleReason {
    if (this.off.has(id)) return 'off'
    const stopped = this.stoppedFor.get(id)
    if (stopped !== undefined) return stopped
    if (this.handed === null || this.booting || this.beginning.has(id) || this.unbegun.has(id)) return null
    return this.startFailed.has(id) ? 'start-failed' : this.pushFailed.has(id) ? 'state-changed' : null
  }

  // Serving while on, so from its start until it is stopped. At shutdown the gate and the grant risk classifier are not
  // stopped and answer until the end
  private serving(id: CoreModuleId): boolean {
    return this.state(id) === 'on'
  }

  gate(): Gate | null {
    return this.serving('gate') ? this.gateOf : null
  }

  grantRiskClassifier(): GrantRiskClassifier | null {
    return this.serving('grant-risk-classifier') ? this.classifierOf : null
  }

  storage(): StorageRole | null {
    return this.serving('storage') ? this.storageOf : null
  }

  // Flood control and the security view have no start of their own, so each serves from the first call on unless the
  // human has it off, the stopped mode at start included
  floodControl(): FloodControl | null {
    return this.off.has('flood-control') ? null : this.floodControlOf
  }

  securityView(): SecurityView | null {
    return this.off.has('security-view') ? null : this.securityViewOf
  }

  heartbeat(): Heartbeat | null {
    return this.serving('heartbeat') ? this.heartbeatTold : null
  }

  // An expected guard by its id while its module is on, the lock the one a module holds. It answers from its own table,
  // so it needs nothing the luoshu holds
  guard(id: string): Guard | null {
    return id === LOCK_GUARD && this.serving('lock') ? this.lockOf.guard : null
  }

  // The provider serving a namespace, cache through storage. net has no module yet and answers null. A module serves
  // only while what it requires does
  provider(namespace: string): Provider | null {
    const id = Object.hasOwn(providers, namespace) ? (providers as Readonly<Record<string, string>>)[namespace] : undefined
    if (id === undefined || !isModule(id) || !this.serving(id) || moduleRequires[id].some(other => !this.serving(other))) return null
    switch (id) {
      case 'storage':
        return this.storageOf
      case 'luoshu':
        return this.luoshuOf.provider
      case 'history':
        return this.historyOf.provider
      case 'exec':
        return this.execOf.provider
      case 'lock':
        return this.lockOf.provider
      default:
        return null
    }
  }

  // Once, as the plugins manager starts, after the door's code is read and before any plugin starts: every module that
  // is on started one at a time, each start given readyMs, then each handed what it needs. The fail-safe controls go
  // first and alone: one of them failed leaves every other module never begun and never handed anything, for the
  // plugins manager's fail-safe
  async start(off: readonly string[], handed: Handed): Promise<void> {
    if (this.handed !== null || this.halted) return
    this.off = new Set(off)
    const before = this.states()
    this.handed = handed
    this.booting = true
    try {
      const first = coreModuleIds.filter(failSafe)
      const rest = coreModuleIds.filter(id => !failSafe(id))
      await this.marked(first)
      if (first.some(id => this.startFailed.has(id) || this.pushFailed.has(id))) {
        for (const id of rest) if (!lasting.has(id)) this.unbegun.add(id)
      } else await this.bring(rest)
    } finally {
      this.booting = false
    }
    this.tell(before, null)
  }

  // The modules among ids that are on, each begun in turn and then each handed what it needs. Shutdown or the stopped
  // mode during the start starts nothing more
  private async bring(ids: readonly CoreModuleId[]): Promise<void> {
    for (const id of ids) {
      if (this.closed) break
      if (!this.off.has(id)) await this.begin(id)
    }
    for (const id of ids) this.push(id)
  }

  // The fail-safe controls each begun and handed what it needs before the next begins, each marked on disk from before
  // its start until its first push returned. A start that hangs main leaves the marker of that one alone. A marker
  // that can't be written or cleared is a fault and the start goes on
  private async marked(ids: readonly CoreModuleId[]): Promise<void> {
    for (const id of ids) {
      if (this.closed) break
      if (this.off.has(id)) continue
      await this.mark(id, 'starting')
      await this.begin(id)
      this.push(id)
      await this.mark(id, 'started')
    }
  }

  private async mark(id: CoreModuleId, step: 'starting' | 'started'): Promise<void> {
    try {
      await this.handed?.[step](id)
    } catch {
      this.fault(id, 'marker')
    }
  }

  // The human's switches as they now stand. A module switched off is closed where it has a close and its lookups answer
  // null. One switched on again is started again where it has a start (given readyMs) and handed what it needs
  async apply(off: readonly string[]): Promise<void> {
    const was = this.off
    this.off = new Set(off)
    if (this.handed === null || this.closed) return
    for (const id of coreModuleIds) {
      if (this.closed) return
      if (was.has(id) === this.off.has(id)) continue
      // Read before the switch took, so the change is told from what the module was
      const before = new Map(this.states()).set(id, was.has(id) ? 'off' : this.startFailed.has(id) || this.pushFailed.has(id) ? 'failed' : 'on')
      if (this.off.has(id)) this.end(id)
      else {
        await this.begin(id)
        this.push(id)
      }
      this.tell(before, null, [id])
    }
  }

  // A new grants snapshot: the gate and exec are handed theirs. Answers whether a module's state changed with it
  bumped(): boolean {
    const before = this.states()
    this.push('gate')
    this.push('exec')
    return this.tell(before, null, ['gate', 'exec'])
  }

  // The real path of a notes folder of this run became known, which only exec takes. One not handed its view yet gets it
  // with that one. Answers whether exec's state changed
  folderKnown(): boolean {
    if (!this.execHanded) return false
    const before = this.states()
    this.push('exec')
    return this.tell(before, null, ['exec'])
  }

  // A new notes folder: the lock, the luoshu and history are handed it, the lock first so it tells the old folder's
  // locks unlocked before any module takes the new one. Answers whether a module's state changed with it. A luoshu that
  // is off takes the folder once it is on, but is told the one it had is left, so a write still running tells nobody
  picked(): boolean {
    const before = this.states()
    if (this.off.has('luoshu') && this.luoshuHas !== null && this.luoshuHas !== this.opening().folder) {
      try {
        this.openLuoshu(null)
      } catch {
        this.fault('luoshu', 'open')
      }
    }
    this.push('lock')
    this.push('luoshu')
    this.push('history')
    return this.tell(before, null, ['luoshu', 'history', 'lock'])
  }

  // Shutdown, once every plugin stopped: exec and history end what runs, the luoshu's watch ends and storage serves no
  // more, in that order. The gate, the grant risk classifier and the lasting modules answer to the end
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const id of closing) if (id !== 'gate' && id !== 'grant-risk-classifier' && !lasting.has(id)) this.halt(id, 'shutdown')
  }

  // The stopped mode, once every plugin stopped: every module closed in the reverse of its start, the gate last, so
  // nothing acts while nothing can be recorded. The lasting modules run on. Modules not yet started never start. off is
  // the human's switches as they stand, so a module switched off keeps reading off
  stop(off: readonly string[]): void {
    if (this.halted) return
    // Once shutdown began, the gate and the grant risk classifier answer to its end
    const shutdown = this.closed
    this.halted = true
    this.closed = true
    this.off = new Set(off)
    for (const id of closing) if (!lasting.has(id) && (!shutdown || (id !== 'gate' && id !== 'grant-risk-classifier'))) this.halt(id, 'stopped-mode')
  }

  private opening(): Opening {
    return { folder: this.handed?.folder() ?? null, dataDir: this.dataDir, installDir: this.installDir }
  }

  // A start that throws or runs past readyMs marks the module failed until a start goes through. hetu runs on
  // without it. History with no git to run is one, exec looking for a program on a path that stalls another. A start
  // that ran out of time and finishes late is closed again, unless a later start began meanwhile
  private async begin(id: CoreModuleId): Promise<void> {
    this.unbegun.delete(id)
    const attempt = (this.attempts.get(id) ?? 0) + 1
    this.attempts.set(id, attempt)
    this.beginning.add(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = Promise.resolve().then(() => this.run(id)).then(() => 'ok' as const, () => 'threw' as const)
    const late = new Promise<'late'>(resolve => {
      timer = setTimeout(() => resolve('late'), this.readyMs(id))
      timer.unref?.()
    })
    const outcome = await Promise.race([run, late])
    clearTimeout(timer)
    this.beginning.delete(id)
    if (outcome === 'ok') {
      this.startFailed.delete(id)
      // Stopped while it started: what the start opened is closed again
      if (this.stoppedFor.has(id)) this.end(id)
      return
    }
    this.startFailed.add(id)
    this.fault(id, outcome === 'late' ? 'start-timeout' : 'start')
    if (outcome === 'late') {
      void run.then(finished => {
        if (finished === 'ok' && this.attempts.get(id) === attempt) this.end(id)
      })
    }
  }

  private run(id: CoreModuleId): Promise<void> | void {
    if (id === 'storage') return this.storageOf.open(this.dataDir)
    if (id === 'history') return this.historyOf.start(this.dataDir)
    if (id === 'exec') return this.execOf.start(this.dataDir)
    if (id === 'heartbeat' && this.handed !== null) this.heartbeatOf.open(this.handed.heartbeat, step => this.fault('heartbeat', step))
  }

  // readyMs as the human set it for the module or for all, the default when it can't be read
  private readyMs(id: CoreModuleId): number {
    try {
      const ms = this.handed?.readyMs(id)
      if (typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0) return Math.min(ms, MAX_TIMER_MS)
    } catch {
      // A readyMs the plugins manager can't give leaves the default below
    }
    return defaultLimits.readyMs
  }

  // What a module is handed on each change, to every module that is not off, so a failed one is tried again with the
  // next. A throw marks it failed until a push goes through
  private push(id: CoreModuleId): void {
    const handed = this.handed
    if (handed === null || this.closed || this.off.has(id) || this.unbegun.has(id)) return
    let step = 'stateChanged'
    try {
      if (id === 'gate') this.gateOf.stateChanged(handed.grants())
      else if (id === 'exec') {
        this.execHanded = true
        this.execOf.role.stateChanged(handed.exec())
      } else if (id === 'luoshu') {
        step = 'open'
        this.openLuoshu(this.opening().folder)
      } else if (id === 'history' || id === 'lock') {
        step = 'open'
        const role = id === 'history' ? this.historyOf.role : this.lockOf.role
        role.open(this.opening())
      } else return
      this.pushFailed.delete(id)
    } catch {
      this.pushFailed.add(id)
      this.fault(id, step)
    }
  }

  private openLuoshu(folder: string | null): void {
    this.luoshuHas = folder
    this.luoshuOf.role.open({ ...this.opening(), folder, ...(this.trash === undefined ? {} : { trash: this.trash }) })
  }

  private end(id: CoreModuleId): void {
    try {
      if (id === 'luoshu') this.luoshuOf.close()
      else if (id === 'history') this.historyOf.close()
      else if (id === 'exec') this.execOf.close()
      else if (id === 'heartbeat') this.heartbeatOf.close()
    } catch {
      this.fault(id, 'close')
    }
  }

  // One module stopped for the run: closed where it has a close and was started, then told
  private halt(id: CoreModuleId, why: 'shutdown' | 'stopped-mode'): void {
    if (this.stoppedFor.has(id)) return
    const before = this.states()
    const ran = this.handed !== null && !this.off.has(id) && !this.unbegun.has(id)
    this.stoppedFor.set(id, why)
    if (ran) this.end(id)
    this.tell(before, why, [id])
  }

  private states(): Map<CoreModuleId, ModuleState> {
    return new Map(coreModuleIds.map(id => [id, this.state(id)]))
  }

  // Tells each change of a module's state since before, among ids. Starting is no change of its own. A module that
  // goes from starting to off or stopped never ran. Answers whether any changed
  private tell(before: ReadonlyMap<CoreModuleId, ModuleState>, why: string | null, ids: readonly CoreModuleId[] = coreModuleIds): boolean {
    let any = false
    for (const id of ids) {
      const was = before.get(id)!
      const now = this.state(id)
      if (was === now || now === 'starting' || (was === 'starting' && (now === 'off' || now === 'stopped'))) continue
      any = true
      const change: ModuleChange = now === 'on' ? (was === 'failed' ? 'recovered' : 'started') : now === 'failed' ? 'failed' : 'stopped'
      const reason = now === 'failed' ? this.reason(id) : change === 'stopped' ? (now === 'off' ? 'off' : why) : null
      if (id === 'lock' && was === 'on') this.release()
      try {
        this.handed?.changed(id, change, reason)
      } catch {
        // A listener that throws can't stop the change, the change already happened
      }
    }
    return any
  }

  // The lock left on, switched off or failed: no guard holds its locks, so each is told unlocked and it starts empty
  // when on again
  private release(): void {
    try {
      this.lockOf.role.release()
    } catch {
      this.fault('lock', 'release')
    }
  }

  private fault(id: CoreModuleId, step: string): void {
    try {
      this.handed?.fault(id, step)
    } catch {
      // Only the record of the fault is lost, what failed was already handled where it failed
    }
  }
}

// What the luoshu publishes through: only its two topics go out. A publish that throws never fails the write that
// made it. The join makes the luoshu with it
export function luoshuPublish(publish: LuoshuPublish): LuoshuPublish {
  return (topic, path, fields) => {
    if (!(luoshuTopics as readonly string[]).includes(topic)) return
    try {
      publish(topic, path, fields)
    } catch {
      // The note is already written, a publish that throws loses its event and never fails the write
    }
  }
}
