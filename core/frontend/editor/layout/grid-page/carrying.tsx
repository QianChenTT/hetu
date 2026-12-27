import type { PointerEvent as Press } from 'react'
import { type Box, type Key, SLIP } from '../grid/index.ts'
import { at, overLines, type Shown } from './drawing.ts'
import { offMap, onMap } from './map-room.ts'
import { type After, follow } from './press.ts'
import { Sentence } from './said.tsx'
import type { GridSnapshot, Over } from './shapes.ts'
import type { Point } from './zones.ts'

// A window dragged by its head or one of its tabs by itself, and what is drawn meanwhile over every layer a plugin draws in:
// where it would land with what that costs or why it can't, the windows it fits as they are, and its name beside the pointer.
// Nothing of the page moves until it is let go

// How far a press on a head or a tab moves before it drags it, px. Less is a click by a hand that isn't still
export const DRAG_FROM = 8

// What the head holds that a press doesn't drag it by
const OTHER = '.grid-away, .grid-more'

// A press followed as a drag by its point in the room. begins picks up what was pressed and gives the element that takes focus, so
// the page hears the keys that call the drag off, and no key goes to a frame or into the note. null where nothing did
function carry(shown: Shown, press: PointerEvent, after: After, begins: (at: Point) => HTMLElement | null) {
  const { grid, state } = shown
  // The room stands still for the length of a drag, as one that is resized calls it off
  const { left, top } = after.on.closest('[data-grid-room], [data-grid-map], [data-grid-queue-layer]')!.getBoundingClientRect()
  const inRoom = ({ clientX, clientY }: PointerEvent): Point => offMap(state, { x: clientX - left, y: clientY - top })
  follow(shown, press, {
    begins: () => begins(inRoom(press))?.focus({ preventScroll: true }),
    to: event => {
      grid.carryTo(inRoom(event))
      labelTo(event)
    },
    end: () => grid.carryEnd(),
  }, after)
}

// A press on a window's head or on its block in the map: on a tab, or a view's own line there, it drags that view, anywhere else the
// window with every tab
export function handle(shown: Shown, view: Key) {
  return ({ nativeEvent: press, currentTarget: head }: Press<HTMLElement>) => {
    const { grid } = shown
    const on = press.target as Element
    // The list behind `+n` is drawn elsewhere on the page, but React hands its presses to the head it belongs to
    if (!press.isTrusted || press.button !== 0 || on.closest(OTHER) !== null || !head.contains(on)) return
    const tab = on.closest<HTMLElement>('[data-grid-tab], [data-grid-line]')
    const carried = tab?.dataset.gridTab ?? tab?.dataset.gridLine ?? view
    carry(shown, press, { by: DRAG_FROM, on: tab ?? head }, at => {
      if (grid.tabsWith(carried).length === 0) return null
      grid.carryFrom(carried, tab === null, at)
      return tab ?? head.closest<HTMLElement>('[data-grid-window]') ?? head.querySelector<HTMLElement>('button')
    })
  }
}

// A press on a waiting window, on its card in the open queue or on its block in the map. Its card is under the hand to be pressed, so
// it takes more than a slip to drag it, and it is dragged only while what it was pressed in stands. The queue's control takes
// focus from a card (queueing.ts)
export function handleQueued(shown: Shown, id: Key) {
  return ({ nativeEvent: press, currentTarget: on }: Press<HTMLElement>) => {
    const { grid, state } = shown
    if (!press.isTrusted || press.button !== 0 || !(state.arranging || state.queue.open)) return
    carry(shown, press, { by: state.arranging ? DRAG_FROM : SLIP, on }, at => {
      const { arranging, queue } = grid.snapshot()
      if (arranging !== state.arranging || queue.open !== state.queue.open) return null
      grid.carryQueued(id, at)
      return on.querySelector<HTMLElement>('button')
    })
  }
}

// How far the name stands from the pointer, px
const LABEL_FROM = 14

// The name moved with the pointer and not drawn anew, kept in the layer it is in
function labelTo({ clientX, clientY }: PointerEvent): void {
  const label = document.querySelector<HTMLElement>('.grid-label')
  const layer = label?.closest('.grid-lights')
  if (label == null || layer == null) return
  const { left, top, width, height } = layer.getBoundingClientRect()
  const within = (to: number, most: number) => Math.round(Math.max(0, Math.min(to + LABEL_FROM, most)))
  label.style.transform = `translate(${within(clientX - left, width - label.offsetWidth)}px, ${within(clientY - top, height - label.offsetHeight)}px)`
}

// What is drawn where a drop would go: the place it lands, the part of the window that refuses it in a dashed line, a line among
// tabs or a band along the room's border for the queue
function Landing({ over, state }: { over: Over, state: GridSnapshot }) {
  const { room } = state
  if (over.home) return null
  const refused = over.act === null ? '' : undefined
  if (over.line !== undefined) return refused === undefined && <div className="grid-drop-line" style={at(onMap(state, over.line))} />
  const queue = over.target === 'shelf' && refused === undefined
  const box: Box | null = queue ? { x: 0, y: 0, ...room } : over.box === null ? null : overLines(over.box, room)
  return box !== null && (
    <div className={queue ? 'grid-drop grid-drop-queue' : 'grid-drop'} data-refused={refused} style={at(onMap(state, box))}>{over.words !== '' && <span><Sentence of={over.words} /></span>}</div>
  )
}

export function Carrying({ state }: Pick<Shown, 'state'>) {
  const { carried, dragging, room, fitted } = state
  if (carried === null) return null
  const { over, name, owner, fitting } = carried
  return (
    <div className="grid-carrying" aria-hidden="true">
      {fitting.filter(key => over?.zone !== 'middle' || over.target !== key).map(key => <div key={key} className="grid-fits" style={at(onMap(state, overLines(fitted.windows.get(key)!, room)))} />)}
      {over !== null && <Landing over={over} state={state} />}
      {dragging === 'window' && <div className="grid-label"><span className="grid-name"><Sentence of={name} /></span>{owner !== '' && <span className="grid-owner">{owner}</span>}</div>}
    </div>
  )
}
