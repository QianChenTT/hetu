import type { InstallProblem, ListedPlugin, SecurityList, StagedSource } from './actions.ts'
import type { Capability } from './capabilities.ts'
import { type Opens, shortcutOf, shortcutText } from './keys.ts'
import type { LimitName } from './limits.ts'

// What the trusted window's page shares with the core. This file takes only types from the contract and
// keys.ts, which has none, so it adds no zod of its own. The page's bundle takes zod through the runtime imports its other files make of api/actions.ts and
// api/ids.ts (see page-bundles.test.ts)

// How long the trusted window takes no input after it shows or gains focus. Main counts it from the page's word that
// what it shows is painted, which what approves a change waits for on the page too (app.drawn). A click or a key already on its
// way lands within a human reaction time of a few hundred ms, and two clicks are needed to turn anything, the first in
// line wait below covering a double click. Main counts no press that went down inside it for an approving call and the
// page greys its controls for the same time (D-878)
export const INPUT_DELAY_MS = 200

// How long a request is seen first in line before a press can confirm it, and how long the page greys something new
// before its controls take a press. It stays above the system's double-click interval of about 500 ms, so a double click can't
// confirm what appeared under its first click. The editor's notice waits it too before it opens the trusted window
export const FIRST_IN_LINE_MS = 1000

const quoted = (value: string) => JSON.stringify(value)

// Characters that draw nothing or reorder the text around them
const HIDDEN = /[\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g

// A folder or file path in quotes. A path that holds no quote, no control or hidden character, no lone surrogate and
// no backslash at its end, as an ordinary Windows path, shows as it is, each backslash once. Any other is escaped as
// data with each hidden character as its code, so it can't end its quotes early or reorder what follows them
export function quotedPath(path: string): string {
  const plain = path.isWellFormed() && !/["\u0000-\u001f]/.test(path) && path.search(HIDDEN) === -1 && !path.endsWith('\\')
  if (plain) return `"${path}"`
  return quoted(path).replace(HIDDEN, hidden => `\\u${hidden.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

// The plugins in the plugin folder, approved, waiting, refused or failed alike
export function pluginsInFolder(list: SecurityList): number {
  return list.plugins.filter(plugin => plugin.from === 'folder').length
}

// Copied into the plugin folder and not approved yet
export function waitsForApprove(plugin: ListedPlugin): boolean {
  return plugin.from === 'folder' && plugin.state === 'found' && plugin.reason === 'new'
}

const list = (values: readonly string[]) => values.map(quoted).join(', ')

// More patterns than this are counted before they are named
const FEW_PATTERNS = 4

// Notes by their scopes: ** and **/* reach every note, any other scope is quoted as data
function notes(paths: readonly string[]): string {
  if (paths.includes('**') || paths.includes('**/*')) return 'all your notes'
  if (paths.length > FEW_PATTERNS) return `the notes and files at ${paths.length} patterns: ${list(paths)}`
  return paths.length === 0 ? 'no notes' : `the notes at ${list(paths)}`
}

// The topics core modules publish in words, since no plugin can take their ids. Any other topic is quoted as data
function events(topics: readonly string[]): string {
  const [changed, outside] = [topics.includes('luoshu.changed'), topics.includes('luoshu.outside')]
  const others = topics.filter(topic => topic !== 'luoshu.changed' && topic !== 'luoshu.outside' && topic !== 'lock.changed')
  const heard = [
    ...(changed && outside ? ['when a note it may see changes, in hetu or outside it'] : []),
    ...(changed && !outside ? ['when hetu changes a note it may see'] : []),
    ...(outside && !changed ? ['when another program changes a note it may see'] : []),
    ...(topics.includes('lock.changed') ? ['when a note it may read is locked or unlocked'] : []),
    ...(others.length > 0 ? [`the events ${list(others)}`] : []),
  ]
  return heard.length === 0 ? 'no events' : heard.join(' and ')
}

type Sentences = { readonly [T in Capability['type']]: (granted: Extract<Capability, { type: T }>) => string }

// What each capability type lets a plugin do, as a plain sentence for a Confirm, one row a type. Each scope, host,
// topic, command, variable and plugin a plugin named is quoted as data
const sentences: Sentences = {
  'luoshu.read': ({ paths }) => `Read ${notes(paths)}`,
  'luoshu.write': ({ paths }) => `Create, change, move and delete ${notes(paths)}`,
  'luoshu.list': ({ paths }) => `See the names of ${notes(paths)}`,
  'ui.read': ({ paths }) => `Read ${notes(paths)} while you have them open`,
  'ui.edit': ({ paths }) => `Edit ${notes(paths)} while you have them open, for you to save`,
  'lock.set': ({ paths }) => `Lock ${notes(paths)} so nothing else changes them for a while`,
  history: ({ access, paths }) => (access === 'read' ? `Read the earlier versions of ${notes(paths)}` : `Save versions of ${notes(paths)} into hetu’s history`),
  'net.fetch': ({ hosts }) => (hosts.length === 0
    ? 'Send data to and get data from no site'
    : `Send data to and get data from ${hosts.includes('*') ? 'any site' : list(hosts)} over the network`),
  'ui.view': () => 'Show panes and items of its own in the editor window',
  'ui.decoration': () => 'Mark up how the text of an open note looks',
  'ui.command': () => 'Add commands and keyboard shortcuts',
  'ui.keystream': () => 'See each key you press in an open note',
  'events.subscribe': ({ topics }) => `Hear ${events(topics)}`,
  storage: () => 'Keep data of its own',
  // A command runs as a program of the human's, not in the plugin's sandbox
  exec: ({ commands, env }) => `Run the command${commands.length === 1 ? '' : 's'} ${commands.map(command => JSON.stringify(command)).join(', ')} outside the sandbox with your rights on this computer${env.length > 0 ? `, with ${list(env)} from your environment` : ''}`,
  'plugin.call': ({ targets }) => (targets.length === 0 ? 'Call no other plugin' : `Call the plugin${targets.length === 1 ? '' : 's'} ${list(targets)}`),
  'guard.hook': () => 'Check each change to a note before it is written',
  'log.read': () => 'Read hetu’s event log',
  // The door hands this plugin every request an outside program makes to hetu's local connection
  'door.handle': () => 'Answer the requests other programs on this computer send to hetu',
}

// A type no row names, which a parsed manifest never holds, shows as its name in quotes
export function grantSentence(granted: Capability): string {
  const sentence = sentences[granted.type] as ((granted: Capability) => string) | undefined
  return sentence === undefined ? `Use ${quoted(granted.type)}` : sentence(granted)
}

// The sentence to follow a plugin's name or "it can": its first letter lower case, as in "Let search read all your notes"
export function grantClause(granted: Capability): string {
  const sentence = grantSentence(granted)
  return sentence.charAt(0).toLowerCase() + sentence.slice(1)
}

// What an approval says of a view's shortcut (D-930), the key as this computer's keyboard names it, none with no shortcut
export function shortcutLines(views: Readonly<Record<string, { opens?: Opens | undefined }>> | undefined, mac: boolean): string[] {
  const opens = shortcutOf(views)
  return opens === null ? [] : [`${shortcutText(opens.key, mac)} opens its view and puts the cursor in it`]
}

// What reads notes or the log, so switching it off can't take back what was read
export function isRead(granted: Capability): boolean {
  switch (granted.type) {
    case 'luoshu.read':
    case 'luoshu.list':
    case 'ui.read':
    case 'log.read':
      return true
    case 'history':
      return granted.access === 'read'
    default:
      return false
  }
}

// Each limit as the Limits tab and its Confirm name it
export const limitLabels: Readonly<Record<LimitName, string>> = Object.freeze({
  messagesPerSecond: 'Messages a second',
  bytesPerSecond: 'Bytes of messages a second',
  callsInFlight: 'Calls under way at once',
  bytesInFlight: 'Bytes of calls under way',
  argumentBytes: 'Bytes one call may send',
  resultBytes: 'Bytes one answer may hold',
  callDeadlineMs: 'Time a call may take (ms)',
  guardAnswerMs: 'Time a check on a write may take (ms)',
  parentDepth: 'Calls one call may lead to in a row',
  readyMs: 'Time to start (ms)',
  stopGraceMs: 'Time to stop (ms)',
  heartbeatMs: 'Time between checks that it answers (ms)',
  heartbeatMisses: 'Missed checks before it counts as not answering',
  eventCredits: 'Events sent before it answers',
  topicsPerHalf: 'Kinds of event one part may hear',
  filterMsPerSecond: 'Time a second to check what it may read (ms)',
  auditQueue: 'Records waiting for the log',
  logFailMs: 'Time a record may wait before the log counts as failed (ms)',
  coreRecordBacklog: 'Records waiting once the log is behind',
  floodFactor: 'Times the message limit that counts as a flood',
  floodMs: 'Time a flood may last (ms)',
  firstUseAsks: 'First-use questions open at once',
})

// Why a link or a source gave nothing to install, as the trusted window says it. main's fetch from GitHub answers its
// problems with these words too
export const installProblemWords: Readonly<Record<InstallProblem, string>> = Object.freeze({
  'not-github': 'That is not a link to a GitHub repo or release. Paste one like https://github.com/owner/repo',
  'off-github': "The download pointed away from the hosts hetu fetches from, so nothing was fetched. An older release may still use GitHub's old download host, which hetu no longer fetches from",
  'no-release': "GitHub has no published release there. The repo may be private or missing or the tag may have no release. A repo link finds only the latest full release, so paste a prerelease's own tag link to install it",
  'not-found': 'GitHub no longer has that file. Paste the link again to see what the release holds now',
  'no-zip': 'That release holds no .zip file to install from',
  'digest-mismatch': 'The downloaded zip does not match the checksum GitHub lists for it, so it was not kept. Try again',
  'rate-limited': 'GitHub is limiting requests from this network for now. Try again in an hour or install from a downloaded zip',
  offline: 'GitHub could not be reached. Check the connection and try again',
  'timed-out': 'GitHub took too long to answer. Try again',
  cancelled: 'The download was stopped',
  'bad-answer': 'GitHub answered in a way hetu does not read. Try again later or install from a downloaded zip',
  invalid: 'That doesn’t read as a zip or a plugin folder',
  name: 'It holds a file name that could land outside its folder, so nothing was taken',
  duplicate: 'It holds two files under one name, so nothing was taken',
  special: 'It holds a link or another special file, so nothing was taken',
  encrypted: 'It holds an encrypted file, so nothing was taken',
  'too-many': 'It holds more files than one install takes, so nothing was taken',
  'too-big': 'It is bigger than one install takes, so nothing was taken',
  'not-a-folder': 'That isn’t a folder',
  'same-id': 'It holds two plugins with one id, so nothing was taken',
  none: 'No plugin in it. A plugin’s folder holds hetu-plugin.json',
})

// The word in deny a note is drawn under (D-858): REFUSED when a check of hetu's said no to what came, FAILED when hetu
// couldn't get it. null for a note drawn plain
export type Denial = 'REFUSED' | 'FAILED' | null

// The denial of each problem. null for the human's own stop, which is a plain note. A new problem has no word until one
// is picked here
export const installProblemDenials: Readonly<Record<InstallProblem, Denial>> = Object.freeze({
  'not-github': 'REFUSED',
  'off-github': 'REFUSED',
  'no-release': 'REFUSED',
  'not-found': 'FAILED',
  'no-zip': 'REFUSED',
  'digest-mismatch': 'REFUSED',
  'rate-limited': 'FAILED',
  offline: 'FAILED',
  'timed-out': 'FAILED',
  cancelled: null,
  'bad-answer': 'FAILED',
  invalid: 'REFUSED',
  name: 'REFUSED',
  duplicate: 'REFUSED',
  special: 'REFUSED',
  encrypted: 'REFUSED',
  'too-many': 'REFUSED',
  'too-big': 'REFUSED',
  'not-a-folder': 'REFUSED',
  'same-id': 'REFUSED',
  none: 'REFUSED',
})

// What an install says of the plugins it takes, which no signature proves yet
export const UNSIGNED = 'Unsigned: nothing proves who made these plugins. Install only what comes from a source you trust'

// What the found list and the Confirm both say of a plugin older than the version installed, which an install still takes
export const olderThan = (replaced: string) => `older than the version ${replaced} it replaces`

// The source as the core staged it, a link's with the release it took the zip from and whether its bytes matched the
// checksum GitHub lists, which says they arrived as GitHub holds them and never who made them
export function sourceLine(source: StagedSource): string {
  if (source.kind !== 'link') return `From the ${source.kind} ${quotedPath(source.path)}`
  const checked = source.verified ? 'matching the checksum GitHub lists for it' : 'with no checksum from GitHub to check it against'
  return `From ${quoted(source.asset)} in the release ${quoted(source.tag)} of ${quoted(source.link)}, ${checked}`
}
