import type { Caller } from '../../api/envelope.ts'
import type { LimitName } from '../../api/limits.ts'
import type { GuardableAction, Part } from '../../api/ids.ts'
import type { Access, Call, Gate, GateTime, Guard, PluginTable, Provider } from '../../api/policy-jobs.ts'
import type { FloodControl } from '../flood-control/header.ts'
import type { Recording } from '../recording/header.ts'

// What the later parts give the router and what it offers them, each a small interface the tests fake. The router
// imports nothing from boot or the plugins manager

// One end of a channel as the router holds it. Node's MessagePort fits as it is. Electron's MessagePortMain wraps the
// data in its message event, so the Electron runtime adapts it
export type Port = {
  postMessage(message: unknown): void
  start(): void
  close(): void
  on(event: 'message' | 'messageerror' | 'close', listener: (value: unknown) => void): unknown
}

// What a plugin half's way in told the router, which it only passes on: ready, pong or stopped as sent, alive for
// anything main heard from a utility half, before its rate
export type Heard = (caller: Caller, kind: 'ready' | 'pong' | 'stopped' | 'alive') => void

// A way in closed under its plugin or was closed for a flood. Each listener runs before the router answers the calls
// the plugin held, so the plugins manager moves dependents to waiting first
export type WayClosed = (caller: Caller, reason: 'closed' | 'flood' | 'malformed') => void

// Raises the prompt behind a gate's ask and names the held request, or refuses: throttled while another ask from the
// same plugin is open, not-granted for an item that doesn't ask or while the stopped mode refuses it and with declined
// for one the human cancelled this run
export type AskRefusal = { code: 'throttled' } | { code: 'not-granted', reason?: 'declined' }
export type Asks = { raise(ask: string, access: Access): string | AskRefusal }

// Where an error's text goes, never to a reply or a record. plugin is whose code threw: a provider, the gate or a
// guard, or null for the core's own code. The text belongs in that plugin's debug, never the caller's, since a
// provider's or the gate's text can name paths
export type Debug = (entry: { plugin: string | null, caller: Caller, action: string, text: string }) => void

// A part serving the namespaces the contract's namespace table gives it, handed in under the part's name. It answers
// with its result or throws a refusal
export type Served = (call: Call) => Promise<unknown>

// A pick of another notes folder on its way, told to each editor window that hears core.folderLeaving. closed resolves
// once each said its notes are closed or is gone, at once with none to wait for, and never rejects. swapped is called in
// the step that hands the folder on: from then on each load that was told is refused unavailable in these namespaces
// until it said its notes are closed for this pick or a later one and was answered the id of the folder picked. end
// tells each how the pick ended, once
export type FolderLeave = { readonly closed: Promise<void>, swapped(namespaces: readonly string[]): void, end(): void }

// What the router offers the plugins manager, which calls it and is never called back but through what it handed in:
// its table, the namespaces it serves, the prompt behind an ask and the listeners for what the ways in heard
export type RouterDoor = {
  // Binds a half's port to its caller. The plugins manager calls it in the same step that mints the port, with utility
  // for the port of a utility process the core started, which the floor reads as the core's own record of it
  register(port: Port, caller: Caller, via?: 'port' | 'utility'): void
  // Ends a way: a planned stop or a revoked incarnation. Its calls answer code and nothing more arrives from it
  end(caller: Caller, code?: 'stopped' | 'crashed'): void
  // A lifecycle message down a half's own way: init, deps, stop or ping. Dropped when the way is gone
  send(caller: Caller, message: unknown): void
  // A policy job state, a plugin state or the grants snapshot changed, so the router asks the gate about live
  // subscriptions again. On a new grants snapshot it also has the gate judge every open call with power again
  changed(): void
  // changed() threw, so no open call was judged again: every open call with power a plugin holds answers policy-down
  // and every subscription of a plugin the gate holds ends
  revokeAll(): void
  // What a core module's topics speak of was replaced as a whole, as the notes folder is by a pick, or can be read
  // again: every live subscription of the module's topics hears one events.dropped, so its subscriber reads again
  resyncModule(module: string): void
  // The notes folder is about to be another one, namespaces the ones whose providers serve it. Every open call delivered
  // to a plugin ends stale with every call under it, and every read a provider of those namespaces performs for a call
  // of its own answers unavailable, whatever it read
  endForPick(namespaces: readonly string[]): void
  // Whether an editor window hears core.folderLeaving now
  folderHeard(): boolean
  // The notes folder is about to be left: the editor windows that hear it are told. One leave at a time
  tellFolderLeaving(): FolderLeave
  // An editor window said its notes are closed for a pick. False for a pick it was never told of
  notesClosed(caller: Caller, pick: number): boolean
  // An editor window was answered the id of the notes folder picked now
  folderIdAnswered(caller: Caller): void
  // Shutdown has begun. From this call on a policy job, guard or provider that is down answers stopped
  stopping(): void
  // A limit as the router enforces it for one plugin, so the start and stop deadlines follow the same values
  limit(plugin: string, name: LimitName): number
  // The plugin table the router reads plugin and policy job state from, on each call and with no copy
  read(table: PluginTable): void
  // A part serving the namespaces the namespace table gives it
  serve(part: Part, served: Served): void
  // The prompt behind the gate's ask
  asks(asks: Asks): void
  onWayClosed(listener: WayClosed): void
  onHeard(listener: Heard): void
  // hetu is about to quit. Told before the windows hear core.quitting
  onQuitting(listener: () => void): void
}

export type RouterOptions = {
  // The holder's interface while the policy job or role is on, else null. A provider by its namespace's holder
  gate: () => Gate | null
  guards: (id: string) => Guard | null
  providers: (id: string) => Provider | null
  // Flood control while the human has it on, else null, which counts nothing and says yes to everything
  floodControl: () => FloodControl | null
  // The gate module's count of the gate's time each caller spends in a second, which a listing spends too. None counts
  // nothing
  gateTime?: GateTime
  // Recording, which takes each call's record, the router's own core records and log.segments and log.verify. null
  // records nothing and serves no log
  recording: Recording | null
  // Whether the trusted window took input long enough to count a Confirm: past the input delay since it last showed or
  // gained focus. The runtime keeps the times. With nothing to ask, no Confirm counts
  armed?: (caller: Caller) => boolean
  // Takes one press main let through to the trusted window just before, so one press counts for one call. With nothing
  // to ask, no Confirm counts
  takePress?: (caller: Caller) => boolean
  // Whether a request from the trusted window can apply with no Confirm. With nothing to ask, it can
  appliesUnasked?: () => boolean
  debug?: Debug
  // ms since the epoch, for deadlines and the times records carry
  now?: () => number
  // A clock no change of the wall clock moves, for rates, the flood cap and timing a guard's answer
  clock?: () => number
  // The guards expected on an action, in the order they answer. Defaults to core/api's list, tests name others
  guardsFor?: (action: GuardableAction) => readonly string[]
}
