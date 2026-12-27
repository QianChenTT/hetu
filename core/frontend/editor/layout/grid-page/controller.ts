import { type Arrangement, type Divider, EDITOR, EDITOR_SIZE, fit, type Fitted, type Key, type Options, type Room, tabsOf, windowOf } from '../grid/index.ts'
import { drawn, windowAt } from './drawn.ts'
import { Held } from './held.ts'
import { offMap } from './map-room.ts'
import { type ActedOn, Moves } from './moves.ts'
import { putAway } from './put-away.ts'
import { Queue } from './queue.ts'
import { queuedIn, staysSaid, waiterOf, Ways } from './queued.ts'
import { Reading } from './reading.ts'
import type { Act, GridOptions, GridSnapshot, Stand, ViewInfo } from './shapes.ts'
import { Covered, show } from './show.ts'
import type { Direction, Point } from './zones.ts'

// The grid on the editor window's page, apart from its drawing: it is told the views, the notes and the room, hands each act of
// the person's to the file that does it and draws a new snapshot. held.ts is what is held and written, drawn.ts what is
// drawn, and each kind of act is a file of its own, which moves.ts takes, draws moving and takes back. Every box is one the
// grid's math returned

export class GridPage {
  private readonly options: GridOptions
  private readonly held: Held
  private readonly covered = new Covered()
  private readonly moves: Moves
  private readonly reading = new Reading()
  private readonly queue: Queue
  private readonly ways = new Ways(arrangement => this.fit(arrangement))
  // The waiting window under the pointer or focus while the queue is open
  private pointed: Key | null = null
  private loaded = false
  private room: Room = { width: 0, height: 0 }
  private views: ReadonlyMap<Key, ViewInfo> = new Map()
  private notes: readonly string[] = []
  // What the last sync was told, so one that tells nothing new draws nothing
  private told = ''
  private current: Key | null = null
  private shown: GridSnapshot
  private readonly listeners = new Set<() => void>()

  constructor(options: GridOptions) {
    this.options = options
    this.held = new Held(value => options.save(value))
    this.moves = new Moves({
      held: this.held, clock: options.clock, undoHeld: () => options.undoHeld?.() === true, seen: () => this.seen(), stand: () => this.stand(), fit: arrangement => this.fit(arrangement),
      shown: () => this.shown, recentre: () => this.reading.recentre(), redraw: () => this.redraw(),
    })
    this.queue = new Queue(options.clock, () => this.redraw())
    this.shown = this.make()
  }

  readonly snapshot = (): GridSnapshot => this.shown

  // Called after each new snapshot, until the call it answers
  readonly subscribe = (drawn: () => void) => {
    this.listeners.add(drawn)
    return () => void this.listeners.delete(drawn)
  }

  // ---- what the page tells

  // The arrangement the window's settings held, read once
  load(saved: unknown): void {
    this.held.load(saved)
    this.loaded = true
    this.queue.stop()
    this.settle()
  }

  // The running views, the open notes and the room there is. A room of nothing is a page not laid out yet
  sync(views: readonly ViewInfo[], notes: readonly string[], room: Room): void {
    const { room: was, shown } = this
    const resized = room.width > 0 && room.height > 0 && (room.width !== was.width || room.height !== was.height)
    const told = JSON.stringify([views, notes, this.options.kept(), views.map(each => this.options.drawnSize?.(each.instance) === 'removed')])
    if (!resized && told === this.told) return
    this.told = told
    // What a title says places nothing
    const placing = (each: Iterable<ViewInfo>) => JSON.stringify([...each].map(({ key, priority, side, size, opens }) => [key, priority, side, size, opens]))
    const moved = placing(this.views.values()) !== placing(views)
    this.views = new Map(views.map(view => [view.key, view]))
    this.notes = [...notes]
    // The windows a drag began with are gone, so it is called off before they move
    if (resized || moved) this.moves.callOff()
    if (resized) {
      this.room = { width: room.width, height: room.height }
      this.moves.stop()
      this.queue.stop()
      this.reading.recentre()
    }
    if (resized && was.width > 0 && this.loaded) {
      const waited = this.waiting()
      this.held.resized(this.seen(), was, shown.fitted.queued)
      // A step from before a view came back for room would send it to wait again
      const waits = new Set(this.waiting())
      if (shown.waiting.some(({ key }) => !waits.has(key)) || waited.some(key => !waits.has(key))) this.moves.forget()
    }
    if (moved || was.width === 0) this.settle(shown.fitted.queued)
    else this.redraw()
  }

  // The views that wait now
  private waiting(): Key[] {
    return [...this.held.now.shelf.map(each => each.key), ...this.stand().fitted.queued]
  }

  private settle(queued: readonly Key[] = []): void {
    if (this.loaded && this.room.width > 0) this.held.settle(this.seen(), queued)
    this.redraw()
  }

  // The heads' words measured anew, as once their face is in
  redraw(): void {
    this.shown = this.make()
    for (const listener of this.listeners) listener()
  }

  private seen(): Omit<Stand, 'arrangement' | 'fitted'> {
    const { views, room } = this
    return {
      views, room,
      sizeOf: key => (key === EDITOR ? EDITOR_SIZE : views.get(key)?.size ?? {}),
      options: (view, extra = {}): Options => {
        const side = view === undefined ? undefined : views.get(view)?.side
        return { kept: this.options.kept(), ...(side === undefined ? {} : { side }), ...extra }
      },
    }
  }

  private stand(): Stand {
    const arrangement = this.moves.arrangement
    return { ...this.seen(), arrangement, fitted: this.fit(arrangement) }
  }

  private fit(arrangement: Arrangement): Fitted {
    const { sizeOf, room, options } = this.seen()
    return fit(arrangement, sizeOf, room, options(undefined, this.moves.pulled.size === 0 ? {} : { pulled: this.moves.pulled }))
  }

  private make(): GridSnapshot {
    const stand = this.stand()
    const { fitted, ...now } = this.moves.draw(stand.fitted)
    const snapshot = drawn({ ...stand, fitted }, {
      ...now, notes: this.notes, current: this.current, textLeft: this.reading.leftIn(fitted.windows.get(EDITOR), this.moves.centres),
    }, this.options.measure, this.shown?.heads ?? null)
    return { ...snapshot, queue: this.queueIn(stand, snapshot) }
  }

  private queueIn(stand: Stand, { fitted, heads }: Pick<GridSnapshot, 'fitted' | 'heads'>): GridSnapshot['queue'] {
    const { measure, drawnSize } = this.options
    const queue = this.queue.draw({ ...queuedIn({ ...stand, fitted }, heads, measure, instance => drawnSize?.(instance) ?? null), fitted, heads, room: stand.room, measure })
    if (!queue.open || !queue.items.some(each => each.id === this.pointed && !each.leaving)) this.pointed = null
    return { ...queue, preview: this.pointed === null || queue.moving ? null : this.ways.of(stand, this.pointed).box }
  }

  // The note on screen and how wide its text reads, which the drawing measures
  reads(note: string, width: number, inset: number): void {
    if (this.reading.set(note, width, inset)) this.redraw()
  }

  // ---- what the person does

  // The last act taken back, or the drag that runs called off
  undo(): boolean {
    return this.moves.undo()
  }

  divideFrom(divider: Divider): void {
    if (this.loaded) this.moves.divideFrom(divider)
  }

  // The divider delta px from where it was pressed
  divideTo(delta: number): void {
    this.moves.divideTo(delta)
  }

  divideEnd(): void {
    this.moves.divideEnd()
  }

  callOff(): boolean {
    return this.moves.callOff()
  }

  inHand(): object | null {
    return this.moves.inHand
  }

  // An arrow key on a divider, by so many px
  divideStep(divider: Divider, by: number): void {
    if (this.loaded) this.moves.divideStep(divider, by)
  }

  // Enter on a divider
  fold(divider: Divider): void {
    if (this.loaded) this.moves.fold(divider)
  }

  // A press on a strip
  open(view: Key): void {
    if (this.loaded) this.moves.open(view)
  }

  // A window or one of its tabs picked up at a point of the room, whole with every tab, or by a key where there is no point
  carryFrom(view: Key, whole: boolean, start: Point | null): void {
    if (this.loaded) this.moves.carryFrom({ view, whole, by: start === null ? 'keys' : 'pointer' }, start)
  }

  // A waiting window picked up, by its card or by its block on the map. The open queue goes at once, so what is under it is seen
  carryQueued(id: Key, start: Point | null): void {
    const stand = this.acting()
    const waiter = stand === null ? null : waiterOf(stand, id)
    if (waiter === null) return
    if (this.queue.open) {
      this.queue.set(false)
      this.queue.stop()
    }
    this.moves.carryFrom({ view: waiter.shown, whole: true, by: start === null ? 'keys' : 'pointer' }, start, waiter)
  }

  carryTo(point: Point): void {
    const { arrangement, fitted, room, notes, heads, arranging } = this.shown
    this.moves.carryTo(point, { arrangement, fitted, room, notes: arranging ? [] : notes, heads: arranging ? new Map() : heads, cell: this.options.measure('0'), column: -offMap(this.shown, { x: 0, y: 0 }).x })
  }

  // An arrow with it picked up, with tabs along those of the window it is aimed at
  steer(direction: Direction, tabs: boolean): void {
    this.moves.steer(direction, tabs)
  }

  carryEnd(): void {
    const { carried } = this.shown
    // One that comes from the queue is used by it, as one a press on its card brings back
    if (carried?.waits === true && carried.over?.act != null) this.current = carried.view
    this.moves.carryEnd()
  }

  // The map of the windows opened or closed
  arrange(open: boolean): void {
    if (!this.loaded || this.room.width === 0) return
    if (open) this.queue.set(false)
    this.moves.arrange(open)
  }

  // ---- the queue

  // The queue opened over the page or closed. With nothing waiting it stays closed
  openQueue(open: boolean): void {
    if (!this.loaded || open === this.queue.open) return
    if (open) {
      this.moves.callOff()
      this.moves.arrange(false)
    }
    this.queue.set(open)
    this.redraw()
  }

  // The waiting window the pointer or focus is on, null for none
  pointAt(id: Key | null): void {
    if (id === this.pointed || !this.queue.open) return
    this.pointed = id
    this.redraw()
  }

  scrollQueue(by: number): void {
    if (this.queue.open && this.queue.scrollBy(by)) this.redraw()
  }

  // A card that focus came to, brought on screen
  reachQueued(id: Key): void {
    this.queue.reveal(id)
    this.pointed = id
    this.redraw()
  }

  // A waiting window brought back to where its outline stood, which closes the queue. With no place it stays there, which the
  // line says, and the queue stays open
  bringBack(id: Key): void {
    const stand = this.acting()
    if (stand === null) return
    const { act } = this.ways.of(stand, id)
    const refusal = staysSaid(stand, id)
    // One a plugin closed meanwhile
    if (refusal === '') return
    if (act !== null) {
      this.queue.set(false)
      this.current = act.focus!
    }
    this.moves.bringBack(stand, act, refusal)
  }

  // ---- what the person does with a view

  // The grid an act on a view begins from, any drag called off. null before the arrangement is read
  private acting(): Stand | null {
    if (!this.loaded) return null
    this.moves.callOff()
    return this.stand()
  }

  // A view put away. One its shortcut brought gives back what it covered
  putAway(view: Key): void {
    const stand = this.acting()
    if (stand === null) return
    const back = this.views.get(view)?.opens === true ? this.covered.putBack(view, stand.arrangement) : null
    if (back === null) this.moves.take(stand, putAway(stand, view))
    else this.moves.take(stand, back, 'as it stood')
  }

  // A view asked for by its shortcut or from a menu
  show(view: Key): void {
    // It is asked for to be used, so the map gives way
    this.arrange(false)
    this.queue.set(false)
    const stand = this.acting()
    if (stand === null) return
    if (this.moves.take(stand, show(stand, view))) this.covered.shown(view, stand.arrangement, this.held.now)
    this.current = view
    this.redraw()
  }

  // A tab picked. The one that shows already is only used
  pick(view: Key): void {
    if (this.acting() === null) return
    const moved = this.current !== view
    this.current = view
    if (this.shown.fitted.windows.has(view)) return this.use(moved)
    this.held.pick(view)
    this.moves.picked(view)
    this.redraw()
  }

  // A press at this point of the room, in a window's head, its body or its frame, which uses the view it shows
  pressedAt(point: { x: number, y: number }): void {
    // On the map a press takes hold of a window and uses none, and the open queue stands over them all
    const view = this.shown.arranging || this.queue.open ? null : windowAt(this.shown.fitted.windows, point)
    if (view === null) return
    const moved = this.current !== view
    this.current = view
    this.use(moved)
  }

  // A key typed where the last press was, in a frame the page never hears it in too
  typed(): void {
    this.use(false)
  }

  private use(moved: boolean): void {
    if (this.current === null || !this.loaded) return
    // Drawn again only when the head called current changed or what waits did
    if (!this.held.use(this.current) && !moved) return
    const { queued } = this.stand().fitted
    if (moved || queued.join() !== this.shown.fitted.queued.join()) this.redraw()
  }

  // What is used but not written yet, as the window closes
  flush(): void {
    this.held.flush()
  }

  // ---- what the drawing and the focus ask

  // Where focus goes once it is drawn, null for nowhere. Answered once with take
  focusWanted(take = false): Key | null {
    return this.moves.focusWanted(take)
  }

  actedOn(): ActedOn | null {
    return this.moves.actedOn
  }

  // The views of the window a view stands in, in tab order
  tabsWith(view: Key): Key[] {
    const leaf = windowOf(this.shown.arrangement.root, view)
    return leaf === null ? [] : tabsOf(leaf)
  }
}
