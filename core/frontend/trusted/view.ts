// The trusted window's logic, kept apart from the DOM so it runs in tests. The page hands it the preload's bridge and
// draws what it shows as text. Every word on it is the core's or this file's, a plugin's only as an id or a
// quoted scope
import { coreTopic, type HeldRequest, type ListedIdentity, type ListedPlugin, type SecurityList, type StoppedMode } from '../../api/actions.ts'
import { changeEffect, type Change } from '../../api/changes.ts'
import { limitNames, defaultLimits, type LimitName } from '../../api/limits.ts'
import { type Denial, isRead, limitLabels, waitsForApprove } from '../../api/trusted.ts'
import { grantView } from './grants.ts'
import { limitGroups, parseLimit, unitOf, valueText, type LimitUnit } from './limit-words.ts'
import { installBox, Installer, installSay, type InstallBox, type InstallFlow } from './install.ts'
import { failed, nameIn, type PluginRow, rowKeyOf, rowOf, slotOf, slotsOf, type Switch, wayOn, wordOf } from './rows.ts'
import { folderWaits, startupScreen, type Startup } from './startup.ts'
import { type Choice, stoppedScreen, type StoppedScreen } from './stopped.ts'
import type { BarLink } from '../lib/window-bar.tsx'
import type { WindowBridge } from '../preload/window-bridge.ts'
import { Flag, Store } from './store.ts'
import { WordLink } from './word-link.ts'
import { CANCELLED, CONFIRMED, done, HETU_STOPPED, inList, installedText, notes, READ_OFF, REQUEST_REFUSED, sizeOf, TOO_SOON } from './words.ts'

export type { Choice } from './stopped.ts'

// A run of text, a field in quotes being drawn apart from the words around it
export type Part = { text: string, label: boolean }

// A pair's row as a plugin's is drawn: its field in quotes as the name, its state word, the plugin it connects through and
// each grant it holds on a line of its own. change is its Revoke, null once revoked
export type IdentityRow = { label: string, state: 'on' | 'revoked', via: string, grants: string[], change: Change | null }

// The tabs on the left, one drawn at a time on the right. What waits for a Confirm is drawn above whichever is picked
export const tabs = ['start', 'plugins', 'switches', 'notes', 'identities', 'limits'] as const
export type Tab = typeof tabs[number]
const tabLabels: Readonly<Record<Tab, string>> = Object.freeze({
  start: 'Get started', plugins: 'Plugins', switches: 'Switches', notes: 'Notes folder', identities: 'Identities', limits: 'Limits',
})

// A limit as a person reads it: its default and any value set in its unit, and whether a value set is above the default,
// which loosens what it holds back. group is what it guards
export type Limit = {
  constant: LimitName, label: string, group: string, unit: LimitUnit, fixed: number, fixedText: string, all: number | null, allText: string | null
  plugins: { plugin: string, value: number, text: string }[], raised: boolean
}

export type Screen = {
  stopped: StoppedScreen | null
  // The oldest request waiting with its heading in parts and for an ask for a pair's items the revoke of the pair its heading
  // shows, then how many wait behind it
  request: (HeldRequest & { heading: Part[], revoke: Change | null, asker: string }) | null
  behind: number
  // What the request behind the first one asks, null for none
  next: string | null
  // The plugins of the plugin folder, the Plugins tab's rows
  plugins: PluginRow[]
  // The plugin folder isn't scanned yet, so the rows may lack some
  looking: boolean
  // What ships with hetu and is no plugin nor a security control, the Switches tab's first group
  parts: PluginRow[]
  // The security controls' rows, apart from the plugin list
  controls: PluginRow[]
  // Whether Confirms are asked for in this window, and the change that flips it
  protection: { on: boolean, change: Change }
  // A change asked for here can apply with no Confirm, as main reads it: Confirms are off in this window or the security
  // view is, so what asks for one waits as a Confirm does
  unasked: boolean
  // The gate is off, so no grant of any plugin is checked
  gateOff: boolean
  // What is off, down or loosened among the controls, Confirm off and Dev, so nothing is so unseen while they are folded
  loosened: { failed: string[], loosened: string[] }
  // The plugins any command is on for, none when no plugin has it on
  switches: Switch[]
  // Dev mode's settings: the hash checks skipped, the plugins that load unhashed with their switch, the ones that load and
  // could be given it and the unsigned builds trusted
  dev: { verification: Switch, on: Switch[], offered: Switch[], unsigned: number }
  limits: Limit[]
  // Who a limit may be set for: the plugins of the plugin folder
  limitFor: string[]
  luoshu: string
  // Whether a folder picked waits for its Confirm
  folderWaits: boolean
  installNote: string
  // Each pair with its Revoke, a revoked one with none, then what the list holds
  identities: { rows: IdentityRow[], about: string, empty: string }
  // The Install button's box, null while nothing is being installed
  installing: InstallBox | null
  // The startup flow's steps and the one drawn, null in the stopped mode
  startup: Startup | null
  // The tab drawn and every tab with its name. mark says what on a tab waits for the human, failed or is loosened,
  // drawn beside its name so none of it is unseen on a tab not shown
  tab: Tab
  tabs: { id: Tab, label: string, mark: string | null }[]
}

// A fixed line: the macOS app is the user's to write, unlike Program Files on Windows
// The page draws it only on macOS, inside the Install area
export const INSTALL_LINE = 'On macOS, programs running as you can change hetu’s install'
// What the identities list holds: the pairs the core holds for this run, each the field its root plugin set for a client
const IDENTITIES_LINE = 'Programs connected to hetu this run, what each may do and its Revoke. Both last until hetu quits'
const NOTHING_CONNECTED = 'Nothing is connected to hetu this run'

// A pair's field in quotes as data, then the plugin it connects through, its state and each item it holds
function identityRow(pair: ListedIdentity): IdentityRow {
  const base = { label: JSON.stringify(pair.field), via: `connects through the plugin ${pair.root}` }
  if (pair.revoked) return { ...base, state: 'revoked', grants: [], change: null }
  return { ...base, state: 'on', grants: pair.items.map(item => grantView(item).sentence), change: { kind: 'identity.revoke', root: pair.root, field: pair.field } }
}

// Who asked, from what the core gives. A pair's request names the program and the plugin it came through, an approval is
// raised by hetu as it finds the plugin and a request this page's own press held says so. Any other is not known to the
// page, which says that instead of guessing: the editor window and the lapse time need the core
function askerOf(request: HeldRequest, own: ReadonlySet<string>): string {
  if (request.root !== null && request.field !== null) return `Asked by ${JSON.stringify(request.field)}, a program connected through the plugin ${request.root}`
  if (request.kind === 'plugin.approve') return 'Raised by hetu, which found the plugin in the plugin folder'
  if (own.has(request.id)) return 'Asked by you, in this window'
  return 'Not asked in this window. hetu doesn’t say who asked'
}

// A request's heading with the field in quotes as a part of its own, the whole text as one part for any other request
// or one whose text doesn't hold the field. The last place it is found, where a connect's words put the field, so a
// client's name that reads as the field is never the part drawn apart
export function headingOf(request: HeldRequest): Part[] {
  const label = request.field === null ? '' : JSON.stringify(request.field)
  const at = label === '' ? -1 : request.text.lastIndexOf(label)
  if (at < 0) return [{ text: request.text, label: false }]
  const parts = [
    { text: request.text.slice(0, at), label: false }, { text: label, label: true }, { text: request.text.slice(at + label.length), label: false },
  ]
  return parts.filter(part => part.text !== '')
}

// The request drawn first. An ask for a pair's items gets Cancel and revoke beside Confirm and Cancel, the revoke naming
// the pair the request holds, whose field its heading draws
function requestOf(request: HeldRequest, own: ReadonlySet<string>): NonNullable<Screen['request']> {
  const revoke: Change | null = request.kind === 'identity.ask' && request.root !== null && request.field !== null
    ? { kind: 'identity.revoke', root: request.root, field: request.field } : null
  return { ...request, heading: headingOf(request), revoke, asker: askerOf(request, own) }
}

// The stopped mode's switch-off as the change it asks for: the log goes off by switching recording off and a control
// that failed at start by its own switch. Try again and Quit are no change
export function choiceChange(control: string, choice: Choice): Change | null {
  if (choice !== 'switch-off') return null
  return { kind: 'plugin.off', plugin: control === 'log' ? 'recording' : control }
}

const state = (on: boolean) => (on ? 'on' : 'off')

// The protection by its name, on or off. Off is a loosening, said so by its row and the mark
const protectionOf = ({ switches }: SecurityList): Screen['protection'] =>
  ({ on: !switches.confirmOff, change: { kind: 'confirmOff', on: !switches.confirmOff } })

const switchesOf = ({ switches }: SecurityList): Switch[] =>
  (switches.execAnyCommand.length === 0 ? [] : [{ line: `Any command is on for ${switches.execAnyCommand.join(', ')}`, change: null }])

// The words a tab's mark counts by, in the order it says them
const markWords = ['waiting', 'failed', 'no reply', 'refused', 'loosened'] as const
type MarkWord = typeof markWords[number]
type Weakened = { what: string, word: MarkWord }

const loosened = (is: boolean, what: string): Weakened[] => (is ? [{ what, word: 'loosened' }] : [])

// A control that failed and what is loosened, with the word the Switches tab's mark counts each by
function weakenedOf(list: SecurityList): Weakened[] {
  const { devMode, skipVerification, confirmOff } = list.switches
  const controls = list.plugins.filter(plugin => plugin.security && (!plugin.on || plugin.state !== 'ready'))
  return [
    ...controls.map((plugin): Weakened => ({ what: `${plugin.id} ${plugin.on ? plugin.state : 'off'}`, word: plugin.on && failed(plugin) ? (plugin.state === 'unresponsive' ? 'no reply' : 'failed') : 'loosened' })),
    ...loosened(confirmOff, 'Confirms off in this window'),
    ...loosened(skipVerification, 'verification skipped'),
    ...loosened(devMode.length > 0, `dev mode for ${devMode.join(', ')}`),
  ]
}

// What the Advanced summary says, what failed and the rest apart. Unsigned builds trusted are common, so no mark counts them
function loosenedOf(list: SecurityList): Screen['loosened'] {
  const { allowUnsigned } = list.switches
  const weakened = weakenedOf(list)
  return {
    failed: weakened.filter(({ word }) => word === 'failed' || word === 'no reply').map(({ what }) => what),
    loosened: [
      ...weakened.filter(({ word }) => word !== 'failed' && word !== 'no reply').map(({ what }) => what),
      ...(allowUnsigned.length > 0 ? [`${allowUnsigned.length} unsigned build${allowUnsigned.length === 1 ? '' : 's'} trusted`] : []),
    ],
  }
}

// The Dev group: the hash checks skipped, the plugins that load unhashed, the plugins that load and could be given dev mode
// (not one waiting for Approve nor one refused) and the unsigned builds trusted
function devOf(list: SecurityList): Screen['dev'] {
  const { switches } = list
  const one = (plugin: ListedPlugin, on: boolean): Switch => {
    const name = nameIn(list, plugin)
    return { line: `Dev mode for ${name}`, change: { kind: 'devMode', plugin: plugin.id, on: !on }, name }
  }
  const folder = list.plugins.filter(plugin => plugin.from === 'folder')
  return {
    verification: { line: 'Verification skipped', change: { kind: 'skipVerification', on: !switches.skipVerification } },
    on: folder.filter(plugin => switches.devMode.includes(plugin.id)).map(plugin => one(plugin, true)),
    offered: folder.filter(plugin => !switches.devMode.includes(plugin.id) && plugin.state !== 'refused' && !waitsForApprove(plugin)).map(plugin => one(plugin, false)),
    unsigned: switches.allowUnsigned.length,
  }
}

function limitsOf(list: SecurityList): Limit[] {
  return limitGroups.flatMap(({ title, names }) => names.map((constant): Limit => {
    const unit = unitOf(constant)
    const fixed = defaultLimits[constant]
    const all = list.limits.all[constant] ?? null
    const plugins = Object.entries(list.limits.plugins)
      .filter(([, set]) => set[constant] !== undefined)
      .map(([plugin, set]) => ({ plugin, value: set[constant]!, text: valueText(unit, set[constant]!) }))
      .sort((a, b) => (a.plugin < b.plugin ? -1 : 1))
    return {
      constant, label: limitLabels[constant].replace(/ \(ms\)$/, ''), group: title, unit, fixed, fixedText: valueText(unit, fixed), all,
      allText: all === null ? null : valueText(unit, all), plugins, raised: (all ?? 0) > fixed || plugins.some(set => set.value > fixed),
    }
  }))
}

// What the human typed for a limit as its change, or null for anything but a whole number from 1 up, a size or a time with
// its unit. The core checks it again, a time past the longest timer included
export function limitChange(constant: LimitName, typed: string, plugin: string | null): Change | null {
  const value = parseLimit(unitOf(constant), typed)
  return value === null ? null : { kind: 'limit.set', constant, value, plugin }
}

// tab is the one the human picked, else Get started while the startup flow is due and Plugins after. at is the guide's step
// the human went to or the guide was first drawn at
export function screen(
  list: SecurityList, flow: InstallFlow | null = null, tab: Tab | null = null, at: number | null = null, own: ReadonlySet<string> = new Set(), inPlace: string | null = null,
): Screen {
  const isOff = (id: string) => list.plugins.some(plugin => plugin.id === id && plugin.from === 'core' && !plugin.on)
  const viewOff = isOff('security-view')
  const gateOff = isOff('gate')
  const row = (plugin: ListedPlugin) => rowOf(plugin, list, viewOff, gateOff)
  const shownTabs = tabs.filter(id => id !== 'identities' || identitiesShown(list, tab, inPlace))
  const picked = tab !== null && shownTabs.includes(tab) ? tab : null
  return {
    stopped: list.stopped === null ? null : stoppedScreen(list.stopped),
    request: list.requests[0] === undefined ? null : requestOf(list.requests[0], own),
    behind: Math.max(0, list.requests.length - 1),
    next: list.requests[1]?.text ?? null,
    plugins: list.plugins.filter(plugin => !plugin.security && plugin.from === 'folder').map(row),
    looking: !list.scanned,
    parts: list.plugins.filter(plugin => !plugin.security && plugin.from !== 'folder').map(row),
    controls: list.plugins.filter(plugin => plugin.security).map(row),
    protection: protectionOf(list),
    unasked: list.switches.confirmOff || viewOff,
    gateOff,
    loosened: loosenedOf(list),
    switches: switchesOf(list),
    dev: devOf(list),
    limits: limitsOf(list),
    limitFor: list.plugins.filter(plugin => plugin.from === 'folder').map(plugin => plugin.id),
    luoshu: list.luoshu ?? 'none picked',
    folderWaits: folderWaits(list),
    installNote: INSTALL_LINE,
    identities: { rows: list.identities.map(identityRow), about: IDENTITIES_LINE, empty: NOTHING_CONNECTED },
    installing: installBox(flow),
    startup: startupScreen(list, at),
    tab: picked ?? (list.startupDue ? 'start' : 'plugins'),
    tabs: shownTabs.map(id => ({ id, label: tabLabels[id], mark: markOf(wordsOn(list, id, inPlace)) })),
  }
}

// The Identities tab is there only while a program is connected or one waits for a Confirm. It stays while the human is on it
// and a pair is listed, so a Revoke they pressed there keeps its answer in view instead of the tab going under them
function identitiesShown(list: SecurityList, tab: Tab | null, inPlace: string | null): boolean {
  if (list.identities.some(pair => !pair.revoked)) return true
  if (list.requests.some(request => requestTab(request, list) === 'identities')) return true
  return tab === 'identities' && (list.identities.length > 0 || inPlace !== null)
}

// The tab a request waits on: the notes folder pick on its own tab, a connect or a pair's ask on Identities, a limit on
// Limits, a change to a part of hetu, a security control or a switch that weakens a check on Switches and any other
// change on Plugins
function requestTab(request: HeldRequest, list: SecurityList): Tab {
  const { kind, plugin } = request
  if (kind === 'luoshu.pick') return 'notes'
  if (kind === 'identity.ask' || kind === 'identity.revoke' || kind === 'consent.ask') return 'identities'
  if (kind === 'limit.set') return 'limits'
  if (kind === 'confirmOff' || kind === 'skipVerification' || kind === 'allowUnsigned') return 'switches'
  const row = plugin === null ? undefined : list.plugins.find(one => one.id === plugin)
  return row !== undefined && row.from !== 'folder' ? 'switches' : 'plugins'
}

// On the Plugins tab a new folder plugin waits for Approve, one that crashed or stopped answering failed and one refused
// is its own word. Every request waiting counts on the tab it waits on, a plugin's approval once. On the Switches tab what
// is weakened there, so none of it is seen only in the fold, and a part of hetu that failed. On Limits a value above its
// default
// A Confirm the person raised in place counts nowhere, since it stands where they pressed (inPlace is its id)
function wordsOn(list: SecurityList, tab: Tab, inPlace: string | null = null): MarkWord[] {
  const requests = list.requests.filter(request => request.id !== inPlace).filter(request => requestTab(request, list) === tab)
    .filter(request => !(request.kind === 'plugin.approve' && list.plugins.some(plugin => plugin.id === request.plugin && waitsForApprove(plugin))))
    .map((): MarkWord => 'waiting')
  if (tab === 'switches') return [...weakenedOf(list).map(({ word }) => word), ...list.plugins.filter(plugin => !plugin.security && plugin.from !== 'folder' && failed(plugin)).map((plugin): MarkWord => (plugin.state === 'unresponsive' ? 'no reply' : 'failed')), ...requests]
  if (tab === 'limits') return [...limitsOf(list).filter(limit => limit.raised).map((): MarkWord => 'loosened'), ...requests]
  if (tab !== 'plugins') return requests
  return [
    ...list.plugins.filter(plugin => !plugin.security && plugin.from === 'folder').flatMap((plugin): MarkWord[] => {
      const word = wordOf(plugin).text
      return word === 'waiting' || word === 'failed' || word === 'refused' || word === 'no reply' ? [word] : []
    }),
    ...requests,
  ]
}

// How many of each word
function markOf(words: MarkWord[]): string | null {
  const counts = markWords.map(word => ({ word, n: words.filter(each => each === word).length }))
  return counts.filter(({ n }) => n > 0).map(({ word, n }) => `${n} ${word}`).join(' · ') || null
}

// A request by its id and all that is drawn of it, so one whose words changed under its id is a new one on the page
// What waits behind it stays out, so a plugin that keeps asking never makes the first a new one
export const requestKey = ({ id, heading, notes, type, revoke, asker }: NonNullable<Screen['request']>): string =>
  JSON.stringify([id, heading, notes, type, revoke, asker])

// An answer at the place it was pressed at, its note null while it is on its way. It stays until the tab is picked again
// or the same place answers anew, so a press never takes a line away above what was pressed. One that went through is
// quiet: the switch, the state or the row that changed says it and only the status line reads it out. A note beside the
// Install controls for a press that found nothing is not quiet though the reply went through: one a check of hetu's said
// no to or hetu couldn't get is denied, the others are drawn with no Dismiss and stay until the tab is picked again or
// that place answers anew. denied is the word in deny a note is drawn under with Dismiss, REFUSED for what the core or a
// check of hetu's turned down and FAILED for what hetu couldn't get (D-858), null for a plain one. again is the change a
// refused Confirm's request was for, asked again from its place. size is the lines of the Confirm a press on its way will
// likely raise, for the card that stands in for it
export type Said = {
  readonly place: string, readonly note: string | null, readonly denied: Denial, readonly quiet?: boolean, readonly again?: Change, readonly size?: number
}

// The word drawn and said before a denied note, none for one the page has no words for, which starts with Refused itself
export const wordBefore = ({ note, denied }: Pick<Said, 'note' | 'denied'>): Denial => (note?.startsWith('Refused') === true ? null : denied)

// What the page draws: the screen, a note above the tabs on the last answer, whether it says a change was refused and
// the request first in line the human's own ask raised. from is the place in the list that ask was pressed at, null for
// none, and said the answers drawn where they were pressed for, the latest last
export type Shown = {
  readonly screen: Screen, readonly note: string | null, readonly refused: boolean, readonly asked: string | null
  readonly from?: string | null, readonly said?: readonly Said[]
}

// The place of a note of the Install controls
export const INSTALL_PLACE = 'install'
// The place of the Pick a folder button, in the guide and in the Notes folder tab, which its Confirm takes
export const FOLDER_PLACE = 'folder pick'
// The place of the choices of the stopped mode, which a Confirm takes
export const STOPPED_PLACE = 'stopped choices'
// The start of the place of a setting of the Switches tab that is no row: Confirms asked in this window, verification, dev mode
export const SWITCH_PLACE = 'switch:'
// The start of the place of a pair's Revoke on the Identities tab, the pair by its place in the list
export const IDENTITY_PLACE = 'identity:'

// The rows the picked tab draws a Confirm in: the plugins on the Plugins tab, the parts of hetu on the Switches tab
const listed = ({ screen }: Shown, slot: string): PluginRow | undefined =>
  screen.stopped !== null ? undefined
    : (screen.tab === 'plugins' ? screen.plugins : screen.tab === 'switches' ? [...screen.parts, ...screen.controls] : []).find(row => row.key === rowKeyOf(slot))

// Whether a place is in a row of the list the picked tab draws, which sits under what waits above the tabs and moves when
// that closes. A place outside a list, the notes folder's, a setting's or the stopped mode's, is drawn where it was pressed
export const inRow = (shown: Shown, place: string): boolean => listed(shown, place) !== undefined

// Where in the list the request first in line stands: where the human pressed for it, or that row's head once what was
// pressed is gone. null has it above the tabs, as every request the human's own press didn't raise or find
export function confirmPlace(shown: Shown): string | null {
  const { asked, from = null, screen: { request, stopped, tab } } = shown
  if (request === null || from === null || request.id !== asked) return null
  if (from === STOPPED_PLACE) return stopped !== null ? from : null
  if (from === FOLDER_PLACE) return stopped === null && (tab === 'start' || tab === 'notes') ? from : null
  // A setting of the Switches tab that isn't a row
  if (from.startsWith(SWITCH_PLACE)) return stopped === null && tab === 'switches' ? from : null
  const row = listed(shown, from)
  if (row === undefined) return null
  return slotsOf(row).includes(from) ? from : slotOf.main(row)
}

// The answers drawn at their places. A row gone with its plugin still has its place
export function saidIn({ said = [], screen: { tab, stopped } }: Shown): readonly Said[] {
  if (stopped !== null) return said.filter(({ place }) => place === STOPPED_PLACE)
  return said.filter(({ place }) => {
    if (place === INSTALL_PLACE) return tab === 'plugins' || tab === 'start'
    if (place === FOLDER_PLACE) return tab === 'start' || tab === 'notes'
    if (place.startsWith(IDENTITY_PLACE)) return tab === 'identities'
    return tab === 'plugins' || tab === 'switches'
  })
}

// The note above the tabs: the page's own, denied for a refused change, or an answer whose place isn't drawn, with that place
export function topNote(shown: Shown): { note: string | null, denied: Denial, place: string | null } {
  const drawn = saidIn(shown)
  return shown.said?.findLast(one => one.note !== null && one.quiet !== true && !drawn.includes(one))
    ?? { note: shown.note, denied: shown.refused ? 'REFUSED' : null, place: null }
}

// The refusal of a Confirm, said in the box of the request waiting above the tabs, null for none. A note of the Install
// controls whose tab was left before it came refused no Confirm, so it stays out of the box
export function confirmRefusal(shown: Shown): string | null {
  if (shown.screen.request === null || confirmPlace(shown) !== null) return null
  const { note, denied, place } = topNote(shown)
  return denied !== null && place !== INSTALL_PLACE ? note : null
}

// The request drawn with where it stands, so one that moved is a new one to the delay of its Confirm
export function placedKey(shown: Shown): string | null {
  const { request } = shown.screen
  if (request === null) return null
  const place = confirmPlace(shown)
  return place === null ? requestKey(request) : `${requestKey(request)} at ${place}`
}

// What the page's status line says aloud for what is new since before, null for nothing new. A note above the tabs is
// read aloud where it is drawn
export function newlySaid(shown: Shown | null, before: Shown | null): string | null {
  if (shown === null) return null
  const { request, installing } = shown.screen
  const was = before?.screen.request ?? null
  if (request !== null && (was === null || requestKey(request) !== requestKey(was))) return `Waiting for your Confirm: ${request.text}`
  const said = saidIn(shown).findLast(({ note }) => note !== null)
  if (said !== undefined && !before?.said?.includes(said)) {
    const word = wordBefore(said)
    if (said.place === INSTALL_PLACE) return word !== null ? `${word} ${said.note}` : said.note
    const who = said.place.startsWith(IDENTITY_PLACE) ? 'Identities' : rowKeyOf(said.place).split(':')[1]
    return `${who}: ${word !== null ? 'refused, ' : ''}${said.note}`
  }
  const box = installSay(installing)
  if (box !== installSay(before?.screen.installing ?? null)) return box
  // Nothing waits any more, so the line no longer says one does
  return request === null && was !== null ? '' : null
}

// How long a press in the list may go without its answer before what it may have raised is drawn above the tabs
export const ANSWER_MS = 2000
// How long a press waits for its answer before the card that stands for its Confirm is drawn, F8's 300 ms
const CARD_MS = 300

type Reply = {
  kind?: unknown, id?: unknown, ok?: unknown, result?: unknown, refusal?: { code?: unknown, reason?: unknown }, topic?: unknown, seq?: unknown, maximized?: unknown,
  topics?: unknown
}

type Underway =
  | { asks: Change, before: ReadonlySet<string> }
  | { answers: string, place: string }

// Whether a request may be the one a press asked for. The core's own answer says whether it is
const mayBe = (request: HeldRequest, { asks, before }: Extract<Underway, { asks: Change }>) =>
  !before.has(request.id) && request.kind === asks.kind && request.plugin === ('plugin' in asks ? asks.plugin : null)

// Hears core.status and core.security, reads the list and shows it, then reads it again each time the core says so, a
// store the page draws from, null until the first list. Each event is acked. Every change goes back to the core as a request, which applies, waits for the Confirm here or
// is refused
export class TrustedPage extends Store<Shown | null> {
  private readonly bridge: WindowBridge
  private readonly inFocusDelay: () => boolean
  private id = 0
  private readonly pending = new Map<number, (reply: Reply) => void>()
  private last: SecurityList | null = null
  private above: string | null = null
  private refused = false
  private tab: Tab | null = null
  private step: number | null = null
  private asked: string | null = null
  private from: string | null = null
  // The number the last security.list read took and the newest one applied, so a late older reply is ignored
  private reads = 0
  private applied = 0
  private said: readonly Said[] = []
  // Presses in the list the core hasn't answered yet: what each asked for with the requests there before it, or the
  // request it answered and the place that stands at
  private readonly underway = new Set<Underway>()
  // The change each request this page's own press held was for, so a refused Confirm can ask for it again and an install's
  // names what it put in
  private readonly changes = new Map<string, Change>()
  // The requests this page's own presses held, so a request says it was asked here
  private readonly own = new Set<string>()
  // Building what the page draws threw, so nothing it shows may stand
  readonly broken = new Flag()
  readonly installer: Installer
  // What the window's own bar asks of main, and its handlers of core.window, which main sends this window alone
  private readonly windowHeard: ((event: { maximized?: unknown }) => void)[] = []
  readonly wordLink = new WordLink((word, then) => this.call('app.drawn', word, then))
  readonly barLink: BarLink = { call: (action, args) => this.call(action, args), on: (_topic, heard) => void this.windowHeard.push(heard) }

  // inFocusDelay says whether the input delay since the window showed or gained focus still runs
  constructor(bridge: WindowBridge, inFocusDelay: () => boolean = () => false) {
    super(null)
    this.bridge = bridge
    this.inFocusDelay = inFocusDelay
    this.installer = new Installer({
      call: (action, args, then) => this.call(action, args, then),
      settle: (reply, note, beside, denied) => {
        this.drop(INSTALL_PLACE)
        // A note beside the controls says what the press gave nothing for, so it is drawn and not quiet
        this.settle(reply, 'other', note, { from: beside === true ? INSTALL_PLACE : null, loud: beside === true, denied })
      },
      held: (requestId, change) => void this.changes.set(requestId, change),
      redraw: () => this.redraw(),
    })
  }

  start(): void {
    this.bridge.listen(message => this.heard(message))
    this.call('events.subscribe', { topics: [coreTopic.status, coreTopic.security, coreTopic.showing] })
    this.refresh()
  }

  confirm(requestId: string, typed?: string): void {
    const stopped = this.last?.stopped ?? null
    const from = this.fromOf(requestId)
    const kind = this.last?.requests.find(request => request.id === requestId)?.kind
    const answered = this.answering(requestId, from)
    this.call('security.confirm', { requestId, draw: this.wordLink.draw, ...(typed === undefined ? {} : { typed }) }, reply => {
      // A choice in the stopped mode applied, so hetu starts again with it
      if (reply.ok === true && stopped !== null) this.call('app.relaunch')
      const change = this.changes.get(requestId)
      const said = reply.ok !== true ? undefined
        : change?.kind === 'plugin.install' ? installedText(change)
          : from !== null && kind !== undefined ? done[kind] ?? CONFIRMED : undefined
      this.settle(reply, 'other', said, { from, answered, again: reply.ok === true ? undefined : change })
    })
  }

  cancel(requestId: string): void {
    const from = this.fromOf(requestId)
    const answered = this.answering(requestId, from)
    // What the page said of this request goes with the press, so the window closes up in one step and not again once the
    // core has answered
    if (from === null && this.above !== null) this.redraw(() => this.put(null, null, null))
    this.call('security.cancel', { requestId }, reply => this.settle(reply, 'other', reply.ok === true && from !== null ? CANCELLED : undefined, { from, answered }))
  }

  // A press under way, until the list read after its answer is drawn or it goes unanswered for too long. Answers how to
  // end it
  private press(one: Underway | null, waits = ANSWER_MS): () => void {
    if (one === null) return () => {}
    this.underway.add(one)
    const late = waits === Infinity ? null : setTimeout(() => {
      if (this.underway.delete(one)) this.redraw()
    }, waits)
    return () => {
      if (late !== null) clearTimeout(late)
      this.underway.delete(one)
    }
  }

  // An answer to a request in the list keeps its place drawn while its change applies, though its row may go before the
  // core answers
  private answering(requestId: string, place: string | null): () => void {
    if (place !== null) this.put(null, null, place)
    return this.press(place === null ? null : { answers: requestId, place })
  }

  // Where in the list the request the human's own press there raised was pressed
  private fromOf(requestId: string): string | null {
    return this.asked === requestId ? this.from : null
  }

  // taken is called once the core held or applied it. from is the place in the list it was pressed at
  ask(change: Change, taken: () => void = () => {}, from: string | null = null): void {
    const stopped = this.last?.stopped ?? null
    const answered = this.press(from === null ? null : { asks: change, before: new Set(this.last?.requests.map(({ id }) => id)) })
    // One that will wait for a Confirm stands as a card of about its size once the answer is late. One that applies at once, or
    // answers inside that time, shows nothing, so the row moves once, when its Confirm comes
    const card = from !== null && changeEffect(change) !== 'narrows'
      ? setTimeout(() => this.redraw(() => this.put(null, null, from, { size: sizeOf(change) })), CARD_MS) : null
    this.call('security.request', { change }, reply => {
      if (card !== null) clearTimeout(card)
      if (reply.ok === true) taken()
      const held = reply.ok === true ? (reply.result as { held?: unknown } | null)?.held : undefined
      if (typeof held === 'string') this.changes.set(held, change)
      const readOff = change.kind === 'item.off' && isRead(change.capability)
      this.settleRequest(reply, stopped, from, readOff ? READ_OFF : done[change.kind], answered, readOff)
    })
  }

  stop(plugin: string, from: string | null = null): void {
    this.call('core.stop', { plugin }, reply => this.settle(reply, 'other', reply.ok === true && from !== null ? 'Stopped' : undefined, { from }))
  }

  restart(plugin: string, from: string | null = null): void {
    this.call('core.restart', { plugin }, reply => this.settle(reply, 'other', reply.ok === true && from !== null ? 'Restarted' : undefined, { from }))
  }

  relaunch(): void {
    this.call('app.relaunch')
  }

  // The OS folder dialog in main, which asks for the folder picked as luoshu.pick itself, answering as a request does. Its
  // Confirm takes the place of the button that was pressed. A cancelled dialog asks for nothing
  pickFolder(): void {
    const stopped = this.last?.stopped ?? null
    // The person takes as long as they take in the dialog, so this press has no time of its own: main answers when it closes,
    // and a request it raised after a wait would else be drawn above the tabs and moved here
    const answered = this.press({ asks: { kind: 'luoshu.pick', folder: '' }, before: new Set(this.last?.requests.map(({ id }) => id)) }, Infinity)
    this.call('app.pickFolder', undefined, reply => {
      if (reply.ok !== true || reply.result !== null) this.settleRequest(reply, stopped, FOLDER_PLACE, undefined, answered)
      else answered()
    })
  }

  // The tab the human picked, for this window's life
  pickTab(tab: Tab): void {
    this.tab = tab
    this.said = []
    this.redraw()
  }

  // The guide's step the human went to with Next, Back or a step's name, for this window's life
  guideTo(step: number): void {
    this.redraw(() => {
      const last = this.last === null ? 1 : startupScreen(this.last, null)?.steps.length ?? 1
      this.step = Math.min(Math.max(step, 0), last - 1)
    })
  }

  // Away from the guide to the plugin list once the flow ended. Its tab shows it again. While it is due there is no way out
  leaveGuide(): void {
    this.redraw(() => {
      if (this.last === null || !this.last.startupDue) this.tab = 'plugins'
    })
  }

  // The answer at a place put away, as when the person has read a refusal there
  dismiss(place: string): void {
    this.redraw(() => this.drop(place))
  }

  // A note of the page's own, such as a value that isn't a number, drawn until the next answer
  say(note: string): void {
    this.put(note, null, null)
    this.refresh()
  }

  quit(): void {
    this.call('app.quit')
  }

  // A choice in the stopped mode that applied at once, with confirmOff on, starts hetu again as a Confirm does
  // place is null for above the tabs. A note above the tabs stays through an answer in the list, so nothing above what was
  // pressed goes
  private put(note: string | null, denied: Denial, place: string | null, { quiet = false, again, size }: { quiet?: boolean, again?: Change, size?: number } = {}): void {
    if (place === null) {
      this.above = note
      this.refused = denied !== null
      return
    }
    this.drop(place)
    this.said = [...this.said, { place, note, denied, ...(quiet ? { quiet } : {}), ...(again !== undefined ? { again } : {}), ...(size !== undefined ? { size } : {}) }]
  }

  private drop(place: string): void {
    if (this.said.some(one => one.place === place)) this.said = this.said.filter(one => one.place !== place)
  }

  private settleRequest(reply: Reply, stopped: StoppedMode | null, from: string | null = null, did?: string, answered?: () => void, loud = false): void {
    const applied = reply.ok === true && (reply.result as { applied?: unknown } | null)?.applied === true
    if (applied && stopped !== null) this.call('app.relaunch')
    this.settle(reply, 'request', applied && from !== null ? did : undefined, { from, answered, loud })
  }

  // said is a note of the caller's own for an answer the core gave, from the place in the list or of the Install controls
  // it was pressed at. denied is the word an Install problem is drawn under, which an answer that went through has no code for
  private settle(
    reply: Reply, sent: 'request' | 'other' = 'other', said?: string,
    { from = null, answered = () => {}, again, loud = false, denied: word = null }: { from?: string | null, answered?: () => void, again?: Change, loud?: boolean, denied?: Denial } = {},
  ): void {
    const code = reply.ok === true ? null : reply.refusal?.code
    // Main may count anew with its word of it lost
    if (code === 'throttled') this.wordLink.anew()
    // A Confirm answers throttled when it came too soon or with no press main heard. A request answers throttled inside
    // the input delay as well as when its sender's places are full or no press came with it, the delay told apart by the
    // one this page keeps beside main's
    const note = said !== undefined ? said
      : code === 'not-granted' && reply.refusal?.reason === 'hetu-stopped' ? HETU_STOPPED
      : code === 'throttled' && sent === 'request' ? (this.inFocusDelay() ? TOO_SOON : REQUEST_REFUSED)
        : typeof code === 'string' ? (from !== null ? code === 'unavailable' ? this.cannotStart(from) : inList[code] : undefined) ?? notes[code] ?? `Refused: ${code}` : null
    const denied = word ?? (typeof code === 'string' ? 'REFUSED' : null)
    if (note !== null || from === null) this.put(note, denied, from, { quiet: said !== undefined && denied === null && !loud, again })
    else {
      // What stood there while it asked goes in the same draw as what takes its place
      const then = answered
      answered = () => {
        then()
        this.drop(from)
      }
    }
    const held = reply.ok === true ? (reply.result as { held?: unknown } | null | undefined)?.held : null
    this.refresh(typeof held === 'string' ? held : null, from, answered)
  }

  // What hetu says where Restart was pressed on a plugin it can't start: that it can't, then one way on from why it stopped
  private cannotStart(from: string): string {
    const plugin = this.last?.plugins.find(one => `${one.from}:${one.id}` === rowKeyOf(from))
    return `hetu can’t start it now. ${wayOn(plugin?.reason ?? null)}`
  }

  private call(action: string, args?: unknown, then?: (reply: Reply) => void): void {
    const id = ++this.id
    if (then !== undefined) this.pending.set(id, then)
    this.bridge.send({ v: 1, kind: 'call', id, action, args })
  }

  // held is the request an ask of the human's own answered with, theirs to see only if it is first in line by now. One
  // further back comes up when others go, which a plugin can time
  private refresh(held: string | null = null, from: string | null = null, answered: () => void = () => {}): void {
    // Each read takes a number as it is sent: a reply older than the newest one applied is ignored, so a late answer
    // never draws over a newer list
    const read = ++this.reads
    this.call('security.list', undefined, reply => {
      // A press is over with the list read after its answer, whatever that held
      answered()
      if (reply.ok !== true) return this.redraw()
      // A reply older than the newest applied draws from that newer list, but what its own press held is still kept
      const stale = read < this.applied
      this.redraw(() => {
        const list = reply.result as SecurityList
        const first = list.requests[0]?.id
        if (held !== null) {
          this.own.add(held)
          if (first === held) {
            this.asked = held
            this.from = from
          }
        }
        if (stale) return
        this.applied = read
        this.last = list
        if (held === null || first === held) return
        if (from !== null) this.drop(from)
        else if (this.asked !== first) this.asked = null
      })
    })
  }

  // before reads what the draw is built from. Either throwing leaves nothing the page showed standing
  private redraw(before: () => void = () => {}): void {
    try {
      before()
      this.build()
    } catch {
      this.broken.raise()
    }
  }

  private build(): void {
    // The first tab is picked once from the first list, so an install mid-guide doesn't move the human away
    if (this.last !== null && this.tab === null) this.tab = this.last.startupDue ? 'start' : 'plugins'
    if (this.last === null) return
    const next = this.settled(this.last)
    // The guide stays on the step it was first drawn at, so a step done, as by an install, never moves the human on by itself
    if (next.tab === 'start' && next.startup !== null) this.step = next.startup.at
    const old = this.snapshot()
    const same = old !== null && JSON.stringify(old.screen) === JSON.stringify(next)
    const shown = { screen: same ? old.screen : next, note: this.above, refused: this.refused, asked: this.asked, from: this.from, said: this.said }
    if (!same || old.note !== this.above || old.refused !== this.refused || old.asked !== this.asked || old.from !== this.from || old.said !== this.said) this.change(shown)
  }

  // The first request left out while a press under way decides where it stands: one that press may have raised, whose
  // event the core sends before its answer, and one answered whose place went as it applied. Every other is drawn at
  // once. One the core raised behind it waits behind it anyway
  // A request left out is left out of the rows too, so none says it stands somewhere it doesn't
  private settled(list: SecurityList): Screen {
    const next = this.drawn(list)
    const { request } = next
    if (request === null) return next
    const there = { screen: next, note: null, refused: false, asked: this.asked, from: this.from }
    const waits = [...this.underway].some(one => ('asks' in one
      ? request.id !== this.asked && mayBe(request, one)
      : request.id === one.answers && confirmPlace(there) !== one.place))
    if (!waits) return next
    return { ...this.drawn({ ...list, requests: list.requests.slice(1) }), request: null, behind: 0 }
  }

  // The screen of a list. A Confirm the person raised in place counts on no tab, so the tabs are told which it is
  private drawn(list: SecurityList): Screen {
    const next = screen(list, this.installer.flow, this.tab, this.step, this.own)
    const { request } = next
    if (request === null || confirmPlace({ screen: next, note: null, refused: false, asked: this.asked, from: this.from }) === null) return next
    return screen(list, this.installer.flow, this.tab, this.step, this.own, request.id)
  }

  private heard(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const got = message as Reply
    if (got.kind === 'reply' && typeof got.id === 'number') {
      const then = this.pending.get(got.id)
      this.pending.delete(got.id)
      then?.(got)
    } else if (got.kind === 'event' && (got.topic === coreTopic.status || got.topic === coreTopic.security || got.topic === coreTopic.window || got.topic === coreTopic.showing)) {
      if (typeof got.seq === 'number') this.bridge.send({ v: 1, kind: 'ack', seq: got.seq })
      if (got.topic === coreTopic.showing) this.wordLink.anew()
      else if (got.topic !== coreTopic.window) this.refresh()
      else for (const heard of this.windowHeard) heard({ maximized: got.maximized })
    } else if (got.kind === 'event' && got.topic === 'events.dropped' && Array.isArray(got.topics)) {
      // A lost core.window word makes the bar hear one with no maximized and ask again. A lost core.status or core.security word
      // leaves the list stale, so it is read once, however many of the three the drop names
      if (got.topics.includes(coreTopic.window)) for (const heard of this.windowHeard) heard({})
      if (got.topics.includes(coreTopic.showing)) this.wordLink.anew()
      if (got.topics.includes(coreTopic.status) || got.topics.includes(coreTopic.security)) this.refresh()
    }
  }
}
