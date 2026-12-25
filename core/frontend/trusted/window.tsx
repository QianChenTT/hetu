// The trusted window: what waits above the picked tab, the tabs beside it and what the page does once they are drawn
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Boundary } from '../lib/boundary.tsx'
import type { Armed, Arming } from './arming.ts'
import type { DrawnWords } from './drawn.ts'
import { DrawingContext, type Kept, type Placed, useKept } from './drawing.tsx'
import { EnterOnRelease } from './enter-on-release.ts'
import { type Held, HELD_EVENTS } from './held.ts'
import { Answer, boxKey, Failed, FirstRequest, holdingOf, Late, Waiting } from './requests.tsx'
import { rowKeyOf } from './rows.ts'
import { pointerAt, usePointerTracked } from './stay.ts'
import { AppActions, Panel, TabList } from './tabs.tsx'
import { confirmPlace, confirmRefusal, INSTALL_PLACE, newlySaid, placedKey, type Said, saidIn, type Shown, type TrustedPage } from './view.ts'

type WindowProps = { page: TrustedPage, arming: Arming, words: DrawnWords }

const CONTROLS = 'button, input, select, summary, label, [tabindex]'

// A control that had focus and went leaves focus on the one that took its place, else on its row in the list, else on the
// next heading, as after a Confirm, else on what is still there, never on the body. A press on empty space gives it up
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
    const named = (name: string | undefined) => [...document.querySelectorAll<HTMLElement>('[data-key]')].find(each => each.dataset.key === name)
    const next = named(key) ?? (key === undefined ? undefined : named(rowKeyOf(key)))
      ?? document.querySelector<HTMLElement>('.waiting h1, .waiting .stopped') ?? document.getElementById('panel')
    next?.focus({ preventScroll: true })
  })
}


// The Confirm and the answers that stand in the list
function placedIn(shown: Shown | null, armed: Armed, page: TrustedPage): { confirm: Placed | null, notes: Placed[] } {
  if (shown === null) return { confirm: null, notes: [] }
  const confirmAt = confirmPlace(shown)
  const said = saidIn(shown).filter(({ quiet }) => quiet !== true)
  // A refusal of the Confirm standing there is said inside it
  const inside = said.find(({ place, note }) => place === confirmAt && note !== null)
  const answer = (one: Said) => <Answer key={one.place} said={one} page={page} grey={armed.focus} />
  return {
    confirm: confirmAt === null ? null : { slot: confirmAt, node: <FirstRequest shown={shown} armed={armed} page={page} refusal={inside === undefined ? undefined : answer(inside)} /> },
    notes: said.filter(one => one !== inside).map(one => ({ slot: one.place, answering: one.note === null, node: answer(one) })),
  }
}

type BodyProps = { shown: Shown | null, armed: Armed, page: TrustedPage, kept: Kept, said: string }

// Restart and Quit come after the content and are placed under the tabs
export function WindowBody({ shown, armed, page, kept, said }: BodyProps) {
  const screen = shown === null || shown.screen.stopped !== null ? null : shown.screen
  const waits = shown !== null && shown.screen.unasked && !armed.main.input
  return (
    <DrawingContext value={{ page, grey: armed.focus, waits, holding: holdingOf(shown, armed), kept, ...placedIn(shown, armed, page) }}>
      <main id="root" className={screen === null ? 'stopped-mode' : 'tabbed'}>
        {screen !== null && <TabList shown={screen} />}
        <div className="content">
          {shown !== null && screen !== null && <Late shown={shown} />}
          <div className="waiting">{shown !== null && <Waiting shown={shown} armed={armed} page={page} />}</div>
          {screen !== null && <Panel shown={screen} />}
        </div>
        {screen !== null && <AppActions />}
      </main>
      <p id="status" className="status" role="status">{said}</p>
    </DrawingContext>
  )
}

function Drawn({ page, arming, words }: WindowProps) {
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
  // The human's own ask, so the window goes to what it raised, once. A scroll brings another control under the pointer.
  // In the list it scrolls no more than shows its end, so the pointer stays on it
  // Before the window goes anywhere on purpose below, so what that does stays
  const box = shown?.screen.installing ?? null
  const boxId = box === null ? null : boxKey(box)
  useAnchored(shown, pressedBack(shown))
  useLayoutEffect(() => {
    if (boxId === null) return
    document.querySelector('.installing h1')?.scrollIntoView({ block: 'start' })
  }, [boxId])
  const asked = shown?.asked ?? null
  const place = shown === null ? null : confirmPlace(shown)
  useLayoutEffect(() => {
    if (asked === null) return
    if (place === null) document.querySelector('.waiting .request:not(.installing) h1')?.scrollIntoView({ block: 'nearest' })
    else {
      const box = document.querySelector('.slot > .request')?.getBoundingClientRect()
      if (box !== undefined && box.bottom > window.innerHeight) window.scrollBy(0, Math.min(box.bottom - window.innerHeight, Math.max(0, box.top)))
      // Confirm and Cancel stand where they always do, so the scroll that shows them may not bring them under the pointer:
      // the page goes on until they are past it
      const bar = document.querySelector('.slot > .request .decide')?.getBoundingClientRect()
      const at = pointerAt()
      if (bar !== undefined && at !== null && at.y >= bar.top && at.y <= bar.bottom) window.scrollBy(0, bar.bottom - at.y + 4)
    }
  }, [asked, place])
  usePointerTracked()
  // Last, so a slow draw takes nothing from the delay of something new
  const screen = shown?.screen ?? null
  const request = shown === null ? null : placedKey(shown)
  const staged = screen?.installing?.step === 'found' ? screen.installing.staged : null
  useLayoutEffect(() => {
    arming.place('request', request)
    arming.place('staging', staged)
  }, [arming, request, staged])
  // The one place that says to main what is drawn, whichever part of the window holds a Confirm. Nothing before the first
  // list, and nothing more once a draw threw, which leaves no Confirm
  const { key: drawn, request: waiting } = shown === null ? { key: null, request: null } : drawnOf(shown)
  useLayoutEffect(() => {
    if (drawn !== null) words.place(drawn, waiting)
  }, [words, drawn, waiting])
  useLayoutEffect(() => () => words.stop(), [words])
  return <WindowBody shown={shown} armed={armed} page={page} kept={kept} said={said} />
}

function FailedWindow({ page, arming }: WindowProps) {
  const grey = useSyncExternalStore(arming.subscribe, arming.snapshot).focus
  return <main id="root" className="stopped-mode"><Failed page={page} grey={grey} /></main>
}

// A draw that throws, the tabs' included, leaves the way out and no Confirm, never a blank window
export class Failsafe extends Boundary<WindowProps> {
  protected override drawn() {
    return <Drawn {...this.props} />
  }

  protected override fallback() {
    return <FailedWindow {...this.props} />
  }
}

// What is drawn that a press may approve: the request with its place, what Install found and whether the stopped mode's
// choices stand there. Another key is another drawing to main, which counts from the word that it is painted. request is
// the one whose Confirm is in it, wherever that stands
export function drawnOf(shown: Shown): { key: string, request: string | null } {
  const { request, installing, stopped } = shown.screen
  const key = JSON.stringify([placedKey(shown), installing?.step === 'found' ? installing.staged : null, stopped !== null])
  return { key, request: request?.id ?? null }
}

// What the person's own press brought back, the plugins it found, a refusal in its box or the note beside the Install
// controls, is where they look, so the window goes to it and keeps nothing else still. A note beside Install that is drawn
// above the tabs, its tab left, came there on its own
export function pressedBack(shown: Shown | null): string {
  if (shown === null) return JSON.stringify(null)
  const { installing } = shown.screen
  const install = saidIn(shown).find(({ place }) => place === INSTALL_PLACE)?.note ?? null
  return JSON.stringify([installing === null ? null : boxKey(installing), confirmRefusal(shown), install])
}

// What is in view stays where it is when the core's list changes what stands above it, a request that arrived on its own
// included: the window scrolls by what came or went above the first row in view. A row the human pressed in grows below
// its head, which stays
function useAnchored(shown: Shown | null, still: string): void {
  const anchor = useRef<{ row: Element, top: number } | null>(null)
  const was = useRef(still)
  // Read before the draw. What the person's own press brought back keeps nothing still, so it is not kept off
  if (typeof document !== 'undefined') {
    const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0
    const row = [...document.querySelectorAll('.panel [data-row]')].find(each => each.getBoundingClientRect().bottom > top)
    anchor.current = row === undefined || still !== was.current ? null : { row, top: row.getBoundingClientRect().top }
  }
  useLayoutEffect(() => {
    was.current = still
  })
  useLayoutEffect(() => {
    const was = anchor.current
    if (was === null || !was.row.isConnected) return
    const by = was.row.getBoundingClientRect().top - was.top
    if (Math.abs(by) < 1) return
    // A page too short to scroll by it gets the room under its end, there until the window is scrolled back to its top
    const short = window.scrollY + by - (document.documentElement.offsetHeight - window.innerHeight)
    const body = document.getElementById('window')
    if (short > 0 && body !== null) body.style.paddingBottom = `${(parseFloat(body.style.paddingBottom) || 0) + short}px`
    window.scrollBy(0, by)
  }, [shown])
  useLayoutEffect(() => {
    const top = () => {
      const body = document.getElementById('window')
      if (window.scrollY === 0 && body !== null) body.style.paddingBottom = ''
    }
    window.addEventListener('scroll', top, { passive: true })
    return () => window.removeEventListener('scroll', top)
  }, [])
}

// The window's own listeners, there before it is first drawn: its input delay, what holds a greyed control back and Enter
// acting on its release on every button and fold, like Space, since main counts a press at its release
export function listenToInput(arming: Arming, held: Held, words: DrawnWords): void {
  const enter = new EnterOnRelease<HTMLElement>()
  const buttonOf = ({ target }: Event) => (target instanceof HTMLElement && target.matches('button, summary') ? target : null)
  const hold = (event: Event) => {
    const grey = event.target instanceof Element && event.target.closest('[aria-disabled="true"], :disabled') !== null
    const typing = event.target instanceof HTMLInputElement && event.target.type !== 'checkbox'
    if (!held.holds(event, grey, typing)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  // Before hold, which keeps a greyed control's press from every listener after it
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => words.pressed(document.hasFocus()), { capture: true })
  for (const type of HELD_EVENTS) window.addEventListener(type, hold, { capture: true })
  window.addEventListener('focus', () => {
    arming.focused()
    words.gainedFocus()
  })
  window.addEventListener('blur', () => {
    enter.blurred()
    words.lostFocus()
  })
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
