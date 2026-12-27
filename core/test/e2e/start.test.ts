import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import type { LimitName } from '../../api/limits.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { isAnyDraft, isKeptDraft } from '../draft-files.ts'
import { cleanup, drivenApp, editorPage, exited, launch, logged, openByHand, pageAt, records, setUp, slowWrites, temp, until, visibleWindows, writeOpener, addPlugin, builtWorker, dataWithNotes } from './helpers.ts'

afterEach(cleanup)

// The ready deadline this file gives its hung plugin, which runs it out in full, so the test isn't as long as the default's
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

type Limits = Partial<Record<LimitName, number>>

async function dataWith(plugins: Record<string, { code: string, granted?: Capability[], manifest?: object }>, all: Limits = {}): Promise<string> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches({ ...defaultSwitches(), limits: { all, plugins: {} } })
  for (const [id, plugin] of Object.entries(plugins)) {
    const granted = plugin.granted ?? []
    await addPlugin(dataDir, id, { capabilities: granted, ...plugin.manifest }, { 'worker.js': plugin.code }, { granted })
  }
  return dataDir
}

describe('the start', () => {
  it('shows the editor while a plugin that never says ready is still starting, and writes core.ready once it ran out its deadline (EP-46.1)', async () => {
    const dataDir = await dataWith({ hung: { code: NEVER_READY } }, { readyMs: READY_MS })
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
    const built = await builtWorker(lateView)
    const dataDir = await dataWith({
      late: { code: built, granted: [{ type: 'ui.view' }], manifest: { views: { board: { title: 'Board', kind: 'view' } } } },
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

describe('a start that fails once a quit started', () => {
  // A real box needs a person at the screen to close it, so the hook stands in for it and blocks main as it does
  it.skipIf(drivenApp !== undefined)('opens no error box, saves the note and ends by itself (EP-23.28)', async () => {
    const { dataDir, folder } = await dataWithNotes({ 'a.md': 'alpha' })
    await writeOpener(dataDir)
    const drafts = async () => (await readdir(path.join(dataDir, 'storage', 'window.editor')).catch(() => [])).filter(isAnyDraft)
    const type = async (editor: Page, text: string) => {
      await editor.locator('.editor:not([hidden]) .cm-content').click()
      await editor.keyboard.press('ControlOrMeta+End')
      await editor.keyboard.type(text)
      await until(async () => (await editor.locator('#title').innerText()) === 'a.md (unsaved)', 'the title to say unsaved')
    }

    // A run ended with a draft kept has the next one open its note with no plugin up yet
    const before = await launch(dataDir)
    const first = await editorPage(before)
    await openByHand(first, 'a.md')
    await type(first, ' first')
    await until(async () => (await drafts()).some(isKeptDraft), 'the draft to be kept')
    const ended = exited(before)
    process.kill(await before.evaluate(() => process.pid), 'SIGKILL')
    await ended

    await mkdir(path.join(dataDir, 'plugins', 'fails-late'))
    const app = await launch(dataDir, {}, ['-r', path.join(import.meta.dirname, 'late-failure.cjs')])
    let stderr = ''
    app.process().stderr!.on('data', chunk => { stderr += String(chunk) })
    const editor = await editorPage(app)
    await until(async () => (await editor.locator('#title').innerText()).startsWith('a.md'), 'a.md to open')
    await editor.getByRole('button', { name: 'Restore' }).click()
    await type(editor, ' last')
    await until(() => app.evaluate(() => (globalThis as { scanHeld?: boolean }).scanHeld === true), 'the scan to be held')
    await slowWrites(app, folder, 1_500)
    // Its close and not its exit, so all of stderr is read
    const done = new Promise<number | null>(resolve => app.process().once('close', code => resolve(code)))
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    const code = await done

    // The failure landed, or the rest would say nothing
    expect(stderr).toContain('hetu could not start: the scan failed late')
    expect(stderr).not.toContain('error box:')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('alpha first last')
    expect(await drafts()).toEqual([])
    expect(code).toBe(1)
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
