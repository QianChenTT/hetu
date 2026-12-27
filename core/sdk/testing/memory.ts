// The SDK's memory luoshu and storage, apart from the other fakes because they import nothing from node: the editor
// bench's fake core runs them in a browser (bench/editor/fake-core.ts)
import { LIST_PAGE } from '../../api/actions.ts'
import type { RefusalCode } from '../../api/envelope.ts'
import { localName } from '../../api/ids.ts'
import { isDotName } from '../../api/names.ts'
import type { Call, Prepared, Provider, ProviderRefusal } from '../../api/policy-jobs.ts'
import { quotas as fixedQuotas, spaceOf } from '../../api/storage.ts'

// Each call waits ms before it is performed, as a provider on a slow disk would
export const after = (ms: number) => (ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve())

export type VersionOf = (text: string) => string | Promise<string>

// The luoshu in memory. read answers { text, version, path } or not-found. write refuses stale for a baseVersion that isn't
// the note's or one given for a note that doesn't exist yet. remove refuses stale for a baseVersion that isn't the
// note's, a missing one included. move never lands on another note that exists, and onto its own path moves nothing.
// list answers pages as the luoshu plugin does. It tells changed of each path it wrote, removed or moved, a move's new
// end naming the end it left after it
export class MemoryLuoshu implements Provider {
  readonly notes = new Map<string, string>()
  // Codes the next calls answer with, one each, for a test that needs the luoshu to fail for a while
  readonly refusals: RefusalCode[] = []
  private readonly changed: (path: string, from?: string) => Promise<void>
  private readonly latencyMs: number
  // The most names one listing answers, LIST_PAGE but in tests
  private readonly pageSize: number
  // The hash of a note's text. A browser's answers later than node's
  private readonly version: VersionOf
  private inFlight = 0
  private peak = 0

  constructor(version: VersionOf, changed: (path: string, from?: string) => Promise<void>, latencyMs = 0, pageSize = LIST_PAGE) {
    this.version = version
    this.changed = changed
    this.latencyMs = latencyMs
    this.pageSize = pageSize
  }

  // The most calls in flight at once since the last ask, then counting again from those in flight now
  busiest(): number {
    const peak = this.peak
    this.peak = this.inFlight
    return peak
  }

  async prepare(call: Call): Promise<Prepared | ProviderRefusal> {
    // A listing has no scope. A folder with a dot segment is refused as the luoshu refuses a name it won't serve
    if (call.action === 'luoshu.list') {
      const { folder } = call.args as { folder?: string }
      return folder !== undefined && folder.split('/').some(isDotName) ? { code: 'not-granted' } : { scope: {} }
    }
    // A move's two ends, in the order the router built its raw scope
    if (call.action === 'luoshu.move') {
      const { from, to } = call.args as { from: string, to: string }
      return { scope: { paths: [from, to] } }
    }
    const { path, baseVersion } = call.args as { path: string, baseVersion?: string }
    return baseVersion === undefined ? { scope: { paths: [path] } } : { scope: { paths: [path] }, baseVersion }
  }

  async perform(call: Call, prepared: Prepared): Promise<unknown> {
    this.inFlight++
    this.peak = Math.max(this.peak, this.inFlight)
    try {
      await after(this.latencyMs)
      return await this.performed(call, prepared)
    } finally {
      this.inFlight--
    }
  }

  private async performed(call: Call, prepared: Prepared): Promise<unknown> {
    const refusal = this.refusals.shift()
    if (refusal !== undefined) throw { code: refusal }
    if (call.action === 'luoshu.list') return this.list(call)
    const path = prepared.scope.paths![0]
    const current = this.notes.get(path)
    if (call.action === 'luoshu.read') {
      if (current === undefined) throw { code: 'not-found' }
      return { text: current, version: await this.version(current), path }
    }
    if (call.action === 'luoshu.remove') {
      if (current === undefined) throw { code: 'not-found' }
      const held = this.versionHeld(path, current)
      if (prepared.baseVersion !== (typeof held === 'string' ? held : await held)) throw { code: 'stale' }
      this.notes.delete(path)
      await this.changed(path)
      return null
    }
    if (call.action === 'luoshu.move') {
      const to = prepared.scope.paths![1]
      if (current === undefined) throw { code: 'not-found' }
      if (to !== path && this.notes.has(to)) throw { code: 'stale' }
      this.notes.delete(path)
      this.notes.set(to, current)
      await this.changed(path)
      await this.changed(to, path)
      return null
    }
    if (call.action !== 'luoshu.write') throw { code: 'not-found' }
    const base = prepared.baseVersion
    const held = current === undefined ? undefined : this.versionHeld(path, current)
    if (base !== (typeof held === 'object' ? await held : held)) throw { code: 'stale' }
    const { text } = call.args as { text: string }
    this.notes.set(path, text)
    await this.changed(path)
    return { version: await this.version(text) }
  }

  // The version of the text a change is judged against. A hash that answers later leaves a turn in which another call
  // may change the note, which is then stale. One that answers at once costs no turn
  private versionHeld(path: string, current: string): string | Promise<string> {
    const version = this.version(current)
    if (typeof version === 'string') return version
    return version.then(made => {
      if (this.notes.get(path) !== current) throw { code: 'stale' }
      return made
    })
  }

  // Every note under folder at any depth, the whole luoshu with none, in code-unit order after the name given. Only
  // names the router's canList allows fill a page, so next never names one the caller can't list. A dot name is left
  // out even when canList allows it, as the luoshu's walk leaves it out. With no canList it fails
  private list(call: Call): { paths: string[], next: string | null } {
    const { canList } = call
    if (canList === undefined) throw { code: 'failed' } satisfies ProviderRefusal
    const { folder, after } = call.args as { folder?: string, after?: string }
    const kept: string[] = []
    for (const name of [...this.notes.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (folder !== undefined && !name.startsWith(`${folder}/`)) continue
      if (after !== undefined && name <= after) continue
      if (name.split('/').some(isDotName) || !canList(name)) continue
      kept.push(name)
      // One more than a page tells whether another page follows
      if (kept.length > this.pageSize) break
    }
    const paths = kept.slice(0, this.pageSize)
    return { paths, next: kept.length > this.pageSize ? paths.at(-1)! : null }
  }
}

type Kind = 'storage' | 'cache'
// The most bytes and keys one space of each kind holds, shaped as core/api's quotas
export type StorageQuotas = Readonly<Record<Kind, { readonly bytes: number, readonly keys: number }>>
type Held = { value: unknown, size: number }

// What a key takes in the storage plugin's files: its JSON line, with a 64-character hash line under it in storage
function sizeOf(kind: Kind, space: string, key: string, value: unknown): number {
  return new TextEncoder().encode(`${JSON.stringify({ space, key, value })}\n`).length + (kind === 'storage' ? 65 : 0)
}

// storage.* and cache.* in memory, as the storage plugin keeps them: a space per caller and kind named by spaceOf,
// values through JSON, undefined refused and the quotas given held, core/api's unless a test names smaller ones. get
// answers the value or null, set and delete answer null. A verb it doesn't serve or a key outside core/api's grammar answers invalid, as the storage plugin
// answers. It holds no files, so it never answers tampered and has no clear
export class MemoryStorage implements Provider {
  private readonly spaces: Record<Kind, Map<string, Map<string, Held>>> = { storage: new Map(), cache: new Map() }
  private readonly latencyMs: number
  private readonly quotas: StorageQuotas

  constructor(latencyMs = 0, quotas: StorageQuotas = fixedQuotas) {
    this.latencyMs = latencyMs
    this.quotas = quotas
  }

  async prepare(call: Call): Promise<Prepared | ProviderRefusal> {
    return spaceOf(call.caller) === null ? { code: 'not-granted' } : { scope: {} }
  }

  async perform(call: Call): Promise<unknown> {
    await after(this.latencyMs)
    const [kind, verb] = call.action.split('.') as [Kind, string]
    const name = spaceOf(call.caller)
    if (name === null) throw { code: 'not-granted' } satisfies ProviderRefusal
    if ((kind !== 'storage' && kind !== 'cache') || !['get', 'set', 'delete'].includes(verb)) throw { code: 'invalid' } satisfies ProviderRefusal
    const { key: given, value } = (call.args ?? {}) as { key?: unknown, value?: unknown }
    const named = localName.safeParse(given)
    if (!named.success) throw { code: 'invalid' } satisfies ProviderRefusal
    const key = named.data
    const space = this.space(kind, name)
    if (verb === 'get') return space.has(key) ? JSON.parse(JSON.stringify(space.get(key)!.value)) as unknown : null
    if (verb === 'delete') {
      space.delete(key)
      return null
    }
    if (value === undefined) throw { code: 'invalid' } satisfies ProviderRefusal
    const size = sizeOf(kind, name, key, value)
    let bytes = size
    let keys = 1
    for (const [other, held] of space) {
      if (other === key) continue
      bytes += held.size
      keys += 1
    }
    if (bytes > this.quotas[kind].bytes || keys > this.quotas[kind].keys) throw { code: 'failed', reason: 'quota' } satisfies ProviderRefusal
    space.set(key, { value: JSON.parse(JSON.stringify(value)) as unknown, size })
    return null
  }

  // What one space holds under key, undefined for nothing
  read(kind: Kind, space: string, key: string): unknown {
    return this.spaces[kind].get(space)?.get(key)?.value
  }

  private space(kind: Kind, name: string): Map<string, Held> {
    let space = this.spaces[kind].get(name)
    if (space === undefined) {
      space = new Map()
      this.spaces[kind].set(name, space)
    }
    return space
  }
}
