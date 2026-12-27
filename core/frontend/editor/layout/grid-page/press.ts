import { act, type Shown } from './drawing.ts'

// A press on what the person can drag, followed until it ends. A let go is the one end that keeps the drag, wherever the pointer
// is by then, as the page's root holds it. Any other calls it off: the pointer lost, a move with no button down, as the release
// was missed, and the app or the page out of sight. A plugin's view that goes and a window resized end it in the grid itself,
// after which this pointer moves nothing, a drag another pointer began neither. Chromium hands a pointer's moves over once a frame.
// Holding the pointer keeps none of it from a frame of another site, so a mark on the root takes every frame's from the press until
// the button is up, whatever ends the drag before that

// What a press does to the grid: begins puts what it drags in the person's hand, to follows the pointer and end lets go of it
export type Drag = { begins(): void, to(event: PointerEvent): void, end(): void }

// How far a press moves before it is a drag, px. One let go before that is a press on what it landed on, which holds the pointer
// till then
export type After = { by: number, on: Element }

// The pointers whose press no frame may hear, by id with their kind, from the press until no button of theirs is down. under
// is one made under a mark
const pressed = new Map<number, { type: string, under: boolean }>()

// A press that soon after the last, or after what stood under the pointer went, is the same press, as the second of a double click
const SAME_MS = 400
// While it runs a press is still the last one
let same: ReturnType<typeof setTimeout> | null = null

function mark(): void {
  const { dataset } = document.documentElement
  if (pressed.size > 0 || same !== null) dataset.gridPress = ''
  else delete dataset.gridPress
}

function holdPress({ pointerId, pointerType }: PointerEvent, under = false): void {
  pressed.set(pointerId, { type: pointerType, under: under || pressed.get(pointerId)?.under === true })
  mark()
}

function letGo({ pointerId }: PointerEvent): void {
  const held = pressed.get(pointerId)
  if (held === undefined) return
  pressed.delete(pointerId)
  // What it was made under went while its button was down
  if (held.under && !marked()) movedUnder()
  else mark()
}

// Something else is under the pointer now: the queue, the map or the list behind `+n` opened or went, or a window was put away.
// From here on no frame, view or control hears a press till the pause between two presses is over
export function movedUnder(): void {
  if (same !== null) clearTimeout(same)
  same = setTimeout(() => {
    same = null
    mark()
  }, SAME_MS)
  mark()
}

// Whether a press under way is kept from what is under the pointer, which main tells the page of all the same
export const pressKept = (): boolean => 'gridPress' in document.documentElement.dataset

// The marks on the page's root that take the pointer from every frame, for a drag, a press, the map, the open queue and the list
// behind `+n`
const MARKS = ['gridDrag', 'gridPress', 'gridMapped', 'gridQueueing', 'gridListing']

// Whether a press is made under one of them or on what the queue draws, whose control and moving cards stand with no mark set
const marked = () => MARKS.some(each => each !== 'gridPress' && each in document.documentElement.dataset)
const kept = ({ target }: Event) => marked() || 'gridPress' in document.documentElement.dataset || (target as Element).closest('[data-grid-queue-layer]') !== null

// Keeps such a press from every frame until its button is up, as what set the mark may be gone before
// that: the list goes by the press itself and the map by Escape. Where the release never comes, the next the page hears of that
// pointer with no button down ends it, or the next touch of a finger or a pen, whose old one is gone by then. A finger or a pen
// the system took says no more, while a mouse may still have its button down. The mouse events made of a finger's tap come after
// all that, to what is under it by then. The page hears one on a frame only where the frame didn't hear the press, so it gives
// that frame no focus. One that is still the last press does nothing at all, wherever it lands
export function watchPresses(page: Window): void {
  const on = <E extends MouseEvent = PointerEvent>(type: string, does: (event: E) => void) => page.addEventListener(type, event => {
    if (event.isTrusted) does(event as E)
  }, true)
  let dropped = false
  // Whether a key went down since the last press, as a menu that a key opened has no press behind it and says so nowhere
  let keyed = false
  on('keydown', () => { keyed = true })
  const drop = (event: MouseEvent) => {
    // Enter on a button is a click with no press behind it
    if (!dropped || (event.type === 'contextmenu' ? keyed : event.detail === 0)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  on('pointerdown', event => {
    const holds = kept(event)
    for (const [id, { type }] of pressed) if (event.isPrimary && type === event.pointerType) pressed.delete(id)
    if (holds) holdPress(event, marked())
    dropped = same !== null
    keyed = false
    if (!dropped) return
    movedUnder()
    event.stopImmediatePropagation()
  })
  on('pointermove', event => {
    if (event.buttons === 0) letGo(event)
  })
  on('pointerup', letGo)
  on('pointercancel', event => {
    if (event.pointerType !== 'mouse') letGo(event)
  })
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) on<MouseEvent>(type, drop)
  on<MouseEvent>('mousedown', event => {
    if ((event.target as Element).localName === 'iframe') event.preventDefault()
  })
}

export function follow(shown: Shown, press: PointerEvent, drag: Drag, after?: After): void {
  const { grid } = shown
  const root = document.documentElement
  const others = [...pressed.keys()].some(id => id !== press.pointerId)
  holdPress(press)
  // Another pointer's press is followed already
  if (after !== undefined && others) return
  let holder = after?.on ?? root
  let own: object | null = null
  const holds = () => own !== null && grid.inHand() === own
  const ends = new AbortController()
  const end = (how: () => void) => {
    ends.abort()
    if (holds()) act(shown, how)
  }
  const off = () => end(() => grid.callOff())
  const hold = (element: Element) => {
    holder = element
    try {
      element.setPointerCapture(press.pointerId)
    } catch (err) {
      // The pointer is gone already, or what it pressed is, with the button still down
      if ((err as DOMException).name === 'NotFoundError') letGo(press)
      off()
    }
  }
  const begin = () => {
    // Another pointer's drag may have begun since the press
    if (grid.snapshot().dragging !== null) return ends.abort()
    act(shown, drag.begins)
    own = grid.inHand()
    if (own === null) return ends.abort()
    hold(root)
  }
  const on = (type: string, target: EventTarget, does: (event: PointerEvent) => void) => {
    target.addEventListener(type, event => {
      if ((event as PointerEvent).pointerId === press.pointerId) does(event as PointerEvent)
    }, { capture: true, signal: ends.signal })
  }
  on('pointermove', window, event => {
    if (!event.isTrusted) return
    if ((event.buttons & 1) === 0) return off()
    if (own === null) {
      if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) <= (after?.by ?? 0)) return
      begin()
    }
    if (holds()) act(shown, () => drag.to(event))
  })
  on('pointerup', window, event => {
    if (event.isTrusted) end(() => {
      drag.to(event)
      drag.end()
    })
  })
  on('pointercancel', window, off)
  // What the press was on gives the pointer up to the root as the drag begins, which is no loss of it. One taken off the page
  // has the page told
  on('lostpointercapture', window, ({ target }) => {
    if (target === holder || target === document) off()
  })
  // Focus that goes into a frame leaves the page too, but not the app
  window.addEventListener('blur', () => {
    if (!document.hasFocus()) off()
  }, { signal: ends.signal })
  document.addEventListener('visibilitychange', off, { signal: ends.signal })
  if (after === undefined) begin()
  else hold(holder)
}
