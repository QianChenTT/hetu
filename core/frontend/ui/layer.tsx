import { PortalContext } from '@ariakit/react/portal'
import { createContext, type ReactNode, type RefObject, useContext, useLayoutEffect, useState } from 'react'
import { Layer, type OpenLayers } from './open-layers.ts'

// What each menu, dialog, popover and list joins the window's layers with

const Open = createContext<OpenLayers | null>(null)
const Parent = createContext<Layer | null>(null)

type LayersProps = {
  layers: OpenLayers
  // The element the layers are drawn in, after the children
  id: string
  // What else it holds, drawn once it is in the page
  within?: ReactNode
  children?: ReactNode
}

// The window's layers, given once around everything a React root draws. Ariakit draws each layer in an element of its
// own in the one here, which no draw that throws takes away, one drawn inside another in the other's
export function Layers({ layers, id, within, children }: LayersProps) {
  const [place, setPlace] = useState<HTMLElement | null>(null)
  return (
    <Open value={layers}>
      <PortalContext value={place}>
        {children}
        <div ref={setPlace} id={id}>{place !== null && within}</div>
      </PortalContext>
    </Open>
  )
}

// Around what a layer holds, so one drawn inside it counts as inside
export function Inside({ layer, children }: { layer: Layer, children: ReactNode }) {
  return <Parent value={layer}>{children}</Parent>
}

export type LayerRules = {
  // Left open by a press outside of it
  keepsOnOutsidePress?: boolean
  // The button that opens and closes it, where it isn't drawn with one. A press on it is inside
  button?: RefObject<HTMLElement | null>
  // Where focus goes once it closed, what opened it or the page's own place
  returnFocus?: 'opener' | 'page'
}

// A layer of the window's, open while open says so
export function useLayer(open: boolean, close: () => void, rules: LayerRules = {}): Layer {
  const layers = useContext(Open)
  if (layers === null) throw new Error('drawn outside the layers of the window')
  const parent = useContext(Parent)
  const [layer] = useState(() => new Layer())
  useLayoutEffect(() => {
    layer.parent = parent
    layer.close = close
    layer.keepsOnOutsidePress = rules.keepsOnOutsidePress === true
    layer.returnsToPage = rules.returnFocus === 'page'
    if (rules.button !== undefined) layer.setTrigger(rules.button.current)
  })
  useLayoutEffect(() => (open ? layers.opened(layer) : undefined), [open, layers, layer])
  return layer
}

// A layer only its own button opens
export function useOwnLayer() {
  const [open, setOpen] = useState(false)
  const layer = useLayer(open, () => setOpen(false))
  return { layer, open, setOpen }
}

// Tab leaves a list of choices from its button, where the key then moves focus on
export function leavingByTab(event: { key: string }, layer: Layer): void {
  if (event.key !== 'Tab') return
  layer.trigger?.focus()
  layer.close()
}
