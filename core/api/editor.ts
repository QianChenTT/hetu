import { z } from 'zod'
import { screenText } from './capabilities.ts'
import { eventPath, type RefusalCode } from './envelope.ts'
import { defaultLimits } from './limits.ts'
import { localName } from './ids.ts'
import { frozen, plain, table } from './plain.ts'
import { VERSION } from './version.ts'

// The editor bridge: what a plugin's worker sends the drawer on its port and what comes back, shaped like CodeMirror.
// The drawer serves it in the editor window and asks the core what each plugin may do with each note. A verb reaches
// a note only with the plugin's luoshu.read covering its path, an edit with ui.edit too and never on luoshu.write, and
// the ui item named here. Instances and versions are the drawer's: an instance is one open note and its version counts the changes made
// to it since it opened

export const editorVerbs = frozen(['editor.instances', 'editor.read', 'editor.decorate', 'editor.edit', 'editor.bind', 'editor.keystream', 'editor.viewports',
  'editor.follow'] as const)
export type EditorVerb = typeof editorVerbs[number]

export type VerbNeeds = { readonly read: boolean, readonly edit: boolean, readonly ui: 'ui.decoration' | 'ui.command' | 'ui.keystream' | null }

// instances lists only notes the plugin reads, so it needs no read of its own. bind and keys name no note: a command
// says which instance it came from and a key event goes only to a plugin that reads the focused note. viewports names
// no note either and needs no ui item: each range goes only to a plugin that reads its note, checked at each send.
// follow is the same: each word of the note in front names it only to a plugin that reads it, checked at each word
export const verbNeeds: Readonly<Record<EditorVerb, VerbNeeds>> = table({
  'editor.instances': { read: false, edit: false, ui: null },
  'editor.read': { read: true, edit: false, ui: null },
  'editor.decorate': { read: true, edit: false, ui: 'ui.decoration' },
  'editor.edit': { read: true, edit: true, ui: null },
  'editor.bind': { read: false, edit: false, ui: 'ui.command' },
  'editor.keystream': { read: false, edit: false, ui: 'ui.keystream' },
  'editor.viewports': { read: false, edit: false, ui: null },
  'editor.follow': { read: false, edit: false, ui: null },
})

// The looks a mark may ask for, drawn with the drawer's own classes. A plugin sends no class and no CSS
export const markStyles = frozen(['strong', 'em', 'strike', 'highlight', 'code', 'link', 'muted', 'error', 'warning', 'info'] as const)
export const lineStyles = frozen(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote', 'codeblock', 'rule'] as const)

// Marks one plugin holds on one note, across its sets, and the sets they're in
export const MAX_MARKS = 5000
export const MAX_MARK_SETS = 16
// What one plugin may have the drawer do in a second: marks drawn and note text read. Past either a call answers
// throttled, so no plugin keeps the editor page busy
export const MARKS_PER_SECOND = 20_000
export const READ_CHARS_PER_SECOND = 4 * 1024 * 1024
export const MAX_WIDGET_TEXT = 200
export const MAX_BINDINGS = 64
// Change sets the drawer keeps per instance to map late data. Data made for an older version is dropped or refused
export const MAX_KEPT_VERSIONS = 500
// Parts in one change list, each a kept length or a replacement
export const MAX_CHANGE_PARTS = 20_000

const position = z.int().min(0)
// The drawer's own ids for open notes, which say nothing about the note
const instance = z.string().regex(/^n[0-9]{1,12}$/)
const version = z.int().min(0)

const range = { from: position, to: position }
// group names the element a mark belongs to: an Alt+click anywhere in the element shows its hidden ranges and the text
// its widgets stand for, a line style counting as its whole line. edge says whether a hidden range opens or closes the
// element. Both came within API version 3 as additions
const group = localName.optional()
// A mark of a range and nothing else, which the drawer draws from the text there
const rangeOnly = <K extends string>(kind: K) => z.strictObject({ kind: z.literal(kind), ...range }).refine(m => m.to > m.from, 'an empty range')
export const mark = z.union([
  z.strictObject({ kind: z.literal('mark'), ...range, style: z.enum(markStyles), group }).refine(m => m.to > m.from, 'an empty range'),
  z.strictObject({ kind: z.literal('hide'), ...range, group, edge: z.enum(['open', 'close']).optional() })
    .refine(m => m.to > m.from, 'an empty range'),
  // Replaces the range with the text, or sits at a point when the range is empty. A point strictly inside the same
  // plugin's hidden range is not drawn. Screen text, so nothing in it hides or reorders what follows. The raw view still
  // shows what it covers
  z.strictObject({ kind: z.literal('widget'), ...range, text: screenText(MAX_WIDGET_TEXT), group }).refine(m => m.to >= m.from, 'to before from'),
  z.strictObject({ kind: z.literal('line'), from: position, style: z.enum(lineStyles), group }),
  // Text drawn as a link, the text itself left as it is. A Ctrl+click on it, Cmd+click on macOS, comes back to the
  // plugin that placed it as editor.link with the id, a name the plugin picks. It was added without a major bump
  z.strictObject({ kind: z.literal('link'), ...range, id: localName, group }).refine(m => m.to > m.from, 'an empty range'),
  // A task's list marker with its box and the space after it, '- [ ] ' or '1. [x] ', which the drawer draws as a box it
  // reads from the text and turns on the human's click. It draws only where the drawer's own parse finds a task's at
  // exactly the range. It was added without a major bump
  rangeOnly('task'),
  // A GFM table from its first row to its last, which the drawer draws as a table it reads from the text, with no click of
  // its cells' own. It draws only where the drawer's own parse finds a table at exactly the range. A plain click on it or
  // the caret moving into it shows its Markdown until the caret leaves. It was added without a major bump
  rangeOnly('table'),
])
export type Mark = z.infer<typeof mark>
export type MarkStyle = typeof markStyles[number]
export type LineStyle = typeof lineStyles[number]

// A change list as CodeMirror's ChangeSet.toJSON writes it: a kept length, or a replaced length with the lines put in
export const changeJson = z.array(z.union([position, z.tuple([position], z.string())])).max(MAX_CHANGE_PARTS)
export type ChangeJson = z.infer<typeof changeJson>

// A key as CodeMirror names one: up to four modifiers, then one printable character or a named key. A binding holds
// Mod, Ctrl, Alt or Meta, so what the human types into a note never reaches one
const key = z.string().max(40).regex(/^(?:(?:Mod|Ctrl|Alt|Shift|Meta)-){0,4}(?:[!-~]|[A-Z][A-Za-z0-9]{1,15})$/)
  .refine(spec => spec.split(/-(?!$)/).slice(0, -1).some(part => part !== 'Shift'), 'no modifier')

const head = { v: z.literal(VERSION), kind: z.literal('call'), id: z.int().min(1) }
export const bridgeCall = z.discriminatedUnion('verb', [
  z.strictObject({ ...head, verb: z.literal('editor.instances'), args: z.strictObject({}).optional() }),
  z.strictObject({ ...head, verb: z.literal('editor.read'), args: z.strictObject({ instance }) }),
  z.strictObject({
    ...head,
    verb: z.literal('editor.decorate'),
    // set names the plugin's own group of marks on the instance, which a new decorate of the same set replaces
    args: z.strictObject({ instance, version, set: localName, marks: z.array(mark).max(MAX_MARKS) }),
  }),
  z.strictObject({
    ...head,
    verb: z.literal('editor.edit'),
    // selection places the cursor after the edit. The drawer takes it only in answer to a command the human just invoked
    // through the plugin's binding, on that note at the version the command named and inside the range the edit changed
    // or at its edges. It came within API version 3 as an addition
    args: z.strictObject({ instance, version, changes: changeJson, selection: z.strictObject({ anchor: position, head: position }).optional() }),
  }),
  z.strictObject({
    ...head,
    verb: z.literal('editor.bind'),
    // Replaces every binding the plugin held. A key the drawer takes for itself never reaches a binding
    args: z.strictObject({ bindings: z.array(z.strictObject({ key, command: localName })).max(MAX_BINDINGS) }),
  }),
  z.strictObject({ ...head, verb: z.literal('editor.keystream'), args: z.strictObject({ on: z.boolean() }) }),
  // Asks for the range each open note's editor draws, or stops them
  z.strictObject({ ...head, verb: z.literal('editor.viewports'), args: z.strictObject({ on: z.boolean() }) }),
  // Asks to be told the note in front, or stops it. Answered with the front as of the answer
  z.strictObject({ ...head, verb: z.literal('editor.follow'), args: z.strictObject({ on: z.boolean() }) }),
])
export type BridgeCall = z.infer<typeof bridgeCall>

const checked = plain(bridgeCall, defaultLimits.argumentBytes)

// A message from a plugin's port as the drawer reads it, null for anything that isn't a call it knows. The relay has
// already held the text to the plugin's cap
export function parseBridgeCall(text: string): BridgeCall | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = checked.safeParse(value)
  return parsed.success ? parsed.data : null
}

export type BridgeReply =
  | { v: typeof VERSION, kind: 'reply', id: number, ok: true, result: unknown }
  | { v: typeof VERSION, kind: 'reply', id: number, ok: false, refusal: { code: RefusalCode } }

export function reply(id: number, result: unknown): BridgeReply {
  return { v: VERSION, kind: 'reply', id, ok: true, result }
}

export function refused(id: number, code: RefusalCode): BridgeReply {
  return { v: VERSION, kind: 'reply', id, ok: false, refusal: { code } }
}

// The note in front as one plugin may know it: the note the human works in when the plugin reads it, else null. null
// says only "nothing you may know of": no note open and a note the plugin doesn't read look the same (D-899). seq is
// positive and counts the words on one port from 1, the answer to editor.follow included, so a word older than one
// applied is dropped. A stop is answered with null on the next seq. path is the note's path now, so a move of the note
// in front is told again
export const frontWord = z.strictObject({
  seq: z.int().positive(),
  note: z.strictObject({ instance, path: eventPath }).nullable(),
})
export type Front = z.infer<typeof frontWord>
export const frontEvent = z.strictObject({ v: z.literal(VERSION), kind: z.literal('event'), topic: z.literal('editor.front'), ...frontWord.shape })

// The least time between two front words to one plugin, answers to editor.follow included. A held Ctrl+Tab sends the
// first at once and the last when it rests, so no plugin hears a new front more than 20 times a second. A close of the
// instance last told is told at once, one word per close
export const FRONT_MS = 50

// What the drawer tells a plugin unasked. Each event about an instance goes only to plugins that read its note. A
// command names its note, the selection at the key and the version it was taken at only to a plugin that reads the
// note. The viewport is the range of the text the editor draws, told only to a plugin that asked with editor.viewports,
// once a note is told opened and again each time it moves. The selection, the viewport and its verb came within API
// version 3 as additions, which an SDK without them drops or reads past and never asks for. A link click names the note,
// its version at the click and the link's id only to the plugin whose link mark it landed on while that plugin reads the
// note. It was added without a major bump. editor.front tells a plugin that asked with editor.follow the note in front
// each time it changes, added the same way
export type BridgeEvent = { v: typeof VERSION, kind: 'event' } & (
  | { topic: 'editor.opened' | 'editor.closed', instance: string }
  | { topic: 'editor.changed', instance: string, version: number, changes: ChangeJson }
  | { topic: 'editor.command', command: string, instance: null }
  | { topic: 'editor.command', command: string, instance: string, version: number, selection: { anchor: number, head: number }[] }
  | { topic: 'editor.key', instance: string, key: string }
  | { topic: 'editor.viewport', instance: string, version: number, from: number, to: number }
  | { topic: 'editor.link', instance: string, version: number, id: string }
  | ({ topic: 'editor.front' } & Front)
)

export type LinkHit = { readonly owner: string, readonly id: string }

// The link a Ctrl+click, Cmd+click on macOS, on the character at pos lands on, among each owner's sets of marks: the
// link mark with the smallest range holding it. tied when links that differ in owner or id share that smallest range,
// so the click tells no one. Null when no link mark holds it and the click goes on as a plain one
export function linkAt(owned: ReadonlyMap<string, ReadonlyMap<string, readonly Mark[]>>, pos: number): LinkHit | 'tied' | null {
  let best: { size: number, hits: LinkHit[] } | null = null
  for (const [owner, sets] of owned) {
    for (const mark of [...sets.values()].flat()) {
      if (mark.kind !== 'link' || pos < mark.from || pos >= mark.to) continue
      const size = mark.to - mark.from
      if (best === null || size < best.size) best = { size, hits: [{ owner, id: mark.id }] }
      else if (size === best.size && !best.hits.some(hit => hit.owner === owner && hit.id === mark.id)) best.hits.push({ owner, id: mark.id })
    }
  }
  if (best === null) return null
  return best.hits.length === 1 ? best.hits[0] : 'tied'
}

// Whether a click at pos on owner's link counts inside a Markdown link's range: a link mark of owner's holding pos lies in
// it and none of another plugin's lies anywhere in it, so no plugin's small mark takes or spends another's click. Several
// of owner's count as one. For the drawer and the SDK's fake alike
export function ownsLink(owned: ReadonlyMap<string, ReadonlyMap<string, readonly Mark[]>>, owner: string, pos: number, range: { from: number, to: number }): boolean {
  let holds = false
  for (const [by, sets] of owned) {
    for (const mark of [...sets.values()].flat()) {
      if (mark.kind !== 'link' || mark.from < range.from || mark.to > range.to) continue
      if (by !== owner) return false
      if (pos >= mark.from && pos < mark.to) holds = true
    }
  }
  return holds
}

// What each verb answers with
export type BridgeResults = {
  'editor.instances': { instances: { instance: string, path: string, version: number }[] }
  'editor.read': { text: string, version: number, selection: { anchor: number, head: number }[] }
  'editor.decorate': { version: number }
  'editor.edit': { version: number }
  'editor.bind': null
  'editor.keystream': null
  'editor.viewports': null
  'editor.follow': Front
}
