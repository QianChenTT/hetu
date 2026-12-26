import { type CSSProperties, type KeyboardEvent, type MouseEvent, useLayoutEffect, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import type { UiNode } from '../../../../api/ui.ts'
import { tabTarget } from '../../keys.ts'
import { type Box, DIVIDER, type Divider, EDITOR, type Key } from '../grid/index.ts'
import type { Placeholder } from '../window-source.ts'
import type { GridPage } from './controller.ts'
import type { GridSnapshot, ViewInfo } from './shapes.ts'
import { fullName, ownerSaid, titleOf } from './words.ts'

// The grid drawn in React, in the base layer: each window at the box the fit gave, its head and the empty body its view or the
// note is laid over, and the line between two windows. The layers lay the views, the frames, the editors and the notes' tabs over
// these boxes, so none of them is drawn here. Every word of a plugin's is text

// place lays everything over the boxes at once, as an act that moves them ends, and schedule before the next frame
export type Drawn = { grid: GridPage, place(): void, schedule(): void }
type Shown = Drawn & { state: GridSnapshot }

const at = (box: Box): CSSProperties => ({ left: box.x, top: box.y, width: box.width, height: box.height })

// The line stands in the middle of the gap, so this much of it lies either side
const HALF = (DIVIDER - 1) / 2

// A window is drawn into the gap on each side that has one, so its head and its ground meet the line, and padded by as much, so
// what is laid over its body stays in the box the fit gave
function reaching(box: Box, room: GridSnapshot['room']): CSSProperties {
  const left = box.x > 0 ? HALF : 0
  const top = box.y > 0 ? HALF : 0
  const right = box.x + box.width < room.width ? HALF : 0
  const bottom = box.y + box.height < room.height ? HALF : 0
  return {
    ...at({ x: box.x - left, y: box.y - top, width: box.width + left + right, height: box.height + top + bottom }),
    padding: `${top}px ${right}px ${bottom}px ${left}px`,
    '--gl': `${left}px`, '--gr': `${right}px`,
  } as CSSProperties
}

// The person's act, with everything laid over its new box before the next key or press can come
function act({ place }: Drawn, change: () => void): void {
  flushSync(change)
  place()
}

// A press of the mouse leaves focus where it is
const keepFocus = (event: MouseEvent) => {
  if (event.nativeEvent.isTrusted) event.preventDefault()
}

// A second press on `away` that soon after the last is the same press, as another view's control stands under the pointer by
// then
const AWAY_AGAIN_MS = 400
let awayAt = -Infinity

type Named = { view: Key, title: string, owner: string }

function Away({ view, title, owner, ...shown }: Shown & Named) {
  const press = ({ nativeEvent }: MouseEvent) => {
    if (!nativeEvent.isTrusted || nativeEvent.timeStamp - awayAt < AWAY_AGAIN_MS) return
    awayAt = nativeEvent.timeStamp
    act(shown, () => shown.grid.putAway(view))
  }
  return <button type="button" className="grid-away" aria-label={`Put ${fullName(owner, title)} away`} title="Put away" onMouseDown={keepFocus} onClick={press}>away</button>
}

// The plugin's id, which nothing cuts for a title or a tab
const Owner = ({ title, owner }: Omit<Named, 'view'>) => ownerSaid(title, owner) !== '' && <span className="grid-owner" title={owner}>{owner}</span>

const down = (views: GridSnapshot['views'], key: Key) => (views.get(key)?.down === true ? '' : undefined)

// The head of a window of one view: its title in ink, its owner after it and hetu's one control at the end
function SoleHead(props: Shown & Named) {
  const { state, view, title } = props
  const name = <bdi className="grid-name" title={title}>{title}</bdi>
  const isDown = down(state.views, view)
  if (state.heads.get(view)?.rows !== 2) return <div className="grid-head" data-down={isDown}>{name}<Owner {...props} /><Away {...props} /></div>
  return (
    <div className="grid-head grid-rows" data-down={isDown}>
      <div className="grid-line">{name}</div>
      <div className="grid-ownerline"><Owner {...props} /><Away {...props} /></div>
    </div>
  )
}

const tabOf = (view: Key) => document.querySelector<HTMLElement>(`[data-grid-tab="${CSS.escape(view)}"]`)

// A tab of a window of several. The arrows, Home and End pick as they move, since every view is there already (WAI-ARIA tabs)
function Tab({ tabs, width, reach, ...props }: Shown & Named & { tabs: readonly Key[], width: number, reach: boolean }) {
  const { state, view, title, owner, grid } = props
  const shown = state.fitted.windows.has(view)
  const alike = tabs.filter(each => titleOf(state.arrangement, state.views, each).toLowerCase() === title.toLowerCase()).length > 1
  const key = (event: KeyboardEvent) => {
    if (!event.nativeEvent.isTrusted || event.altKey || event.ctrlKey || event.metaKey) return
    const to = tabTarget(event.key, tabs.indexOf(view), tabs.length)
    if (to === null) return
    event.preventDefault()
    const next = tabs[to]!
    act(props, () => grid.pick(next))
    tabOf(next)?.focus()
  }
  return (
    <button
      type="button" role="tab" className="grid-view" style={{ width }} data-grid-tab={view} data-reach={reach ? '' : undefined} data-down={down(state.views, view)}
      aria-selected={shown} tabIndex={shown ? 0 : -1} aria-label={fullName(owner, title)} aria-posinset={tabs.indexOf(view) + 1} aria-setsize={tabs.length} title={fullName(owner, title)}
      onMouseDown={keepFocus} onClick={({ nativeEvent }) => { if (nativeEvent.isTrusted) act(props, () => grid.pick(view)) }} onKeyDown={key}
    ><bdi className="grid-name">{title}</bdi>{alike && <span className="grid-owner">{owner}</span>}</button>
  )
}

// The head of a window of several: its tabs, how many are past its room, and the shown view's owner and control, in a row of
// their own when they don't all fit
function TabsHead({ tabs, reach, ...props }: Shown & Named & { tabs: readonly Key[], reach: boolean }) {
  const { state, view, owner } = props
  const head = state.heads.get(view)
  const own = <><Owner {...props} /><Away {...props} /></>
  return (
    <div className="grid-head grid-rows">
      <div className="grid-line">
        <div role="tablist" className="grid-views" aria-label={`Views beside ${fullName(owner, props.title)}`}>
          {head?.tabs.map(({ key, width }, i) => (
            <Tab key={key} {...props} view={key} title={titleOf(state.arrangement, state.views, key)} owner={state.views.get(key)?.owner ?? ''} tabs={tabs} width={width} reach={reach && i === 0} />
          ))}
        </div>
        {head?.more != null && <span className="grid-more" style={{ width: head.more.width }}>{`+${head.more.keys.length}`}</span>}
        {head?.rows !== 2 && own}
      </div>
      {head?.rows === 2 && <div className="grid-ownerline">{own}</div>}
    </div>
  )
}

function ViewWindow({ info, box, ...shown }: Shown & { info: ViewInfo, box: Box }) {
  const { grid, state } = shown
  const { key: view, owner, instance } = info
  const title = titleOf(state.arrangement, state.views, view)
  const tabs = grid.tabsWith(view)
  const named = { ...shown, view, title, owner }
  return (
    <section
      className="grid-window" style={reaching(box, state.room)} data-grid-window={view} data-current={state.current !== null && tabs.includes(state.current) ? '' : undefined}
      tabIndex={-1} aria-label={fullName(owner, title)}
    >
      {tabs.length > 1 ? <TabsHead {...named} tabs={tabs} reach={box.x > 0} /> : <SoleHead {...named} />}
      <div className="grid-body" data-grid-node="slot" data-of={instance} />
    </section>
  )
}

// The note's window, whose head is the strip the notes' tabs are laid over, a box for each
function NoteWindow({ state, box }: { state: GridSnapshot, box: Box }) {
  return (
    <section className="grid-window grid-editor" style={reaching(box, state.room)} data-grid-window={EDITOR} aria-label="Editor">
      <div className="grid-head"><div className="grid-tabs">{state.notes.map((id, i) => <div key={id} className="grid-tab" data-grid-node="title" data-of={id} data-reach={i === 0 && box.x > 0 ? '' : undefined} />)}</div></div>
      <div className="grid-body" data-grid-node="editor" />
    </section>
  )
}

// The line between two windows, run on to the one it meets at either end
function Line({ divider: { axis, box }, room }: { divider: Divider, room: GridSnapshot['room'] }) {
  const row = axis === 'row'
  const [start, end, most] = row ? [box.y, box.y + box.height, room.height] : [box.x, box.x + box.width, room.width]
  const runs = { '--from': `${start > 0 ? HALF : 0}px`, '--to': `${end < most ? HALF : 0}px` }
  return <div className={`grid-divider grid-divider-${axis}`} style={{ ...at(box), ...runs } as CSSProperties} aria-hidden="true" />
}

export function GridBody(shown: Shown) {
  const { grid, state } = shown
  // Left to right, then top to bottom, so Tab follows the screen. Keyed by the first tab, so a pick keeps its head
  const windows = [...state.fitted.windows].sort(([, a], [, b]) => a.x - b.x || a.y - b.y)
  return (
    <div className="grid-room" style={{ width: state.room.width, height: state.room.height }} data-grid-room="">
      {windows.map(([view, box]) => {
        const info = state.views.get(view)
        if (view === EDITOR) return <NoteWindow key={EDITOR} state={state} box={box} />
        return info === undefined ? null : <ViewWindow key={grid.tabsWith(view)[0]} {...shown} info={info} box={box} />
      })}
      {state.fitted.dividers.map(divider => <Line key={`${divider.path.join('.')}:${divider.index}`} divider={divider} room={state.room} />)}
    </div>
  )
}

export function GridView(drawn: Drawn) {
  const { grid, schedule } = drawn
  const state = useSyncExternalStore(grid.subscribe, grid.snapshot)
  // What is laid over the boxes follows each draw
  useLayoutEffect(() => schedule())
  return <GridBody {...drawn} state={state} />
}

// The places drawn in root, in the order drawn
export function placesIn(root: HTMLElement): Placeholder[] {
  return [...root.querySelectorAll<HTMLElement>('[data-grid-node]')].map(element => {
    const { gridNode, of } = element.dataset
    const node = gridNode === 'slot' ? { kind: 'slot', id: `s-${of}`, instance: of } : gridNode === 'title' ? { kind: 'title', id: `t-${of}`, of } : { kind: 'editor', id: 'editor', instance: 'current' }
    return { node: node as UiNode, element }
  })
}
