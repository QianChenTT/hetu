// The window shell's logic, kept apart from the DOM so it runs in tests. The page hands it the window's link to the core
// and a function that draws the banner's lines as text
import type { CoreStatus, PendingRequest } from '../../api/actions.ts'
import type { ChangeKind } from '../../api/changes.ts'
import { FIRST_IN_LINE_MS } from '../../api/trusted.ts'
import type { CoreLink } from './link.ts'

// What the banner calls a core module switched off, by its id where the id isn't a plain word
const moduleLabels: ReadonlyMap<string, string> = new Map([['luoshu', 'notes access']])

// A line of the banner. hide is there on a line the human can hide: its control's name and the count it was drawn for
export type BannerLine = { text: string, hide: { name: string, count: number } | null }

// What the banner says: the state files that failed their check, each policy job not on, the plugins down, each switch that
// weakens a check, each core module switched off and a notes folder not picked. Nothing while all is well.
// Only the unsigned builds line can be hidden. It is left out while hiddenCount is its count
export function bannerLines(status: CoreStatus, hiddenCount: number | null = null): BannerLine[] {
  const lines: BannerLine[] = []
  const say = (text: string) => lines.push({ text, hide: null })
  if (status.suspect.length > 0) say(`state files that failed their check at start: ${status.suspect.join(', ')}`)
  for (const [policyJob, state] of Object.entries(status.policyJobs)) if (state !== 'on') say(`${policyJob}: ${state}`)
  if (status.crashed.length > 0) say(`${status.crashed.length === 1 ? 'A plugin' : 'Plugins'} stopped: ${status.crashed.map(id => JSON.stringify(id)).join(', ')}`)
  if (status.devMode.length > 0) say(`dev mode: ${status.devMode.join(', ')}`)
  // TODO: move it to notification tab in the future
  const count = status.allowUnsigned
  if (count > 0 && count !== hiddenCount) {
    const text = `${count} plugin build${count === 1 ? '' : 's'} trusted with no signature`
    lines.push({ text, hide: { name: `Hide: ${text}`, count } })
  }
  if (status.skipVerification) say('verification skipped')
  for (const id of status.modulesOff) say(`${moduleLabels.get(id) ?? id} off`)
  if (!status.logWrites) say("the log can't write")
  if (!status.luoshuPicked) say('no notes folder is picked yet')
  return lines
}

// A request waiting for the human, as the banner area shows it: a notice the human clicks to open the trusted window
export type Notice = { id: string, text: string }

// What a notice says for each kind of change, the plugin's id already in quotes where one is named. A change that names
// no plugin has its own words, so no kind's id ever shows. The trusted window says what exactly changes once opened
const noticeWords: Readonly<Record<ChangeKind, (id: string | null) => string>> = {
  'plugin.approve': id => (id === null ? 'A new plugin is waiting' : `New plugin found: ${id}`),
  'plugin.update': id => (id === null ? 'A plugin update is waiting' : `An update for ${id} is waiting`),
  'plugin.install': () => 'Plugins to install are waiting for you to confirm',
  'plugin.on': id => (id === null ? 'Switching a plugin on is waiting for you' : `Switching on ${id} is waiting for you`),
  'plugin.off': id => (id === null ? 'Switching a plugin off is waiting for you' : `Switching off ${id} is waiting for you`),
  'plugin.remove': id => (id === null ? 'Removing a plugin is waiting for you' : `Removing ${id} is waiting for you`),
  'plugin.clearStorage': id => (id === null ? 'Clearing a plugin\'s storage is waiting for you' : `Clearing the storage of ${id} is waiting for you`),
  'plugin.reset': id => (id === null ? 'Resetting a plugin is waiting for you' : `Resetting ${id} is waiting for you`),
  'grant.widen': id => (id === null ? 'A wider grant for a plugin is waiting for you' : `A wider grant for ${id} is waiting for you`),
  'grant.narrow': id => (id === null ? 'A narrower grant for a plugin is waiting for you' : `A narrower grant for ${id} is waiting for you`),
  'item.on': id => (id === null ? 'A plugin asks to use something for the first time' : `The plugin ${id} asks to use something for the first time`),
  'item.off': id => (id === null ? 'Stopping a plugin from using something is waiting for you' : `Stopping ${id} from using something is waiting for you`),
  'luoshu.pick': () => 'A notes folder is waiting for you to confirm',
  devMode: id => (id === null ? 'A dev mode change is waiting for you' : `A dev mode change for ${id} is waiting for you`),
  'exec.anyCommand': id => (id === null ? 'A change to the commands exec runs is waiting for you' : `A change to the commands exec runs for ${id} is waiting for you`),
  skipVerification: () => 'Skipping the hash checks at every start is waiting for you',
  confirmOff: () => 'Applying changes made in the trusted window without a Confirm is waiting for you',
  allowUnsigned: () => 'Trusting an unsigned build is waiting for you',
  'limit.set': id => (id === null ? 'A limit change is waiting for you' : `A limit change for ${id} is waiting for you`),
  'identity.revoke': () => 'Revoking a client is waiting for you',
  'class.raised': id => (id === null ? 'A plugin moved up a class with no Confirm' : `The plugin ${id} moved up a class with no Confirm`),
  'identity.ask': id => (id === null ? 'A client asks a plugin for access' : `A client asks for access through ${id}`),
  'consent.ask': id => (id === null ? 'A client asks to connect' : `A client asks to connect through ${id}`),
}

// What a notice says: the plugin whose call raised it, or the change, in words. Never text a plugin wrote. The id goes in
// quotes, since a plugin can pick one that reads as a sentence
export function noticeText(request: PendingRequest): string {
  return noticeWords[request.kind](request.plugin === null ? null : JSON.stringify(request.plugin))
}

// Subscribes to core.status and core.quitting, reads the status and draws the banner with a notice per request waiting,
// then reads it again each time the core says so. The link acks each event, so the window's credits never run out. A
// notice opens the trusted window only once it has been on screen for FIRST_IN_LINE_MS, so a click a plugin timed to
// land as it appears opens nothing. The notes keep their drafts on core.quitting
export class Shell {
  private readonly link: CoreLink
  private readonly draw: (lines: BannerLine[], notices: Notice[]) => void
  private readonly clock: () => number
  // When each notice drawn first appeared
  private readonly shownAt = new Map<string, number>()
  // The status on the banner
  private status: CoreStatus | null = null
  // The count the human hid the unsigned builds line at, kept in the page alone until the count changes
  private hiddenCount: number | null = null

  constructor(link: CoreLink, draw: (lines: BannerLine[], notices: Notice[]) => void, clock: () => number = () => performance.now()) {
    this.link = link
    this.draw = draw
    this.clock = clock
  }

  start(): void {
    this.link.on('core.status', () => this.refresh())
    void this.link.subscribe(['core.status', 'core.quitting'])
    this.refresh()
  }

  // Opens the trusted window at a notice's request, or at the plugin list from the shell's own button
  open(requestId?: string): void {
    if (requestId === undefined) return void this.link.call('app.openSecurity')
    const shown = this.shownAt.get(requestId)
    if (shown === undefined || this.clock() - shown < FIRST_IN_LINE_MS) return
    void this.link.call('app.openSecurity', { requestId })
  }

  // Hides the unsigned builds line, for a press on a control drawn with the count still on the banner
  hideUnsigned(count: number): void {
    if (this.status === null || this.status.allowUnsigned !== count) return
    this.hiddenCount = count
    this.drawStatus(this.status)
  }

  private drawStatus(status: CoreStatus): void {
    this.draw(bannerLines(status, this.hiddenCount), status.pending.map(request => ({ id: request.id, text: noticeText(request) })))
  }

  private refresh(): void {
    void this.link.call('core.status').then(reply => {
      if (!reply.ok) return
      const status = reply.result as CoreStatus
      const now = this.clock()
      const ids = new Set(status.pending.map(request => request.id))
      for (const id of this.shownAt.keys()) if (!ids.has(id)) this.shownAt.delete(id)
      for (const id of ids) if (!this.shownAt.has(id)) this.shownAt.set(id, now)
      if (status.allowUnsigned !== this.hiddenCount) this.hiddenCount = null
      this.status = status
      this.drawStatus(status)
    })
  }
}
