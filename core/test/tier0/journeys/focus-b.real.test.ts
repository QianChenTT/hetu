// A note's life on the driven build with the shipped plugins and the seed's notes: every click and key through main's
// input route and agree after every step. A pin holds a known defect as it behaves today, one row to an it, named in
// its message, so it goes red once that defect is fixed and is then turned into the check the fix makes true
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { start, until, type Instance } from '../instance.ts'
import { logged } from '../log.ts'
import { readState, type State } from '../state.ts'
import { SETTLED } from '../../waits.ts'
import { current, currentTab, explorer, escapeViewsMenu, focusWords, heardKey, markInput, note, noteTabs, openFromFiles, openNameBox, openViewsMenu, rowOf, saveNote, shownNote, step, typeInNote, typeInView } from './steps.ts'

const WELCOME = 'Welcome.md'
const CAFE = 'Inbox/Café notes — résumé.md'
const LAUNCH = 'Inbox/🚀 Launch ideas.md'
// The seed's one note holding the word Migrated, a path with a space (sealed F10, T-87)
const README = 'README notes.md'
const INBOX_1 = note(1)

// A drawer view brought to the front by a click on its tab, as views share a column
async function viewInFront(instance: Instance, editor: Page, owner: string): Promise<State> {
  const tab = (await readState(instance)).tabs.find(each => each.text.startsWith(`${owner} · `))
  if (tab === undefined) throw new Error(`no ${owner} tab in the drawer`)
  await instance.click(editor.locator(`[data-hetu-tab="${tab.instance}"]`))
  return step(instance, state => state.drawer.some(view => view.owner === owner && view.shown && view.lines.length > 0))
}
const viewOf = (state: State, owner: string) => state.drawer.find(view => view.owner === owner)

// D-746 (AJ20 parked): after an open licensed by a press in a frame, focus stays in that frame, the note in front
// without it, so typing never follows into the note
async function focusStaysInFiles(instance: Instance, editor: Page, state: State) {
  const files = (await explorer(editor)).url()
  const frame = state.focus.main.find(window => window.url === 'hetu://editor/')?.focusedFrame
  const inNotes = state.editors.filter(each => each.focused)
  // A log that can't be read is said beside where focus was, never thrown in place of it
  const words = frame === files && inNotes.length === 0 ? 'D-746' : focusWords(state, files, await logged(instance.data).catch(() => null))
  expect(frame, words).toBe(files)
  expect(inNotes, words).toEqual([])
}

// What the OS shows of the editor window: its title and the edited dot, which only macOS keeps
const osWindow = (instance: Instance) => instance.app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!
  return { title: window.getTitle(), edited: window.isDocumentEdited() }
})
const osShows = (instance: Instance, title: string, unsaved: boolean) => until(async () => {
  const { title: shown, edited } = await osWindow(instance)
  return shown === title && edited === (unsaved && process.platform === 'darwin')
}, `the window titled ${title}`)

// Keys through main into the page with focus, landed once the current note grew by them
async function keysLand(instance: Instance, editor: Page, text: string): Promise<State> {
  const before = current(await readState(instance))!.text!
  await instance.keys(editor, text)
  return step(instance, state => current(state)?.text === undefined ? false : current(state)!.text!.length === before.length + text.length)
}

describe('a note\'s life on the driven build', () => {
  it.for(Array.from({ length: 12 }, (_, round) => [[8, 4, 1, 1, 4, 8][round % 6]!, round]))('%i gits at once, round %i: focus stays in Files', async ([blobs], context) => {
    process.env.HETU_DIAG_BLOBS = String(blobs)
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await step(instance, state => (state.files?.rows?.length ?? 0) > 0)
    for (const [at, path] of [WELCOME, CAFE, LAUNCH].entries()) {
      const opened = await openFromFiles(instance, editor, path)
      expect(noteTabs(opened).map(tab => tab.text)).toEqual([WELCOME, CAFE, LAUNCH].slice(0, at + 1))
      await focusStaysInFiles(instance, editor, opened)
    }
    const again = await openFromFiles(instance, editor, WELCOME)
    expect(noteTabs(again).map(tab => tab.text)).toEqual([WELCOME, CAFE, LAUNCH])
    expect(again.title).toBe(WELCOME)
    await focusStaysInFiles(instance, editor, again)
    await instance.quit()
  })
})
