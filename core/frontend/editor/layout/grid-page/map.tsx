import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { type Box, EDITOR, type Key } from '../grid/index.ts'
import { handle } from './carrying.tsx'
import { act, at, type Shown } from './drawing.ts'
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

type Lifted = { view: Key, whole: boolean }

// Enter, Space or a reader's activation: picks it up, or drops what is in hand
function lifts(shown: Shown, { view, whole }: Lifted) {
  const { grid } = shown
  const lift = () => act(shown, () => {
    if (grid.snapshot().carried?.by === 'keys') grid.carryEnd()
    else grid.carryFrom(view, whole, null)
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
    <div className="grid-block" style={at(box)} data-grid-block={view} data-carried={held()} onPointerDown={handle(shown, view)}>
      <button type="button" className="grid-block-whole" aria-label={`${views.length > 1 ? `Window of ${views.length}: ` : ''}${said.map(each => each.name).join(', ')}, ${size}`} {...lifts(shown, { view, whole: true })} />
      {said.map(({ key, title, owner, name }) => (views.length === 1
        ? <span key={key} className="grid-block-line" aria-hidden="true"><Who title={title} owner={owner} among={among} /></span>
        : (
          <button key={key} type="button" className="grid-block-line" data-grid-line={key} data-carried={held(key)} aria-label={`${name}, by itself`} title={name} {...lifts(shown, { view: key, whole: false })}>
            <Who title={title} owner={owner} among={among} />
          </button>
        )))}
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
  const among = titlesOf(state.arrangement, state.views)
  const places = [
    ...[...state.fitted.windows].map(([view, box]) => ({ box, drawn: <Block key={grid.tabsWith(view)[0]} {...shown} view={view} box={box} /> })),
    ...[...state.fitted.strips].map(([view, box]) => ({
      box,
      drawn: (
        <div key={`strip ${view}`} className={`grid-block grid-block-strip${sideStrip(box.edge) ? ' grid-block-side' : ''}`} style={at(box) as CSSProperties}>
          {grid.tabsWith(view).map(each => <span key={each} className="grid-block-line"><Who title={titleOf(state.arrangement, state.views, each)} owner={state.views.get(each)?.owner ?? ''} among={among} /></span>)}
        </div>
      ),
    })),
  ]
  return (
    <div className="grid-map" role="group" aria-label="Arrange windows" aria-describedby="grid-hint" data-grid-map="" onKeyDown={key}>
      {places.sort(({ box: a }, { box: b }) => a.x - b.x || a.y - b.y).map(each => each.drawn)}
      <div id="grid-hint" className="grid-hint" role="status">{HINTS[state.carried?.by ?? 'none']}</div>
    </div>
  )
}
