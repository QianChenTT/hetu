import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron as electron, type ElectronApplication, type Page, type Worker } from 'playwright'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { defaultSwitches, StateStore, type Switches } from '../../backend/boot/state.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { quiet, standIns } from '../drive.ts'
import { assertBuilt } from './built.ts'
import { namePattern } from '../drawn-name.ts'
import { pollUntil } from '../poll-until.ts'
import { APP_STARTED, SETTLED, WINDOW_PAINTED } from '../waits.ts'

export const repo = path.join(import.meta.dirname, '..', '..', '..')
export const electronPath = createRequire(import.meta.url)('electron') as string
// A packed build to drive in place of the source, packaged and not locked, from npm run test:e2e:packaged
export const drivenApp = process.env.HETU_E2E_APP
// How a test starts hetu itself: the packed build with nothing after its name, or electron with the repo
export const appCommand: [string, string[]] = drivenApp === undefined ? [electronPath, [repo]] : [drivenApp, []]
// For a test that starts appCommand itself: a run from the source stops first when main is not built
export const assertAppBuilt = async () => { if (drivenApp === undefined) await assertBuilt(repo) }
// Ubuntu 24.04 keeps unprivileged user namespaces from Chromium's sandbox, so a start on Linux goes without it, as
// Playwright's own starts do there
export const sandboxArgs = process.platform === 'linux' ? ['--no-sandbox'] : []

// A plugin listing every note as a row carrying it, in a view, so a test opens a note as the human does: a click on its
// row. Views draw with no layout too
const OPENER_ID = 'note-list'
const openerCode = (sdk: string) => `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const instances = new Set<string>()
    const draw = async () => {
      const paths: string[] = []
      let after: string | undefined
      for (;;) {
        const page = await ctx.luoshu.list(after === undefined ? {} : { after })
        paths.push(...page.paths)
        if (page.next === null) break
        after = page.next
      }
      const tree = { kind: 'box', id: 'root', children: paths.map((path, at) => ({ kind: 'button', id: 'n' + at, text: path, drag: { type: 'note', value: path } })) }
      for (const instance of instances) await ctx.ui.views.draw(instance, tree).catch(() => {})
    }
    ctx.ui.on('view.opened', event => {
      instances.add(event.instance)
      void draw().catch(() => {})
    })
    void ctx.events.on(['luoshu.changed', 'luoshu.outside'], () => void draw().catch(() => {})).catch(() => {})
  },
})
`
let openerBuilt: string | null = null

// The opener approved in a data folder, before hetu starts on it
export async function writeOpener(dataDir: string): Promise<void> {
  if (openerBuilt === null) {
    const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')
    openerBuilt = await builtWorker(openerCode(sdk))
  }
  const granted = [
    { type: 'ui.view' as const }, { type: 'luoshu.list' as const, paths: ['**'] },
    { type: 'events.subscribe' as const, topics: ['luoshu.changed', 'luoshu.outside'] },
  ]
  await addPlugin(dataDir, OPENER_ID, { capabilities: granted, views: { notes: { title: 'Notes', kind: 'view' } } }, { 'worker.js': openerBuilt }, { granted })
}

// A note's tab, found by its note's path, which its title holds whole. Found only while the tab draws that note's name
export const noteTab = (editor: Page, notePath: string) =>
  editor.locator(`#editors [data-hetu-tab^="n"][title="${notePath}"]`).filter({ has: editor.locator('.tab-name', { hasText: namePattern(notePath) }) })

// Picks a note's tab by a click on its name, as the word close at a tab's end closes it and is the middle of a short tab
export const pickTab = (editor: Page, notePath: string) => noteTab(editor, notePath).locator('.tab-name').click()

// Each note tab as its note's path, with (unsaved) where the tab says it. What the tab draws is added where that is no name of the path
export async function noteTabTexts(editor: Page): Promise<string[]> {
  const tabs = await editor.locator('[data-hetu-tab^="n"]').evaluateAll(found => found.map(tab => ({
    path: (tab as HTMLElement).title, drawn: tab.querySelector('.tab-name')?.textContent ?? '', mark: tab.querySelector('.tab-mark')?.textContent,
  })))
  return tabs.map(({ path, drawn, mark }) => `${path}${namePattern(path).test(drawn) ? '' : ` [draws "${drawn}"]`}${mark === 'unsaved' ? ' (unsaved)' : ''}`)
}

// Opens a note through the opener's row, a click as the human makes, then waits for it in the bar
export async function openByHand(editor: Page, name: string): Promise<void> {
  const row = editor.locator('#editors').getByRole('button', { name, exact: true })
  await until(async () => (await row.count()) === 1 && await row.isVisible())
  await row.click()
  await until(async () => (await editor.locator('#title').innerText()).startsWith(name), `the title to start with ${name}`)
}

// A set-up hetu: an approved plugin holding nothing that answers the lifecycle and never draws. A plugin installed ends
// the startup flow, so the trusted window opens only when asked. A plugin of a test that must not be waited on takes
// this worker too: an empty worker never says ready, so the editor window comes only once the plugin's readyMs (10 s)
// has run out, and no limit of waits.ts can divide that
export const QUIET = `
self.onmessage = event => {
  const port = event.ports[0]
  self.onmessage = null
  const send = message => port.postMessage(JSON.stringify(message))
  port.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.kind === 'init') send({ v: 1, kind: 'ready' })
    else if (message.kind === 'ping') send({ v: 1, kind: 'pong' })
    else if (message.kind === 'stop') send({ v: 1, kind: 'stopped' })
  }
}
`
export async function setUp(dataDir: string): Promise<void> {
  await addPlugin(dataDir, 'quiet', { capabilities: [] }, { 'worker.js': QUIET }, { granted: [] })
}

const running: ElectronApplication[] = []
const made: string[] = []
const servers: Server[] = []

// For each file's afterEach
export async function cleanup(): Promise<void> {
  // Playwright refuses process() once an app was closed, and close() on a closed one only throws
  for (const app of running.splice(0)) await app.close().catch(() => {})
  for (const server of servers.splice(0)) server.close()
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}

export async function temp(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hetu-e2e-'))
  made.push(dir)
  return dir
}

export function env(extra: Record<string, string>): Record<string, string> {
  const own = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  return { ...Object.fromEntries(own), ...extra }
}

// Sets Playwright's default limit for an action on every page of the app: the one a test gives launch, else the window
// limit, a window or a plugin's frame starting being the slowest common wait the default has to hold
export function setActionLimit(context: { setDefaultTimeout(ms: number): void }, limit: number = WINDOW_PAINTED): void {
  context.setDefaultTimeout(limit)
}

// The built app from the source, as `electron .` starts it, or the packed build HETU_E2E_APP names, on its own data folder, its windows quiet so they take no
// focus from the person at the machine: hidden and never the active app unless HETU_QUIET_WINDOWS is exactly 1, which
// shows them on another display for a person who wants to watch. extra holds more environment, an
// install folder of the test's own among it
// switches are Chromium's, placed before the app. takesFocus leaves the app free to become the active one and its
// windows to take the mouse, for a test of real focus that runs only when the screen is free for it
// app is the folder of another build of it, which a run of a packed build has none of
// actionLimit is the default limit for an action on a page (setActionLimit), the limit for a page load stays the window limit
export async function launch(
  dataDir: string, extra: Record<string, string> = {}, switches: string[] = [], options: { takesFocus?: boolean, app?: string, actionLimit?: number } = {},
): Promise<ElectronApplication> {
  // A main that is not built opens an error dialog on the desktop that no test ends, so a run from the source stops first
  if (drivenApp === undefined) await assertBuilt(options.app ?? repo)
  // Playwright deletes NODE_OPTIONS from the environment it starts Electron with, so the hook goes in as Electron's own
  // -r, before the app. A run from the source loads fail-fast.cjs first, so main throwing ends the run instead of
  // opening a dialog on the desktop. A packed build takes neither
  const failFast = drivenApp === undefined ? ['-r', path.join(import.meta.dirname, 'fail-fast.cjs')] : []
  const environment = env({ HETU_DATA_DIR: dataDir, HETU_QUIET_WINDOWS: process.env.HETU_QUIET_WINDOWS === '1' ? '1' : 'hidden', ...extra })
  const app = await (drivenApp === undefined
    ? electron.launch({ args: [...failFast, ...switches, options.app ?? repo], env: environment })
    : electron.launch({ executablePath: drivenApp, args: switches, env: environment }))
  // Playwright's own limits for an action on a page (a click, a fill, a locator's wait) and for a page load, for every window the app
  // opens, from the wait constants. The default for an action is setActionLimit's. A wait on a thing drawn passes DRAWN itself
  setActionLimit(app.context(), options.actionLimit)
  app.context().setDefaultNavigationTimeout(WINDOW_PAINTED)
  running.push(app)
  // An app some tests start to see it quit at once has no windows left to keep quiet, so a failure is told, not thrown
  if (environment.HETU_QUIET_WINDOWS === 'hidden' && options.takesFocus !== true) {
    // What the quiet launch stands in for, said in the test's output as it happens
    app.on('console', message => {
      if (message.text().startsWith('quiet launch: ')) console.log(message.text())
    })
    await quiet(app).then(() => standIns(app)).catch((err: unknown) => console.warn(`the quiet launch was not applied: ${String(err)}`))
  }
  return app
}

export const exists = (file: string) => stat(file).then(() => true, () => false)
export const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Waits until check holds, SETTLED by default (it was 30 s). A failure names what the wait was for and the limit: the what
// when the caller gives one, else the check's source text, which holds a variable's name and not its value. So a check
// that reads a variable from outside it, such as a url or a name, gives a what that holds the value
export function until(check: () => Promise<boolean> | boolean, what?: string): Promise<void>
export function until(check: () => Promise<boolean> | boolean, ms: number | undefined, what?: string): Promise<void>
export function until(check: () => Promise<boolean> | boolean, limit?: number | string, what?: string): Promise<void> {
  const timeout = typeof limit === 'number' ? limit : SETTLED
  return pollUntil(check, { timeout, interval: 50, what: typeof limit === 'string' ? limit : what })
}

// A page by its URL, once the app has opened it. The hidden renderer is a window too. A window opened by an action of the
// test is a window painted, the default limit. The first window after launch waits on more than that, see editorPage
export async function pageAt(app: ElectronApplication, url: string, limit = WINDOW_PAINTED): Promise<Page> {
  let found: Page | undefined
  await until(() => {
    found = app.windows().find(page => page.url() === url)
    return found !== undefined
  }, limit, `the window at ${url}`)
  await found!.waitForLoadState()
  return found!
}

// The editor once its window shows, which waits for its first paint and can come after its page loaded. It is the app's
// first window after launch and main makes it only once the plugins manager has started (the boot checks and every
// plugin), so the wait for the page is the app starting and takes APP_STARTED. Its being painted, once the page is
// there, is a window painted
export async function editorPage(app: ElectronApplication): Promise<Page> {
  const page = await pageAt(app, 'hetu://editor/', APP_STARTED)
  await until(async () => (await visibleWindows(app)).includes('hetu://editor/'), WINDOW_PAINTED)
  return page
}
// A plugin's worker host page, each plugin in a renderer of its own
export const workersPage = (app: ElectronApplication, id: string) => pageAt(app, `hetu://workers/?for=${encodeURIComponent(id)}`)

// Sizes the editor's window so its page is width wide. On Windows the window has no frame and its page can come out some
// pixels off the size asked for, so what is missing is asked for on top
export async function resize(app: ElectronApplication, editor: Page, width: number): Promise<void> {
  const inner = () => editor.evaluate(() => innerWidth)
  const ask = (size: number) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.setContentSize(size, 650), size)
  await ask(width)
  await until(async () => Math.abs((await inner()) - width) <= 40, `the window to be about ${width} wide`)
  const off = width - (await inner())
  if (off !== 0) await ask(width + off)
  await until(async () => (await inner()) === width, `the window to be ${width} wide, ${width - off} at the first try`)
}

// The windows a human sees, by URL
export const visibleWindows = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().filter(window => window.isVisible()).map(window => window.webContents.getURL()))

// The event log's whole lines, each record with its fields
export async function records(dataDir: string): Promise<Record<string, unknown>[]> {
  let text = ''
  try {
    text = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
  } catch {
    return []
  }
  return text.split('\n').slice(0, -1).map(line => JSON.parse(line) as Record<string, unknown>)
}

export const events = async (dataDir: string) => (await records(dataDir)).map(record => record.event)

// Whether the log holds a record of event whose fields include these
export const logged = async (dataDir: string, event: string, fields: Record<string, unknown> = {}) =>
  (await records(dataDir)).some(record => record.event === event && Object.entries(fields).every(([name, value]) => record[name] === value))

// A local server counting each request, standing in for the network
export async function counting(): Promise<{ url: string, hits: () => number }> {
  let hits = 0
  const server = createServer((_request, response) => {
    hits++
    response.end('reached')
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}/`, hits: () => hits }
}

export function exited(app: ElectronApplication): Promise<number | null> {
  return new Promise(resolve => app.process().once('exit', code => resolve(code)))
}

// A data folder holding approved folder plugins, each a worker running the source given, and the human's limits for
// all plugins
export async function dataWith(workers: Record<string, string>, limits: Record<string, number> = {}): Promise<string> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches({ ...defaultSwitches(), limits: { all: limits, plugins: {} } })
  for (const [id, code] of Object.entries(workers)) await addPlugin(dataDir, id, {}, { 'worker.js': code })
  return dataDir
}

// Each read of a note takes ms longer from now on
export const slowReads = (app: ElectronApplication, ms: number, ending = '.md') => app.evaluate((_electron, [wait, ending]) => {
  const files = process.getBuiltinModule('node:fs/promises') as unknown as { open: (...args: unknown[]) => Promise<unknown> }
  const open = files.open
  files.open = async (...args) => {
    if (String(args[0]).endsWith(ending)) await new Promise(resolve => setTimeout(resolve, wait))
    return open(...args)
  }
  process.getBuiltinModule('node:module').syncBuiltinESMExports()
}, [ms, ending] as const)

// Each write of a note takes ms longer from now on, held where main opens the file it writes the text into before the
// rename. Only files in folder, so the drafts and the log are written as fast as ever
export const slowWrites = (app: ElectronApplication, folder: string, ms: number) => app.evaluate((_electron, [folder, wait]) => {
  const files = process.getBuiltinModule('node:fs/promises') as unknown as { open: (...args: unknown[]) => Promise<unknown> }
  const { basename, dirname } = process.getBuiltinModule('node:path')
  const open = files.open
  files.open = async (...args) => {
    // By the folder's own name, which is random, since main may spell its path another way
    if (args[1] === 'wx' && basename(dirname(String(args[0]))) === basename(folder)) await new Promise(resolve => setTimeout(resolve, wait))
    return open(...args)
  }
  process.getBuiltinModule('node:module').syncBuiltinESMExports()
}, [folder, ms] as const)

// The next writes of a note held where slowWrites holds them, until the answer is called
export async function heldWrites(app: ElectronApplication, folder: string): Promise<() => Promise<void>> {
  await app.evaluate((_electron, folder) => {
    const files = process.getBuiltinModule('node:fs/promises') as unknown as { open: (...args: unknown[]) => Promise<unknown> }
    const { basename, dirname } = process.getBuiltinModule('node:path')
    const open = files.open
    const held = new Promise<void>(resolve => Object.assign(globalThis, { letWrites: resolve }))
    files.open = async (...args) => {
      if (args[1] === 'wx' && basename(dirname(String(args[0]))) === basename(folder)) await held
      return open(...args)
    }
    process.getBuiltinModule('node:module').syncBuiltinESMExports()
  }, folder)
  return () => app.evaluate(() => (globalThis as unknown as { letWrites(): void }).letWrites())
}

// Tab in a note indents it, so the keyboard leaves one by Escape and then Tab. A Tab that stayed in the note fails here,
// else a check that Tab reaches nothing it shouldn't would pass on a caret that never moved
export async function tabOn(editor: Page): Promise<void> {
  const note = await editor.evaluateHandle(() => document.activeElement?.closest('.cm-content') ?? null)
  const inNote = () => note.evaluate(content => content !== null && content.contains(document.activeElement))
  const from = await inNote()
  if (from) await editor.keyboard.press('Escape')
  await editor.keyboard.press('Tab')
  if (from && await inNote()) throw new Error('Escape then Tab left focus in the note')
  await note.dispose()
}

// A plugin's one worker, once its host page holds it
export async function pluginWorker(app: ElectronApplication, id: string): Promise<Worker> {
  const page = await workersPage(app, id)
  await until(() => page.workers().length === 1, `the one worker of plugin ${id}`)
  return page.workers()[0] as Worker
}

// The text of the worker.js a plugin whose src/worker.ts is code builds to
export async function builtWorker(code: string): Promise<string> {
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': code })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  return built!.text
}

// An approved folder plugin in dataDir: what its manifest says beside the usual, its files and what its approval
// records. Answers its folder
export async function addPlugin(
  dataDir: string, id: string, manifest: Parameters<typeof workerManifest>[1], files: Parameters<typeof writeFolder>[1], entry?: Parameters<typeof writeApproved>[3],
): Promise<string> {
  const root = path.join(dataDir, 'plugins', id)
  await writeFolder(root, filesFor(workerManifest(id, manifest), files))
  await writeApproved(new StateStore(dataDir), id, root, entry)
  return root
}

// A notes folder holding notes, and a data folder naming it, with these switches over the defaults
export async function dataWithNotes(notes: Record<string, string | Buffer> = {}, switches: Partial<Switches> = {}): Promise<{ dataDir: string, folder: string }> {
  const folder = await temp()
  for (const [name, text] of Object.entries(notes)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), text)
  }
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), ...switches })
  await store.writeLuoshu({ folder })
  return { dataDir, folder }
}

// Each of these plugins logged as started, a failure naming the one that is not
export async function pluginsStarted(dataDir: string, ids: readonly string[]): Promise<void> {
  for (const id of ids) await until(() => logged(dataDir, 'plugin.started', { plugin: id }), `plugin ${id} to start`)
}

// hetu up on dataDir: the editor's page, core.ready logged and each of these plugins started
export async function ready(
  dataDir: string, plugins: readonly string[] = [], options?: Parameters<typeof launch>[3],
): Promise<{ app: ElectronApplication, editor: Page }> {
  const app = await launch(dataDir, {}, [], options)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  await pluginsStarted(dataDir, plugins)
  return { app, editor }
}

// Drags a view's title over the note, so main shows the view
export async function toMain(editor: Page, title: string): Promise<void> {
  const from = (await editor.locator('#editors .hetu-title', { hasText: title }).boundingBox())!
  const over = (await editor.locator('.editor:not([hidden]) .cm-content').boundingBox())!
  await editor.mouse.move(from.x + 10, from.y + from.height / 2)
  await editor.mouse.down()
  await editor.mouse.move(over.x + over.width / 2, over.y + 40, { steps: 8 })
  await until(async () => editor.locator('#drop-mark').isVisible())
  await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 2 })
  await editor.mouse.up()
  await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 0)
}
