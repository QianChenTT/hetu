import { type Box, drop, type Dropped, EDITOR, type Fitted, fits, type Key, MAX_SPLIT_DEPTH, MAX_WINDOWS, shelveForRoom, tabsOf, verdictOf, windowOf, windowSize, type Zone } from '../grid/index.ts'
import { drawnNow, settled } from './outcome.ts'
import type { Act, Over, Stand } from './shapes.ts'
import { inWords, isolated, list, ownerSaid, titleOf, titlesOf } from './words.ts'
import type { Waiter } from './queue-layout.ts'
import { aimedNext, type Direction, type Drawn, leftOwn, type Point, type Under, under } from './zones.ts'

// A window or one of its tabs in the person's hand, by the pointer or picked up by a key. Nothing moves until it is dropped:
// each place it is aimed at is judged by the math as the drop would be taken, so what is said before is what the drop does.
// One called off leaves everything as it stood

type Refused = Exclude<Dropped, { ok: true }>['why']

const WHY: Record<Refused, string> = {
  'too-small': 'no room',
  'same-place': 'already there',
  'editor-stays': 'the note stays here',
  'note-alone': 'the note keeps its own window, drop at its side',
  'note-first': 'the note keeps its width',
  'too-deep': `windows nest ${MAX_SPLIT_DEPTH} deep at most`,
  'too-many': `${MAX_WINDOWS} windows is the most there can be`,
}

// How far the note may move without a word of it, px
const NOTE_STIRS = 24

// waits is a window that comes from the queue, which stands in none of those drawn
export type Carried = { view: Key, whole: boolean, by: 'pointer' | 'keys', waits: boolean }

export class Carry {
  readonly carried: Carried
  // The windows as they stood when it was picked up, which every place is judged from
  readonly from: Stand
  over: Over | null = null
  private readonly views: readonly Key[]
  private readonly own: Key
  private readonly start: Point | null
  private away = false
  private readonly fit: (arrangement: Stand['arrangement']) => Fitted

  // waiter is the waiting window this takes from the queue, null for one that is drawn
  constructor(stand: Stand, fit: (arrangement: Stand['arrangement']) => Fitted, carried: Carried, start: Point | null, waiter: Waiter | null = null) {
    const arrangement = drawnNow(stand)
    // One that waits in the tree for room is taken from the shelf as any
    this.from = { ...stand, arrangement: waiter === null ? arrangement : shelveForRoom(arrangement, waiter.keys) }
    this.fit = fit
    this.carried = carried
    this.start = start
    const leaf = windowOf(this.from.arrangement.root, carried.view)
    this.own = leaf?.key ?? carried.view
    this.views = waiter !== null ? waiter.keys : carried.whole && leaf !== null ? tabsOf(leaf) : [carried.view]
    if (carried.by === 'keys') this.aim({ target: waiter !== null ? 'shelf' : this.own, zone: 'middle' })
  }

  private title(view: Key): string {
    return inWords(this.from.arrangement, this.from.views, view)
  }

  // What is carried as a sentence names it
  get name(): string {
    return list(this.views.map(view => this.title(view)))
  }

  // The same beside the pointer, where one view's owner is said after it
  get label(): string {
    return this.views.length > 1 ? this.name : isolated(titleOf(this.from.arrangement, this.from.views, this.carried.view))
  }

  // Whose view it is where its title leaves that unsaid, '' for several, whose name is a list
  get owner(): string {
    const { arrangement, views } = this.from
    return this.views.length > 1 ? '' : ownerSaid(titleOf(arrangement, views, this.carried.view), views.get(this.carried.view)?.owner ?? '', titlesOf(arrangement, views))
  }

  // The windows that would fit what is carried as they are, but for its own and the note's
  get fitting(): Key[] {
    const size = windowSize([...this.views], this.from.sizeOf)
    return [...this.from.fitted.windows].filter(([key, box]) => key !== this.own && key !== EDITOR && !this.views.includes(EDITOR) && fits(size, box)).map(([key]) => key)
  }

  // The pointer at a point of the room. True when it is over another place than before
  to(point: Point, drawn: Drawn): boolean {
    this.away ||= leftOwn(this.from.fitted.windows.get(this.own), this.start ?? point, point)
    return this.aim(under(point, { ...this.carried, away: this.away }, drawn))
  }

  // An arrow with it picked up
  steer(direction: Direction): boolean {
    const over = this.over
    const next = over === null ? null : aimedNext(this.from, this.own, !this.carried.whole && this.others.length > 0, over, direction)
    return next !== null && this.aim(next)
  }

  // One place on among the tabs of the window it is aimed at
  along(by: 1 | -1): boolean {
    const over = this.over
    const leaf = over === null || over.target === 'shelf' ? null : windowOf(this.from.arrangement.root, over.target)
    if (over === null || leaf === null || leaf.key === EDITOR || this.views.includes(EDITOR) || (leaf.key === this.own && this.carried.whole)) return false
    const tabs = tabsOf(leaf)
    const mine = tabs.indexOf(this.carried.view)
    // A place in its own window is before or after itself with nothing moved, so the two are one step
    const places = Array.from({ length: tabs.length + 1 }, (_, i) => i).filter(i => mine < 0 || i !== mine + 1)
    const now = over.zone === 'tab' ? over.at! : mine < 0 ? tabs.length : mine
    const at = places[places.indexOf(now) + by]
    return at !== undefined && this.aim({ target: leaf.key, zone: 'tab', at })
  }

  // The tabs that stay where it leaves
  private get others(): Key[] {
    const leaf = windowOf(this.from.arrangement.root, this.own)
    return leaf === null ? [] : tabsOf(leaf).filter(each => !this.views.includes(each))
  }

  private aim(at: Under | null): boolean {
    const { over } = this
    if (over?.target === at?.target && over?.zone === at?.zone && over?.at === at?.at) return false
    this.over = at === null ? null : this.judged(at)
    return true
  }

  private judged(at: Under): Over {
    const { target, zone } = at
    const { arrangement, fitted, sizeOf } = this.from
    const { view, whole, waits } = this.carried
    const place = { target, zone, ...(at.at === undefined ? {} : { at: at.at }), ...(at.line === undefined ? {} : { line: at.line }) }
    // Its own window's middle is where it is, and the queue where one that waits is, which nothing is said of
    const home = target === 'shelf' ? waits : target === this.own && (zone === 'middle' || whole || (this.others.length === 0 && zone !== 'tab'))
    if (home) return { ...place, box: null, words: '', act: null, home }
    const done = drop(arrangement, view, target, zone, fitted, sizeOf, { ...this.from.options(view), whole, waiting: this.views, ...(at.at === undefined ? {} : { at: at.at }) })
    if (!done.ok) return { ...place, box: at.line === undefined ? this.half(target, zone) : null, words: WHY[done.why], act: null, home: done.why === 'same-place' }
    const act: Act = {
      arrangement: done.arrangement, named: [...this.views, ...(target === 'shelf' ? [] : [target])], said: this.said(at),
      ...(target === 'shelf' || view === EDITOR ? {} : { focus: view }),
    }
    if (target === 'shelf') return { ...place, box: null, words: 'to the queue', act, home: false }
    const after = this.fit(settled(this.from, act).arrangement)
    const shown = windowOf(done.arrangement.root, view)!
    const box = after.windows.get(shown.key) ?? after.strips.get(shown.key) ?? null
    return { ...place, box: at.line === undefined ? box : null, words: this.costs(at, after, tabsOf(shown), box), act, home: false }
  }

  // The half of a window a side takes, or all of it, where a refused drop is marked
  private half(target: Key | 'shelf', zone: Zone): Box | null {
    const box = target === 'shelf' ? undefined : this.from.fitted.windows.get(target) ?? this.from.fitted.strips.get(target)
    if (box === undefined) return null
    const [width, height] = [box.width / 2, box.height / 2]
    const sides: Partial<Record<Zone, Box>> = { left: { ...box, width }, right: { ...box, x: box.x + width, width }, top: { ...box, height }, bottom: { ...box, y: box.y + height, height } }
    return sides[zone] ?? box
  }

  // The window it goes to by a view that stays there
  private stays(target: Key): string {
    return target === EDITOR ? 'the note' : this.title(target === this.own ? this.others[0] ?? target : target)
  }

  // What the drop did
  private said({ target, zone }: Under): string {
    if (target === 'shelf') return `${this.name}: to the queue`
    if (target === this.own && zone === 'tab') return `${this.name} moved among its tabs`
    if (zone === 'middle' || zone === 'tab') return `${this.name} joined ${this.stays(target)}`
    const side = { left: 'left of', right: 'right of', top: 'above', bottom: 'under' }[zone]
    return `${this.name} moved ${side} ${this.stays(target)}`
  }

  // What the drop would do beyond the place it is drawn at
  private costs({ target, zone }: Under, after: Fitted, tabs: Key[], box: Box | null): string {
    const { fitted, sizeOf } = this.from
    const out = after.queued.filter(key => !fitted.queued.includes(key) && !this.views.includes(key))
    const [was, now] = [fitted.windows.get(EDITOR), after.windows.get(EDITOR)]
    const stirs = was !== undefined && now !== undefined && (['x', 'y', 'width', 'height'] as const).some(each => Math.abs(was[each] - now[each]) > NOTE_STIRS)
    const verdict = box === null || this.views.includes(EDITOR) ? 'fits' : verdictOf(windowSize(tabs, sizeOf), box)
    return [
      (zone === 'middle' || zone === 'tab') && target !== this.own ? `${this.views.length > 1 ? 'join' : 'joins'} ${this.stays(target as Key)}` : '',
      verdict === 'fits' ? '' : verdict,
      out.length > 0 ? `${list(out.map(key => this.title(key)))} to the queue` : '',
      stirs && !this.views.includes(EDITOR) ? 'the note moves' : '',
    ].filter(each => each !== '').join(', ')
  }

  // The line in the bar while it is carried: what a drop here would do
  get line(): string {
    const { over, name } = this
    const keys = this.carried.by === 'keys'
    if (over === null || (over.home && over.words === '')) return keys ? `${name} picked up` : ''
    if (over.act === null) return `${name}: ${over.words}`
    const { target, zone } = over
    if (target === 'shelf') return `${name}: to the queue`
    if (zone === 'tab') {
      const leaf = windowOf(over.act.arrangement.root, this.carried.view)!
      const place = `tab ${tabsOf(leaf).indexOf(this.carried.view) + 1} of ${tabsOf(leaf).length}`
      return `${name} ${over.words === '' ? '' : `${over.words}, `}${place}`
    }
    if (zone === 'middle') return `${name} ${over.words}`
    const side = { left: 'left of', right: 'right of', top: 'above', bottom: 'under' }[zone]
    return `${name} ${this.views.length > 1 ? 'go' : 'goes'} ${side} ${this.stays(target)}${over.words === '' ? '' : `: ${over.words}`}`
  }

  // What a drop where nothing is taken says
  get refusal(): string {
    const { over, name } = this
    return over === null || over.home || over.act !== null ? 'Nothing changed' : `${name}: ${over.words}`
  }
}
