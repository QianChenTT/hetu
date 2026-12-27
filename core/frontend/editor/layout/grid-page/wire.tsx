import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { viewSizeOf } from '../../../../api/manifest.ts'
import { onOwnMessage } from '../../../lib/own-messages.ts'
import type { ViewInstance } from '../../views.ts'
import { sideOr } from '../grid/index.ts'
import type { Layout, LayoutOptions } from '../layout.ts'
import type { Stood, WindowSource } from '../window-source.ts'
import { GridPage } from './controller.ts'
import { WindowFocus } from './focus.ts'
import { GridView, type Outside, placesIn } from './grid.tsx'
import { Mapping, pageLayerHeld } from './mapping.ts'
import { pressKept, watchPresses } from './press.ts'
import { Queueing } from './queueing.ts'
import type { GridSnapshot, ViewInfo } from './shapes.ts'
import type { Clock } from './slide.ts'
import { watchTab } from './tab-order.ts'
import { watchKeys } from './undo-keys.ts'

// The grid put in the page in the columns' place: the layout the ui port calls and the windows the layers read. The page takes
// it as a value its start is given, and hetu's own start gives none

// What the page hands the grid. The views and notes are read as they are now
export type GridParts = {
  stage: HTMLElement
  mac: boolean
  views(): readonly ViewInstance[]
  notes(): readonly string[]
  // The views the person keeps on screen
  kept(): readonly string[]
  save(value: unknown): void
  // The layers laid out again, now or before the next frame
  place(): void
  schedule(): void
  // Focus on an element, as the page's own move
  rest(to: HTMLElement): void
  // The size a view was last laid at, null for one never laid since the start, removed for one whose frame loaded anew by itself
  // and is never given back to it
  laidSize(instance: string): { width: number, height: number } | 'removed' | null
}

// arrange opens the map of the windows and closes it again, which the core key Mod+\ asks for
// takesFocus gives the map or the open queue the focus the page would give the note, which is inert under it, and says whether it did
export type Grid = { layout(options: LayoutOptions): Layout, windows: WindowSource, arrange(): void, takesFocus(): boolean }
export type StartGrid = (parts: GridParts) => Grid

const keyOf = ({ owner, view }: ViewInstance) => `${owner}/${view}`

// The views the grid places, one window or tab each. Where a plugin opened more of one, the last it opened stands for them
export function placedViews(all: readonly ViewInstance[]): ViewInfo[] {
  const views = new Map<string, ViewInfo>()
  for (const held of all) {
    const { spec, instance, owner, runtimeTitle, down } = held
    if (spec.kind !== 'view') continue
    const size = viewSizeOf(spec.size)
    views.set(keyOf(held), {
      key: keyOf(held), instance, owner, title: runtimeTitle ?? spec.title, name: spec.title, down,
      priority: spec.priority ?? null, side: sideOr(spec.side, size), size, opens: spec.opens !== undefined,
    })
  }
  return [...views.values()]
}

// A word's width in the face the heads are drawn in
function wordWidth(root: HTMLElement): (words: string) => number {
  const context = document.createElement('canvas').getContext('2d')
  return words => {
    const { fontSize, fontFamily } = getComputedStyle(root.isConnected ? root : document.body)
    if (context === null) return words.length * 7.2
    context.font = `${fontSize} ${fontFamily}`
    return context.measureText(words).width
  }
}

// The windows as the layers read them, told the views, the notes and the room of now each time they ask. A draw that throws
// takes everything drawn with it, so it is told to the layers as they ask and drawn anew the next time they do
function drawnWindows(grid: GridPage, root: HTMLElement, outside: Outside, { stage, views, notes, place, schedule }: GridParts): Pick<WindowSource, 'root' | 'placeholders'> {
  let failed: { err: unknown } | null = null
  const react = createRoot(root, {
    onUncaughtError: err => {
      failed = { err }
      schedule()
    },
  })
  const draw = () => react.render(<GridView grid={grid} place={place} schedule={schedule} outside={outside} />)
  draw()
  return {
    root,
    placeholders: () => {
      const again = failed !== null
      failed = null
      flushSync(() => {
        grid.sync(placedViews(views()), notes(), { width: stage.clientWidth, height: stage.clientHeight })
        if (again) draw()
      })
      const thrown = failed as { err: unknown } | null
      if (thrown !== null) throw thrown.err
      return placesIn(root)
    },
  }
}

// Where the grid draws outside the base layer. The lights stand in the stage over every layer a plugin draws in, and the line in
// the bar, which the page draws after the grid starts and anew if it failed, so it is put there at each placing
function outsideOf(stage: HTMLElement): Omit<Outside, 'covered'> & { keep(): void } {
  const made = (localName: string, className: string) => Object.assign(document.createElement(localName), { className })
  const [said, lights, button] = [made('span', 'grid-saying'), made('div', 'grid-lights'), made('span', 'grid-arrange')]
  stage.append(lights)
  return {
    said, lights, button,
    keep: () => {
      const bar = document.getElementById('bar')
      if (bar !== null && said.parentElement !== bar) bar.append(said)
      const controls = document.getElementById('app-controls')
      if (controls !== null && button.parentElement !== controls) controls.append(button)
    },
  }
}

// The waiting windows the layers stand in the queue's boxes. The map covers them all
function waitingIn({ queue, arranging }: GridSnapshot): Stood {
  if (arranging) return { views: [], veil: 0 }
  const views = queue.items.flatMap(({ instance, box: { x, y, width, height }, show, hidden }) => (hidden || show === 0 ? [] : [{ instance, box: { left: x, top: y, width, height }, show }]))
  return { views, veil: queue.veil }
}

function uncover(grid: GridPage): void {
  grid.arrange(false)
  grid.openQueue(false)
}

// The page under the map or the open queue. What goes gives focus back before what comes takes it
function covering(grid: GridPage, root: HTMLElement, focus: WindowFocus, lights: HTMLElement): Pick<Outside, 'covered'> & Pick<Grid, 'takesFocus'> {
  const mapping = new Mapping(focus, lights)
  const queueing = new Queueing({
    focus, lights, wanted: () => grid.focusWanted() !== null, carries: () => grid.snapshot().carried !== null,
    // The plain layout stands in too, or the drawing went while the grid has it open still
    byItself: () => grid.snapshot().queue.count === 0 || grid.snapshot().queue.open || !root.isConnected,
  })
  return {
    covered: by => {
      if (by === 'map') queueing.drawn(false)
      mapping.drawn(by === 'map')
      if (by !== 'map') queueing.drawn(by === 'queue')
    },
    takesFocus: () => mapping.takesFocus() || queueing.takesFocus(),
  }
}

// The page's own clock, each step of a motion laid over its windows as it is drawn
const clockOf = (place: () => void): Clock => ({
  now: () => performance.now(),
  frame: run => void requestAnimationFrame(run),
  step: draw => {
    flushSync(draw)
    place()
  },
  reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
})

// What ranks a view when room runs out is the person's use of it: a press in its window, one in a frame too, which main tells the
// page of, and a key typed where the last press was. A plugin can make neither, so none ranks itself
function watchUse(grid: GridPage, stage: HTMLElement): void {
  const pressed = (x: number, y: number) => {
    const { left, top } = stage.getBoundingClientRect()
    grid.pressedAt({ x: x - left, y: y - top })
  }
  window.addEventListener('pointerdown', event => {
    if (event.isTrusted) pressed(event.clientX, event.clientY)
  }, true)
  window.addEventListener('keydown', event => {
    if (event.isTrusted) grid.typed()
  }, true)
  onOwnMessage<{ hetu?: unknown, press?: { down?: unknown, x?: unknown, y?: unknown } }>(data => {
    const { down, x, y } = data?.press ?? {}
    if (data?.hetu === 'press' && down === true && !pressKept() && typeof x === 'number' && typeof y === 'number') pressed(x, y)
    else if (data?.hetu === 'frame-key') grid.typed()
  })
  window.addEventListener('pagehide', () => grid.flush())
}

// The view an instance draws, null for none
function viewDrawnBy(views: readonly ViewInstance[], instance: string): string | null {
  const held = views.find(each => each.instance === instance)
  return held === undefined ? null : keyOf(held)
}

export const startGrid: StartGrid = parts => {
  const { stage, mac, views, notes, kept, save, place, schedule, rest, laidSize } = parts
  const root = document.createElement('div')
  root.className = 'grid-root'
  const outside = outsideOf(stage)
  const undoHeld = () => outside.said.contains(document.activeElement)
  const grid = new GridPage({ save, kept, measure: wordWidth(root), clock: clockOf(place), undoHeld, drawnSize: laidSize })
  // The heads' words are measured in their face, so again once one arrives
  document.fonts.addEventListener('loadingdone', () => grid.redraw())
  const viewOf = (instance: string) => viewDrawnBy(views(), instance)
  const focus = new WindowFocus({ grid, root, said: outside.said, viewOf, rest })
  const { covered, takesFocus } = covering(grid, root, focus, outside.lights)
  const drawn = drawnWindows(grid, root, { ...outside, covered }, parts)
  focus.watch(window)
  watchPresses(window)
  watchUse(grid, stage)
  watchTab(root, () => grid.snapshot().arranging || grid.snapshot().queue.open, pageLayerHeld)
  watchKeys(grid, mac, act => {
    flushSync(act)
    place()
  })
  return {
    // Nothing while the plain layout stands in or a layer of the page's own lies over everything
    arrange: () => {
      if (!root.isConnected || pageLayerHeld()) return
      flushSync(() => grid.arrange(!grid.snapshot().arranging))
      place()
    },
    takesFocus,
    windows: {
      ...drawn,
      placeholders: () => {
        focus.placing()
        return drawn.placeholders()
      },
      namesAll: true,
      strip: id => (id === 'tabs-main' ? root.querySelector<HTMLElement>('.grid-tabs') : null),
      moving: () => grid.snapshot().moving,
      waitingSeen: () => waitingIn(grid.snapshot()),
      placed: () => {
        outside.keep()
        // The plain layout has no map and no queue
        outside.lights.hidden = !root.isConnected
        if (outside.lights.hidden) uncover(grid)
        focus.placed()
      },
    },
    layout: ({ draw, showNote }) => {
      let loaded = false
      // The port draws a layout only while it holds its skeleton, which for the grid is one box that says it draws
      const drawing = () => {
        if (loaded) draw({ kind: 'box', id: 'grid' })
      }
      const act = (instance: string, does: (view: string) => void) => {
        const view = viewOf(instance)
        if (view === null || !loaded) return
        grid.sync(placedViews(views()), notes(), { width: stage.clientWidth, height: stage.clientHeight })
        does(view)
        drawing()
        schedule()
      }
      return {
        loaded: saved => {
          grid.load(saved)
          loaded = true
          drawing()
        },
        state: drawing,
        // A plugin opening its own view brings nothing back that the person put away and takes no room from another: it
        // comes in as any view does, by itself
        open: (instance, asked) => {
          if (asked !== 'plugin') act(instance, view => grid.show(view))
        },
        close: instance => act(instance, view => grid.putAway(view)),
        event: (node, type) => {
          const note = /^t-(n[0-9]+)$/.exec(node)?.[1]
          if (type === 'click' && note !== undefined && notes().includes(note)) showNote(note)
        },
        // The note has a window of its own that no view takes, and drags and dividers aren't the port's
        noteOpened: () => {},
        viewInMain: () => null,
        drop: () => {},
        resized: () => {},
      }
    },
  }
}
