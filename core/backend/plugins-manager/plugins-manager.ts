import { START_HUNG, type CoreStatus, type HeldRequest, type ListedPlugin, type SecurityList, type Staged, type StagedPlugin } from '../../api/actions.ts'
import type { Change } from '../../api/changes.ts'
import { describeChange } from '../../api/describe.ts'
import { isNewer } from '../../api/plugin-version.ts'
import { grantClause, grantSentence, olderThan, shortcutLines, sourceLine, UNSIGNED } from '../../api/trusted.ts'
import { VERSION } from '../../api/envelope.ts'
import { coreModuleIds, failSafeControls, isSecurityControl } from '../../api/ids.ts'
import { type BindFailure } from '../../api/lifecycle.ts'
import { capabilityKey, type Capability } from '../../api/capabilities.ts'
import { apiMadeFor } from '../../api/manifest.ts'
import type { PluginTable } from '../../api/policy-jobs.ts'
import type { Plugin } from '../boot/header.ts'
import type { Made, StagedRead, Staging, Stagings } from './header.ts'
import type { Served } from '../router/header.ts'
import { clearStartMarker, readFailedOnce, readStartMarkers, writeStartMarker } from './folders.ts'
import { type ConnectAsked } from './connects.ts'
import { viewsOf } from './reads.ts'
import { PluginsChanges } from './changes.ts'
import { type PluginsManagerOptions, type Listing, isModule, isOne } from './base.ts'

export { type Listing, type PluginsManagerOptions, type UpdateOutcome } from './base.ts'

// Whether Mod is Cmd, for the shortcut an approval names
const MAC = process.platform === 'darwin'

// The plugins manager: what may run, where, when and as whom. It checks every plugin's bytes once before they run, places each
// by where its code came from, resolves the requires graph, mints every port and owns every lifecycle state. It starts
// the core modules, hands them each change and switches them as the human does. It runs no plugin code itself and
// decides no grant
export class PluginsManager extends PluginsChanges implements PluginTable {
  constructor(options: PluginsManagerOptions) {
    super(options)
    // Handed to the router through its door, which calls them and never names the plugins manager
    this.link.serve('plugins-manager', this.serve)
    this.link.asks(this.asks)
    this.link.onWayClosed((caller, reason) => this.crashed(caller, reason))
    this.link.onHeard((caller, kind) => this.heard(caller, kind))
  }

  // ---- what else the core asks of the plugins manager

  // The core actions the router's core seam takes, each once the floor let its caller through
  readonly serve: Served = async call => {
    if (call.action === 'core.self') return call.caller
    if (call.action === 'core.status') return this.banner()
    if (call.action === 'core.views') return viewsOf(this.known.values())
    const args = (call.args ?? {}) as Record<string, unknown>
    switch (call.action) {
      case 'security.request':
        return this.request(args.change, call)
      case 'security.confirm':
        await this.confirm(args.requestId as string, { press: call.press ?? null, draw: args.draw as number, ...(args.typed === undefined ? {} : { typed: args.typed as string }) })
        return null
      case 'security.cancel':
        await this.cancel(args.requestId as string)
        return null
      case 'security.list':
        return this.securityList()
      // The router's floor let only the plugin the root of a chain called through, under that call, so the pair is that
      // chain's: the root plugin and the field it set
      case 'core.identityAsk':
        return this.identityAsk(call, args.capabilities as Capability[])
      // The floor let only a plugin's host half on its utility port through, which asks about the pairs its plugin roots
      case 'core.identities':
        if (call.caller.kind !== 'plugin') throw { code: 'not-granted' }
        return this.identitiesOf(call.caller.id, args.fields as string[])
      // From a utility half too. The handle is the core's own and never an argument. Only the plugin that asked collects
      // the answer
      case 'core.consentAsk':
        if (call.caller.kind !== 'plugin') throw { code: 'not-granted' }
        return { handle: this.connects.ask(args as ConnectAsked, call.caller.id) }
      case 'core.consentAnswer':
        if (call.caller.kind !== 'plugin') throw { code: 'not-granted' }
        return { answer: this.connects.answer(args.handle as string, call.caller.id) }
      // Under the calling plugin's id, coalesced by reason with the counts added up. The counts are the plugin's own and
      // a lying one can report too many or too few, so the record says who counted, set here and never from the
      // arguments. A throw in recording is that record lost
      case 'core.refused':
        try {
          if (call.caller.kind === 'plugin') this.recording.coalesced(`${call.caller.id}.refused`, { reason: args.reason as string, countedBy: 'plugin' }, undefined, args.count as number)
        } catch {
          // The refusals the plugin reports go unrecorded, they happened in the plugin and this only counts them
        }
        return null
      case 'core.stop':
      case 'core.restart': {
        const k = this.known.get(args.plugin as string)
        if (k === undefined) throw { code: 'not-found' }
        if (k.place !== 'sandboxed' && k.place !== 'utility') throw { code: 'not-granted' }
        // The human stopped it from the trusted window, so only the trusted window starts it again
        const trusted = call.caller.kind === 'window' && call.caller.role === 'trusted'
        if (call.action === 'core.restart' && k.held?.state === 'stopped' && k.held.reason === 'human' && !trusted) throw { code: 'not-granted' }
        // A utility half is a door. Its restart cuts every call it made for a client in flight and can bring back a door
        // the core ended, so it is the human's in the trusted window alone, as its stop is. The place is the plugins
        // manager's to know, so the rule is here and not in the floor, which sees only that a window asked
        if (call.action === 'core.restart' && k.place === 'utility' && !trusted) throw { code: 'not-granted' }
        if (call.action === 'core.stop') await this.stop(k.id, 'human')
        else await this.restart(k.id, 'human')
        return null
      }
      // The Install button's. The window names a release by the handle main answered and a zip by its place in the list,
      // never by a link or a path
      case 'core.findRelease':
        return this.installs().findRelease(args.link as string)
      case 'core.stage':
        return await this.stagedAnswer(await this.installs().stageRelease(args.release as string, args.zip as number))
      case 'core.unstage':
        this.installs().unstage(args.staged as string)
        return null
      // The calling half alone, which the router has checked is mcp-http-handler's in its utility process
      case 'core.bindFailed': {
        const found = this.runOf(call.caller)
        if (found === null) throw { code: 'not-found' }
        if (found.k.place !== 'utility') throw { code: 'not-granted' }
        this.die(found.k, args.reason as BindFailure)
        return null
      }
    }
    throw { code: 'unavailable' }
  }

  // The startup flow, decided once the start scanned the plugin folder: due while it held no plugin. Every install goes
  // through it and nothing cancels it, so main opens the trusted window on it at start and keeps the window open. It
  // ends once a plugin is installed and stays ended for the run, so a folder emptied later brings it back only at the
  // next start
  private startup = false

  // Whether the startup flow is due, for main and for the trusted window's list
  startupDue(): boolean {
    if (this.startup && this.list().some(row => row.from === 'folder')) this.startup = false
    return this.startup && this.stoppedMode === null
  }

  // What the trusted window draws. Ids, states and fixed reasons only, and each request in the core's own words. The core
  // modules are rows of their own, each with its switch and no items
  protected securityList(): SecurityList {
    const { switches } = this.state
    const modules: ListedPlugin[] = coreModuleIds.map(id => {
      const { state, reason } = this.moduleRow(id)
      return {
        id, from: 'core', place: 'core', state, reason,
        security: isSecurityControl(id), on: !isOne(switches.off, id), items: [], class: null, madeFor: null,
      }
    })
    const listed: ListedPlugin[] = this.list().map(row => {
      const k = this.known.get(row.id)
      const entry = row.from === 'folder' ? k?.entry ?? null : null
      const off = new Set((entry?.off ?? []).map(capabilityKey))
      const asking = new Set((entry?.firstUse ?? []).map(capabilityKey))
      return {
        // The security controls are core modules alone, so neither the door nor a plugin is one
        id: row.id, from: row.from, place: row.place, state: row.state, reason: row.reason, security: false,
        on: row.from === 'door' ? !isOne(switches.off, row.id) : entry?.enabled ?? false,
        items: (entry?.granted ?? []).map(capability => ({
          capability, off: off.has(capabilityKey(capability)), firstUse: asking.has(capabilityKey(capability)),
        })),
        class: entry?.class ?? null,
        madeFor: row.reason === 'api' && k?.read.manifest != null ? apiMadeFor(k.read.manifest.api) : null,
      }
    })
    const plugins = [...modules, ...listed].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.from < b.from ? -1 : 1))
    const requests: HeldRequest[] = this.requests.changes().map(({ id, change }) => {
      const { text, notes } = describeChange(change)
      return {
        id, kind: change.kind, plugin: 'plugin' in change ? change.plugin : null, text, notes: [...notes, ...this.what(change)],
        type: this.requests.typed(change),
        root: change.kind === 'identity.ask' ? change.root : change.kind === 'consent.ask' ? change.plugin : null,
        field: change.kind === 'identity.ask' || change.kind === 'consent.ask' ? change.field : null,
      }
    })
    return {
      plugins,
      switches: {
        devMode: [...switches.devMode], execAnyCommand: [...switches.execAnyCommand], skipVerification: switches.skipVerification,
        allowUnsigned: [...switches.allowUnsigned], confirmOff: switches.confirmOff,
      },
      limits: {
        all: { ...switches.limits.all },
        plugins: Object.fromEntries(Object.entries(switches.limits.plugins).map(([id, set]) => [id, { ...set }])),
      },
      luoshu: this.state.luoshu?.folder ?? null,
      requests,
      identities: this.listedIdentities(),
      stopped: this.stoppedMode,
      scanned: this.scanned,
      startupDue: this.startupDue(),
    }
  }

  // What an approval or an update would load, from the one read it was found or staged with: the version and every
  // grant an approval takes from the manifest, the versions an update goes from and to. A change to what one plugin
  // holds adds the classes it moves, from the state the change asks for, with the Confirm on screen
  protected what(change: Change): string[] {
    if (change.kind === 'plugin.approve') {
      const k = this.known.get(change.plugin)
      const manifest = k?.read.manifest
      if (k === undefined || manifest === undefined || manifest === null) return []
      const asks = manifest.capabilities ?? []
      return [
        `Version ${manifest.version}`, ...(asks.length === 0 ? ['It asks for nothing'] : asks.map(granted => `It asks to ${grantClause(granted)}`)),
        ...shortcutLines(manifest.views, MAC), ...this.classes('approve', change.plugin, this.approval(k), true).lines,
      ]
    }
    if (change.kind === 'plugin.install') {
      const staging = this.heldStaging(change.staged)
      if (staging === null) return []
      const asks = this.installAsks(change, staging)
      return [sourceLine(staging.source), UNSIGNED, ...change.plugins.flatMap(({ id }) => this.installWords(id, staging, asks))]
    }
    if (change.kind === 'plugin.update') {
      const read = this.staged.get(change.plugin)?.read
      const to = read?.manifest?.version
      const entry = this.known.get(change.plugin)?.entry
      if (read === undefined || to === undefined || entry === undefined || entry === null) return []
      const after: Plugin = { ...entry, version: to, contentHash: read.hash! }
      // An update keeps the grants held but its shortcut is the new manifest's, so it is said here too
      return [`From ${entry.version} to ${to}`, ...shortcutLines(read.manifest?.views, MAC), ...this.classes('update', change.plugin, after, true).lines]
    }
    if (change.kind === 'grant.widen') {
      const entry = this.known.get(change.plugin)?.entry
      if (entry === undefined || entry === null) return []
      const after: Plugin = { ...entry, granted: [...entry.granted, change.capability] }
      return [...this.classes('widen', change.plugin, after, true).lines]
    }
    if (change.kind === 'plugin.remove' || change.kind === 'plugin.reset') {
      const k = this.known.get(change.plugin)
      return k?.from === 'folder' && k.entry !== null ? [...this.classes(change.kind === 'plugin.remove' ? 'remove' : 'reset', change.plugin, null, true).lines] : []
    }
    return []
  }

  // One plugin an install takes: its name as its author wrote it in quotes with its id and version and the version it
  // replaces, said plainly when it is older than that one, then each grant as a plain sentence and the grant risk
  // classifier's lines, each under the plugin's id so no line reads as another plugin's. Classed as the install stores
  // it, so links between the plugins it takes show on the one Confirm
  protected installWords(id: string, staging: Staging, asks: ReadonlyMap<string, readonly Capability[]>): string[] {
    const staged = staging.plugins.find(plugin => plugin.id === id)
    const manifest = staged?.manifest
    if (staged === undefined || manifest === undefined || manifest === null) return []
    const own = manifest.capabilities ?? []
    const before = this.installedEntry(id)
    const { lines } = this.installClassed(id, manifest, staged.digest, asks, true)
    const replaces = before === undefined ? [] : [isNewer(before.version, manifest.version) ? olderThan(before.version) : `replacing version ${before.version}`]
    return [
      [`${JSON.stringify(manifest.name)} (${id})`, `version ${manifest.version}`, ...replaces].join(', '),
      ...[...(own.length === 0 ? ['It asks for nothing'] : own.map(grantSentence)), ...shortcutLines(manifest.views, MAC), ...lines].map(line => `${id}: ${line}`),
    ]
  }

  // A staging as the window is shown it: each plugin found with what it asks for, the version it replaces and its class
  // with the grant risk classifier's lines on why, classed as the Confirm classes it with every plugin that can install
  // counted as ticked, as each starts ticked. A plugin whose folder is in the plugin folder with no entry can't install.
  // A staging dropped on the way, as the oldest when too many are held, answers not-found. A staging the window is never
  // answered is dropped
  async stagedAnswer(made: Made): Promise<Staged> {
    if ('problem' in made) return made
    try {
      this.installs()
      const staging = this.heldStaging(made.handle)
      if (staging === null) throw { code: 'not-found' }
      const read: StagedRead[] = []
      for (const plugin of staging.plugins) read.push(plugin.problem === null && await this.unapproved(plugin.id) ? { ...plugin, problem: 'unapproved' } : plugin)
      const asks = new Map(read.flatMap(plugin => (plugin.problem === null && plugin.manifest !== null ? [[plugin.id, plugin.manifest.capabilities ?? []] as const] : [])))
      return { staged: made.handle, source: staging.source, plugins: read.map(plugin => this.stagedRow(plugin, asks)) }
    } catch (err) {
      this.dropStaging(made.handle)
      throw err
    }
  }

  // Throws unavailable while nothing may be staged, so main opens no dialog for a pick it couldn't answer
  canStage(): void {
    this.installs()
  }

  // What main asks before it does a window's action itself: the refusals of a click on a notice
  beforeWindowAction(action: string, args: unknown): void {
    if (action === 'app.openSecurity') this.noticeOpens((args as { requestId?: string } | undefined)?.requestId)
  }

  // A manifest naming a type a later major removed was read without it, so its list goes out empty rather than as
  // what it asked for
  protected stagedRow({ id, digest, manifest, problem, removedTypes }: StagedRead, asks: ReadonlyMap<string, readonly Capability[]>): StagedPlugin {
    const classed = problem === null && manifest !== null ? this.installClassed(id, manifest, digest, asks, true) : null
    return {
      id, name: manifest?.name ?? null, version: manifest?.version ?? null,
      capabilities: removedTypes.length > 0 ? [] : [...(manifest?.capabilities ?? [])],
      shortcut: shortcutLines(manifest?.views, MAC)[0] ?? null,
      class: classed?.own?.entry?.class ?? null, lines: [...(classed?.lines ?? [])], replaces: this.installedEntry(id)?.version ?? null,
      digest, problem, madeFor: problem === 'api' && manifest !== null ? apiMadeFor(manifest.api) : null, removedTypes: [...removedTypes],
    }
  }

  // The stagings, unavailable where none are wired and until every plugin may start and the plugin folder was scanned, so
  // the stopped mode installs nothing and no install lands before the scan knows the folder
  protected installs(): Stagings {
    if (this.stagings === null || this.phase !== 'all' || !this.scanned) throw { code: 'unavailable' }
    return this.stagings
  }

  // What a window's banner shows, from the plugins manager's own states and the state it runs with
  protected banner(): CoreStatus {
    const down = new Set(['crashed', 'failed', 'unresponsive'])
    const { switches } = this.state
    const policyJobs = this.policyJobs()
    return {
      policyJobs,
      crashed: [
        ...coreModuleIds.filter(id => this.modules.state(id) === 'failed'), ...this.list().filter(row => down.has(row.state)).map(row => row.id),
      ],
      devMode: [...switches.devMode],
      allowUnsigned: switches.allowUnsigned.length,
      skipVerification: switches.skipVerification,
      modulesOff: coreModuleIds.filter(id => !Object.hasOwn(policyJobs, id) && this.modules.state(id) === 'off'),
      logWrites: this.logWrites(),
      luoshuPicked: this.state.luoshu !== null,
      pending: this.pending(),
      stopped: this.stoppedMode,
      suspect: [...this.suspect],
    }
  }

  list(): Listing[] {
    const rows: Listing[] = [...this.known.values()].map(k => ({
      id: k.id, from: k.from === 'core' ? 'door' : 'folder', place: k.place, state: k.state, reason: k.reason, incarnation: k.live?.n ?? k.incarnations,
    }))
    for (const [id, reason] of this.strays) rows.push({ id, from: 'folder', place: 'sandboxed', state: 'refused', reason, incarnation: 0 })
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.from < b.from ? -1 : 1))
  }

  // ---- boot

  // up once the core modules started and the fail-safe checks passed, before the door and the plugin folder's plugins
  // start. ended once the start ended before that: in the stopped mode, in a shutdown or on a throw. main shows the
  // editor on up alone, so a plugin that never says ready holds only itself
  private readonly coreStarted = Promise.withResolvers<'up' | 'ended'>()

  pastCore(): Promise<'up' | 'ended'> {
    return this.coreStarted.promise
  }

  // In boot's order: the door's code read, the core modules started, the door started, every plugin-folder entry
  // classed again, the plugin folder scanned and its plugins started in graph order. core.ready closes it with every
  // policy job's state, unless a shutdown began on the way
  async start(): Promise<void> {
    try {
      await this.starting()
    } finally {
      this.coreStarted.resolve('ended')
    }
  }

  private async starting(): Promise<void> {
    await this.readDoor()
    this.failedBefore = await readFailedOnce(this.dataDir)
    // The controls that judge yes or no go first and alone. Only core modules hold a guard, so any other expected guard
    // the human hasn't switched off reads absent and stops hetu in the fail-safe before any module begins. Off is no step,
    // read from policyJob as the router reads it
    const controls = failSafeControls(action => this.guardsFor(action))
    // A start marker the run before left names the control whose start hung main, which goes to the fail-safe. One of a
    // control the human switched off is left from a clear that failed, holds nothing back and is cleared
    const markers = await readStartMarkers(this.dataDir, controls)
    const off = markers.filter(id => isOne(this.state.switches.off, id))
    // A marker that stays holds nothing back while its control is off and the next start clears it again
    for (const id of off) await this.marking(clearStartMarker(this.dataDir, id)).catch(() => {})
    const hung = markers.find(id => !off.includes(id))
    if (hung !== undefined) return this.enterStopped({ control: hung, why: 'start-failed', reason: START_HUNG, again: false })
    const guard = controls.find(id => !isModule(id) && this.policyJob(id) !== 'on' && this.policyJob(id) !== 'off')
    if (guard !== undefined) return this.enterStopped({ control: guard, why: 'start-failed', reason: this.policyJob(guard), again: false })
    await this.modules.start(this.state.switches.off, {
      grants: () => this.grantsSnapshot(),
      exec: () => this.execView(),
      folder: () => this.state.luoshu?.folder ?? null,
      readyMs: id => this.limitOf(id, 'readyMs'),
      fault: (id, step) => this.note('fault', { plugin: id, step }),
      changed: (id, change, reason) => this.note('module.state', { module: id, state: change, reason }),
      heartbeat: {
        ping: plugin => this.link.send(plugin.caller, { v: VERSION, kind: 'ping' }),
        unresponsive: plugin => this.missed(plugin, true),
        kill: plugin => this.missed(plugin, false),
        limit: (plugin, name) => this.limitOf(plugin, name),
      },
      starting: id => this.marking(writeStartMarker(this.dataDir, id)),
      started: id => this.marking(clearStartMarker(this.dataDir, id)),
    })
    // A control that judges yes or no and failed at start stops hetu in the stopped mode before any other module began
    // or any plugin runs, where the human quits, tries again or starts with it switched off. No restart marker is
    // written, so it never starts again on its own
    const failed = controls.filter(isModule).find(id => this.modules.state(id) === 'failed')
    if (failed !== undefined) return this.enterStopped({ control: failed, why: 'start-failed', reason: this.modules.reason(failed), again: false })
    this.coreStarted.resolve('up')
    this.phase = 'all'
    this.replan()
    await this.settled()
    // In the changes' turn, so no change writes an entry under the pass
    await this.serial(() => this.classAll('start'))
    this.classedAtStart = true
    await this.scan()
    this.scanned = true
    this.startup = !this.list().some(row => row.from === 'folder')
    this.replan()
    await this.settled()
    if (!this.closing) this.note('core.ready', { ...this.policyJobs() })
  }
}

// Main's check before a window's action when it may hold no plugins manager: a click on a notice and a relaunch fail closed
// with unavailable then, as the picks do, never pass unchecked
export function beforeWindowAction(manager: PluginsManager | null, action: string, args: unknown): void {
  if (manager === null) {
    if (action === 'app.openSecurity' || action === 'app.relaunch') throw { code: 'unavailable' }
    return
  }
  manager.beforeWindowAction(action, args)
}
