import { type Box, type Fitted, HEAD, type Key } from '../grid/index.ts'
import { eased, FOLD_MS, OPEN_MS } from './motion.ts'
import { OUTLINES, openedOf, type Outlines, type Shape } from './queue-layout.ts'
import type { CardLabel, Head, Measure, QueueItem, QueueView, Waiting } from './shapes.ts'
import { type Clock, Ticker } from './slide.ts'

// The queue's state and motion with no DOM. Each waiting window is one item from the moment it is put away: it shrinks from
// its window's body into its outline, grows into its card while the queue is open and goes back the other way. A new act
// takes every item from where it stands

type Pose = Pick<QueueItem, 'box' | 'card' | 'show'>
type Motion = { from: Map<Key, Pose>, leaving: Map<Key, QueueItem>, veil: number, began: number, ms: number }

export type Asked = {
  waiting: readonly Waiting[]
  outlines: Outlines
  fitted: Fitted
  heads: ReadonlyMap<Key, Head>
  room: Shape
  measure: Measure
}

// How near the room's edge a card is brought as an arrow moves to it, px, its name's lines above it
const REVEAL_TOP = 48
const REVEAL_BOTTOM = 16

const between = (a: number, b: number, t: number): number => a + (b - a) * t
// How much of its view shows part way: in early, so nothing behind reads through a growing card, and out late
const showAt = (a: number, b: number, t: number): number => between(a, b, b > a ? Math.min(1, t * 3) : t * t)
const boxBetween = (a: Box, b: Box, t: number): Box => ({ x: between(a.x, b.x, t), y: between(a.y, b.y, t), width: between(a.width, b.width, t), height: between(a.height, b.height, t) })

const posed = (item: QueueItem, from: Pose, t: number): QueueItem =>
  ({ ...item, box: boxBetween(from.box, item.box, t), card: between(from.card, item.card, t), show: showAt(from.show, item.show, t), hidden: false })

export class Queue {
  private readonly clock: Clock | undefined
  private readonly ticker: Ticker | null
  private isOpen = false
  private motion: Motion | null = null
  // Whether the next draw stands at once, as after the app window's resize
  private still = true
  private last: QueueView | null = null
  private sign = ''
  // Each window's body as last drawn, which a window just put away leaves from
  private bodies: ReadonlyMap<Key, Box> = new Map()
  private labels = new Map<Key, CardLabel>()
  // Where each card comes to stand
  private stands: ReadonlyMap<Key, Box> = new Map()
  private scrolled = 0
  private most = 0
  private height = 0

  constructor(clock: Clock | undefined, redraw: () => void) {
    this.clock = clock
    this.ticker = clock === undefined ? null : new Ticker(clock, redraw, () => this.motion !== null)
  }

  get open(): boolean {
    return this.isOpen
  }

  // Opened with nothing waiting it closes as it is drawn
  set(open: boolean): void {
    this.isOpen = open
  }

  // Nothing moves on the way to what is drawn next
  stop(): void {
    this.still = true
  }

  // False when the cards are all on screen
  scrollBy(by: number): boolean {
    const next = Math.min(this.most, Math.max(0, this.scrolled + by))
    if (next === this.scrolled) return false
    this.scrolled = next
    return true
  }

  // A card brought on screen, as arrows move to it
  reveal(id: Key): boolean {
    const box = this.stands.get(id)
    if (!this.isOpen || box === undefined) return false
    if (box.y < REVEAL_TOP) return this.scrollBy(box.y - REVEAL_TOP)
    return box.y + box.height > this.height && this.scrollBy(box.y + box.height - this.height + REVEAL_BOTTOM)
  }

  draw({ waiting, outlines, fitted, heads, room, measure }: Asked): QueueView {
    if (waiting.length === 0) this.isOpen = false
    const open = this.isOpen
    this.height = room.height
    const targets = this.targets(waiting, outlines, room, measure)
    this.stands = new Map(targets.map(({ id, box }) => [id, box]))
    const bodies = new Map([...fitted.windows].map(([key, box]) => {
      const head = (heads.get(key)?.rows ?? 1) * HEAD
      return [key, { ...box, y: box.y + head, height: Math.max(0, box.height - head) }]
    }))
    const sign = JSON.stringify([waiting.map(each => each.id), open])
    const { clock, last } = this
    if (this.still || last === null || clock === undefined || clock.reduced()) this.motion = null
    else if (sign !== this.sign) this.start(clock, last, targets, bodies)
    this.sign = sign
    this.still = false
    this.bodies = bodies

    const { items, veil } = this.moved(targets, bodies)
    this.last = { count: waiting.length, open, moving: this.motion !== null, items, button: outlines.button, veil }
    return this.last
  }

  // Where each item comes to stand
  private targets(waiting: readonly Waiting[], outlines: Outlines, room: Shape, measure: Measure): QueueItem[] {
    const standing = { leaving: false, hidden: false }
    if (!this.isOpen) {
      this.scrolled = this.most = 0
      return waiting.map((each, i) => {
        const label = this.labels.get(each.id)
        return { ...each, ...standing, ...(label === undefined ? {} : { label }), box: outlines.boxes[Math.min(i, OUTLINES - 1)]!, card: 0, show: 0, hidden: i >= OUTLINES }
      })
    }
    const names = waiting.map(({ title, owner, keys }) => ({ title, owner, more: keys.length - 1 }))
    const opened = openedOf(waiting.map(each => each.shape), room, { names, measure })
    this.labels = new Map(waiting.map((each, i) => [each.id, opened.labels[i]!]))
    this.most = opened.height - room.height
    this.scrolled = Math.min(this.scrolled, this.most)
    return waiting.map((each, i) => {
      const box = opened.boxes[i]!
      return { ...each, ...standing, label: opened.labels[i]!, box: { ...box, y: box.y - this.scrolled }, card: 1, show: 1 }
    })
  }

  // Every item moves from where it is drawn: one just put away from the window it had, one that has its window again to it
  private start(clock: Clock, last: QueueView, targets: readonly QueueItem[], bodies: ReadonlyMap<Key, Box>): void {
    const from = new Map<Key, Pose>(last.items.map(each => [each.id, each]))
    for (const { id, shown } of targets) {
      const box = this.bodies.get(shown)
      if (!from.has(id) && box !== undefined) from.set(id, { box, card: 1, show: 1 })
    }
    const waits = new Set(targets.map(each => each.id))
    const leaving = new Map(last.items.filter(each => !waits.has(each.id) && each.keys.some(key => bodies.has(key))).map(each => [each.id, each]))
    if (from.size === 0) {
      this.motion = null
      return
    }
    const opening = leaving.size > 0 || (this.isOpen && !last.open)
    this.motion = { from, leaving, veil: last.veil, began: clock.now(), ms: opening ? OPEN_MS : FOLD_MS }
    this.ticker?.start()
  }

  // The items part way while a motion runs, else where they come to stand
  private moved(targets: QueueItem[], bodies: ReadonlyMap<Key, Box>): { items: QueueItem[], veil: number } {
    const veil = this.isOpen ? 1 : 0
    const { motion } = this
    const t = motion === null ? 1 : (this.clock!.now() - motion.began) / motion.ms
    if (motion === null || t >= 1) {
      this.motion = null
      return { items: targets, veil }
    }
    const k = eased(t)
    const items = targets.map(item => {
      const from = motion.from.get(item.id)
      // An outline that isn't drawn moves only while it comes from somewhere seen
      return from === undefined || (item.hidden && from.show === 0 && from.card === 0) ? item : posed(item, from, k)
    })
    for (const [id, item] of motion.leaving) {
      // Its window goes with it once a plugin closes the view on the way
      const box = item.keys.map(key => bodies.get(key)).find(each => each !== undefined)
      if (box !== undefined) items.push(posed({ ...item, box, card: 0, show: 1, leaving: true }, motion.from.get(id)!, k))
    }
    return { items, veil: between(motion.veil, veil, k) }
  }
}
