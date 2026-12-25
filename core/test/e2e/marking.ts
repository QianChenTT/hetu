import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import type { Capability } from '../../api/capabilities.ts'
import type { Mark } from '../../api/editor.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { editorPage, launch, logged, openByHand, records, temp, until, workersPage, writeOpener } from './helpers.ts'
import { appWithPage } from './test-page.ts'

// What the e2e tests of marks the drawer draws itself share: a note open with plugins marking it as a test tells them,
// the note's editor read and an IME driven

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin that marks what a test tells it and keeps the changes and links it heard
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = globalThis as Record<string, unknown>
    scope.ctx = ctx
    const heard: unknown[] = []
    scope.heard = heard
    for (const topic of ['changed', 'link', 'command', 'key'] as const) ctx.editor.on(topic, event => void heard.push(event))
  },
})
`

type Scope = { ctx: { editor: Record<string, (...args: unknown[]) => Promise<unknown>> }, heard: { topic: string, version?: number }[] }
export const read: Capability[] = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'ui.decoration' }]
export const edits: Capability[] = [...read, { type: 'ui.edit', paths: ['**'] }]

// page is the entry of a test page around the editor page's own, the shipped one without it
export async function started(text: string, grants: Record<string, Capability[]>, page?: string) {
  const folder = await temp()
  await writeFile(path.join(folder, 'a.md'), text)
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder })
  await writeOpener(dataDir)
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  for (const [id, granted] of Object.entries(grants)) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, filesFor(workerManifest(id, { capabilities: granted }), { 'worker.js': built!.text }))
    await writeApproved(store, id, root, { granted })
  }
  const app = await launch(dataDir, {}, [], page === undefined ? {} : { app: await appWithPage(page) })
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of Object.keys(grants)) await until(() => logged(dataDir, 'plugin.started', { plugin: id }), `plugin ${id} to start`)
  await openByHand(editor, 'a.md')
  const plugin = async (id: string) => {
    const host = await workersPage(app, id)
    await until(() => host.workers().length === 1)
    const worker = host.workers()[0] as Worker
    await until(async () => (await worker.evaluate(() => (globalThis as unknown as Scope).ctx.editor.instances!() as Promise<unknown[]>)).length === 1)
    return {
      // Answers the code the drawer refused the marks with, else null
      marks: (marks: Mark[], set = 's') => worker.evaluate(async ([marks, set]) => {
        const { ctx } = globalThis as unknown as Scope
        const [note] = await ctx.editor.instances!() as { instance: string, version: number }[]
        return ctx.editor.decorate!(note!.instance, note!.version, set, marks).then(() => null, (err: { code?: string }) => err.code ?? 'failed')
      }, [marks, set] as const),
      // A change of the note by the plugin, as CodeMirror's change list
      edit: (changes: unknown[]) => worker.evaluate(async changes => {
        const { ctx } = globalThis as unknown as Scope
        const [note] = await ctx.editor.instances!() as { instance: string, version: number }[]
        await ctx.editor.edit!(note!.instance, note!.version, changes)
      }, changes),
      // Its next edit answers the key, placing the caret at head
      answer: async (changes: unknown[], head: number) => {
        await until(() => worker.evaluate(() => (globalThis as unknown as Scope).heard.some(event => event.topic === 'editor.command')))
        return worker.evaluate(([changes, head]) => {
          const { ctx, heard } = globalThis as unknown as Scope
          const { instance, version } = heard.find(event => event.topic === 'editor.command') as unknown as { instance: string, version: number }
          return ctx.editor.edit!(instance, version, changes, { anchor: head, head }).then(() => null, (err: { code?: string }) => err.code ?? 'failed')
        }, [changes, head] as const)
      },
      bind: (key: string) => worker.evaluate(key => (globalThis as unknown as Scope).ctx.editor.bind!([{ key, command: 'go' }]), key),
      heard: () => worker.evaluate(() => (globalThis as unknown as Scope).heard.map(event => event.topic)),
    }
  }
  return { app, editor, dataDir, folder, plugin }
}

export const settle = (editor: Page) => editor.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)))))
export type View = { state: { doc: { toString(): string }, selection: { main: { anchor: number, head: number } } }, dispatch(spec: object): void, composing: boolean }
export const state = (editor: Page) => editor.evaluate(() => {
  const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
  const { view } = content.cmTile.root
  const { anchor, head } = view.state.selection.main
  return { doc: view.state.doc.toString(), anchor, head }
})
export const doc = async (editor: Page) => (await state(editor)).doc
export const caretAt = async (editor: Page, anchor: number, head = anchor) => {
  await editor.evaluate(([anchor, head]) => {
    const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View & { focus(): void } } } }
    content.cmTile.root.view.focus()
    content.cmTile.root.view.dispatch({ selection: { anchor, head } })
  }, [anchor, head] as const)
  await settle(editor)
}
export const cdp = (app: ElectronApplication, command: string, args: object) => app.evaluate(async ({ webContents }, [command, args]) => {
  const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
  if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
  await contents.debugger.sendCommand(command, args)
}, [command, args] as const)
export const compose = (app: ElectronApplication, text: string) => cdp(app, 'Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
export const commit = (app: ElectronApplication, text: string) => cdp(app, 'Input.insertText', { text })

// Saves the note and answers who each of its saves so far was named on behalf of, once there are that many
export const saved = async (editor: Page, dataDir: string, count: number) => {
  await editor.keyboard.press('ControlOrMeta+s')
  const writes = async () => (await records(dataDir)).filter(each => each.event === 'audit.call' && each.action === 'luoshu.write')
  await until(async () => (await writes()).length === count, `${count} writes`)
  return (await writes()).map(each => each.onBehalf ?? null)
}
