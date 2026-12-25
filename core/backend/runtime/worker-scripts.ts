import { hash, randomBytes } from 'node:crypto'
import type { OnBeforeRequestListenerDetails } from 'electron'

// The prelude the worker host page puts before every plugin's bytes, put into main.js by the build so main knows the
// whole script. With none main's text matches no page's, so no worker starts
declare const __HETU_PRELUDE__: string | undefined
export const PRELUDE: string = typeof __HETU_PRELUDE__ === 'string' ? __HETU_PRELUDE__ : ''

// How the page writes a worker's script (frontend/workers/host.ts)
const SCRIPT = 'data:text/javascript;base64,'
// The worker host page's own origin. A worker's is opaque, so nothing a plugin's code asks for carries it
const PAGE_ORIGIN = 'hetu://workers'

const key = (id: string, incarnation: number) => `${id}\u0000${incarnation}`

export type ScriptRequest = Pick<OnBeforeRequestListenerDetails, 'url' | 'method' | 'resourceType' | 'initiatorOrigin' | 'frame' | 'webContentsId'>

// The scripts of the workers main just had started. From Electron 45.4.1 the load of a worker's own data: script goes
// through the session's request filter, which refuses data: like everything else outside hetu's hosts. take is the
// filter's one exception: that load alone, known by its whole text and used up by it. Electron names no page and no
// process for it and every plugin's page has the same origin, so each start's script begins with a random mark only its
// own page is told: no other page can ask for it, whatever it knows of the plugin's bytes. A fetch or an import of data:
// is answered inside the renderer and never asked here: the page's policy refuses both
export class WorkerScripts {
  private readonly prelude: Buffer
  // A digest of each script not asked for yet, by the start it belongs to
  private readonly waiting = new Map<string, string>()

  constructor(prelude: string) {
    this.prelude = Buffer.from(`${prelude}\n`)
  }

  // Before main hands the page a start, so the page's request can't come first. Returns the start's mark, which the page
  // writes on the script's first line
  starting(id: string, incarnation: number, code: Uint8Array): string {
    const mark = randomBytes(16).toString('hex')
    const script = Buffer.concat([Buffer.from(`//${mark}\n`), this.prelude, code])
    this.waiting.set(key(id, incarnation), hash('sha256', `${SCRIPT}${script.toString('base64')}`))
    return mark
  }

  // The worker ended, so a script it never asked for is let through no more
  ended(id: string, incarnation: number): void {
    this.waiting.delete(key(id, incarnation))
  }

  // Whether this request is a started worker's own script, true once for each start
  take(request: ScriptRequest): boolean {
    if (this.waiting.size === 0 || !request.url.startsWith(SCRIPT)) return false
    if (request.resourceType !== 'script' || request.method !== 'GET' || request.initiatorOrigin !== PAGE_ORIGIN) return false
    // What a page loads itself comes with its frame, null once that is gone. A worker's own script comes with none
    if (request.frame !== undefined || request.webContentsId !== undefined) return false
    const asked = hash('sha256', request.url)
    for (const [start, digest] of this.waiting) if (digest === asked) return this.waiting.delete(start)
    return false
  }
}
