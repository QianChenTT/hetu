import type { BrowserWindow, Session, WebContents, WebPreferences } from 'electron'
import { type CoreKey, coreKeyOf, keyName } from '../../api/keys.ts'
import { SCHEME } from './before-ready.ts'
import { frameOwner, ticketUrlOf } from '../../api/ids.ts'
import { type FramePlace, type FramePlaces, MAX_FRAME_PLACES } from '../../api/ui-limits.ts'

export const EDITOR_URL = `${SCHEME}://editor/`

// On every web contents, DevTools' included: no navigation a page starts, no new window, no webview, no Bluetooth
// device, which Electron would otherwise pick for the page itself, and no WebRTC over UDP
export function guardContents(contents: WebContents): void {
  // CSP's connect-src doesn't cover WebRTC and Chromium doesn't enforce webrtc 'block', so a frame under
  // connect-src 'none' still reached a STUN server over UDP. disable_non_proxied_udp leaves WebRTC only TCP through the
  // session's proxy, which leads nowhere (lockDown). Applies to every frame of the contents
  // https://www.electronjs.org/docs/latest/api/web-contents#contentssetwebrtciphandlingpolicypolicy
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.on('will-navigate', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('select-bluetooth-device', (event, _devices, callback) => {
    event.preventDefault()
    callback('')
  })
}

// Every page runs sandboxed and isolated with no Node, in the session of its role
export function webPreferences(session: Session, packaged: boolean): WebPreferences {
  return {
    session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    spellcheck: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    devTools: !packaged,
  }
}

// How a window a human sees opens: as usual, or quiet, without taking focus and at a place of its own and hidden as
// well when hide holds the options that keep it from sight. mayShow is asked once the window has drawn, and one answered
// false never shows
export type Placement = { quiet: boolean, mayShow?: () => boolean, at?: { x: number, y: number }, hide?: { opacity: number, focusable?: boolean } }

type Display = { id: number, workArea: { x: number, y: number } }

// Past every display Windows allows and see-through where a system keeps a window on a display, as macOS does
const OFF_SCREEN = { x: -32000, y: -32000 }

// A run from the source with HETU_QUIET_WINDOWS set to 1 opens its windows without taking focus, on a display other
// than the one under the cursor when there is one, so the person at the machine can keep working and watch. Set to
// hidden, as the tests run it, the windows still open and draw for Playwright and captures but at zero opacity and
// unable to take focus. Windows places them past every display. macOS moves them back onto one, to (0,32) on the main
// display, where only the zero opacity hides them, and a later focus() there still brings hetu to the front. A
// locked build ignores both, the driven build packed for tests reads them
export function quietPlacement(options: {
  packaged: boolean
  env: Record<string, string | undefined>
  displays: readonly Display[]
  cursorDisplay: number
  platform?: string
}): Placement {
  if (options.packaged) return { quiet: false }
  // On Linux a window that can't take focus leaves the window manager and stays on top of every other
  if (options.env.HETU_QUIET_WINDOWS === 'hidden') {
    return { quiet: true, at: OFF_SCREEN, hide: (options.platform ?? process.platform) === 'linux' ? { opacity: 0 } : { opacity: 0, focusable: false } }
  }
  if (options.env.HETU_QUIET_WINDOWS !== '1') return { quiet: false }
  const other = options.displays.find(display => display.id !== options.cursorDisplay)
  return other === undefined ? { quiet: true } : { quiet: true, at: { x: other.workArea.x + 40, y: other.workArea.y + 40 } }
}

// hetu's own bar stands in the title bar's place (D-904): no frame of the system's on Windows and Linux. On macOS the
// title bar is hidden and its own three buttons stay at the left, where people there look for them
export function ownBar(platform: string): { frame: false } | { titleBarStyle: 'hidden' } {
  return platform === 'darwin' ? { titleBarStyle: 'hidden' } : { frame: false }
}

// Shows a window once it has drawn. One that draws while hetu quits stays off the screen
function showOnceDrawn(window: BrowserWindow, placement: Placement): void {
  window.once('ready-to-show', () => {
    if (placement.mayShow?.() === false) return
    if (placement.quiet) window.showInactive()
    else window.show()
  })
}

// The editor window on its shell, shown once it has drawn. preload is the shell's, which gives the top frame its bridge
export function openEditor(
  Window: typeof BrowserWindow,
  session: Session,
  packaged: boolean,
  placement: Placement = { quiet: false },
  preload?: string,
): BrowserWindow {
  const preferences = preload === undefined ? webPreferences(session, packaged) : { ...webPreferences(session, packaged), preload }
  const window = new Window({ width: 1100, height: 760, show: false, title: 'hetu', ...ownBar(process.platform), webPreferences: preferences, ...placement.at, ...placement.hide })
  showOnceDrawn(window, placement)
  window.loadURL(EDITOR_URL).catch((err: unknown) => console.error(`the editor page didn't load: ${String(err)}`))
  return window
}

export const TRUSTED_URL = `${SCHEME}://trusted/`

// The Edit menu's items that hetu does itself, named as the browser and macOS name them
export type Edit = 'undo' | 'redo' | 'selectAll'

// The window a menu item was picked over, as main reads it
type PickedOver = { webContents: { getURL(): string, focusedFrame: FrameChain | null, send(channel: 'hetu:edit', which: Edit): void } } | undefined

// The Edit menu's Undo, Redo or Select All. The browser's own knows nothing of a note's history and selects only the lines
// drawn, so with focus in the editor page's own document the page is told which was picked. Anywhere else, a plugin's
// frame and the trusted window included, the system's own action goes to whatever has focus
export function menuEdit(which: Edit, window: PickedOver, system: (action: `${Edit}:`) => void): void {
  const contents = window?.webContents
  if (contents !== undefined && contents.getURL() === EDITOR_URL && childFrameOf(contents.focusedFrame) === null) contents.send('hetu:edit', which)
  else system(`${which}:`)
}

// The page's answer to one with focus in no note: the window's own. The browser announces an Undo or Redo first, so the
// page can stop one that reaches past what holds focus. Never a frame's, had focus gone into one since
export function pageEdit(told: unknown, contents: { focusedFrame: FrameChain | null } & Record<Edit, () => void>): void {
  if ((told === 'undo' || told === 'redo' || told === 'selectAll') && childFrameOf(contents.focusedFrame) === null) contents[told]()
}

type MenuEntry = { role?: string, type?: 'separator', label?: string, accelerator?: string, click?: (item: unknown, window: unknown) => void, submenu?: MenuEntry[] }

// The items of Electron's editMenu role on macOS, as its lib/browser/api/menu-item-roles.ts lists them, with Undo,
// Redo and Select All of hetu's own on the same keys. A role item runs no click of ours, and macOS adds its own items by
// the Edit name
function editMenu(picked: (which: Edit, window: PickedOver) => void): MenuEntry {
  const edit = (label: string, which: Edit, accelerator: string): MenuEntry => ({ label, accelerator, click: (_item, window) => picked(which, window as PickedOver) })
  const roles = (...names: string[]): MenuEntry[] => names.map(role => ({ role }))
  const separator: MenuEntry = { type: 'separator' }
  return { label: 'Edit', role: 'editMenu', submenu: [
    edit('Undo', 'undo', 'CommandOrControl+Z'), edit('Redo', 'redo', 'Shift+CommandOrControl+Z'), separator,
    ...roles('cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete'), edit('Select All', 'selectAll', 'CommandOrControl+A'), separator,
    { label: 'Substitutions', submenu: [...roles('showSubstitutions'), separator, ...roles('toggleSmartQuotes', 'toggleSmartDashes', 'toggleTextReplacement')] },
    { label: 'Speech', submenu: roles('startSpeaking', 'stopSpeaking') },
  ] }
}

// The application menu: none on Windows and Linux, so Electron's default Reload, Close and DevTools keys reach no
// window. On macOS, where the menu bar is the app's, Quit and the standard Edit and Window menus, whose items carry the
// keys for copy, paste and undo there. None of their keys is a core key and none closes a window. A key the page or a
// frame takes never reaches the menu, so each acts once. picked is told of Undo, Redo and Select All
export function appMenu(platform: string, picked: (which: Edit, window: PickedOver) => void): MenuEntry[] | null {
  return platform === 'darwin' ? [{ label: 'hetu', submenu: [{ role: 'quit' }] }, editMenu(picked), { role: 'windowMenu' }] : null
}

// The trusted window: its own OS window with its own taskbar entry, on the fixed trusted page in the trusted session,
// never on top of other windows and shown once it has drawn. preload is the trusted page's own, the bridge alone
export function openTrusted(
  Window: typeof BrowserWindow,
  session: Session,
  packaged: boolean,
  placement: Placement = { quiet: false },
  preload?: string,
): BrowserWindow {
  const preferences = preload === undefined ? webPreferences(session, packaged) : { ...webPreferences(session, packaged), preload }
  const window = new Window({ width: 640, height: 720, show: false, title: 'hetu: security', ...ownBar(process.platform), webPreferences: preferences, ...placement.at, ...placement.hide })
  showOnceDrawn(window, placement)
  window.loadURL(TRUSTED_URL).catch((err: unknown) => console.error(`the trusted page didn't load: ${String(err)}`))
  return window
}

// A core key from the editor window's input as main sees it before the page or any frame does, named the page's own
// way. A frame with focus would hear a key first, so main takes the core keys and hands them to the page
export function coreKeyOfInput(input: { type: string, key: string, code: string, control: boolean, meta: boolean, alt: boolean, shift: boolean }, mac: boolean): CoreKey | null {
  if (input.type !== 'keyDown') return null
  return coreKeyOf({ key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift }, mac)
}

type EditorInput = Parameters<typeof coreKeyOfInput>[0] & { isAutoRepeat: boolean }
type EditorKey = { channel: 'hetu:key', sent: CoreKey } | { channel: 'hetu:view-key', sent: { url: string, key: string } } | { channel: null }

// What main does with a key of the editor window's input before the page or any frame hears it, null to let it go on. A
// core key goes to the page whatever has focus, a held one once. focused is the URL of the frame holding focus. While
// it is a plugin's frame, which hears a key before the page, a key that plugin's views bound goes to the page with the
// frame's URL
export function editorKeyOfInput(input: EditorInput, focused: string | null, bound: ReadonlyMap<string, ReadonlySet<string>>, mac: boolean): EditorKey | null {
  const core = coreKeyOfInput(input, mac)
  if (core !== null) return input.isAutoRepeat ? { channel: null } : { channel: 'hetu:key', sent: core }
  if (input.type !== 'keyDown' || focused === null || !URL.canParse(focused)) return null
  const at = new URL(focused)
  const plugin = at.protocol === `${SCHEME}:` ? frameOwner(at.hostname) : null
  const key = keyName({ key: input.key, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift }, mac)
  if (plugin === null || key === null || bound.get(plugin)?.has(key) !== true) return null
  return { channel: 'hetu:view-key', sent: { url: focused, key } }
}

// The URL of the plugin's frame holding focus when Enter went down in it, which the page counts as the human's press
// there for an open from that plugin's frames. Only that key and only that it went down, never the text typed, null
// for any other key or with focus outside a plugin's frame
export function frameKeyOfInput(input: EditorInput, focused: string | null): string | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat || input.control || input.meta || input.alt) return null
  if (input.key !== 'Enter' || focused === null || !URL.canParse(focused)) return null
  const at = new URL(focused)
  return at.protocol === `${SCHEME}:` && frameOwner(at.hostname) !== null ? focused : null
}

// A frame as main reads it from the focused frame up, Electron's WebFrameMain
type FrameChain = { readonly url: string, readonly parent: FrameChain | null }

// The URL of the editor page's own frame that focus is in or inside of, null with focus in the page itself or nowhere
export function childFrameOf(focused: FrameChain | null): string | null {
  if (focused === null || focused.parent === null) return null
  let frame = focused
  while (frame.parent !== null && frame.parent.parent !== null) frame = frame.parent
  return frame.url
}

// Whether a key let go on is typed in one of the editor page's frames, a modifier alone aside. The page alone never
// hears it and is told only that one was, never which
export function typedInFrame(input: Omit<EditorInput, 'code' | 'isAutoRepeat'>, frame: string | null): boolean {
  return frame !== null && input.type === 'keyDown' && keyName({ key: input.key, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift }, false) !== null
}

export type SentToPage = Exclude<EditorKey, { channel: null }> | { channel: 'hetu:shortcut', sent: { key: string } } | { channel: 'hetu:press', sent: { key: true, url: string } } | { channel: 'hetu:key-dropped', sent: null }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

// The page's word on where its frames sit, null for anything else, which leaves no frame let in past the next press
export function framePlacesOf(told: unknown): FramePlaces | null {
  const { width, height, boxes } = (typeof told === 'object' && told !== null ? told : {}) as Record<string, unknown>
  if (!finite(width) || !finite(height) || !Array.isArray(boxes) || boxes.length > MAX_FRAME_PLACES) return null
  const placed: FramePlace[] = []
  for (const box of boxes as unknown[]) {
    const { url, left, top, width: wide, height: high } = (typeof box === 'object' && box !== null ? box : {}) as Record<string, unknown>
    if ((typeof url !== 'string' && url !== null) || !finite(left) || !finite(top) || !finite(wide) || !finite(high)) return null
    placed.push({ url, left, top, width: wide, height: high })
  }
  return { width, height, boxes: placed }
}

// A press main pushed to the page, at its point on the page and with the page's size then, both in the page's own
// coordinates
export type PagePress = { x: number, y: number, width: number, height: number }

const holds = (box: FramePlace, press: PagePress) => press.x >= box.left && press.x < box.left + box.width && press.y >= box.top && press.y < box.top + box.height

// The frame let in after a press main pushed. A press the frame let in takes, as the page last placed its boxes, keeps
// it: inside its box and inside no box drawn over it, another frame sharing its place or anything of the page's own such
// as a menu, a popover or a dialog. A press anywhere else ends it at once. So does any press while the page is held,
// which main can tell only by the page's size: its frames were placed at a size other than the window's now, so the
// window was resized or zoomed and the page hasn't placed them again. With no word yet on where frames sit, or with the
// frame let in in no box or in more than one, every press ends it. Main never lets a frame in by itself: only the
// page's word does, matched on the frame's ticket
export function letInAfterPress(letIn: string | null, press: PagePress, places: FramePlaces | null): string | null {
  if (letIn === null || places === null) return null
  if (Math.abs(places.width - press.width) > 1 || Math.abs(places.height - press.height) > 1) return null
  const ticket = ticketUrlOf(letIn)
  if (ticket === null) return null
  const ranks = places.boxes.flatMap((box, rank) => (box.url !== null && ticketUrlOf(box.url) === ticket ? [rank] : []))
  if (ranks.length !== 1) return null
  const rank = ranks[0]!
  if (!holds(places.boxes[rank]!, press)) return null
  return places.boxes.slice(rank + 1).some(over => holds(over, press)) ? null : letIn
}

// The editor page's channels to main and back, as Electron's webContents has them
type PageChannels = {
  ipc: { on(channel: string, listener: (event: { senderFrame: unknown }, told: unknown) => void): unknown }
  send(channel: string, ...args: unknown[]): void
}

// What main knows of the frame the editor page let focus into. The page's word lets a frame in, the press it last
// heard of numbered, and main takes it only once the page heard every press main pushed, so a word older than a press
// never undoes what that press ended. Main tests each press itself against where the page last placed its frames
export class LetIn {
  // How many shortcuts main took out of a frame, each of which moves focus. Counted beside the presses, whose number
  // says which press the page heard
  private moves = 0
  private url: string | null = null
  private places: FramePlaces | null = null
  private presses = 0

  // Hears the page's words on its window's channels, those fromPage lets through alone. The page's ask for the last press
  // is answered at once on the way the presses take, so the answer reaches the page after every press pushed before it
  listen(contents: PageChannels, fromPage: (event: { senderFrame: unknown }) => boolean): void {
    contents.ipc.on('hetu:focus-let-in', (event, told) => fromPage(event) && this.told(told))
    contents.ipc.on('hetu:frames-at', (event, told) => fromPage(event) && this.placed(told))
    contents.ipc.on('hetu:presses-asked', (event, ask) => fromPage(event) && contents.send('hetu:presses-pushed', { ask, n: this.presses }))
  }

  // The frame let in, null for none, so a key headed for any frame is dropped
  current(): string | null {
    return this.url
  }

  // The page's word: the URL main served the frame from, or none, the number of the last press it heard and how many
  // shortcuts taken out of a frame. One that says nothing of them heard none
  told(told: unknown): void {
    const { url, seen, moves = 0 } = (typeof told === 'object' && told !== null ? told : {}) as Record<string, unknown>
    if (typeof url !== 'string') this.url = null
    else if (seen === this.presses && moves === this.moves) this.url = url
  }

  // The page's word on where its frames sit
  placed(told: unknown): void {
    this.places = framePlacesOf(told)
  }

  // A press main pushes to the page, tested before the page hears it. Its number goes with it
  pressed(press: PagePress): number {
    this.url = letInAfterPress(this.url, press, this.places)
    return ++this.presses
  }

  // What main does with a key of the window's input, as guardedKeyOf says for the frame let in. A shortcut taken out of
  // that frame moves focus, so its let-in ends here and not once the page acts: with the page held, what is typed next is
  // dropped and never reaches the frame. A word the page sent before it heard the shortcut lets nothing in again
  key(input: EditorInput, focus: Focus, keys: { bound: ReadonlyMap<string, ReadonlySet<string>>, shortcuts: ReadonlySet<string> }, mac: boolean): KeyDone {
    const done = guardedKeyOf(input, focus, this.url, keys.bound, mac, keys.shortcuts)
    if (done.sent?.channel !== 'hetu:shortcut') return done
    this.url = null
    return { prevented: true, sent: { channel: 'hetu:shortcut', sent: { ...done.sent.sent, moves: ++this.moves } } }
  }

  // The page went, and with it every frame, press and shortcut it heard
  unloaded(): void {
    this.moves = 0
    this.url = null
    this.places = null
    this.presses = 0
  }
}

type Focus = { focused: string | null, frame: string | null }
type KeyDone = { prevented: boolean, sent: SentToPage | { channel: 'hetu:shortcut', sent: { key: string, moves: number } } | null }

// What main does with a key of the editor window's input: prevented keeps it from the page and every frame, sent goes
// to the page. focus.focused is the URL of the frame holding focus and focus.frame the page's own frame it is in or
// inside of, null with focus in the page. letIn is the frame the page let focus into, by a press in it or the core's
// own move. Frames are matched on their ticket, which a frame moving within its own page keeps. A key headed for any
// other of the page's frames stops here, so a frame that took focus itself hears none of it and the page takes focus
// back from it at once. An IME composing in the frame starts with such a key, Process, which main sees and the
// composition it starts never does, so it follows focus to the note. Only a core key still goes on to the page. From
// the frame let in, and any frame inside it, a shortcut a view declares goes to the page too, after the frame's own bound
// keys. Nothing else of what is typed there does, least of all a key a plugin bound for notes
export function guardedKeyOf(
  input: EditorInput,
  focus: Focus,
  letIn: string | null,
  bound: ReadonlyMap<string, ReadonlySet<string>>,
  mac: boolean,
  shortcuts: ReadonlySet<string> = new Set(),
): { prevented: boolean, sent: SentToPage | null } {
  const took = editorKeyOfInput(input, focus.focused, bound, mac)
  if (took !== null && took.channel !== 'hetu:view-key') return { prevented: true, sent: took.channel === null ? null : took }
  if (focus.frame !== null) {
    const ticket = ticketUrlOf(focus.frame)
    if (ticket === null || ticket !== ticketUrlOf(letIn)) return { prevented: true, sent: { channel: 'hetu:key-dropped', sent: null } }
  }
  if (took !== null) return { prevented: true, sent: took }
  const key = focus.frame === null || input.type !== 'keyDown' ? null : keyName({ key: input.key, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift }, mac)
  if (key !== null && shortcuts.has(key)) return { prevented: true, sent: { channel: 'hetu:shortcut', sent: { key } } }
  const url = frameKeyOfInput(input, focus.focused)
  return { prevented: false, sent: url === null ? null : { channel: 'hetu:press', sent: { key: true, url } } }
}

