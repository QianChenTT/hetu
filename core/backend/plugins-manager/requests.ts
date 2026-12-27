import { createHash, randomUUID } from 'node:crypto'
import type { PendingRequest } from '../../api/actions.ts'
import { lapseOf, type Change, type ChangeEffect } from '../../api/changes.ts'
import { isSecurityControl } from '../../api/ids.ts'
import type { Caller } from '../../api/envelope.ts'
import type { Field } from '../../lib/event-log.ts'
import type { Press, ServedCall } from '../router/header.ts'
import type { Asked, Confirmed, SecurityView } from '../security-view/header.ts'
import type { Landing, PluginsRecording } from './header.ts'

// Requests that wait for the human at once from one sender: each window role and the core. A plugin's own asks wait
// within its firstUseAsks. A fixed cap and not a limit, so one window can't fill the places the trusted window
// and the core need
export const MAX_PENDING = 16
// Every request waiting at once, whoever sent it
const MAX_HELD = 4 * MAX_PENDING
// How long a Confirm waits for its record to land before it applies nothing
export const CONFIRM_RECORD_MS = 10_000

// What the requests need from the plugins manager, which owns the state
export type RequestHost = {
  effect(change: Change): ChangeEffect
  // Whether the core would refuse the change's Confirm as hetu stands, so it is never held. Asked again right before a
  // change lands its record or applies, since hetu may have stopped while it waited
  refuses(change: Change): boolean
  // The digest of the state files the change reads, read from disk
  fingerprint(change: Change): Promise<string>
  // Runs work with no other change applying meanwhile
  exclusive<T>(work: () => Promise<T>): Promise<T>
  // Applies a change, only from inside exclusive. confirmed is whether the human clicked its Confirm. unchanged says the
  // change found nothing to change, which a narrowing records nothing for
  applyNow(change: Change, confirmed: boolean): Promise<void | 'unchanged'>
  record(event: string, fields: Record<string, Field>, signal?: AbortSignal): Promise<Landing>
  // The security view while the human has it on, which decides whether a change waits and whether a Confirm counts,
  // and where a throw of it is recorded
  view(): SecurityView | null
  fault(step: string): void
  confirmOff(): boolean
  // The human cancelled a request a plugin's call raised
  declined(plugin: string, change: Change): void
  // The human cancelled any request, after it went
  cancelled?(change: Change): Promise<void>
  // A request was raised or went, so windows read core.status again
  changed(): void
  // Another request is first in line or none is, null, so what was seen of the one before counts for nothing
  firstChanged?(request: string | null): void
  // A clock no change of the wall clock moves, and how long a request must have been seen before its Confirm counts and
  // held before a notice's click opens the trusted window
  clock(): number
  delayMs: number
  // How long a Confirm waits for its record to land, CONFIRM_RECORD_MS unless a test names another
  recordMs?: number
  // Recording, which drains what waits to be recorded within ms and gives back how many records still wait, then
  // writes nothing until recording is off or resume is called
  recording: Pick<PluginsRecording, 'drain' | 'resume'>
}

// What a Confirm comes with: the press the router took for it, null for none, the page's number of the draw it stood in
// and what was typed
export type Confirming = { press: Press | null, draw: number, typed?: string }

// What a window's request comes with: the window that asked and the press the router took for it, left out for none.
// The router's own call is one
export type Asking = Pick<ServedCall, 'caller' | 'press'>

export type RequestAnswer = { applied: true } | { held: string }

// Why a request isn't held: not-granted for one the core would refuse to confirm, throttled with no place left for it
export type HoldRefusal = { code: 'throttled' | 'not-granted' }

// What a window's change the stopped mode refuses is answered, so the trusted window can say why. A plugin's call never
// gets the reason, since hetu's own state is none of its business
export const HETU_STOPPED = { code: 'not-granted', reason: 'hetu-stopped' } as const

// raisedBy is the plugin whose call raised the request, null for one a window or the core raised. at is the clock time
// it was raised and until the clock time it lapses at, null for one that waits until answered
type Held = {
  id: string, key: string, change: Change, fingerprint: Promise<string>, window: string, raisedBy: string | null, source: string, at: number, until: number | null
}

// The same text for a change whatever order its fields came in, so a change asked twice is found again and its hash
// in the records doesn't depend on how a window spelled it
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

// What the records say of a change: its kind, its target and the hash of the change as stored. Never a folder or a
// scope, which the hash stands for. An ask for a pair and its revoke name the root plugin and the field, a connect the
// plugin that asked and the field it would set, an install the plugins it installs and never its staging
function fieldsOf(change: Change, key: string): Record<string, Field> {
  const root = change.kind === 'identity.ask' || change.kind === 'identity.revoke' ? change.root : null
  const named = change.kind === 'plugin.install' ? change.plugins.map(plugin => plugin.id).join(',') : null
  const target = root ?? named ?? ('plugin' in change ? change.plugin : change.kind === 'allowUnsigned' ? change.hash : null)
  const fields: Record<string, Field> = {
    kind: change.kind,
    target: change.kind === 'limit.set' ? `${change.constant}:${change.plugin ?? 'all'}` : target,
  }
  if (change.kind === 'identity.ask' || change.kind === 'identity.revoke' || change.kind === 'consent.ask') fields.field = change.field
  fields.hash = createHash('sha256').update(key).digest('hex')
  return fields
}

const windowOf = (from: Caller) => (from.kind === 'window' ? from.role : from.kind)

// A security control switched off, which waits for the security view's typed word
const controlOff = (change: Change) => change.kind === 'plugin.off' && isSecurityControl(change.plugin)

// Security requests: the security view decides whether a change applies at once with its record, lands its record and
// applies or waits under a core id with the fingerprint of the state it read, until the trusted window's Confirm or
// Cancel. The Confirm record lands first, so a widening never applies without it. With the view off every change a
// window asks for applies unasked with its record first, while the editor window may only switch the view on again. One
// the trusted window asked for with no press waits all the same
export class Requests {
  private readonly held = new Map<string, Held>()
  private readonly host: RequestHost
  // The id of the request first in line, which the trusted window draws
  private firstId: string | null = null
  // The request whose confirmed change is being applied, one at a time in the change queue. It may leave the list
  // meanwhile, as hetu stops or as a class notice's own apply answers it, with no record of that: security.applied or
  // security.failed says how it ended
  private applying: Held | null = null

  constructor(host: RequestHost) {
    this.host = host
  }

  // The word the security view asks for before a request's Confirm counts, none while it is off or when it throws
  typed(change: Change): string | null {
    try {
      return this.host.view()?.mustType(change) ?? null
    } catch {
      this.host.fault('mustType')
      return null
    }
  }

  // Each request with its change, oldest first
  changes(): { id: string, change: Change }[] {
    this.lapse()
    return [...this.held.values()].map(({ id, change }) => ({ id, change }))
  }

  // Oldest first, the order the trusted window shows them in
  pending(): PendingRequest[] {
    this.lapse()
    return [...this.held.values()].map(({ id, change }) => ({ id, kind: change.kind, plugin: 'plugin' in change ? change.plugin : null }))
  }

  async request(change: Change, { caller: from, press }: Asking): Promise<RequestAnswer> {
    const key = canonical(change)
    const fields = { ...fieldsOf(change, key), window: windowOf(from) }
    const word = this.asked(change, from)
    // What the trusted window asked for with no press never applies unasked, unless it narrows. The router
    // refuses one while the Confirms or the security view are off, but it looks as the call comes, and either can go off
    // while the call waits on a folder or a dialog. Decided here, with nothing awaited between this and the word above
    const waits = press === undefined && from.kind === 'window' && from.role === 'trusted' && word !== 'apply'
    const asked = waits ? 'hold' : word
    if (asked === 'apply') {
      const applied = await this.host.exclusive(async () => {
        this.stillLet(change)
        return this.host.applyNow(change, false)
      })
      if (applied !== 'unchanged') void this.host.record('security.applied', { ...fields, by: 'narrows' })
      return { applied: true }
    }
    // The record still lands before anything widens
    if (asked !== 'hold') {
      await this.host.exclusive(() => this.landThenApply(change, { ...fields, by: asked === 'land' ? 'confirm-off' : 'view-off' }))
      return { applied: true }
    }
    this.stillLet(change)
    const held = this.hold(change, key, fields, null, MAX_PENDING, fields.window as string)
    if (typeof held !== 'string') throw held
    // Answered once the state it read is fingerprinted, so an edit made after the answer counts as a change
    await this.held.get(held)?.fingerprint
    return { held }
  }

  // A request a plugin's call or the core raised: never applied at once, since nobody clicked anything. A plugin may
  // hold open requests up to its limit, the same change asked again finds its id. source names whose places it takes,
  // the plugin or the core unless one is named
  raise(change: Change, raisedBy: string | null, limit: number, source?: string): string | HoldRefusal {
    const key = canonical(change)
    const window = raisedBy === null ? 'core' : 'plugin'
    return this.hold(change, key, { ...fieldsOf(change, key), window }, raisedBy, limit, source ?? raisedBy ?? 'core')
  }

  // source names whose places the request takes: a window role, the core or the plugin that raised it
  private hold(
    change: Change, key: string, fields: Record<string, Field>, raisedBy: string | null, limit: number, source: string,
  ): string | HoldRefusal {
    // First, so nothing raised once hetu stopped stands before the choice the stopped page offers
    if (this.host.refuses(change)) return { code: 'not-granted' }
    this.lapse()
    // The same change asked again finds the request and leaves its lapse where it was
    for (const one of this.held.values()) if (one.key === key) return one.id
    const open = [...this.held.values()].filter(one => one.source === source).length
    if (open >= limit || this.held.size >= MAX_HELD) return { code: 'throttled' }
    const id = randomUUID()
    const fingerprint = this.host.fingerprint(change).catch(() => 'unreadable')
    const lapse = lapseOf(change)
    const at = this.host.clock()
    const until = lapse === null ? null : at + lapse
    this.held.set(id, { id, key, change, fingerprint, window: fields.window as string, raisedBy, source, at, until })
    // So windows hear of it at the lapse though nothing reads the list then
    if (lapse !== null) setTimeout(() => this.lapse(), lapse).unref?.()
    void this.host.record('security.request', fields)
    this.moved()
    return id
  }

  // Whether a click on a notice may open the trusted window: with any request held, only once the one first in line was
  // raised host.delayMs ago, whatever id the click names or if it names none, since the window draws the first in line
  // and a click timed to land as a notice appears opens nothing even where the page that drew it is fooled. throttled for
  // one raised too lately, not-found for a named id that isn't held. With nothing held a click that names none opens
  opens(id: string | undefined): void {
    if (id !== undefined) this.heldOne(id)
    else this.lapse()
    const first = this.held.values().next()
    if (first.done !== true && this.host.clock() - first.value.at < this.host.delayMs) throw { code: 'throttled' }
  }

  // The request held under id once the lapsed are dropped, not-found for none
  private heldOne(id: string): Held {
    this.lapse()
    const one = this.held.get(id)
    if (one === undefined) throw { code: 'not-found' }
    return one
  }

  // The list changed: whoever counts how long the first in line is seen hears of another, and windows hear of the change
  private moved(): void {
    const first = this.held.keys().next()
    const id = first.done === true ? null : first.value
    const same = this.firstId === id
    this.firstId = id
    try {
      if (!same) this.host.firstChanged?.(id)
      this.host.changed()
    } catch {
      // Windows not told of this change see the list as it is at their next read of it
    }
  }

  // Drops each request whose time ran out, with its record. A lapsed request can't be confirmed
  private lapse(): void {
    const now = this.host.clock()
    for (const one of [...this.held.values()]) {
      if (one.until === null || now < one.until) continue
      this.dropUnanswered(one, 'security.lapsed')
    }
  }

  private dropUnanswered(one: Held, event: 'security.lapsed' | 'security.withdrawn'): void {
    this.drop(one.id)
    if (one !== this.applying) void this.host.record(event, { ...fieldsOf(one.change, one.key), window: one.window })
  }

  private drop(id: string): void {
    this.held.delete(id)
    this.moved()
  }

  // Only the trusted window's Confirm reaches here, which the router checks first. It counts only by its own
  // press, which had this request in view for host.delayMs in the draw the Confirm names, the security view on or off.
  // So a click aimed at the request before can't land on the next one drawn in its place, and one that waits here for
  // another change is judged by what its press saw and not by the time since. The security view says whether what was
  // typed is right. One whose state moved since the request is dropped as stale
  confirm(id: string, { press, draw, typed }: Confirming): Promise<void> {
    return this.host.exclusive(async () => {
      const one = this.heldOne(id)
      if (press === null || press.request !== id || press.draw !== draw) throw { code: 'throttled' }
      if (press.seenMs < this.host.delayMs) throw { code: 'throttled' }
      const confirmed = this.confirmed(one.change, typed)
      // A control's off waits for the view to be on again, where its word is asked
      if (confirmed === 'locked') throw { code: 'not-granted' }
      if (confirmed !== 'ok') throw { code: confirmed }
      const fields = { ...fieldsOf(one.change, one.key), window: 'trusted' }
      if (await this.host.fingerprint(one.change) !== await one.fingerprint) {
        // One that left the list while the state was read has its record already
        if (this.held.get(id) === one) {
          this.drop(id)
          void this.host.record('security.stale', fields)
        }
        throw { code: 'stale' }
      }
      // Looked up again once the record landed: a request withdrawn or lapsed while it landed applies nothing
      const takeUp = () => {
        this.lapse()
        if (this.held.get(id) !== one) return false
        this.applying = one
        return true
      }
      try {
        await this.landThenApply(one.change, { ...fields, by: 'confirm' }, takeUp)
      } finally {
        this.applying = null
      }
      this.drop(id)
    })
  }

  // The security view's word on a change a window asked for. Off, no security control goes off, a narrowing change
  // applies at once and every other one unasked, while the editor window may send only the change that switches the view
  // on again. A throw, or a word outside the list, applies nothing
  private asked(change: Change, from: Caller): Asked | 'unasked' {
    const effect = this.host.effect(change)
    const view = this.host.view()
    if (view === null) {
      const editor = from.kind === 'window' && from.role === 'editor'
      if (editor && !(change.kind === 'plugin.on' && change.plugin === 'security-view')) throw { code: 'not-granted' }
      if (controlOff(change)) throw { code: 'not-granted' }
      return effect === 'narrows' ? 'apply' : 'unasked'
    }
    let asked: unknown
    try {
      asked = view.asked(change, effect, from, this.host.confirmOff())
    } catch {
      // A throw leaves no word, which below records a fault and answers failed
    }
    if (asked === 'apply' || asked === 'land' || asked === 'hold') return asked
    this.host.fault('asked')
    throw { code: 'failed' }
  }

  // The security view's word on what was typed. While the view is off no word is asked, so any Confirm counts but one
  // that switches a security control off. A throw, or a word outside the list, counts nothing
  private confirmed(change: Change, typed: string | undefined): Confirmed | 'failed' | 'locked' {
    const view = this.host.view()
    if (view === null) return controlOff(change) ? 'locked' : 'ok'
    let confirmed: unknown
    try {
      confirmed = view.confirms(change, typed)
    } catch {
      // A view that throws gives no word, so the Confirm counts nothing and a fault is recorded below
    }
    if (confirmed === 'ok' || confirmed === 'invalid') return confirmed
    this.host.fault('confirms')
    return 'failed'
  }

  // Drops the requests a change made pointless, such as an update a newer one replaced, so none can be confirmed for
  // something the human no longer sees
  withdraw(match: (change: Change) => boolean): void {
    for (const one of [...this.held.values()]) {
      if (!match(one.change)) continue
      this.dropUnanswered(one, 'security.withdrawn')
    }
  }

  // In the same queue as a Confirm, so a Cancel made while a Confirm waits on its record waits for it and then finds
  // nothing to cancel
  cancel(id: string): Promise<void> {
    return this.host.exclusive(async () => {
      const one = this.heldOne(id)
      this.drop(id)
      void this.host.record('security.cancel', { ...fieldsOf(one.change, one.key), window: 'trusted' })
      if (one.raisedBy !== null) this.host.declined(one.raisedBy, one.change)
      await this.host.cancelled?.(one.change)
    })
  }

  // Refuses a change let on before hetu stopped. Nothing may be awaited between this and what it guards
  private stillLet(change: Change): void {
    if (this.host.refuses(change)) throw { ...HETU_STOPPED }
  }

  // The Confirm record on disk, or muted with recording off, then the change. A record that doesn't land in time
  // applies nothing, and a write that fails applies nothing either. Turning recording off is the one exception: it
  // writes what waits first and counts what still does in its own record, which is then the last one written,
  // and it applies even when that record is lost, since the log it switches off is what can't write. The drain and the
  // record share the one wait. takeUp says whether a Confirm's request is still held once its record landed, and marks it
  private async landThenApply(change: Change, fields: Record<string, Field>, takeUp: () => boolean = () => true): Promise<void> {
    this.stillLet(change)
    const stopping = change.kind === 'plugin.off' && change.plugin === 'recording'
    const whole = this.host.recordMs ?? CONFIRM_RECORD_MS
    const wait = stopping ? whole / 2 : whole
    // A drain that throws leaves how much still waits unknown, and the switch goes on all the same
    if (stopping) fields = { ...fields, unwritten: await Promise.resolve().then(() => this.host.recording.drain(wait)).catch(() => null) }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), wait)
    let landing: Landing
    try {
      landing = await this.host.record('security.confirm', fields, abort.signal)
    } finally {
      clearTimeout(timer)
    }
    if (landing === 'lost' && !stopping) throw { code: 'failed' }
    if (!takeUp()) {
      if (stopping) this.host.recording.resume()
      throw { code: 'not-found' }
    }
    try {
      // hetu may have stopped while the record landed
      this.stillLet(change)
      await this.host.applyNow(change, fields.by === 'confirm')
    } catch (err) {
      if (stopping) this.host.recording.resume()
      void this.host.record('security.failed', fields)
      // A change refused for the start's sake stays held, so its Confirm can come again once the start ended
      throw (err as { code?: unknown } | null)?.code === 'unavailable' ? err : { code: 'failed' }
    }
    void this.host.record('security.applied', fields)
  }
}
