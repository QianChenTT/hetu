import { createRoot } from 'react-dom/client'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import { Arming } from './arming.ts'
import { Held } from './held.ts'
import { listenToInput, TrustedWindow } from './window.tsx'
import { type Bridge, TrustedPage } from './view.ts'

// The preload's bridge, there only in the window's top frame
const bridge = (window as unknown as { hetu?: Bridge }).hetu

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
  createRoot(body).render(<TrustedWindow page={page} arming={arming} held={held} />)
  page.start()
}
