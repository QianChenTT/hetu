// The commands of tier 0's model-based test and the model they keep: the notes that should exist with their text, each
// open note's tab with its text, whether it is unsaved and whether its note is gone, the current tab, the row Files has
// selected and what went to the bin. A command plans from the model alone, so a sequence can be read without the app:
// what it says, the input it gives through the journeys' own steps and what it changes. Names are lower case, as two
// that differ only in case are one file on macOS and Windows, and no two notes share a name, as Files' rows are clicked
// by name
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import * as fc from 'fast-check'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import { CORE_ANSWER } from '../../waits.ts'
import { until, type Instance } from '../instance.ts'
import { agree, readState, type State } from '../state.ts'
import { current, deleteInFiles, enterNotePath, escapeViewsMenu, explorer, GONE_BAR, noteTabs, openFromFiles, openViewsMenu, renameInFiles, saveNote, shownNote, step, typeInNote } from './steps.ts'

export type Tab = { path: string, text: string, unsaved: boolean, gone: boolean }
// current is a place in tabs, which stand in the order opened. selected is a note's path. binned holds each deleted
// note's text by its file's name, the last one of that name
export type Model = { files: Record<string, string>, binned: Record<string, string>, tabs: Tab[], current: number | null, selected: string | null }
// bin is where binned moves what is deleted. signal ends the run, as the test's limit does
export type Real = { instance: Instance, editor: Page, bin: string, signal: AbortSignal }

export const SEED_NOTES: Readonly<Record<string, string>> = {
  'alpha.md': '# alpha\n\nbody alpha\n', 'beta.md': '# beta\n\nbody beta\n', 'Inbox/gamma.md': '# gamma\n\nbody gamma\n', 'Work/delta.md': '# delta\n\nbody delta\n',
}
const NAMES = ['alpha', 'beta', 'gamma', 'delta', 'kite', 'moss', 'reed', 'sage', 'fern', 'lime']
const FOLDERS = ['', 'Inbox/', 'Work/']
// Files' line on a name that exists
const TAKEN = 'That name is taken'

export const modelOf = (notes: Readonly<Record<string, string>>): Model => ({ files: { ...notes }, binned: {}, tabs: [], current: null, selected: null })

const folderOf = (note: string) => note.slice(0, note.lastIndexOf('/') + 1)
const nameOf = (note: string) => note.slice(folderOf(note).length, -'.md'.length)
const bare = (note: string) => note.slice(0, -'.md'.length)
const notesOf = (model: Model) => Object.keys(model.files).sort()
const currentOf = (model: Model) => model.current === null ? undefined : model.tabs[model.current]
// A path no note may be made or moved onto here: one a gone tab stands on, where the drafts and a later move could
// bring that tab back, which the model doesn't follow
const leftByATab = (model: Model, note: string) => model.tabs.some(tab => tab.gone && tab.path === note)
// Whether a note can be made at, or moved to, note: the name unused in any folder
const free = (model: Model, note: string) => !leftByATab(model, note) && !notesOf(model).some(each => nameOf(each) === nameOf(note))

// Every way hetu differs from the model in one read, each a line. The files' texts and the bin are read apart
export function differences(model: Model, state: State): string[] {
  const found: string[] = []
  const same = (what: string, hetu: unknown, wanted: unknown) => {
    if (JSON.stringify(hetu) !== JSON.stringify(wanted)) found.push(`${what}: hetu has ${JSON.stringify(hetu)}, the model ${JSON.stringify(wanted)}`)
  }
  const tabs = noteTabs(state)
  same('files on disk', state.disk.files, notesOf(model))
  same('note tabs', tabs.map(tab => tab.text), model.tabs.map(tab => `${tab.path}${tab.unsaved ? ' (unsaved)' : ''}`))
  same('tab texts', tabs.map(tab => state.editors.find(editor => editor.instance === tab.instance)?.text), model.tabs.map(tab => tab.text))
  same('current tab', tabs.findIndex(tab => tab.instance === current(state)?.instance), model.current ?? -1)
  same('selected in Files', state.files?.rows?.filter(row => row.selected).map(row => row.path), model.selected === null ? [] : [model.selected])
  // A gone note is all the commands here give the bar to say, so on any other tab it stays hidden
  if (currentOf(model)?.gone !== true) same('note bar', state.noteBar, null)
  else if (state.noteBar?.includes(GONE_BAR) !== true) same('note bar', state.noteBar, GONE_BAR)
  return found
}

const textsIn = async (folder: string, files: readonly string[]) =>
  Object.fromEntries(await Promise.all(files.map(async file => [file, await readFile(path.join(folder, file), 'utf8')] as const)))

// Waits until hetu agrees with itself and matches one of the models, then reads each note's file and the bin's. A
// failure's first line stays agree's own, which a public log may print, and the differences from the first model follow
async function awaitMatch({ instance, bin }: Real, ...models: [Model, ...Model[]]): Promise<void> {
  let matched = models[0]
  await agree(instance, {
    landed: state => {
      const found = models.find(model => differences(model, state).length === 0)
      matched = found ?? matched
      return found !== undefined
    },
    within: CORE_ANSWER,
  }).catch(async (err: unknown) => {
    const state = await readState(instance).catch(() => null)
    const found = state === null ? [] : differences(models[0], state)
    throw found.length === 0 ? err : new Error(`${(err as Error).message}\nthe model and hetu differ:\n${found.join('\n')}`, { cause: err })
  })
  expect(await textsIn(instance.notes, notesOf(matched)), 'the notes\' files').toEqual(matched.files)
  expect(await textsIn(bin, await readdir(bin)), 'the bin').toEqual(matched.binned)
}

// One command as planned on a model: act gives the input, change makes the model what hetu should show after it
export type Plan = { says: string, act: (real: Real) => Promise<unknown>, change: (model: Model) => void }
export type Planner = (model: Readonly<Model>) => Plan | null

const picked = <T>(items: readonly T[], pick: number) => items.length === 0 ? undefined : items[pick % items.length]

function show(model: Model, note: string): void {
  const held = model.tabs.findIndex(tab => tab.path === note && !tab.gone)
  model.current = held !== -1 ? held : model.tabs.push({ path: note, text: model.files[note]!, unsaved: false, gone: false }) - 1
  model.selected = note
}

const open = (pick: number): Planner => model => {
  const note = picked(notesOf(model), pick)
  if (note === undefined) return null
  const unsaved = model.tabs.some(tab => tab.path === note && !tab.gone && tab.unsaved)
  return { says: `open ${note}`, act: ({ instance, editor }) => openFromFiles(instance, editor, note, { unsaved }), change: after => show(after, note) }
}

const type = (word: string): Planner => model => {
  if (model.current === null) return null
  return {
    says: `type ${JSON.stringify(word)} at the end`,
    act: ({ instance, editor }) => typeInNote(instance, editor, word, { atEnd: true }),
    change: after => {
      const tab = currentOf(after)!
      tab.text += word
      tab.unsaved = true
    },
  }
}

// A gone tab never saves
const save: Planner = model => {
  if (model.current === null) return null
  return {
    says: 'save',
    act: ({ instance, editor }) => saveNote(instance, editor, () => true),
    change: after => {
      const tab = currentOf(after)!
      if (tab.gone) return
      after.files[tab.path] = tab.text
      tab.unsaved = false
    },
  }
}

// Files moves the selected note: its tab follows with its text, saved or not
function moved(model: Model, from: string, to: string): void {
  model.files[to] = model.files[from]!
  delete model.files[from]
  for (const tab of model.tabs) if (tab.path === from && !tab.gone) tab.path = to
  model.selected = to
}

const nameBoxClosed = async (editor: Page) => {
  const files = await explorer(editor)
  await until(async () => !await files.getByRole('textbox', { name: 'Note path' }).isVisible(), 'the name box closed')
}

// A name that is taken is refused: the box says so, Escape closes it and nothing changes
async function refused({ instance, editor }: Real, button: 'New note' | 'Rename', to: string): Promise<void> {
  await enterNotePath(instance, editor, button, bare(to))
  const files = await explorer(editor)
  await until(() => files.getByText(TAKEN).isVisible(), `Files to say ${TAKEN}`)
  expect(await instance.frameKeys(['Escape'])).toEqual([])
  await nameBoxClosed(editor)
}

const changePath = (says: string, from: string, to: string): Plan => ({
  says: `${says} ${from} to ${to}`,
  act: ({ instance, editor }) => renameInFiles(instance, editor, bare(to)),
  change: after => moved(after, from, to),
})

// A new name for the selected note in its folder
const rename = (name: string): Planner => model => {
  const from = model.selected
  if (from === null) return null
  const to = `${folderOf(from)}${name}.md`
  if (to === from) return null
  if (to in model.files) return { says: `rename ${from} to ${to}, a name taken`, act: real => refused(real, 'Rename', to), change: () => {} }
  return free(model, to) ? changePath('rename', from, to) : null
}

// The selected note into another folder under its own name
const move = (folder: string): Planner => model => {
  const from = model.selected
  if (from === null) return null
  const to = `${folder}${nameOf(from)}.md`
  return to === from || leftByATab(model, to) ? null : changePath('move', from, to)
}

const remove: Planner = model => {
  const note = model.selected
  if (note === null) return null
  return {
    says: `delete ${note}`,
    act: ({ instance, editor }) => deleteInFiles(instance, editor, note),
    change: after => {
      after.binned[path.basename(note)] = after.files[note]!
      delete after.files[note]
      for (const tab of after.tabs) if (tab.path === note) tab.gone = true
      after.selected = null
    },
  }
}

// A new note is written empty and selected. Files opens it only when its answer came within OPEN_WITHIN_MS of the Enter,
// so whether it is open is the machine's speed. Either is checked in full, then the note is opened from its row, which
// leaves one state, so what follows is the same on a slow machine
const make = (folder: string, name: string): Planner => model => {
  const note = `${folder}${name}.md`
  if (note in model.files) return { says: `new note ${note}, a name taken`, act: real => refused(real, 'New note', note), change: () => {} }
  if (!free(model, note)) return null
  const written: Model = structuredClone(model)
  written.files[note] = ''
  written.selected = note
  const opened = structuredClone(written)
  show(opened, note)
  return {
    says: `new note ${note} and open it`,
    act: async real => {
      const { instance, editor } = real
      await enterNotePath(instance, editor, 'New note', bare(note))
      await nameBoxClosed(editor)
      await awaitMatch(real, written, opened)
      await openFromFiles(instance, editor, note)
    },
    change: after => Object.assign(after, opened),
  }
}

// The Views menu opened from the note and closed by Escape, focus going back to the note
const menu: Planner = model => {
  if (model.current === null) return null
  return {
    says: 'open the Views menu and Escape',
    act: async ({ instance, editor }) => {
      await instance.click(shownNote(editor))
      await openViewsMenu(instance, editor)
      await escapeViewsMenu(instance, editor)
    },
    change: () => {},
  }
}

// Real text opened from the note, showing the tab's text, and closed by Escape, focus going back to the note
const realText: Planner = model => {
  const tab = currentOf(model)
  if (tab === undefined) return null
  const { text } = tab
  return {
    says: 'open Real text and Escape',
    act: async ({ instance, editor }) => {
      const dialog = editor.getByRole('dialog', { name: 'Real text' })
      await instance.click(shownNote(editor))
      await instance.press(editor, 'Mod+/')
      await until(() => dialog.isVisible(), 'Real text')
      await until(async () => await dialog.locator('pre').textContent() === text, 'Real text to show the tab\'s text')
      await step(instance, () => true)
      await instance.press(editor, 'Escape')
      await until(async () => !await dialog.isVisible(), 'Real text closed')
      await step(instance, state => current(state)?.focused === true)
    },
    change: () => {},
  }
}

// A planned command run: its input, then hetu matched against the model after it. None starts once the run was ended,
// so its instance quits
class Command implements fc.AsyncCommand<Model, Real> {
  private readonly planner: Planner
  private said = 'skipped'
  constructor(planner: Planner) {
    this.planner = planner
  }

  check = (model: Readonly<Model>) => this.planner(model) !== null

  async run(model: Model, real: Real): Promise<void> {
    real.signal.throwIfAborted()
    const plan = this.planner(model)!
    this.said = plan.says
    await plan.act(real)
    plan.change(model)
    await awaitMatch(real, model)
  }

  toString = () => this.said
}

const command = <T>(values: fc.Arbitrary<T>, planner: (value: T) => Planner) => values.map(value => new Command(planner(value)))
const pick = fc.nat({ max: 99 })
const word = fc.constantFrom('ab ', 'cd ', 'ef ')
const name = fc.constantFrom(...NAMES)
const folder = fc.constantFrom(...FOLDERS)

// Opens, types and saves stand twice, as the rest act on what they leave
export const commandArbitraries = [
  command(pick, open), command(pick, open), command(word, type), command(word, type), command(fc.constant(save), each => each), command(fc.constant(save), each => each),
  command(name, rename), command(folder, move), command(fc.constant(remove), each => each), command(fc.tuple(folder, name), ([at, called]) => make(at, called)),
  command(fc.constant(menu), each => each), command(fc.constant(realText), each => each),
]
