// The editor window's real page with the fake core under it, then what the bench does as a person would once the page is
// up: the notes opened, the tab picked, the steps of the state. esbuild's reload event redraws it
import './bridge.ts'
import { bridge, state } from './bridge.ts'
import { startBenchGrid } from './grid.ts'
import { openNotes, startPlugins } from './plugins.ts'
import { drive } from './drive.ts'

// The stylesheet the grid adds, which the app's page doesn't link
if (state.grid === true) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'grid.css' }))

const page = import('../../core/frontend/editor/page.ts').then(({ start }) => {
  if (state.grid === true) start(bridge, startBenchGrid)
})

// The plugins start while the notes open and the steps run, and the bench is done when both are
const steps = page.then(() => openNotes(state.open)).then(() => drive(state.steps ?? []))
// Both are waited for whichever fails, so the marker is not set while steps still run. The first failure is kept
void Promise.allSettled([page.then(startPlugins), steps]).then(results => {
  const failed = results.find((each): each is PromiseRejectedResult => each.status === 'rejected')
  if (failed !== undefined) Object.assign(window, { benchError: failed.reason instanceof Error ? failed.reason.message : String(failed.reason) })
}).finally(() => {
  // The end of the state's start, failed or not, for a run that drives the bench (the look suite) to wait on: the plugins
  // started and drawn their first and the state's steps done. Properties of window, nothing the page draws or reads
  Object.assign(window, { benchDone: true })
})

// A stylesheet changed swaps in place, anything else reloads
new EventSource('/esbuild').addEventListener('change', event => {
  const { added, removed, updated } = JSON.parse((event as MessageEvent).data) as { added: string[], removed: string[], updated: string[] }
  if (added.length === 0 && removed.length === 0 && updated.length > 0 && updated.every(file => file.endsWith('.css'))) {
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')) {
      const url = new URL(link.href)
      if (updated.includes(url.pathname)) {
        url.search = String(Date.now())
        link.href = url.href
      }
    }
    return
  }
  location.reload()
})

// Opened on its own, it links back to the frame that resizes
if (window.top === window) {
  const back = document.createElement('a')
  back.href = `/?state=${encodeURIComponent(new URLSearchParams(location.search).get('state') ?? 'fresh')}`
  back.textContent = 'bench frame with sizes'
  Object.assign(back.style, { position: 'fixed', right: '4px', bottom: '4px', zIndex: '3', font: '12px system-ui', background: '#ff0', padding: '2px 4px' })
  document.body.append(back)
}
