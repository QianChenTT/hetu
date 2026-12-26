// The grid as the bench starts it. ?door= makes what it answers the layers a bad one of a kind until `benchDoor` is cleared on
// the window, which a test reads the plain layout by
import { startGrid, type StartGrid } from '../../core/frontend/editor/layout/grid-page/wire.tsx'
import type { Placeholder, WindowSource } from '../../core/frontend/editor/layout/window-source.ts'
import { params } from './bridge.ts'

const slot = (id: string, instance: string, element: HTMLElement): Placeholder => ({ node: { kind: 'slot', id, instance }, element })

type Answer = (good: Placeholder[], root: HTMLElement) => Placeholder[]

// By name from the address, so a Map, which holds no name it wasn't given
const answers = new Map<string, Answer>(Object.entries<Answer>({
  text: ([first, ...rest], root) => [{ ...first!, element: root.appendChild(document.createTextNode('')) as unknown as HTMLElement }, ...rest],
  twice: good => [...good, { ...good[0]!, element: good.at(-1)!.element }],
  ghost: (good, root) => [...good, slot('ghost', 'v999', root)],
  noteless: good => good.filter(({ node }) => node.kind !== 'editor'),
  nothing: () => [],
  throws: () => { throw new Error('the bench made the grid throw') },
}))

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
    placeholders: () => {
      const good = windows.placeholders()
      const bad = answers.get(held.benchDoor ?? '')
      return bad === undefined ? good : bad(good, windows.root)
    },
  }
}

export const startBenchGrid: StartGrid = parts => {
  const grid = startGrid(parts)
  return { ...grid, windows: answering(grid.windows) }
}
