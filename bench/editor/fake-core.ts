// The fake core behind the editor window's way in and behind each plugin worker's port: the SDK's memory luoshu and
// storage (core/sdk/testing/memory.ts) behind the bench's own grants, the locks a state sets, each plugin's grants read from its manifest and the answers the page asks for. No
// DOM, so a test runs it. A call it doesn't model is refused `unavailable` with the reason `unmodelled` and told to
// `onUnmodelled`, never guessed at. README.md lists what each answer is copied from and what is made up
import { providerActions } from '../../core/api/actions.ts'
import type { Caller } from '../../core/api/envelope.ts'
import type { Call, ProviderRefusal } from '../../core/api/policy-jobs.ts'
import { compileScopes } from '../../core/api/scope.ts'
import { imageTypeOf } from '../../core/api/ui.ts'
import { draftKey, LIST } from '../../core/frontend/editor/drafts.ts'
import { MemoryLuoshu, MemoryStorage, type StorageQuotas } from '../../core/sdk/testing/memory.ts'
import { seedNotes } from './seed.ts'

export type Refusal = { code: string, reason?: string }
export type Reply = { ok: true, result: unknown } | { ok: false, refusal: Refusal }
export type CoreEvent = { topic: string, path?: string, from?: string, locked?: boolean, until?: number | null }
export type Answer = { events: CoreEvent[], reply: Reply }

type Capability = { type: string, paths?: string[], topics?: string[] }
export type Manifest = {
  id: string
  name: string
  version: string
  requires?: string[]
  entries: { worker?: string, frames?: Record<string, string> }
  views?: Record<string, { title: string, kind: 'view' | 'item', frame?: string, size?: unknown, side?: string, opens?: unknown }>
  theme?: unknown
  capabilities?: Capability[]
}
// real: the plugin's own built worker runs. A stand-in has no worker, the bench draws its pane and says so
export type PluginInfo = { manifest: Manifest, real: boolean }

// The call a state refuses, by `action` or `action path`, with the code it answers
export type Refuses = Record<string, string>

export type CoreState = {
  folder: 'full' | 'empty'
  plugins: string[]
  // Paths a write of is refused locked until lock.clear
  locked?: string[]
  refuse?: Refuses
  // Drafts the window kept in its storage space before this start, as a quit or a crash leaves them
  drafts?: { path: string, text: string }[]
  // What core.status says beyond a healthy start, a banner line each, and the requests waiting
  status?: Record<string, unknown>
  pending?: { id: string, kind: string, plugin: string | null }[]
  // The window's arrangement in its storage before this start
  arrangement?: unknown
  // What a view's manifest entry says beside what hetu-plugins' own says today, by owner/view
  declares?: Readonly<Record<string, Record<string, unknown>>>
  // Views a plugin's manifest is given beside its own, invented, by plugin
  adds?: Readonly<Record<string, Record<string, { title: string, kind: 'view', frame?: string }>>>
  // The plugins whose views a frame draws, a page of the bench's own from another site as a plugin's is
  frames?: readonly string[]
  // ui items a plugin holds beside its manifest's
  grants?: Readonly<Record<string, string[]>>
}

const refusal = (code: string, reason?: string): Reply => ({ ok: false, refusal: reason === undefined ? { code } : { code, reason } })
const ok = (result: unknown = null): Reply => ({ ok: true, result })
const callerOf = (name: string): Caller => (name === 'window' ? { kind: 'window', role: 'editor', n: 0 } : { kind: 'plugin', id: name, half: 'worker', incarnation: 1 })
// A call as the router hands it to a provider. The bench has no deadlines
const callOf = (caller: string, action: string, args: unknown): Call =>
  ({ callId: 'bench', caller: callerOf(caller), root: callerOf(caller), action, args, deadline: Number.MAX_SAFE_INTEGER })

export async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export class FakeCore {
  readonly notes: Map<string, string>
  readonly plugins: Map<string, PluginInfo>
  private readonly state: CoreState
  private readonly luoshu: MemoryLuoshu
  private readonly storage: MemoryStorage
  // What the luoshu told of since the last call took it
  private readonly raised: CoreEvent[] = []
  private readonly locked: Set<string>
  private readonly subscribed = new Map<string, Set<string>>()
  // Called for each action the fake refuses unmodelled
  onUnmodelled: (caller: string, action: string) => void = () => {}
  // Where a view's frame is served, null for nowhere
  frameUrl: ((plugin: string) => string) | null = null
  // The window's drafts put in its storage in the key and shape notes.ts keeps them under
  private readonly seeded: Promise<void>

  // A test names smaller quotas and pages than core/api's, as the contract cases do
  constructor(state: CoreState, plugins: PluginInfo[], limits: { quotas?: StorageQuotas, pageSize?: number } = {}) {
    this.state = state
    this.luoshu = new MemoryLuoshu(sha256, async (path, from) => void this.raised.push({ topic: 'luoshu.changed', path, ...(from === undefined ? {} : { from }) }), 0, limits.pageSize)
    this.storage = new MemoryStorage(0, limits.quotas)
    this.notes = this.luoshu.notes
    if (state.folder === 'full') for (const [path, text] of seedNotes()) this.notes.set(path, text)
    this.seeded = this.seedStorage()
    this.plugins = new Map(plugins.map(info => [info.manifest.id, info]))
    this.locked = new Set(state.locked ?? [])
  }

  private async seedStorage(): Promise<void> {
    const set = async (key: string, value: unknown) => {
      const reply = await this.provide(callOf('window', 'storage.set', { key, value }))
      if (!reply.ok) throw new Error(`the bench could not seed ${key}: ${reply.refusal.code}`)
    }
    const { arrangement, drafts = [] } = this.state
    if (arrangement !== undefined) await set('arrangement', arrangement)
    if (drafts.length === 0) return
    await set(LIST, drafts.map(draft => draft.path))
    for (const { path, text } of drafts) await set(await draftKey(path), { path, base: '', text, at: Date.now(), edits: [] })
  }

  // ---- what each caller holds

  private capabilities(plugin: string): Capability[] {
    return [...this.plugins.get(plugin)?.manifest.capabilities ?? [], ...(this.state.grants?.[plugin] ?? []).map(type => ({ type }))]
  }

  private matches(plugin: string, type: string, path: string): boolean {
    return this.capabilities(plugin).some(item => item.type === type && compileScopes(item.paths ?? [])(path))
  }

  private reach(plugin: string, path: string | undefined) {
    const items = this.capabilities(plugin)
    // A ui item with no paths is held whole, one with paths reaches only the notes it names
    const verbs = [...new Set(items.filter(item => item.type.startsWith('ui.') && item.paths === undefined).map(item => item.type))]
    if (path === undefined) return { read: false, edit: false, uiRead: false, list: false, verbs }
    const read = this.matches(plugin, 'luoshu.read', path)
    return {
      // Made up: ui.read alone reaches only a note the human opened from one of the plugin's nodes, a press the bench can't
      // make as the human, so it counts as a read here
      read: read || this.matches(plugin, 'ui.read', path),
      edit: this.matches(plugin, 'ui.edit', path),
      uiRead: this.matches(plugin, 'ui.read', path),
      list: read || this.matches(plugin, 'luoshu.list', path),
      verbs,
    }
  }

  // The plugins whose subscription to the topic reaches the path, and the window if it subscribed
  subscribers(event: CoreEvent): string[] {
    const heard: string[] = []
    for (const [caller, topics] of this.subscribed) {
      if (!topics.has(event.topic)) continue
      if (caller !== 'window' && event.path !== undefined) {
        const reads = this.matches(caller, 'luoshu.read', event.path) || this.matches(caller, 'luoshu.list', event.path)
        if (!reads) continue
      }
      heard.push(caller)
    }
    return heard
  }

  // ---- the calls

  status() {
    return {
      policyJobs: { gate: 'on', 'grant-risk-classifier': 'on' },
      crashed: [],
      devMode: [],
      allowUnsigned: 0,
      skipVerification: false,
      modulesOff: [],
      logWrites: true,
      luoshuPicked: true,
      pending: this.state.pending ?? [],
      stopped: null,
      suspect: [],
      ...this.state.status,
    }
  }

  views() {
    return {
      plugins: [...this.plugins.values()]
        .filter(({ manifest }) => Object.keys(manifest.views ?? {}).length > 0 || manifest.theme !== undefined)
        .map(({ manifest }) => ({
          plugin: manifest.id,
          name: manifest.name,
          running: true,
          worker: manifest.entries.worker !== undefined,
          // A stand-in draws its pane as a tree on its own port, so no view names a frame but in a state that asks for one
          views: Object.fromEntries(Object.entries({ ...manifest.views, ...this.state.adds?.[manifest.id] }).map(([name, { frame: _, ...spec }]) => [name, { ...spec, ...(this.state.frames?.includes(manifest.id) ? { frame: 'pane' } : {}), ...this.state.declares?.[`${manifest.id}/${name}`] }])),
          theme: manifest.theme ?? null,
        })),
    }
  }

  private refused(action: string, args: unknown): Reply | null {
    const path = (args as { path?: unknown } | undefined)?.path
    const refuse = this.state.refuse ?? {}
    const code = (typeof path === 'string' ? refuse[`${action} ${path}`] : undefined) ?? refuse[action]
    return code === undefined ? null : refusal(code)
  }

  async call(caller: string, action: string, args: unknown): Promise<Answer> {
    await this.seeded
    const events: CoreEvent[] = []
    const reply = await this.perform(caller, action, args as Record<string, unknown> | undefined, events)
    return { events, reply }
  }

  private async perform(caller: string, action: string, args: Record<string, unknown> | undefined, events: CoreEvent[]): Promise<Reply> {
    const forced = this.refused(action, args)
    if (forced !== null) return forced
    if (action.startsWith('storage.') || action.startsWith('cache.')) return this.provide(callOf(caller, action, args))
    if (action.startsWith('luoshu.')) return this.routed(caller, action, args, events)
    const window = caller === 'window'
    const bad = refusal('invalid')
    const text = (name: string): string | null => (typeof args?.[name] === 'string' ? (args[name] as string) : null)

    switch (action) {
      case 'events.subscribe': {
        const topics = args?.topics
        if (!Array.isArray(topics)) return bad
        const held = this.subscribed.get(caller) ?? new Set<string>()
        for (const topic of topics) held.add(String(topic))
        this.subscribed.set(caller, held)
        return ok({ standing: [] })
      }
      case 'events.publish':
        return window ? refusal('not-granted') : ok()
      case 'core.status':
        return window ? ok(this.status()) : refusal('not-granted')
      case 'core.views':
        return window ? ok(this.views()) : refusal('not-granted')
      case 'gate.reach': {
        if (!window) return refusal('not-granted')
        const plugin = text('plugin')
        return plugin === null ? bad : ok(this.reach(plugin, text('path') ?? undefined))
      }
      case 'lock.clear': {
        // A plugin clearing its own locks isn't modelled
        if (!window) return this.unmodelled(caller, action)
        const paths = args?.paths
        if (!Array.isArray(paths)) return bad
        for (const path of paths) {
          if (this.locked.delete(String(path))) events.push({ topic: 'lock.changed', path: String(path), locked: false, until: null })
        }
        return ok()
      }
      case 'editor.image': {
        if (!window) return refusal('not-granted')
        const path = text('path')
        const plugin = text('plugin')
        if (path === null || plugin === null) return bad
        if (imageTypeOf(path) === null) return bad
        if (!this.matches(plugin, 'luoshu.read', path)) return refusal('not-found')
        // The core mints without looking for the file, and a missing one fails at the load
        return ok({ url: this.notes.has(path) ? imageUrl(path) : 'data:,' })
      }
      case 'editor.frame': {
        if (!window) return refusal('not-granted')
        const plugin = text('plugin')
        return plugin === null || this.frameUrl === null || !this.state.frames?.includes(plugin) ? this.unmodelled(caller, action) : ok({ url: this.frameUrl(plugin) })
      }
      case 'editor.theme':
      case 'editor.frameGone':
      case 'editor.focusTaken':
      case 'editor.viewKeys':
      case 'editor.shortcuts':
      case 'editor.draftsKept':
        return window ? ok() : refusal('not-granted')
      case 'app.openSecurity':
        // The trusted window isn't part of this bench
        return window ? ok() : refusal('not-granted')
      default:
        return this.unmodelled(caller, action)
    }
  }

  // What the router does past its grants: the provider's prepare then perform, a refusal of either as the reply. The
  // contract cases come in here (contract.test.ts)
  async provide(call: Call): Promise<Reply> {
    const provider = call.action.startsWith('luoshu.') ? this.luoshu : this.storage
    const prepared = await provider.prepare(call)
    if (!('scope' in prepared)) return { ok: false, refusal: prepared }
    try {
      return ok(await provider.perform(call, prepared))
    } catch (error) {
      if (typeof (error as Partial<ProviderRefusal>).code !== 'string') throw error
      return { ok: false, refusal: error as ProviderRefusal }
    }
  }

  // The router's part of luoshu.*: the arguments, the caller's grants and the state's locks
  private async routed(caller: string, action: string, args: Record<string, unknown> | undefined, events: CoreEvent[]): Promise<Reply> {
    const window = caller === 'window'
    const bad = refusal('invalid')
    const text = (name: string): string | null => (typeof args?.[name] === 'string' ? (args[name] as string) : null)
    const writes = (path: string) => window || this.matches(caller, 'luoshu.write', path)
    const reads = (path: string) => window || this.matches(caller, 'luoshu.read', path)
    const call = (given: Record<string, unknown>) => callOf(caller, action, Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null)))
    let made: Call

    switch (action) {
      case 'luoshu.read': {
        const path = text('path')
        if (path === null) return bad
        if (!reads(path)) return refusal('not-granted')
        made = call({ path })
        break
      }
      case 'luoshu.list':
        // An empty folder or one ending in a slash is refused by the core's schema
        if (!providerActions['luoshu.list'].args.safeParse(args ?? {}).success) return bad
        made = { ...call(args ?? {}), canList: path => reads(path) || this.matches(caller, 'luoshu.list', path) }
        break
      case 'luoshu.write': {
        const path = text('path')
        const body = text('text')
        if (path === null || body === null) return bad
        if (!writes(path)) return refusal('not-granted')
        if (this.locked.has(path)) return refusal('locked')
        made = call({ path, text: body, baseVersion: text('baseVersion') })
        break
      }
      case 'luoshu.remove': {
        const path = text('path')
        if (path === null) return bad
        if (!writes(path)) return refusal('not-granted')
        if (this.locked.has(path)) return refusal('locked')
        made = call({ path, baseVersion: text('baseVersion') })
        break
      }
      case 'luoshu.move': {
        const from = text('from')
        const to = text('to')
        if (from === null || to === null) return bad
        // Write on both ends and read on the one left, or a note could be carried into a folder its mover reads
        if (!(writes(from) && writes(to) && reads(from))) return refusal('not-granted')
        if (this.locked.has(from) || this.locked.has(to)) return refusal('locked')
        made = call({ from, to })
        break
      }
      default:
        return this.unmodelled(caller, action)
    }
    const reply = await this.provide(made)
    events.push(...this.raised.splice(0))
    return reply
  }

  private unmodelled(caller: string, action: string): Reply {
    this.onUnmodelled(caller, action)
    return refusal('unavailable', 'unmodelled')
  }

  // The window and the workers hear a change from outside, as the luoshu's watcher tells it
  outside(path: string, text: string): CoreEvent {
    this.notes.set(path, text)
    return { topic: 'luoshu.outside', path }
  }
}

// An image node's note as a small drawing that names its path, which stands for the bytes main would serve. A data URL
// here, a single-use URL there
export function imageUrl(path: string): string {
  const name = path.replace(/[<>&"]/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#dde6f0"/><path d="M0 150 L90 70 L150 120 L210 50 L320 150 Z" fill="#8fb0d0"/><circle cx="260" cy="40" r="16" fill="#f3c969"/><text x="10" y="172" font-family="sans-serif" font-size="12" fill="#243">bench image ${name}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
