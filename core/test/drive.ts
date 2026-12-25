// What the end-to-end tests and tier 0 both do to a running hetu from outside: a page's call through its bridge, the
// OS picker stood in for from main and the launch kept off the screen and out of the person's way
import type { ElectronApplication, Page } from 'playwright'

export type Reply = { ok: boolean, result?: unknown, refusal?: { code: string } }

// Ids well past the ones a page's own code counts from, so a reply to the page is never taken for one of these
let next = 9000

// A window's call to the core through its bridge, answered with the reply carrying its id
export const ask = (page: Page, action: string, args?: unknown) => page.evaluate(([id, action, args]) => new Promise<unknown>(resolve => {
  const bridge = (window as unknown as { hetu: { send(m: unknown): void, listen(f: (m: unknown) => void): void } }).hetu
  bridge.listen(message => {
    const reply = message as { kind?: string, id?: number }
    if (reply.kind === 'reply' && reply.id === id) resolve(reply)
  })
  bridge.send({ v: 1, kind: 'call', id, action, args })
}), [next++, action, args] as const) as Promise<Reply>

// The editor's click that opens the trusted window, asked again while main holds it back for the first in line's wait
// (throttled) and failed at once on any other refusal
export async function openTrusted(editor: Page, ms = 10_000): Promise<void> {
  for (let waited = 0; ; waited += 100) {
    const reply = await ask(editor, 'app.openSecurity')
    if (reply.ok) return
    if (reply.refusal?.code !== 'throttled' || waited > ms) throw new Error(`app.openSecurity refused ${reply.refusal?.code}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

// Main's open dialog answers with picked, or as cancelled for null, since a test can't click an OS dialog. With
// focusTrusted the trusted window gets focus before the answer, as it does when a real picker closes over it
export const stubPicker = (app: ElectronApplication, picked: string | null, options: { focusTrusted?: boolean } = {}) =>
  app.evaluate(({ dialog, BrowserWindow }, [picked, focusTrusted]) => {
    dialog.showOpenDialog = (async () => {
      if (focusTrusted) {
        for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL() === 'hetu://trusted/') window.emit('focus')
      }
      return picked === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [picked] }
    }) as typeof dialog.showOpenDialog
  }, [picked, options.focusTrusted === true] as const)

// What quiet set, as a record reports it
export type Quieted = { activation: 'prohibited' | 'not set off macOS', mouse: 'ignored' }

// Keeps a hidden run out of the person's way, as the first call after the launch. macOS still brings hetu to the front
// on its own focus() of a hidden window, so the app may never become the active one there. Every window lets the mouse
// pass through, so a click on the spot a see-through window covers reaches what the person sees. Playwright's input
// goes through the pages, and its focus emulation answers focus questions there
export const quiet = (app: ElectronApplication): Promise<Quieted> => app.evaluate(({ app, BrowserWindow }) => {
  let activation: 'prohibited' | 'not set off macOS' = 'not set off macOS'
  if (process.platform === 'darwin') {
    app.setActivationPolicy('prohibited')
    activation = 'prohibited'
  }
  const passThrough = (window: InstanceType<typeof BrowserWindow>) => window.setIgnoreMouseEvents(true)
  for (const window of BrowserWindow.getAllWindows()) passThrough(window)
  app.on('browser-window-created', (_event, window) => passThrough(window))
  return { activation, mouse: 'ignored' as const }
})

// The events a person's run gives the trusted window and a quiet run doesn't, which start its input delay and let main
// count a request's second, only with the window in focus. Hidden, the window is shown with showInactive and neither a
// show nor a focus event, where show() gives both, and under the activation policy hetu's focus() on it gives no focus
// event, so every press in it is dropped and no Confirm goes live. Each is emitted from main only when the
// real one didn't come during the call, and logged, so a run says where it stood in for the OS. Installed only with
// the quiet launch, where neither comes. Each is said on main's console as it happens and answered in the log
export const standIns = (app: ElectronApplication): Promise<string[]> => app.evaluate(({ BrowserWindow }) => {
  const shared = globalThis as unknown as { hetuStandIns?: string[] }
  if (shared.hetuStandIns !== undefined) return shared.hetuStandIns
  const log: string[] = []
  shared.hetuStandIns = log
  // Main's console reaches Playwright, which hands it to the test's output
  const say = (line: string) => {
    log.push(line)
    console.log(`quiet launch: ${line}`)
  }
  type Window = InstanceType<typeof BrowserWindow>
  const trusted = (window: Window) => !window.isDestroyed() && window.webContents.getURL() === 'hetu://trusted/'
  // How many show and focus events each window gave
  const given = { show: new WeakMap<Window, number>(), focus: new WeakMap<Window, number>() }
  const counted = new WeakSet<Window>()
  const count = (window: Window) => {
    if (counted.has(window)) return
    counted.add(window)
    window.on('show', () => given.show.set(window, (given.show.get(window) ?? 0) + 1))
    window.on('focus', () => given.focus.set(window, (given.focus.get(window) ?? 0) + 1))
  }
  // Wraps a method on the prototype that holds it, emitting each of the events the call gave none of on a trusted window
  const standIn = (method: 'showInactive' | 'focus', events: ('show' | 'focus')[]) => {
    let owner: object | null = BrowserWindow.prototype
    while (owner !== null && !Object.prototype.hasOwnProperty.call(owner, method)) owner = Object.getPrototypeOf(owner)
    const holder = owner as Record<string, (this: Window) => void>
    const real = holder[method]!
    holder[method] = function (this: Window) {
      count(this)
      const before = events.map(event => given[event].get(this) ?? 0)
      real.call(this)
      if (!trusted(this)) return
      events.forEach((event, at) => {
        if ((given[event].get(this) ?? 0) !== before[at]) return
        say(`emitted ${event} on the trusted window, its ${method}() giving none`)
        this.emit(event)
      })
    }
  }
  standIn('showInactive', ['show', 'focus'])
  standIn('focus', ['focus'])
  // A trusted window already shown before this ran, as the startup flow's can be
  for (const window of BrowserWindow.getAllWindows()) {
    count(window)
    if (trusted(window) && window.isVisible()) {
      say('emitted show and focus on the trusted window, shown before the stand-ins were set')
      window.emit('show')
      window.emit('focus')
    }
  }
  return log
})
