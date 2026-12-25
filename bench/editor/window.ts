// The window actions main takes, simulated in the page . The page's own minimize, maximize and close send app.minimize,
// app.maximize and app.close, and main acts on the caller's own window. Here a minimized or closed window is a cover over the
// page, and a maximized one fills the bench's index, which is the screen here. Main tells the window core.window with whether it
// is maximized after each change and when a page subscribes, sent here the same way
type Send = (topic: string, fields?: Record<string, unknown>) => void

let maximized = false
const COVER = 'bench-window-cover'

function cover(words: string, then: (() => void) | null): void {
  document.getElementById(COVER)?.remove()
  const box = document.createElement('div')
  box.id = COVER
  Object.assign(box.style, {
    position: 'fixed', inset: '0', zIndex: '100', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
    background: '#ddd', color: '#111', font: '14px system-ui, sans-serif', padding: '24px', cursor: then === null ? 'default' : 'pointer',
  })
  box.textContent = words
  if (then !== null) box.addEventListener('click', () => {
    box.remove()
    then()
  })
  document.body.append(box)
}

// The bench's index frames the window, so maximize asks it to fill its room and restore gives back the size picked there
const toIndex = (filled: boolean) => {
  if (window.parent !== window) window.parent.postMessage({ bench: 'maximized', filled }, location.origin)
}

// Answers a window action, or false for any other call
export function windowAction(action: string, send: Send): boolean {
  if (action === 'app.minimize') {
    cover('bench: app.minimize, the window went to the taskbar. Click to show it again', () => {})
    return true
  }
  if (action === 'app.maximize') {
    maximized = !maximized
    toIndex(maximized)
    send('core.window', { maximized })
    return true
  }
  if (action === 'app.close') {
    // The window closes as its OS button closed it: the last window a person sees closing quits hetu, and the page hears
    // core.quitting first, saves its notes and keeps their drafts
    send('core.quitting')
    setTimeout(() => cover('bench: app.close, the window closed and hetu quits with it. The page saved its notes first. reset starts the state again', null), 300)
    return true
  }
  return false
}

// Main keeps whether a window is maximized and tells a page that subscribes to core.window
export function tellWindow(topics: string[], send: Send): void {
  if (topics.includes('core.window')) send('core.window', { maximized })
}

// A state that starts maximized, as a window opened that way
export function startMaximized(): void {
  maximized = true
  toIndex(true)
}
