import type { Caller } from '../../api/envelope.ts'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'

export { FIRST_IN_LINE_MS, INPUT_DELAY_MS }

// Keyboard input as before-input-event hands it and mouse input as before-mouse-event does
export type KeyInput = { readonly type: string, readonly code: string, readonly key?: string, readonly isAutoRepeat?: boolean }
export type MouseInput = { readonly type: string, readonly button?: string }

// How long a press counts for the call it makes, from main letting it through. The call comes from the page a few ms
// later, or once a slow machine's page gets to it. No longer than a request is first in line before its Confirm counts
// while the security view is on
export const PRESS_MS = FIRST_IN_LINE_MS

// The focus delay: no press counts for a call that approves a change until INPUT_DELAY_MS after the window last showed
// or gained focus. A Confirm also waits for its request to be first in line FIRST_IN_LINE_MS, which the plugins manager
// holds. Every input goes on to the page, so the rest of the window acts at once. A press already under way
// doesn't count either: a key or button that went down in the delay counts for nothing with its release, however late it
// comes, so a click whose press was aimed at something else approves nothing here. Each release that can act on a
// control, the left button's or Enter's or Space's, is kept as one press
export class TrustedInput {
  private readonly clock: () => number
  private armedAt = Number.POSITIVE_INFINITY
  private readonly held = new Set<string>()
  // When each press not yet taken was let through, oldest first
  private presses: number[] = []

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock
  }

  restart(): void {
    this.armedAt = this.clock() + INPUT_DELAY_MS
    this.presses = []
  }

  armed(): boolean {
    return this.clock() >= this.armedAt
  }

  key(input: KeyInput): void {
    const up = input.type === 'keyUp'
    const counts = this.counts(`key ${input.code}`, !up, input.isAutoRepeat === true)
    if (counts && up && (input.key === 'Enter' || input.key === ' ')) this.notePress()
  }

  mouse(input: MouseInput): void {
    if (input.type !== 'mouseDown' && input.type !== 'mouseUp') return
    const button = `button ${input.button ?? 'left'}`
    const up = input.type === 'mouseUp'
    if (this.counts(button, !up, false) && up && button === 'button left') this.notePress()
  }

  // Takes the oldest press let through in the last PRESS_MS, so each counts for one call
  takePress(): boolean {
    this.dropOldPresses()
    return this.presses.shift() !== undefined
  }

  dropPresses(): void {
    this.presses = []
  }

  private notePress(): void {
    this.dropOldPresses()
    this.presses.push(this.clock())
  }

  private dropOldPresses(): void {
    const since = this.clock() - PRESS_MS
    this.presses = this.presses.filter(at => at >= since)
  }

  // Whether a key or button going down or up counts. One that went down in the delay doesn't count until it goes down
  // again past it. A release whose down went elsewhere counts past the delay
  private counts(name: string, down: boolean, repeat: boolean): boolean {
    if (down && !repeat) this.held.delete(name)
    if (down && !this.armed()) this.held.add(name)
    if (this.held.has(name)) {
      if (!down) this.held.delete(name)
      return false
    }
    return this.armed()
  }
}

// What the trusted window needs of a BrowserWindow, which the tests fake
export type TrustedLike = {
  readonly webContents: { on(event: string, listener: (...args: never[]) => void): unknown }
  on(event: 'show' | 'focus' | 'closed', listener: () => void): unknown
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

// The one trusted window: opened by a human's click on a core control, focused when one is open, what approves a change
// held back by the focus delay in main where no page code can skip it, and by the first in line wait in the plugins
// manager. A Confirm counts only from it once armed and with a press main let through just before, which can have been
// anywhere in the window. Once a quit started it neither opens nor comes to the front and no Confirm counts, so what
// waited for one ends with the run unapproved
export class TrustedWindow {
  private readonly open: () => TrustedLike
  // Whether a quit has started, asked of the run's one quit each time
  readonly quitting: () => boolean
  private readonly clock: () => number
  private current: { window: TrustedLike, delay: TrustedInput } | null = null

  constructor(options: { open: () => TrustedLike, quitting: () => boolean, clock?: () => number }) {
    this.open = options.open
    this.quitting = options.quitting
    this.clock = options.clock ?? (() => performance.now())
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
    const delay = new TrustedInput(this.clock)
    const made = { window, delay }
    this.current = made
    window.on('show', () => delay.restart())
    window.on('focus', () => delay.restart())
    // A reload is a new page, which waits the delay like the first
    window.webContents.on('did-start-loading', () => delay.restart())
    window.on('closed', () => {
      if (this.current === made) this.current = null
    })
    window.webContents.on('before-input-event', ((_event: unknown, input: KeyInput) => delay.key(input)) as (...args: never[]) => void)
    window.webContents.on('before-mouse-event', ((_event: unknown, input: MouseInput) => delay.mouse(input)) as (...args: never[]) => void)
    return window
  }

  // Whether a call from caller that approves a change counts: the trusted window, open and past its delay, with no quit
  // started
  armed(caller: Caller): boolean {
    return !this.quitting() && this.delayOf(caller)?.armed() === true
  }

  // Takes a press main let through just before a call from caller, wherever in the window it was. A press no call took
  // goes when another request comes first in line, the security view on or off
  takePress(caller: Caller): boolean {
    return this.delayOf(caller)?.takePress() === true
  }

  dropPresses(): void {
    this.current?.delay.dropPresses()
  }

  private delayOf(caller: Caller): TrustedInput | null {
    const current = this.current
    if (caller.kind !== 'window' || caller.role !== 'trusted' || current === null || current.window.isDestroyed()) return null
    return current.delay
  }

  // The trusted window, if one is open
  get window(): TrustedLike | null {
    return this.current !== null && !this.current.window.isDestroyed() ? this.current.window : null
  }
}
