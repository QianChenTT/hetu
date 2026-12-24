// The commands of tier 0's model-based test and the model they keep: the notes that should exist with their text, each
// open note's tab with its text, whether it is unsaved and whether its note is gone, the current tab and the row Files
// has selected. A command plans from the model alone, so a sequence can be read without the app: what it says, the
// input it gives through the journeys' own steps and what it changes. Names are lower case, as two that differ only in
// case are one file on macOS and Windows, and no two notes share a name, as Files' rows are clicked by name
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import * as fc from 'fast-check'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import { CORE_ANSWER } from '../../waits.ts'
import { until, type Instance } from '../instance.ts'
import { agree, readState, type State } from '../state.ts'
import { current, deleteInFiles, explorer, newNoteInFiles, noteTabs, openFromFiles, renameInFiles, saveNote, shownNote, step, typeInNote, typeName } from './steps.ts'

export type Tab = { path: string, text: string, unsaved: boolean, gone: boolean }
// current is a place in tabs, which stand in the order opened. selected is a note's path
export type Model = { files: Record<string, string>, tabs: Tab[], current: number | null, selected: string | null }
export type Real = { instance: Instance, editor: Page }

export const SEED_NOTES: Readonly<Record<string, string>> = {
  'alpha.md': '# alpha\n\nbody alpha\n', 'beta.md': '# beta\n\nbody beta\n', 'Inbox/gamma.md': '# gamma\n\nbody gamma\n', 'Work/delta.md': '# delta\n\nbody delta\n',
}
const NAMES = ['alpha', 'beta', 'gamma', 'delta', 'kite', 'moss', 'reed', 'sage', 'fern', 'lime']
const FOLDERS = ['', 'Inbox/', 'Work/']
// What the note bar says on a tab whose note left its path, and Files' line on a name that exists
const GONE_BAR = 'This note was moved or deleted, so this tab can\'t save it'
const TAKEN = 'That name is taken'

export const modelOf = (notes: Readonly<Record<string, string>>): Model => ({ files: { ...notes }, tabs: [], current: null, selected: null })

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

// Every way hetu differs from the model in one read, each a line. The files' texts are read apart
export function differences(model: Model, state: State): string[] {
  const found: string[] = []
  const same = (what: string, hetu: unknown, wanted: unknown) => {
    if (JSON.stringify(hetu) !== JSON.stringify(wanted)) found.push(`${what}: hetu has ${JSON.stringify(hetu)}, the model ${JSON.stringify(wanted)}`)
  }
  const tabs = noteTabs(state)
  same('notes on disk', state.disk.files.filter(file => file.endsWith('.md')), notesOf(model))
  same('note tabs', tabs.map(tab => tab.text), model.tabs.map(tab => `${tab.path}${tab.unsaved ? ' (unsaved)' : ''}`))
  same('tab texts', tabs.map(tab => state.editors.find(editor => editor.instance === tab.instance)?.text), model.tabs.map(tab => tab.text))
  same('current tab', tabs.findIndex(tab => tab.instance === current(state)?.instance), model.current ?? -1)
  same('selected in Files', state.files?.rows?.filter(row => row.selected).map(row => row.path), model.selected === null ? [] : [model.selected])
  same('note bar says the note is gone', state.noteBar?.includes(GONE_BAR) === true, currentOf(model)?.gone === true)
  return found
}

// Waits until hetu agrees with itself and matches one of the models, answering which, then reads each note's file
async function matches({ instance }: Real, ...models: Model[]): Promise<Model> {
  let matched: Model | undefined
  await agree(instance, { landed: state => (matched = models.find(model => differences(model, state).length === 0)) !== undefined, within: CORE_ANSWER }).catch(async (err: unknown) => {
    const found = differences(models[0]!, await readState(instance))
    throw found.length === 0 ? err : new Error(`the model and hetu differ:\n${found.join('\n')}`, { cause: err })
  })
  const texts = await Promise.all(notesOf(matched!).map(async note => [note, await readFile(path.join(instance.notes, note), 'utf8')]))
  expect(Object.fromEntries(texts), 'the notes\' files').toEqual(Object.fromEntries(notesOf(matched!).map(note => [note, matched!.files[note]])))
  return matched!
}

// One command as planned on a model: act gives the input, then changes the model to what hetu should show after it
export type Plan = { says: string, act?: (real: Real) => Promise<unknown>, then: (model: Model) => void, or?: (model: Model) => void }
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
  return { says: `open ${note}`, act: ({ instance, editor }) => openFromFiles(instance, editor, note), then: after => show(after, note) }
}

const type = (word: string): Planner => model => {
  if (model.current === null) return null
  return {
    says: `type ${JSON.stringify(word)} at the end`,
    act: ({ instance, editor }) => typeInNote(instance, editor, word, { atEnd: true }),
    then: after => {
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
    then: after => {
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

// A name that is taken is refused: the box says so, Escape closes it and nothing changes
async function refused({ instance, editor }: Real, button: 'New note' | 'Rename', to: string): Promise<void> {
  await typeName(instance, editor, button, bare(to))
  const files = await explorer(editor)
  await until(() => files.getByText(TAKEN).isVisible(), `Files to say ${TAKEN}`)
  expect(await instance.frameKeys(['Escape'])).toEqual([])
  await until(async () => !await files.getByRole('textbox', { name: 'Note path' }).isVisible(), 'the name box closed')
}

const changePath = (says: string, from: string, to: string): Plan => ({
  says: `${says} ${from} to ${to}`,
  act: ({ instance, editor }) => renameInFiles(instance, editor, bare(to)),
  then: after => moved(after, from, to),
})

// A new name for the selected note in its folder
const rename = (name: string): Planner => model => {
  const from = model.selected
  if (from === null) return null
  const to = `${folderOf(from)}${name}.md`
  if (to === from) return null
  if (to in model.files) return { says: `rename ${from} to ${to}, a name taken`, act: real => refused(real, 'Rename', to), then: () => {} }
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
    then: after => {
      delete after.files[note]
      for (const tab of after.tabs) if (tab.path === note) tab.gone = true
      after.selected = null
    },
  }
}

// A new note is written empty and selected, not opened (T-3). Whether it opens hangs on how fast the answer comes back
// after the press (file-explorer's OPEN_WITHIN_MS), so both are taken
const make = (folder: string, name: string): Planner => model => {
  const note = `${folder}${name}.md`
  if (note in model.files) return { says: `new note ${note}, a name taken`, act: real => refused(real, 'New note', note), then: () => {} }
  if (!free(model, note)) return null
  const written = (after: Model) => {
    after.files[note] = ''
    after.selected = note
  }
  return {
    says: `new note ${note}`,
    act: ({ instance, editor }) => newNoteInFiles(instance, editor, bare(note)),
    then: written,
    or: after => {
      written(after)
      show(after, note)
    },
  }
}

// The Views menu opened from the note and closed by Escape, focus going back to the note
const menu: Planner = model => {
  if (model.current === null) return null
  return {
    says: 'open the Views menu and Escape',
    act: async ({ instance, editor }) => {
      await instance.click(shownNote(editor))
      await instance.click(editor.getByRole('button', { name: 'Views', exact: true }))
      await step(instance, state => state.menu !== null)
      await instance.press(editor, 'Escape')
      await step(instance, state => state.menu === null && current(state)?.focused === true)
    },
    then: () => {},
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
    then: () => {},
  }
}

// A planned command run: its input, then hetu matched against the model after it
class Command implements fc.AsyncCommand<Model, Real> {
  private readonly planner: Planner
  private said = 'skipped'
  constructor(planner: Planner) {
    this.planner = planner
  }

  check = (model: Readonly<Model>) => this.planner(model) !== null

  async run(model: Model, real: Real): Promise<void> {
    const plan = this.planner(model)!
    this.said = plan.says
    await plan.act?.(real)
    const after = structuredClone(model)
    plan.then(after)
    const other = plan.or === undefined ? undefined : structuredClone(model)
    if (other !== undefined) plan.or!(other)
    Object.assign(model, await matches(real, after, ...other === undefined ? [] : [other]))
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
