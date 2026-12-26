// The grid as the bench starts it. ?door= makes what it answers the layers a bad one of a kind until `benchDoor` is cleared on
// the window, which a test reads the plain layout by
import { startGrid, type StartGrid } from '../../core/frontend/editor/layout/grid-page/wire.tsx'
import type { Placeholder, WindowSource } from '../../core/frontend/editor/layout/window-source.ts'
import { params } from './bridge.ts'

const slot = (id: string, instance: string, element: HTMLElement): Placeholder => ({ node: { kind: 'slot', id, instance }, element })

// What the grid answers behind a door by this name, the good answer for any other. A switch, so nothing is called by a
// name from the address
function answered(door: string | null | undefined, good: Placeholder[], root: HTMLElement): Placeholder[] {
  const first = good[0]!
  switch (door) {
    case 'text': return [{ ...first, element: root.appendChild(document.createTextNode('')) as unknown as HTMLElement }, ...good.slice(1)]
    case 'twice': return [...good, { ...first, element: good.at(-1)!.element }]
    case 'ghost': return [...good, slot('ghost', 'v999', root)]
    case 'noteless': return good.filter(({ node }) => node.kind !== 'editor')
    case 'nothing': return []
    case 'throws': throw new Error('the bench made the grid throw')
    default: return good
  }
}

const held = window as unknown as { benchDoor?: string | null }
held.benchDoor = params.get('door')

function answering(windows: WindowSource): WindowSource {
  return {
    ...windows,
    // The page's own body, or a text node, in place of the grid's element
    get root() {
      if (held.benchDoor === 'body') return document.body
      return held.benchDoor === 'text-root' ? document.createTextNode('') as unknown as HTMLElement : windows.root
    },
    placeholders: () => answered(held.benchDoor, windows.placeholders(), windows.root),
  }
}

export const startBenchGrid: StartGrid = parts => {
  const grid = startGrid(parts)
  return { ...grid, windows: answering(grid.windows) }
}
