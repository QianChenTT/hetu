import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { cleanup, drivenApp, editorPage, launch, logged, pageAt, records, setUp, temp, until, visibleWindows } from './helpers.ts'

afterEach(cleanup)

// The ready deadline a plugin gets unless the human set another, which a plugin that never answers runs out in full
const READY_MS = 10_000
// How long after the launch the editor may show with a plugin still starting, well under READY_MS
const SHOWN_WITHIN_MS = READY_MS / 2
// How long the late plugin's start waits before it says ready, so the editor shows first
const LATE_MS = 4_000

// A worker that takes init and never answers, as a plugin stuck in its start
const NEVER_READY = `
self.onmessage = event => {
  self.onmessage = null
  event.ports[0].onmessage = () => {}
}
`

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')
// A plugin whose start waits LATE_MS before it says ready, then draws its view
const lateView = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  async start(ctx) {
    await new Promise(resolve => setTimeout(resolve, ${LATE_MS}))
    ctx.ui.on('view.opened', event => {
      void ctx.ui.views.draw(event.instance, { kind: 'text', id: 'late', text: 'Drawn late' }).catch(() => {})
    })
  },
})
`

async function dataWith(plugins: Record<string, { code: string, granted?: Capability[], manifest?: object }>): Promise<string> {
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  for (const [id, plugin] of Object.entries(plugins)) {
    const root = path.join(dataDir, 'plugins', id)
    const granted = plugin.granted ?? []
    await writeFolder(root, filesFor(workerManifest(id, { capabilities: granted, ...plugin.manifest }), { 'worker.js': plugin.code }))
    await writeApproved(store, id, root, { granted })
  }
  return dataDir
}

describe('the start', () => {
  it('shows the editor while a plugin that never says ready is still starting, and writes core.ready once it ran out its deadline (EP-46.1)', async () => {
    const dataDir = await dataWith({ hung: { code: NEVER_READY } })
    const from = Date.now()
    const app = await launch(dataDir)
    await editorPage(app)
    const shown = Date.now() - from
    expect(shown).toBeLessThan(SHOWN_WITHIN_MS)
    expect(await logged(dataDir, 'core.ready')).toBe(false)
    await until(() => logged(dataDir, 'core.ready'), READY_MS * 3)
    const order = (await records(dataDir)).map(record => (record.event === 'plugin.crashed' ? `${String(record.plugin)} ${String(record.reason)}` : record.event))
    expect(order.indexOf('hung start-timeout')).toBeGreaterThan(-1)
    expect(order.indexOf('hung start-timeout')).toBeLessThan(order.indexOf('core.ready'))
  })

  it('brings the editor a view of a plugin that says ready after the editor showed (EP-46.1)', async () => {
    const source = await temp()
    await writeFolder(source, { 'src/worker.ts': lateView })
    const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
    const dataDir = await dataWith({
      late: { code: built!.text, granted: [{ type: 'ui.view' }], manifest: { views: { board: { title: 'Board', kind: 'view' } } } },
    })
    const app = await launch(dataDir)
    const editor = await editorPage(app)
    expect(await logged(dataDir, 'plugin.started', { plugin: 'late' })).toBe(false)
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'late' }))
    await until(async () => (await editor.locator('#editors .hetu-surface', { hasText: 'Drawn late' }).count()) === 1)
  })

  // A second start before the core is up opens nothing, and the editor shows once the core is up as on any start
  it.skipIf(drivenApp !== undefined)('opens one editor when a second start came while hetu started, none of it the second start\'s (EP-13.7, EP-46.1)', async () => {
    // A plugin installed, so no startup flow opens the trusted window beside it
    const dataDir = await temp()
    await setUp(dataDir)
    // Playwright drops NODE_OPTIONS, so the hook goes in as Electron's own -r
    const app = await launch(dataDir, {}, ['-r', path.join(import.meta.dirname, 'second-start.cjs')])
    await until(() => logged(dataDir, 'core.ready'))
    await editorPage(app)
    // The second start came before any window opened, so before main's own open
    expect(await app.evaluate(() => (globalThis as { secondStart?: number }).secondStart)).toBe(0)
    expect(await app.evaluate(() => (globalThis as { afterSecond?: number }).afterSecond)).toBe(0)
    const editors = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.webContents.getURL() === 'hetu://editor/').length)
    expect(editors).toBe(1)
    expect(await visibleWindows(app)).toEqual(['hetu://editor/'])
  })
})

// What a window says of its own page's call, the bridge's reply
const asked = (page: Page, action: string) => page.evaluate(name => new Promise<{ ok?: boolean, refusal?: { code: string } }>(resolve => {
  const bridge = (window as unknown as { hetu: { send(message: unknown): void, listen(listener: (message: unknown) => void): void } }).hetu
  const id = 1_000_000
  bridge.listen(message => {
    const got = message as { kind?: string, id?: number, ok?: boolean, refusal?: { code: string } }
    if (got.kind === 'reply' && got.id === id) resolve(got)
  })
  bridge.send({ v: 1, kind: 'call', id, action: name, args: {} })
}), action)

describe('the drafts-kept answer', () => {
  it('is taken from the editor alone and refused from the trusted window, ending nothing outside a quit (EP-46.1)', async () => {
    // No plugin installed, so the trusted window opens over the editor on the startup flow
    const dataDir = await temp()
    const app = await launch(dataDir)
    const editor = await editorPage(app)
    const trusted = await pageAt(app, 'hetu://trusted/')
    expect((await asked(trusted, 'editor.draftsKept')).refusal?.code).toBe('not-granted')
    expect((await asked(editor, 'editor.draftsKept')).ok).toBe(true)
    expect(app.process().exitCode).toBe(null)
    expect((await visibleWindows(app)).sort()).toEqual(['hetu://editor/', 'hetu://trusted/'])
  })
})
