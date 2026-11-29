// The trusted window: what waits drawn by React, the tabs drawn around it into hosts of their own and what the page
// does once both are there
import { Component, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { Arming } from './arming.ts'
import { EnterOnRelease } from './enter-on-release.ts'
import { Held, HELD_EVENTS, type HeldEvent } from './held.ts'
import { Failed, Waiting } from './requests.tsx'
import { drawTabs, greyTabs, type TabHosts } from './tabs.ts'
import { newlySaid, requestKey, type Shown, type TrustedPage } from './view.ts'

// The page's own elements: root holds the tabs' hosts and waiting, which React draws in
export type Hosts = TabHosts & { root: HTMLElement, waiting: HTMLElement }
type WindowProps = { page: TrustedPage, arming: Arming, hosts: Hosts }

// A control that had focus and went, as a Confirm answered, leaves focus on the next heading, else on what is still
// there, never on the body
function useKeptFocus({ waiting, panel }: Hosts): void {
  const last = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const note = (event: FocusEvent) => {
      if (event.target instanceof Element) last.current = event.target
    }
    document.addEventListener('focusin', note)
    return () => document.removeEventListener('focusin', note)
  }, [])
  useLayoutEffect(() => {
    const gone = last.current !== null && !last.current.isConnected
    if (gone && document.activeElement === document.body) (waiting.querySelector<HTMLElement>('h1, .stopped') ?? panel).focus({ preventScroll: true })
    if (document.activeElement !== document.body) last.current = document.activeElement
  })
}

function Drawn({ page, arming, hosts }: WindowProps) {
  const shown = useSyncExternalStore(page.subscribe, page.snapshot)
  const armed = useSyncExternalStore(arming.subscribe, arming.snapshot)
  const screen = shown?.screen ?? null
  const before = useRef<Shown | null>(null)
  useLayoutEffect(() => () => {
    hosts.side.hidden = hosts.panel.hidden = true
  }, [hosts])
  useLayoutEffect(() => {
    if (screen === null) return
    hosts.root.className = screen.stopped === null ? 'tabbed' : 'stopped-mode'
    drawTabs(page, screen, hosts)
  }, [page, screen, hosts])
  useLayoutEffect(() => greyTabs(hosts, armed.focus), [screen, armed.focus, hosts])
  useKeptFocus(hosts)
  useLayoutEffect(() => {
    const said = newlySaid(shown, before.current)
    before.current = shown
    const status = document.getElementById('status')
    if (said !== null && status !== null) status.textContent = said
  }, [shown])
  // Last, so a slow draw takes nothing from the delay of something new
  const request = screen === null || screen.request === null ? null : requestKey(screen.request)
  const staged = screen?.installing?.step === 'found' ? screen.installing.staged : null
  useLayoutEffect(() => {
    arming.place('request', request)
    arming.place('staging', staged)
  }, [arming, request, staged])
  return shown === null ? null : <Waiting shown={shown} armed={armed} page={page} />
}

function FailedNow({ page, arming }: WindowProps) {
  return <Failed page={page} grey={useSyncExternalStore(arming.subscribe, arming.snapshot).focus} />
}

// A draw that throws, the tabs' included, leaves the way out and no Confirm, never a blank window
export class Failsafe extends Component<WindowProps, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  override render() {
    return this.state.failed ? <FailedNow {...this.props} /> : <Drawn {...this.props} />
  }
}

// The window's own listeners: its input delay, what holds a greyed control back and Enter acting on its release on
// every button, like Space, since main counts a press at its release
function listenToInput(arming: Arming): () => void {
  const enter = new EnterOnRelease<HTMLButtonElement>()
  const held = new Held()
  const listening = new AbortController()
  const { signal } = listening
  const buttonOf = (event: Event) => (event.target instanceof HTMLButtonElement ? event.target : null)
  const hold = (event: Event) => {
    const grey = event.target instanceof Element && event.target.closest('[aria-disabled="true"], :disabled') !== null
    if (!held.holds(event.type as HeldEvent, grey, (event as Partial<KeyboardEvent>).key)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of HELD_EVENTS) window.addEventListener(type, hold, { capture: true, signal })
  window.addEventListener('focus', () => arming.focused(), { signal })
  window.addEventListener('blur', () => enter.blurred(), { signal })
  window.addEventListener('keydown', event => {
    if (enter.down(event.key, event.repeat, buttonOf(event))) event.preventDefault()
  }, { signal })
  window.addEventListener('keyup', event => enter.up(event.key, buttonOf(event))?.click(), { signal })
  return () => listening.abort()
}

export function TrustedWindow(props: WindowProps) {
  const { arming } = props
  useLayoutEffect(() => listenToInput(arming), [arming])
  return <Failsafe {...props} />
}
