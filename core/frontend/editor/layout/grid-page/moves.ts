import type { Arrangement, Divider, Fitted, Key } from '../grid/index.ts'
import { type Carried, Carry } from './carry.ts'
import { Divide, dividerId, dividerKey, drawnAlike, resizedSaid, stepAct } from './divide.ts'
import { besideDivider, foldAct, openAct } from './fold.ts'
import type { Before, Held, Seen } from './held.ts'
import { saidOf, settled } from './outcome.ts'
import type { Waiter } from './queue-layout.ts'
import type { Act, GridSnapshot, Stand } from './shapes.ts'
import { type Clock, Slide } from './slide.ts'
import { type Run, Undo } from './undo.ts'
import { inWords } from './words.ts'
import type { Direction, Drawn, Point } from './zones.ts'

// What moves the windows: the one way every act is taken, the step it leaves to take back, the divider or the window in the person's
// hand and the motion that ends each

// The page's grid as this reads it. shown is what is drawn now, not there before the first draw
type Grid = {
  held: Held
  clock: Clock | undefined
  undoHeld: () => boolean
  seen(): Seen
  stand(): Stand
  fit(arrangement: Arrangement): Fitted
  shown(): GridSnapshot
  recentre(): void
  redraw(): void
}

const NONE: ReadonlyMap<Key, number> = new Map()

export type ActedOn = { divider: string } | { view: Key }

export class Moves {
  private readonly grid: Grid
  private readonly undoing: Undo
  private readonly slide: Slide
  // The divider in the person's hand
  private divide: Divide | null = null
  // The window or tab in the person's hand, never beside a divider
  private carry: Carry | null = null
  // Whether the map stands
  private map = false
  // Where focus goes once it is drawn, as an act took away what held it
  private wanted: Key | null = null
  // What the last act was made on, where focus rests as the line in the bar gives it up
  private on: ActedOn | null = null

  constructor(grid: Grid) {
    this.grid = grid
    this.undoing = new Undo(() => grid.redraw(), grid.undoHeld)
    this.slide = new Slide(grid.clock, () => grid.redraw())
  }

  // The arrangement as a drag has it now, else the one held
  get arrangement(): Arrangement {
    return this.divide?.arrangement ?? this.grid.held.now
  }

  // The windows a drag holds under their least, at these px
  get pulled(): ReadonlyMap<Key, number> {
    return this.divide?.pulled ?? NONE
  }

  // Whether the note's text is centred in its window as it moves
  get centres(): boolean {
    return this.divide !== null || this.slide.centred
  }

  // What is drawn on the way to target, the layout that stands, and what is said
  draw(target: Fitted): Pick<GridSnapshot, 'fitted' | 'drawers' | 'dragging' | 'carried' | 'arranging' | 'moving' | 'said' | 'undo'> {
    const { divide, carry, slide, undoing } = this
    const held = divide === null ? null : { from: divide.from.fitted, pulled: new Set(divide.pulled.keys()) }
    const { fitted, drawers } = slide.draw(target, held, this.grid.shown()?.drawers ?? new Map())
    const carried = carry === null ? null : { ...carry.carried, name: carry.label, owner: carry.owner, over: carry.over, fitting: carry.fitting }
    return {
      fitted, drawers, carried, arranging: this.map, dragging: carry?.carried.by === 'pointer' ? 'window' : divide?.divider.axis ?? null, moving: divide !== null || slide.running,
      // What is carried says where it would go in place of the last act, which stands again behind it
      said: carry?.line ?? undoing.said, undo: carry === null && undoing.offered,
    }
  }

  // Nothing moves by itself from here on
  stop(): void {
    this.slide.stop()
  }

  get actedOn(): ActedOn | null {
    return this.on
  }

  // The drag that runs, which what follows a pointer knows its own by
  get inHand(): object | null {
    return this.divide ?? this.carry
  }

  // Nothing done so far is taken back from here on
  forget(): void {
    this.undoing.forget()
  }

  picked(view: Key): void {
    this.undoing.picked(view)
  }

  focusWanted(take: boolean): Key | null {
    const { wanted } = this
    if (take) this.wanted = null
    return wanted
  }

  // The one way an act is taken: kept, said and made the step that can be taken back.
  // One taken as it stood is the arrangement a shortcut's view covered, put back whole. moved is the divider a drag moved
  take(stand: Stand, act: Act | null, how: Run | 'as it stood' | null = null, moved?: string): boolean {
    if (act === null) return false
    const before = this.grid.held.before()
    this.grid.held.take(how === 'as it stood' ? act : settled(stand, act))
    if (act.said === '') this.undoing.drop()
    else this.undoing.took(before, saidOf(stand, act, this.grid.fit(this.grid.held.now)), how === 'as it stood' ? null : how, moved)
    this.wanted = act.focus ?? null
    const view = act.focus ?? act.named[0]
    this.on = view === undefined ? null : { view }
    this.grid.redraw()
    return true
  }

  // The last act taken back or, with a divider in hand, that drag called off and nothing older. False with nothing to do
  undo(): boolean {
    if (this.callOff()) return true
    const { folded: was } = this.grid.held.now
    const before = this.undoing.taken()
    if (before === null) return false
    this.slide.start(this.grid.shown().fitted)
    this.putBack(before)
    const { folded } = this.grid.held.now
    this.wanted = folded.find(key => !was.includes(key)) ?? was.find(key => !folded.includes(key)) ?? null
    this.undoing.tell('Undone')
    this.grid.redraw()
    return true
  }

  // What stood before an act stands again, and what came or went since stands as it would have without it
  private putBack(before: Before): void {
    this.grid.held.putBack(before)
    this.grid.held.settle(this.grid.seen())
  }

  // ---- a divider, which one pointer holds at a time

  divideFrom(divider: Divider): void {
    this.putDown()
    this.divide = new Divide(this.grid.stand(), this.grid.shown().fitted, divider)
    this.slide.stop()
    this.grid.redraw()
  }

  // The divider delta px from where it was pressed
  divideTo(delta: number): void {
    this.divide?.to(delta)
    this.grid.redraw()
  }

  // The divider leaves the person's hand, and the windows move on from where they are drawn
  private handBack(): void {
    this.slide.start(this.grid.shown().fitted, true)
    this.divide = null
    // With no motion no later frame would centre the note's text
    this.grid.recentre()
  }

  // Let go there: one act, or none where everything is back as it was drawn. What is under its least settles by itself
  divideEnd(): void {
    const { divide } = this
    if (divide === null) return
    this.handBack()
    if (this.take(divide.from, divide.end(arrangement => this.grid.fit(arrangement)), null, dividerKey(this.grid.held.now.root, divide.divider))) this.on = { divider: dividerId(divide.divider) }
    else this.grid.redraw()
  }

  // What a key picked up is put down as a divider is taken, so one thing is in hand at a time
  private putDown(): void {
    if (this.carry !== null) this.callOff()
  }

  // A drag that ended in no let go: everything goes back to where it began, which the line says. False with none
  callOff(): boolean {
    const { carry } = this
    if (carry !== null) {
      this.carry = null
      this.say(carry.carried.by === 'keys' ? `${carry.name} put down where it was` : 'Drag called off, nothing changed')
      return true
    }
    if (this.divide === null) return false
    this.handBack()
    this.say('Drag called off, nothing changed')
    return true
  }

  // An arrow key on a divider. Presses on one after another are one step, and none once they end where they began
  divideStep(divider: Divider, by: number): void {
    if (this.divide !== null) return
    this.putDown()
    this.slide.stop()
    const stand = this.grid.stand()
    const arrangement = stepAct(stand, divider, by)
    const id = dividerKey(stand.arrangement.root, divider)
    if (arrangement === null) {
      // Met where the last act moved that divider it speaks of that act, which is still there to take back
      const line = 'That divider can’t move further that way'
      if (!this.undoing.movedBy(id)) return this.say(line)
      this.undoing.also(line)
      return this.grid.redraw()
    }
    this.grid.recentre()
    const run = this.undoing.runOf(id) ?? { divider: id, began: stand.fitted, root: stand.arrangement.root }
    const after = this.grid.fit(arrangement)
    if (run.began !== stand.fitted && drawnAlike(run.began, after)) {
      this.putBack(this.undoing.unrun()!)
      return this.grid.redraw()
    }
    this.take(stand, { arrangement, named: [], said: resizedSaid(run.root, divider, run.began, after, view => inWords(stand.arrangement, stand.views, view)) }, run)
    this.on = { divider: dividerId(divider) }
  }

  // Enter on a divider: the window it belongs to folds, or opens when it is folded
  fold(divider: Divider): void {
    if (this.divide !== null) return
    this.putDown()
    const view = besideDivider(divider, this.grid.shown().fitted)
    if (view === null) return this.say('The note stays open')
    const stand = this.grid.stand()
    this.slide.start(this.grid.shown().fitted)
    this.take(stand, openAct(stand, view) ?? foldAct(stand, view))
  }

  // A press on a strip
  open(view: Key): void {
    this.callOff()
    const stand = this.grid.stand()
    this.slide.start(this.grid.shown().fitted)
    this.take(stand, openAct(stand, view))
  }

  // A waiting window brought back, or refused in these words with nothing changed
  bringBack(stand: Stand, act: Act | null, refusal: string): boolean {
    if (act === null) this.say(refusal)
    return this.take(stand, act)
  }

  // ---- a window or a tab, which moves nothing until it is dropped

  // waiter is the waiting window it takes from the queue
  carryFrom(carried: Omit<Carried, 'waits'>, start: Point | null, waiter: Waiter | null = null): void {
    this.callOff()
    this.slide.stop()
    this.carry = new Carry(this.grid.stand(), arrangement => this.grid.fit(arrangement), { ...carried, waits: waiter !== null }, start, waiter)
    this.grid.redraw()
  }

  // The pointer at a point of the room
  carryTo(point: Point, drawn: Drawn): void {
    if (this.carry?.to(point, drawn) === true) this.grid.redraw()
  }

  // An arrow with it picked up, along the tabs of the window it is aimed at where it says so
  steer(direction: Direction, tabs: boolean): void {
    const { carry } = this
    if (carry === null) return
    const by = direction === 'left' ? -1 : direction === 'right' ? 1 : null
    if (tabs ? by !== null && carry.along(by) : carry.steer(direction)) this.grid.redraw()
  }

  // Let go there, one act or none. Dropped on the map it ends the map too, which gives focus back by itself
  carryEnd(): void {
    const { carry } = this
    if (carry === null) return
    this.carry = null
    const act = carry.over?.act ?? null
    if (act === null) return this.say(carry.refusal)
    const { focus: _, ...told } = act
    const mapped = this.map
    this.map = false
    this.take(carry.from, mapped ? told : act)
  }

  // The map opened, or closed with whatever is picked up in it put down
  arrange(open: boolean): void {
    if (open === this.map) return
    this.callOff()
    this.map = open
    // What stood before it isn't taken back over it, and what it can do it says itself
    if (open) this.undoing.tell('')
    this.grid.redraw()
  }

  private say(said: string): void {
    this.undoing.tell(said)
    this.grid.redraw()
  }
}
