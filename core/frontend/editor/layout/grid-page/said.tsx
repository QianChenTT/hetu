import type { CSSProperties, MouseEvent } from 'react'
import { act, farFrom, type Shown } from './drawing.ts'
import { type Drawer, lightAt } from './motion.ts'
import { piecesOf } from './words.ts'

// What the grid draws outside its own windows: the line in the bar, Arrange's button and the light over a closing window (carrying.tsx draws what is
// dragged beside it)

// A sentence with each title in it drawn as a title is, in ink and in a run of its own, and hetu's words round it as they are
export const Sentence = ({ of }: { of: string }) => piecesOf(of).map(({ text, title }, at) => (title ? <bdi key={at} className="grid-title">{text}</bdi> : text))

// What the last act did, with Undo beside it, for the few seconds that can be taken back
export function Said(shown: Shown) {
  const { grid, state } = shown
  return (
    <>
      <span className="grid-said" role="status" title={state.said}><Sentence of={state.said} /></span>
      {state.undo && <button type="button" className="grid-undo" onMouseDown={event => event.preventDefault()} onClick={({ nativeEvent }) => { if (nativeEvent.isTrusted) act(shown, () => grid.undo()) }}>Undo</button>}
    </>
  )
}

// Opens the map and closes it again, as the key does. Said by its name alone, as the key differs by the layout
export function ArrangeButton(shown: Shown) {
  const { grid, state } = shown
  const press = ({ nativeEvent }: MouseEvent) => {
    if (nativeEvent.isTrusted) act(shown, () => grid.arrange(!state.arranging))
  }
  return <button type="button" id="arrange" aria-pressed={state.arranging} onClick={press}><span>Arrange</span></button>
}

// How far a closing window's light reaches in from its edge, px
const LIGHT = 56

const lightOn = ({ side, p }: Drawer): CSSProperties =>
  ({ opacity: lightAt(p), background: `linear-gradient(to ${farFrom(side)}, color-mix(in srgb, var(--i) 18%, transparent), transparent ${LIGHT}px)` })

// A light on each closing window's moving edge, over what is laid over it. It takes no press
export function Lights({ state }: Pick<Shown, 'state'>) {
  return [...state.drawers].map(([view, drawer]) => {
    const { x, y, width, height } = state.fitted.windows.get(view)!
    return <div key={view} className="grid-light" style={{ left: x, top: y, width, height, ...lightOn(drawer) }} />
  })
}
