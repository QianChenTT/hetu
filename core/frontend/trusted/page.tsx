import { createRoot } from 'react-dom/client'
import { INPUT_DELAY_MS } from '../../api/trusted.ts'
import { Arming } from './arming.ts'
import { type Hosts, TrustedWindow } from './window.tsx'
import { type Bridge, TrustedPage } from './view.ts'

// The preload's bridge, there only in the window's top frame
const bridge = (window as unknown as { hetu?: Bridge }).hetu

function host(className: string): HTMLDivElement {
  const made = document.createElement('div')
  made.className = className
  return made
}

// The tabs on the left and on the right what waits for a Confirm above the picked tab, so nothing waiting sits unseen
// on a tab not shown. The tabs' hosts are hidden until something is drawn in them
function hostsIn(root: HTMLElement): Hosts {
  const side = host('side-host')
  const waiting = host('waiting')
  const panel = host('panel')
  panel.id = 'panel'
  panel.setAttribute('role', 'tabpanel')
  panel.tabIndex = -1
  side.hidden = panel.hidden = true
  const content = host('content')
  content.append(waiting, panel)
  root.replaceChildren(side, content)
  return { root, side, waiting, panel }
}

function later(act: () => void, ms: number): () => void {
  const timer = setTimeout(act, ms)
  return () => clearTimeout(timer)
}

const root = document.getElementById('root')
if (bridge !== undefined && root !== null) {
  const arming = new Arming(() => performance.now(), INPUT_DELAY_MS, later)
  const page = new TrustedPage(bridge, () => arming.focusDelayRuns())
  const hosts = hostsIn(root)
  createRoot(hosts.waiting).render(<TrustedWindow page={page} arming={arming} hosts={hosts} />)
  page.start()
}
