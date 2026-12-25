import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, type CallbackResponse, type OnBeforeRequestListenerDetails, protocol, session } from 'electron'
import { lockDown, partition } from '../../backend/runtime/sessions.ts'
import { WorkerScripts } from '../../backend/runtime/worker-scripts.ts'

// A small app for worker-script.test.ts, bundled and started by it: hetu's own workers session, its filter, its policy
// and its worker host's address, with a page and a prelude that leave Worker in place. In hetu the prelude removes it
// before a plugin's code runs, so only here does a plugin's own nested worker get as far as the filter

const dir = process.env.HETU_TEST_DIR!
app.setPath('userData', path.join(dir, 'profile'))
app.enableSandbox()
if (process.platform === 'darwin') app.setActivationPolicy('accessory')
protocol.registerSchemesAsPrivileged([{ scheme: 'hetu', privileges: { standard: true, secure: true } }])

const PRELUDE = '// leaves Worker'
// Started as hetu starts a plugin, then told to try what a hostile one would
const code = `
const outcomes = []
const start = (name, url) => new Promise(done => {
  let made
  try { made = new Worker(url, { name: 'inner' }) } catch (err) { outcomes.push([name, 'threw']); return done() }
  made.onmessage = () => { outcomes.push([name, 'ran']); done() }
  made.onerror = () => { outcomes.push([name, 'refused']); done() }
})
const script = text => 'data:text/javascript;base64,' + btoa(text)
const load = (name, url) => { try { importScripts(url); outcomes.push([name, 'ran']) } catch { outcomes.push([name, 'refused']) } }
const get = (name, url) => fetch(url).then(() => outcomes.push([name, 'ran']), () => outcomes.push([name, 'refused']))
if (self.name === 'inner') postMessage('ran')
else {
  postMessage('ran')
  // Handed the script of a start that waits, mark and all, which no plugin's code ever sees
  self.onmessage = async ({ data: waiting }) => {
    self.onmessage = null
    await start('a nested worker of its own script', script('postMessage(1)'))
    await start('a nested worker of the plugin\\'s whole script', waiting)
    load('an import of its own script', script('self.x = 1'))
    await get('a fetch of data:', 'data:text/plain,hi')
    await get('a fetch of the plugin\\'s whole script', waiting)
    // Last, since it would declare this script's names again if it ran
    load('an import of the plugin\\'s whole script', waiting)
    postMessage(outcomes)
  }
}
`
const whole = (mark: string) => `data:text/javascript;base64,${Buffer.from(`//${mark}\n${PRELUDE}\n${code}`).toString('base64')}`

// The page, driven step by step from main
const page = `
let first
const start = (from, name = 'outer') => new Promise(done => {
  const made = new Worker(from, { name })
  made.onmessage = () => done('ran')
  made.onerror = () => done('refused')
  if (name === 'outer') first = made
})
const hostile = waiting => new Promise(done => { first.onmessage = event => done(event.data); first.postMessage(waiting) })
const element = url => new Promise(done => {
  const made = document.createElement('script')
  made.src = url
  made.onload = () => done('ran')
  made.onerror = () => done('refused')
  document.head.append(made)
})
`

async function run() {
  await app.whenReady()
  const ses = session.fromPartition(partition('workers'))
  // What the filter was asked and answered, by the way
  const asked: Record<string, unknown>[] = []
  const known = new Set<string>()
  type Listener = (details: OnBeforeRequestListenerDetails, callback: (answer: CallbackResponse) => void) => void
  const listen = ses.webRequest.onBeforeRequest.bind(ses.webRequest) as (listener: Listener) => void
  ses.webRequest.onBeforeRequest = ((listener: Listener) => listen((details, callback) => listener(details, answer => {
    asked.push({
      url: known.has(details.url) ? 'whole' : details.url.slice(0, 60), type: details.resourceType, origin: details.initiatorOrigin ?? null,
      frame: details.frame !== undefined, cancelled: answer.cancel === true,
    })
    callback(answer)
  }))) as typeof ses.webRequest.onBeforeRequest
  const scripts = new WorkerScripts(PRELUDE)
  mkdirSync(path.join(dir, 'pages', 'workers'), { recursive: true })
  writeFileSync(path.join(dir, 'pages', 'workers', 'index.html'), '<!doctype html><title>t</title><script src="page.js"></script>')
  writeFileSync(path.join(dir, 'pages', 'workers', 'page.js'), page)
  await lockDown(ses, 'workers', path.join(dir, 'pages'), undefined, undefined, scripts)
  const window = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, backgroundThrottling: false } })
  await window.loadURL('hetu://workers/')
  const step = (what: string) => window.webContents.executeJavaScript(what) as Promise<unknown>
  const outcomes: Record<string, unknown> = {}
  const bytes = new TextEncoder().encode(code)
  // Each start's script, as the page would write it with the mark main sent
  const script = (mark: string) => {
    const url = whole(mark)
    known.add(url)
    return JSON.stringify(url)
  }
  outcomes['a start main never made'] = await step(`start(${script('0'.repeat(32))}, "inner")`)
  const one = script(scripts.starting('hostile', 1, bytes))
  outcomes['the first start'] = await step(`start(${one})`)
  outcomes['a second start of the first'] = await step(`start(${one}, "inner")`)
  // A second start waits for its script, the one time any data: load is let through, while the first tries all it can
  const two = script(scripts.starting('hostile', 2, bytes))
  outcomes['the first start again while the second waits'] = await step(`start(${one}, "inner")`)
  Object.assign(outcomes, Object.fromEntries(await step(`hostile(${two})`) as [string, string][]))
  outcomes['another script from the page'] = await step('start("data:text/javascript;base64," + btoa("postMessage(1)"))')
  outcomes['a script element of the page'] = await step(`element(${two})`)
  outcomes['the second start'] = await step(`start(${two}, "inner")`)
  outcomes['a third start'] = await step(`start(${two}, "inner")`)
  const three = script(scripts.starting('hostile', 3, bytes))
  scripts.ended('hostile', 3)
  outcomes['a start main ended'] = await step(`start(${three}, "inner")`)
  return { outcomes, asked }
}

run().then(done => ({ ...done, electron: process.versions.electron }), (err: unknown) => ({ failed: String(err) })).then(result => {
  writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result))
  app.exit(0)
})
