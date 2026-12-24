import { createRoot } from 'react-dom/client'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import { Arming } from './arming.ts'
import { Held } from './held.ts'
import { listenToInput, TrustedWindow } from './window.tsx'
import type { WindowBridge } from '../preload/window-bridge.ts'
import { TrustedPage } from './view.ts'
import { systemDrawsButtons, WindowControls, WindowState } from '../lib/window-bar.tsx'

// The preload's bridge, there only in the window's top frame
const bridge = (window as unknown as { hetu?: WindowBridge }).hetu

// The strip's height in --head, which places what sticks under it and scrolls focus clear of it. In a window too small
// for the strip to stand over a third of it, the strip goes with the page, so it never covers what it stands over
function holdStrip(strip: HTMLElement): void {
  const { style, classList } = document.documentElement
  const measure = () => {
    const loose = strip.offsetHeight * 3 > window.innerHeight
    classList.toggle('loose-strip', loose)
    style.setProperty('--head', loose ? '0px' : `${strip.offsetHeight}px`)
  }
  new ResizeObserver(measure).observe(strip)
  window.addEventListener('resize', measure)
}

function later(act: () => void, ms: number): () => void {
  const timer = setTimeout(act, ms)
  return () => clearTimeout(timer)
}

const body = document.getElementById('window')
if (bridge !== undefined && body !== null) {
  const arming = new Arming(() => performance.now(), { focusMs: INPUT_DELAY_MS, placedMs: FIRST_IN_LINE_MS }, later)
  const held = new Held()
  listenToInput(arming, held)
  const page = new TrustedPage(bridge, () => arming.focusDelayRuns())
  createRoot(body).render(<TrustedWindow page={page} arming={arming} />)
  // The window's own minimize, maximize and close, at the right end of the strip at its top. On macOS the system's own
  // sit over its left end
  if (systemDrawsButtons()) document.documentElement.classList.add('system-buttons')
  const bar = document.getElementById('window-bar')
  if (bar !== null) createRoot(bar).render(<WindowControls state={new WindowState(page.barLink)} />)
  const strip = document.querySelector('header.swap')
  if (strip instanceof HTMLElement) holdStrip(strip)
  page.start()
}
