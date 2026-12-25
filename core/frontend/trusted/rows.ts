// What the trusted window says of one plugin in its list: its state in a word, why, what it may do and what can be done
// with it. Kept apart from the DOM. Every word is the core's or this file's, a plugin's only as an id or a quoted scope
import type { ListedPlugin, SecurityList } from '../../api/actions.ts'
import { capabilityKey, type Capability } from '../../api/capabilities.ts'
import type { Change } from '../../api/changes.ts'
import { describeChange } from '../../api/describe.ts'
import { watchingModuleIds } from '../../api/ids.ts'
import { classNames } from '../../api/policy-jobs.ts'
import { waitsForApprove } from '../../api/trusted.ts'
import { grantView } from './grants.ts'

export type PluginAction = 'approve' | 'switch-on' | 'switch-off' | 'stop' | 'restart' | 'reset' | 'remove'

// A line and the change its button asks for, none for a line with no button
// name is the plugin's it is for, as its row says it. says is what its change does
export type Switch = { line: string, change: Change | null, name?: string, says?: string }

// Where a row stands in the list: what needs the human, then the plugins of the plugin folder, and apart from them what ships with hetu
export type Group = 'needs' | 'yours' | 'shipped'
// The tab's mark counts what needs the human by the same words, waiting and failed. A refused plugin waits on nothing the
// human can do now, so it stands with the rest, its word in its hue

// One item granted as its switch draws it. line is the whole of it in one line, state its switch's word and says what
// switching it does
export type Item = { line: string, on: boolean, capability: Capability, sentence: string, commands: string[], state: 'on' | 'off' | 'asks', says: string[] }

// A plugin's row, its key apart from every other row's as two may have one id, and its name too, which its controls say.
// word is its state, with a hue for what needs the human alone. why is what there is to say of that state, effect what
// its off does, said before it is pressed. applies says when what it may do applies, null for now. main is the one
// action drawn on the row at rest
export type PluginRow = {
  key: string, id: string, name: string, line: string, actions: PluginAction[], items: Item[], switches: Switch[]
  group: Group, word: { text: string, hue: 'warn' | 'deny' | null }, risk: string | null, why: string | null, effect: string | null
  applies: string | null, main: PluginAction | null
  // review: its approval stands first at the top of the page, which its main action goes to and asks nothing. behind is
  // how many requests wait before its approval's, 0 for none. facts is what no other part of the row says: where it
  // comes from and where it runs. what is one line on what the part does, for a part of hetu
  review: boolean, behind: number, facts: string, what: string | null
  // A security control stays on while the security view is off, since nothing asks for its typed word
  locked: boolean
  // What stopped it is a limit, so Limits is a way on
  limitsWay: boolean
}

// A core module and a core plugin both ship with hetu
const fromOf = (plugin: ListedPlugin) => (plugin.from === 'folder' ? 'plugin folder' : 'ships with hetu')

// A plugin's id, with where it is from when another has the same
export function nameIn(list: SecurityList, plugin: ListedPlugin): string {
  return list.plugins.some(other => other !== plugin && other.id === plugin.id) ? `${plugin.id} (${fromOf(plugin)})` : plugin.id
}

// A plugin-folder plugin's class, from the grant risk classifier policy job. One it couldn't give counts as 4
const classOf = (plugin: ListedPlugin) => (plugin.class === null ? 'class unknown, counted as 4' : `class ${plugin.class}, ${classNames[plugin.class]}`)

const watched = (plugin: ListedPlugin) => plugin.from === 'core' && (watchingModuleIds as readonly string[]).includes(plugin.id)

// A security control is locked on while the security view is off. An api refusal names the side of this hetu the plugin
// was made for
function pluginLine(plugin: ListedPlugin, locked: boolean): string {
  const reason = plugin.reason === 'api' && plugin.madeFor !== null ? `made for ${plugin.madeFor === 'older' ? 'an older' : 'a newer'} hetu` : plugin.reason
  const state = reason !== null && reason !== plugin.state ? `${plugin.state} (${reason})` : plugin.state
  return [
    plugin.id, fromOf(plugin), plugin.place, state, ...(plugin.security ? ['security'] : []), ...(plugin.from === 'folder' ? [classOf(plugin)] : []),
    ...(locked ? ['locked while the security view is off'] : []), ...(watched(plugin) ? ['its off waits for a Confirm'] : []),
  ].join(' · ')
}

// A core module has its switch alone: it restarts nothing and Recover doesn't reset it. A security control can't be
// switched off while the security view is off, since nothing asks for its typed word
function actionsOf(plugin: ListedPlugin, locked: boolean): PluginAction[] {
  const actions: PluginAction[] = []
  if (locked) return []
  if (plugin.from === 'core') return [plugin.on ? 'switch-off' : 'switch-on']
  if (waitsForApprove(plugin)) return ['approve', 'remove']
  // A refused plugin never runs, so the one thing to do with it is take it away
  if (plugin.state === 'refused') return ['remove']
  actions.push(plugin.on ? 'switch-off' : 'switch-on')
  // One that stopped answering is ended by hetu soon, so the way on is to start it again, or to stop it, where hetu does
  // that: core.stop and core.restart take a sandboxed plugin or a utility half and answer not-granted to the rest
  if (plugin.state === 'unresponsive' && plugin.on && (plugin.place === 'sandboxed' || plugin.place === 'utility')) actions.push('restart', 'stop')
  // A sandboxed plugin or a utility half stops and starts again within a run, a utility half whose bind failed included
  if ((plugin.place === 'sandboxed' || plugin.place === 'utility') && plugin.on) {
    if (plugin.state === 'ready' || plugin.state === 'starting') actions.push('stop')
    else if (plugin.state === 'stopped' || plugin.state === 'crashed' || plugin.state === 'failed') actions.push('restart')
  }
  actions.push('reset')
  if (plugin.from === 'folder') actions.push('remove')
  return actions
}

// What is said of every grant while the gate is off, since its switch then binds nothing
const UNCHECKED = 'not checked while the gate is off'

// What reaches furthest first, so a list read from its top starts with what matters. A type not here is as far as it
// gets, since nobody placed it
const byPower: readonly Capability['type'][] = [
  'exec', 'luoshu.write', 'ui.edit', 'net.fetch', 'door.handle', 'plugin.call', 'ui.keystream', 'luoshu.read', 'ui.read', 'history', 'log.read', 'luoshu.list',
  'guard.hook', 'lock.set', 'events.subscribe', 'ui.decoration', 'ui.command', 'ui.view', 'storage',
]
const power = ({ capability }: { capability: Capability }) => byPower.indexOf(capability.type)

// Each item with its switch. One switched off says when another of its type is still on, since matching paths against
// each other is the gate's and an item off changes nothing for a path a wider one still reaches. With the gate off every
// switch says it binds nothing. What switching a read off keeps is said where it was pressed
function itemsOf(plugin: ListedPlugin, gateOff: boolean): Item[] {
  return [...plugin.items].sort((a, b) => power(a) - power(b)).map((item): Item => {
    const { capability } = item
    const { sentence, commands } = grantView(capability)
    const unchecked = gateOff ? [UNCHECKED] : []
    // The state is said once, in the switch's word. What on does is said here and not at rest
    if (item.firstUse && !item.off) return { line: `${sentence} · asks at first use`, on: false, capability, sentence, commands, state: 'asks', says: ['on allows it from now', ...unchecked] }
    if (!item.off) return { line: `${sentence} · on`, on: true, capability, sentence, commands, state: 'on', says: unchecked }
    const wider = plugin.items.some(other => other !== item && !other.off && !other.firstUse && other.capability.type === capability.type)
    const COVERED = 'another grant of this kind still on may cover the same'
    return {
      line: `${sentence} · off${wider ? ` · ${COVERED}` : ''}`, on: false, capability, sentence, commands, state: 'off',
      says: [...(wider ? [COVERED] : []), ...unchecked],
    }
  })
}

// Any command for a plugin holding exec
function pluginSwitches(plugin: ListedPlugin, list: SecurityList): Switch[] {
  if (!plugin.items.some(item => item.capability.type === 'exec')) return []
  const on = list.switches.execAnyCommand.includes(plugin.id)
  const change: Change = { kind: 'exec.anyCommand', plugin: plugin.id, on: !on }
  const name = nameIn(list, plugin)
  return [{ line: `Any command: ${on ? 'on' : 'off'}`, change, name, says: `${name} can run anything you can run` }]
}

export const failed = ({ state }: ListedPlugin): boolean => state === 'crashed' || state === 'failed' || state === 'unresponsive'

// The word the tab's mark counts a row by is the one its row draws
export function wordOf(plugin: ListedPlugin): PluginRow['word'] {
  if (waitsForApprove(plugin)) return { text: 'waiting', hue: 'warn' }
  // One that stopped answering isn't failed yet, hetu ends it soon
  if (plugin.state === 'unresponsive') return { text: 'no reply', hue: 'warn' }
  if (failed(plugin)) return { text: 'failed', hue: 'deny' }
  if (plugin.state === 'refused') return { text: 'refused', hue: 'deny' }
  // A protection switched off is a loosening, so its word is the one that says a protection is off
  if (plugin.security && !plugin.on) return { text: 'off', hue: 'warn' }
  // The mark counts by waiting what waits for the human, which one that needs another plugin does not
  const calm: Partial<Record<ListedPlugin['state'], string>> = { ready: 'on', waiting: 'held' }
  return { text: calm[plugin.state] ?? plugin.state, hue: null }
}

// What a fixed reason means, each as api/lifecycle.ts says it
const reasons: Readonly<Record<string, string>> = {
  missing: 'Its files are gone',
  invalid: 'Its manifest doesn’t parse or check out',
  'install-only': 'It asks for what only hetu’s own parts hold',
  id: 'Its manifest names another id than its folder',
  api: 'It needs a hetu API this hetu doesn’t have',
  tampered: 'Its files changed since you approved them. Remove it, or install it again from where you got it',
  unsigned: 'Its build is unsigned and none you trusted',
  signer: 'It names a signer, which this hetu doesn’t take yet',
  'reserved-id': 'hetu keeps this id for a part of its own, so it didn’t load this plugin. Remove it',
  requires: 'It names plugins it needs that it may not name',
  place: 'It has a part this hetu runs nowhere',
  cycle: 'It and a plugin it needs both need each other',
  entry: 'What hetu keeps on it didn’t check out',
  newer: 'What hetu keeps on it was written by a newer hetu',
  'role-taken': 'Another plugin holds the role it asks for',
  'start-timeout': 'It wasn’t ready in time',
  'start-failed': 'It stopped while starting',
  closed: 'Its way to hetu closed',
  flood: 'It sent far more messages than its limit, so hetu cut it off',
  'state-changed': 'It failed as a setting changed',
  malformed: 'It sent a message hetu doesn’t take, so hetu cut it off',
  exited: 'Its process ended by itself',
  killed: 'Its process was killed',
  unresponsive: 'It stopped answering hetu’s checks, so hetu ended it',
  'port-taken': 'Another program holds its port',
  'bind-failed': 'It couldn’t open its port',
  'control-failed': 'Held back because hetu’s log or one of its controls failed',
  human: 'You stopped it',
  shutdown: 'hetu is closing',
  update: 'It is being updated',
  removed: 'It is being removed',
  'restart-hetu': 'It starts again once hetu restarts',
}
const dependencies: Readonly<Record<string, string>> = {
  absent: 'not installed', new: 'not approved yet', off: 'off', refused: 'refused', api: 'made for another hetu', failed: 'failed', crashed: 'crashed', waiting: 'held itself', stopped: 'stopped',
}

// A reason that only says the state again, so the row's word says it alone
const SAYS_THE_STATE = ['human', 'shutdown']

// A reason in words, its own code for one this file has none for
function whyOf(plugin: ListedPlugin): string | null {
  const { state, reason } = plugin
  if (state === 'unresponsive') return 'It stopped answering. hetu will end it if it doesn’t answer soon'
  if (reason === null || reason === state || waitsForApprove(plugin) || SAYS_THE_STATE.includes(reason)) return null
  if (reason === 'api' && plugin.madeFor !== null) return plugin.madeFor === 'older' ? 'Made for an older hetu. Ask its maker for an update, or remove it' : 'Made for a newer hetu. Update hetu, or remove it'
  const [kind, id, why] = reason.split(':')
  if (kind === 'dependency' && why !== undefined) return `It needs ${id}, which is ${dependencies[why] ?? why}`
  // A failed one says what happened and, where there is one, the way on, so a failure never stands with no way out
  const way = failed(plugin) && reason in WAY_ON ? `. ${WAY_ON[reason]}` : ''
  return `${reasons[reason] ?? reason}${way}`
}

// A plugin that isn't running has its grants under one label that doesn't say its state again. One that runs, answering
// or not, may do them now
function appliesOf(plugin: ListedPlugin): string | null {
  if (plugin.items.length === 0 || ['ready', 'starting', 'unresponsive', 'stopping'].includes(plugin.state)) return null
  return 'May do once running'
}

// The one action at rest. A plugin refused has none that brings it back, so the one at rest is to remove it
function mainOf(plugin: ListedPlugin, actions: PluginAction[]): PluginAction | null {
  return (['approve', 'restart', 'switch-on', 'switch-off', 'remove'] as const).find(action => actions.includes(action)) ?? null
}

// The one way on for a plugin hetu can't start, by what stopped it, said where Restart was pressed
const WAY_ON: Readonly<Record<string, string>> = {
  flood: 'Raise its message limit in the Limits tab, then restart it',
  'start-timeout': 'Raise its start time in the Limits tab, then restart it',
  'port-taken': 'Close the program that holds its port, then restart it',
  'bind-failed': 'Close the program that holds its port, then restart it',
}
export const wayOn = (reason: string | null): string => (reason === null ? undefined : WAY_ON[reason]) ?? 'Try again in a moment'

// What an action does, as plugins-manager/changes.ts and lifecycle.ts do it and its Confirm says it
export function effectOf(action: PluginAction, row: Pick<PluginRow, 'id' | 'key'>): string {
  const folder = row.key.startsWith('folder:')
  switch (action) {
    case 'approve': return 'Lets it run with what it asks for'
    case 'switch-on': return 'Lets it run with what it was granted'
    case 'switch-off': return row.id === 'heartbeat' ? describeChange({ kind: 'plugin.off', plugin: row.id }).notes[0]! : 'Stays off until you switch it on. The plugins that need it stop with it'
    // Which plugins stop with it the list doesn't say, and what Stop does is plain
    case 'stop': return ''
    case 'restart': return 'Starts it again from the files hetu already checked'
    case 'reset': return `Clears its storage and cache and the limits set for it. ${folder ? 'It then waits for approval again' : 'It then starts once hetu restarts'}`
    case 'remove': return 'Deletes its code, storage and cache with what you let it do'
  }
}

const placeOf = (plugin: ListedPlugin) =>
  (plugin.place === 'core' ? 'in hetu’s core' : plugin.place === 'utility' ? 'in a process of its own' : plugin.place === 'sandboxed' ? 'sandboxed' : `in ${plugin.place}`)

// Where it comes from and where it runs. A plugin holding exec doesn't read as sandboxed, since its commands run with the
// human's rights
function factsOf(plugin: ListedPlugin): string {
  const from = plugin.from === 'folder' ? 'From the plugin folder' : 'Ships with hetu'
  if (plugin.from === 'folder' && plugin.place === 'sandboxed' && plugin.items.some(item => item.capability.type === 'exec')) {
    return `${from}. Runs sandboxed, except the commands above, which run with your rights`
  }
  return `${from}, runs ${placeOf(plugin)}`
}

// One line on what a part of hetu does, in a person's words, and what stops when it is off
const parts: Readonly<Record<string, { what: string, stops: string }>> = {
  gate: { what: 'Checks every call a plugin makes against what it was granted', stops: 'Nothing a plugin does is checked against its grants' },
  'grant-risk-classifier': { what: 'Puts each plugin in a class by what it asks for', stops: 'No plugin is classed, so every one counts as the riskiest' },
  storage: { what: 'Keeps each plugin’s own data apart', stops: 'Plugins can’t keep data of their own' },
  luoshu: { what: 'Reads and writes the notes in your folder', stops: 'No plugin can read or write a note' },
  history: { what: 'Keeps earlier versions of your notes', stops: 'No earlier version is saved' },
  exec: { what: 'Runs the commands plugins are granted', stops: 'A plugin granted a command can’t run it' },
  'flood-control': { what: 'Cuts off a plugin that sends far more messages than its limit', stops: 'A plugin that floods hetu is not cut off' },
  heartbeat: { what: 'Checks that each plugin still answers', stops: 'Nothing then pings a plugin, so one that hangs is not noticed' },
  recording: { what: 'Writes every change of what plugins may do to the event log', stops: 'Nothing is recorded in the log' },
  'security-view': { what: 'Draws this window and holds its Confirms', stops: 'No Confirm is asked in this window' },
  lock: { what: 'Locks a note so nothing else changes it for a while', stops: 'No plugin can lock a note' },
  'mcp-http-handler': { what: 'Lets programs on this computer connect to hetu', stops: 'No program can connect to hetu' },
}

function partWhat(plugin: ListedPlugin): string | null {
  const part = parts[plugin.id]
  if (part === undefined) return null
  return plugin.on ? part.what : `${part.what}. Off, ${part.stops.charAt(0).toLowerCase()}${part.stops.slice(1)}`
}

export function rowOf(plugin: ListedPlugin, list: SecurityList, viewOff: boolean, gateOff: boolean): PluginRow {
  const locked = viewOff && plugin.security && plugin.on
  const actions = actionsOf(plugin, locked)
  const word = wordOf(plugin)
  const shipped = plugin.from !== 'folder'
  const raised = list.requests.find(request => request.kind === 'plugin.approve' && request.plugin === plugin.id)
  const waits = waitsForApprove(plugin)
  return {
    key: `${plugin.from}:${plugin.id}`, id: plugin.id, name: nameIn(list, plugin), line: pluginLine(plugin, locked), actions, items: itemsOf(plugin, gateOff),
    switches: pluginSwitches(plugin, list),
    group: ['waiting', 'failed', 'no reply', 'refused'].includes(word.text) ? 'needs' : shipped ? 'shipped' : 'yours',
    word,
    risk: shipped || waits || plugin.state === 'refused' ? null : classOf(plugin),
    why: whyOf(plugin),
    // What an off does is said in its Confirm, where the core words it
    effect: null,
    applies: appliesOf(plugin),
    // What it asks for is the core's to say, in the request it raised as it found the plugin, which stands above or behind
    review: waits && raised !== undefined && raised === list.requests[0],
    behind: waits && raised !== undefined ? list.requests.indexOf(raised) : 0,
    facts: factsOf(plugin),
    what: shipped ? partWhat(plugin) : null,
    locked,
    main: mainOf(plugin, actions),
    limitsWay: failed(plugin) && plugin.reason !== null && ['flood', 'start-timeout'].includes(plugin.reason),
  }
}

// Where in a row a press was made, by which its Confirm and its answer stand there and focus comes back to it. A row's
// key holds no space
export const slotOf = {
  main: (row: PluginRow): string => `${row.key} main`,
  item: (row: PluginRow, { capability }: Item): string => `${row.key} item ${capabilityKey(capability)}`,
  any: (row: PluginRow): string => `${row.key} any`,
  action: (row: PluginRow, action: PluginAction): string => `${row.key} ${action}`,
}
export const rowKeyOf = (slot: string): string => slot.split(' ', 1)[0]!

// The actions of a row opened, what is drawn at rest and what its switch does apart
export const restOf = (row: PluginRow): PluginAction[] => row.actions.filter(action => action !== row.main)

// Every place a Confirm can stand in a row now, its head always one of them
export const slotsOf = (row: PluginRow): string[] => [
  slotOf.main(row), ...row.items.map(item => slotOf.item(row, item)), ...row.switches.map(() => slotOf.any(row)), ...restOf(row).map(action => slotOf.action(row, action)),
]
