import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { roleActions, type PendingRequest } from '../../api/actions.ts'
import { change as changeSchema, identityAsk, type Change } from '../../api/changes.ts'
import { grantKeyOf, type Caller } from '../../api/envelope.ts'
import { isNewer } from '../../api/plugin-version.ts'
import { frozen } from '../../api/plain.ts'
import { capabilityKey, type Capability } from '../../api/capabilities.ts'
import type { FolderManifest } from '../../api/manifest.ts'
import type { ExecGrant, ExecView, GrantedItem, GrantsSnapshot } from '../../api/policy-jobs.ts'
import type { Plugin, StateStore } from '../boot/header.ts'
import { clear, clearFailedOnce, clearStartMarker, folders, stage, swapIn } from './folders.ts'
import { plan, type Node } from './graph.ts'
import { MAX_PENDING, Requests, type RequestAnswer } from './requests.ts'
import type { Staging } from './header.ts'
import { folderModules } from '../modules/header.ts'
import { readPlugin, type Read } from './verify.ts'
import { PluginsInventory } from './inventory.ts'
import type { Classed } from './classes.ts'
import { type UpdateOutcome, type Known, isOne, isModule, refused, placeOf, toggled } from './base.ts'
import { bare } from '../lib/bare.ts'

// The changes: the queue of held requests, applying a change the human confirmed or that narrows and the staged
// updates, each written through the state store
export abstract class PluginsChanges extends PluginsInventory {
  // ---- the state

  // Whether a change the trusted window asks for can apply with no Confirm: confirmOff on, or the security view off
  appliesUnasked(): boolean {
    return this.state.switches.confirmOff || this.modules.securityView() === null
  }

  // A security request from a window, which the security view decides. The router has checked the caller is a window.
  // A revoke naming one session's field is taken as the revoke of its client, so its record names what it revokes
  // An install is checked against its staging first, so no Confirm is drawn for what wouldn't install
  request(input: unknown, from: Caller): Promise<RequestAnswer> {
    const parsed = changeSchema.safeParse(input)
    if (!parsed.success) return Promise.reject({ code: 'invalid' })
    // A widen to a role another plugin holds could never apply, so no Confirm asks for it
    if (parsed.data.kind === 'grant.widen' && this.roleTaken(parsed.data.plugin, [parsed.data.capability])) {
      return Promise.reject({ code: 'invalid', reason: 'role-taken' })
    }
    const change = parsed.data.kind === 'identity.revoke' ? { ...parsed.data, field: grantKeyOf(parsed.data.field) } : parsed.data
    if (this.stoppedRefuses(change)) return Promise.reject({ code: 'not-granted' })
    if (change.kind === 'plugin.install') return this.installRequest(change, from)
    return this.requests.request(change, from)
  }

  protected async installRequest(change: Extract<Change, { kind: 'plugin.install' }>, from: Caller): Promise<RequestAnswer> {
    this.stagingOf(change)
    // Counted before the look at the disk, so an install asked before a pick that finishes meanwhile goes stale at its
    // Confirm
    const picks = this.picks
    await this.noUnapproved(change)
    return this.requests.request(change, from, picks)
  }

  // A folder at plugins/<id> with no entry is a plugin the human never approved, found at start or put there since. An
  // install would swap it out unseen, so it is refused invalid with unapproved until the human removes it
  protected async noUnapproved(change: Extract<Change, { kind: 'plugin.install' }>): Promise<void> {
    for (const { id } of change.plugins) if (await this.unapproved(id)) throw { code: 'invalid', reason: 'unapproved' }
  }

  // Whether plugins/<id> holds a folder with no entry, known or put there since the start
  protected async unapproved(id: string): Promise<boolean> {
    if (this.state.plugins[id] !== undefined) return false
    return this.known.has(id) || await lstat(folders.plugins(this.dataDir, id)).then(() => true, () => false)
  }

  // The staging a plugin.install names with each plugin ticked in it under the digest the human was shown and nothing
  // that keeps it out, checked when it is asked for and again as it applies: not-found for a staging the core doesn't
  // hold, stale for a plugin it doesn't hold or holds under another digest, invalid for one that can't be installed and
  // invalid with role-taken for a role another plugin holds or two plugins ticked would hold, which could never serve
  protected stagingOf(change: Extract<Change, { kind: 'plugin.install' }>): Staging {
    const staging = this.heldStaging(change.staged)
    if (staging === null) throw { code: 'not-found' }
    const roles = new Set<string>()
    for (const { id, digest } of change.plugins) {
      const staged = staging.plugins.find(plugin => plugin.id === id)
      if (staged === undefined || staged.digest !== digest) throw { code: 'stale' }
      if (staged.problem !== null || staged.manifest === null) throw { code: 'invalid' }
      const asks = staged.manifest.capabilities ?? []
      const held = Object.values(roleActions).map(spec => spec.capability).filter(type => asks.some(item => item.type === type))
      if (this.roleTaken(id, asks) || held.some(type => roles.has(type))) throw { code: 'invalid', reason: 'role-taken' }
      for (const type of held) roles.add(type)
    }
    return staging
  }

  // What a plugin.install reads: the switches, the notes folder and the entry of each plugin it installs, the staging's
  // plugins as the core holds them and the class each ticked plugin would be stored with. An entry written, the staging
  // dropped or holding another manifest, or anything else that moves a class between the request and the Confirm stales
  // it, so the class stored is the one the Confirm showed
  protected async installPrint(change: Extract<Change, { kind: 'plugin.install' }>): Promise<string> {
    const files = await Promise.all([null, ...change.plugins.map(plugin => plugin.id)].map(id => this.store.fingerprint(id)))
    const staging = this.heldStaging(change.staged)
    if (staging === null) return [change.kind, ...files, 'gone'].join('\n')
    const asks = this.installAsks(change, staging)
    const classes = change.plugins.map(({ id }) => {
      const staged = staging.plugins.find(plugin => plugin.id === id)
      if (staged?.manifest === undefined || staged.manifest === null) return null
      const classed = this.installClassed(id, staged.manifest, staged.digest, asks, true)
      const entry = classed.own?.entry
      return [entry?.class, entry?.firstUse, entry?.unclassed, classed.lines]
    })
    const staged = JSON.stringify(staging.plugins.map(plugin => [plugin.id, plugin.digest, plugin.problem]))
    return [change.kind, ...files, staged, JSON.stringify(classes)].join('\n')
  }

  // What each plugin ticked asks for, by id, from its staged manifest
  protected installAsks(change: Extract<Change, { kind: 'plugin.install' }>, staging: Staging): Map<string, readonly Capability[]> {
    return new Map(change.plugins.flatMap(({ id }) => {
      const manifest = staging.plugins.find(plugin => plugin.id === id)?.manifest
      return manifest === undefined || manifest === null ? [] : [[id, manifest.capabilities ?? []] as const]
    }))
  }

  // The entry a plugin-folder plugin holds, undefined for none
  protected installedEntry(id: string): Plugin | undefined {
    return this.known.get(id)?.from === 'folder' ? this.state.plugins[id] : undefined
  }

  // A plugin an install takes, classed as the approval or the update it is from its staged manifest, with the other
  // plugins the install takes counted as installed with what each asks for (asks holds every plugin taken). The
  // Confirm's words, the request's fingerprint and the entry the install stores all come from here, so the class stored
  // is the class shown
  protected installClassed(id: string, manifest: FolderManifest, hash: string, asks: ReadonlyMap<string, readonly Capability[]>, confirm: boolean): Classed {
    const before = this.installedEntry(id)
    const after: Plugin = { version: manifest.version, contentHash: hash, signer: null, granted: [...(manifest.capabilities ?? [])], class: null, enabled: true }
    const others = new Map([...asks].filter(([other]) => other !== id))
    return this.classes(before === undefined ? 'approve' : 'update', id, after, confirm, { staged: others })
  }

  // The trusted window's Confirm of a held request, with what the human typed where the change asks for it
  confirm(...args: Parameters<Requests['confirm']>): Promise<void> {
    const held = this.requests.changes().find(one => one.id === args[0])
    if (held !== undefined && this.stoppedRefuses(held.change)) return Promise.reject({ code: 'not-granted' })
    return this.requests.confirm(...args)
  }

  // Whether the stopped mode refuses a change though a window may ask for it, so the core holds what the stopped page
  // offers and the page is not the only holder. With the log failed only the log's switch-off is offered. A control
  // that failed at start is switched off by the page's choice as any change is asked for, so that mode refuses nothing
  // here
  protected stoppedRefuses(change: Change): boolean {
    const mode = this.stoppedMode
    if (mode === null || mode.why === 'start-failed') return false
    return !(mode.why === 'failed' && mode.control === 'log' && change.kind === 'plugin.off' && change.plugin === 'recording')
  }

  cancel(id: string): Promise<void> {
    return this.requests.cancel(id)
  }

  pending(): PendingRequest[] {
    return this.requests.pending()
  }

  // Main's check before a click on a notice opens the trusted window, which throws the refusal. It holds whatever the
  // click names, so a click naming no request is held to the first in line's wait while one is held
  noticeOpens(id: string | undefined): void {
    this.requests.opens(id)
  }

  // Applies a change exactly as stored through the one StateStore. A write that fails applies nothing. Each applied
  // change raises the grants snapshot by one. Requests reach it through the Confirm, tests and the plugins manager's own reconcile
  // directly. An ask for a pair's items, which only the core raises, applies as its Confirm would
  apply(input: Change): Promise<void> {
    return this.leaving.ahead(input, () => Promise.resolve(), () => this.serial(async () => {
      const change = input.kind === 'identity.ask' ? identityAsk.parse(input) : changeSchema.parse(input)
      await this.applyNow(change, true)
    }))
  }

  // confirm is whether the human clicked the change's Confirm, false for one Confirm-off or its narrowing applied at once
  protected async applyNow(change: Change, confirm: boolean): Promise<void | 'unchanged'> {
    // From the early editor, a plugin change before the scan ended would be replaced by the scan's record of the plugin
    // Here and not in apply, so a request the human Confirms waits as well. The stopped mode never scans and keeps every change
    if (change.kind.startsWith('plugin.') && this.phase === 'all' && !this.scanned) throw { code: 'unavailable' }
    // The human chose in the stopped mode, so the next failure restarts hetu again
    // A marker that can't be cleared stops the next failure in the stopped mode as this one did
    if (this.phase === 'stopped') await clearFailedOnce(this.dataDir).catch(() => {})
    switch (change.kind) {
      case 'plugin.on':
      case 'plugin.off':
        await this.switchPlugin(change.plugin, change.kind === 'plugin.on')
        // Started with it switched off, the control's start marker holds nothing back any more
        // One that can't be cleared holds nothing back while the control is off
        if (change.kind === 'plugin.off' && this.phase === 'stopped') await this.marking(clearStartMarker(this.dataDir, change.plugin)).catch(() => {})
        return
      case 'plugin.approve':
        return this.approve(change.plugin, confirm)
      case 'plugin.remove':
        return this.remove(change.plugin, confirm)
      case 'plugin.update':
        return this.applyStaged(change.plugin, confirm)
      // The install lands the plugins from the bytes the human was shown, checked once more here
      case 'plugin.install':
        return this.install(change, confirm)
      case 'devMode':
        return this.writeSwitches({ ...this.state.switches, devMode: toggled(this.state.switches.devMode, change.plugin, change.on) })
      case 'exec.anyCommand':
        return this.writeSwitches({
          ...this.state.switches, execAnyCommand: toggled(this.state.switches.execAnyCommand, change.plugin, change.on),
        })
      case 'skipVerification':
        return this.writeSwitches({ ...this.state.switches, skipVerification: change.on })
      case 'confirmOff':
        return this.writeSwitches({ ...this.state.switches, confirmOff: change.on })
      case 'allowUnsigned':
        return this.writeSwitches({ ...this.state.switches, allowUnsigned: toggled(this.state.switches.allowUnsigned, change.hash, change.on) })
      case 'limit.set': {
        const { limits } = this.state.switches
        const all = bare({ ...limits.all })
        const plugins = bare({ ...limits.plugins })
        if (change.plugin === null) all[change.constant] = change.value
        else plugins[change.plugin] = bare({ ...plugins[change.plugin], [change.constant]: change.value })
        await this.writeSwitches({ ...this.state.switches, limits: { all, plugins } })
        // A raise as well as a lowering, so a half paces itself to what the router now counts it against
        for (const id of change.plugin === null ? [...this.known.keys()] : [change.plugin]) this.limited(id)
        return
      }
      case 'luoshu.pick':
        return this.pick(change.folder)
      case 'item.on':
      case 'item.off':
        return this.switchItem(change.plugin, change.capability, change.kind === 'item.on')
      case 'grant.widen':
      case 'grant.narrow':
        return this.grant(change.plugin, change.capability, change.kind === 'grant.widen', confirm)
      case 'plugin.clearStorage':
        return this.clearStorage(change.plugin)
      case 'plugin.reset':
        return this.reset(change.plugin, confirm)
      // Answered: the class and its asks were stored when the notice was raised
      case 'class.raised':
        return this.answered(change.plugin)
      case 'identity.ask':
        return this.identityGrant(change)
      case 'identity.revoke':
        return this.identityRevoke(change)
      // Hands the plugin that asked its yes and changes no state
      case 'consent.ask':
        return this.connects.confirmed(change)
    }
  }

  // An editor window closed its notes for a pick. invalid for one its load was never told of
  protected notesClosed(from: Caller, pick: number): null {
    if (!this.link.notesClosed(from, pick)) throw { code: 'invalid' }
    return null
  }

  // The id of the notes folder picked now, for the editor window alone, which the floor holds it to. With no key to be
  // kept there is none. The router hears that the window was answered, whatever the id, so it is never locked out for
  // want of one
  protected async folderId(from: Caller): Promise<{ id: string | null }> {
    const { picks } = this
    const folder = this.state.luoshu?.folder
    const id = folder === undefined ? null : await this.folderIds.of(folder).catch(() => {
      this.note('fault', { plugin: 'plugins-manager', step: 'folderId' })
      return null
    })
    if (picks !== this.picks) throw { code: 'stale' }
    this.link.folderIdAnswered(from)
    return { id }
  }

  // Another notes folder, or the one already picked handed over again. Once its write landed, in one step with no await
  // between:
  // 1. for another folder, what was begun under the one before ends, while the modules still hold that one. A request
  //    still held goes stale at its Confirm, one raised while the write was under way too
  // 2. the lock, the luoshu and history take the folder. One that is off takes it once switched on
  // 3. the luoshu's subscribers are told to read again, for another folder, whose notes none of them knows, or when a
  //    module failed or recovered on the folder, since one that asked a failed module got no answer
  // 4. the bump, with which exec takes the folder and what requires a module that failed or recovered moves
  // An editor window has had its time to close its notes by then. A quit that began since drops the pick
  protected async pick(folder: string): Promise<void> {
    this.leaving.refuseOnceQuitting()
    const before = this.state.luoshu?.folder
    const another = folder !== before
    // Begun before the write, so a drive that answers has by the time exec takes the folder
    const looks = [before, folder].filter(one => one !== undefined).map(one => this.lookAtFolder(one))
    await this.store.writeLuoshu({ folder })
    this.runFolders.push(...looks)
    this.state = { ...this.state, luoshu: { folder } }
    if (another) {
      this.picks++
      this.endForFolder()
    }
    const moved = this.modules.picked()
    if (another || moved) this.readAgain()
    this.bump(moved)
  }

  // What the human or a plugin began while the folder before was picked: the open calls first, so none can ask or act
  // after the rest went, then each ask for a pair's items, which the human read with that folder in mind and which no
  // Cancel of theirs ends, so no pause follows, then the items the pairs hold, then the runtime's tokens naming a note.
  // One that fails is a fault and the pick goes on, since it is written. Before them all the router takes the folder from
  // each editor window that hasn't closed its notes
  private endForFolder(): void {
    const ended = (plugin: string, step: () => void) => {
      try {
        step()
      } catch {
        this.note('fault', { plugin, step: 'endForPick' })
      }
    }
    ended('router', () => this.leaving.swapped())
    ended('router', () => this.link.endForPick(folderModules))
    ended('plugins-manager', () => this.requests.withdraw(change => change.kind === 'identity.ask'))
    ended('plugins-manager', () => this.pairsLeaveFolder())
    ended('runtime', () => this.endForPick?.())
  }

  // Every subscriber of the luoshu's topics is told to read again, before the bump of the change that needs it, so a
  // gate that comes back with it adds no second telling
  private readAgain(): void {
    try {
      this.link.resyncModule('luoshu')
    } catch {
      // The change is applied, so exec and the gate still take it with the bump
      this.note('fault', { plugin: 'router', step: 'resync' })
    }
  }

  // A capability added to a folder plugin's entry or taken out with its switch. Adding one it holds changes nothing
  protected async grant(id: string, capability: Capability, add: boolean, confirm: boolean): Promise<void> {
    const k = this.known.get(id)
    const entry = k?.from === 'folder' ? k.entry : null
    if (entry === null) throw new Error(`no plugin entry for ${id}`)
    if (add && this.roleTaken(id, [capability])) throw new Error(`another plugin holds ${capability.type}`)
    const key = capabilityKey(capability)
    const has = entry.granted.some(granted => capabilityKey(granted) === key)
    if (add && has) return
    const granted = add ? [...entry.granted, capability] : entry.granted.filter(item => capabilityKey(item) !== key)
    const changed: Plugin = { ...entry, granted }
    if (entry.off !== undefined) changed.off = entry.off.filter(item => capabilityKey(item) !== key)
    // Classed whole as any other entry is, since one item's ask rests on every item and every link: a widened read makes
    // the plugin's own network ask. A widen is asked for on a Confirm, a narrow applies at once
    await this.writeClassed(id, this.classes(add ? 'widen' : 'narrow', id, changed, confirm))
    this.bump()
  }

  // Holds a plugin stopped for a change to what it keeps or runs and resolves once the pump has stopped it
  private stopForChange(k: Known): Promise<void> {
    k.held = { kind: 'held', state: 'stopped', reason: 'update' }
    this.replan()
    return this.pumped()
  }

  // A running plugin stops while what it keeps is cleared, then starts again as a new incarnation
  protected async stoppedWhile<T>(k: Known, work: () => Promise<T>): Promise<T> {
    const running = k.live !== null
    if (running) {
      await this.stopForChange(k)
    }
    try {
      return await work()
    } finally {
      if (running && k.held?.reason === 'update') k.held = null
      this.replan()
    }
  }

  protected async clearStorage(id: string): Promise<void> {
    const k = this.known.get(id)
    if (k === undefined) throw new Error(`no plugin ${id}`)
    await this.stoppedWhile(k, () => this.clearSpace('storage', id))
  }

  // Recover's reset: storage and cache cleared. A folder plugin's entry goes, so it waits for approval again with the
  // code it has. A core plugin waits for Restart hetu. A core module has no reset, its switch is the way out
  protected async reset(id: string, confirm: boolean): Promise<void> {
    if (isModule(id)) throw new Error(`${id} is a core module`)
    const k = this.known.get(id)
    if (k === undefined) throw new Error(`no plugin ${id}`)
    await this.stoppedWhile(k, async () => {
      for (const kind of ['storage', 'cache'] as const) await this.clearSpace(kind, id)
      this.pairsGone(id)
      // A limit the human set for the plugin goes too, since one too low makes it fail again at every start
      const { limits } = this.state.switches
      if (Object.hasOwn(limits.plugins, id)) {
        const plugins = bare({ ...limits.plugins })
        delete plugins[id]
        await this.writeSwitches({ ...this.state.switches, limits: { all: limits.all, plugins } })
      }
      if (k.from === 'folder' && k.entry !== null) {
        await this.entryGone(id, this.classes('reset', id, null, confirm))
        this.entryChecks.set(id, 'absent')
        k.entry = null
        this.bump()
      }
    })
    if (k.from === 'core') k.held = { kind: 'held', state: 'stopped', reason: 'restart-hetu' }
    this.replan()
  }

  // One item a folder plugin was granted switched on or off. A core plugin's grants are its manifest, so it has
  // no entry to hold a switch
  protected async switchItem(id: string, capability: Capability, on: boolean): Promise<void> {
    const k = this.known.get(id)
    const entry = k?.from === 'folder' ? k.entry : null
    if (k === undefined || entry === null) throw new Error(`no plugin entry for ${id}`)
    const key = capabilityKey(capability)
    const item = entry.granted.find(granted => capabilityKey(granted) === key)
    if (item === undefined) throw new Error(`${id} wasn't granted that item`)
    const others = (entry.off ?? []).filter(off => capabilityKey(off) !== key)
    const next: Plugin = { ...entry, off: on ? others : [...others, item] }
    // Switching on an item that asks is the human's Confirm of its first use too, which the entry records
    if (on && (entry.firstUse ?? []).some(asked => capabilityKey(asked) === key)) {
      next.firstUse = entry.firstUse!.filter(asked => capabilityKey(asked) !== key)
      if (!(entry.confirmed ?? []).some(done => capabilityKey(done) === key)) next.confirmed = [...entry.confirmed ?? [], item]
    }
    await this.store.writePlugin(id, next)
    this.putEntry(id, next)
    this.bump()
  }

  // Each plugin's grants as the gate judges them, copied so freezing them leaves the plugins manager's own alone. A folder
  // plugin's come from its entry in the state, which boot loaded before the gate's first grants snapshot and before the plugin
  // folder is scanned. A core plugin's come from its manifest, read before any plugin starts. An item the entry
  // switched off is off. An item in the entry's firstUse list asks at its first use, except while the human has the
  // grant risk classifier switched off, when nothing asks. A core plugin's items never ask
  protected grantsSnapshot(): GrantsSnapshot {
    const asks = this.classing() !== 'off'
    const plugins: Record<string, readonly GrantedItem[]> = Object.create(null)
    const items = (granted: readonly Capability[], switchedOff: readonly Capability[], asking: readonly Capability[] = []) => {
      const off = new Set(switchedOff.map(capabilityKey))
      const firstUse = new Set(asking.map(capabilityKey))
      return granted.map(capability => {
        const key = capabilityKey(capability)
        return { capability: structuredClone(capability), off: off.has(key), firstUse: firstUse.has(key) }
      })
    }
    // A plugin the human switched off holds nothing from the change on, so a call it makes in its stop grace passes on
    // no grant
    for (const [id, entry] of Object.entries(this.state.plugins)) {
      if (this.known.get(id)?.from === 'core' || !entry.enabled || entry.granted.length === 0) continue
      plugins[id] = items(entry.granted, entry.off ?? [], asks ? entry.firstUse ?? [] : [])
    }
    // Each pair's items and the pairs revoked in the run, from memory
    const { pairs, revoked } = this.pairsSnapshot()
    return frozen({ n: this.n, plugins, execAny: [...this.state.switches.execAnyCommand], pairs, revoked })
  }

  // What exec checks a command against on its own, read from the grants snapshot: each plugin's exec items that are on. Exec
  // keeps this list with the gate off, so an item the human switched off leaves it, or the command would run again
  // exactly when the gate isn't there to refuse it. With them the plugins the human let run any command and the folders
  // no command may run code from. Read-only
  protected execView(): ExecView {
    const plugins: Record<string, ExecGrant[]> = Object.create(null)
    for (const [id, items] of Object.entries(this.grantsSnapshot().plugins)) {
      const held: ExecGrant[] = []
      for (const { capability, off } of items) {
        if (capability.type === 'exec' && !off) held.push({ commands: capability.commands.map(command => [...command]), env: [...capability.env] })
      }
      if (held.length > 0) plugins[id] = held
    }
    return frozen({ plugins, any: [...this.state.switches.execAnyCommand], opening: this.opening(), runFolders: this.realRunFolders() })
  }

  // A core module's switch is written, then the module is closed or started again with it, so the grants snapshot and
  // the plan that follow read it as the switch says. The grant risk classifier switched on again in the run classes
  // every entry at once
  protected async switchPlugin(id: string, on: boolean): Promise<void> {
    if (isModule(id)) {
      const next = { ...this.state.switches, off: toggled(this.state.switches.off, id, !on) }
      await this.store.writeSwitches(next)
      this.state = { ...this.state, switches: next }
      await this.modules.apply(next.off)
      // Off, it told no change and may have been handed another folder since
      if (on && id === 'luoshu') this.readAgain()
      // The gate hears the switch at once, so with the classifier on again every item not yet classed asks from the
      // change on. The pass that classes every entry follows in the changes' turn, as it did once the classifier
      // started. One bump, so the grants snapshot grows by one for the change
      this.bump()
      // Flood control paces every running half's messages, so each paces itself as it now stands
      if (id === 'flood-control') for (const known of this.known.keys()) this.limited(known)
      // The heartbeat on watches every plugin that runs. Off, nothing reads unresponsive, so a call fails on its own deadline
      for (const k of id === 'heartbeat' ? this.known.values() : []) {
        if (on && k.live?.beating && !k.live.over) this.modules.heartbeat()?.started(k.live.beating)
        else if (!on && k.state === 'unresponsive') k.state = 'ready'
      }
      if (on && id === 'grant-risk-classifier' && this.classedAtStart) {
        void this.serial(() => this.classAll('slot-on')).catch(() => this.note('fault', { plugin: 'grant-risk-classifier', step: 'reclass' }))
      }
      this.replan()
      return
    }
    const k = this.known.get(id)
    // An expected guard has its switch whether it is installed or not, as the fail-safe's start with it switched off needs
    if (k === undefined && !this.expected().includes(id)) throw new Error(`no plugin ${id}`)
    if (k === undefined || k.from === 'core') return this.writeSwitches({ ...this.state.switches, off: toggled(this.state.switches.off, id, !on) })
    if (k.entry === null) throw new Error(`no entry for ${id}`)
    const entry = { ...k.entry, enabled: on }
    await this.store.writePlugin(id, entry)
    this.putEntry(id, entry)
    // The human switching a plugin on is the human's restart of it
    if (on) k.held = null
    this.bump(true)
  }

  // The entry from the one read the request was made on: its hash, version and the manifest's grants
  protected async approve(id: string, confirm: boolean): Promise<void> {
    const k = this.known.get(id)
    if (k === undefined || k.from !== 'folder' || k.entry !== null || this.status(k).kind !== 'found') {
      throw new Error(`nothing to approve for ${id}`)
    }
    await this.writeClassed(id, this.classes('approve', id, this.approval(k), confirm))
    this.bump(true)
  }

  // The entry goes first so nothing can run, then the plugin stops with its dependents, then its code, storage and
  // cache
  protected async remove(id: string, confirm: boolean): Promise<void> {
    const k = this.known.get(id)
    if (k === undefined || k.from !== 'folder') throw new Error(`${id} is not a plugin-folder plugin`)
    const builds = [k.entry?.contentHash ?? null, k.read.hash].filter(hash => hash !== null)
    await this.entryGone(id, this.classes('remove', id, null, confirm), () => this.pairsGone(id))
    // What the human let this plugin do goes with it, so a plugin added later under the id asks again. Its build's allow
    // too, unless another entry names the same build
    const { switches } = this.state
    const plugins = bare({ ...switches.limits.plugins })
    delete plugins[id]
    const named = new Set(Object.values(this.state.plugins).map(entry => entry.contentHash))
    const allowUnsigned = switches.allowUnsigned.filter(hash => named.has(hash) || !builds.includes(hash))
    if (isOne(switches.execAnyCommand, id) || isOne(switches.devMode, id) || id in switches.limits.plugins || allowUnsigned.length < switches.allowUnsigned.length) {
      await this.writeSwitches({
        ...switches,
        execAnyCommand: switches.execAnyCommand.filter(held => held !== id),
        devMode: switches.devMode.filter(held => held !== id),
        allowUnsigned,
        limits: { all: switches.limits.all, plugins },
      })
    }
    this.entryChecks.set(id, 'absent')
    k.entry = null
    k.held = { kind: 'held', state: 'stopped', reason: 'removed' }
    this.removing.add(id)
    try {
      await this.cleared(k)
    } finally {
      this.removing.delete(id)
    }
    this.replan()
  }

  // Stops a plugin whose entry is gone and clears its code, storage and cache. A folder that can't be cleared keeps its
  // row for the human to remove again. With its entry and its build's allow gone it can't run, and once the remove is over
  // it waits for approval as a start finds it
  private async cleared(k: Known): Promise<void> {
    const { id } = k
    this.bump(true)
    await this.pumped()
    const gone = await clear(folders.plugins(this.dataDir, id)).then(() => true, () => {
      this.note('fault', { plugin: id, step: 'remove' })
      return false
    })
    for (const kind of ['storage', 'cache'] as const) await this.clearSpace(kind, id).catch(() => this.note('fault', { plugin: id, step: 'remove' }))
    if (gone) this.known.delete(id)
  }

  // ---- the Install button

  // The plugins ticked, from the bytes staged and shown: each read again and checked against the hash staged, so bytes
  // changed in the staging since answer stale. Each is classed as the Confirm showed it before anything is written.
  // Every one is written beside the plugin folder first, so a write that fails there changes nothing. Then each goes
  // into the plugin folder with its entry written last. One write then allows every build. A failure between leaves
  // entries whose builds nothing allows, refused unsigned, so none of them runs. A plugin replaced stops and starts on
  // its new bytes as an update does and a new one is known from the bytes written. The staging goes either way
  protected async install(change: Extract<Change, { kind: 'plugin.install' }>, confirm: boolean): Promise<void> {
    try {
      await this.installNow(change, confirm)
    } catch (err) {
      // What a failure left is judged now, so a plugin written with its build not allowed reads refused unsigned
      this.replan()
      throw err
    } finally {
      // Installed or failed, nothing installs from it again
      this.dropStaging(change.staged)
    }
  }

  protected async installNow(change: Extract<Change, { kind: 'plugin.install' }>, confirm: boolean): Promise<void> {
    if (this.closing) throw { code: 'stopped' }
    // Not before the plugin folder was scanned, whose record of each plugin would replace the one an install made
    if (this.phase !== 'all' || !this.scanned) throw { code: 'unavailable' }
    const staging = this.stagingOf(change)
    await this.noUnapproved(change)
    const stagings = this.stagings!
    const asks = this.installAsks(change, staging)
    const taken: { id: string, read: Read, classed: Classed }[] = []
    for (const { id } of change.plugins) {
      const read = await stagings.read(change.staged, id)
      if (read === null || read.manifest === null) throw { code: 'stale' }
      const classed = this.installClassed(id, read.manifest as FolderManifest, read.hash!, asks, confirm)
      // A plugin the install also takes is written from its own class, never from another's view of it before the install
      taken.push({ id, read, classed: { ...classed, others: classed.others.filter(other => !asks.has(other.id)) } })
    }
    const dirs: string[] = []
    try {
      for (const { id, read } of taken) dirs.push(await stage(this.dataDir, id, read.files))
    } catch (err) {
      // A copy left in staging is never read or run, the write's own error goes up
      for (const dir of dirs) await clear(dir).catch(() => {})
      throw err
    }
    const builds: { old: string | null, next: string }[] = []
    for (const [i, { id, read, classed }] of taken.entries()) {
      const before = this.installedEntry(id)
      await swapIn(this.dataDir, id, dirs[i]).catch(async (err: unknown) => {
        // A copy not yet swapped in that can't be cleared stays in staging, which nothing reads, the swap's error goes up
        for (const dir of dirs.slice(i)) await clear(dir).catch(() => {})
        throw err
      })
      const entry = classed.own!.entry!
      await this.writeClassed(id, classed, true)
      builds.push({ old: before?.contentHash ?? null, next: entry.contentHash })
      this.landed(id, read, entry, before)
    }
    const named = new Set(Object.values(this.state.plugins).map(entry => entry.contentHash))
    const gone = new Set(builds.flatMap(({ old }) => (old === null || named.has(old) ? [] : [old])))
    const allowUnsigned = [...new Set([...this.state.switches.allowUnsigned.filter(hash => !gone.has(hash)), ...builds.map(({ next }) => next)])]
    await this.writeSwitches({ ...this.state.switches, allowUnsigned })
    await this.pumped()
    for (const { id } of taken) {
      const k = this.known.get(id)
      if (k?.held?.reason === 'update') k.held = null
    }
    this.replan()
  }

  // A plugin the install wrote, known from the bytes written: a new one as a scan finds it, one that runs held stopped
  // so it stops and starts again on the new bytes, its cache cleared when the version moved
  protected landed(id: string, read: Read, entry: Plugin, before: Plugin | undefined): void {
    const k = this.known.get(id)
    if (k === undefined || k.from !== 'folder' || k.live === null) {
      this.know(id, 'folder', folders.plugins(this.dataDir, id), read, entry)
      this.checked(id, 'folder', read, entry.contentHash, false)
    } else {
      k.held = { kind: 'held', state: 'stopped', reason: 'update' }
      k.entry = entry
      k.read = read
    }
    if (before !== undefined && before.version !== entry.version) {
      void this.clearSpace('cache', id).catch(() => this.note('fault', { plugin: id, step: 'cache' }))
      this.known.get(id)!.previousVersion = before.version
    }
  }

  // ---- staged updates

  // The build an update put in allowed in the old build's place, written after the entry, so a stop between the two
  // leaves the plugin refused unsigned. The old build stays allowed while another entry names it
  protected async allowBuild(old: string, next: string): Promise<void> {
    const named = Object.values(this.state.plugins).some(entry => entry.contentHash === old)
    const allowUnsigned = [...this.state.switches.allowUnsigned.filter(hash => named || hash !== old), next]
    await this.writeSwitches({ ...this.state.switches, allowUnsigned: [...new Set(allowUnsigned)] })
  }

  // An update staged beside the old version, resolved against the live graph before anything changes. One that closes
  // a cycle is refused, and so is a version that isn't newer, so an old release with a known hole can't be swapped
  // back in. Every other one waits for the human's Confirm, raised as plugin.update naming the running plugins it
  // stops, itself and its dependents included, unless the grant risk classifier answers that it loads unasked and
  // allowUnsigned names the new build already. The Confirm allows the build it puts in, so the plan judges it allowed
  update(id: string, dir: string): Promise<UpdateOutcome> {
    // No plugin starts once shutdown began, so an update has nothing to restart into
    if (this.closing) return Promise.reject({ code: 'stopped' })
    return this.serial(() => this.updateNow(id, dir))
  }

  protected async updateNow(id: string, dir: string): Promise<UpdateOutcome> {
    const k = this.known.get(id)
    if (k === undefined || k.from !== 'folder' || k.entry === null) return { outcome: 'refused', reason: 'missing' }
    // An entry naming a signer is refused signer as the folder check refuses it, so no update carries one on
    if (k.entry.signer !== null) return { outcome: 'refused', reason: 'signer' }
    const read = await readPlugin(dir, id)
    if (read.problem !== null) return { outcome: 'refused', reason: read.problem }
    if (!isNewer(read.manifest!.version, k.entry.version)) return { outcome: 'refused', reason: 'not-newer' }
    const nodes: Node[] = [...this.known.values()].map(other => {
      const entry = { ...k.entry!, contentHash: read.hash!, version: read.manifest!.version }
      const next = other === k ? { ...k, read, entry, held: null } : other
      return { id: other.id, status: this.status(next, other === k ? read.hash : null), requires: next.read.manifest?.requires ?? [], rank: this.rank(other) }
    })
    const after = plan(nodes)
    const verdict = after.verdicts.get(id)!
    if (verdict.kind === 'refused' && verdict.reason === 'cycle') return { outcome: 'refused', reason: 'cycle' }
    const stopping = new Set([...this.known.values()]
      .filter(other => other.live !== null && after.verdicts.get(other.id)?.kind !== 'start')
      .map(other => other.id))
    // Applying stops the running incarnation with what requires it before the new one starts
    if (k.live !== null) for (const other of [id, ...this.liveDependents(k)]) stopping.add(other)
    const stops = [...stopping].sort()
    this.staged.set(id, { dir, read })
    // An update loads on its own only when the grant risk classifier answers that it does, so never while it is off or
    // down, and only for a build allowUnsigned names, since no Confirm allows it. Its record lands first as any update's
    // does
    const allowed = isOne(this.state.switches.allowUnsigned, read.hash!)
    if (allowed && this.classes('update', id, k.entry, false, { requested: read.manifest!.capabilities ?? [] }).unasked) {
      await this.applyStaged(id, false)
      return { outcome: 'applied' }
    }
    // A newer update replaces the staged one, so the request the human may have seen for the older one goes
    this.requests.withdraw(change => change.kind === 'plugin.update' && change.plugin === id)
    const held = this.requests.raise({ kind: 'plugin.update', plugin: id }, null, MAX_PENDING)
    // With no Confirm waiting the update can't be answered, so nothing of it stays staged
    if (typeof held !== 'string') {
      this.staged.delete(id)
      return { outcome: 'refused', reason: held.code }
    }
    return { outcome: 'confirm', stops }
  }

  // Once plugin.updated has landed: the folder swapped, the entry written last, then the old incarnation stops with its
  // dependents and the new one starts. A crash between the swap and the entry leaves bytes the entry doesn't name,
  // which the next boot reads as a failed check. A failed write leaves the old incarnation running on the bytes it was
  // started from. The plugin keeps its old entry in memory until it runs the new bytes, so the old incarnation is never
  // judged against the new hash. Only a class 0 update that applies on its own has no Confirm
  protected async applyStaged(id: string, confirm = true): Promise<void> {
    const staged = this.staged.get(id)
    const k = this.known.get(id)
    if (staged === undefined || k === undefined || k.entry === null) throw new Error(`no update staged for ${id}`)
    if (k.entry.signer !== null) throw { code: 'signer' }
    this.staged.delete(id)
    const { read } = staged
    const old = k.entry
    const to = read.manifest!.version
    const landing = await this.landing(id, 'plugin.updated', { plugin: id, from: old.version, to })
    if (landing === 'lost') throw new Error('the update record did not land')
    // The bytes that were hashed go in, staged again from memory, never the folder they were read from, which may have
    // changed while the Confirm waited. That folder goes once applied, when it sits in hetu's own staging
    await swapIn(this.dataDir, id, await stage(this.dataDir, id, read.files))
    const relative = path.relative(folders.staging(this.dataDir), staged.dir)
    // A staged folder that can't be cleared stays in staging, which nothing reads or runs
    if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) await clear(staged.dir).catch(() => {})
    const change = this.classes('update', id, { ...old, version: to, contentHash: read.hash! }, confirm)
    const entry = change.own!.entry!
    await this.writeClassed(id, change, true)
    if (k.live !== null) {
      await this.stopForChange(k)
    }
    if (old.version !== to) {
      await this.clearSpace('cache', id).catch(() => this.note('fault', { plugin: id, step: 'cache' }))
      k.previousVersion = old.version
    }
    k.entry = entry
    k.read = read
    k.place = placeOf('folder')
    await this.allowBuild(old.contentHash, entry.contentHash)
    if (k.held?.reason === 'update') k.held = null
    this.bump(true)
  }
}
