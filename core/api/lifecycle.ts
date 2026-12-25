import * as z from 'zod'
import { VERSION } from './envelope.ts'
import { MAX_ID_LENGTH, pluginId, qualifiedName } from './ids.ts'
import { pluginVersion } from './plugin-version.ts'
import { API_VERSION, MAX_LIST } from './manifest.ts'
import { frozen } from './plain.ts'

// Why a plugin is refused, found, waiting, off, stopped, crashed or failed, as the plugin list shows it and init hands
// on as lastStop. Fixed codes, so none carries another principal's id, path or lease
export const stopReasons = frozen([
  // its check: files gone, a manifest outside the schema or naming another id, an api range outside this core, bytes
  // that don't match, a null signer allowUnsigned doesn't name, any other signer until provenance lands, a reserved id, a
  // requires list it may not have, a host entry the core runs nowhere, a requires cycle, a state entry that failed its
  // check or is in a newer format, a role another plugin's entry holds
  'missing', 'invalid', 'install-only', 'id', 'api', 'tampered', 'unsigned', 'signer', 'reserved-id', 'requires',
  'place', 'cycle', 'entry', 'newer', 'role-taken',
  // found with no entry yet, waiting for the human's approval
  'new',
  // its run: no ready in time, a start that threw or code that didn't load, its way closed or flooded, a core module
  // whose push threw, a worker the relay cut off for a message that wasn't text within the cap, a utility process that
  // exited by itself, was killed or missed its beats and mcp-http-handler's bind on its port, taken by another program or failing otherwise
  'start-timeout', 'start-failed', 'closed', 'flood', 'state-changed', 'malformed', 'exited', 'killed',
  'unresponsive', 'port-taken', 'bind-failed',
  // held back because the log or a control at start failed and hetu stopped
  'control-failed',
  // who stopped it: the human's switch, the human, the core's own shutdown, an update or a removal. A core plugin
  // Recover reset waits for Restart hetu
  'off', 'human', 'shutdown', 'update', 'removed', 'restart-hetu',
] as const)
export type StopReason = typeof stopReasons[number]

// Why a utility half's bind failed, which it tells the core itself. The plugin then reads failed and not crashed,
// since nothing crashed
export const bindFailures = frozen(['port-taken', 'bind-failed'] as const)
export type BindFailure = typeof bindFailures[number]

// What a requirement was when its dependent had to wait
export const dependencyWhys = frozen(['absent', 'new', 'off', 'refused', 'api', 'failed', 'crashed', 'waiting', 'stopped'] as const)
export type DependencyWhy = typeof dependencyWhys[number]

const whys = dependencyWhys.join('|')
const dependency = new RegExp(`^dependency:([a-z0-9]+(?:[_-][a-z0-9]+)*):(?:${whys})$`)

// A dependent names only its own direct requirement, an id it declared itself, with why that one can't serve it
export function dependencyReason(id: string, why: DependencyWhy): string {
  return `dependency:${id}:${why}`
}

export const reason = z.string().max(MAX_ID_LENGTH + 32, { abort: true }).refine(
  value => (stopReasons as readonly string[]).includes(value) || (dependency.test(value) && pluginId.safeParse(value.split(':')[1]).success),
  'not a fixed reason',
)

// What a plugin hears of each of its own requires and plugin.call targets: ready to call, starting, which the SDK
// retries, or not there
export const depStates = frozen(['ready', 'starting', 'unavailable'] as const)
export type DepState = typeof depStates[number]

// By a plugin's id, or by a role's action for the role's holder
const deps = z.record(z.union([pluginId, qualifiedName]), z.enum(depStates))
  .refine(entries => Object.keys(entries).length <= 2 * MAX_LIST, 'too many')
  .transform(entries => Object.assign(Object.create(null), entries) as typeof entries)

const head = { v: z.literal(VERSION) }

// The core's first message on a half's way. lastStop is why the plugin last stopped or waited in this run, null on its
// first start. previousVersion is the version an update replaced, until the new version reaches ready once
export const init = z.strictObject({
  ...head,
  kind: z.literal('init'),
  id: pluginId,
  incarnation: z.int().positive(),
  api: z.literal(API_VERSION),
  deps,
  lastStop: reason.nullable(),
  previousVersion: pluginVersion.nullable(),
})
export type Init = z.infer<typeof init>

// The state of the plugin's requires and plugin.call targets again, sent whenever one of them changes
export const depsMessage = z.strictObject({ ...head, kind: z.literal('deps'), deps })
export type Deps = z.infer<typeof depsMessage>

// From the plugin once its start resolved. Carries nothing, the way in names the half
export const ready = z.strictObject({ ...head, kind: z.literal('ready') })

// From the core: flush within graceMs and answer stopped, after which the way is ended either way
export const stop = z.strictObject({ ...head, kind: z.literal('stop'), graceMs: z.int().nonnegative() })
export type Stop = z.infer<typeof stop>

// From the plugin once its stop is done. With no stop asked it says start threw, which ends a starting run as
// start-failed, and after ready it counts for nothing. A half whose start threw still answers a later stop with another
export const stopped = z.strictObject({ ...head, kind: z.literal('stopped') })

// The heartbeat on a worker's port. A plugin that misses heartbeatMisses in a row reads unresponsive until it answers
export const ping = z.strictObject({ ...head, kind: z.literal('ping') })
export const pong = z.strictObject({ ...head, kind: z.literal('pong') })
