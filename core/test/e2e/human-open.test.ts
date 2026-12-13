import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, launch, logged, slowReads, temp, tick, until, workersPage } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin that hands its ctx to the test and keeps each note the editor tells it opened. An opener draws a row per
// note in its view, each carrying its note as a file tree's rows do. A click on its link mark opens each note in follows
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = globalThis as Record<string, unknown>
    scope.ctx = ctx
    const heard: string[] = []
    scope.heard = heard
    scope.links = 0
    scope.follows = []
    ctx.editor.on('link', () => {
      scope.links = (scope.links as number) + 1
      for (const path of scope.follows as string[]) void ctx.editor.open(path).catch(() => {})
    })
    ctx.editor.on('opened', event => heard.push((event as { instance: string }).instance))
    ctx.ui.on('view.opened', event => {
      void ctx.ui.views.draw(event.instance, {
        kind: 'box', id: 'root',
        children: ['a.md', 'b.md'].map(name => ({ kind: 'button', id: name.replace('.', '-'), text: 'Row ' + name, drag: { type: 'note', value: name } })),
      }).catch(() => {})
    })
  },
})
`

type Scope = { ctx: { editor: Record<string, (...args: unknown[]) => Promise<unknown>> }, heard: string[], links: number, follows: string[] }
const drive = <T>(worker: Worker, work: (scope: Scope) => Promise<T> | T) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>

async function pluginWorker(app: ElectronApplication, id: string): Promise<Worker> {
  const page = await workersPage(app, id)
  await until(() => page.workers().length === 1)
  return page.workers()[0] as Worker
}

async function started(plugins: Record<string, { granted: Capability[], views?: object }>, a = 'alpha') {
  const folder = await temp()
  await writeFile(path.join(folder, 'a.md'), a)
  await writeFile(path.join(folder, 'b.md'), 'beta')
  await writeFile(path.join(folder, 'c.md'), 'gamma')
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder })
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  for (const [id, plugin] of Object.entries(plugins)) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, filesFor(workerManifest(id, { capabilities: plugin.granted, ...(plugin.views === undefined ? {} : { views: plugin.views }) }), { 'worker.js': built.text }))
    await writeApproved(store, id, root, { granted: plugin.granted })
  }
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of Object.keys(plugins)) await until(() => logged(dataDir, 'plugin.started', { plugin: id }), `plugin ${id} to start`)
  return { app, editor }
}

describe('the human\'s open', () => {
  // A plugin that reads notes through ui.read alone hears of a note only once the human opened it: from a node carrying
  // the note, never from another plugin's editor.open
  it('reaches a ui.read plugin through a row carrying its note, never through a plugin\'s editor.open', async () => {
    const { app, editor } = await started({
      opener: { granted: [{ type: 'ui.view' }, { type: 'luoshu.list', paths: ['**'] }, { type: 'luoshu.read', paths: ['b.md'] }], views: { rows: { title: 'Rows', kind: 'view' } } },
      marks: { granted: [{ type: 'ui.read', paths: ['**'] }] },
    })
    const opener = await pluginWorker(app, 'opener')
    const marks = await pluginWorker(app, 'marks')
    const row = (name: string) => editor.locator('#editors .hetu-button', { hasText: 'Row ' + name })
    await until(async () => (await row('a.md').count()) === 1)
    await drive(opener, scope => scope.ctx.editor.open('b.md'))
    await until(async () => (await drive(opener, scope => scope.heard.length)) === 1)
    // The note the opener plugin opened is no human's and a late mark of it would show within this time, so 500 ms is given before the marks plugin's heard events are read as none
    await tick(500)
    expect(await drive(marks, scope => scope.heard)).toEqual([])
    expect(await drive(marks, scope => scope.ctx.editor.instances())).toEqual([])
    await row('a.md').click()
    await until(async () => (await editor.locator('#title').innerText()).startsWith('a.md'))
    await until(async () => (await drive(marks, scope => scope.heard.length)) === 1)
    const seen = await drive(marks, scope => scope.ctx.editor.instances()) as { path: string }[]
    expect(seen.map(each => each.path)).toEqual(['a.md'])
  })
})

describe('a row dropped on the editor whose read takes a while', () => {
  // a.md in front with focus in it, the row of b.md dropped on it and its read 500 ms long
  async function dropped() {
    const { app, editor } = await started({
      opener: { granted: [{ type: 'ui.view' }, { type: 'luoshu.list', paths: ['**'] }], views: { rows: { title: 'Rows', kind: 'view' } } },
    })
    const row = (name: string) => editor.locator('#editors .hetu-button', { hasText: 'Row ' + name })
    const shown = editor.locator('.editor:not([hidden]) .cm-content')
    await row('a.md').click()
    await until(async () => (await editor.locator('#title').innerText()).startsWith('a.md'))
    await shown.click()
    const from = (await row('b.md').boundingBox())!
    const to = (await shown.boundingBox())!
    await slowReads(app, 500)
    await editor.mouse.move(from.x + 10, from.y + 10)
    await editor.mouse.down()
    await editor.mouse.move(to.x + 60, to.y + 10, { steps: 8 })
    await editor.mouse.up()
    expect(await editor.locator('#title').innerText()).toMatch(/^a\.md/)
    const inFront = () => until(async () => (await editor.locator('#title').innerText()).startsWith('b.md'))
    const texts = () => editor.evaluate(() => [...document.querySelectorAll('.editor .cm-content')].map(each => each.textContent).sort())
    return { editor, row, shown, inFront, texts }
  }

  it('takes focus once open when nothing came after the drop', async () => {
    const { editor, shown, inFront } = await dropped()
    await inFront()
    await until(() => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden]) .cm-content') != null))
    await editor.keyboard.type('q')
    await until(async () => (await shown.innerText()) === 'qbeta')
  })

  it.each(['press', 'key'])('takes none after a %s elsewhere, whose note goes from main and hears no key', async how => {
    const { editor, shown, inFront, texts } = await dropped()
    await (how === 'press' ? shown.click() : editor.keyboard.press('ArrowRight'))
    await inFront()
    // The press or the key elsewhere moved focus to the note from main and nothing marks the move done, so 300 ms is given before abc is typed
    await tick(300)
    await editor.keyboard.type('abc')
    // The abc typed must reach no note and a late one would show within this time, so 300 ms is given before the texts are read
    await tick(300)
    expect(await texts()).toEqual(['alpha', 'beta'])
  })
})

describe("the human's click on a plugin's link mark", () => {
  // a.md open by the human's click on its row, the linker's link over a part of it, which opens each note in follows.
  // thief marks a part of its own when given one
  async function linked(follows: string[], options: { part?: string, text?: string, thief?: string } = {}) {
    const { part = 'alpha', text = '[alpha](b.md) words', thief } = options
    const granted: Capability[] = [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['**'] }, { type: 'ui.decoration' }]
    const { app, editor } = await started({
      linker: { granted, views: { rows: { title: 'Rows', kind: 'view' } } },
      ...(thief === undefined ? {} : { thief: { granted } }),
      marks: { granted: [{ type: 'ui.read', paths: ['**'] }] },
    }, text)
    const linker = await pluginWorker(app, 'linker')
    const marks = await pluginWorker(app, 'marks')
    const row = editor.locator('#editors .hetu-button', { hasText: 'Row a.md' })
    await until(async () => (await row.count()) === 1)
    await row.click()
    await until(async () => (await title(editor)).startsWith('a.md'))
    const place = async (worker: Worker, over: string) => {
      await until(async () => (await drive(worker, scope => scope.heard.length)) === 1)
      await worker.evaluate(async ([follows, from, to]) => {
        const scope = globalThis as unknown as Scope
        scope.follows = follows
        const [note] = await scope.ctx.editor.instances!() as { instance: string, version: number }[]
        await scope.ctx.editor.decorate!(note!.instance, note!.version, 'links', [{ kind: 'link', from, to, id: 'theNote' }])
      }, [follows, text.indexOf(over), text.indexOf(over) + over.length] as const)
    }
    await place(linker, part)
    if (thief !== undefined) await place(await pluginWorker(app, 'thief'), thief)
    const link = editor.locator('.editor:not([hidden]) .cm-hetu-link').first()
    await until(async () => (await link.count()) === 1)
    const human = async () => (await drive(marks, scope => scope.ctx.editor.instances!()) as { path: string }[]).map(each => each.path).sort()
    const links = () => drive(linker, scope => scope.links)
    return { app, editor, linker, link, human, links }
  }
  // The middle of some text the note on screen shows
  const middleOf = (editor: Page, text: string) => editor.evaluate(text => {
    const walker = document.createTreeWalker(document.querySelector('.editor:not([hidden]) .cm-content')!, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const from = node.textContent!.indexOf(text)
      if (from === -1) continue
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, from + text.length)
      const { left, top, width, height } = range.getBoundingClientRect()
      return { x: left + width / 2, y: top + height / 2 }
    }
    throw new Error(`no text ${text}`)
  }, text)
  const modClick = async (editor: Page, text: string) => {
    const { x, y } = await middleOf(editor, text)
    await editor.keyboard.down('ControlOrMeta')
    await editor.mouse.click(x, y)
    await editor.keyboard.up('ControlOrMeta')
  }
  const title = (editor: Page) => editor.locator('#title').innerText()
  const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
  const notesOpen = (editor: Page) => editor.locator('.editor').count()
  const inNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden]) .cm-content') !== null)

  it('has the plugin\'s one editor.open after it come to the front with the caret in it and no ui.read of it, the next in the background taking nothing', async () => {
    const { editor, link, human } = await linked(['b.md', 'c.md'])
    await link.click({ modifiers: ['ControlOrMeta'] })
    await until(async () => (await title(editor)).startsWith('b.md'))
    await until(async () => (await notesOpen(editor)) === 3)
    // A late human's open of c.md would show within this time, so 700 ms is given before the human's opens are read as only a.md
    await tick(700)
    expect(await human()).toEqual(['a.md'])
    expect(await title(editor)).toMatch(/^b\.md/)
    expect(await inNote(editor)).toBe(true)
    await editor.keyboard.type('q')
    await until(async () => (await shown(editor).innerText()) === 'qbeta')
    // The human's own open of it later counts as ever
    await editor.locator('#editors .hetu-button', { hasText: 'Row b.md' }).click()
    await until(async () => (await human()).length === 2)
    expect(await human()).toEqual(['a.md', 'b.md'])
  })

  it('gives no open to a mark over the whole note, on its text or its Markdown link', async () => {
    const { editor, human, links } = await linked(['b.md'], { part: '[alpha](b.md) words' })
    for (const [nth, part] of ['words', 'alph'].entries()) {
      await modClick(editor, part)
      await until(async () => (await links()) === nth + 1, `${nth + 1} links`)
      await until(async () => (await notesOpen(editor)) === 2)
      // A late move of the front note would show within this time, so 400 ms is given before the front title is read as still a.md
      await tick(400)
      expect(await title(editor)).toMatch(/^a\.md/)
    }
    expect(await human()).toEqual(['a.md'])
  })

  it('gives neither of two plugins an open whose marks share a Markdown link, one a character wide', async () => {
    const { editor, links } = await linked(['b.md'], { part: 'alpha', thief: 'p' })
    await modClick(editor, 'p')
    await until(async () => (await notesOpen(editor)) === 2)
    await modClick(editor, 'al')
    await until(async () => (await links()) === 1)
    // A late move of the front note after the click on the plugin's link would show within this time, so 400 ms is given before the front title is read as still a.md
    await tick(400)
    expect(await title(editor)).toMatch(/^a\.md/)
  })

  it('shows no failure for an open whose read fails after a press elsewhere, as one with no press does', async () => {
    const { app, editor, link, links } = await linked(['missing.md'])
    const failed = () => editor.evaluate(() => document.body.innerText.includes('missing.md'))
    await link.click({ modifiers: ['ControlOrMeta'] })
    await until(failed)
    await modClick(editor, 'words')
    await editor.locator('#editors .hetu-button', { hasText: 'Row a.md' }).click()
    await until(async () => !(await failed()))
    // Main's answers held back, so the press comes while the note is read
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const frames = Object.getPrototypeOf(contents.mainFrame) as Electron.WebFrameMain
      const { send } = frames
      frames.send = function (channel, ...args) {
        setTimeout(() => send.call(this, channel, ...args), (args[0] as { kind?: string } | undefined)?.kind === 'reply' ? 600 : 0)
      }
    })
    await link.click({ modifiers: ['ControlOrMeta'] })
    await until(async () => (await links()) === 2)
    await tick(50)
    await editor.locator('#title').click()
    // The click on the title is watched for this long for a failure, which no event announces
    await tick(2500)
    expect(await failed()).toBe(false)
  })

  it('gives no open to a script\'s event, a plain click or a press elsewhere since', async () => {
    const { editor, linker, link, human, links } = await linked(['b.md'])
    await link.evaluate(found => {
      const { left, top, width, height } = found.getBoundingClientRect()
      const at = { clientX: left + width / 2, clientY: top + height / 2, button: 0, ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }
      found.dispatchEvent(new PointerEvent('pointerdown', at))
      found.dispatchEvent(new MouseEvent('mousedown', at))
    })
    await until(async () => (await notesOpen(editor)) === 2)
    expect(await links()).toBe(1)
    await link.click()
    await drive(linker, scope => scope.ctx.editor.open!('b.md'))
    await drive(linker, scope => {
      scope.follows = []
    })
    await link.click({ modifiers: ['ControlOrMeta'] })
    await editor.locator('#title').click()
    await drive(linker, scope => scope.ctx.editor.open!('c.md'))
    await until(async () => (await links()) === 2 && (await notesOpen(editor)) === 3)
    // A late change of the front note or of the human's opens after the plugin's open would show within this time, so 300 ms is given before both are read
    await tick(300)
    expect(await title(editor)).toMatch(/^a\.md/)
    expect(await human()).toEqual(['a.md'])
  })

  it('takes no focus for the note it opens when made in a note being composed in, whose text stays', async () => {
    const { app, editor, link, human } = await linked(['b.md'])
    await shown(editor).click()
    await editor.keyboard.press('End')
    const box = (await link.boundingBox())!
    const composing = await app.evaluate(async ({ webContents }, [x, y, modifiers]) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
      await contents.debugger.sendCommand('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
      const held = await contents.executeJavaScript('document.querySelector(".editor:not([hidden]) .cm-content").cmTile.root.view.compositionStarted')
      for (const type of ['mousePressed', 'mouseReleased']) await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, modifiers, button: 'left', clickCount: 1 })
      return held
    }, [box.x + box.width / 2, box.y + box.height / 2, process.platform === 'darwin' ? 4 : 2] as const)
    expect(composing).toBe(true)
    await until(async () => (await title(editor)).startsWith('b.md'))
    // The press started a composition and a late move of focus into the note would show within this time, so 500 ms is given before the human's opens and the focus are read
    await tick(500)
    expect(await human()).toEqual(['a.md'])
    expect(await inNote(editor)).toBe(false)
    await editor.keyboard.type('q')
    // The q typed during the composition must reach no note and a late one would show within this time, so 300 ms is given before the text is read
    await tick(300)
    expect(await shown(editor).innerText()).toBe('beta')
    expect(await editor.evaluate(() => [...document.querySelectorAll('.editor[hidden] .cm-content')].map(each => each.textContent))).toEqual(['[alpha](b.md) wordsni'])
  })
})
