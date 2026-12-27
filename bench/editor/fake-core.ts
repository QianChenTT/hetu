// The fake core behind the editor window's way in and behind each plugin worker's port: a notes folder in memory, storage
// per caller, the locks a state sets, each plugin's grants read from its manifest and the answers the page asks for. No
// DOM, so a test runs it. A call it doesn't model is refused `unavailable` with the reason `unmodelled` and told to
// `onUnmodelled`, never guessed at. README.md lists what each answer is copied from and what is made up
import { compileScopes } from '../../core/api/scope.ts'
import { imageTypeOf } from '../../core/api/ui.ts'
import { draftKey, LIST } from '../../core/frontend/editor/drafts.ts'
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

export async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export class FakeCore {
  readonly notes: Map<string, string>
  readonly plugins: Map<string, PluginInfo>
  private readonly state: CoreState
  private readonly storage = new Map<string, Map<string, unknown>>()
  private readonly cache = new Map<string, Map<string, unknown>>()
  private readonly locked: Set<string>
  private readonly subscribed = new Map<string, Set<string>>()
  // Called for each action the fake refuses unmodelled
  onUnmodelled: (caller: string, action: string) => void = () => {}
  // Where a view's frame is served, null for nowhere
  frameUrl: ((plugin: string) => string) | null = null
  // The window's drafts put in its storage in the key and shape notes.ts keeps them under
  private readonly seeded: Promise<void>

  constructor(state: CoreState, plugins: PluginInfo[]) {
    this.state = state
    this.seeded = this.seedDrafts(state.drafts ?? [])
    if (state.arrangement !== undefined) this.space(this.storage, 'window').set('arrangement', structuredClone(state.arrangement))
    this.notes = state.folder === 'empty' ? new Map() : seedNotes()
    this.plugins = new Map(plugins.map(info => [info.manifest.id, info]))
    this.locked = new Set(state.locked ?? [])
  }

  private async seedDrafts(drafts: { path: string, text: string }[]): Promise<void> {
    if (drafts.length === 0) return
    const space = this.space(this.storage, 'window')
    space.set(LIST, drafts.map(draft => draft.path))
    for (const { path, text } of drafts) space.set(await draftKey(path), { path, base: '', text, at: Date.now(), edits: [] })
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

  private space(table: Map<string, Map<string, unknown>>, caller: string): Map<string, unknown> {
    let held = table.get(caller)
    if (held === undefined) table.set(caller, held = new Map())
    return held
  }

  private canRead(caller: string, path: string): boolean {
    return caller === 'window' || this.matches(caller, 'luoshu.read', path)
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
    if (action.startsWith('storage.') || action.startsWith('cache.')) return this.stored(caller, action, args)
    if (action.startsWith('luoshu.')) return this.luoshu(caller, action, args, events)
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
        if (imageTypeOf(path) === null || !this.matches(plugin, 'luoshu.read', path)) return refusal('not-found')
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

  // storage.* and cache.*, a space per caller
  private stored(caller: string, action: string, args: Record<string, unknown> | undefined): Reply {
    const [table, verb] = action.split('.')
    if (verb !== 'get' && verb !== 'set' && verb !== 'delete') return this.unmodelled(caller, action)
    const key = args?.key
    if (typeof key !== 'string') return refusal('invalid')
    const space = this.space(table === 'cache' ? this.cache : this.storage, caller)
    if (verb === 'get') return ok(space.has(key) ? JSON.parse(JSON.stringify(space.get(key))) : null)
    if (verb === 'delete') {
      space.delete(key)
      return ok()
    }
    if (args?.value === undefined) return refusal('invalid')
    space.set(key, JSON.parse(JSON.stringify(args.value)))
    return ok()
  }

  private async luoshu(caller: string, action: string, args: Record<string, unknown> | undefined, events: CoreEvent[]): Promise<Reply> {
    const window = caller === 'window'
    const bad = refusal('invalid')
    const text = (name: string): string | null => (typeof args?.[name] === 'string' ? (args[name] as string) : null)

    switch (action) {
      case 'luoshu.read': {
        const path = text('path')
        if (path === null) return bad
        if (!this.canRead(caller, path)) return refusal('not-granted')
        const held = this.notes.get(path)
        if (held === undefined) return refusal('not-found')
        return ok({ text: held, version: await this.version(path, held), path })
      }
      case 'luoshu.list': {
        const folder = text('folder')
        const after = text('after')
        const prefix = folder === null || folder === '' ? '' : `${folder.replace(/\/$/, '')}/`
        const paths = [...this.notes.keys()]
          .filter(path => path.startsWith(prefix) && (after === null || path > after))
          .filter(path => window || this.matches(caller, 'luoshu.read', path) || this.matches(caller, 'luoshu.list', path))
          .sort()
        return ok({ paths, next: null })
      }
      case 'luoshu.write': {
        const path = text('path')
        const body = text('text')
        if (path === null || body === null) return bad
        if (!window && !this.matches(caller, 'luoshu.write', path)) return refusal('not-granted')
        if (this.locked.has(path)) return refusal('locked')
        const held = this.notes.get(path)
        const base = text('baseVersion')
        if (held === undefined ? base !== null : base !== await this.version(path, held)) return refusal('stale')
        this.notes.set(path, body)
        events.push({ topic: 'luoshu.changed', path })
        return ok({ version: await this.version(path, body) })
      }
      case 'luoshu.remove': {
        const path = text('path')
        if (path === null) return bad
        if (!window && !this.matches(caller, 'luoshu.write', path)) return refusal('not-granted')
        const held = this.notes.get(path)
        if (held === undefined) return refusal('not-found')
        if (this.locked.has(path)) return refusal('locked')
        if (text('baseVersion') !== await this.version(path, held)) return refusal('stale')
        this.notes.delete(path)
        events.push({ topic: 'luoshu.changed', path })
        return ok()
      }
      case 'luoshu.move': {
        const from = text('from')
        const to = text('to')
        if (from === null || to === null) return bad
        // Write on both ends and read on the one left, or a note could be carried into a folder its mover reads
        if (!window && !(this.matches(caller, 'luoshu.write', from) && this.matches(caller, 'luoshu.write', to) && this.matches(caller, 'luoshu.read', from))) return refusal('not-granted')
        const held = this.notes.get(from)
        if (held === undefined) return refusal('not-found')
        if (to !== from && this.notes.has(to)) return refusal('stale')
        if (this.locked.has(from) || this.locked.has(to)) return refusal('locked')
        this.notes.delete(from)
        this.notes.set(to, held)
        events.push({ topic: 'luoshu.changed', path: from })
        events.push({ topic: 'luoshu.changed', path: to, from })
        return ok()
      }
      default:
        return this.unmodelled(caller, action)
    }
  }

  private unmodelled(caller: string, action: string): Reply {
    this.onUnmodelled(caller, action)
    return refusal('unavailable', 'unmodelled')
  }

  private version(_path: string, text: string): Promise<string> {
    return sha256(text)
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
