// The trusted window: what waits above the picked tab, the tabs beside it and what the page does once they are drawn
import { Component, type CSSProperties, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Armed, Arming } from './arming.ts'
import { EnterOnRelease } from './enter-on-release.ts'
import { type Held, HELD_EVENTS } from './held.ts'
import { Failed, Waiting } from './requests.tsx'
import { AppActions, DrawingContext, type Kept, Panel, TabList, useKept } from './tabs.tsx'
import { newlySaid, requestKey, type Shown, type TrustedPage } from './view.ts'

type WindowProps = { page: TrustedPage, arming: Arming, held: Held }

const CONTROLS = 'button, input, select, summary, label, [tabindex]'

// A control that had focus and went leaves focus on the one that took its place, else on the next heading, as after a
// Confirm, else on what is still there, never on the body. A press on empty space gives it up
function useKeptFocus(): void {
  const last = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const note = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) last.current = event.target
    }
    const left = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(CONTROLS) === null) last.current = null
    }
    document.addEventListener('focusin', note)
    document.addEventListener('pointerdown', left)
    return () => {
      document.removeEventListener('focusin', note)
      document.removeEventListener('pointerdown', left)
    }
  }, [])
  useLayoutEffect(() => {
    const gone = last.current
    if (gone === null || gone.isConnected || document.activeElement !== document.body) return
    const key = gone.dataset.key
    const next = [...document.querySelectorAll<HTMLElement>('[data-key]')].find(each => each.dataset.key === key)
      ?? document.querySelector<HTMLElement>('.waiting h1, .waiting .stopped') ?? document.getElementById('panel')
    next?.focus({ preventScroll: true })
  })
}

type BodyProps = { shown: Shown | null, armed: Armed, page: TrustedPage, kept: Kept, said: string }

// Restart and Quit come after the content and are placed under the tabs
export function WindowBody({ shown, armed, page, kept, said }: BodyProps) {
  const screen = shown === null || shown.screen.stopped !== null ? null : shown.screen
  return (
    <DrawingContext value={{ page, grey: armed.focus, kept }}>
      <main id="root" className={screen === null ? 'stopped-mode' : 'tabbed'} style={screen === null ? undefined : { '--tabs': screen.tabs.length } as CSSProperties}>
        {screen !== null && <TabList shown={screen} />}
        <div className="content">
          <div className="waiting">{shown !== null && <Waiting shown={shown} armed={armed} page={page} />}</div>
          {screen !== null && <Panel shown={screen} />}
        </div>
        {screen !== null && <AppActions />}
      </main>
      <p id="status" className="status" role="status">{said}</p>
    </DrawingContext>
  )
}

function Drawn({ page, arming, held }: WindowProps) {
  const shown = useSyncExternalStore(page.subscribe, page.snapshot)
  const armed = useSyncExternalStore(arming.subscribe, arming.snapshot)
  const kept = useKept()
  const [said, say] = useState('')
  const before = useRef<Shown | null>(null)
  useKeptFocus()
  useLayoutEffect(() => {
    const next = newlySaid(shown, before.current)
    before.current = shown
    if (next !== null) say(next)
  }, [shown])
  // The human's own ask, so the window goes to what it raised, once. A scroll brings another control under the pointer
  const asked = shown?.asked ?? null
  useLayoutEffect(() => {
    if (asked === null) return
    const was = window.scrollY
    document.querySelector('.waiting .request:not(.installing) h1')?.scrollIntoView({ block: 'nearest' })
    if (window.scrollY !== was) held.scrolled(performance.now())
  }, [asked, held])
  // Last, so a slow draw takes nothing from the delay of something new
  const screen = shown?.screen ?? null
  const request = screen === null || screen.request === null ? null : requestKey(screen.request)
  const staged = screen?.installing?.step === 'found' ? screen.installing.staged : null
  useLayoutEffect(() => {
    arming.place('request', request)
    arming.place('staging', staged)
  }, [arming, request, staged])
  return <WindowBody shown={shown} armed={armed} page={page} kept={kept} said={said} />
}

function FailedWindow({ page, arming }: WindowProps) {
  const grey = useSyncExternalStore(arming.subscribe, arming.snapshot).focus
  return <main id="root" className="stopped-mode"><Failed page={page} grey={grey} /></main>
}

// A draw that throws, the tabs' included, leaves the way out and no Confirm, never a blank window
export class Failsafe extends Component<WindowProps, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  override render() {
    return this.state.failed ? <FailedWindow {...this.props} /> : <Drawn {...this.props} />
  }
}

// The window's own listeners, there before it is first drawn: its input delay, what holds a greyed control back and Enter
// acting on its release on every button and fold, like Space, since main counts a press at its release
export function listenToInput(arming: Arming, held: Held): void {
  const enter = new EnterOnRelease<HTMLElement>()
  const buttonOf = ({ target }: Event) => (target instanceof HTMLElement && target.matches('button, summary') ? target : null)
  const hold = (event: Event) => {
    const grey = event.target instanceof Element && event.target.closest('[aria-disabled="true"], :disabled') !== null
    const typing = event.target instanceof HTMLInputElement && event.target.type !== 'checkbox'
    if (!held.holds(event, grey, typing)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of HELD_EVENTS) window.addEventListener(type, hold, { capture: true })
  window.addEventListener('focus', () => arming.focused())
  window.addEventListener('blur', () => enter.blurred())
  window.addEventListener('keydown', event => {
    if (enter.down(event.key, event.repeat, buttonOf(event))) event.preventDefault()
  })
  window.addEventListener('keyup', event => enter.up(event.key, buttonOf(event))?.click())
}

// A screen that could not be built leaves the same as a draw that threw
export function TrustedWindow(props: WindowProps) {
  const { page } = props
  const broken = useSyncExternalStore(page.broken.subscribe, page.broken.snapshot)
  return broken ? <FailedWindow {...props} /> : <Failsafe {...props} />
}
