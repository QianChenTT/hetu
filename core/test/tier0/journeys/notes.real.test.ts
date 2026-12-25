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
import { OPEN_GRACE_MS } from '../../../api/ui-limits.ts'
import { SETTLED } from '../../waits.ts'
import { current, currentTab, explorer, escapeViewsMenu, filesRow, focusWords, heardKey, holdWrites, markInput, nameBoxClosed, note, noteTabs, openFromFiles, openNameBox, openViewsMenu, rowOf, saveNote, shownNote, step, typeInNote, typeInView } from './steps.ts'

const WELCOME = 'Welcome.md'
const CAFE = 'Inbox/Café notes — résumé.md'
const LAUNCH = 'Inbox/🚀 Launch ideas.md'
// The seed's one note holding the word Migrated, a path with a space (sealed F10, T-87)
const README = 'README notes.md'
const INBOX_1 = note(1)
const T3 = 'Inbox/T3 note.md'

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

// New note in Files beside the first note in Inbox, which is in front, the write of it held past the time hetu counts the
// Enter behind it. Answers what lets the write go
async function heldNewNote(instance: Instance, editor: Page): Promise<() => Promise<void>> {
  await openFromFiles(instance, editor, note(1))
  expect(await openNameBox(instance, editor, 'New note')).toBe('Inbox/')
  const release = await holdWrites(instance, 'Inbox')
  expect(await instance.frameKeys([...'T3 note', 'Enter'])).toEqual([])
  await new Promise(resolve => setTimeout(resolve, OPEN_GRACE_MS + 100))
  const held = await step(instance, state => currentTab(state) === note(1))
  expect(held.disk.files).not.toContain(T3)
  expect(noteTabs(held).map(tab => tab.text)).toEqual([note(1)])
  return release
}

describe('a note\'s life on the driven build', () => {
  it('opens three notes, reopens one in its own tab and leaves focus in Files after each open', async context => {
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

  // EP-23.25: a machine that stalls between a press in Files and what the editor page hears of it. The page asks main
  // for its last press before it takes a frame's focus for a theft, and gives focus back should the answer come late, so
  // main's words may come at any pace, held here all alike as a stall holds them. Focus that comes past the 500 ms a press counts goes to the note's title, where the
  // text and Delete meant for Files change no note
  it.for([
    { stalled: 'Files takes the press 600 ms late', files: 600, main: 0 },
    { stalled: 'main tells the page 80 ms late', files: 0, main: 80 },
  ])('keeps focus out of the note after the first open when $stalled', async ({ files, main }, context) => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await step(instance, state => (state.files?.rows?.length ?? 0) > 0)
    await (await explorer(editor)).evaluate(ms => window.addEventListener('mousedown', () => {
      const end = Date.now() + ms
      while (Date.now() < end) { /* Files' thread held */ }
    }, { capture: true, once: true }), files)
    await instance.app.evaluate(({ webContents }, ms) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const send = contents.send.bind(contents)
      contents.send = (channel, ...args) => {
        if (ms > 0) setTimeout(() => { if (!contents.isDestroyed()) send(channel, ...args) }, ms)
        else send(channel, ...args)
      }
    }, main)
    const opened = await openFromFiles(instance, editor, WELCOME)
    if (files === 0) {
      await focusStaysInFiles(instance, editor, opened)
      await instance.quit()
      return
    }
    const text = current(opened)!.text
    await instance.frameKeys(['x', 'Delete'])
    const typed = await readState(instance)
    expect(typed.editors.filter(each => each.focused), focusWords(typed, (await explorer(editor)).url(), null)).toEqual([])
    expect(current(typed)!.text).toBe(text)
    await instance.quit()
  })

  // Search reads every note once it starts, so its hit is waited for past agree's few seconds. The hit's row opens the
  // note to the front as the human's open
  it('finds a note whose path has a space in Search and opens it from its row', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await step(instance, state => (state.files?.rows?.length ?? 0) > 0)
    await viewInFront(instance, editor, 'search')
    await typeInView(instance, editor, 'search', 'Migrated')
    const hits = async () => viewOf(await readState(instance), 'search')?.notes ?? []
    await until(async () => (await hits()).length > 0, 'a hit for Migrated', SETTLED).catch(async () => {
      throw new Error(`Search found nothing for Migrated, which ${README} holds. It shows: ${viewOf(await readState(instance), 'search')?.lines.join(' / ')}`)
    })
    const found = await step(instance, state => viewOf(state, 'search')?.lines.includes('1 note') === true)
    expect(viewOf(found, 'search')?.notes).toEqual([README])
    await instance.click(await rowOf(editor, 'search', README))
    const opened = await step(instance, state => currentTab(state) === README)
    expect(opened.title).toBe(README)
    expect(current(opened)?.text).toContain('Migrated from Obsidian')
    await instance.quit()
  })

  // X1's links half: a note opened from a Links row comes to the front as the human's open, not behind the note in front
  it('opens a note to the front from its row in Links', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, WELCOME)
    await viewInFront(instance, editor, 'links')
    await step(instance, state => viewOf(state, 'links')?.notes.includes(INBOX_1) === true)
    await instance.click((await rowOf(editor, 'links', INBOX_1)).first())
    const opened = await step(instance, state => currentTab(state) === INBOX_1)
    expect(opened.title).toBe(INBOX_1)
    expect(noteTabs(opened).map(tab => tab.text)).toEqual([WELCOME, INBOX_1])
    expect(current(opened)?.shown).toBe(true)
    await instance.quit()
  })

  it('types into a note and saves it with ⌘S through main', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const before = (await openFromFiles(instance, editor, note(2))).disk.texts[note(2)]
    const typed = await typeInNote(instance, editor, 'SAVED1 ')
    expect(typed.title).toBe(`${note(2)} (unsaved)`)
    await osShows(instance, 'Inbox note 02 - hetu', true)
    expect(typed.disk.texts[note(2)]).toBe(before)
    const saved = await saveNote(instance, editor, state => state.disk.texts[note(2)]?.includes('SAVED1 ') === true)
    expect(saved.title).toBe(note(2))
    await osShows(instance, 'Inbox note 02 - hetu', false)
    expect(saved.disk.texts[note(2)]).toBe(current(saved)?.text)
    await instance.quit()
  })

  it('creates a new note from Files and types next', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(1))
    const first = await readFile(path.join(instance.notes, note(1)), 'utf8')
    // Typed after the folder the box is filled with, as a person does
    expect(await openNameBox(instance, editor, 'New note')).toBe('Inbox/')
    expect(await instance.frameKeys('T3 note')).toEqual([])
    const asked = performance.now()
    expect(await instance.frameKeys(['Enter'])).toEqual([])
    await nameBoxClosed(editor)
    const took = performance.now() - asked
    // Main let every key go to the frame with focus, which is where they end
    expect(await instance.frameKeys('XYZ')).toEqual([])
    const after = await step(instance, state => state.disk.files.includes(T3) && noteTabs(state).length === 2)
    expect(await readFile(path.join(instance.notes, T3), 'utf8')).toBe('')
    expect(await readFile(path.join(instance.notes, note(1)), 'utf8')).toBe(first)
    expect(after.editors.filter(each => each.text?.includes('XYZ'))).toEqual([])
    // T-3: a new note always opens. A machine too slow for hetu to count the Enter has it behind, as the next test holds
    expect(noteTabs(after).map(tab => tab.text), 'T-3').toEqual([note(1), T3])
    if (took < OPEN_GRACE_MS) expect(currentTab(after), 'T-3').toBe(T3)
    await focusStaysInFiles(instance, editor, after)
    await instance.quit()
  })

  // T-3: hetu no longer counts the Enter as the human's by then, so the note in front stays there
  it('opens a new note whose write is slow behind the note in front, one Enter in Files from it', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const release = await heldNewNote(instance, editor)
    await release()
    const opened = await step(instance, state => noteTabs(state).length === 2 && state.files?.rows?.find(row => row.selected)?.path === T3)
    expect(noteTabs(opened).map(tab => tab.text), 'T-3').toEqual([note(1), T3])
    expect(currentTab(opened), 'T-3').toBe(note(1))
    await focusStaysInFiles(instance, editor, opened)
    expect(await instance.frameKeys(['Enter'])).toEqual([])
    const front = await step(instance, state => currentTab(state) === T3)
    expect(noteTabs(front).map(tab => tab.text)).toEqual([note(1), T3])
    await instance.quit()
  })

  it('opens no new note whose write is slow once the person opened another meanwhile', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const release = await heldNewNote(instance, editor)
    await instance.click(await filesRow(editor, path.basename(note(2), '.md')))
    await step(instance, state => currentTab(state) === note(2))
    await release()
    await nameBoxClosed(editor)
    // Held as long as agree holds a state, past the OPEN_HOLD_MS an open with no press behind it waits
    const after = await step(instance, state => state.disk.files.includes(T3) && currentTab(state) === note(2))
    expect(noteTabs(after).map(tab => tab.text), 'T-3').toEqual([note(1), note(2)])
    await focusStaysInFiles(instance, editor, after)
    await instance.quit()
  })

  it('closes the Views menu with Escape and gives focus back to the note', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(3))
    await typeInNote(instance, editor, 'A')
    await openViewsMenu(instance, editor)
    await escapeViewsMenu(instance, editor)
    await keysLand(instance, editor, 'B')
    await instance.quit()
  })

  it('closes Real text with Escape and gives focus back to the note', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const raw = editor.getByRole('combobox', { name: 'Written last' })
    await openFromFiles(instance, editor, LAUNCH)
    await typeInNote(instance, editor, 'R')
    await instance.press(editor, 'Mod+/')
    await until(() => raw.isVisible(), 'Real text')
    await step(instance, () => true)
    await instance.press(editor, 'Escape')
    const closed = await step(instance, state => current(state)?.focused === true)
    expect(await raw.isVisible()).toBe(false)
    expect(closed.editors.filter(each => each.focused).map(each => each.instance)).toEqual([current(closed)?.instance])
    await keysLand(instance, editor, 'S')
    await instance.quit()
  })

  it('opens Real text by its key in place of the open Views menu (T-52)', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const raw = editor.getByRole('combobox', { name: 'Written last' })
    await openFromFiles(instance, editor, LAUNCH)
    await openViewsMenu(instance, editor)
    await instance.press(editor, 'Mod+/')
    await until(() => raw.isVisible(), 'Real text')
    expect((await step(instance, () => true)).menu, 'T-52').toBeNull()
    await instance.press(editor, 'Escape')
    await until(async () => !(await raw.isVisible()), 'Real text closed')
    await step(instance, state => state.menu === null)
    await instance.quit()
  })

  // The menu starts below the bar, so its Real text button takes the press
  it('opens Real text by its button in place of the open Views menu (T-52)', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const raw = editor.getByRole('combobox', { name: 'Written last' })
    await openFromFiles(instance, editor, LAUNCH)
    await openViewsMenu(instance, editor)
    await instance.click(editor.getByRole('button', { name: 'Real text', exact: true }))
    await until(() => raw.isVisible(), 'Real text')
    expect((await step(instance, () => true)).menu, 'T-52').toBeNull()
    await instance.press(editor, 'Escape')
    await until(async () => !(await raw.isVisible()), 'Real text closed')
    await step(instance, state => state.menu === null)
    await instance.quit()
  })

  // T-53 is gone with the popover (D-902): Marks opens hidden-marks' settings as a view in a column, which Escape and a
  // click outside leave open as they leave any view, and Marks again shuts
  it('opens the Marks settings as a view that Escape and a click outside leave open, shut by Marks again (T-53)', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, LAUNCH)
    const marks = editor.getByRole('button', { name: 'Marks', exact: true })
    const choice = editor.getByRole('checkbox', { name: 'Code fences' })
    await instance.click(marks)
    await until(() => choice.isVisible(), 'the Marks settings view')
    expect(await editor.locator('#editors .hetu-surface').filter({ has: choice }).count(), 'the settings in a view').toBe(1)
    await step(instance, () => true)
    const since = await markInput(instance)
    await instance.press(editor, 'Escape')
    await heardKey(instance, since, 'Escape')
    await step(instance, () => true)
    expect(await choice.isVisible(), 'the view after Escape').toBe(true)
    // The click checks main heard its press and release and the note got both
    await instance.click(shownNote(editor))
    await step(instance, () => true)
    expect(await choice.isVisible(), 'the view after a click outside').toBe(true)
    await instance.click(marks)
    await until(async () => !(await choice.isVisible()), 'the Marks settings view shut')
    await step(instance, () => true)
    await instance.quit()
  })

  it('gives focus to a note whose tab was clicked, the next key landing in it (T-16)', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(8))
    await typeInNote(instance, editor, 'K')
    const both = await openFromFiles(instance, editor, note(9))
    const first = noteTabs(both).find(tab => tab.text.startsWith(note(8)))!.instance
    await instance.click(editor.locator(`[data-hetu-tab="${first}"]`))
    const clicked = await step(instance, state => current(state)?.instance === first)
    expect(clicked.editors.filter(each => each.focused).map(each => each.instance), 'T-16').toEqual([first])
    const landed = await keysLand(instance, editor, 'Q')
    const others = (state: State) => state.editors.filter(each => each.instance !== first).map(each => each.text)
    expect(current(landed)?.instance, 'T-16').toBe(first)
    expect(others(landed), 'T-16').toEqual(others(clicked))
    await instance.quit()
  })
})
