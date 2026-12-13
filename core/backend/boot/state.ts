import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { folderCapabilities, screenText } from '../../api/capabilities.ts'
import { classCauses, classNumber, MAX_FOLDER_LENGTH } from '../../api/changes.ts'
import { limitNames, MAX_TIMER_MS, timeLimitNames } from '../../api/limits.ts'
import { grantTypesDroppedOnRead } from '../../api/manifest.ts'
import { coreModuleIds, doorId, isReservedId, pluginId } from '../../api/ids.ts'
import { retried, syncDir, writable } from '../../lib/disk.ts'
import { checkHash, parseStrict, replaceFile, withHash } from '../../lib/hashed-file.ts'

// The format this build reads and writes. A file in a later one belongs to a newer build. Boot keeps a reader for the
// format before, OLDER, whose files it writes back in this one
export const FORMAT = 3
export const OLDER = 2
// Entries in one list or map of the switches that names plugins. More than one machine runs, since each community
// plugin gets a renderer of about 70 MB
export const MAX_LISTED = 256

const text = z.string().min(1)
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/)

// A core module or an install id, so a state file written while the modules were core plugins still reads
const coreId = z.enum([...coreModuleIds, doorId])
// An id some plugin or module can hold: a core module or install id, or one the reserved list leaves to community
// plugins. The namespaces the core serves, cache included, name none
const anyPlugin = pluginId.refine(id => !isReservedId(id) || coreId.safeParse(id).success, 'an id no plugin holds')

// No entry twice, so a list reads one way
function list<T extends z.ZodType<string>>(item: T) {
  return z.array(item)
    .max(MAX_LISTED, { abort: true })
    .refine(items => new Set(items).size === items.length, 'an entry twice')
}

// No prototype, so a plugin id can't find Object's own members in place of an entry
function table<T extends object>(entries: T): T {
  return Object.assign(Object.create(null), entries)
}

// A record drops an own __proto__ key without a word, so a write would lose the entry instead of refusing the input
const noProtoKey = z.unknown().superRefine((input, ctx) => {
  if (typeof input === 'object' && input !== null && Object.hasOwn(input, '__proto__')) {
    ctx.addIssue({ code: 'custom', message: 'a __proto__ key' })
  }
})

function map<T extends z.ZodType<object>>(record: T) {
  return noProtoKey.pipe(record).transform(entries => table(entries))
}

// The human's value per limit, above the fixed value or below. A time stops at the longest delay a timer
// takes, as limit.set has it
const values = map(z.partialRecord(z.enum(limitNames), z.int().positive()).refine(
  entries => Object.entries(entries).every(([name, value]) =>
    !(timeLimitNames as readonly string[]).includes(name) || value <= MAX_TIMER_MS),
  `a time past ${MAX_TIMER_MS} ms`,
))
const limits = z.strictObject({
  all: values,
  plugins: map(z.record(anyPlugin, values).refine(
    entries => Object.keys(entries).length <= MAX_LISTED,
    `more than ${MAX_LISTED} plugins`,
  )),
})

// What each file holds, in the shape callers see. The writers take exactly this shape and add the format number
const switches = z.strictObject({
  off: list(coreId), // a core module or core plugin not named here is on, so a lost entry can't read as off
  devMode: list(anyPlugin), // load unhashed. No live reload is built
  skipVerification: z.boolean(), // core plugins only: allowUnsigned pins a folder plugin's build by its hash
  allowUnsigned: z.array(sha256Hex), // builds pinned by content hash
  confirmOff: z.boolean(), // only for changes made in the trusted window's own plugin list
  execAnyCommand: list(anyPlugin), // plugins exec runs any command for, past the declared list
  limits,
})

const plugin = z.strictObject({
  version: text,
  contentHash: sha256Hex,
  signer: text.nullable(), // null when written. Until provenance lands an entry naming one is refused
  granted: folderCapabilities, // entries are for folder plugins only, which never hold an install-only type
  class: classNumber.nullable(), // null until classified, which counts as 4
  enabled: z.boolean(), // the human's switch, which no check changes
  // Items of granted the human switched off, each as granted holds it. Left out of an entry written before the switches
  // came, which then has none off. One granted doesn't hold switches nothing off
  off: folderCapabilities.optional(),
  // Items of granted whose first use still asks for the human's Confirm, each as granted holds it. The capabilities
  // plugin names them from step 17. Left out of an entry written before first use came, which then asks for none
  firstUse: folderCapabilities.optional(),
  // Items of granted whose first use the human confirmed, each as granted holds it, so the same type with another scope
  // is another item. An item asks unless named here. Left out of an entry with none confirmed and of one written before
  // the record came, which has confirmed nothing
  confirmed: folderCapabilities.optional(),
  // A change applied while the human had the grant risk classifier switched off: class is the last one classed and
  // nothing since was classed. Left out of every other entry
  unclassed: z.literal(true).optional(),
  // A notice owed for a move up with no Confirm on screen, written with the class it is about and kept until the human
  // answers it: the class last shown, null for one never known, what moved it and the plugin whose change it was
  owed: z.strictObject({ from: classNumber.nullable(), cause: z.enum(classCauses), by: pluginId.nullable() }).optional(),
})

// Absolute by the rules of the platform the folder is on. On Windows a drive or a share: Windows reads \notes against
// whichever drive is current, which Node's isAbsolute takes as absolute
function absoluteOn(platform: string, folder: string): boolean {
  if (platform === 'win32') return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(folder)
  return path.posix.isAbsolute(folder)
}

function luoshuFor(platform: string) {
  return z.strictObject({
    folder: screenText(MAX_FOLDER_LENGTH).refine(folder => absoluteOn(platform, folder), 'not an absolute path'),
  })
}

const format = z.literal(FORMAT)
// A list an older build wrote that this one reads and drops, whatever it names
const dropped = z.array(z.unknown()).max(MAX_LISTED, { abort: true }).optional()
// recordNothing is how a file from before recording was a core module says recording is off. It is read once as
// recording in off and never written again. watchdog and leases in off are core plugins that are gone, net one that was
// never built and hidden-marks one that became a first-party plugin, each read with the id dropped and written back
// without it once, the drop recorded by boot. removed held the tombstones of the first-party plugins the human removed, which went with the first-party
// plugins, so it is read and dropped and the switches written back without it once
const droppedOff = ['watchdog', 'leases', 'net', 'hidden-marks'] as const
const switchesFields = {
  ...switches.shape, recordNothing: z.boolean().optional(), off: list(z.enum([...coreModuleIds, doorId, ...droppedOff])),
  removed: dropped,
}
const switchesFile = z.strictObject({ format, ...switchesFields })
// ui.keystream was ui.keys until the rename. An entry written then reads the item under the new name in each of its
// lists, so what the human granted, switched off or confirmed holds as it was. The entry's next write drops the old name
const oldKeys = (item: unknown) => typeof item === 'object' && item !== null && (item as { type?: unknown }).type === 'ui.keys'
const keysRenamed = (items: unknown) => (Array.isArray(items) ? items.map(item => (oldKeys(item) ? { ...item, type: 'ui.keystream' } : item)) : items)
// grantTypesDroppedOnRead left the fixed list. An entry written while one was in it reads with the item dropped from each of
// its lists, the rest kept, and is written back without it once. An item of the type with a field it never had stays
// invalid
const isRetiredGrant = (item: unknown) => typeof item === 'object' && item !== null && grantTypesDroppedOnRead.includes((item as { type?: unknown }).type as string)
  && Object.keys(item).length === 1
const grantLists = ['granted', 'off', 'firstUse', 'confirmed'] as const
const withoutRetiredGrants = (items: unknown) => (Array.isArray(items) ? items.filter(item => !isRetiredGrant(item)) : items)
const holdsRetiredGrant = (value: unknown) => typeof value === 'object' && value !== null
  && grantLists.some(list => { const items = (value as Record<string, unknown>)[list]; return Array.isArray(items) && items.some(isRetiredGrant) })
const storedCapabilities = z.preprocess(items => withoutRetiredGrants(keysRenamed(items)), folderCapabilities)
const pluginFields = {
  ...plugin.shape, granted: storedCapabilities, off: storedCapabilities.optional(), firstUse: storedCapabilities.optional(), confirmed: storedCapabilities.optional(),
}
const pluginFile = z.strictObject({ format, ...pluginFields })

// Format 2 held items and revoked labels by label on one plugin's entry (agents, revoked) and revoked labels in the
// switches while that entry was gone (revokedAgents). A pair's items now last for one run, so the reader drops them
// and reads the rest as this format. Read only at boot and written back in this format once
const switchesOlder = z.strictObject({ format: z.literal(OLDER), ...switchesFields, revokedAgents: dropped })
  .transform(({ revokedAgents, ...rest }) => ({ ...rest, format: FORMAT }))
const pluginOlder = z.strictObject({ format: z.literal(OLDER), ...pluginFields, agents: dropped, revoked: dropped })
  .transform(({ agents, revoked, ...rest }) => ({ ...rest, format: FORMAT }))

export type Switches = z.infer<typeof switches>
export type Plugin = z.infer<typeof plugin>
export type Luoshu = z.infer<ReturnType<typeof luoshuFor>>
// luoshu is null until a folder is picked
export type SecurityState = { plugins: Record<string, Plugin>, switches: Switches, luoshu: Luoshu | null }

// newer is a file in a later format, read no further and never written over
export type FileResult = 'ok' | 'absent' | 'hash-missing' | 'hash-mismatch' | 'invalid' | 'unreadable' | 'newer'
// id is the plugin and is left out when the plugins folder itself can't be listed
export type Check = {
  check: 'switches' | 'luoshu' | 'plugin-entry'
  id?: string
  result: FileResult
}

// state is what to run with. After a failed check state differs from the files and must not be written back as is.
// dropped is the ids the switches named in off that are no core plugin any more
export type Loaded = { state: SecurityState, suspect: boolean, checks: Check[], dropped: string[] }

// Loosens nothing: every core module and core plugin on, empty lists, false switches and no raised limits
export function defaultSwitches(): Switches {
  return {
    off: [],
    devMode: [],
    skipVerification: false,
    allowUnsigned: [],
    confirmOff: false,
    execAnyCommand: [],
    limits: { all: table({}), plugins: table({}) },
  }
}

export function defaultState(): SecurityState {
  return { plugins: table({}), switches: defaultSwitches(), luoshu: null }
}

// A short hold by antivirus at boot would otherwise read as unreadable and suspect
async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await retried(() => readFile(file), file, 'read')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

// The file's format number when it is a whole number, else null
function formatOf(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'format')) return null
  const found = (value as { format: unknown }).format
  return typeof found === 'number' && Number.isSafeInteger(found) ? found : null
}

// rewrite says the file was read in format 2 or holds what this build drops, so it is written back
type Read<T extends z.ZodType> = { result: FileResult, value?: z.output<T>, rewrite?: true }

// Each file stands or falls alone, with the hash checked over the raw bytes before any parsing. A later build's file
// reads as newer. A file in format 2 is read by the older schema where the kind has one. Any other format, 1 included,
// has no reader here and reads as invalid
// needsRewrite says a value that parses still holds what this build drops
async function readChecked<T extends z.ZodType>(file: string, schema: T, older?: z.ZodType, needsRewrite?: (value: unknown) => boolean): Promise<Read<T>> {
  let bytes: Buffer | null
  try {
    bytes = await readIfExists(file)
  } catch {
    return { result: 'unreadable' }
  }
  // A wiped file reads the same as a new install, threat 55
  if (bytes === null) return { result: 'absent' }
  const checked = checkHash(bytes)
  if ('result' in checked) return checked
  let value: unknown
  try {
    value = parseStrict(checked.body, z.unknown())
  } catch {
    return { result: 'invalid' }
  }
  const found = formatOf(value)
  if (found !== null && found > FORMAT) return { result: 'newer' }
  if (found === OLDER) {
    const read = (older ?? schema).safeParse(value)
    return read.success ? { result: 'ok', value: read.data as z.output<T>, rewrite: true } : { result: 'invalid' }
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) return { result: 'invalid' }
  return needsRewrite?.(value) === true ? { result: 'ok', value: parsed.data, rewrite: true } : { result: 'ok', value: parsed.data }
}

// The format number belongs to the file, not to what runs
function withoutFormat<T extends { format: typeof FORMAT }>(file: T): Omit<T, 'format'> {
  const { format, ...rest } = file
  return rest
}

// The switches as a file holds them, recordNothing from before recording was a core module read as recording in off,
// with the ids off names that are no core plugin any more and with no removed
function switchesOf(read: Omit<Switches, 'off'> & { off: string[], recordNothing?: boolean, removed?: unknown[] }): { switches: Switches, dropped: string[] } {
  const { recordNothing, removed, ...rest } = read
  const isDropped = (id: string) => (droppedOff as readonly string[]).includes(id)
  const off = rest.off.filter(id => !isDropped(id)) as Switches['off']
  if (recordNothing === true && !off.includes('recording')) off.push('recording')
  return { switches: { ...rest, off }, dropped: rest.off.filter(isDropped) }
}

// What Finder and Explorer leave in a folder the user only looked at. Never read, so they can't stand in for an entry
const osFiles = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

// Plugin ids come from file names here, so a name that is not <id>.json with a good id is reported
function sortEntryNames(names: string[]): { ids: string[]; invalid: string[] } {
  const ids = new Set<string>()
  const invalid = new Set<string>()
  for (const name of names) {
    if (name.endsWith('.tmp')) continue // what a crashed write leaves, never read
    if (osFiles.has(name.toLowerCase())) continue
    const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : null
    if (id !== null && pluginId.safeParse(id).success) ids.add(id)
    else invalid.add(id || name)
  }
  return { ids: [...ids].sort(), invalid: [...invalid].sort() }
}

// The one writer of the security state. Detect only against a program running as the user: the hash
// catches edits by anything that doesn't know hetu, not one that rewrites the hash or restores an old copy
export class StateStore {
  private readonly dir: string
  private readonly luoshu: ReturnType<typeof luoshuFor>
  private readonly luoshuFile: z.ZodType<Luoshu & { format: typeof FORMAT }>
  private readonly luoshuOlder: z.ZodType<Luoshu & { format: typeof FORMAT }>
  // Files a load found in a later format. Held for the rest of the run, so an older build never writes over a newer
  // state
  private readonly newer = new Set<string>()
  // The kinds of file the last load read in format 2 and that checked out, each written back in this format by upgrade
  private rewrite: { check: Check['check'], id?: string }[] = []
  private tail: Promise<unknown> = Promise.resolve()

  // platform gives the rules the luoshu folder must be absolute by
  constructor(dir: string, platform: string = process.platform) {
    this.dir = dir
    this.luoshu = luoshuFor(platform)
    this.luoshuFile = z.strictObject({ format, ...this.luoshu.shape })
    this.luoshuOlder = z.strictObject({ format: z.literal(OLDER), ...this.luoshu.shape }).transform(read => ({ ...read, format: FORMAT }))
  }

  private file(...parts: string[]) {
    return path.join(this.dir, 'state', ...parts)
  }

  // Overlapping calls would land in any order, and a load could read between them
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work)
    // The caller gets run and its error, the tail only waits for it so a failed write never stops the next state write
    this.tail = run.catch(() => {})
    return run
  }

  // Checked inside the queue, so a write queued behind a load meets what that load found
  private refuseNewer(file: string): void {
    if (this.newer.has(file)) throw new Error(`${path.basename(file)} is in a newer format than this build writes`)
  }

  private async put(file: string, content: object): Promise<void> {
    const bytes = withHash(Buffer.from(`${JSON.stringify({ format: FORMAT, ...content }, null, 2)}\n`))
    await this.serial(async () => {
      this.refuseNewer(file)
      await mkdir(path.dirname(file), { recursive: true })
      // A folder in the way is left for manual cleanup and the write fails closed, with the old file as it was
      await writable(file)
      await replaceFile(file, bytes)
    })
  }

  async writeSwitches(input: unknown): Promise<void> {
    await this.put(this.file('switches.json'), switches.parse(input))
  }

  async writeLuoshu(input: unknown): Promise<void> {
    await this.put(this.file('luoshu.json'), this.luoshu.parse(input))
  }

  async writePlugin(id: string, input: unknown): Promise<void> {
    const entry = plugin.parse(input)
    await this.put(this.file('plugins', `${pluginId.parse(id)}.json`), entry)
  }

  async removePlugin(id: string): Promise<void> {
    const file = this.file('plugins', `${pluginId.parse(id)}.json`)
    await this.serial(async () => {
      this.refuseNewer(file)
      // No target for the read-only check: rm deletes a read-only file by itself, and a folder throws EISDIR, no lock
      await retried(() => rm(file, { force: true }))
      await syncDir(path.dirname(file))
    })
  }

  // The bytes of the switches, the luoshu and the named plugin's entry as one digest, read in the queue so it follows
  // every write already asked for. A held security request compares it at its Confirm, so a change or an edit made
  // between the request and the click answers stale. An absent or unreadable file counts as what it is
  fingerprint(plugin: string | null): Promise<string> {
    return this.serial(async () => {
      const files = [this.file('switches.json'), this.file('luoshu.json')]
      if (plugin !== null) files.push(this.file('plugins', `${pluginId.parse(plugin)}.json`))
      const digest = createHash('sha256')
      for (const file of files) {
        const bytes = await readFile(file).then(read => createHash('sha256').update(read).digest('hex'), (err: NodeJS.ErrnoException) => err.code === 'ENOENT' ? 'absent' : 'unreadable')
        digest.update(`${bytes}
`)
      }
      return digest.digest('hex')
    })
  }

  // Never writes: a bad file stays as found until the next write of the same file, one in format 2 until upgrade
  load(): Promise<Loaded> {
    return this.serial(() => this.read())
  }

  // Each file the last load read in format 2 or with ids it dropped written back in this format from the state that
  // load gave, once. One whose write fails stays as it was and is read the same way at the next start. Gives back each file with the
  // error code of a write that failed
  async upgrade(state: SecurityState): Promise<{ check: Check['check'], id?: string, error?: string }[]> {
    const done: { check: Check['check'], id?: string, error?: string }[] = []
    for (const one of this.rewrite.splice(0)) {
      try {
        if (one.check === 'switches') await this.writeSwitches(state.switches)
        else if (one.check === 'luoshu' && state.luoshu !== null) await this.writeLuoshu(state.luoshu)
        else if (one.check === 'plugin-entry' && one.id !== undefined && state.plugins[one.id] !== undefined) await this.writePlugin(one.id, state.plugins[one.id])
        else continue
        done.push(one)
      } catch (err) {
        done.push({ ...one, error: (err as NodeJS.ErrnoException).code ?? 'unknown' })
      }
    }
    return done
  }

  private async checkFile<T extends z.ZodType>(file: string, schema: T, older?: z.ZodType, needsRewrite?: (value: unknown) => boolean): Promise<Read<T>> {
    const read = await readChecked(file, schema, older, needsRewrite)
    if (read.result === 'newer') this.newer.add(file)
    return read
  }

  private async read(): Promise<Loaded> {
    const state = defaultState()
    const checks: Check[] = []
    this.rewrite = []

    // A bad or missing switches file never touches the luoshu and a bad luoshu file never touches the switches
    const switchesRead = await this.checkFile(this.file('switches.json'), switchesFile, switchesOlder)
    checks.push({ check: 'switches', result: switchesRead.result })
    let dropped: string[] = []
    if (switchesRead.value) ({ switches: state.switches, dropped } = switchesOf(withoutFormat(switchesRead.value)))
    if (switchesRead.rewrite === true || dropped.length > 0 || switchesRead.value?.removed !== undefined) this.rewrite.push({ check: 'switches' })

    // Absent is a luoshu not picked yet
    const luoshuRead = await this.checkFile(this.file('luoshu.json'), this.luoshuFile, this.luoshuOlder)
    checks.push({ check: 'luoshu', result: luoshuRead.result })
    if (luoshuRead.rewrite === true) this.rewrite.push({ check: 'luoshu' })
    if (luoshuRead.value) state.luoshu = withoutFormat(luoshuRead.value)

    await this.readPlugins(state, checks)

    // A newer file is a newer build's state under an older build, which the banner shows, not tampering
    const suspect = checks.some(c => c.result !== 'ok' && c.result !== 'absent' && c.result !== 'newer')
    return { state, suspect, checks, dropped }
  }

  // Entries only. The plugin files check is the plugins manager's, which reads the bytes that run, so nothing here changes
  // enabled
  private async readPlugins(state: SecurityState, checks: Check[]): Promise<void> {
    let names: string[] = []
    try {
      names = await readdir(this.file('plugins'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') checks.push({ check: 'plugin-entry', result: 'unreadable' })
    }
    const { ids, invalid } = sortEntryNames(names)
    for (const id of invalid) checks.push({ check: 'plugin-entry', id, result: 'invalid' })
    for (const id of ids) {
      const read = await this.checkFile(this.file('plugins', `${id}.json`), pluginFile, pluginOlder, holdsRetiredGrant)
      checks.push({ check: 'plugin-entry', id, result: read.result })
      if (read.rewrite === true) this.rewrite.push({ check: 'plugin-entry', id })
      // With no valid entry there is no hash to check the code against, so the plugin is left out
      if (read.value) state.plugins[id] = withoutFormat(read.value)
    }
  }
}
