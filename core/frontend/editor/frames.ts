import { ticketUrlOf } from '../../api/ids.ts'
import { dragTokenOf, type FrameAsks, FrameInbox, frameAsks, type FramePlaces, OpenHold } from '../../api/ui-limits.ts'
import { later } from '../lib/later.ts'
import { useUpActivation } from '../lib/user-activation.ts'
import type { Rect } from './drag.ts'
import { LastPress } from './last-press.ts'
import { type Laid, laidSize, lay, showWaiting, type Size } from './lay.ts'
import { Parked } from './parked.ts'
import { PressAsks } from './press-asks.ts'
import { placesOf } from './press-boxes.ts'
import type { CoreLink } from './link.ts'

// View frames: a view whose plugin draws it in a frame of its own files, for a canvas or its own framework. Main mints
// a single-use URL on the plugin's own host for each mount, served from the bytes the plugin started with, and the
// frame's src is that URL as main answered it, so each plugin's frames get a renderer of their own. The frame is
// sandboxed with scripts only, so its origin is opaque. It gets a port on its first load and on any later one it is
// removed and main records frame.navigated, so a navigated frame never gets a port. A frame talks only to its own
// plugin's worker through the drawer, plain data as JSON text within the cap at a rate. Frames sit in the lifted layer
// over their slots and are never moved in the DOM, which would load them again. Focus goes into a frame when the human
// presses in it, as main tells the page of every press. A frame's own focus does nothing without the human's activation
// in it, by the focus-without-user-activation policy. A frame that takes focus any other way, within the 5 s an
// activation lasts, is pulled back to the note or the view a shortcut opened once main answered that it pushed no press
// the page didn't hear, and loses focus to the note's title after 50 ms with no answer, until main's word says whose it
// is. With the human's press in another frame the last thing they did, it is pulled back to the title and stays there,
// so what they type for that frame changes no note. Caught twice in 5 s, it loses that activation too once it ends the
// turn it is in and takes no focus until the human's next input in it. Main drops each key headed for a frame other
// than the one the page told it it let in, so the frame hears none of what the human types meanwhile. hetu's theme is
// offered to every frame as the page sets it, never checked or forced on one. A frame may ask hetu to open a note,
// which is the human's only right after the human pressed in one of its plugin's frames, one open each press, and else
// the plugin's own. One that reaches the page before main's push of its press waits a little for it. A note dragged out
// of a frame carries a token main minted for its plugin and note, and dropped on the editor it opens as the human's
// once main answers the token

// How long after a press, or the core's own move, focus may still go into that frame
export const FOCUS_GRACE_MS = 500
// While a frame holds focus the page hears nothing when another frame takes it, so it looks again this often
export const FOCUS_WATCH_MS = 50
// A frame caught again this soon loses the activation it does it with. As long as Chromium's activation lasts
export const THEFTS_WITHIN_MS = 5000

// Who put focus in a frame: the human by a press that landed in it or the core by its own move, each counted for one
// move into that frame and only for a short while. Any other move into a frame is the frame's own
export class FocusGuard {
  private readonly clock: () => number
  private allowed: { instance: string, at: number } | null = null
  // The frame let in last, while focus stays in it
  private holder: string | null = null
  // Whether a frame holds focus with no press seen, until focus leaves every frame or one is let in: waiting while main's
  // push of the press behind it could still be on its way, over once it can't be
  private hold: 'waiting' | 'over' | null = null

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock
  }

  // A press landed in this frame, or on the page's own elements with null, or the core is moving focus there itself.
  // A frame holding focus keeps it only through a press in it, since the page may not see focus leave and come back
  allow(instance: string | null): void {
    this.allowed = instance === null ? null : { instance, at: this.clock() }
    if (instance !== this.holder) this.holder = null
  }

  // Focus is in this frame now: true when it was let in already or just allowed. A press credit for another frame stays
  // for that frame, which focus may not have reached yet
  entered(instance: string): boolean {
    const allowed = this.allowed
    if (allowed?.instance === instance) this.allowed = null
    if (this.holder === instance) return true
    const ok = allowed?.instance === instance && this.clock() - allowed.at <= FOCUS_GRACE_MS
    this.holder = ok ? instance : null
    return ok
  }

  // Focus is in this frame now, with no press of its own seen yet: in when let in, wait while main's push of the press
  // that put it there could still be on its way and taken once settled says it can't be. A move from one frame on hold to
  // another starts no new hold, so frames taking turns never hold off the verdict. Taken at once with atOnce, as for a
  // key main dropped, which comes after every press main pushed before it. Main drops the keys headed for the frame
  // meanwhile, so the wait leaks none
  judge(instance: string, atOnce = false): 'in' | 'wait' | 'taken' {
    if (this.entered(instance)) {
      this.hold = null
      return 'in'
    }
    if (atOnce) this.hold = 'over'
    this.hold ??= 'waiting'
    return this.hold === 'over' ? 'taken' : 'wait'
  }

  // The page heard every press main pushed before the frame took focus, or main stayed silent
  settled(): void {
    this.hold = 'over'
  }

  // Whether focus is in this frame, let in
  holding(instance: string): boolean {
    return this.holder === instance
  }

  // The frame let in, while focus stays in it, null for none
  letIn(): string | null {
    return this.holder
  }

  // The frame a press may still bring focus into, null for none
  awaited(): string | null {
    const allowed = this.allowed
    return allowed !== null && this.clock() - allowed.at <= FOCUS_GRACE_MS ? allowed.instance : null
  }

  // Focus is in the page's own document again. A press credit not yet used goes with it unless keepCredit says the page
  // moved focus itself
  left(keepCredit = false): void {
    this.holder = null
    if (!keepCredit) this.allowed = null
    this.hold = null
  }
}

// Which load a frame is at: the first gets the port, any later one means it navigated
export class FrameLoads {
  private readonly loads = new Map<string, number>()

  started(instance: string): void {
    this.loads.set(instance, 0)
  }

  loaded(instance: string): 'port' | 'navigated' | 'gone' {
    const count = this.loads.get(instance)
    if (count === undefined) return 'gone'
    this.loads.set(instance, count + 1)
    return count === 0 ? 'port' : 'navigated'
  }

  ended(instance: string): void {
    this.loads.delete(instance)
  }
}

// A view frame's element, hidden until laid out. The source is set last, after every attribute the frame's first load
// reads and before the frame joins the page, so its first load is its own page and never about:blank
export function createFrameElement(page: Document, url: string): HTMLIFrameElement {
  const element = page.createElement('iframe')
  element.className = 'hetu-frame'
  // Scripts only: no same origin, no top navigation, no forms, no popups
  element.setAttribute('sandbox', 'allow-scripts')
  element.setAttribute('referrerpolicy', 'no-referrer')
  // Its focus(), window.focus(), showModal(), select() and the rest do nothing without the human's activation in it,
  // with the Blink feature main turns on, so it can't take focus or an IME composition from the note
  element.setAttribute('allow', "focus-without-user-activation 'none'")
  element.hidden = true
  // Tab never moves into a frame, which no press would have let in
  element.tabIndex = -1
  element.src = url
  return element
}

type Mounted = {
  owner: string
  frame: string
  element: HTMLIFrameElement | null
  box: Laid | null
  url: string | null
  port: MessagePort | null
  inbox: FrameInbox
  asks: FrameAsks
  // When it was last caught taking focus on its own
  stoleAt: number
}

export class Frames {
  private readonly link: CoreLink
  private readonly host: HTMLElement
  private readonly relay: (owner: string, instance: string, data: unknown) => void
  private readonly loads = new FrameLoads()
  private readonly mounted = new Map<string, Mounted>()
  // The frames removed for navigating, which stay removed until their view closes, so a later layout pass never mounts
  // a fresh one that gets a port
  private readonly navigated = new Set<string>()
  private readonly gone: (instance: string) => boolean
  private readonly guard = new FocusGuard()
  private readonly credit = new OpenHold(() => performance.now(), later)
  private checking = false
  private watch: ReturnType<typeof setInterval> | null = null
  // Main asked which press it pushed last, while a frame holds focus with no press seen
  private readonly asks = new PressAsks(ask => this.onAsk?.(ask), (due, last) => this.waitOver(due, last), () => this.check(), () => this.unasked(), later)
  // The frames that lost focus with main's answer still to come
  private readonly parked = new Parked()
  // The element the page moved focus to by itself, as an open hid what held it or back from a frame, the human's own
  // move to it aside
  private restedOn: Element | null = null
  // Where focus went as the page last took it back from a frame and when, null once it or the human moved it since
  private gaveBack: { to: Element, at: number } | null = null
  // The human's press in a frame while it is the last thing they did
  private readonly lastPress = new LastPress(() => this.acts())
  // The frame caught taking focus and not yet out of it, told once
  private caught: string | null = null
  // Told the URL main served the frame from that focus was let into, null once focus is in no frame let in, so main
  // drops a key headed for any other frame before the page sees that frame take focus. seen is the number of the last
  // press main pushed that the page heard, so main takes no word older than a press it tested itself, and moves that of
  // the shortcuts main took out of a frame
  onLetIn: ((url: string | null, seen: number, moves: number) => void) | null = null
  // The URL main was told last, undefined to tell it again whatever it is
  private lastTold: string | null | undefined = null
  // The number of the last press main pushed
  private seen = 0
  // How many shortcuts main took out of a frame, as the last it sent said
  private moves = 0
  // Told where the frames on screen sit whenever that changed, so main tests each press against them itself
  onPlaced: ((places: FramePlaces) => void) | null = null
  // What main was told last of where the frames sit, as JSON
  private lastPlaced: string | null = null
  // Told the URL main served the frame from once for each time it took focus on its own
  onTheft: ((url: string) => void) | null = null
  // Told once a frame was taken out for loading anew, whose place may say so
  onNavigated: (() => void) | null = null
  // Told to take focus from the frame holding it, or from the title where it rested. note gives it back to the note or
  // to the view a shortcut opened, wait rests it on the title while main's answer is late, and title leaves it there: with
  // a press in a frame the last thing the human did, whether that frame's focus came too late for it or another frame
  // took focus, so no key after it is meant for the note
  onBack: ((to: 'note' | 'title' | 'wait') => void) | null = null
  // Asks main for the number of the last press it pushed, which answered takes
  onAsk: ((ask: number) => void) | null = null
  // Told a note to open for owner: human for one a frame of owner's asked right after the human's press in one of them,
  // or a note dragged out of one, else the plugin's own open. dropped is what acts answered at its drop, null for one not
  // dragged. A dragged one opens only where the luoshu resolves it inside owner's read
  onOpen: ((owner: string, path: string, human: boolean, dropped: number | null) => void) | null = null
  // Asked at a drop how many times the human acted so far
  acts: () => number = () => 0
  // Told each press, or Enter counted as one, that landed in a frame, which the page alone never hears
  onPress: (() => void) | null = null
  // Asked whether owner still reaches a note its frame waited for the press to open, as it opens as the human's
  reaches: ((owner: string, path: string) => Promise<boolean>) | null = null
  // The theme's variables as last offered to the frames
  private variables: Readonly<Record<string, string>> = {}
  // The theme main last took, as JSON, so one main refused is sent again with the next offer
  private offered: string | null = null

  // relay hands what a frame sent to its owner's worker. gone says an instance is closed or its owner down
  constructor(link: CoreLink, host: HTMLElement, relay: (owner: string, instance: string, data: unknown) => void, gone: (instance: string) => boolean) {
    this.link = link
    this.host = host
    this.relay = relay
    this.gone = gone
    // Drops anywhere in the window holding the frames. A drag lands on the empty stage too, and its text never lands in
    // a note
    const page = host.ownerDocument?.defaultView
    page?.addEventListener('dragover', event => {
      if (event.target instanceof Element && event.target.closest('#empty') !== null) event.preventDefault()
    }, true)
    page?.addEventListener('drop', event => void this.dropped(event), true)
  }

  // The theme's variables as the page draws with them, to each frame with its port and to each holding one when they
  // change, as an object so no text a worker sends reads as one. Main gets them for the stylesheet at the root of each
  // frame's ticket until it takes them
  theme(variables: Readonly<Record<string, string>>): void {
    const text = JSON.stringify(variables)
    if (text !== JSON.stringify(this.variables)) {
      this.variables = variables
      for (const held of this.mounted.values()) held.port?.postMessage({ v: 1, kind: 'theme', variables })
    }
    if (text === this.offered) return
    void this.link.call('editor.theme', { variables }).then(got => {
      if (got.ok) this.offered = text
    })
  }

  // The frame drawing a view instance laid over its slot, mounted on first use, or hidden while no slot holds it
  place(owner: string, instance: string, frame: string, box: Laid | null): void {
    if (this.navigated.has(instance)) return
    let held = this.mounted.get(instance)
    if (held !== undefined && (held.owner !== owner || held.frame !== frame)) {
      this.remove(instance, false)
      held = undefined
    }
    if (held === undefined) {
      held = { owner, frame, element: null, box: null, url: null, port: null, inbox: new FrameInbox(() => performance.now()), asks: frameAsks(() => performance.now()), stoleAt: -Infinity }
      this.mounted.set(instance, held)
      void this.mount(instance, held)
    }
    held.box = box
    this.lay(held)
  }

  // A press main pushed: down or up at its point on the page, or Enter in the focused frame served from url,
  // counted only while focus is in it by a press or the core's own move
  pushed(press: unknown): void {
    const { down, x, y, n, key, url } = (typeof press === 'object' && press !== null ? press : {}) as Record<string, unknown>
    const instance = key === true && typeof url === 'string' ? this.instanceAt(url) : null
    const owner = instance === null ? undefined : this.mounted.get(instance)?.owner
    if (instance !== null && owner !== undefined && this.guard.holding(instance)) {
      this.credit.keyed(owner)
      this.onPress?.()
    }
    if (typeof x !== 'number' || typeof y !== 'number') return
    if (down === true && typeof n === 'number') this.seen = n
    if (down === true) {
      this.pressed(x, y)
      this.asks.pressed(this.seen)
    } else if (down === false) this.released(x, y)
  }

  // Main's word that the human pressed at this point of the page, in a frame or not. The frame drawn there may take
  // focus from it, and its plugin's frames may open a note as the human's
  private pressed(x: number, y: number): void {
    const found = this.at(document.elementFromPoint(x, y))
    const onTitle = found !== null && this.leftForTitle()
    this.guard.allow(found?.[0] ?? null)
    this.credit.pressed(found?.[1].owner ?? null)
    if (found !== null) this.onPress?.()
    // The press behind focus the page took from this frame. It is given back unless the human moved it in the page since
    const resting = this.parked.resting()
    if (found !== null && this.parked.drop(found[0]) && resting) this.focusFrame(found[0])
    this.lastPress.pressed(found?.[0] ?? null, onTitle)
    // Main is told the frame still let in again after each press, with its number, so a word main set aside as older
    // than a press it pushed since, or a frame main judged outside by places it hadn't heard yet, comes right once the
    // page heard every press. With none let in there is nothing to right, as main lets in only on the page's word
    if (this.guard.letIn() !== null) this.lastTold = undefined
    this.reportLetIn()
    if (found === null) return
    // It waits for its press no longer, and is let in now if it holds focus. One let in already keeps this press for the
    // focus it brings
    this.asks.letIn(found[0])
    if (!this.guard.holding(found[0]) && this.at(document.activeElement)?.[0] === found[0]) this.check()
  }

  // The page took focus back from a frame just before it heard this press in one. Main's word can be late, and the focus
  // taken back that of the frame pressed, taken from it unseen, so focus goes on to the title or stays there. Whether it
  // is there now. The focus a press in time brings comes after and is let in all the same
  private leftForTitle(): boolean {
    const { gaveBack } = this
    if (gaveBack === null || document.activeElement !== gaveBack.to || performance.now() - gaveBack.at > THEFTS_WITHIN_MS) return false
    this.onBack?.('title')
    return true
  }

  // The human pressed in the page itself, which main's push says only later. Focus stays where that press leaves it
  pagePressed(): void {
    this.lastPress.end()
    this.gaveBack = null
    this.parked.humanMoved()
  }

  // Main's answer to the page's ask
  answered(pushed: unknown): void {
    this.asks.answered(pushed)
  }

  // No press main pushed can still let in these frames, the one holding focus among them or not. last says no other
  // frame that took focus still waits
  private waitOver(due: string[], last: boolean): void {
    const holding = this.at(document.activeElement)
    const taken = holding !== null && due.includes(holding[0])
    if (taken) {
      this.parked.drop(holding[0])
      this.asks.told(holding[0])
    }
    const parked = this.parked.end(due, last)
    if (holding === null && parked.to === 'note') this.giveBack(due.some(instance => this.lastPress.takenBy(instance)))
    for (const [instance, url] of parked.taken) {
      this.asks.told(instance)
      if (url !== null) this.onTheft?.(url)
      const held = this.mounted.get(instance)
      if (held !== undefined) this.countTheft(held)
    }
    if (holding === null) return
    // One whose own wait isn't over took focus from one of these with the page hearing nothing
    if (taken) this.guard.settled()
    this.check()
  }

  // Main's word that the human let go of a press at this point of the page
  private released(x: number, y: number): void {
    this.credit.released(this.at(document.elementFromPoint(x, y))?.[1].owner ?? null)
  }

  // This frame was caught taking focus on its own. It can only do so for the 5 s its human's last input in it lasts, so
  // the second time in them the page uses that input up and the frame can take none until the human's next one in it. A
  // frame hears of it between two turns of its own, so one that never ends a turn goes on until it does or the 5 s end
  private countTheft(held: Mounted): void {
    const now = performance.now()
    if (now - held.stoleAt <= THEFTS_WITHIN_MS) useUpActivation()
    held.stoleAt = now
  }

  // Focus moved, in the page or into a frame. It is checked once the move is done, since focus pulled back while the
  // move still runs is moved on again by it. On an element of the page's own it left every frame, which is told at
  // once, since a frame can take it back before the check and look as if it never left. by says who moved it to an element
  // of the page: the page by itself to rest as an open hid what held it, the page taking it back from a frame, or the
  // human, null for a move into a frame or out of the window
  focusMoved(by: 'rest' | 'back' | 'human' | null = null): void {
    const active = document.activeElement
    if (active !== null && active !== document.body && this.at(active) === null) {
      if (by === 'human') this.parked.humanMoved()
      this.lastPress.inPage(by)
      this.restedOn = by === 'rest' || by === 'back' ? active : null
      if (by !== null) this.gaveBack = by === 'back' ? { to: active, at: performance.now() } : null
      this.left()
    }
    // Main is asked as focus lands and not once the move is done, so a frame keeping the page busy doesn't hold off the
    // verdict by one more turn of it
    const into = this.unasked()
    if (into !== null) this.asks.start(into)
    if (this.checking) return
    this.checking = true
    setTimeout(() => {
      this.checking = false
      this.check()
    }, 0)
  }

  // Focus the page itself moved to its own element leaves no frame whose press is on its way, so a frame that keeps
  // taking focus never costs the human their press in another
  private left(): void {
    if (!this.parked.any()) this.asks.end()
    const active = document.activeElement
    this.guard.left(active !== null && active === this.restedOn && this.awaitingFocus())
    this.reportLetIn()
  }

  // Whether a press may still bring focus into a frame: one the page heard, or one main's word of is still to come, for
  // the frame holding focus with no press seen or one the page took it from meanwhile. The second ends with the wait for
  // main's answer, or as the human moves focus in the page
  pressOnItsWay(): boolean {
    return this.awaitingFocus() || this.unasked() !== null || this.parked.resting()
  }

  // Whether a press main pushed may still bring focus into a frame on screen, which the page sees only after
  private awaitingFocus(): boolean {
    const awaited = this.guard.awaited()
    return awaited !== null && (this.mounted.get(awaited)?.box ?? null) !== null
  }

  // Focus no frame may keep goes to the title when it is meant for the frame the human pressed last, else to the note, or
  // to the title for now while main's answer is late
  private giveBack(toTitle: boolean, late = false): void {
    this.onBack?.(toTitle ? 'title' : late ? 'wait' : 'note')
    if (toTitle) this.lastPress.onTitle()
  }

  // Focus taken from this frame. With nothing shown to take it, the frame lets go of it to the page itself, and one that
  // keeps it all the same is looked at again
  private takeBack(held: Mounted, toTitle: boolean, late = false): void {
    this.giveBack(toTitle, late)
    if (held.element !== null && document.activeElement === held.element) held.element.blur()
    this.watching(true)
  }

  // The frame holding focus that no press let in, nor one that may still bring focus into it, null for none
  private unasked(): string | null {
    const instance = this.at(document.activeElement)?.[0] ?? null
    return instance === null || this.guard.holding(instance) || this.guard.awaited() === instance ? null : instance
  }

  // atOnce judges a frame holding focus with no press seen at once, with no ask
  private check(atOnce = false): void {
    const found = this.at(document.activeElement)
    if (found === null) {
      this.left()
      this.caught = null
      this.watching(false)
      return
    }
    const [instance, held] = found
    const verdict = this.guard.judge(instance, atOnce)
    this.reportLetIn()
    const toTitle = verdict !== 'in' && this.lastPress.takenBy(instance)
    if (verdict === 'wait') {
      this.asks.start(instance)
      if (!this.asks.late()) return
      this.parked.add(instance, held.url, toTitle)
      this.takeBack(held, toTitle, true)
      return
    }
    this.parked.drop(instance)
    if (!this.parked.any()) this.asks.end()
    if (verdict === 'in') {
      this.asks.letIn(instance)
      this.lastPress.letIn(instance)
      this.caught = null
      this.watching(true)
      return
    }
    const again = this.caught === instance
    this.caught = instance
    this.countTheft(held)
    this.takeBack(held, toTitle)
    if (!again && held.url !== null) this.onTheft?.(held.url)
  }

  // Main dropped a key headed for the frame holding focus, which the page didn't let in. Focus is taken back at once,
  // not once the page sees the move, so a composition that key started follows focus to the note or the title
  keyDropped(): void {
    this.lastPress.keyDropped()
    if (this.at(document.activeElement) !== null) this.check(true)
  }

  // The core moving focus into a frame itself, which the guard lets in
  focusFrame(instance: string): void {
    const element = this.mounted.get(instance)?.element
    if (element === null || element === undefined) return
    this.guard.allow(instance)
    element.focus()
  }

  // Main took a shortcut out of the frame holding focus and ended its let-in, so it ends here too, with any press still to
  // bring focus into a frame, before the page moves focus. The frame gets it back only by a new press or the core's move
  shortcutTaken(moves: unknown): void {
    if (typeof moves === 'number') this.moves = moves
    this.guard.left()
    this.reportLetIn()
  }

  // Main told the frame focus is let into whenever it changed
  private reportLetIn(): void {
    const instance = this.guard.letIn()
    const url = instance === null ? null : this.mounted.get(instance)?.url ?? null
    if (url === this.lastTold) return
    this.lastTold = url
    this.onLetIn?.(url, this.seen, this.moves)
  }

  // Main told where each frame on screen sits whenever that changed, and what a press could land on over it, in the
  // page's own coordinates and with the page's size, so main tests a press it pushes against them before the page hears
  // it. The layout calls it once it placed everything, the frames among the rest
  placed(): void {
    const view = this.host.ownerDocument?.defaultView
    const boxes = placesOf(this.host, element => this.at(element)?.[1].url ?? null)
    const places = { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0, boxes }
    const text = JSON.stringify(places)
    if (text === this.lastPlaced) return
    this.lastPlaced = text
    this.onPlaced?.(places)
  }

  // Something of the page's own drawn over the frames may have changed, such as a menu or a dialog opening, so main
  // is told again at once, since the page's observer calls this in a microtask that comes before any input task, and a
  // frame's wait would let a press reach a frame under it unheard. The observer already merges a batch of changes
  overChanged(): void {
    this.placed()
  }

  private watching(on: boolean): void {
    if (on && this.watch === null) this.watch = setInterval(() => this.check(), FOCUS_WATCH_MS)
    if (!on && this.watch !== null) {
      clearInterval(this.watch)
      this.watch = null
    }
  }

  // The instance whose frame main served under the ticket of this URL, which a frame moving within its own page by
  // hash or history keeps, as main matches it
  instanceAt(url: string): string | null {
    const ticket = ticketUrlOf(url)
    if (ticket === null) return null
    for (const [instance, held] of this.mounted) if (ticketUrlOf(held.url) === ticket) return instance
    return null
  }

  // The frame that is this element, with its instance
  private at(element: Element | null): [string, Mounted] | null {
    for (const entry of this.mounted) if (element !== null && entry[1].element === element) return entry
    return null
  }

  private lay(held: Mounted): void {
    if (held.element !== null) lay(held.element, held.box)
  }

  // The frame of a view that waits, shown scaled in a box and inert. A let-in or a press that could still bring focus into it
  // ends first, so main drops any key headed for it. The human's last press in it still counts, as it lets nothing in and only
  // keeps what they type next out of the note. False with nothing of it to show, as it mounts none
  showWaiting(instance: string, box: Rect, show: number): boolean {
    const held = this.mounted.get(instance)
    if (held?.element == null) return false
    held.box = null
    this.lastPress.waits(instance)
    if (this.guard.letIn() === instance || this.guard.awaited() === instance) this.guard.left()
    const stands = showWaiting(held.element, box, show)
    this.reportLetIn()
    return stands
  }

  // The size its frame was last laid at, null for a view with none, removed where it went for loading anew
  laidSize(instance: string): Size | 'removed' | null {
    if (this.navigated.has(instance)) return 'removed'
    const element = this.mounted.get(instance)?.element ?? null
    return element === null ? null : laidSize(element)
  }

  // Frames not placed this time are hidden, and removed once their view closed or went down. In the grid, where a view goes
  // for want of room or by its plugin with nothing done by the human, what they type for it next stays out of the note
  forget(keep: ReadonlySet<string>, inGrid: boolean): void {
    for (const instance of this.navigated) if (this.gone(instance)) this.navigated.delete(instance)
    for (const [instance, held] of this.mounted) {
      if (keep.has(instance)) continue
      if (inGrid) this.lastPress.waits(instance)
      if (this.gone(instance)) this.remove(instance, false)
      else {
        held.box = null
        this.lay(held)
      }
    }
  }

  // A message from the owner's worker to its frame, once the frame has its port
  post(owner: string, instance: string, data: unknown): 'not-found' | 'unavailable' | null {
    const held = this.mounted.get(instance)
    if (held === undefined || held.owner !== owner) return 'not-found'
    if (held.port === null) return 'unavailable'
    held.port.postMessage(JSON.stringify(data))
    return null
  }

  remove(instance: string, navigated: boolean): void {
    const held = this.mounted.get(instance)
    if (held === undefined) return
    this.mounted.delete(instance)
    if (navigated) this.navigated.add(instance)
    this.loads.ended(instance)
    this.credit.forget(held.owner)
    this.credit.drop(instance)
    held.port?.close()
    held.element?.remove()
    // A frame holding focus as it goes holds it no longer, so a later frame given the same instance isn't let in by it
    if (this.guard.letIn() === instance) this.guard.left()
    this.reportLetIn()
    this.placed()
    if (held.url !== null) void this.link.call('editor.frameGone', { url: held.url, navigated }, { by: held.owner })
  }

  // Every frame, when the page's plugins went
  clear(): void {
    this.navigated.clear()
    for (const instance of [...this.mounted.keys()]) this.remove(instance, false)
  }

  private async mount(instance: string, held: Mounted): Promise<void> {
    const got = await this.link.call('editor.frame', { plugin: held.owner, frame: held.frame })
    if (!got.ok || this.mounted.get(instance) !== held) return
    const url = (got.result as { url: string }).url
    held.url = url
    const element = createFrameElement(document, url)
    element.dataset.hetuView = instance
    element.dataset.hetuOwner = held.owner
    element.addEventListener('load', () => this.loaded(instance, held))
    held.element = element
    this.loads.started(instance)
    this.host.append(element)
    this.lay(held)
    this.placed()
  }

  private loaded(instance: string, held: Mounted): void {
    if (this.mounted.get(instance) !== held) return
    const load = this.loads.loaded(instance)
    if (load === 'navigated') {
      this.remove(instance, true)
      this.onNavigated?.()
      return
    }
    if (load !== 'port' || held.element?.contentWindow == null) return
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = event => {
      if (typeof event.data !== 'string') {
        this.asked(instance, held, event.data)
        return
      }
      const taken = held.inbox.take(event.data)
      if (taken.ok && this.mounted.get(instance) === held) this.relay(held.owner, instance, taken.data)
    }
    held.port = port1
    // '*' is the only target a frame sandboxed to scripts alone accepts, since its origin is opaque. The port goes only
    // on the first load of the single-use path main served, and a frame that navigates after it is removed with no port
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    held.element.contentWindow.postMessage({ v: 1, kind: 'view', variables: this.variables }, '*', [port2])
  }

  // What a frame asked of hetu itself. An open is the human's only on their press in a frame of its plugin's. One that
  // waited for the press opens nothing once its view is gone or its plugin reaches the note no longer
  private asked(instance: string, held: Mounted, message: unknown): void {
    const taken = held.asks(message)
    if (taken === null || this.mounted.get(instance) !== held) return
    const { ask } = taken
    if (ask.kind === 'open') {
      if (!taken.ok) return
      this.credit.open(held.owner, instance, (human, waited) => {
        if (waited) void this.opensLate(instance, held, ask.path, human)
        else this.onOpen?.(held.owner, ask.path, human, null)
      })
      return
    }
    void this.dragToken(instance, held, ask.ask, taken.ok ? ask.path : null)
  }

  private async opensLate(instance: string, held: Mounted, path: string, human: boolean): Promise<void> {
    const here = () => this.mounted.get(instance) === held && !this.gone(instance)
    // A background open has its own check, made as it opens
    if (!here() || (human && (await this.reaches?.(held.owner, path)) !== true) || !here()) return
    this.onOpen?.(held.owner, path, human, null)
  }

  // Main's token for dragging the note out of the frame, null when it refused or the frame asked past its rate
  private async dragToken(instance: string, held: Mounted, ask: number, path: string | null): Promise<void> {
    const got = path === null ? null : await this.link.call('editor.dragToken', { plugin: held.owner, path })
    if (this.mounted.get(instance) !== held) return
    held.port?.postMessage({ v: 1, kind: 'drag-token', ask, token: got?.ok === true ? (got.result as { token: string }).token : null })
  }

  // A drag carrying a token, dropped on a note's editor or the empty stage, opens its note as the human's once main
  // answered the token with the plugin that asked for it
  private async dropped(event: DragEvent): Promise<void> {
    const token = dragTokenOf(event.dataTransfer?.getData('text/plain') ?? '')
    if (token === null) return
    event.preventDefault()
    if (!(event.target instanceof Element) || event.target.closest('.editor, #empty') === null) return
    const acts = this.acts()
    const got = await this.link.call('editor.dropToken', { token })
    if (!got.ok) return
    const { plugin, path } = got.result as { plugin: string, path: string }
    this.onOpen?.(plugin, path, true, acts)
  }
}
