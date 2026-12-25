import type { DelaysLeft, DrawnWord } from '../../api/actions.ts'
import type { Caller } from '../../api/envelope.ts'
import type { Press } from '../router/header.ts'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import type { Later } from '../../api/ui-limits.ts'
import { SeenCount } from './seen-count.ts'

export { FIRST_IN_LINE_MS, INPUT_DELAY_MS }

// Keyboard input as before-input-event hands it and mouse input as before-mouse-event does
export type KeyInput = { readonly type: string, readonly code: string, readonly key?: string, readonly isAutoRepeat?: boolean }
export type MouseInput = { readonly type: string, readonly button?: string }

// How long a press counts for the call it makes, from its release. The call comes from the page a few ms later, or once a
// slow machine's page gets to it. No longer than a request must have been seen before its Confirm counts
export const PRESS_MS = FIRST_IN_LINE_MS

// The presses main hears in one trusted window. A press is its down: what main had counted of the window being seen is
// read as main hears a key or button go down and never later, so a call that waits makes no press older. Main hears a
// press made while it was stuck only once it wakes, and each stall can make that one count up to MOST_AT_ONCE_MS early.
// One heard before INPUT_DELAY_MS was counted is none. Every input goes on to the page, so the rest of the
// window acts at once. A release counts only with its own down, seen since the last showing, draw or change of the
// request first in line. A held key's repeat is no new down. The release that can act on a control, the left button's or
// Enter's or Space's, is what makes the press one to take
export class TrustedInput {
  private readonly seen: SeenCount
  private readonly clock: () => number
  // What each key or button now down read as it went down, with the count it read it of
  private readonly downs = new Map<string, { readonly press: Press, readonly since: number }>()
  // The newest press released and not taken
  private released: { readonly press: Press, readonly since: number, readonly at: number } | null = null

  constructor(seen: SeenCount, clock: () => number = () => performance.now()) {
    this.seen = seen
    this.clock = clock
  }

  key(input: KeyInput): void {
    const name = `key ${input.code}`
    if (input.type === 'keyUp') this.up(name, input.key === 'Enter' || input.key === ' ')
    else if (input.type === 'keyDown' && input.isAutoRepeat !== true) this.down(name)
  }

  mouse(input: MouseInput): void {
    const button = input.button ?? 'left'
    if (input.type === 'mouseDown') this.down(`button ${button}`)
    else if (input.type === 'mouseUp') this.up(`button ${button}`, button === 'left')
  }

  // Takes the newest press released in the last PRESS_MS, null for none. The ones before it go with it
  takePress(): Press | null {
    const one = this.released
    this.released = null
    return one !== null && one.since === this.seen.since && this.clock() - one.at <= PRESS_MS ? one.press : null
  }

  private down(name: string): void {
    const press = this.seen.press()
    if (press === null) this.downs.delete(name)
    else this.downs.set(name, { press, since: this.seen.since })
  }

  private up(name: string, acts: boolean): void {
    const down = this.downs.get(name)
    this.downs.delete(name)
    if (acts && down !== undefined && down.since === this.seen.since) this.released = { ...down, at: this.clock() }
  }
}

const later: Later = (act, ms) => {
  const timer = setTimeout(act, ms)
  return () => clearTimeout(timer)
}

// What the trusted window needs of a BrowserWindow, which the tests fake
export type TrustedLike = {
  readonly webContents: { on(event: string, listener: (...args: never[]) => void): unknown }
  on(event: 'show' | 'focus' | 'blur' | 'restore' | 'move' | 'resize' | 'closed', listener: () => void): unknown
  focus(): void
  isDestroyed(): boolean
}

// Electron's dialog.showOpenDialog over a parent window, which the tests fake
export type FolderDialog = (
  parent: TrustedLike,
  options: { properties: ('openDirectory' | 'createDirectory' | 'openFile')[], title: string, filters?: { name: string, extensions: string[] }[] },
) => Promise<{ canceled: boolean, filePaths: string[] }>

// One path from the OS dialog over the trusted window, null when the human cancelled. With no trusted window open it
// opens nothing, since only that window may ask. Nor does it once a quit started, since the dialog would show hetu
// again. A dialog the quit found open answers null whatever it says, since the quit hiding the window ends it and a path
// it then names may be one nobody picked
async function pickOne(trusted: TrustedWindow, dialog: FolderDialog, options: Parameters<FolderDialog>[1]): Promise<string | null> {
  const parent = trusted.window
  if (parent === null || trusted.quitting()) return null
  const picked = await dialog(parent, options)
  return trusted.quitting() || picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0]
}

// The folder dialog for app.pickFolder, the folder picked then asked for as luoshu.pick, which waits for the Confirm. null
// when the human cancelled. Asked here from main's own answer and not sent back by the page: the dialog closing gives
// the trusted window focus, which restarts its input delay, so a request the page sent then counted for nothing. The
// click that opened the dialog counted and the human picked the folder in main's own dialog, so nothing the page could
// fake is asked for. The Confirm still waits out the delay
export async function pickFolder<T>(trusted: TrustedWindow, dialog: FolderDialog, ask: (change: { kind: 'luoshu.pick', folder: string }) => Promise<T>): Promise<T | null> {
  const folder = await pickOne(trusted, dialog, { properties: ['openDirectory', 'createDirectory'], title: 'Pick the notes folder' })
  return folder === null ? null : ask({ kind: 'luoshu.pick', folder })
}

// The dialog for app.stagePicked: one zip or one folder holding one plugin or several
export function pickPlugins(trusted: TrustedWindow, dialog: FolderDialog, source: 'zip' | 'folder'): Promise<string | null> {
  return pickOne(trusted, dialog, source === 'zip'
    ? { properties: ['openFile'], title: 'Pick a plugin zip', filters: [{ name: 'Plugin zip', extensions: ['zip'] }] }
    : { properties: ['openDirectory'], title: 'Pick a plugin folder or a folder of plugins' })
}

// Whether the trusted window refuses a close: only while the startup flow is due. A quit goes through. So does the
// system's session ending, since a shutdown, a restart or a logoff closes the windows with no quit and a close refused
// then holds the session up
export function keepsOpen(state: { due: boolean, quitting: boolean, sessionEnding: boolean }): boolean {
  return state.due && !state.quitting && !state.sessionEnding
}

// The one trusted window: opened by a human's click on a core control, focused when one is open. What approves a change
// needs a press main heard in it just before, which can have been anywhere in the window and says how long the window
// and its request had been seen as it went down, where no page code can skip it. The plugins manager judges a Confirm by
// it. Once a quit started it neither opens nor comes to the front and gives no press, so what waited for a Confirm ends
// with the run unapproved. What it counts of the window being seen it answers the page, which holds Confirm grey by it
export class TrustedWindow {
  private readonly open: () => TrustedLike
  // Whether a quit has started, asked of the run's one quit each time
  readonly quitting: () => boolean
  private readonly clock: () => number
  private current: { window: TrustedLike, input: TrustedInput } | null = null
  private readonly seen: SeenCount

  // showing tells the page that main counts anew
  constructor(options: { open: () => TrustedLike, quitting: () => boolean, showing: () => void, clock?: () => number, later?: Later }) {
    this.open = options.open
    this.quitting = options.quitting
    this.clock = options.clock ?? (() => performance.now())
    this.seen = new SeenCount({ clock: this.clock, later: options.later ?? later, tell: options.showing })
  }

  // The window opened or focused, null once a quit started, which shows nothing
  show(): TrustedLike | null {
    if (this.quitting()) return null
    const current = this.current
    if (current !== null && !current.window.isDestroyed()) {
      current.window.focus()
      return current.window
    }
    const window = this.open()
    const heard = new TrustedInput(this.seen, this.clock)
    const made = { window, input: heard }
    this.current = made
    // One destroyed with no closed event yet left its counts
    this.seen.closed()
    this.countSeen(made)
    window.on('closed', () => {
      if (this.current !== made) return
      this.current = null
      this.seen.closed()
    })
    window.webContents.on('before-input-event', ((_event: unknown, input: KeyInput) => {
      this.seen.add()
      heard.key(input)
    }) as (...args: never[]) => void)
    window.webContents.on('before-mouse-event', ((_event: unknown, input: MouseInput) => {
      this.seen.add()
      heard.mouse(input)
    }) as (...args: never[]) => void)
    return window
  }

  // Takes the newest press released just before a call from caller, wherever in the window it was, null for none and once
  // a quit started. A press no call took goes when the window shows anew, draws something else or another request comes
  // first in line, the security view on or off
  takePress(caller: Caller): Press | null {
    return this.quitting() ? null : this.inputOf(caller)?.takePress() ?? null
  }

  // The page's word on what it shows and main's answer, unavailable with no such window open
  drew(caller: Caller, word: DrawnWord): DelaysLeft {
    if (this.inputOf(caller) === null) throw { code: 'unavailable' }
    return this.seen.drew(word)
  }

  // Another request is first in line, null for none. Presses not taken go with the counts
  first(request: string | null): void {
    this.seen.first(request)
  }

  // Each event of the open window that starts a showing or takes the focus its request's second needs. An old window's
  // events change nothing once another is open
  private countSeen(made: { window: TrustedLike }): void {
    const { window } = made
    const heard = (act: () => void) => () => {
      if (this.current === made) act()
    }
    for (const event of ['show', 'restore', 'move', 'resize'] as const) window.on(event, heard(() => this.seen.newShowing()))
    window.on('focus', heard(() => this.seen.gainedFocus()))
    window.on('blur', heard(() => this.seen.lostFocus()))
    // The old page can still speak after the load started, so its draw goes again as the new one is there
    window.webContents.on('did-start-loading', heard(() => this.seen.loads()))
    window.webContents.on('did-navigate', heard(() => this.seen.loads()))
  }

  private inputOf(caller: Caller): TrustedInput | null {
    const current = this.current
    if (caller.kind !== 'window' || caller.role !== 'trusted' || current === null || current.window.isDestroyed()) return null
    return current.input
  }

  // The trusted window, if one is open
  get window(): TrustedLike | null {
    return this.current !== null && !this.current.window.isDestroyed() ? this.current.window : null
  }
}
