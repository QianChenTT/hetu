import * as z from 'zod'
import { capabilities, folderCapabilities, screenText, text } from './capabilities.ts'
import type { RefusalCode } from './envelope.ts'
import { guardableActions, localName, MAX_NAME_LENGTH, pluginId } from './ids.ts'
import { RESERVED_KEYS, SHORTCUT, shortcutOf } from './keys.ts'
import { plain, table } from './plain.ts'
import { pathProblem } from './scope.ts'
import { nodeId, themeSpec } from './ui.ts'
import { inOrder, MAX_VIEW_SIZE, OUT_OF_ORDER, rangeFields, type ViewRange, type ViewSize, viewSize } from './view-size.ts'

export { MAX_VIEW_SIZE }

// The core API's major version. A manifest whose api range leaves this version out still parses and is refused with
// api, not invalid. Version 2 renamed the ui items to ui.view and ui.layout and added views and themes. Version 3 added
// ui.edit, ui.read, luoshu.remove and luoshu.move. Version 4 added lock.set with the lock actions. Version 5 added
// door.handle with the role's action and ui.keystream, and removed ui.keys, its old name. Version 6 removed ui.layout
// with layout.draw and the layout topics
export const API_VERSION = 6

// What each major did to the one before it: the capability types it added, removed and reshaped, and whether a core
// action, a bridge verb or an event lost or changed a field. A narrower rule on who may call what is no change here,
// since an older plugin then meets a refusal and never a wider reach. refusals names the codes an action may answer
// that the major before never gave, which an older plugin meets the same way. A new major gets its record here
export type ApiChange = {
  readonly added: readonly string[]
  readonly removed: readonly string[]
  readonly reshaped: readonly string[]
  readonly actionsChanged: boolean
  readonly refusals?: readonly RefusalCode[]
}

export const apiChanges: Readonly<Record<number, ApiChange>> = table({
  2: { added: ['ui.view', 'ui.layout'], removed: ['ui.panel', 'ui.statusBar'], reshaped: [], actionsChanged: true },
  // editor.edit takes ui.edit in place of luoshu.write and editor.open needs a read, which an older plugin meets as a
  // refusal. gate.reach changed, which only windows call
  3: { added: ['ui.edit', 'ui.read'], removed: [], reshaped: [], actionsChanged: false },
  // leases.* had no provider, so an older plugin calling one met a refusal before. A note write, remove or move may
  // answer locked
  4: { added: ['lock.set'], removed: [], reshaped: [], actionsChanged: false, refusals: ['locked'] },
  // door.* had no server, so an older plugin calling one met a refusal before. ui.keys became ui.keystream and
  // editor.keys became editor.keystream, which only ui.keys holders could call, so a plugin naming neither loses
  // nothing
  5: { added: ['door.handle', 'ui.keystream'], removed: ['ui.keys'], reshaped: [], actionsChanged: false },
  // layout.draw and the layout topics reached only ui.layout holders, so a plugin naming no ui.layout loses nothing
  6: { added: [], removed: ['ui.layout'], reshaped: [], actionsChanged: false },
})

// The types each major after the range's removed, oldest first, none for a range this core doesn't read. A manifest
// written for that range may name one, which the schema has no place for
export function typesRemovedAfter(range: string, current = API_VERSION, changes = apiChanges): string[] {
  if (!/^\^(?:0|[1-9][0-9]*)$/.test(range)) return []
  const major = Number(range.slice(1))
  if (major < 1) return []
  const removed: string[] = []
  for (let next = major + 1; next <= current; next++) {
    if (Object.hasOwn(changes, next)) removed.push(...(changes[next] as ApiChange).removed)
  }
  return removed
}
// The side of this hetu an api range's major is on, which an api refusal names: older below this major, newer above
// it, null for this major and a range that doesn't parse
export function apiMadeFor(range: string, current = API_VERSION): 'older' | 'newer' | null {
  if (!/^\^(?:0|[1-9][0-9]*)$/.test(range)) return null
  const major = Number(range.slice(1))
  return major < current ? 'older' : major > current ? 'newer' : null
}
// hetu-plugin.json is refused unread past this size. The schema holds the parsed value to the same cap
export const MAX_MANIFEST_BYTES = 64 * 1024
// Entries in any other list or map of a manifest
export const MAX_LIST = 64

// This major, or an older one every major since only added to. named is the capability types the manifest asks for:
// one a later major added needs that major, and one a later major removed or reshaped would be read under a meaning
// its author never saw, so either refuses
export function supportsApi(range: string, named: readonly string[] = [], current = API_VERSION, changes = apiChanges): boolean {
  if (!/^\^(?:0|[1-9][0-9]*)$/.test(range)) return false
  const major = Number(range.slice(1))
  if (major === current) return true
  if (major < 1 || major > current) return false
  for (let next = major + 1; next <= current; next++) {
    const change = Object.hasOwn(changes, next) ? changes[next] : undefined
    if (change === undefined || change.actionsChanged) return false
    if (named.some(type => [change.added, change.removed, change.reshaped].some(listed => listed.includes(type)))) return false
  }
  return true
}

// A file in the plugin's own folder, resolved only against the hashed file map
const entryPath = z.string().superRefine((value, ctx) => {
  const problem = pathProblem(value)
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem })
})

function list<T extends z.ZodType>(item: T) {
  return z.array(item).max(MAX_LIST)
}

// Comes out with no prototype, so a name the author never declared, toString or hasOwnProperty included, finds nothing
function map<K extends z.ZodType<string>, V extends z.ZodType>(key: K, value: V) {
  return z.record(key, value)
    .refine(entries => Object.keys(entries).length <= MAX_LIST, `more than ${MAX_LIST} entries`)
    .transform(entries => Object.assign(Object.create(null), entries) as typeof entries)
}

// A frame's name is the name of that frame's half, so no frame can take the name of another half
const frameName = localName.refine(name => name !== 'worker' && name !== 'host' && name !== 'page', 'the name of another half')
// No version ranges in v1, everything ships together
const version = z.string().max(MAX_NAME_LENGTH, { abort: true }).regex(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/)
const builtin = z.string().max(MAX_NAME_LENGTH, { abort: true }).regex(/^[a-z][a-z0-9_]*(?:\/[a-z][a-z0-9_]*)*$/)

// The views a plugin declares, so a layout can place them and the views menu can list them before the plugin starts
export const MAX_VIEWS = 16
export const MAX_VIEW_TITLE = 64
const icon = entryPath.refine(value => /\.(?:svg|png)$/.test(value), 'an svg or png file')

const saysOneRange = ({ min, preferred, max }: ViewRange) => [min, preferred, max].some(value => value !== undefined)

export const viewSpec = z.strictObject({
  title: screenText(MAX_VIEW_TITLE),
  // view is a pane or a tab, item a small one for a status row or toolbar. The kinds grow only with a core API version
  kind: z.enum(['view', 'item']),
  icon: icon.optional(),
  // How wide and how high the view may be, or one range, which is the width alone. viewSizeOf reads either
  // One range used to mean pixels along the axis the view's region splits and means the width now
  // The two axes, side and small came within API version 6 as an addition
  size: z.strictObject({ ...rangeFields, ...viewSize.shape })
    .refine(inOrder, OUT_OF_ORDER)
    .refine(size => !saysOneRange(size) || (size.width === undefined && size.height === undefined), 'one range beside a width or a height')
    .optional(),
  // Where the view first stands beside the note. A hint, read only when hetu first places the view and never once the
  // human moved it. A status row item takes neither side nor small
  side: z.enum(['left', 'right', 'under']).optional(),
  // The plugin draws a small form of the view too
  small: z.literal(true).optional(),
  // Orders only views the human never touched
  priority: z.int().min(0).max(100).optional(),
  // A frame entry draws it in place of a tree
  frame: frameName.optional(),
  // The shortcut hetu opens the view with and the input of its tree hetu then puts the cursor in (D-930). The approval
  // names it. No plugin can ask for focus itself. It came within API version 6 as an addition
  opens: z.strictObject({
    key: z.string().regex(SHORTCUT, 'not Mod with a letter, a digit or an F key').refine(key => !RESERVED_KEYS.includes(key), 'a key hetu keeps'),
    focus: nodeId,
  }).optional(),
}).refine(view => view.kind !== 'item' || (view.side === undefined && view.small === undefined), 'a side or small on an item')
  .refine(view => view.opens === undefined || (view.kind === 'view' && view.frame === undefined), 'a shortcut on an item or a frame')
export type ViewSpec = z.infer<typeof viewSpec>

// A declared size by axis, one range being the width
export function viewSizeOf(size: ViewSpec['size']): ViewSize {
  if (size === undefined) return {}
  const { width, height, ...one } = size
  return saysOneRange(one) ? { width: one } : { ...width && { width }, ...height && { height } }
}

const views = map(localName, viewSpec).refine(entries => Object.keys(entries).length <= MAX_VIEWS, `more than ${MAX_VIEWS} views`)
  .refine(entries => Object.values(entries).filter(view => view.opens !== undefined).length <= 1, 'more than one shortcut')

const folderEntries = { worker: entryPath.optional(), frames: map(frameName, entryPath).optional() }
const installEntries = { ...folderEntries, host: entryPath.optional() }

// A frames map counts only with a frame in it, an empty one gives the plugin nothing to run
function someEntry(entries: Record<string, unknown>): boolean {
  return Object.values(entries).some(entry => {
    if (typeof entry === 'string') return true
    return typeof entry === 'object' && entry !== null && Object.keys(entry).length > 0
  })
}

// Written by the author and untrusted. Never the class, the signer, the tier or anything about another plugin beyond
// requires and plugin.call targets. Identity comes from the state, the id here only has to agree with the state
const common = {
  id: pluginId,
  name: text,
  version,
  api: z.string().regex(/^\^(?:0|[1-9][0-9]{0,5})$/),
  requires: list(pluginId).optional(),
  provides: z.strictObject({
    // Each called as <id>.<name>, from limits which plugins may
    actions: map(localName, z.strictObject({ from: list(pluginId).optional() })).optional(),
    topics: list(localName).optional(),
  }).optional(),
  views: views.optional(),
  // Token values only, picked by the human apart from the layout. A theme needs no grant
  theme: themeSpec.optional(),
}

// A view drawn by a frame names one of the plugin's own frame entries
type Drawn = { entries: { frames?: Record<string, string> | undefined }, views?: Record<string, ViewSpec> | undefined }
function framesHeld(manifest: Drawn): boolean {
  const frames = manifest.entries.frames ?? {}
  return Object.values(manifest.views ?? {}).every(view => view.frame === undefined || Object.hasOwn(frames, view.frame))
}

// hetu opens a view by its shortcut only while the plugin holds both, so a manifest naming one asks for both
function shortcutHeld(manifest: { views?: Record<string, ViewSpec> | undefined, capabilities?: readonly { type: string }[] | undefined }): boolean {
  return shortcutOf(manifest.views) === null || ['ui.view', 'ui.command'].every(type => manifest.capabilities?.some(asked => asked.type === type))
}
const NO_SHORTCUT = 'a shortcut without ui.view and ui.command'

// A manifest from the install, where a host entry, guards, the Node built-ins and install-only types may
// appear
export const installManifest = plain(
  z.strictObject({
    ...common,
    entries: z.strictObject(installEntries).refine(someEntry, 'no entry'),
    capabilities: capabilities.optional(),
    guards: list(z.enum(guardableActions)).optional(),
    node: list(builtin).optional(),
  }).refine(
    manifest => !manifest.guards?.length || manifest.capabilities?.some(granted => granted.type === 'guard.hook'),
    'guards without guard.hook',
  ).refine(framesHeld, 'a view whose frame is no frame entry').refine(shortcutHeld, NO_SHORTCUT),
  MAX_MANIFEST_BYTES,
)
export type InstallManifest = z.infer<typeof installManifest>

// A manifest from the plugin folder. Every install-only field is unknown here and refused like any other
export const folderManifest = plain(
  z.strictObject({
    ...common,
    entries: z.strictObject(folderEntries).refine(someEntry, 'no entry'),
    capabilities: folderCapabilities.optional(),
  }).refine(framesHeld, 'a view whose frame is no frame entry').refine(shortcutHeld, NO_SHORTCUT),
  MAX_MANIFEST_BYTES,
)
export type FolderManifest = z.infer<typeof folderManifest>
