import type { MouseEvent } from 'react'
import type { Key } from '../grid/index.ts'
import { act, keepFocus, reaching, type Shown } from './drawing.ts'
import { capFade, type Drawer } from './motion.ts'
import { movedUnder } from './press.ts'
import { sideStrip, type StripBox } from './strip.ts'
import { fullName, ownerSaid, titleOf } from './words.ts'

// A folded window's strip, all of it hetu's own: `[+]`, the shown view's name and its plugin's id, so no plugin names a strip,
// and `+n` for the window's other views. A press on any of it opens the window

// ghost is the drawer of a window still closing or opening: its strip is then a picture that takes no press and no focus, at
// the edge the window keeps
export function Strip({ view, box, ghost, ...shown }: Shown & { view: Key, box: StripBox, ghost?: Drawer }) {
  const { grid, state } = shown
  const info = state.views.get(view)
  const title = titleOf(state.arrangement, state.views, view)
  const owner = info?.owner ?? ''
  const behind = state.behind.get(view) ?? 0
  const name = `Open ${fullName(owner, title)}${behind > 0 ? `, ${behind} more` : ''}`
  const open = ({ nativeEvent }: MouseEvent) => {
    if (!nativeEvent.isTrusted) return
    act(shown, () => grid.open(view))
    // A key presses it with no pointer, whose next press is no second one
    if (nativeEvent.detail > 0) movedUnder()
  }
  const kept = ghost !== undefined && (ghost.side === 'left' || ghost.side === 'top') ? 'flex-end' : 'flex-start'
  return (
    <div
      className={`grid-strip grid-strip-${sideStrip(box.edge) ? 'side' : 'end'}`} style={{ ...reaching(box, state.room), ...(ghost === undefined ? {} : { opacity: capFade(ghost.p), alignItems: kept }) }}
      {...(ghost === undefined ? { 'data-grid-strip': view } : { 'data-grid-ghost': '', 'aria-hidden': true, inert: true })}
    >
      <button type="button" className="grid-cap" data-down={info?.down === true ? '' : undefined} aria-label={name} title={name} onMouseDown={keepFocus} onClick={open}>
        <span className="grid-open">[+]</span>
        <span className="grid-who"><bdi className="grid-name">{title}</bdi>{ownerSaid(title, owner) !== '' && <span className="grid-owner">{owner}</span>}</span>
        {behind > 0 && <span className="grid-behind">{`+${behind}`}</span>}
      </button>
    </div>
  )
}
