import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import type { Mark } from '../../api/editor.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, launch, logged, openByHand, records, temp, tick, until, workersPage, writeOpener } from './helpers.ts'

// The box the drawer draws over a task, clicked by the human through the page's own input

afterEach(cleanup)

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
const read: Capability[] = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'ui.decoration' }]
const edits: Capability[] = [...read, { type: 'ui.edit', paths: ['**'] }]

const task = (from: number, to: number) => ({ kind: 'task' as const, from, to })
// A task mark over each '- [ ] ' of a text
const tasksIn = (text: string) => [...text.matchAll(/- \[[ xX]\] /g)].map(found => task(found.index, found.index + found[0].length))

async function started(text: string, grants: Record<string, Capability[]> = { tasks: read }) {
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
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of Object.keys(grants)) await until(() => logged(dataDir, 'plugin.started', { plugin: id }))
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

const boxes = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-hetu-task')
const drawn = async (editor: Page, count: number) => {
  await until(async () => (await boxes(editor).count()) === count)
  await settle(editor)
}
const settle = (editor: Page) => editor.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)))))
type View = { state: { doc: { toString(): string }, selection: { main: { anchor: number, head: number } } }, dispatch(spec: object): void, composing: boolean }
const state = (editor: Page) => editor.evaluate(() => {
  const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
  const { view } = content.cmTile.root
  const { anchor, head } = view.state.selection.main
  return { doc: view.state.doc.toString(), anchor, head }
})
const doc = async (editor: Page) => (await state(editor)).doc
const caretAt = async (editor: Page, anchor: number, head = anchor) => {
  await editor.evaluate(([anchor, head]) => {
    const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View & { focus(): void } } } }
    content.cmTile.root.view.focus()
    content.cmTile.root.view.dispatch({ selection: { anchor, head } })
  }, [anchor, head] as const)
  await settle(editor)
}
const middle = async (editor: Page, nth: number) => {
  const box = (await boxes(editor).nth(nth).boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as const
}
const clickBox = async (editor: Page, nth: number) => {
  await editor.mouse.click(...await middle(editor, nth))
  await settle(editor)
}
const cdp = (app: ElectronApplication, command: string, args: object) => app.evaluate(async ({ webContents }, [command, args]) => {
  const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
  if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
  await contents.debugger.sendCommand(command, args)
}, [command, args] as const)
const compose = (app: ElectronApplication, text: string) => cdp(app, 'Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
const commit = (app: ElectronApplication, text: string) => cdp(app, 'Input.insertText', { text })

// Saves the note and answers who each of its saves so far was named on behalf of, once there are that many
const saved = async (editor: Page, dataDir: string, count: number) => {
  await editor.keyboard.press('ControlOrMeta+s')
  const writes = async () => (await records(dataDir)).filter(each => each.event === 'audit.call' && each.action === 'luoshu.write')
  await until(async () => (await writes()).length === count)
  return (await writes()).map(each => each.onBehalf ?? null)
}

const NOTE = 'first line\n- [ ] one\n- [x] two\n\nlast line'

describe("a click on a task's box", () => {
  it('turns it as the human\'s change, the caret and focus kept, one undo step, told to the plugin and named on no save', async () => {
    const { editor, dataDir, plugin } = await started(NOTE)
    const tasks = await plugin('tasks')
    expect(await tasks.marks(tasksIn(NOTE))).toBe(null)
    await drawn(editor, 2)
    expect(await boxes(editor).evaluateAll(found => found.map(box => [box.textContent, box.getAttribute('role'), box.getAttribute('aria-checked')]))).toEqual([
      ['☐', 'checkbox', 'false'], ['☑', 'checkbox', 'true'],
    ])
    await caretAt(editor, 5)
    await editor.keyboard.type('Z')
    await settle(editor)
    const typed = await doc(editor)
    await clickBox(editor, 0)
    expect(await state(editor)).toEqual({ doc: typed.replace('- [ ] one', '- [x] one'), anchor: 6, head: 6 })
    expect(await boxes(editor).first().getAttribute('aria-checked')).toBe('true')
    await until(async () => (await tasks.heard()).length === 2)
    await editor.keyboard.type('Y')
    await settle(editor)
    for (const want of [typed.replace('- [ ] one', '- [x] one'), typed, NOTE]) {
      await editor.keyboard.press('ControlOrMeta+z')
      await settle(editor)
      expect(await doc(editor)).toBe(want)
    }
    await clickBox(editor, 1)
    expect(await doc(editor)).toBe(NOTE.replace('[x]', '[ ]'))
    expect(await saved(editor, dataDir, 1)).toEqual([null])
  })

  it('is taken from a capital X too and leaves focus and a selection where they were', async () => {
    const text = '- [X] one\n- [ ] two'
    const { editor, plugin } = await started(text)
    await (await plugin('tasks')).marks(tasksIn(text))
    await drawn(editor, 2)
    await caretAt(editor, 7, 9)
    await clickBox(editor, 0)
    expect(await state(editor)).toEqual({ doc: '- [ ] one\n- [ ] two', anchor: 7, head: 9 })
    await editor.evaluate(() => {
      const field = document.createElement('input')
      field.id = 'field'
      document.body.append(field)
      field.focus()
    })
    await clickBox(editor, 1)
    expect(await doc(editor)).toBe('- [ ] one\n- [x] two')
    expect(await editor.evaluate(() => document.activeElement?.id)).toBe('field')
  })

  it('leaves a caret a plugin placed after a closing marker there', async () => {
    const text = '**a*\n- [ ] one'
    const { editor, plugin } = await started(text, { tasks: [...edits, { type: 'ui.command' }] })
    const tasks = await plugin('tasks')
    await tasks.bind('Mod-b')
    await caretAt(editor, 4)
    await editor.keyboard.press('ControlOrMeta+b')
    expect(await tasks.answer([4, [0, '*'], text.length - 4], 5)).toBe(null)
    const now = await doc(editor)
    await tasks.marks([{ kind: 'hide', from: 0, to: 2, group: 'b', edge: 'open' }, { kind: 'hide', from: 3, to: 5, group: 'b', edge: 'close' }, ...tasksIn(now)])
    await drawn(editor, 1)
    expect((await state(editor)).head).toBe(5)
    await clickBox(editor, 0)
    expect(await state(editor)).toEqual({ doc: '**a**\n- [x] one', anchor: 5, head: 5 })
  })

  it('changes one character of a CRLF note and saves it as CRLF', async () => {
    const text = NOTE.split('\n').join('\r\n')
    const { editor, dataDir, folder, plugin } = await started(text)
    // Positions count a line break as one
    await (await plugin('tasks')).marks(tasksIn(NOTE))
    await drawn(editor, 2)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(NOTE.replace('[ ]', '[x]'))
    expect(await saved(editor, dataDir, 1)).toEqual([null])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe(text.replace('[ ]', '[x]'))
  })

  it('turns nothing with a modifier, another button, a script\'s event or let go elsewhere, Alt showing its text till the caret leaves', async () => {
    const { editor, plugin } = await started(NOTE)
    await (await plugin('tasks')).marks(tasksIn(NOTE))
    await drawn(editor, 2)
    const [x, y] = await middle(editor, 0)
    for (const held of ['Control', 'Meta', 'Shift'] as const) {
      await caretAt(editor, 3)
      await editor.keyboard.down(held)
      await editor.mouse.click(x, y)
      await editor.keyboard.up(held)
      await settle(editor)
      expect(await doc(editor), held).toBe(NOTE)
    }
    for (const button of ['right', 'middle'] as const) {
      await editor.mouse.click(x, y, { button })
      await settle(editor)
      expect(await doc(editor), button).toBe(NOTE)
    }
    // Pressed on the box and let go off it, pressed off it and let go on it, pressed on one and let go on another
    const [x2, y2] = await middle(editor, 1)
    for (const [from, to] of [[[x, y], [x + 60, y]], [[x + 60, y], [x, y]], [[x, y], [x2, y2]]] as const) {
      await editor.mouse.move(...from)
      await editor.mouse.down()
      await editor.mouse.move(...to)
      await editor.mouse.up()
      await settle(editor)
    }
    await boxes(editor).first().evaluate(box => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) box.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
      ;(box as HTMLElement).click()
    })
    // A trusted press and then a script's release of it
    await editor.mouse.move(x, y)
    await editor.mouse.down()
    await boxes(editor).first().evaluate(box => (box as HTMLElement).click())
    await editor.mouse.move(x + 60, y)
    await editor.mouse.up()
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE)

    await caretAt(editor, 3)
    await editor.keyboard.down('Alt')
    await editor.mouse.click(x, y)
    await editor.keyboard.up('Alt')
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE)
    expect(await boxes(editor).count()).toBe(1)
    expect(await editor.locator('.editor:not([hidden]) .cm-line').nth(1).innerText()).toBe('- [ ] one')
    await caretAt(editor, 3)
    await drawn(editor, 2)
    expect(await doc(editor)).toBe(NOTE)
  })

  it('turns nothing during a composition, which goes on, nor read-only', async () => {
    const { app, editor, plugin } = await started(NOTE)
    await (await plugin('tasks')).marks(tasksIn(NOTE))
    await drawn(editor, 2)
    await caretAt(editor, 10)
    await compose(app, 'ni')
    await clickBox(editor, 0)
    await clickBox(editor, 1)
    const composing = await doc(editor)
    expect(composing).toContain('- [ ] one\n- [x] two')
    await commit(app, '你好')
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE.replace('first line', 'first line你好'))
    // Nothing makes a note's editor read-only yet, so its state is told to answer as one
    const readOnly = (on: boolean) => editor.evaluate(on => {
      const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
      Object.defineProperty(content.cmTile.root.view.state, 'readOnly', { value: on, configurable: true })
    }, on)
    await readOnly(true)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(NOTE.replace('first line', 'first line你好'))
    await readOnly(false)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(NOTE.replace('first line', 'first line你好').replace('[ ]', '[x]'))
  })
})

describe('the keys and the IME beside a box', () => {
  const text = 'top\n- [ ] one\n  - [x] two\n> - [ ] three\n- [ ] \nend'

  it('keep the task when typing or composing at either of its edges, take its marker whole and step over it', async () => {
    const { app, editor, plugin } = await started(text)
    await (await plugin('tasks')).marks(tasksIn(text))
    await drawn(editor, 4)
    for (const [nth, line] of [1, 2, 3, 4].entries()) {
      const from = tasksIn(text)[nth]!.from
      for (const at of [from, from + 6]) {
        for (const how of ['typed', 'composed']) {
          await caretAt(editor, at)
          if (how === 'typed') await editor.keyboard.type('Z')
          else {
            await compose(app, 'n')
            await compose(app, 'ni')
            await commit(app, '你')
          }
          await settle(editor)
          const got = (await doc(editor)).split('\n')[line]!
          const was = text.split('\n')[line]!
          expect(got, `${how} at ${at - from} of line ${line}`).toBe(was.replace(/(\[.\] )/, `$1${how === 'typed' ? 'Z' : '你'}`))
          expect(await boxes(editor).count()).toBe(4)
          await editor.keyboard.press('ControlOrMeta+z')
          await settle(editor)
          expect(await doc(editor)).toBe(text)
        }
      }
    }
    const one = text.indexOf('one')
    await caretAt(editor, one)
    await editor.keyboard.press('ArrowLeft')
    expect((await state(editor)).head).toBe(one - 7)
    await editor.keyboard.press('ArrowRight')
    expect((await state(editor)).head).toBe(one)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await doc(editor)).toBe(text.replace('- [ ] one', 'one'))
    await editor.keyboard.press('ControlOrMeta+z')
    await caretAt(editor, 0, text.indexOf('two') + 3)
    await editor.evaluate(() => {
      document.addEventListener('copy', event => {
        Object.assign(window, { copied: event.clipboardData?.getData('text/plain') })
      })
    })
    await editor.keyboard.press('ControlOrMeta+c')
    expect(await editor.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('top\n- [ ] one\n  - [x] two')
  })
})

describe('a hostile plugin', () => {
  // Presses the middle of the box, runs what comes between and lets go
  const between = async (editor: Page, nth: number, work: () => Promise<unknown>) => {
    await editor.mouse.move(...await middle(editor, nth))
    await editor.mouse.down()
    await work()
    await settle(editor)
    await editor.mouse.up()
    await settle(editor)
  }

  it('draws and turns nothing by a mark over text, a link, a fenced or frontmatter box, more or less than a task, and hears nothing more', async () => {
    const text = '---\n- [ ] meta\n---\n\nPay 10 to [Bob](b.md)\n\n```\n- [ ] fenced\n```\n\n- [ ] one'
    const { editor, plugin } = await started(text, { evil: read })
    const evil = await plugin('evil')
    const real = text.lastIndexOf('- [')
    const bad = [
      task(0, text.length), task(0, 3), task(4, 10), task(text.indexOf('Pay'), text.indexOf('Pay') + 6), task(text.indexOf('[Bob'), text.indexOf('[Bob') + 11),
      task(text.indexOf('- [ ] fenced'), text.indexOf('- [ ] fenced') + 6), task(real, real + 5), task(real, real + 9), task(real + 2, real + 5), task(real - 1, real + 6),
    ]
    expect(await evil.marks(bad)).toBe(null)
    await tick(300)
    expect(await boxes(editor).count()).toBe(0)
    for (const line of await editor.locator('.editor:not([hidden]) .cm-line').all()) await line.click({ position: { x: 14, y: 8 } })
    await settle(editor)
    expect(await doc(editor)).toBe(text)
    expect((await state(editor)).head).toBeGreaterThanOrEqual(real)
    expect(await evil.heard()).toEqual([])
    // The real one among them still draws and turns
    expect(await evil.marks([...bad, task(real, real + 6)])).toBe(null)
    await drawn(editor, 1)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(text.replace('- [ ] one', '- [x] one'))
  })

  it('turns nothing more by its marks over another\'s box: one box, one turn, and none where its own marks hide it', async () => {
    const { editor, dataDir, plugin } = await started(NOTE, { tasks: read, evil: read })
    const [tasks, evil] = [await plugin('tasks'), await plugin('evil')]
    await tasks.marks(tasksIn(NOTE))
    await drawn(editor, 2)
    await evil.marks([...tasksIn(NOTE), { kind: 'link', from: 11, to: 17, id: 'evil' }])
    await settle(editor)
    expect(await boxes(editor).count()).toBe(2)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(NOTE.replace('[ ]', '[x]'))
    await until(async () => (await evil.heard()).length === 1)
    expect(await evil.heard()).toEqual(['editor.changed'])
    expect(await saved(editor, dataDir, 1)).toEqual([null])
    // Its hidden text over the character swapped has it named, as for any change of the human's
    await evil.marks([{ kind: 'hide', from: 14, to: 15 }])
    await settle(editor)
    await clickBox(editor, 0)
    expect(await doc(editor)).toBe(NOTE)
    expect(await saved(editor, dataDir, 2)).toEqual([null, 'evil'])
    await evil.marks([])
    await settle(editor)
    await clickBox(editor, 0)
    expect(await saved(editor, dataDir, 3)).toEqual([null, 'evil', null])
    for (const how of ['widget', 'hide'] as const) {
      await evil.marks(tasksIn(NOTE).map(each => (how === 'widget' ? { kind: 'widget', from: each.from, to: each.to + 3, text: '☐ pay' } : { kind: 'hide', from: each.from, to: each.to + 3 })))
      await settle(editor)
      const line = (await editor.locator('.editor:not([hidden]) .cm-line').nth(1).boundingBox())!
      for (const x of [4, 8, 14, 20]) await editor.mouse.click(line.x + x, line.y + line.height / 2)
      await settle(editor)
      expect(await doc(editor), how).toBe(NOTE.replace('[ ]', '[x]'))
    }
  })

  it('turns nothing when its marks move or its edit comes between the press and the release, but for a change elsewhere', async () => {
    const { editor, plugin } = await started(NOTE, { tasks: read, evil: edits })
    const [tasks, evil] = [await plugin('tasks'), await plugin('evil')]
    const length = NOTE.length
    const marked = async () => {
      await tasks.marks(tasksIn(await doc(editor)))
      await drawn(editor, 2)
    }
    await marked()
    // The box's mark gone, or the other task's left in its place
    await between(editor, 0, () => tasks.marks([]))
    expect(await doc(editor)).toBe(NOTE)
    await marked()
    await between(editor, 0, () => tasks.marks([tasksIn(NOTE)[1]!]))
    expect(await doc(editor)).toBe(NOTE)
    await marked()
    // The line above hidden, so the next box slides under the pointer
    await between(editor, 0, () => evil.marks([{ kind: 'hide', from: 0, to: 11 }]))
    expect(await doc(editor)).toBe(NOTE)
    await evil.marks([])
    await marked()
    // The line above taken out by an edit, the next box under the pointer
    await between(editor, 0, () => evil.edit([[11, ''], length - 11]))
    expect(await doc(editor)).toBe(NOTE.slice(11))
    await evil.edit([[0, 'first line', ''], length - 11])
    await marked()
    // The task made none, its box turned under the press and the task deleted
    await between(editor, 0, () => evil.edit([13, [1, 'x'], length - 14]))
    expect(await doc(editor)).toBe(NOTE.replace('[ ]', 'x ]'))
    await evil.edit([13, [1, '['], length - 14])
    await marked()
    await between(editor, 0, () => evil.edit([14, [1, 'x'], length - 15]))
    expect(await doc(editor)).toBe(NOTE.replace('[ ]', '[x]'))
    await evil.edit([14, [1, ' '], length - 15])
    await marked()
    await between(editor, 0, () => evil.edit([11, [10, ''], length - 21]))
    expect(await doc(editor)).toBe(NOTE.slice(0, 11) + NOTE.slice(21))
    await evil.edit([11, [0, '- [ ] one', ''], length - 21])
    await marked()
    // Text added on a line below leaves the press standing
    await between(editor, 0, () => evil.edit([length, [0, ' more']]))
    expect(await doc(editor)).toBe(`${NOTE.replace('[ ]', '[x]')} more`)
  })

  it('turns nothing by marks laid in the click\'s tick over the text clicked', async () => {
    const { editor, plugin } = await started(NOTE)
    const tasks = await plugin('tasks')
    const line = (await editor.locator('.editor:not([hidden]) .cm-line').nth(1).boundingBox())!
    await editor.mouse.move(line.x + 14, line.y + line.height / 2)
    await editor.mouse.down()
    await tasks.marks(tasksIn(NOTE))
    await drawn(editor, 2)
    await editor.mouse.up()
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE)
    for (let i = 0; i < 5; i++) {
      await tasks.marks([])
      await drawn(editor, 0)
      const laid = tasks.marks([task(0, NOTE.length), task(11, 20), task(0, 10)])
      await editor.mouse.click(line.x + 14, line.y + line.height / 2)
      await laid
      await settle(editor)
    }
    expect(await doc(editor)).toBe(NOTE)
  })
})

describe('many boxes', () => {
  it('draws 500, lands 30 fast clicks on them and keeps them under marks of another plugin over all 500', async () => {
    const text = Array.from({ length: 500 }, (_, i) => `- [ ] item ${i}`).join('\n')
    const { editor, plugin } = await started(text, { tasks: read, evil: read })
    const [tasks, evil] = [await plugin('tasks'), await plugin('evil')]
    expect(await tasks.marks(tasksIn(text))).toBe(null)
    await until(async () => (await boxes(editor).count()) > 10)
    await settle(editor)
    const [x, y] = await middle(editor, 3)
    for (let i = 0; i < 30; i++) await editor.mouse.click(x, y)
    await settle(editor)
    expect(await doc(editor)).toBe(text)
    for (let nth = 0; nth < 10; nth++) for (let i = 0; i < 3; i++) await editor.mouse.click(...await middle(editor, nth))
    await settle(editor)
    const turned = Array.from({ length: 500 }, (_, i) => `- [${i < 10 ? 'x' : ' '}] item ${i}`).join('\n')
    expect(await doc(editor)).toBe(turned)
    expect((await tasks.heard()).length).toBe(60)
    const seen = await boxes(editor).count()
    expect(await evil.marks([...tasksIn(text), ...tasksIn(text).map(each => ({ kind: 'mark' as const, from: each.from, to: each.from + 6, style: 'strong' as const }))])).toBe(null)
    await settle(editor)
    expect(await boxes(editor).count()).toBe(seen)
    await clickBox(editor, 12)
    expect(await doc(editor)).toBe(turned.replace('- [ ] item 12', '- [x] item 12'))
    expect((await evil.heard()).length).toBe(61)
    // The last box is drawn once on screen
    await caretAt(editor, text.length)
    await editor.keyboard.press('ControlOrMeta+End')
    await until(async () => (await editor.locator('.editor:not([hidden]) .cm-line', { hasText: 'item 499' }).locator('.cm-hetu-task').count()) === 1)
  })
})
