// One tier 0 instance: the driven build on a data folder and a notes folder of its own, the shipped plugins of a
// profile in it, launched out of the person's way, traced, quit and recorded. The record says only what happened
import { type ChildProcess, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright'
import type { TestContext } from 'vitest'
import { INPUT_DELAY_MS } from '../../api/trusted.ts'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { classes } from '../../backend/policy/grant-risk-classifier/decide.ts'
import { executableIn } from '../../build/package.ts'
import { unpackZip } from '../../backend/plugins-manager/unpack.ts'
import { quiet, stubPicker, type Quieted } from '../drive.ts'
import { writeApproved } from '../plugins-manager-fakes.ts'
import { pollUntil } from '../poll-until.ts'
import { APP_STARTED, CORE_ANSWER, DRIVEN_TEST, SETTLED, WINDOW_PAINTED } from '../waits.ts'
import { makeZip } from '../zip-maker.ts'
import { click, detachDebuggers, drag, Dropped, keys, press, readFocus, ROUTES, typeThroughMain, watchInput, type Clicked, type ClickOptions, type Dragged, type DragOptions, type Focus } from './input.ts'
import { logged, type Logged, type Stamp } from './log.ts'
import { takeLock } from './lock.ts'
import { seed } from './seed.ts'
import { waitForMemory } from './memory.ts'
import { killTree } from './processes.ts'
import { askQuit, quitReached } from './quit-reached.ts'
import { reachedWords, startTimes, watchStarts, type Starts, type StartTime } from './start-reached.ts'
import { drivenOutDir, filesUnder, pluginsProvenance, readBuildStamp, sha256Of, type BuildStamp, type PluginsProvenance } from './provenance.ts'

export const repo = path.join(import.meta.dirname, '..', '..', '..')

// Below this much memory free, a new Electron and its renderers would push the machine into swap
export const MIN_FREE_GB = 1.5

export const pluginsDir = () => process.env.HETU_PLUGINS_DIR ?? path.join(os.homedir(), 'code', 'hetu-plugins')
export const pluginsZip = () => process.env.HETU_PLUGINS_ZIP ?? path.join(pluginsDir(), 'release', 'hetu-plugins.zip')
// Where npm run tier0 packs and stamps the driven build
export const drivenOut = () => path.join(repo, 'dist-package', 'driven')
export const drivenApp = () => executableIn(drivenOutDir(drivenOut()))

// Which shipped plugins an instance holds. Every one but mcp by default, since mcp binds the door's fixed port and
// pipe and two instances holding it clash. A profile with mcp runs one at a time
export type Profile = { name: string, plugins: 'all-but-mcp' | readonly string[] }
export const profiles = {
  shipped: { name: 'shipped', plugins: 'all-but-mcp' },
  door: { name: 'door', plugins: ['file-explorer', 'mcp'] },
  bare: { name: 'bare', plugins: [] },
} as const satisfies Record<string, Profile>
// How long a start waits for memory: an instance running is at most a start away from its editor and gives its memory
// back when its test ends, so the limit is a start. A start that waits it out is skipped for memory
export const memoryWait = (waits: { APP_STARTED: number }) => waits.APP_STARTED
export const MEMORY_WAIT = memoryWait({ APP_STARTED })
// How long a start waits for the door lock and for the start lock, both inside the test's limit with a start left in it,
// so the lock's own message shows first and vitest's timeout message never does. The room is the limit less that start,
// shared as: the door wait is half the room (the door lock is taken first and only by a profile holding the door), and
// the start queue wait is what the queue ahead needs, the two instances ahead each holding the lock a start and one
// holder's memory wait on top, but no more than the room the door wait left. On the local values that is 45 s and 90 s,
// on CI 75 s and 150 s, where the queue's own need of 270 s is cut to the room
export const lockWaits = (waits: { APP_STARTED: number, DRIVEN_TEST: number }, doorWaited = 0) => {
  const room = waits.DRIVEN_TEST - waits.APP_STARTED
  return { door: room / 2, queue: Math.min(2 * waits.APP_STARTED + memoryWait(waits), room - doorWaited) }
}
export const DOOR_WAIT = lockWaits({ APP_STARTED, DRIVEN_TEST }).door
export const START_QUEUE_WAIT = lockWaits({ APP_STARTED, DRIVEN_TEST }).queue
// How long a quit may take before it counts as hung and the app is killed. It bounds a quit, which is a few seconds
// of work, not a start. A slow quit on a loaded machine is a finding for the timing lane and is not loosened for
export const QUIT_HANG = 20_000
// What a run whose quit hung fails with, once its app is killed. A public log prints it up to how far the quit got
export const hungQuit = (reached: string, last: string) => new Error(`the quit took over ${QUIT_HANG / 1000} s and the app was killed: ${reached}. The log's last records: ${last}`)

// Playwright's close() asks main for app.quit() and waits for the process to exit with no limit of its own, so a quit
// that hangs would hold it forever. It gets SETTLED, then the app is killed
export async function closeOrKill(app: ElectronApplication, child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = await Promise.race([app.close().then(() => true, () => true), sleep(SETTLED).then(() => false)])
  if (!closed) await killTree(child)
}

export const isSerial = (ids: readonly string[]) => ids.includes('mcp')

// How the plugins get in: written approved before the start, as after their Confirm, or installed through the trusted
// window's own install flow
export type Route = 'approved' | 'install'

// Locks every tier 0 process sees. Starts go one at a time, so each reads free memory after the instance before it
// is up, and the door is held by one instance at a time. Both waits end before the test's own timeout. They sit in
// the user's own cache folder, not the shared temp folder, where another user could make the lock first
const LOCKS = path.join(os.homedir(), '.cache', 'hetu-tier0')
export const START_LOCK = path.join(LOCKS, 'start.lock')
const DOOR_LOCK = path.join(LOCKS, 'door.lock')

export async function runFacts() {
  const stamp = await readBuildStamp(drivenOut())
  const plugins = await pluginsProvenance(pluginsDir(), pluginsZip())
  // A run on a zip that isn't the checkout's own build proves nothing about the plugins the pin names, so it stops
  // here instead of passing on old plugins
  if (!plugins.consistent) throw new Error(staleZip(plugins))
  return {
    build: { ...stamp, app: drivenApp() },
    os: { platform: process.platform, release: os.release(), arch: process.arch },
    plugins,
  }
}

// What makes a plugins zip not the checkout's own build, and how to rebuild it
export function staleZip(plugins: PluginsProvenance): string {
  const why = [
    plugins.sums === 'missing' ? 'no SHA256SUMS names it' : null,
    plugins.builtFiles === 'differ' ? 'its files differ from the checkout\x27s built ones' : null,
    plugins.newerThanTree ? null : 'a file the checkout tracks is newer than it',
    plugins.dirty ? 'the checkout has changes' : null,
  ].filter(each => each !== null)
  return `${plugins.zip} is not a build of ${plugins.commit.slice(0, 7)}: ${why.join(', ')}. Run npm run pack in the plugins checkout`
}
export type RunFacts = { build: BuildStamp & { app: string }, os: { platform: string, release: string, arch: string }, plugins: PluginsProvenance }

export type Options = {
  profile?: Profile
  route?: Route
  // Files of a notes folder written fresh for this instance, else an empty one
  notes?: Record<string, string>
  // Test plugins beside the shipped ones, each a built folder by its id, written approved as the shipped ones are.
  // The approved route only, and the record names them
  tests?: Record<string, string>
  // The seed's notes folder written fresh for this instance, before any notes given
  seeded?: boolean
  // The data and notes folders an instance quit earlier in the test left, so this one starts as after a restart. Its
  // folders are kept until the test ends, the earlier instance's cleanup removing them. Nothing is written to them, so
  // it takes no notes, seed or install route
  after?: Pick<Instance, 'data' | 'notes'>
  // A first run: no notes folder picked and, on the install route, the zip left for the test to install, so the
  // startup flow's own steps are what the test drives
  firstRun?: boolean
  // The run's facts when a caller already read them, so a run of many instances hashes the zip once
  facts?: RunFacts
  // Stand-ins for the memory reading and how long to wait for memory, for the gate's own test
  free?: () => number
  memoryWaitMs?: number
  // A shorter QUIT_HANG, for the test of a quit that hangs
  quitHangMs?: number
}

export type RunRecord = {
  instance: string
  profile: string
  serial: boolean
  build: RunFacts['build']
  os: RunFacts['os']
  // The input routes this instance was driven through, each once a call through it worked
  input: string[]
  // Each click through main's route: the window, where it was meant on the page and where main heard it
  presses: { url: string, intended: { x: number, y: number }, heard: { x: number, y: number } }[]
  // What the harness did to the app beyond input, each a step a person's run doesn't take
  harness: string[]
  // What a page's focus reads as at the quit: emulated when the editor page has it and no window does natively
  focus: 'emulated' | 'native' | 'none' | 'unknown'
  quiet: Quieted
  plugins: PluginsProvenance & { ids: string[], tests: string[], folders: string[], installed: { route: Route, zip: string, sha256: string } }
  launchMs: number
  // How long each plugin took to start, for the run's report
  starts: StartTime[]
  quitMs: number | null
  exitCode: number | null
  trace: string | null
}

export type Instance = {
  app: ElectronApplication
  folder: string
  data: string
  notes: string
  ids: string[]
  // The zip the install route picks
  zip: string
  editor(): Promise<Page>
  trusted(): Promise<Page>
  // A click through main's input route, which main heard and the target got, answering where main heard it
  click(target: Locator, options?: ClickOptions): Promise<Clicked>
  // A drag from the middle of a target in the page by delta through sendInputEvent, never one inside a plugin frame
  drag(target: Locator, delta: { x: number, y: number }, options?: DragOptions): Promise<Dragged>
  // Text typed and a chord pressed in a page's window through main's before-input-event
  keys(page: Page, text: string): Promise<void>
  press(page: Page, chord: string): Promise<void>
  // Keys into the frame holding focus in a window, the editor's by default, through main's handler, answering where
  // main dropped one
  frameKeys(typed: string | readonly string[], gap?: number, page?: Page): Promise<number[]>
  // Names a route a test drove the instance through itself, such as Playwright's own input, for the record
  usedInput(route: string): void
  // Names a step the harness took beyond input, such as an emitted show, for the record
  harnessed(step: string): void
  focus(): Promise<Focus>
  // How far a plugin got since the launch, for the failure of a wait on its window or worker
  reached(id: string): Promise<string>
  // Main's open dialog answering with picked from now on. focusTrusted as a real picker's close does
  picker(picked: string | null, options?: { focusTrusted?: boolean }): Promise<void>
  // Once hetu's process has ended and closed its pipes, after a quit the run asked for through its own keys
  ended(): Promise<void>
  quit(): Promise<RunRecord>
}

// Starts an instance inside a test. Its cleanup is set before anything else can fail: the app quit, the locks freed,
// a passed instance's folders removed and a failed one's trace and folders kept. Under the memory floor it waits, then
// skips the test saying so
export async function start(context: TestContext, options: Options = {}): Promise<Instance> {
  if (options.after !== undefined && (options.notes !== undefined || options.seeded === true || options.route === 'install')) {
    throw new Error('an instance started after another takes its folders as they are: no notes, seed or install route')
  }
  const profile = options.profile ?? profiles.shipped
  const kept = process.env.HETU_TIER0_RUN || undefined
  const folder = await mkdtemp(kept === undefined ? path.join(os.tmpdir(), `hetu-tier0-${profile.name}-`) : path.join(kept, `${profile.name}-`))
  const data = options.after?.data ?? path.join(folder, 'data')
  const notes = options.after?.notes ?? path.join(folder, 'notes')
  const unpacked = path.join(folder, 'unpacked')
  const tracePath = path.join(folder, 'trace.zip')
  const held: { close: (() => Promise<void>) | null, quit: (() => Promise<RunRecord>) | null, releases: (() => Promise<void>)[] } = { close: null, quit: null, releases: [] }
  context.onTestFinished(async ({ task }) => {
    let state = task.result?.state
    try {
      if (held.quit !== null) await held.quit()
      else await held.close?.()
    } catch (err) {
      // A quit that hung here fails the test, so what it left is kept
      state = 'fail'
      throw err
    } finally {
      for (const release of held.releases.splice(0)) await release()
      await rm(unpacked, { recursive: true, force: true })
      if (state === 'fail') {
        const shared = options.after === undefined ? '' : `, its data in ${data} and its notes in ${notes}`
        console.warn(`tier 0 kept the failed instance's trace and folders in ${folder}${shared}`)
      }
      else if (kept === undefined) await rm(folder, { recursive: true, force: true, maxRetries: 5 })
      else {
        for (const done of [tracePath, data, notes, path.join(folder, 'profile.zip'), path.join(folder, 'broken.zip')]) await rm(done, { recursive: true, force: true, maxRetries: 5 })
        const recorded = path.join(folder, 'record.json')
        const record = await readFile(recorded, 'utf8').then(text => JSON.parse(text) as RunRecord, () => null)
        if (record !== null) await writeFile(recorded, `${JSON.stringify({ ...record, trace: null }, null, 2)}\n`)
      }
    }
  })

  // The door lock goes first, so a test waiting on the door holds no start lock and the starts behind it go on. Whether
  // the profile holds the door is known from its plugin list, before the zip is read
  const serial = profile.plugins !== 'all-but-mcp' && isSerial(profile.plugins)
  const doorFrom = Date.now()
  if (serial) held.releases.push(await takeLock(DOOR_LOCK, { signal: context.signal, ms: DOOR_WAIT }))
  const releaseStart = await takeLock(START_LOCK, { signal: context.signal, ms: lockWaits({ APP_STARTED, DRIVEN_TEST }, Date.now() - doorFrom).queue })
  held.releases.push(releaseStart)
  const memory = await waitForMemory({ free: options.free, floor: MIN_FREE_GB, waitMs: options.memoryWaitMs ?? MEMORY_WAIT })
  if (!memory.ok) {
    const reason = `skipped for memory: ${memory.free.toFixed(2)} GB free, under the ${MIN_FREE_GB} GB an instance needs`
    await writeFile(path.join(folder, 'skipped.json'), `${JSON.stringify({ reason }, null, 2)}\n`)
    context.skip(reason)
  }

  const facts = options.facts ?? await runFacts()
  const route = options.route ?? 'approved'
  const tests = options.tests ?? {}
  if (route !== 'approved' && Object.keys(tests).length > 0) throw new Error('test plugins go in on the approved route only')
  await mkdir(unpacked)
  const staged = await unpackZip(await readFile(facts.plugins.zip), unpacked)
  if (staged.problem !== null) throw new Error(`the plugin zip didn't unpack: ${staged.problem}`)
  const inZip = (await readdir(unpacked)).sort()
  const ids = profile.plugins === 'all-but-mcp' ? inZip.filter(id => id !== 'mcp') : [...profile.plugins].sort()
  const missing = ids.filter(id => !inZip.includes(id))
  if (missing.length > 0) throw new Error(`the plugin zip has no ${missing.join(', ')}`)
  // The zip an install route picks: the shipped one, or one of the profile's plugins alone when it leaves some out
  let installed = { route, zip: facts.plugins.zip, sha256: facts.plugins.sha256 }
  if (route === 'install' && ids.length < inZip.length) {
    const zip = path.join(folder, 'profile.zip')
    const entries = []
    for (const id of ids) for (const file of await filesUnder(path.join(unpacked, id))) entries.push({ name: `${id}/${file}`, data: await readFile(path.join(unpacked, id, file)) })
    await writeFile(zip, makeZip(entries))
    installed = { route, zip, sha256: await sha256Of(zip) }
  }

  if (options.after === undefined) {
    await mkdir(notes, { recursive: true })
    if (options.seeded === true) await seed(notes)
    for (const [name, text] of Object.entries(options.notes ?? {})) {
      await mkdir(path.dirname(path.join(notes, name)), { recursive: true })
      await writeFile(path.join(notes, name), text)
    }
    const store = new StateStore(data)
    await store.writeSwitches(defaultSwitches())
    if (options.firstRun !== true) await store.writeLuoshu({ folder: notes })
    if (route === 'approved') await writeShipped(store, data, new Map([...ids.map(id => [id, path.join(unpacked, id)] as const), ...Object.entries(tests)]))
  }

  const input = new Set<string>()
  const harness: string[] = []
  const presses: RunRecord['presses'] = []
  let tracing = false
  let record: RunRecord | null = null
  let failed: Error | null = null
  const begun = Date.now()
  // A restart of the same data folder finds the core.ready records of the runs before it
  const before = await logged(data)
  const app = await electron.launch({ executablePath: facts.build.app, args: [], env: { ...processEnv(), HETU_DATA_DIR: data, HETU_QUIET_WINDOWS: 'hidden' } })
  // Playwright's own limits for an action on a page and for a page load, for every window the app opens, from the wait
  // constants. The default holds the slowest common wait, a window or a plugin's frame starting, so it is the window
  // limit. A wait on a thing drawn passes DRAWN itself
  app.context().setDefaultTimeout(WINDOW_PAINTED)
  app.context().setDefaultNavigationTimeout(WINDOW_PAINTED)
  // Held from the start, since Playwright lets go of its handle once the app is gone
  const child = app.process()
  held.close = () => closeOrKill(app, child)
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const launched = Date.now()
  const starts = watchStarts(app)
  held.releases.push(async () => starts.stop())
  // The first call into main, before anything can bring a window forward
  const quieted = await quiet(app)
  await watchDelays(app)
  await watchInput(app)

  held.quit = async () => {
    // A hang the test caught is told again, so its cleanup fails the test
    if (failed !== null) throw failed
    if (record !== null) return record
    const limit = options.quitHangMs ?? QUIT_HANG
    let focus: RunRecord['focus'] = 'unknown'
    let quitMs: number | null = null
    let exitCode: number | null = null
    let trace: string | null = null
    let hung = false
    let asked = 0
    try {
      // A run that quit hetu as a person does, with its keys, finds the process gone, which says how it ended. Nothing
      // is left to read focus or a trace from
      if (child.exitCode !== null || child.signalCode !== null) {
        await closed
        exitCode = child.exitCode
      } else {
        const readied = async () => {
          focus = await focusNow(app).catch(() => 'unknown' as const)
          await detachDebuggers(app).catch(() => {
            // A main already gone has no debugger left to let go of
          })
          if (tracing) {
            trace = await app.context().tracing.stop({ path: tracePath }).then(() => tracePath, (err: unknown) => {
              console.warn(`tier 0 lost the trace: ${String(err)}`)
              return null
            })
          }
        }
        // A main already stuck answers none of these, so the quit is asked for all the same
        if (await Promise.race([readied(), sleep(limit).then(() => 'stuck')]) === 'stuck') console.warn(`tier 0 asked for the quit without the focus or the trace, not read within ${limit / 1000} s`)
        const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
        asked = Date.now()
        // The quit can take main down before its answer comes, and a stuck main never answers
        void askQuit(app, data).catch(() => {})
        const ended = await Promise.race([exited, sleep(limit).then(() => 'hung' as const)])
        hung = ended === 'hung'
        if (ended === 'hung') await killTree(child)
        else [quitMs, exitCode] = [Date.now() - asked, ended]
        await Promise.race([closed, sleep(CORE_ANSWER)])
      }
    } finally {
      const folders = (await readdir(path.join(data, 'plugins'), { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
      record = {
        instance: path.basename(folder), profile: profile.name, serial: isSerial(ids), build: facts.build, os: facts.os,
        input: [...input].sort(), presses, harness, focus, quiet: quieted, plugins: { ...facts.plugins, ids, tests: Object.keys(tests).sort(), folders, installed },
        launchMs: launched - begun, starts: startTimes((await logged(data).catch(() => [])).slice(before.length)), quitMs, exitCode, trace,
      }
      await writeFile(path.join(folder, 'record.json'), `${JSON.stringify(record, null, 2)}\n`)
    }
    if (hung) {
      failed = hungQuit(await quitReached(data, begun, asked), await logged(data).then(records => records.slice(-6).map(each => each.event).join(', '), () => 'not read'))
      throw failed
    }
    return record
  }
  await app.context().tracing.start({ screenshots: true, snapshots: true })
  tracing = true

  const instance: Instance = {
    app, folder, data, notes, ids, zip: installed.zip,
    editor: async () => {
      const page = await pageAt(app, 'hetu://editor/')
      await until(async () => (await visibleUrls(app)).includes('hetu://editor/'), 'the editor window to show', WINDOW_PAINTED)
      return page
    },
    trusted: async () => {
      const page = await pageAt(app, 'hetu://trusted/')
      if (!await showUnseen(app)) harness.push(EMITTED_SHOW)
      return page
    },
    click: async (target, options) => {
      const url = target.page().url()
      const clicked = await click(app, target, undefined, options)
      input.add(ROUTES.mouse)
      presses.push({ url, intended: clicked.intended, heard: clicked.page })
      return clicked
    },
    drag: async (target, delta, options) => {
      const dragged = await drag(app, target, delta, options)
      input.add(ROUTES.drag)
      return dragged
    },
    keys: async (page, text) => {
      await keys(app, page, text)
      input.add(ROUTES.keys)
    },
    press: async (page, chord) => {
      await press(app, page, chord)
      input.add(ROUTES.keys)
    },
    frameKeys: async (typed, gap = 20, page) => {
      const dropped = await typeThroughMain(app, typed, gap, page)
      input.add(ROUTES.frameKeys)
      return dropped
    },
    usedInput: route => void input.add(route),
    harnessed: step => void harness.push(step),
    focus: () => readFocus(app),
    reached: async id => reachedWords((await logged(data)).slice(before.length), [id], starts),
    picker: async (picked, pick = {}) => {
      await stubPicker(app, picked, pick)
      if (pick.focusTrusted === true) harness.push(PICKER_FOCUS)
    },
    ended: () => closed,
    quit: () => held.quit!(),
  }
  // The next start reads free memory with this instance up. The editor shows once the core modules are up while the
  // plugins keep starting behind it, their views drawing nothing until each started, so a test starts once this launch
  // logged core.ready, every plugin's start over, and each plugin it holds logged plugin.started
  await instance.editor()
  await until(async () => readyCount(await logged(data)) > readyCount(before), 'core.ready in the event log', APP_STARTED)
  await releaseStart()
  // A first run on the install route leaves the install to the test
  const leftToTest = route === 'install' && options.firstRun === true
  if (route === 'install' && !leftToTest) await installThroughTrusted(instance, installed.zip, ids)
  // Installed after core.ready, a plugin may still take all of its readyMs, which SETTLED is under
  if (!leftToTest) await pluginsStarted(data, [...ids, ...Object.keys(tests)], before, starts, route === 'install' ? APP_STARTED : SETTLED)
  return instance
}

// The shipped plugins and any test plugins, each a built folder by its id, copied into the plugin folder and written
// approved, each with the class and first-use items the grant risk classifier gives it beside the others and its write
// grants confirmed, as the human's Confirm at install and at first use leave them. A class the classifier wouldn't give
// is moved by the pass at start, which raises a request a test's next Confirm could answer
async function writeShipped(store: StateStore, data: string, folders: ReadonlyMap<string, string>): Promise<void> {
  const ids = [...folders.keys()]
  const manifests = new Map<string, { version: string, capabilities: Capability[] }>()
  for (const [id, from] of folders) manifests.set(id, JSON.parse(await readFile(path.join(from, 'hetu-plugin.json'), 'utf8')))
  const stored = { class: null, firstUse: [], unclassed: false, owed: null }
  const answer = classes({ cause: 'start', change: null, confirm: false, plugins: ids.map(id => ({ id, granted: manifests.get(id)!.capabilities, stored })) })
  for (const [id, from] of folders) {
    const root = path.join(data, 'plugins', id)
    await cp(from, root, { recursive: true })
    const { version, capabilities } = manifests.get(id)!
    const verdict = answer.plugins.find(each => each.id === id)!
    const writes = capabilities.filter(grant => grant.type === 'luoshu.write')
    const firstUse = verdict.firstUse.filter(item => item.type !== 'luoshu.write')
    await writeApproved(store, id, root, { granted: capabilities, version, class: verdict.class, firstUse, confirmed: writes })
  }
}

// When main restarts each window's input delay: on show, on focus and on a load, as the trusted window's delay does.
// A window open before this ran counts from now but is not marked as seen, since its show may never have come
const watchDelays = (app: ElectronApplication) => app.evaluate(({ app, BrowserWindow }) => {
  const restarts = new Map<number, number>()
  const seen = new Set<number>()
  const focused = new Set<number>()
  Object.assign(globalThis, { tier0Restarts: restarts, tier0Seen: seen, tier0Focused: focused })
  const watch = (window: InstanceType<typeof BrowserWindow>) => {
    restarts.set(window.id, Date.now())
    const mark = () => {
      restarts.set(window.id, Date.now())
      seen.add(window.id)
    }
    window.on('show', mark)
    window.on('focus', mark)
    window.on('focus', () => focused.add(window.id))
    // The trusted window's own listener for a load comes after the first load started, so that one restarts nothing
    window.webContents.on('did-start-loading', () => restarts.set(window.id, Date.now()))
  }
  for (const window of BrowserWindow.getAllWindows()) watch(window)
  app.on('browser-window-created', (_event, window) => watch(window))
})

// Waits until main's input delay on the window showing url has run out, read from main's own restarts
export async function armed(app: ElectronApplication, url: string): Promise<void> {
  const left = await app.evaluate(({ BrowserWindow }, [url, delay]) => {
    const window = BrowserWindow.getAllWindows().find(found => found.webContents.getURL() === url)
    const at = window === undefined ? undefined : (globalThis as unknown as { tier0Restarts: Map<number, number> }).tier0Restarts.get(window.id)
    return at === undefined ? delay : Math.max(0, at + delay - Date.now())
  }, [url, INPUT_DELAY_MS + 100] as const)
  if (left > 0) await sleep(left)
}

// Presses through main's route once main's delay on the page's window has run out, then waits for what it does. A
// press main dropped is pressed again at once. A press the button got with nothing shown in SETTLED is pressed again,
// and any other failure of the click stops the install naming its cause
export async function pressUntil(instance: Instance, page: Page, target: Locator, done: () => Promise<boolean>, what: string): Promise<void> {
  for (let presses = 0; !(await done()); presses++) {
    if (presses === 3) throw new Error(`pressed 3 times and never saw ${what}. The page shows: ${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600)}`)
    await armed(instance.app, page.url())
    try {
      await instance.click(target)
    } catch (err) {
      if (err instanceof Dropped) continue
      throw err
    }
    await until(done, what, SETTLED).catch(() => {
      // Not shown in SETTLED: the loop presses again
    })
  }
}

// Ticks each plugin found that waits for the human's own tick, which only class 4 does, once the box's delay let it go
export async function tickClass4(trusted: Page, press: (tick: Locator) => Promise<void>): Promise<void> {
  const box = trusted.locator('section.installing')
  await until(() => box.getByRole('checkbox').first().isEnabled(), 'the plugins found let go by the page')
  const unticked = box.locator('fieldset').filter({ has: trusted.getByRole('checkbox', { checked: false }) })
  for (let left = await unticked.count(); left > 0; left--) {
    const row = await unticked.first().innerText()
    if (!/\bclass 4\b/i.test(row)) throw new Error(`a plugin under class 4 was found unticked: ${row}`)
    const tick = box.locator(`[data-key="${await unticked.first().getByRole('checkbox').getAttribute('data-key')}"]`)
    await press(tick)
    await until(async () => await unticked.count() === left - 1, 'the plugin ticked')
  }
}

// The trusted window's install: Plugins and security, Install from a zip through the picker, class 4 ticked, Install,
// then the Confirm
async function installThroughTrusted(instance: Instance, zip: string, ids: readonly string[]): Promise<void> {
  const { app } = instance
  const editor = await instance.editor()
  await instance.picker(zip)
  await instance.click(editor.getByRole('button', { name: 'Plugins and security' }))
  const trusted = await instance.trusted()
  const install = trusted.locator('section.installing').getByRole('button', { name: 'Install', exact: true })
  await pressUntil(instance, trusted, trusted.getByRole('button', { name: 'Install from a zip' }).first(), async () => await install.count() === 1, 'the plugins found in the zip')
  await tickClass4(trusted, tick => pressUntil(instance, trusted, tick, () => tick.isChecked(), 'the plugin ticked'))
  const confirm = trusted.getByRole('button', { name: 'Confirm', exact: true }).first()
  await pressUntil(instance, trusted, install, async () => await confirm.count() === 1, 'the install Confirm')
  const installed = async () => (await readdir(path.join(instance.data, 'plugins')).catch(() => [])).filter(id => ids.includes(id)).length === ids.length
  await pressUntil(instance, trusted, confirm, installed, 'the plugins installed')
}

// A hidden trusted window is shown with neither a show nor a focus event, and a press's focus() gives no focus event
// under the activation policy, so its delay never starts, every press is dropped and main counts no request's second.
// What a person's run gets is emitted from main as a test first asks for the window, and the record says so. Answers
// whether the window had both of its own
export const EMITTED_SHOW = 'emitted show and focus on the trusted window, which had not had both'
// What the picker stub with focusTrusted does on each answer, recorded each time it is set so
export const PICKER_FOCUS = 'the picker stub emits focus on the trusted window before it answers, as a real picker\'s close does'
const showUnseen = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows().find(found => found.webContents.getURL() === 'hetu://trusted/')!
  const { tier0Seen, tier0Focused } = globalThis as unknown as { tier0Seen: Set<number>, tier0Focused: Set<number> }
  if (tier0Focused.has(window.id)) return true
  if (!tier0Seen.has(window.id)) window.emit('show')
  window.emit('focus')
  return false
})

// Whether the editor page has focus and whether any window has it natively
async function focusNow(app: ElectronApplication): Promise<RunRecord['focus']> {
  const native = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isFocused()))
  if (native) return 'native'
  const page = app.windows().find(found => found.url() === 'hetu://editor/')
  return page !== undefined && await page.evaluate(() => document.hasFocus()) ? 'emulated' : 'none'
}

// Watches which app is frontmost, every 100 ms through the OS, so a run can say hetu never took the person's focus.
// macOS only, elsewhere it watches nothing. watching resolves at its first sample, since osascript can take seconds to
// start
export function watchFrontmost(): { watching: Promise<void>, stop(): Promise<{ samples: number, pids: number[] }> } {
  if (process.platform !== 'darwin') return { watching: Promise.resolve(), stop: async () => ({ samples: 0, pids: [] }) }
  const script = `ObjC.import('AppKit')
function run() {
  for (;;) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
    console.log($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier)
  }
}`
  // JXA's console.log writes to stderr
  const poll = spawn('osascript', ['-l', 'JavaScript', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] })
  let text = ''
  const watching = new Promise<void>((resolve, reject) => {
    poll.stderr.on('data', chunk => {
      text += String(chunk)
      if (/^\d+$/m.test(text)) resolve()
    })
    poll.once('exit', () => reject(new Error('the frontmost watch ended before its first sample')))
  })
  return {
    watching,
    stop: async () => {
      poll.kill()
      await new Promise(resolve => poll.once('exit', resolve))
      const pids = text.split('\n').filter(line => /^\d+$/.test(line)).map(Number)
      return { samples: pids.length, pids: [...new Set(pids)] }
    },
  }
}

export const processEnv = () => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const readyCount = (records: readonly Logged[]) => records.filter(record => record.event === 'core.ready').length

const startsOf = (records: readonly Logged[], id: string) => records.filter(record => record.event === 'plugin.started' && record.plugin === id).length

// Waits until each of ids has logged plugin.started since before, the log as read ahead of the launch. core.ready is
// logged over a plugin that failed to start too, and on the install route before any plugin is in, so neither it nor
// the plugin folders say which plugins run. The failure says how far each one missing got. A public log prints it, so it
// holds ids, hetu's own codes and plain words only
export async function pluginsStarted(data: string, ids: readonly string[], before: readonly Logged[], starts: Pick<Starts, 'worker' | 'stoodStill'>, ms = SETTLED): Promise<void> {
  let missing = ids
  let records: readonly (Logged & Stamp)[] = []
  await until(async () => {
    const now = await logged(data)
    records = now.slice(before.length)
    missing = ids.filter(id => startsOf(now, id) <= startsOf(before, id))
    return missing.length === 0
  }, 'every plugin to start', ms).catch((err: Error) => {
    throw new Error(`${err.message}, not started ${reachedWords(records, missing, starts)}`, { cause: err })
  })
}

// Waits until check holds, SETTLED by default (it was 30 s). A failure names what it waited for and the limit. A wait for an
// app's start passes APP_STARTED and one for a frame or window to load passes WINDOW_PAINTED, which SETTLED is under
export const until = (check: () => Promise<boolean> | boolean, what: string, ms = SETTLED): Promise<void> => pollUntil(check, { timeout: ms, interval: 50, what })

export async function pageAt(app: ElectronApplication, url: string): Promise<Page> {
  let found: Page | undefined
  await until(() => (found = app.windows().find(page => page.url() === url)) !== undefined, url, WINDOW_PAINTED)
  await found!.waitForLoadState()
  return found!
}

const visibleUrls = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().filter(window => window.isVisible()).map(window => window.webContents.getURL()))
