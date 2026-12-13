import { useSyncExternalStore } from 'react'
import { coreTopic } from '../../api/actions.ts'

// A window's own Minimize, Maximize and Close, in its bar at the top in place of the system's title bar (D-904). They
// stand at the bar's right end in Windows' order, so the hand finds them where the system kept them. Each press asks the
// core for its window action, which acts on the calling window alone. Maximize reads Restore while the window is
// maximized, as core.window tells this window alone, since Win+Up, a snap or a double click on the bar change it with no
// press here. On macOS the system's own three stay at the left and these are not drawn

export const WINDOW_ACTIONS = { minimize: 'app.minimize', maximize: 'app.maximize', close: 'app.close' } as const

// The page's way to its core: a call with its args, and core.window heard with what it carries. A word with no
// maximized is the bus saying it dropped core.window's events
export type BarLink = {
  call: (action: string, args?: unknown) => unknown
  on: (topic: string, heard: (event: { maximized?: unknown }) => void) => void
}

// Where the system keeps a window's own buttons in its title bar, which hetu hides and leaves in place
export const systemDrawsButtons = (): boolean => typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent)

export class WindowState {
  private maximized = false
  private readonly listeners = new Set<() => void>()
  private readonly link: BarLink
  // Whether hetu draws the buttons, false where the system keeps its own
  readonly drawn: boolean

  constructor(link: BarLink, drawn = !systemDrawsButtons()) {
    this.link = link
    this.drawn = drawn
    if (!drawn) return
    // A drop lost what main said, so the page subscribes again and main's last word comes back at once
    link.on(coreTopic.window, event => {
      if (typeof event.maximized === 'boolean') this.set(event.maximized)
      else this.listen()
    })
    this.listen()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): boolean => this.maximized

  press(act: keyof typeof WINDOW_ACTIONS): void {
    void this.link.call(WINDOW_ACTIONS[act])
  }

  private listen(): void {
    void this.link.call('events.subscribe', { topics: [coreTopic.window] })
  }

  private set(maximized: boolean): void {
    if (this.maximized === maximized) return
    this.maximized = maximized
    for (const listener of this.listeners) listener()
  }
}

// Maximize and Restore share one cell as wide as the longer word, so Close never moves when one becomes the other
export function WindowButtons({ state, maximized }: { state: WindowState, maximized: boolean }) {
  return (
    <span className="window-controls" role="group" aria-label="Window">
      <button type="button" data-hetu="window-minimize" onClick={() => state.press('minimize')}>Minimize</button>
      <button type="button" data-hetu="window-maximize" className="window-size" onClick={() => state.press('maximize')}>{maximized ? 'Restore' : 'Maximize'}</button>
      <button type="button" data-hetu="window-close" onClick={() => state.press('close')}>Close</button>
    </span>
  )
}

export function WindowControls({ state }: { state: WindowState }) {
  const maximized = useSyncExternalStore(state.subscribe, state.snapshot, state.snapshot)
  return state.drawn ? <WindowButtons state={state} maximized={maximized} /> : null
}
