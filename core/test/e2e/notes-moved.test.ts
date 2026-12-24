import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { DRAFT_GRACE_CAP_MS, HIDE_WITHIN_MS } from '../../backend/runtime/quit.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { isAnyDraft, isKeptDraft } from '../draft-files.ts'
import { openTrusted } from '../drive.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, events, exited, launch, logged, openByHand, pageAt, slowWrites, temp, tick, until, visibleWindows, workersPage, writeOpener } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin whose worker hands its ctx to the test
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    ;(globalThis as Record<string, unknown>).ctx = ctx
  },
})
`

type Ctx = Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>
const drive = <T>(worker: Worker, work: (scope: { ctx: Ctx }) => Promise<T>) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>

// Before anything else runs in main: hetu takes no focus and no window takes a click from the person at the machine.
// Playwright's clicks reach the page without the OS
async function quiet(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app, BrowserWindow }) => {
    if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
    for (const window of BrowserWindow.getAllWindows()) window.setIgnoreMouseEvents(true)
    app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true))
  })
}

async function launched(dataDir: string) {
  const app = await launch(dataDir)
  await quiet(app)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  return { app, editor }
}

async function started(notes: Record<string, string>) {
  const folder = await temp()
  for (const [name, text] of Object.entries(notes)) await writeFile(path.join(folder, name), text)
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder })
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const granted: Capability[] = [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }, { type: 'ui.edit', paths: ['**'] }]
  const root = path.join(dataDir, 'plugins', 'mover')
  await writeFolder(root, filesFor(workerManifest('mover', { capabilities: granted }), { 'worker.js': built.text }))
  // Approved with each item's first use confirmed, so its writes ask nothing
  await writeApproved(store, 'mover', root, { granted, class: 4, confirmed: granted })
  await writeOpener(dataDir)
  const { app, editor } = await launched(dataDir)
  await until(() => logged(dataDir, 'plugin.started', { plugin: 'mover' }))
  const page = await workersPage(app, 'mover')
  await until(() => page.workers().length === 1)
  return { app, editor, folder, dataDir, worker: page.workers()[0] as Worker }
}

const shown = (editor: Awaited<ReturnType<typeof editorPage>>) => editor.locator('.editor:not([hidden]) .cm-content')
const title = (editor: Awaited<ReturnType<typeof editorPage>>) => editor.locator('#title').innerText()
const tabs = (editor: Awaited<ReturnType<typeof editorPage>>) => editor.locator('[data-hetu-tab^="n"]').allInnerTexts()

// A wait on the note bar's words, which says what the bar read and what the app logged when it ran out, since a red on a
// runner leaves nothing else to tell a draft never offered from one offered and replaced
async function untilBar(editor: Awaited<ReturnType<typeof editorPage>>, dataDir: string, check: (bar: string) => boolean): Promise<void> {
  try {
    await until(async () => check(await editor.locator('#note-text').innerText()))
  } catch (err) {
    const bar = await editor.locator('#note-text').innerText({ timeout: 1000 }).catch(() => '(unreadable)')
    throw new Error(`${(err as Error).message}, the note bar read ${JSON.stringify(bar)} and the log held ${JSON.stringify(await events(dataDir).catch(() => []))}`)
  }
}

// The files of the drafts the editor window keeps, and the draft in each. A test that kills hetu waits on these, since a
// draft not yet under its own name is lost with it. One that none is left asks for any, one on its way included
const draftFiles = (dataDir: string, counts = isKeptDraft) => readdir(path.join(dataDir, 'storage', 'window.editor'))
  .then(names => names.filter(counts), () => [])
const drafts = async (dataDir: string) => Promise.all((await draftFiles(dataDir)).map(async name => {
  // One replaced since the listing has no file under its name
  const line = await readFile(path.join(dataDir, 'storage', 'window.editor', name), 'utf8').catch(() => '{"value":{}}')
  return (JSON.parse(line.split('\n')[0]!) as { value: { path?: string, text?: string, edits?: string[] } }).value
}))

async function quit(app: ElectronApplication, editor: Awaited<ReturnType<typeof editorPage>>): Promise<void> {
  const done = exited(app)
  // A quit with no draft to keep can end before the key comes up, closing the page under the press (EP-46.1)
  await editor.keyboard.press('ControlOrMeta+q').catch((err: unknown) => {
    if (!editor.isClosed() && app.process().exitCode === null && !String(err).includes('has been closed')) throw err
  })
  expect(await done).toBe(0)
}

// hetu ends as a crash ends it, with no core.quitting, so the drafts are what the page kept while it ran
async function killed(app: ElectronApplication): Promise<void> {
  const done = exited(app)
  // Main by its own pid, since Playwright starts it through a shell on Windows and holds that one
  process.kill(await app.evaluate(() => process.pid), 'SIGKILL')
  await done
}

// Opened by hand from a row, as the human opens a note, with text typed after what it holds
async function typed(editor: Awaited<ReturnType<typeof editorPage>>, name: string, text: string): Promise<void> {
  await openByHand(editor, name)
  await shown(editor).click()
  await editor.keyboard.press('ControlOrMeta+End')
  await editor.keyboard.type(text)
  await until(async () => (await title(editor)) === `${name} (unsaved)`, `the title to be "${name} (unsaved)"`)
}

describe('an open note hetu moved', () => {
  it('follows the note to its new path with the unsaved text and saves there', async () => {
    const { editor, folder, worker } = await started({ 'a.md': 'alpha' })
    await typed(editor, 'a.md', ' typed')
    await drive(worker, async scope => scope.ctx.luoshu.move({ from: 'a.md', to: 'b.md' }))
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    expect(await editor.locator('#note-bar').isVisible()).toBe(false)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(path.join(folder, 'b.md'), 'utf8')) === 'alpha typed')
    expect((await readdir(folder)).sort()).toEqual(['b.md'])
    await until(async () => (await title(editor)) === 'b.md')
    expect(await editor.title()).toBe('b - hetu')
  })

  it('names its tab and the title by its new path with another note open, and its tab while it is behind', async () => {
    const { app, editor, worker } = await started({ 'a.md': 'alpha', 'b.md': 'beta' })
    await openByHand(editor, 'a.md')
    await openByHand(editor, 'b.md')
    await until(async () => (await tabs(editor)).join() === 'a.md,b.md')
    // The list draws again at each move, which places the tabs too, so it is ended and only the note's own move can
    await app.evaluate(({ BrowserWindow }) => {
      process.kill(BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://workers/?for=note-list')!.webContents.getOSProcessId(), 'SIGKILL')
    })
    await until(async () => (await editor.locator('.hetu-down').count()) === 1)
    // The list's process was killed and its page is drawn down so 500 ms is given for the tabs to stop being redrawn before the move, since nothing marks them done
    await tick(500)
    await drive(worker, async scope => scope.ctx.luoshu.move({ from: 'b.md', to: 'd.md' }))
    await until(async () => (await title(editor)) === 'd.md' && (await tabs(editor)).join() === 'a.md,d.md')
    await drive(worker, async scope => scope.ctx.luoshu.move({ from: 'a.md', to: 'c.md' }))
    await until(async () => (await tabs(editor)).join() === 'c.md,d.md')
    expect(await title(editor)).toBe('d.md')
  })

  it('saves the unsaved text at the new path with a quit, and offers nothing after', async () => {
    const { app, editor, folder, dataDir, worker } = await started({ 'a.md': 'alpha' })
    await typed(editor, 'a.md', ' typed')
    await drive(worker, async scope => scope.ctx.luoshu.move({ from: 'a.md', to: 'b.md' }))
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    await quit(app, editor)
    expect(await readdir(folder)).toEqual(['b.md'])
    expect(await readFile(path.join(folder, 'b.md'), 'utf8')).toBe('alpha typed')
    const again = await launched(dataDir)
    await openByHand(again.editor, 'b.md')
    await until(async () => (await tabs(again.editor)).length > 0)
    expect(await tabs(again.editor)).toEqual(['b.md'])
    expect(await again.editor.locator('#note-bar').isVisible()).toBe(false)
  })

  it('offers the unsaved text at the new path after a kill', async () => {
    const { app, editor, dataDir, worker } = await started({ 'a.md': 'alpha' })
    await typed(editor, 'a.md', ' typed')
    await drive(worker, async scope => scope.ctx.luoshu.move({ from: 'a.md', to: 'b.md' }))
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    await until(async () => (await drafts(dataDir)).some(draft => draft.path === 'b.md' && draft.text === 'alpha typed'))
    await killed(app)
    const again = await launched(dataDir)
    await openByHand(again.editor, 'b.md')
    await until(async () => (await again.editor.locator('#note-text').innerText()).includes('A draft of this note'))
    await again.editor.getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await shown(again.editor).innerText()) === 'alpha typed')
  })
})

// shell.trashItem in main moves what it is handed into bin instead of the OS's Trash, so a remove leaves the machine's
// own Trash alone. Main calls it through the same shell object at each remove
async function binned(app: ElectronApplication, bin: string): Promise<void> {
  await app.evaluate(({ shell }, into) => {
    const { rename } = process.getBuiltinModule('node:fs/promises')
    const { basename, join } = process.getBuiltinModule('node:path')
    shell.trashItem = absolute => rename(absolute, join(into, basename(absolute)))
  }, bin)
}

describe('an open note hetu removed', () => {
  it('says so on the note bar, keeps the unsaved text as a draft and never saves to the path it left', async () => {
    const { app, editor, folder, worker } = await started({ 'a.md': 'alpha', 'z.md': 'zeta' })
    const bin = await temp()
    await binned(app, bin)
    await typed(editor, 'a.md', ' typed')
    await drive(worker, async scope => {
      const { version } = await scope.ctx.luoshu.read({ path: 'a.md' }) as { version: string }
      return scope.ctx.luoshu.remove({ path: 'a.md', baseVersion: version })
    })
    expect(await readdir(bin)).toEqual(['a.md'])
    const bar = editor.locator('#note-text')
    await until(async () => (await bar.innerText()) === 'This note was moved or deleted, so this tab can\'t save it. Your text is kept as a draft')
    expect(await title(editor)).toBe('a.md (unsaved)')
    expect(await editor.title()).toBe('a - hetu')
    await editor.keyboard.press('ControlOrMeta+s')
    // Save was pressed on a note that was moved and a write that did not happen sends no event, so 500 ms is given for a late one before the folder is read as holding only z.md
    await tick(500)
    expect((await readdir(folder)).sort()).toEqual(['z.md'])
    expect(await shown(editor).innerText()).toBe('alpha typed')
  })
})

describe('the notes holding drafts at a start', () => {
  it('open with no click, one of them current, no focus in a note and Restore and Discard in each', async () => {
    const first = await started({ 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma' })
    await typed(first.editor, 'a.md', ' one')
    await until(async () => (await draftFiles(first.dataDir)).length === 1)
    await openByHand(first.editor, 'c.md')
    await typed(first.editor, 'b.md', ' two')
    await until(async () => (await draftFiles(first.dataDir)).length === 2)
    await killed(first.app)
    const { app, editor } = await launched(first.dataDir)
    await until(async () => (await tabs(editor)).length === 2)
    expect((await tabs(editor)).sort()).toEqual(['a.md', 'b.md'])
    await until(async () => ['a.md', 'b.md'].includes(await title(editor)))
    await until(async () => (await editor.locator('#note-text').innerText()).startsWith('A draft of this note'))
    expect(await editor.evaluate(() => document.activeElement?.closest('.cm-editor') ?? null)).toBe(null)
    for (const [name, text, as] of [['a.md', 'alpha', 'alpha one'], ['b.md', 'beta', 'beta two']] as const) {
      await editor.locator('[data-hetu-tab^="n"]', { hasText: name }).click()
      await until(async () => (await title(editor)) === name && (await shown(editor).innerText()) === text, `the title to be ${name} and the shown text to be ${text}`)
      expect(await editor.getByRole('button', { name: 'Discard' }).isVisible()).toBe(true)
      await editor.getByRole('button', { name: 'Restore' }).click()
      await until(async () => (await shown(editor).innerText()) === as, `the shown text to be ${as}`)
      await editor.keyboard.press('ControlOrMeta+s')
      await until(async () => (await readFile(path.join(first.folder, name), 'utf8')) === as, `the file ${name} to hold ${as}`)
    }
    await until(async () => (await draftFiles(first.dataDir, isAnyDraft)).length === 0)
    await quit(app, editor)
    // With no draft kept nothing reopens
    const last = await launched(first.dataDir)
    await openByHand(last.editor, 'c.md')
    await until(async () => (await tabs(last.editor)).length > 0)
    expect(await tabs(last.editor)).toEqual(['c.md'])
  })

  it('open as a gone tab with the draft when the note is no longer there, its path never written, until Discard', async () => {
    const first = await started({ 'a.md': 'alpha', 'z.md': 'zeta' })
    await typed(first.editor, 'a.md', ' typed')
    await until(async () => (await drafts(first.dataDir)).some(draft => draft.text === 'alpha typed'))
    await killed(first.app)
    await rm(path.join(first.folder, 'a.md'))
    const second = await launched(first.dataDir)
    const bar = (editor: typeof first.editor) => editor.locator('#note-text').innerText()
    const said = /^This note was moved or deleted, so this tab can't save it\. A draft of it from .+ is kept$/
    await untilBar(second.editor, first.dataDir, text => said.test(text))
    expect(await title(second.editor)).toBe('a.md')
    await second.editor.getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await shown(second.editor).innerText()) === 'alpha typed')
    await shown(second.editor).click()
    await second.editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await bar(second.editor)) === 'This note was moved or deleted, so this tab can\'t save it. Your text is kept as a draft')
    expect(await readdir(first.folder)).toEqual(['z.md'])
    await quit(second.app, second.editor)

    const third = await launched(first.dataDir)
    await untilBar(third.editor, first.dataDir, text => said.test(text))
    await third.editor.getByRole('button', { name: 'Discard' }).click()
    await until(async () => (await draftFiles(first.dataDir, isAnyDraft)).length === 0)
    await quit(third.app, third.editor)
    const last = await launched(first.dataDir)
    await openByHand(last.editor, 'z.md')
    await until(async () => (await tabs(last.editor)).length > 0)
    expect(await tabs(last.editor)).toEqual(['z.md'])
    expect(await readdir(first.folder)).toEqual(['z.md'])
  })

  it('open again when the page loads after its renderer crashed', async () => {
    const { app, editor, dataDir } = await started({ 'a.md': 'alpha' })
    await typed(editor, 'a.md', ' typed')
    await until(async () => (await draftFiles(dataDir)).length === 1)
    // Playwright drives no page whose renderer crashed, so the next load is read through main
    await app.evaluate(async ({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const gone = new Promise(resolve => contents.once('render-process-gone', resolve))
      process.kill(contents.getOSProcessId(), 'SIGKILL')
      await gone
      contents.reload()
    })
    const read = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      .executeJavaScript('[document.querySelector("#title")?.textContent, document.querySelector("#note-text")?.textContent]') as Promise<string[]>)
      .catch(() => [])
    await until(async () => (await read())[1]?.startsWith('A draft of this note') === true)
    expect((await read())[0]).toBe('a.md')
  })

  it('offer theirs again once another notice in its place went with Keep mine', async () => {
    const first = await started({ 'a.md': 'alpha' })
    await typed(first.editor, 'a.md', ' typed')
    await until(async () => (await drafts(first.dataDir)).some(draft => draft.text === 'alpha typed'))
    await killed(first.app)
    const { editor } = await launched(first.dataDir)
    await untilBar(editor, first.dataDir, text => text.startsWith('A draft of this note'))
    await shown(editor).click()
    await editor.keyboard.type('over ')
    await until(async () => (await title(editor)) === 'a.md (unsaved)')
    await writeFile(path.join(first.folder, 'a.md'), 'alpha from outside')
    await untilBar(editor, first.dataDir, text => text.startsWith('This note changed outside hetu while'))
    await editor.getByRole('button', { name: 'Keep mine' }).click()
    await untilBar(editor, first.dataDir, text => text.startsWith('A draft of this note'))
    await editor.getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await shown(editor).innerText()) === 'alpha typed')
    // The text typed is offered in its turn
    await untilBar(editor, first.dataDir, text => text.startsWith('Another draft of this note'))
  })
})

describe('a quit', () => {
  it('saves every note with unsaved text and leaves no draft, the plugin\'s edits in another kept as its draft alone', async () => {
    const first = await started({ 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma', 'z.md': 'zeta' })
    await typed(first.editor, 'a.md', ' one')
    await typed(first.editor, 'b.md', ' two')
    await typed(first.editor, 'c.md', ' three')
    await drive(first.worker, async scope => {
      for (const { instance, version } of await scope.ctx.editor.instances() as unknown as { instance: string, version: number }[]) {
        const { text } = await scope.ctx.editor.read(instance) as { text: string }
        if (text === 'gamma three') await scope.ctx.editor.edit(instance, version, [[0, 'plugin '], text.length])
      }
    })
    await until(async () => (await shown(first.editor).innerText()) === 'plugin gamma three')
    await quit(first.app, first.editor)
    const read = (name: string) => readFile(path.join(first.folder, name), 'utf8')
    expect([await read('a.md'), await read('b.md'), await read('c.md')]).toEqual(['alpha one', 'beta two', 'gamma'])
    expect(await draftFiles(first.dataDir, isAnyDraft)).toHaveLength(1)
    expect(await drafts(first.dataDir)).toMatchObject([{ path: 'c.md', text: 'plugin gamma three', edits: ['mover'] }])
    const { editor } = await launched(first.dataDir)
    await until(async () => (await editor.locator('#note-text').innerText()).startsWith('A draft of this note'))
    await until(async () => (await tabs(editor)).length > 0)
    expect(await tabs(editor)).toEqual(['c.md'])
    expect(await shown(editor).innerText()).toBe('gamma')
  })

  // Twice the old limit of 750 ms, well under the one of today
  const HELD_MS = 1500

  it('waits for a save slower than 750 ms, which lands and leaves no draft (EP-23.16)', async () => {
    const { app, editor, folder, dataDir } = await started({ 'a.md': 'alpha' })
    await typed(editor, 'a.md', ' typed')
    await slowWrites(app, folder, HELD_MS)
    await quit(app, editor)
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('alpha typed')
    expect(await draftFiles(dataDir, isAnyDraft)).toEqual([])
  })

  it('takes every window off the screen at once while a save is still held (EP-23.16)', async () => {
    const { app, editor, folder } = await started({ 'a.md': 'alpha' })
    await openTrusted(editor)
    await pageAt(app, 'hetu://trusted/')
    await until(async () => (await visibleWindows(app)).length === 2)
    await typed(editor, 'a.md', ' typed')
    await slowWrites(app, folder, HELD_MS)
    // Timed in main from before-quit to each window's hide, so the harness of a slow runner isn't counted. In a file,
    // since main is gone once the quit ended
    const file = path.join(await temp(), 'hides.jsonl')
    await app.evaluate(({ app, BrowserWindow }, file) => {
      const { appendFileSync } = process.getBuiltinModule('node:fs')
      let from = 0
      const line = (what: string, visible: boolean) => appendFileSync(file, `${JSON.stringify({ what, visible, appHidden: process.platform === 'darwin' && app.isHidden(), ms: performance.now() - from })}\n`)
      app.prependOnceListener('before-quit', () => {
        from = performance.now()
        line('before-quit', true)
      })
      app.once('will-quit', () => line('will-quit', false))
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isVisible()) continue
        const url = window.webContents.getURL()
        const hide = window.hide.bind(window)
        window.hide = () => {
          hide()
          line(url, window.isVisible())
        }
        window.once('closed', () => line(`closed ${url}`, false))
      }
    }, file)
    await quit(app, editor)
    const lines = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { what: string, visible: boolean, appHidden: boolean, ms: number })
    const hides = lines.filter(line => line.what.startsWith('hetu://'))
    console.log(`the quit, in main: ${lines.map(line => `${line.what} ${Math.round(line.ms)} ms`).join(', ')}`)
    expect(hides.map(line => line.what).sort()).toEqual(['hetu://editor/', 'hetu://trusted/'])
    for (const { what, visible, ms } of hides) {
      expect(visible, what).toBe(false)
      expect(ms, what).toBeLessThan(HIDE_WITHIN_MS)
    }
    // The save was still held when they hid
    const closed = lines.find(line => line.what === 'closed hetu://editor/')!
    expect(closed.ms).toBeGreaterThan(HELD_MS - 100)
    // The whole app, hidden before its windows and still so once the save landed, or a macOS full screen stays up empty.
    // Read before the quit too, since the quiet run's activation policy can hide an app by itself
    if (process.platform === 'darwin') expect([lines[0], ...hides, closed].map(line => line.appHidden)).toEqual([false, true, true, true])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('alpha typed')
  })

  it('does not wait on an editor whose page is still loading, which hears nothing (EP-23.16)', async () => {
    const { app } = await started({ 'a.md': 'alpha' })
    const file = path.join(await temp(), 'quit.txt')
    const done = exited(app)
    // The page is on its way and none of its code has run yet. The app's exit is the quit's last step
    await app.evaluate(({ app, webContents }, file) => {
      const { writeFileSync } = process.getBuiltinModule('node:fs')
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      contents.once('did-navigate', () => {
        const from = performance.now()
        const exit = app.exit.bind(app)
        app.exit = code => {
          writeFileSync(file, String(performance.now() - from))
          exit(code)
        }
        app.quit()
      })
      contents.reload()
    }, file)
    expect(await done).toBe(0)
    const ms = Number(await readFile(file, 'utf8'))
    console.log(`the quit while the page loads: ${Math.round(ms)} ms`)
    expect(ms).toBeLessThan(DRAFT_GRACE_CAP_MS)
  })
})
