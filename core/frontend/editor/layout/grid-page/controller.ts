import { EDITOR, EDITOR_SIZE, fit, type Key, type Options, type Room, tabsOf, windowOf } from '../grid/index.ts'
import { drawn, windowAt } from './drawn.ts'
import { Held } from './held.ts'
import { settled } from './outcome.ts'
import { putAway } from './put-away.ts'
import type { Act, GridOptions, GridSnapshot, Stand, ViewInfo } from './shapes.ts'
import { Covered, show } from './show.ts'

// The grid on the editor window's page, apart from its drawing: it is told the views, the notes and the room, hands each act of
// the person's to the file that does it and draws a new snapshot. held.ts is what is held and written, drawn.ts what is
// drawn, and each kind of act is a file of its own. Every box is one the grid's math returned

export class GridPage {
  private readonly options: GridOptions
  private readonly held: Held
  private readonly covered = new Covered()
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
    this.held = new Held(arrangement => options.save(arrangement))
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
    this.settle()
  }

  // The running views, the open notes and the room there is. A room of nothing is a page not laid out yet
  sync(views: readonly ViewInfo[], notes: readonly string[], room: Room): void {
    const { room: was, shown } = this
    const resized = room.width > 0 && room.height > 0 && (room.width !== was.width || room.height !== was.height)
    const told = JSON.stringify([views, notes, this.options.kept()])
    if (!resized && told === this.told) return
    this.told = told
    // What a title says places nothing
    const placing = (each: Iterable<ViewInfo>) => JSON.stringify([...each].map(({ key, priority, side, size, opens }) => [key, priority, side, size, opens]))
    const moved = placing(this.views.values()) !== placing(views)
    this.views = new Map(views.map(view => [view.key, view]))
    this.notes = [...notes]
    if (resized) this.room = { width: room.width, height: room.height }
    if (resized && was.width > 0 && this.loaded) this.held.resized(this.seen(), was, shown.fitted.queued)
    if (moved || was.width === 0) this.settle()
    else this.redraw()
  }

  private settle(): void {
    if (this.loaded && this.room.width > 0) this.held.settle(this.seen())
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
    const seen = this.seen()
    const arrangement = this.held.now
    return { ...seen, arrangement, fitted: fit(arrangement, seen.sizeOf, seen.room, seen.options()) }
  }

  private make(): GridSnapshot {
    return drawn(this.stand(), this.notes, this.current, this.options.measure)
  }

  // ---- what the person does

  private take(stand: Stand, act: Act | null): boolean {
    if (act === null) return false
    this.held.take(settled(stand, act))
    this.redraw()
    return true
  }

  // A view put away. One its shortcut brought gives back what it covered
  putAway(view: Key): void {
    if (!this.loaded) return
    const stand = this.stand()
    const back = this.views.get(view)?.opens === true ? this.covered.putBack(view, stand.arrangement) : null
    if (back === null) this.take(stand, putAway(stand, view))
    else {
      this.held.take(back)
      this.redraw()
    }
  }

  // A view asked for by its shortcut or from a menu
  show(view: Key): void {
    if (!this.loaded) return
    const stand = this.stand()
    if (this.take(stand, show(stand, view))) this.covered.shown(view, stand.arrangement, this.held.now)
    this.current = view
    this.redraw()
  }

  // A tab picked. The one that shows already is only used
  pick(view: Key): void {
    if (!this.loaded) return
    const moved = this.current !== view
    this.current = view
    if (this.shown.fitted.windows.has(view)) return this.use(moved)
    this.held.pick(view)
    this.redraw()
  }

  // A press at this point of the room, in a window's head, its body or its frame, which uses the view it shows
  pressedAt(point: { x: number, y: number }): void {
    const view = windowAt(this.shown.fitted.windows, point)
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

  // The views of the window a view stands in, in tab order
  tabsWith(view: Key): Key[] {
    const leaf = windowOf(this.shown.arrangement.root, view)
    return leaf === null ? [] : tabsOf(leaf)
  }
}
