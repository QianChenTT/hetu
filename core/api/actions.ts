import * as z from 'zod'
import { MAX_SCOPES_PER_TYPE, screenText, text, type Capability, type CapabilityType } from './capabilities.ts'
import {
  askedCapability, change, clientName, MAX_ASK_ITEMS, MAX_CLIENT_ID_LENGTH, MAX_REDIRECT_LENGTH, type ChangeKind,
} from './changes.ts'
import { label, token, type Caller } from './envelope.ts'
import { MAX_SHORTCUTS, RESERVED_KEYS, SHORTCUT } from './keys.ts'
import { MAX_COMMIT_MESSAGE, MAX_COMMIT_PATHS, MAX_LOG_PAGE } from './exec.ts'
import type { LimitName } from './limits.ts'
import { coreNamespaces, localName, MAX_ID_LENGTH, pluginId, qualifiedName, frameOwner } from './ids.ts'
import { bindFailures } from './lifecycle.ts'
import { frozen } from './plain.ts'
import { actionPathProblem } from './paths.ts'
import { hidesOnScreen, MAX_SCOPE_LENGTH } from './scope.ts'
import { MAX_LIST, type ViewSpec } from './manifest.ts'
import type { LogSegment, LogVerification, PluginState, PolicyJobState } from './policy-jobs.ts'
import { imagePath, MAX_VIEW_BINDINGS, type ThemeSpec } from './ui.ts'

// The core actions, the bus's events.* actions and the provider actions with their argument schemas. A plugin's own
// actions come from its manifest and their args stay opaque. ui.* comes with the runtime and the drawer, so it has no
// action here yet. Each provider's own step settles its list: net has none yet

// Where it always was for the router and the gate. paths.ts holds it apart from zod, so the SDK hands it to plugins
export { actionPathProblem }

// A path as the caller wrote it, for every action. The matcher judges this text at precheck and the provider's prepare
// canonicalises it. A spelling no canonical path holds or a dot segment is refused here, so it answers invalid before
// precheck could answer not-granted whatever the gate's state. A caller can so tell its own bad spelling from a
// missing grant. Shape reads only the caller's own text
const path = z.string().min(1).max(MAX_SCOPE_LENGTH).superRefine((value, ctx) => {
  const problem = actionPathProblem(value)
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem })
})
// A path a callee read, which a link in the luoshu can give a name outside the grammar. filterReadable drops such a path
// rather than failing the call, since it matches no grant
const readPath = z.string().min(1).max(MAX_SCOPE_LENGTH)
const nothing = z.strictObject({}).optional()
const sha256 = z.string().regex(/^[0-9a-f]{64}$/)

// Paths gate.filterReadable takes in one call
export const MAX_FILTER_PATHS = 1024
// Paths one lock.set, lock.clear or lock.held names
export const MAX_LOCK_PATHS = 64
// Topics one subscribe or unsubscribe names. A half holds at most topicsPerHalf in all
export const MAX_CALL_TOPICS = 64

// The topics the core sends, to windows only and never with a path: core.status says to read core.status again,
// core.security that a security change was applied, core.quitting that hetu ends after a short grace, so a window can
// keep a draft, core.window, to one window alone, whether that window is maximized, and core.showing, to the trusted
// window alone, that main counts its delays anew until the page says again what is drawn
export const coreTopic = frozen({ status: 'core.status', security: 'core.security', quitting: 'core.quitting', window: 'core.window', showing: 'core.showing' } as const)
export const coreTopics = frozen(Object.values(coreTopic))

// A topic a subscriber names: one the core sends or a plugin's <id>.<name>. The core's other namespaces carry no
// topic. events.dropped and events.ended reach every subscriber unasked
const topic = qualifiedName.refine(name => {
  const namespace = name.slice(0, name.indexOf('.'))
  if (namespace === 'core') return (coreTopics as readonly string[]).includes(name)
  return !(coreNamespaces as readonly string[]).includes(namespace)
}, 'not a topic')
const topics = z.strictObject({ topics: z.array(topic).min(1).max(MAX_CALL_TOPICS) })

// Who may call a core action: any caller, a hetu window, the trusted window, the door, the utility
// process the core started, or the plugin the root of a chain called, under that call, when the chain carries a pair. The floor decides
// these and never the gate, so a failed gate can't block the way out. A value the floor has no rule for refuses every
// caller
export type CoreFrom = 'any' | 'windows' | 'trusted' | 'door' | 'pair'

// Why a utility half refused a request at its door, the only reasons core.refused takes: the Host, an Origin or a
// Sec-Fetch-Site, the route or method, a size, the rate, the token, bytes or headers that don't parse and a request
// too slow
export const refusedReasons = frozen(['host', 'origin', 'method', 'size', 'rate', 'token', 'malformed', 'timeout'] as const)
export type RefusedReason = typeof refusedReasons[number]
// The most refusals one report counts, far above what a door can refuse in the second a report covers
export const MAX_REFUSAL_COUNT = 1_000_000
// The most fields one core.identities call names
export const MAX_FIELDS_ASKED = 64
// live: args.call names a live call delivered to the caller on the same way in, which the part serving the action gets
// a view of. press: from the trusted window it approves a change, always for the Confirm and for a request or a folder
// pick only while one can apply with no Confirm. Then it needs a press of the human's that
// main heard in that window just before and that went down past its input delay. joins: like calls in one second are one audit record
// with their count, though the namespace keeps each call's own
export type CoreAction = {
  readonly from: CoreFrom, readonly args: z.ZodType, readonly live?: true, readonly press?: 'always' | 'while-unasked', readonly joins?: true
}

// A provider action. capability null is a free action: the caller's own storage and cache and clearing locks, which the
// provider keys by the caller the router names and a listing. scope names the argument the raw
// scope comes from, ends a move's from and to in that order. access is what a history action does with its paths,
// which the router puts in the scope itself. also is a second requirement on some of the ends, judged at both stages
// like the first and on the ends prepare gave at decide. A write stays one audit record and reads are coalesced.
// filter list keeps only the result's paths the gate's canList allows
export type ProviderAction = {
  readonly capability: CapabilityType | null
  readonly args: z.ZodType
  readonly scope: 'path' | 'paths' | 'ends' | 'command' | null
  readonly access?: 'read' | 'commit'
  readonly also?: { readonly capability: CapabilityType, readonly ends: readonly End[] }
  readonly write: boolean
  readonly filter?: 'list'
}

// A move's two ends, in the order its raw and canonical scopes hold them
export const ends = frozen(['from', 'to'] as const)
export type End = typeof ends[number]

// The most names one luoshu.list call looks at, so no listing costs the gate and main more than this
export const LIST_PAGE = 1000

// Frozen one level down with no prototype. A deep freeze would reach into the schemas, which keep caches
function lookup<T extends object>(entries: Record<string, T>): Readonly<Record<string, T>> {
  for (const entry of Object.values(entries)) Object.freeze(entry)
  return Object.freeze(Object.assign(Object.create(null), entries))
}

const target = z.strictObject({ plugin: pluginId })
// A frame entry's name, which is never the name of another half
const frameName = localName.refine(name => name !== 'worker' && name !== 'host' && name !== 'page', 'the name of another half')
// A frame's single-use URL as main minted it: the host of its plugin's frames, a token of 32 hex digits, then a path in the
// plugin
const frameUrl = z.string().max(MAX_SCOPE_LENGTH).regex(/^hetu:\/\/([a-z0-9-]+\.views)\/[0-9a-f]{32}\/[a-z0-9/._-]*$/)
  .refine(url => frameOwner(url.slice('hetu://'.length, url.indexOf('/', 'hetu://'.length))) !== null, 'no plugin\'s frames')
// The theme's variables as the editor page sets them. hetu's own names, and values with no character that could end a
// declaration, open a rule or load anything, since main writes them into a stylesheet
const MAX_THEME_VARIABLES = 32
const themeVariables = z.record(z.string().max(48).regex(/^--hetu-[a-z][a-z0-9-]*$/), z.string().max(200).regex(/^[A-Za-z0-9 #,._-]*$/))
  .refine(variables => Object.keys(variables).length <= MAX_THEME_VARIABLES, `at most ${MAX_THEME_VARIABLES} variables`)

// The Install button's flow (D-673, D-676). The human picks a zip or a folder in main's dialog, or pastes a GitHub
// link whose release main lists the zip assets of. The core copies the source into a staging folder of its own and
// answers what it found there. Install then sends plugin.install through security.request, held like every other
// change, and its one Confirm installs the plugins the human ticked from those staged bytes and approves each with the
// hash of what it wrote, so the bytes shown are the bytes that run. Each is the trusted window's alone, and
// none approves a change. The window never sends a path or a download link: main
// stages what its own dialog picked and keeps a release's zips, so the window names a zip only by its place in the
// list main answered. The core may drop a staging nobody installed or cancelled, as it does once one is installed

// The longest link the human may paste
export const MAX_LINK_LENGTH = 2048
// The most assets GitHub holds in one release
export const MAX_RELEASE_ZIPS = 1000

const link = screenText(MAX_LINK_LENGTH)

const installTable = {
  // The OS dialog over the trusted window for a plugin zip or a folder holding one plugin or several, the pick staged
  // at once in main. null when the human cancelled
  'app.stagePicked': { from: 'trusted', args: z.strictObject({ source: z.enum(['zip', 'folder']) }) },
  // The latest release of the GitHub repository a link names, or the release it names, with its zip assets under a
  // handle main keeps the list by. Only the latest release found is kept
  'core.findRelease': { from: 'trusted', args: z.strictObject({ link }) },
  // Downloads one zip of the release found under the handle by its place in the list and stages it
  'core.stage': { from: 'trusted', args: z.strictObject({ release: token, zip: z.int().min(0).max(MAX_RELEASE_ZIPS - 1) }) },
  // Cancel: the staging dropped with nothing installed
  'core.unstage': { from: 'trusted', args: z.strictObject({ staged: token }) },
} satisfies Record<string, CoreAction>

const coreTable = {
  // The caller as its way in names it
  'core.self': { from: 'any', args: nothing },
  // Only for a live call delivered to the caller on the same way in. Gives back the paths both the caller and the
  // call's own caller may read, never one actionPathProblem refuses, a dot segment among them, gate on or off
  'gate.filterReadable': {
    from: 'any',
    args: z.strictObject({ call: token, paths: z.array(readPath).max(MAX_FILTER_PATHS) }),
    live: true,
  },
  // What a window's banner shows, read again whenever core.status is sent
  'core.status': { from: 'windows', args: nothing },
  // The event log the core writes: each file's chain as history reads it and whether the open file checks out. A
  // window only, until the first-party shipper, which log.read is kept for
  'log.segments': { from: 'windows', args: nothing },
  'log.verify': { from: 'windows', args: nothing },
  'security.request': { from: 'windows', args: z.strictObject({ change }), press: 'while-unasked' },
  // requestId is the request a needs-confirm refusal or a request named. typed is what the human typed to prove
  // attention, which the core checks where the change asks for it. draw is the page's number of the drawing its Confirm
  // stood in, as app.drawn named it
  'security.confirm': { from: 'trusted', args: z.strictObject({ requestId: token, draw: z.int().positive(), typed: z.string().max(MAX_ID_LENGTH).optional() }), press: 'always' },
  'security.cancel': { from: 'trusted', args: z.strictObject({ requestId: token }) },
  // Opens the trusted window, at the named request or else at the plugin list, and focuses one already open. Only a
  // human's click on a core control sends it, a notice's included
  'app.openSecurity': { from: 'windows', args: z.strictObject({ requestId: token.optional() }).optional() },
  // What the trusted window draws: the plugin list, the switches, the requests waiting and the stopped mode
  'security.list': { from: 'trusted', args: nothing },
  // The human's stop of a sandboxed plugin, from the plugin list only. A restart widens nothing, so any window may
  'core.stop': { from: 'trusted', args: target },
  'core.restart': { from: 'windows', args: target },
  'app.quit': { from: 'windows', args: nothing },
  // A window's own Minimize, Maximize (Restore while maximized) and Close, which act on the calling window alone. Close
  // goes the way the system's own close button does
  'app.minimize': { from: 'windows', args: nothing },
  'app.maximize': { from: 'windows', args: nothing },
  'app.close': { from: 'windows', args: nothing },
  'app.relaunch': { from: 'trusted', args: nothing },
  // The trusted page's word on what it shows: main's number of the showing as the page last heard it, its own number of
  // the draw, the request whose Confirm is in it, null for none, and whether it is painted yet. Main counts both delays
  // from a painted one and answers its own number with what is left of each
  'app.drawn': {
    from: 'trusted', joins: true,
    args: z.strictObject({ showing: z.int().nonnegative(), draw: z.int().positive(), request: token.nullable(), painted: z.boolean() }),
  },
  // The OS folder dialog over the trusted window, the folder picked then asked for as luoshu.pick in main, which waits
  // for the Confirm. Answers as security.request does, or null when the human cancelled
  'app.pickFolder': { from: 'trusted', args: nothing, press: 'while-unasked' },
  ...installTable,
  // What a plugin may do with one note through the editor bridge, from the gate: read it, write it and which ui items
  // it holds. The drawer asks before it serves a plugin anything about an open note. With no path, the ui items alone
  'gate.reach': { from: 'windows', args: z.strictObject({ plugin: pluginId, path: path.optional() }) },
  // Each plugin's declared views and theme with whether it runs, which the drawer reads again on core.status and
  // core.security
  'core.views': { from: 'windows', args: nothing },
  // A single-use URL main serves one of a running plugin's frames from, out of the bytes it started with
  'editor.frame': { from: 'windows', args: z.strictObject({ plugin: pluginId, frame: frameName }) },
  // The frame at that URL is gone. navigated says it loaded again, which the core records
  'editor.frameGone': { from: 'windows', args: z.strictObject({ url: frameUrl, navigated: z.boolean() }) },
  // The frame at that URL took focus with no press of the human's in it and was pulled back, which the core records
  'editor.focusTaken': { from: 'windows', args: z.strictObject({ url: frameUrl }) },
  // The keys a plugin's views bound, named the page's way, in place of the ones sent before. A key pressed in a frame
  // never reaches the page, so main matches these itself while focus is in one of the plugin's frames
  'editor.viewKeys': { from: 'windows', args: z.strictObject({ plugin: pluginId, keys: z.array(z.string().min(1).max(64)).max(MAX_VIEW_BINDINGS) }) },
  // The shortcuts views declare that open one now, in place of the ones sent before, a key two plugins hold left out until
  // the human picks. Main takes these while focus is in any plugin's frame, so nothing but a key a manifest may declare
  'editor.shortcuts': {
    from: 'windows', args: z.strictObject({ keys: z.array(z.string().regex(SHORTCUT).refine(key => !RESERVED_KEYS.includes(key), 'a reserved key')).max(MAX_SHORTCUTS) }),
  },
  // A single-use URL main serves one image of the notes folder from for a plugin's image node, inside that plugin's
  // luoshu.read scope. Only the editor window's drawer gets one
  'editor.image': { from: 'windows', args: z.strictObject({ plugin: pluginId, path: imagePath }) },
  // The theme the editor page set, at its start and on each change, which main serves at the root of each frame's
  // ticket as hetu-theme.css. Offered to frames, never checked in one
  'editor.theme': { from: 'windows', args: z.strictObject({ variables: themeVariables }) },
  // The editor page kept its drafts after core.quitting, so a quit need not wait out its grace. Only the editor window
  // may say it, main refuses any other window
  'editor.draftsKept': { from: 'windows', args: nothing },
  // A one-time token for dragging a note out of one of a plugin's frames, inside that plugin's luoshu.read scope. Only
  // the editor window gets one
  'editor.dragToken': { from: 'windows', args: z.strictObject({ plugin: pluginId, path }) },
  // A drag token dropped on the editor, answered once with the plugin that asked for it and its note
  'editor.dropToken': { from: 'windows', args: z.strictObject({ token: z.string().regex(/^[0-9a-f]{32}$/) }) },
  // The refusals at the door since mcp-http-handler's last report for one reason, which the core writes as
  // <plugin id>.refused coalesced by reason. The count is the plugin's own claim, which the core can't check, so the
  // record says countedBy plugin
  'core.refused': {
    from: 'door',
    args: z.strictObject({ reason: z.enum(refusedReasons), count: z.int().positive().max(MAX_REFUSAL_COUNT) }),
  },
  // mcp-http-handler's bind on its port failed. The plugins manager ends the calling half with the reason and the plugin reads failed. It
  // names no plugin, so a half speaks only about itself
  'core.bindFailed': { from: 'door', args: z.strictObject({ reason: z.enum(bindFailures) }) },
  // The plugin the root of a chain called asks the human for items for the chain's pair, read from the chain and never
  // from an argument. Answers at once: waiting for the human, or granted when the pair holds them all
  'core.identityAsk': { from: 'pair', args: z.strictObject({ capabilities: z.array(askedCapability).min(1).max(MAX_ASK_ITEMS) }) },
  // What a utility half asks the core about the pairs its plugin roots: for each field whether the pair holds items,
  // holds none or was revoked in this run
  'core.identities': { from: 'door', args: z.strictObject({ fields: z.array(label).min(1).max(MAX_FIELDS_ASKED) }) },
  // A utility half asks the human to connect a client, which its calls then carry as field. The core raises the request
  // and answers at once with a handle it made, which the same plugin collects the answer with. Never a handle from the
  // plugin. redirect is null for a client on this computer that reaches the plugin over its local pipe
  'core.consentAsk': {
    from: 'door',
    args: z.strictObject({
      client: screenText(MAX_CLIENT_ID_LENGTH),
      name: clientName.nullable(),
      redirect: screenText(MAX_REDIRECT_LENGTH).nullable(),
      field: label,
    }),
  },
  // The human's answer to the connect a handle names: waiting, yes or no, each of yes and no once, then gone
  'core.consentAnswer': { from: 'door', args: z.strictObject({ handle: token }) },
} satisfies Record<string, CoreAction>
export const coreActions = lookup<CoreAction>(coreTable)

// The bus's actions, which the router serves itself. The floor decides who may name which topic and the gate judges a
// subscribe to another plugin's topics under events.subscribe, scoped by topics. A publish names one topic the
// caller's own manifest declared, with a path at most and never content. Acknowledging is the ack message, not a call.
// does is what the bus does with it. A subscribe names the capability the gate judges it under
export type EventAction = { readonly args: z.ZodType } & (
  | { readonly does: 'subscribe', readonly capability: CapabilityType }
  | { readonly does: 'unsubscribe' }
  | { readonly does: 'publish' }
)

const eventTable = {
  'events.subscribe': { args: topics, does: 'subscribe', capability: 'events.subscribe' },
  'events.unsubscribe': { args: topics, does: 'unsubscribe' },
  'events.publish': { args: z.strictObject({ topic: qualifiedName, path: path.optional() }), does: 'publish' },
} satisfies Record<string, EventAction>
export const eventActions = lookup<EventAction>(eventTable)
// The subscribe with the capability it is judged under, which the router asks the gate about again for every
// subscription the bus holds
const subscribeName = 'events.subscribe' satisfies keyof typeof eventTable
export const subscribeAction = frozen({ action: subscribeName, capability: eventTable[subscribeName].capability })

const key = z.strictObject({ key: localName })
const keyed = z.strictObject({ key: localName, value: z.unknown() })
// Line breaks and nothing else a screen could hide, since a window draws the message as it is. It reaches git on stdin
const commitMessage = z.string().min(1).max(MAX_COMMIT_MESSAGE, { abort: true })
  .refine(value => !hidesOnScreen(value.replaceAll('\n', '')), 'a character that could hide')
// A commit by its full id, never a name git would resolve
const commitId = z.string().regex(/^[0-9a-f]{40}$/)

const providerTable = {
  'luoshu.read': {
    capability: 'luoshu.read',
    args: z.strictObject({ path }),
    scope: 'path',
    write: false,
  },
  // The file paths under folder, the whole luoshu when it is left out, in name order after the one named, a page at a
  // time. A caller sees the names it may list or read and never a version, which would say what a note holds
  'luoshu.list': {
    capability: null,
    args: z.strictObject({ folder: path.optional(), after: path.optional() }),
    scope: null,
    write: false,
    filter: 'list',
  },
  // baseVersion is the hash of the bytes the writer read, left out for a note that doesn't exist yet
  'luoshu.write': {
    capability: 'luoshu.write',
    args: z.strictObject({ path, text: z.string(), baseVersion: sha256.optional() }),
    scope: 'path',
    write: true,
  },
  // To the OS's bin. baseVersion is the hash of the bytes the remover read, and a note that moved on since answers
  // stale, so a plugin that writes a note and can't read it can't bin it any more than it can write over it
  'luoshu.remove': {
    capability: 'luoshu.write', args: z.strictObject({ path, baseVersion: sha256 }), scope: 'path', write: true,
  },
  // Never onto a note that exists. Write on both ends and read on the one it leaves, or a plugin that writes everywhere
  // could carry a note it can't read into a folder it reads
  'luoshu.move': {
    capability: 'luoshu.write',
    args: z.strictObject({ from: path, to: path }),
    scope: 'ends',
    also: { capability: 'luoshu.read', ends: ['from'] },
    write: true,
  },
  // Locks the notes at these paths for ms from now, so no other holder's write, remove or move reaches them. The holder
  // is the caller's own chain: the root plugin and the pair it carries, never a name in the arguments. Setting a lock
  // the caller already holds renews it. The lock module clamps ms to its cap
  'lock.set': {
    capability: 'lock.set',
    args: z.strictObject({ paths: z.array(path).min(1).max(MAX_LOCK_PATHS), ms: z.int().min(1) }),
    scope: 'paths',
    write: true,
  },
  // A plugin clears only the locks its own chain holds and a window any lock, the human taking a note over
  'lock.clear': { capability: null, args: z.strictObject({ paths: z.array(path).min(1).max(MAX_LOCK_PATHS) }), scope: null, write: true },
  // Which of these paths are locked, by anyone, never by whom. The caller reads every one
  'lock.held': {
    capability: 'luoshu.read', args: z.strictObject({ paths: z.array(path).min(1).max(MAX_LOCK_PATHS) }), scope: 'paths', write: false,
  },
  'storage.get': { capability: null, args: key, scope: null, write: false },
  'storage.set': { capability: null, args: keyed, scope: null, write: true },
  'storage.delete': { capability: null, args: key, scope: null, write: true },
  'cache.get': { capability: null, args: key, scope: null, write: false },
  'cache.set': { capability: null, args: keyed, scope: null, write: true },
  'cache.delete': { capability: null, args: key, scope: null, write: true },
  // The notes at these paths as they are now, into hetu's own history as one commit. A path with no note is recorded
  // as removed
  'history.commit': {
    capability: 'history',
    access: 'commit',
    args: z.strictObject({ paths: z.array(path).min(1).max(MAX_COMMIT_PATHS), message: commitMessage }),
    scope: 'paths',
    write: true,
  },
  // The commits that changed one note, newest first
  'history.log': {
    capability: 'history',
    access: 'read',
    args: z.strictObject({ path, limit: z.int().min(1).max(MAX_LOG_PAGE).optional() }),
    scope: 'path',
    write: false,
  },
  // One note's text as a commit holds it. A restore writes it back through luoshu.write
  'history.read': {
    capability: 'history', access: 'read', args: z.strictObject({ path, commit: commitId }), scope: 'path', write: false,
  },
  // One command as its argument array, which has to be one the caller's manifest declared. The caller gives no
  // environment, no working directory and no input
  'exec.run': {
    capability: 'exec', args: z.strictObject({ command: z.array(text).min(1).max(MAX_SCOPES_PER_TYPE) }), scope: 'command', write: true,
  },
} satisfies Record<string, ProviderAction>
export const providerActions = lookup<ProviderAction>(providerTable)

// A role: an action the core names and the one plugin holding capability serves, delivered to it as this same action.
// from is who may call it, which the floor decides as for a core action and never the gate. onBehalf says every call
// names the label it is made for, so the holder's calls under it are judged for that pair beside its own items
export type RoleAction = { readonly from: CoreFrom, readonly capability: CapabilityType, readonly args: z.ZodType, readonly onBehalf: boolean }

const roleTable = {
  // A request that passed every check at the door: its body as text and its mcp- headers, on behalf of the label the
  // door named. The plugin answers a status and a body, which the door checks
  'door.handle': {
    from: 'door',
    capability: 'door.handle',
    onBehalf: true,
    args: z.strictObject({
      body: z.string(),
      headers: z.record(z.string(), z.string()).refine(headers => Object.keys(headers).length <= MAX_LIST, 'too many headers'),
    }),
  },
} satisfies Record<string, RoleAction>
export const roleActions = lookup<RoleAction>(roleTable)

// Each action's args as a caller writes them, from the literal tables before lookup widens their keys to strings
type ArgsOf<T extends Record<string, { readonly args: z.ZodType }>> = { [A in keyof T]: z.input<T[A]['args']> }
export type ActionArgs = ArgsOf<typeof coreTable> & ArgsOf<typeof eventTable> & ArgsOf<typeof providerTable> & ArgsOf<typeof roleTable>

// A security change waiting for the human: its kind and the plugin it names or that raised it, null for a change no
// plugin is named in. A window draws it as a notice that opens the trusted window
export type PendingRequest = { id: string, kind: ChangeKind, plugin: string | null }

// Why hetu stopped: a control that judges yes or no failed at start or the event log failed while hetu ran, with the
// lifecycle reason. again says the restart marker held a log failure from an earlier run, so hetu didn't restart
export type StoppedMode = { control: string, why: 'failed' | 'start-failed', reason: string | null, again: boolean }

// The reason of a control whose start marker the run before left: its start hung main and the run was ended
export const START_HUNG = 'start-hung'

// The words that name why hetu stopped, the same in the trusted window and in the native box
export function stoppedCause(mode: StoppedMode): string {
  return mode.why === 'start-failed' ? `hetu stopped: ${mode.control} failed at start` : 'hetu stopped: the event log can’t write'
}

// One plugin as the trusted window's plugin list shows it: where its code came from (the core's own modules, the door
// or the plugin folder) and where it runs (in the core, in main, in a utility process, in a sandboxed worker or in the
// editor page), its state and why, whether it is a security control, the human's switch and, for a plugin-folder
// plugin, each item it was granted. madeFor is the side of this hetu the manifest's api range is on for a plugin
// refused api, null for any other
export type ListedPlugin = {
  id: string
  from: 'core' | 'door' | 'folder'
  place: 'core' | 'host' | 'utility' | 'sandboxed'
  state: PluginState
  reason: string | null
  security: boolean
  on: boolean
  items: { capability: Capability, off: boolean, firstUse: boolean }[]
  // The class the grant risk classifier policy job gave a plugin-folder plugin, null for none known, which counts as 4, and for a
  // core module or core plugin
  class: number | null
  madeFor: 'older' | 'newer' | null
}

// A request waiting for the human in the core's own words, with the word to type where the change asks for one. root
// and field are the pair of an ask for a pair's items or the one a connect gives, the field in quotes in the text,
// both null for every other request
export type HeldRequest = PendingRequest & { text: string, notes: string[], type: string | null, root: string | null, field: string | null }

// One pair as the trusted window's identities list shows it, from what the plugins manager holds for the run: the root
// plugin's id, the field, the items and whether the human revoked it
export type ListedIdentity = { root: string, field: string, items: Capability[], revoked: boolean }

// What the trusted window draws: the plugin list, the switches that weaken a check, the requests waiting, oldest
// first, the identities and the stopped mode
export type SecurityList = {
  plugins: ListedPlugin[]
  switches: {
    devMode: string[]
    execAnyCommand: string[]
    skipVerification: boolean
    allowUnsigned: string[]
    confirmOff: boolean
  }
  // The values the human set, for all plugins and for each one. A constant not named runs at the fixed value
  limits: { all: Partial<Record<LimitName, number>>, plugins: Record<string, Partial<Record<LimitName, number>>> }
  // The notes folder, null for none picked
  luoshu: string | null
  requests: HeldRequest[]
  identities: ListedIdentity[]
  stopped: StoppedMode | null
  // The start scanned the plugin folder. Until then plugins of the folder may be missing from the list
  scanned: boolean
  // The startup flow is due: decided at start while the plugin folder held no plugin and ended for the run once one is
  // installed. Never while hetu is stopped
  startupDue: boolean
}

// What a window's banner shows: each policy job's state, the plugins crashed, failed or unresponsive that nobody restarted, the
// switches that weaken a check, whether the event log takes appends, whether a luoshu folder is picked, the in-page
// plugins ready, the requests
// waiting for the human and the stopped mode
export type CoreStatus = {
  // The gate's and the grant risk classifier's states, each read from its module
  policyJobs: { readonly gate: PolicyJobState, readonly 'grant-risk-classifier': PolicyJobState }
  crashed: string[]
  devMode: string[]
  allowUnsigned: number
  skipVerification: boolean
  // The core modules the human switched off, in their order, each but a policy job, whose state shows already
  modulesOff: string[]
  logWrites: boolean
  luoshuPicked: boolean
  pending: PendingRequest[]
  stopped: StoppedMode | null
  // The kinds of state file that failed their check at this start or went missing after an earlier run, never a path.
  // Empty once a start finds them all as written
  suspect: StateKind[]
}

export type StateKind = 'switches' | 'luoshu' | 'plugins'

// What an action answers with where that is settled: the router's own actions and the luoshu's, which keep the daemon's
// shape with version the SHA-256 hex of the note's bytes. Every other action answers unknown until its provider's step
export type ActionResults = InstallResults & {
  'core.self': Caller
  'core.status': CoreStatus
  'security.list': SecurityList
  'security.request': { applied: true } | { held: string }
  'gate.filterReadable': string[]
  'core.refused': null
  'core.bindFailed': null
  'core.identityAsk': { asked: 'waiting' | 'granted' }
  'core.identities': { field: string, holds: 'items' | 'none' | 'revoked' }[]
  'core.consentAsk': { handle: string }
  'core.consentAnswer': { answer: 'waiting' | 'yes' | 'no' | 'gone' }
  'log.segments': LogSegment[]
  'log.verify': LogVerification
  'events.subscribe': { standing: string[] }
  'events.unsubscribe': null
  'events.publish': null
  // path is where the note is, the canonical path the luoshu resolved and the gate judged, whatever the caller spelled
  'luoshu.read': { text: string, version: string, path: string }
  'luoshu.write': { version: string }
  'luoshu.remove': null
  'luoshu.move': null
  'luoshu.list': { paths: string[], next: string | null }
  // ms is the time the lock was set for, after the cap
  'lock.set': { ms: number }
  'lock.clear': null
  // One entry for each path asked about that is locked, in the order asked, the path as the caller spelled it and
  // when its lock ends in milliseconds since the epoch. A path no lock holds is left out
  'lock.held': { locks: { path: string, until: number }[] }
  'app.pickFolder': { applied: true } | { held: string } | null
  'app.drawn': DelaysLeft
  'app.minimize': null
  'app.maximize': null
  'app.close': null
  'gate.reach': { read: boolean, edit: boolean, uiRead: boolean, list: boolean, verbs: string[] }
  'core.views': { plugins: CoreViewsPlugin[] }
  'editor.frame': { url: string }
  'editor.frameGone': null
  'editor.focusTaken': null
  'editor.viewKeys': null
  'editor.shortcuts': null
  'editor.image': { url: string }
  'editor.theme': null
  'editor.draftsKept': null
  'editor.dragToken': { token: string }
  'editor.dropToken': { plugin: string, path: string }
  // null when the notes hold nothing the last commit doesn't
  'history.commit': { commit: string | null }
  'history.log': { commits: HistoryCommit[] }
  'history.read': { text: string, version: string }
  'exec.run': ExecResult
}

// The page's word on what it shows, app.drawn's arguments: main's number of the showing as the page last heard it, the
// page's own number of the draw, the request whose Confirm is in it and whether it is painted yet
export type DrawnWord = { showing: number, draw: number, request: string | null, painted: boolean }
// Main's answer: its number of the showing now, then the ms left of INPUT_DELAY_MS and of the request's FIRST_IN_LINE_MS
export type DelaysLeft = { showing: number, input: number, confirm: number }

// One commit as history.log lists it. author is who the change was made for, the caller's client when the call named
// one, and committer the caller that asked for the commit
export type HistoryCommit = { commit: string, author: string, committer: string, date: string, message: string }

// How a command ended: its exit code or the signal that ended it, with what it wrote as text. truncated says output
// past the cap was dropped
export type ExecResult = { code: number | null, signal: string | null, stdout: string, stderr: string, truncated: boolean }

// One plugin as core.views lists it: one that declares views or a theme, whatever its state
export type CoreViewsPlugin = {
  plugin: string
  name: string
  running: boolean
  // Whether it has a worker, which a view needs to draw
  worker: boolean
  views: Record<string, ViewSpec>
  theme: ThemeSpec | null
}
export type ResultOf<A extends string> = A extends keyof ActionResults ? ActionResults[A] : unknown

// Why a link or a source gave nothing to install. A link: not a GitHub repository or release, no release, no zip asset,
// GitHub's rate limit or no network, a download pointing off GitHub's hosts, a zip gone since the release was read, one
// that doesn't match the checksum GitHub lists, past the time limit, stopped as hetu quit or an answer GitHub doesn't
// give. A zip or folder: it doesn't read, a name that could land outside the staging, two names for one file, a link
// or other special entry, an encrypted entry, past the cap on entries or bytes, not a folder, two plugins with one id,
// or no plugin in it
export const installProblems = frozen([
  'not-github', 'no-release', 'no-zip', 'rate-limited', 'offline', 'off-github', 'not-found', 'digest-mismatch', 'timed-out',
  'cancelled', 'bad-answer', 'invalid', 'name', 'duplicate', 'special', 'encrypted', 'too-many', 'too-big', 'not-a-folder', 'same-id',
  'none',
] as const)
export type InstallProblem = typeof installProblems[number]

// One zip asset of a release, its file name and size in bytes
export type ReleaseAsset = { name: string, bytes: number }
// A release found: the handle main keeps its zips under, its tag and each zip in the order core.stage picks by
export type FoundRelease = { release: string, tag: string, assets: ReleaseAsset[] } | { problem: InstallProblem }

// Why one plugin found can't be installed: its manifest doesn't parse or check out, it asks for what only hetu's own
// install holds, it needs a core API this hetu doesn't have, its id is one hetu keeps or a folder for it is in the
// plugin folder that the human never approved, which an install would replace unseen
export type StagedProblem = 'invalid' | 'install-only' | 'api' | 'reserved' | 'unapproved'

// One plugin found: its id, the name and version its manifest gives, null where it didn't read, what it asks for, the
// class the grant risk classifier would give it with every plugin found that can install installed too (null for none
// known) and the classifier's lines on why, as an approval's Confirm shows them. replaces is the version it replaces,
// null for a new one. digest is the SHA-256 of the manifest's bytes as staged, which the Confirm sends back. For one
// refused api, madeFor is the side of this hetu its api range is on and removedTypes the types a later major removed
// that it names. capabilities is empty while it names one, since the rest of its list is not what it asked for
export type StagedPlugin = {
  id: string
  name: string | null
  version: string | null
  capabilities: Capability[]
  // What the approval says of the shortcut one of its views is opened with, null for none
  shortcut: string | null
  class: number | null
  lines: string[]
  replaces: string | null
  digest: string
  problem: StagedProblem | null
  madeFor: 'older' | 'newer' | null
  removedTypes: string[]
}

// Where a staging came from as the core staged it: the zip or the folder main's dialog picked, or a link's zip with the
// tag of its release and whether its bytes matched a checksum GitHub listed for them
export type StagedSource =
  | { kind: 'zip' | 'folder', path: string }
  | { kind: 'link', link: string, asset: string, tag: string, verified: boolean }

// A staging: its handle, its source and each plugin found
export type Staged = { staged: string, source: StagedSource, plugins: StagedPlugin[] } | { problem: InstallProblem }

export type InstallResults = {
  'app.stagePicked': Staged | null
  'core.findRelease': FoundRelease
  'core.stage': Staged
  'core.unstage': null
}
