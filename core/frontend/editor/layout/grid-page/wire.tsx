import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { viewSizeOf } from '../../../../api/manifest.ts'
import { onOwnMessage } from '../../../lib/own-messages.ts'
import type { ViewInstance } from '../../views.ts'
import { type Arrangement, sideOr } from '../grid/index.ts'
import type { Layout, LayoutOptions } from '../layout.ts'
import type { WindowSource } from '../window-source.ts'
import { GridPage } from './controller.ts'
import { WindowFocus } from './focus.ts'
import { GridView, placesIn } from './grid.tsx'
import type { ViewInfo } from './shapes.ts'

// The grid put in the page in the columns' place: the layout the ui port calls and the windows the layers read. The page takes
// it as a value its start is given, and hetu's own start gives none

// What the page hands the grid. The views and notes are read as they are now
export type GridParts = {
  stage: HTMLElement
  views(): readonly ViewInstance[]
  notes(): readonly string[]
  // The views the person keeps on screen
  kept(): readonly string[]
  save(arrangement: Arrangement): void
  // The layers laid out again, now or before the next frame
  place(): void
  schedule(): void
  // Focus on an element, or on the note with null, as the page's own move
  rest(to: HTMLElement | null): void
}

export type Grid = { layout(options: LayoutOptions): Layout, windows: WindowSource }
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
function drawnWindows(grid: GridPage, root: HTMLElement, { stage, views, notes, place, schedule }: GridParts): Pick<WindowSource, 'root' | 'placeholders'> {
  let failed: { err: unknown } | null = null
  const react = createRoot(root, {
    onUncaughtError: err => {
      failed = { err }
      schedule()
    },
  })
  const draw = () => react.render(<GridView grid={grid} place={place} schedule={schedule} />)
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
    if (data?.hetu === 'press' && down === true && typeof x === 'number' && typeof y === 'number') pressed(x, y)
    else if (data?.hetu === 'frame-key') grid.typed()
  })
  window.addEventListener('pagehide', () => grid.flush())
}

export const startGrid: StartGrid = parts => {
  const { stage, views, notes, kept, save, schedule, rest } = parts
  const root = document.createElement('div')
  root.className = 'grid-root'
  const grid = new GridPage({ save, kept, measure: wordWidth(root) })
  // The heads' words are measured in their face, so again once one arrives
  document.fonts.addEventListener('loadingdone', () => grid.redraw())
  const viewOf = (instance: string) => {
    const held = views().find(each => each.instance === instance)
    return held === undefined ? null : keyOf(held)
  }
  const drawn = drawnWindows(grid, root, parts)
  const focus = new WindowFocus({ grid, root, viewOf, rest })
  focus.watch(window)
  watchUse(grid, stage)
  return {
    windows: {
      ...drawn,
      namesAll: true,
      strip: id => (id === 'tabs-main' ? root.querySelector<HTMLElement>('.grid-tabs') : null),
      placed: () => focus.placed(),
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
