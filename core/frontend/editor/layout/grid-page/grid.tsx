import { type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { UiNode } from '../../../../api/ui.ts'
import { tabTarget } from '../../keys.ts'
import { type Box, EDITOR, type Key } from '../grid/index.ts'
import type { Placeholder } from '../window-source.ts'
import { Carrying, handle } from './carrying.tsx'
import { dividerId } from './divide.ts'
import { DividerBar } from './dividers.tsx'
import { act, type Drawing, keepFocus, reaching, reachOf, sheetOf, type Shown } from './drawing.ts'
import { ArrangeMap } from './map.tsx'
import { More } from './more.tsx'
import { contentFade } from './motion.ts'
import { QueueLayer } from './queue.tsx'
import { ArrangeButton, Lights, Said } from './said.tsx'
import type { GridSnapshot, ViewInfo } from './shapes.ts'
import { Strip } from './strips.tsx'
import { fullName, ownerInTab, ownerSaid, titleOf } from './words.ts'

// The grid drawn in React, in the base layer: each window at the box the fit gave, its head and the empty body its view or the
// note is laid over, the strips and the dividers (strips.tsx, dividers.tsx). The layers lay the views, the frames, the editors
// and the notes' tabs over these boxes, so none of them is drawn here. Every word of a plugin's is text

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
  const head = state.heads.get(view)
  if (head?.rows !== 2) return <div className="grid-head" data-down={isDown} onPointerDown={handle(props, view)}>{name}<Owner {...props} />{head?.tight !== true && <Away {...props} />}</div>
  return (
    <div className="grid-head grid-rows" data-down={isDown} onPointerDown={handle(props, view)}>
      <div className="grid-line">{name}</div>
      <div className="grid-ownerline"><Owner {...props} /><Away {...props} /></div>
    </div>
  )
}

// Whether the pointer holds one of these views, whose name is dimmed where it stands
const dragged = ({ dragging, carried }: GridSnapshot, views: readonly Key[]) => dragging === 'window' && carried !== null && views.includes(carried.view)

const tabOf = (view: Key) => document.querySelector<HTMLElement>(`[data-grid-tab="${CSS.escape(view)}"]`)

// A tab of a window of several. The arrows, Home and End pick as they move, since every view is there already (WAI-ARIA tabs)
function Tab({ tabs, width, reach, ...props }: Shown & Named & { tabs: readonly Key[], width: number, reach: boolean }) {
  const { state, view, title, owner, grid } = props
  const shown = state.fitted.windows.has(view)
  const alike = ownerInTab(tabs.map(each => titleOf(state.arrangement, state.views, each)), title)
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
      type="button" role="tab" className="grid-view" style={{ width }} data-grid-tab={view} data-reach={reach ? '' : undefined} data-down={down(state.views, view)} data-carried={dragged(state, [view]) ? '' : undefined}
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
    <div className="grid-head grid-rows" onPointerDown={handle(props, view)}>
      <div className="grid-line">
        <div role="tablist" className="grid-views" aria-label={`Views beside ${fullName(owner, props.title)}`}>
          {head?.tabs.map(({ key, width }, i) => (
            <Tab key={key} {...props} view={key} title={titleOf(state.arrangement, state.views, key)} owner={state.views.get(key)?.owner ?? ''} tabs={tabs} width={width} reach={reach && i === 0} />
          ))}
        </div>
        {head?.more != null && <More {...props} tabs={tabs} more={head.more} />}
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
  const drawer = state.drawers.get(view)
  const fade = drawer === undefined ? undefined : contentFade(drawer.p)
  const reach = reachOf(box, state.room)
  return (
    <section
      className="grid-window" style={reaching(box, state.room)} data-grid-window={view} data-current={state.current !== null && tabs.includes(state.current) ? '' : undefined}
      data-grid-fade={fade} data-carried={state.carried?.whole === true && dragged(state, tabs) ? '' : undefined} tabIndex={-1} aria-label={fullName(owner, title)}
    >
      {drawer !== undefined && <div className="grid-mouth" style={{ left: reach.left, top: reach.top, width: box.width, height: box.height }} />}
      <div className="grid-sheet" style={drawer === undefined ? undefined : sheetOf(drawer, reach, fade!)}>
        {tabs.length > 1 ? <TabsHead {...named} tabs={tabs} reach={box.x > 0} /> : <SoleHead {...named} />}
        <div className="grid-body" data-grid-node="slot" data-of={instance} />
      </div>
    </section>
  )
}

// The note's window, whose head is the strip the notes' tabs are laid over, a box for each. It is dragged by what they leave of
// it, which gives it focus and no press does
function NoteWindow({ box, ...shown }: Shown & { box: Box }) {
  const { state } = shown
  return (
    <section className="grid-window grid-editor" style={reaching(box, state.room)} data-grid-window={EDITOR} tabIndex={-1} aria-label="Editor">
      <div className="grid-head" onMouseDown={keepFocus} onPointerDown={handle(shown, EDITOR)}><div className="grid-tabs">{state.notes.map((id, i) => <div key={id} className="grid-tab" data-grid-node="title" data-of={id} data-reach={i === 0 && box.x > 0 ? '' : undefined} />)}</div></div>
      <div className="grid-body" data-grid-node="editor" />
    </section>
  )
}

// Left to right, then top to bottom, each divider among them, so Tab follows the screen. Keyed by the first tab, so a pick keeps
// its head
function inScreenOrder(shown: Shown): ReactNode[] {
  const { grid, state } = shown
  const { windows, strips, dividers } = state.fitted
  const keyOf = (view: Key) => grid.tabsWith(view)[0]
  const parts: { box: Box, drawn: ReactNode }[] = [
    ...[...windows].map(([view, box]) => {
      const info = state.views.get(view)
      if (view === EDITOR) return { box, drawn: <NoteWindow key={EDITOR} {...shown} box={box} /> }
      return { box, drawn: info !== undefined && <ViewWindow key={keyOf(view)} {...shown} info={info} box={box} /> }
    }),
    ...[...strips].map(([view, box]) => ({ box, drawn: <Strip key={`strip ${keyOf(view)}`} {...shown} view={view} box={box} /> })),
    ...dividers.map(divider => ({ box: divider.box, drawn: <DividerBar key={`divider ${dividerId(divider)}`} {...shown} divider={divider} /> })),
  ]
  return parts.sort(({ box: a }, { box: b }) => a.x - b.x || a.y - b.y).map(part => part.drawn)
}

export function GridBody(shown: Shown) {
  const { state } = shown
  return (
    <div className="grid-room" style={{ width: state.room.width, height: state.room.height }} data-grid-room="">
      {inScreenOrder(shown)}
      {[...state.drawers].map(([view, drawer]) => <Strip key={`ghost ${view}`} {...shown} view={view} box={{ ...state.fitted.windows.get(view)!, edge: drawer.fold }} ghost={drawer} />)}
    </div>
  )
}

// Where the grid draws outside its own element: the line in the bar, the lights over what is laid over the windows
// and Arrange's button. covered is told what stands over the page, the map or the open queue, after each draw
export type Outside = { said: HTMLElement, lights: HTMLElement, button: HTMLElement, covered(by: 'map' | 'queue' | null): void }

export function GridView({ outside, ...drawn }: Drawing & { outside: Outside }) {
  const { grid, schedule } = drawn
  const state = useSyncExternalStore(grid.subscribe, grid.snapshot)
  // What is laid over the boxes follows each draw. While windows move, each step lays it itself
  useLayoutEffect(() => {
    if (!state.moving && !state.queue.moving) schedule()
  })
  // One cursor for the whole of a drag, by a mark on the page's root that takes the pointer from every frame too, so none it
  // crosses takes it
  const { dragging, textLeft, arranging } = state
  useLayoutEffect(() => {
    if (dragging === null) return
    document.documentElement.dataset.gridDrag = dragging
    return () => { delete document.documentElement.dataset.gridDrag }
  }, [dragging])
  useLayoutEffect(() => outside.covered(arranging ? 'map' : state.queue.open ? 'queue' : null))
  // The page is given back where the drawing itself goes, as when it threw
  useLayoutEffect(() => () => outside.covered(null), [outside])
  useLayoutEffect(() => {
    readNote(grid)
    const { style } = outside.lights.parentElement!
    if (textLeft === null) style.removeProperty('--grid-text-left')
    else style.setProperty('--grid-text-left', `${textLeft}px`)
  })
  return (
    <>
      <GridBody {...drawn} state={state} />
      {createPortal(<Said {...drawn} state={state} />, outside.said)}
      {createPortal(<ArrangeButton {...drawn} state={state} />, outside.button)}
      {createPortal(<>{arranging ? <ArrangeMap {...drawn} state={state} /> : <QueueLayer {...drawn} state={state} />}<Lights state={state} /><Carrying state={state} /></>, outside.lights)}
    </>
  )
}

// The note on screen and how its text reads, told to the grid, which keeps the text in its place
function readNote(grid: Drawing['grid']): void {
  const text = document.querySelector<HTMLElement>('.editor:not([hidden]) .cm-content')
  if (text?.parentElement == null) return
  grid.reads(text.closest<HTMLElement>('.editor')?.dataset.hetuEditor ?? '', parseFloat(getComputedStyle(text).maxWidth), parseFloat(getComputedStyle(text.parentElement).paddingLeft) || 0)
}

// The places drawn in root, in the order drawn
export function placesIn(root: HTMLElement): Placeholder[] {
  return [...root.querySelectorAll<HTMLElement>('[data-grid-node]')].map(element => {
    const { gridNode, of } = element.dataset
    const node = gridNode === 'slot' ? { kind: 'slot', id: `s-${of}`, instance: of } : gridNode === 'title' ? { kind: 'title', id: `t-${of}`, of } : { kind: 'editor', id: 'editor', instance: 'current' }
    const section = element.closest<HTMLElement>('[data-grid-fade]')
    const through = section?.querySelector<HTMLElement>('.grid-mouth')
    return { node: node as UiNode, element, ...(section == null || through == null ? {} : { closing: { through, fade: Number(section.dataset.gridFade) } }) }
  })
}
