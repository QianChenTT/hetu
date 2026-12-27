import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { type Box, EDITOR, type Key } from '../grid/index.ts'
import { handle, handleQueued } from './carrying.tsx'
import { act, at, type Shown } from './drawing.ts'
import { columnOf, onMap } from './map-room.ts'
import type { QueueItem } from './shapes.ts'
import { sideStrip } from './strip.ts'
import { fullName, ownerSaid, titleOf, titlesOf } from './words.ts'
import type { Direction } from './zones.ts'

// The map of the windows, opened by Arrange: a block at each window's box with every view in it and its owner, over the views in
// the lights' layer. What a drag does is done here with no pointer: Enter picks up a window, or one view of several by its own
// line, the arrows aim it, with Shift among the tabs of the window it is aimed at, and Enter drops it. The page under it is
// inert (mapping.ts), so no frame, no note and no view hears any of it

const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

// What its keys do, said in the map itself for as long as it stands. The bar has room for less and says what a drop would do
const HINTS = { none: 'Drag or Enter to move. Escape leaves', keys: 'Arrows aim, Enter drops, Escape puts it down', pointer: 'Let go to drop. Escape calls it off' }

// Enter, Space or a reader's activation: picks it up, or drops what is in hand
function lifts(shown: Shown, picks: () => void) {
  const { grid } = shown
  const lift = () => act(shown, () => {
    if (grid.snapshot().carried?.by === 'keys') grid.carryEnd()
    else picks()
  })
  return {
    onKeyDown: (event: KeyboardEvent) => {
      if (!event.nativeEvent.isTrusted || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      if (!event.repeat) lift()
    },
    // A press of the mouse that dragged nothing picks nothing up
    onClick: ({ nativeEvent, detail }: MouseEvent) => {
      if (nativeEvent.isTrusted && detail === 0) lift()
    },
  }
}

function Who({ title, owner, among }: { title: string, owner: string, among: readonly string[] }) {
  return <><bdi className="grid-name">{title}</bdi>{ownerSaid(title, owner, among) !== '' && <span className="grid-owner">{owner}</span>}</>
}

function Block({ view, box, ...shown }: Shown & { view: Key, box: Box }) {
  const { grid, state } = shown
  const views = grid.tabsWith(view)
  const among = titlesOf(state.arrangement, state.views)
  const said = views.map(key => {
    const title = titleOf(state.arrangement, state.views, key)
    const owner = state.views.get(key)?.owner ?? ''
    return { key, title, owner, name: key === EDITOR ? title : fullName(owner, title) }
  })
  const { carried } = state
  const held = (key?: Key) => (carried !== null && (key === undefined ? carried.whole && views.includes(carried.view) : carried.view === key) ? '' : undefined)
  const size = `${Math.round(box.width)} by ${Math.round(box.height)}`
  return (
    <div className="grid-block" style={at(onMap(state, box))} data-grid-block={view} data-carried={held()} onPointerDown={handle(shown, view)}>
      <button type="button" className="grid-block-whole" aria-label={`${views.length > 1 ? `Window of ${views.length}: ` : ''}${said.map(each => each.name).join(', ')}, ${size}`} {...lifts(shown, () => grid.carryFrom(view, true, null))} />
      {said.map(({ key, title, owner, name }) => (views.length === 1
        ? <span key={key} className="grid-block-line" aria-hidden="true"><Who title={title} owner={owner} among={among} /></span>
        : (
          <button key={key} type="button" className="grid-block-line" data-grid-line={key} data-carried={held(key)} aria-label={`${name}, by itself`} title={name} {...lifts(shown, () => grid.carryFrom(key, false, null))}>
            <Who title={title} owner={owner} among={among} />
          </button>
        )))}
    </div>
  )
}

// A window that waits, picked up and dropped as any. Its views are one block, as they came to wait together and go back so
function Waiting({ item, ...shown }: Shown & { item: QueueItem }) {
  const { grid, state } = shown
  const { id, title, owner, keys, reason } = item
  const more = keys.length > 1 ? `+${keys.length - 1}` : ''
  const name = `${owner === '' ? title : fullName(owner, title)}${keys.length > 1 ? ` and ${keys.length - 1} more` : ''}`
  return (
    <div className="grid-block grid-block-waits" data-grid-block={id} data-carried={state.carried?.view === item.shown ? '' : undefined} title={reason} onPointerDown={handleQueued(shown, id)}>
      <button type="button" className="grid-block-whole" aria-label={`${name}, ${reason}`} {...lifts(shown, () => grid.carryQueued(id, null))} />
      <span className="grid-block-line" aria-hidden="true"><bdi className="grid-name">{title}</bdi>{more !== '' && <span className="grid-owner">{more}</span>}</span>
      {owner !== '' && <span className="grid-block-line" aria-hidden="true"><span className="grid-owner">{owner}</span></span>}
    </div>
  )
}

export function ArrangeMap(shown: Shown) {
  const { grid, state } = shown
  const key = (event: KeyboardEvent) => {
    if (!event.nativeEvent.isTrusted || state.carried?.by !== 'keys') return
    const direction = ARROWS[event.key]
    // Focus stays on what is in hand, which Escape puts down
    if (direction === undefined && event.key !== 'Tab') return
    event.preventDefault()
    if (direction !== undefined) act(shown, () => grid.steer(direction, event.shiftKey))
  }
  const { count, items } = state.queue
  const among = titlesOf(state.arrangement, state.views)
  const places = [
    ...[...state.fitted.windows].map(([view, box]) => ({ box, drawn: <Block key={grid.tabsWith(view)[0]} {...shown} view={view} box={box} /> })),
    ...[...state.fitted.strips].map(([view, box]) => ({
      box,
      drawn: (
        <div key={`strip ${view}`} className={`grid-block grid-block-strip${sideStrip(box.edge) ? ' grid-block-side' : ''}`} style={at(onMap(state, box)) as CSSProperties}>
          {grid.tabsWith(view).map(each => <span key={each} className="grid-block-line"><Who title={titleOf(state.arrangement, state.views, each)} owner={state.views.get(each)?.owner ?? ''} among={among} /></span>)}
        </div>
      ),
    })),
  ]
  return (
    <div className="grid-map" role="group" aria-label="Arrange windows" aria-describedby="grid-hint" data-grid-map="" onKeyDown={key}>
      {count > 0 && (
        <div className="grid-map-queue" data-grid-waits="" role="group" aria-label={`Queue, ${count} waiting`} style={{ width: columnOf(state) }}>
          <div className="grid-map-queue-said" aria-hidden="true">{`Queue, ${count} waiting`}</div>
          {items.filter(item => !item.leaving).map(item => <Waiting key={item.id} {...shown} item={item} />)}
        </div>
      )}
      {places.sort(({ box: a }, { box: b }) => a.x - b.x || a.y - b.y).map(each => each.drawn)}
      <div id="grid-hint" className="grid-hint" role="status">{HINTS[state.carried?.by ?? 'none']}</div>
    </div>
  )
}
