// Steps the journeys share: each a person's action through main's input route, then agree, which waits until the
// action landed and every place showing a state agrees
import { mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Frame, Page } from 'playwright'
import { expect } from 'vitest'
import { frameOwner, pluginId } from '../../../api/ids.ts'
import { isAnyDraft, isKeptDraft } from '../../draft-files.ts'
import { heard, mark } from '../input.ts'
import { until, type Instance, type RunRecord } from '../instance.ts'
import { logged, type Logged } from '../log.ts'
import { agree, readState, viewRoot, type Agreed, type AgreeOptions, type State } from '../state.ts'

// A seed note in Inbox by its number
export const note = (n: number) => `Inbox/Inbox note ${String(n).padStart(2, '0')}.md`

const EDITOR = 'hetu://editor/'

export const current = (state: State) => state.editors.find(editor => editor.current)
export const tabOf = (state: State, instance: string | undefined) => state.tabs.find(tab => tab.instance === instance)
// The tabs of notes, by the instance ids the editors give them
export const noteTabs = (state: State) => state.tabs.filter(tab => state.editors.some(editor => editor.instance === tab.instance))
export const currentTab = (state: State) => tabOf(state, current(state)?.instance)?.text

export async function explorer(editor: Page): Promise<Frame> {
  const element = await editor.waitForSelector('iframe[data-hetu-owner="file-explorer"]', { state: 'attached' })
  const frame = await element.contentFrame()
  if (frame === null) throw new Error('the Files frame has no document')
  return frame
}

export async function filesRow(editor: Page, name: string) {
  const row = (await explorer(editor)).getByRole('treeitem', { name, exact: true })
  await until(async () => await row.count() === 1, `one Files row named ${name}`)
  return row
}

// The shown note's editor, what is on screen of it: the middle of a long note's whole text can lie past its edge
export const shownNote = (editor: Page) => editor.locator('[data-hetu-editor]:not([hidden])')

export const step = (instance: Instance, landed: AgreeOptions['landed']) => agree(instance, { landed })

// Two frames of the page: what is laid over a layout's places follows them by one
export const framesDrawn = (editor: Page) => editor.evaluate(() => new Promise<void>(done => { requestAnimationFrame(() => requestAnimationFrame(() => done())) }))

// The editor window's content, its size set as no hand can in a hidden window, and laid out at the size the window took.
// On Windows a frameless window past every display takes 16 by 8 px more than asked, so what it took over is taken off
// and asked again. A screen too small for the size still cuts it, so a caller with a limit to stand on one side of
// checks that side itself
export async function sizeWindow(instance: Instance, editor: Page, width: number, height: number): Promise<void> {
  const sizes = async () => ({
    content: await instance.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!.getContentSize().join('x')),
    page: await editor.evaluate(() => `${innerWidth}x${innerHeight}`),
  })
  await instance.app.evaluate(({ BrowserWindow }, [width, height]) => {
    const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!
    window.setContentSize(width, height)
    const [wide, high] = window.getContentSize() as [number, number]
    if (wide > width || high > height) window.setContentSize(width - Math.max(0, wide - width), height - Math.max(0, high - height))
  }, [width, height] as const)
  let read = await sizes()
  await until(async () => {
    read = await sizes()
    return read.page === read.content
  }, 'the page at the window\'s size').catch((error: unknown) => {
    throw new Error(`asked for a window of ${width}x${height}, its content took ${read.content} and its page is ${read.page}`, { cause: error })
  })
  instance.harnessed(`set the editor window's content size to ${read.content}, asked for ${width}x${height}`)
  await framesDrawn(editor)
}

// Opens the note at path from Files, each folder above it opened first by a click on its row. Its tab must say it is
// saved, or with unsaved that it isn't, for a note already open that comes to the front with its unsaved text
export async function openFromFiles(instance: Instance, editor: Page, note: string, { unsaved = false } = {}): Promise<Agreed> {
  const parts = note.slice(0, -'.md'.length).split('/')
  for (const [at, folder] of parts.slice(0, -1).entries()) {
    const above = parts.slice(0, at + 1).join('/')
    const state = await step(instance, () => true)
    if (state.files?.rows?.find(row => row.path === above)?.expanded === true) continue
    await instance.click(await filesRow(editor, folder))
    await step(instance, after => after.files?.rows?.find(row => row.path === above)?.expanded === true)
  }
  await instance.click(await filesRow(editor, parts.at(-1)!))
  return step(instance, state => currentTab(state) === (unsaved ? `${note} (unsaved)` : note))
}

// Where a read found focus when it should have been in the Files frame at files, and whether hetu took a frame's focus
// for a theft in this launch's log, null when that couldn't be read. A public log prints it, so it holds plugin ids and
// the phrases public-report.ts spells out alone
export function focusWords(state: State, files: string, log: readonly Logged[] | null): string {
  const editor = state.focus.main.find(window => window.url === EDITOR)
  const frame = editor?.focusedFrame
  const active = state.focus.pages.find(page => page.url === EDITOR)?.frames.find(each => each.url === EDITOR)?.active
  const inNote = state.editors.some(each => each.focused && each.current) ? 'in the note in front'
    : state.editors.some(each => each.focused) ? 'in a note not in front' : null
  const inPage = inNote ?? (active === 'span #title' ? 'on the note\'s title' : active === 'body' ? 'on nothing in it'
    : active == null ? 'which could not be read' : 'on another part of it')
  const owner = frame == null || !URL.canParse(frame) ? null : frameOwner(new URL(frame).hostname)
  const where = editor === undefined ? 'unknown, main names no editor window'
    : frame === null ? 'in no frame of the editor window'
      : frame === EDITOR ? `in the editor page ${inPage}`
        : frame === files ? `in Files for main and ${inNote ?? 'nowhere else'} for the page`
          : owner === null ? 'in a frame of no plugin' : `in ${owner === 'file-explorer' ? 'another' : 'a'} frame of ${owner}`
  const windows = state.focus.main.filter(window => window.focused).map(window => (window.url === EDITOR ? 'the editor window' : 'the trusted window'))
  const taken = [...new Set(log?.filter(record => record.event === 'frame.focus-taken')
    .map(({ plugin }) => (pluginId.safeParse(plugin).success ? plugin : 'no plugin')))]
  return `D-746: focus is ${where}, the system has it in ${windows.join(' and ') || 'no window of hetu'}, `
    + (log === null ? 'hetu\'s log could not be read' : `hetu logged ${taken.length === 0 ? 'no frame.focus-taken' : `frame.focus-taken for ${taken.join(', ')}`}`)
}

// What the note bar says on a tab whose note left its path
export const GONE_BAR = 'This note was moved or deleted, so this tab can\'t save it'

// A click in the shown note, then keys through main, landed once the note grew by them, so text the note held
// before never counts. A click puts the caret where it lands, atEnd then moves it to the note's end
export async function typeInNote(instance: Instance, editor: Page, text: string, { atEnd = false } = {}): Promise<State> {
  const held = current(await readState(instance))
  const before = held?.text
  if (before === undefined || before === null) throw new Error('no current note to type in')
  await instance.click(shownNote(editor))
  if (atEnd) await instance.press(editor, 'Mod+End')
  await instance.keys(editor, text)
  let read: State | undefined
  try {
    return await step(instance, state => {
      read = state
      return current(state)?.text?.length === before.length + text.length && current(state)!.text!.includes(text)
    })
  } catch (error) {
    const unread = String(error).startsWith('Error: a read failed: ') ? ', and the last read failed' : ''
    const landed = `the typed text did not land: ${landedWords(held!.instance, before, text, read)}${unread}`
    // Never thrown in place of what the wait found
    const focus = read === undefined ? null : await focusNow(instance, read).catch(() => null)
    throw new Error(focus === null ? landed : `${landed}; ${focus}`, { cause: error })
  }
}

// How much of typed the last read shows in the note it was typed into, which was before. A public log prints it, so it
// holds counts and the phrases public-report.ts spells out alone
function landedWords(into: string, before: string, typed: string, read: State | undefined): string {
  if (read === undefined) return 'no read of the note finished'
  const note = current(read)
  if (note !== undefined && note.instance !== into) return 'another note is in front'
  if (note === undefined || note.text === null) return 'the note could not be read'
  const grew = note.text.length - before.length
  if (note.text === before) return `none of ${typed.length} characters`
  if (grew === typed.length && note.text.includes(typed)) return `all ${typed.length} characters, but the wait gave up all the same`
  if (grew > 0 && grew < typed.length) return `the note grew by ${grew} of ${typed.length} characters`
  return `the note changed by ${grew} characters, not as the ${typed.length} typed`
}

async function focusNow(instance: Instance, read: State): Promise<string> {
  const frame = await (await instance.editor()).$('iframe[data-hetu-owner="file-explorer"]')
  const files = (await frame?.contentFrame())?.url() ?? ''
  return focusWords(read, files, await logged(instance.data).catch(() => null))
}

// The row of an owner's view carrying a note, wherever the view is drawn
export async function rowOf(editor: Page, owner: string, path: string) {
  const { root, framed } = await viewRoot(editor, owner)
  // A tree's rows carry the drawer's name for it, a frame's its plugin's
  return root.locator(framed ? `[data-hetu-note="${path}"]` : `[data-hetu-note-path="${path}"]`)
}

// A click in the one field of an owner's view, then text typed there through main, into the view's frame when it has one
export async function typeInView(instance: Instance, editor: Page, owner: string, text: string): Promise<void> {
  const { root, framed } = await viewRoot(editor, owner)
  await instance.click(root.locator('input'))
  if (!framed) return instance.keys(editor, text)
  const focused = async () => (await instance.focus()).main.find(window => window.url === 'hetu://editor/')?.focusedFrame
  const url = await root.evaluate(body => body.ownerDocument.URL)
  await until(async () => await focused() === url, `focus in ${owner}'s frame`)
  expect(await instance.frameKeys(text), `keys dropped before ${owner}'s frame`).toEqual([])
}

// Waits until main heard the key go down in the editor window since the mark, so an action whose effect is that nothing
// changes has reached hetu before agree holds
export async function heardKey(instance: Instance, since: number, key: string): Promise<void> {
  await until(async () => (await heard(instance.app, since, { url: 'hetu://editor/', kind: 'key' }))
    .some(each => each.type === 'keyDown' && each.key?.toLowerCase() === key.toLowerCase()), `main to hear ${key}`)
}
export const markInput = (instance: Instance) => mark(instance.app)

// shell.trashItem in main moves what it is handed into a bin in the instance's folder instead of the OS's Trash, so a
// delete leaves the machine's own Trash alone. Main calls it through the same shell object at each remove
export async function binned(instance: Instance): Promise<string> {
  const bin = path.join(instance.folder, 'bin')
  await mkdir(bin)
  await instance.app.evaluate(({ shell }, into) => {
    const { rename } = process.getBuiltinModule('node:fs/promises')
    const { basename, join } = process.getBuiltinModule('node:path')
    shell.trashItem = absolute => rename(absolute, join(into, basename(absolute)))
  }, bin)
  return bin
}

// The Files name box opened by its button, answering what it was filled with: a rename's holds the selected note's path
// less .md, a new note's the selected folder
export async function openNameBox(instance: Instance, editor: Page, button: 'New note' | 'Rename'): Promise<string> {
  const files = await explorer(editor)
  await instance.click(files.getByRole('button', { name: button, exact: true }))
  const box = files.getByRole('textbox', { name: 'Note path' })
  await until(() => box.isVisible(), `the ${button} box`)
  return box.inputValue()
}

// The name box opened, all it was filled with replaced by the path to and Enter pressed. Answers what it was filled with.
// What Enter did is for the caller to wait on, since a name that is taken changes nothing
export async function enterNotePath(instance: Instance, editor: Page, button: 'New note' | 'Rename', to: string): Promise<string> {
  const held = await openNameBox(instance, editor, button)
  expect(await instance.frameKeys([...Array<string>(held.length).fill('Backspace'), ...to, 'Enter'])).toEqual([])
  return held
}

export async function nameBoxClosed(editor: Page): Promise<void> {
  const files = await explorer(editor)
  await until(async () => !await files.getByRole('textbox', { name: 'Note path' }).isVisible(), 'the name box closed')
}

// Every write of a note into the folder of that name waits from now on, where main opens the file it writes the text
// into before the rename, until the function this answers is called
export async function holdWrites(instance: Instance, folder: string): Promise<() => Promise<void>> {
  await instance.app.evaluate((_electron, folder) => {
    const files = process.getBuiltinModule('node:fs/promises') as unknown as { open: (...args: unknown[]) => Promise<unknown> }
    const { basename, dirname } = process.getBuiltinModule('node:path')
    const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')
    const { promise, resolve } = Promise.withResolvers<void>()
    const open = files.open
    files.open = async (...args) => {
      if (args[1] === 'wx' && basename(dirname(String(args[0]))) === folder) await promise
      return open(...args)
    }
    syncBuiltinESMExports()
    Object.assign(globalThis, { tier0ReleaseWrites: resolve })
  }, folder)
  instance.harnessed(`held the writes of notes into ${folder}`)
  return () => instance.app.evaluate(() => (globalThis as unknown as { tier0ReleaseWrites: () => void }).tier0ReleaseWrites())
}

// Rename in Files on the selected note, whose path the box must hold. to is its new path less .md, a / moving it
export async function renameInFiles(instance: Instance, editor: Page, to: string): Promise<Agreed> {
  const from = (await readState(instance)).files?.rows?.find(row => row.selected)?.path
  const held = await enterNotePath(instance, editor, 'Rename', to)
  expect(`${held}.md`, 'the rename box\'s path').toBe(from)
  return step(instance, state => state.disk.files.includes(`${to}.md`))
}

// What the page calls the bin, by the system it runs on
const BIN = process.platform === 'darwin' ? 'Trash' : 'recycle bin'

// Delete in Files on the selected note and its question answered yes, which names the system's bin. Call binned first,
// so the note goes to the instance's own folder
export async function deleteInFiles(instance: Instance, editor: Page, note: string): Promise<Agreed> {
  const files = await explorer(editor)
  await instance.click(files.getByRole('button', { name: 'Delete', exact: true }))
  await instance.click(files.getByRole('alertdialog', { name: 'Delete' }).getByRole('button', { name: `Move to ${BIN}`, exact: true }))
  return step(instance, state => !state.disk.files.includes(note))
}

// ⌘S through main, landed once main heard it and landed holds, since a save of a saved note changes nothing to wait on
export async function saveNote(instance: Instance, editor: Page, landed: AgreeOptions['landed']): Promise<Agreed> {
  const since = await markInput(instance)
  await instance.press(editor, 'Mod+S')
  await heardKey(instance, since, 's')
  return step(instance, landed)
}

// The Views menu opened by its button
export async function openViewsMenu(instance: Instance, editor: Page): Promise<Agreed> {
  await instance.click(editor.getByRole('button', { name: 'Views', exact: true }))
  return step(instance, state => state.menu !== null)
}

// Escape in the open Views menu, which closes it and gives focus back to the note
export async function escapeViewsMenu(instance: Instance, editor: Page): Promise<Agreed> {
  await instance.press(editor, 'Escape')
  const closed = await step(instance, state => state.menu === null)
  expect(current(closed)?.focused).toBe(true)
  return closed
}

// The drafts the editor window keeps, each a JSON line naming its key and value, then the line's hash. draftsLeft is for
// a check that none is there, so it reads one still on its way too
export const draftsLeft = (instance: Instance) => drafts(instance, isAnyDraft)
export async function drafts(instance: Instance, counts = isKeptDraft): Promise<{ path: string, text: string, at: number }[]> {
  const space = path.join(instance.data, 'storage', 'window.editor')
  const names = (await readdir(space).catch(() => [])).filter(counts)
  const kept = []
  for (const name of names) {
    // A draft removed or replaced since the listing has no file under its name
    const line = await readFile(path.join(space, name), 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (line === null) continue
    const { value } = JSON.parse(line.split('\n')[0]!) as { value: { path: string, text: string, at: number } }
    kept.push({ path: value.path, text: value.text, at: value.at })
  }
  return kept
}

// ⌘Q through main as a person quits, then the record once the process has closed. Main may go down before the
// press's own call answers, which is the only failure let through
export async function quitWithKeys(instance: Instance, editor: Page): Promise<RunRecord> {
  await instance.press(editor, 'Mod+Q').catch((err: unknown) => {
    if (!/closed/i.test(String(err))) throw err
  })
  await instance.ended()
  return instance.quit()
}
