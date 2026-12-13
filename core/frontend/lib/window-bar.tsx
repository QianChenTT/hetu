import { useSyncExternalStore } from 'react'
import { coreTopic } from '../../api/actions.ts'

// A window's own Minimize, Maximize and Close, in its bar at the top in place of the system's title bar (D-904). They
// stand at the bar's right end in Windows' order, so the hand finds them where the system kept them. Each press asks the
// core for its window action, which acts on the calling window alone. Maximize reads Restore while the window is
// maximized, as core.window tells this window alone, since Win+Up, a snap or a double click on the bar change it with no
// press here. On macOS the system's own three stay at the left and these are not drawn

export const WINDOW_ACTIONS = { minimize: 'app.minimize', maximize: 'app.maximize', close: 'app.close' } as const

// The page's way to its core: a call with its args, and core.window heard with what it carries
export type WindowLink = {
  call: (action: string, args?: unknown) => unknown
  on: (topic: string, heard: (event: { maximized?: unknown }) => void) => void
}

// Where the system keeps a window's own buttons in its title bar, which hetu hides and leaves in place
export const systemButtons = (): boolean => typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent)

export class WindowShape {
  private maximized = false
  private readonly listeners = new Set<() => void>()
  private readonly link: WindowLink
  // Whether hetu draws the buttons, false where the system keeps its own
  readonly own: boolean

  constructor(link: WindowLink, own = !systemButtons()) {
    this.link = link
    this.own = own
    if (!own) return
    link.on(coreTopic.window, event => {
      if (typeof event.maximized === 'boolean') this.set(event.maximized)
    })
    void link.call('events.subscribe', { topics: [coreTopic.window] })
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): boolean => this.maximized

  press(act: keyof typeof WINDOW_ACTIONS): void {
    void this.link.call(WINDOW_ACTIONS[act])
  }

  private set(maximized: boolean): void {
    if (this.maximized === maximized) return
    this.maximized = maximized
    for (const listener of this.listeners) listener()
  }
}

// Maximize and Restore share one cell as wide as the longer word, so Close never moves when one becomes the other
export function WindowButtons({ shape, maximized }: { shape: WindowShape, maximized: boolean }) {
  return (
    <span className="window-controls" role="group" aria-label="Window">
      <button type="button" data-hetu="window-minimize" onClick={() => shape.press('minimize')}>Minimize</button>
      <button type="button" data-hetu="window-maximize" className="window-size" onClick={() => shape.press('maximize')}>{maximized ? 'Restore' : 'Maximize'}</button>
      <button type="button" data-hetu="window-close" onClick={() => shape.press('close')}>Close</button>
    </span>
  )
}

export function WindowControls({ shape }: { shape: WindowShape }) {
  const maximized = useSyncExternalStore(shape.subscribe, shape.snapshot, shape.snapshot)
  return shape.own ? <WindowButtons shape={shape} maximized={maximized} /> : null
}
