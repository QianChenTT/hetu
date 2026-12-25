import { describe, expect, it } from 'vitest'
import type { Session } from 'electron'
import { lockDown, type Role, ROLES } from '../backend/runtime/sessions.ts'
import { type ScriptRequest, WorkerScripts } from '../backend/runtime/worker-scripts.ts'
import { type PortLike, WorkerHost } from '../frontend/workers/host.ts'

// The request filter's one exception, asked the way Electron 45.8.2 asks it: with what it tells of each load of a data:
// worker and its page, as e2e/worker-script.test.ts sees them made for real

const prelude = 'delete this.Worker'
const code = new TextEncoder().encode('run("héllo")')
const other = new TextEncoder().encode('run("bye")')

const url = (text: string | Uint8Array) => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const whole = (mark: string, bytes: Uint8Array = code, first = prelude) => url(Buffer.concat([Buffer.from(`//${mark}\n${first}\n`), bytes]))

// A load as the worker host page makes it for a worker
const asks = (url: string, over: Partial<ScriptRequest> = {}): ScriptRequest =>
  ({ url, method: 'GET', resourceType: 'script', initiatorOrigin: 'hetu://workers', ...over })

type Listener = (details: ScriptRequest, callback: (answer: { cancel: boolean }) => void) => void

// Whether the filter of a role's session cancels a request
async function filter(role: Role | null, scripts?: WorkerScripts): Promise<(request: ScriptRequest) => boolean> {
  let listener: Listener | null = null
  const nothing = () => {}
  const ses = {
    setProxy: async () => {}, setPermissionRequestHandler: nothing, setPermissionCheckHandler: nothing, setDevicePermissionHandler: nothing,
    setSpellCheckerEnabled: nothing, on: nothing, protocol: { handle: nothing }, webRequest: { onBeforeRequest: (given: Listener) => { listener = given } },
  }
  await lockDown(ses as unknown as Session, role, 'pages', undefined, undefined, scripts)
  return request => {
    let cancelled: boolean | null = null
    listener!(request, answer => { cancelled = answer.cancel })
    return cancelled!
  }
}

type Start = [id: string, incarnation: number, code: Uint8Array]

async function started(...starts: Start[]) {
  const scripts = new WorkerScripts(prelude)
  const marks = (starts.length > 0 ? starts : [['search', 1, code] as Start]).map(start => scripts.starting(...start))
  return { scripts, mark: marks[0]!, marks, cancels: await filter('workers', scripts) }
}

describe('the script of a started worker', () => {
  it('is let through the workers session, as the worker host page itself writes it', async () => {
    const { mark, cancels } = await started()
    const asked: string[] = []
    const port = { postMessage() {}, close() {}, onmessage: null, onmessageerror: null, onclose: null } as PortLike
    const page = new WorkerHost({
      prelude, report() {}, channel: () => ({ port1: { ...port }, port2: { ...port } }),
      spawn: made => { asked.push(made); return { postMessage() {}, terminate() {}, addEventListener() {} } },
    })
    const limits = { messagesPerSecond: 1, floodFactor: 1, floodMs: 1, bytesPerSecond: 1, resultBytes: 1 }
    page.start({ id: 'search', incarnation: 1, code, mark, limits }, port)
    expect(asked).toEqual([whole(mark)])
    expect(cancels(asks(asked[0]!))).toBe(false)
  })

  it('is let through once for each start, so the same text asked for again is cancelled, also once main starts it again', async () => {
    const { scripts, mark, cancels } = await started()
    expect(cancels(asks(whole(mark)))).toBe(false)
    expect(cancels(asks(whole(mark)))).toBe(true)
    const next = scripts.starting('search', 2, code)
    expect(cancels(asks(whole(mark)))).toBe(true)
    expect(cancels(asks(whole(next)))).toBe(false)
    expect(cancels(asks(whole(next)))).toBe(true)
  })

  it('is let through once for each of two plugins with the same bytes', async () => {
    const { marks: [one, two], cancels } = await started(['one', 1, code], ['two', 1, code])
    expect([two!, one!, one!, two!].map(mark => cancels(asks(whole(mark))))).toEqual([false, false, true, true])
  })

  it('is left to its own page while another plugin\'s page asks for it all the time, knowing its bytes and its own mark', async () => {
    const { scripts, mark, cancels } = await started(['taken', 1, other])
    expect(cancels(asks(whole(mark, other)))).toBe(false)
    const guesses = [url(Buffer.concat([Buffer.from(`${prelude}\n`), code])), whole(mark), whole(''), whole('0'.repeat(32))]
    const all = () => guesses.map(guess => cancels(asks(guess)))
    expect(all()).toEqual([true, true, true, true])
    const its = scripts.starting('other', 1, code)
    expect(all()).toEqual([true, true, true, true])
    expect(cancels(asks(whole(its)))).toBe(false)
  })

  it('has a mark of 16 random bytes, new for each start', () => {
    // Each from a new run of hetu for the same start, so a mark made from the plugin, the start or a count shows
    const marks = Array.from({ length: 100 }, () => new WorkerScripts(prelude).starting('search', 1, code))
    for (const mark of marks) expect(mark).toMatch(/^[0-9a-f]{32}$/)
    expect(new Set(marks).size).toBe(100)
    for (let at = 0; at < 32; at++) expect(new Set(marks.map(mark => mark[at])).size, `digit ${at}`).toBeGreaterThan(1)
  })

  it('is cancelled once its worker ended, with another plugin\'s still let through', async () => {
    const { scripts, marks: [one, two], cancels } = await started(['one', 1, code], ['two', 1, other])
    scripts.ended('one', 1)
    expect(cancels(asks(whole(one!)))).toBe(true)
    expect(cancels(asks(whole(two!, other)))).toBe(false)
  })

  it('is cancelled in every other session, which main hands no scripts, and in the workers session with none started', async () => {
    const { scripts, mark } = await started()
    const own = asks(whole(mark))
    for (const role of [null, ...Object.keys(ROLES).filter(name => name !== 'workers')] as (Role | null)[]) {
      expect((await filter(role, scripts))(own), String(role)).toBe(true)
      expect((await filter(role))(own), String(role)).toBe(true)
    }
    expect((await filter('workers'))(own)).toBe(true)
    expect((await filter('workers', new WorkerScripts(prelude)))(own)).toBe(true)
  })
})

describe('any other data: load in the workers session', () => {
  // Each asked while a start waits for its script, the only time the filter lets any data: load through, and with the
  // start's own mark, which only its own page is told
  it.each<[string, (mark: string) => ScriptRequest]>([
    ['a script of a plugin\'s own', () => asks(url('postMessage(1)'))],
    ['the plugin\'s bytes without the prelude', mark => asks(url(Buffer.concat([Buffer.from(`//${mark}\n`), code])))],
    ['the plugin\'s bytes behind another prelude', mark => asks(whole(mark, code, ''))],
    ['the script without its mark', () => asks(url(Buffer.concat([Buffer.from(`${prelude}\n`), code])))],
    ['other bytes behind the start\'s mark', mark => asks(whole(mark, other))],
    ['the script with one byte more', mark => asks(whole(mark, Buffer.concat([code, Buffer.from(' ')])))],
    ['the script with a fragment', mark => asks(`${whole(mark)}#1`)],
    ['the script as text and not base64', mark => asks(`data:text/javascript,${encodeURIComponent(`//${mark}\n${prelude}\nrun("héllo")`)}`)],
    ['the script under another type', mark => asks(whole(mark).replace('text/javascript', 'text/html'))],
    ['a nested worker of the same text, from a worker\'s opaque origin', mark => asks(whole(mark), { initiatorOrigin: 'null' })],
    ['the same text from another of hetu\'s hosts', mark => asks(whole(mark), { initiatorOrigin: 'hetu://editor' })],
    ['the same text with no origin named', mark => asks(whole(mark), { initiatorOrigin: undefined })],
    ['a fetch of the same text', mark => asks(whole(mark), { resourceType: 'xhr' })],
    ['a load of the same text of no named type', mark => asks(whole(mark), { resourceType: 'other' })],
    ['the same text by another method', mark => asks(whole(mark), { method: 'POST' })],
    ['a script element of the page with the same text', mark => asks(whole(mark), { frame: {} as ScriptRequest['frame'], webContentsId: 1 })],
    ['a script element whose frame is gone', mark => asks(whole(mark), { frame: null })],
    ['a script element told by its web contents alone', mark => asks(whole(mark), { webContentsId: 1 })],
  ])('cancels %s and leaves the start\'s own', async (_name, request) => {
    const { mark, cancels } = await started()
    expect(cancels(request(mark))).toBe(true)
    expect(cancels(asks(whole(mark)))).toBe(false)
  })
})

describe('main without the prelude', () => {
  it('lets no worker\'s script through', async () => {
    const scripts = new WorkerScripts('')
    const mark = scripts.starting('search', 1, code)
    expect((await filter('workers', scripts))(asks(whole(mark)))).toBe(true)
  })
})
