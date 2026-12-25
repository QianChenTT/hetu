import * as z from 'zod'
import { seenText } from './capabilities.ts'
import { defaultLimits } from './limits.ts'
import { localName, MAX_QUALIFIED_LENGTH, pluginId, qualifiedName } from './ids.ts'
import { frozen, plainData } from './plain.ts'
import { pathProblem } from './scope.ts'
import { VERSION } from './version.ts'

export { VERSION }
export const MAX_LABEL_LENGTH = 512

// What travels on a port. Every message carries v and a kind
export const messageKinds = frozen([
  'init', 'ready', 'call', 'reply', 'cancel', 'event', 'ack', 'deps', 'ping', 'pong', 'stop', 'stopped',
] as const)
export type MessageKind = typeof messageKinds[number]

// The kind of a message in this version, or null for another version or no known kind. Read first, so nothing more of
// a message from another version is looked at
export function kindOf(message: unknown): MessageKind | null {
  if (typeof message !== 'object' || message === null) return null
  const { v, kind } = message as { v?: unknown, kind?: unknown }
  if (v !== VERSION || typeof kind !== 'string') return null
  return (messageKinds as readonly string[]).includes(kind) ? kind as MessageKind : null
}

// Call ids, request ids and content tokens. The core mints them at random, so only their shape is checked
export const token = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

// The caller's own label for one of the caller's clients, such as an OAuth client id, which can be a URL. The label
// reaches the callee, guards and the audit. Under a plugin root it is the field of the chain's pair, which the gate
// judges on the pair's own items. The trusted window lists it to revoke, so nothing in it draws as nothing. A field
// starting with # is refused, as its grant key would be empty
export const label = seenText(MAX_LABEL_LENGTH).refine(field => grantKeyOf(field) !== '')

// The part of a field a pair's grants, asks and revoke are keyed by: the field up to its first #, or the whole field
// when it holds none, so each session of one client shares the client's grants. The whole field stays the holder and
// what records name
export function grantKeyOf(field: string): string {
  const at = field.indexOf('#')
  return at === -1 ? field : field.slice(0, at)
}

const requestFields = {
  v: z.literal(VERSION),
  kind: z.literal('call'),
  id: z.int().nonnegative(),
  action: qualifiedName,
  parent: token.optional(),
  onBehalf: label.optional(),
}

// A call as the caller sends one, exactly these fields. The sender comes from the way in, never from the message. id
// is the caller's own number for matching the reply and parent names a live call delivered on the same port
export const request = z.strictObject({ ...requestFields, args: plainData(defaultLimits.argumentBytes) })
export type Request = z.infer<typeof request>

// The same envelope with args left unread. The router measures args against the caller's own cap, which the human may
// set
export const callEnvelope = z.strictObject({ ...requestFields, args: z.unknown() })

// A caller giving up on a call of its own, named by the id it sent
export const cancel = z.strictObject({ v: z.literal(VERSION), kind: z.literal('cancel'), id: z.int().nonnegative() })

// locked: another holder's lock is on a note the write reaches, with no word of who holds it
export const refusalCodes = frozen([
  'invalid', 'not-granted', 'not-found', 'needs-confirm', 'switched-off', 'unavailable', 'starting', 'policy-down',
  'guard-refused', 'guard-down', 'locked', 'throttled', 'timeout', 'stopped', 'crashed', 'failed', 'stale', 'tampered',
] as const)
export type RefusalCode = typeof refusalCodes[number]

// The refusals a plugin may answer a call with. The others describe the core's own state for the caller's call, which
// only the router gives, so a plugin's refusal with one of them reaches its caller as failed
export const calleeRefusalCodes = frozen([
  'invalid', 'not-granted', 'not-found', 'unavailable', 'throttled', 'timeout', 'stale', 'failed',
] as const satisfies readonly RefusalCode[])

// Fixed, so a reason never carries another principal's id, path or lease (the A-05 lesson)
// role-taken names the change no Confirm could apply, a role another plugin holds
export const reasonCodes = frozen(['declined', 'too-large', 'cycle', 'dependency', 'reserved-id', 'quota', 'not-text', 'role-taken'] as const)
export type ReasonCode = typeof reasonCodes[number]

// action is the caller's own action, as far as the router could read one. request names the held security request
// behind needs-confirm
export const refusal = z.strictObject({
  code: z.enum(refusalCodes),
  action: z.string().max(MAX_QUALIFIED_LENGTH, { abort: true }),
  reason: z.enum(reasonCodes).optional(),
  request: token.optional(),
})
export type Refusal = z.infer<typeof refusal>

// The caller's id back with the core's call id, then the result or the refusal
const replyHead = { v: z.literal(VERSION), kind: z.literal('reply'), id: z.int().nonnegative(), callId: token }
export const reply = z.discriminatedUnion('ok', [
  z.strictObject({ ...replyHead, ok: z.literal(true), result: plainData(defaultLimits.resultBytes) }),
  z.strictObject({ ...replyHead, ok: z.literal(false), refusal }),
])
export type Reply = z.infer<typeof reply>

export const windowRoles = frozen(['editor', 'trusted'] as const)
export type WindowRole = typeof windowRoles[number]

// Who made a call, as the way in names the caller. half is worker, host, page or a frame's name, which the manifest
// keeps apart from the other three. content is reserved for #97
export const caller = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plugin'), id: pluginId, half: localName, incarnation: z.int().positive() }),
  z.strictObject({ kind: z.literal('window'), role: z.enum(windowRoles), n: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal('content'), plugin: pluginId, token }),
])
export type Caller = z.infer<typeof caller>
export const isEditorWindow = (caller: Caller): boolean => caller.kind === 'window' && caller.role === 'editor'

// A call as the callee gets it. callId names it in the callee's answer and as the parent of the callee's sub-calls.
// deadline is in ms since the epoch. args were measured against the caller's cap on the way in. root is the caller at
// the root of the chain, beside onBehalf only, which that root set
export const delivery = z.strictObject({
  v: z.literal(VERSION),
  kind: z.literal('call'),
  callId: token,
  caller,
  action: qualifiedName,
  args: z.unknown(),
  deadline: z.int().nonnegative(),
  onBehalf: label.optional(),
  root: caller.optional(),
}).refine(given => (given.onBehalf === undefined) === (given.root === undefined), 'root beside onBehalf only')
export type Delivery = z.infer<typeof delivery>

// The callee's answer to a delivered call. The router measures the result against the callee's own cap and builds the
// refusal the caller gets from the code and reason only, so a callee can't hand on a request id the core never made
const answerHead = { v: z.literal(VERSION), kind: z.literal('reply'), callId: token }
export const answer = z.discriminatedUnion('ok', [
  z.strictObject({ ...answerHead, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ...answerHead, ok: z.literal(false), refusal }),
])
export type Answer = z.infer<typeof answer>

// The router telling a callee that a call delivered to it was given up, so its answer is no longer read
export const cancelled = z.strictObject({ v: z.literal(VERSION), kind: z.literal('cancel'), callId: token })

// The bus's own signals, which reach a subscriber unasked and outside its credits. events.dropped names topics the
// subscriber may have missed events on, so it reads again. events.ended names subscriptions the gate refused when the
// bus asked again
export const busSignals = frozen(['events.dropped', 'events.ended'] as const)
export type BusSignal = typeof busSignals[number]

// A path an event names, in the grammar a request's path holds
const eventPath = z.string().superRefine((value, ctx) => {
  const problem = pathProblem(value)
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem })
})

// What lock.changed carries beside its path: whether the note is locked now and when its lock ends, in milliseconds
// since the epoch, null once it isn't. Never who holds it
export const lockFields = z.union([
  z.strictObject({ locked: z.literal(true), until: z.int().nonnegative() }),
  z.strictObject({ locked: z.literal(false), until: z.null() }),
])
export type LockFields = z.infer<typeof lockFields>

// What luoshu.changed carries beside its path: at a move's new end, from names the end it left
export const movedFields = z.strictObject({ from: eventPath.optional() })
export type MovedFields = z.infer<typeof movedFields>

// The topics core modules publish, each with a path. hears is who the bus gives one to: a subscriber the gate lets list
// the path, or only one that reads it. fields is what one carries beside its path, null for nothing. pathFields names
// the fields that hold a path, which a subscriber hears only when the gate lets it hear that path too. A module's
// publish of a topic not here, or with other fields, reaches nobody
export type ModuleTopic = {
  readonly hears: 'list' | 'read'
  readonly fields: z.ZodType<Record<string, unknown>> | null
  readonly pathFields?: readonly string[]
}
export const moduleTopics: Readonly<Record<string, ModuleTopic>> = Object.freeze(Object.assign(Object.create(null), {
  'luoshu.changed': Object.freeze({ hears: 'list', fields: movedFields, pathFields: Object.freeze(['from']) }),
  'luoshu.outside': Object.freeze({ hears: 'list', fields: null }),
  'lock.changed': Object.freeze({ hears: 'read', fields: lockFields }),
}))

// An event as the bus pushes it: a topic and maybe a path, never content, lock.changed its lock's state too and
// core.window whether the window it goes to is maximized. seq counts the subscriber's events from 1 and is what an ack
// names. A topic in the events namespace is a signal and never an event
const eventHead = { v: z.literal(VERSION), kind: z.literal('event'), seq: z.int().positive() }
const withFields = new Set(['lock.changed', 'core.window', 'core.folderLeaving'])
const pathEvent = z.strictObject({
  ...eventHead,
  topic: qualifiedName.refine(topic => !topic.startsWith('events.'), 'a signal').refine(topic => !withFields.has(topic), 'carries fields'),
  path: eventPath.optional(),
})
const windowEvent = z.strictObject({ ...eventHead, topic: z.literal('core.window'), maximized: z.boolean() })
const movedEvent = z.strictObject({ ...eventHead, topic: z.literal('luoshu.changed'), path: eventPath, from: eventPath })
const lockChangedEvent = z.union([
  z.strictObject({ ...eventHead, topic: z.literal('lock.changed'), path: eventPath, locked: z.literal(true), until: z.int().nonnegative() }),
  z.strictObject({ ...eventHead, topic: z.literal('lock.changed'), path: eventPath, locked: z.literal(false), until: z.null() }),
])
export const event = z.union([pathEvent, movedEvent, lockChangedEvent, windowEvent])
export type BusEvent = z.infer<typeof event>

// core.folderLeaving as the editor window hears it: the pick's number and what became of it. It carries no seq, since it
// takes no credit and no ack frees it, so a window past its credits hears it all the same. The states are
// folderLeavingStates in actions.ts
export const folderLeavingEvent = z.strictObject({
  v: z.literal(VERSION), kind: z.literal('event'), topic: z.literal('core.folderLeaving'),
  pick: z.int().positive(), state: z.enum(['leaving', 'swapped', 'stays']),
})

// A signal carries no seq, since no ack frees it. The topics it names are the subscriber's own
export const signal = z.strictObject({
  v: z.literal(VERSION),
  kind: z.literal('event'),
  topic: z.enum(busSignals),
  topics: z.array(qualifiedName).min(1),
})
export type Signal = z.infer<typeof signal>

// A subscriber done with its events up to seq, which gives the bus room to send it more. The SDK sends one per batch and
// one when it goes idle. A seq past the last event sent counts as the last
export const ack = z.strictObject({ v: z.literal(VERSION), kind: z.literal('ack'), seq: z.int().nonnegative() })
export type Ack = z.infer<typeof ack>
