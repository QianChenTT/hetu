// The replay set: past faults planted again on a throwaway copy, so tier 0's recall on them can be counted. A fault is
// planted by reverting its fix commits, by a patch kept here or by edits, each naming the one place in a file it changes,
// which holds while the lines around it move, in hetu or in a copy of the plugins checkout.
// expected names the tier 0 files thought to catch it, read against what the replay saw, never used to pick tests
import path from 'node:path'
import type { KnownRed } from './outcome.ts'

export type Repo = 'hetu' | 'plugins'
// A revert takes each commit's change back in the order listed, newest first, limited to paths when given
export type Plant =
  | { repo: Repo, revert: string, paths?: string[] }
  | { repo: Repo, patch: string }
  | { repo: Repo, file: string, find: string | RegExp, replace: string }

export type Fault = {
  name: string
  // The triage or bug id it came from
  id: string
  plants: Plant[]
  what: string
  expected: string[]
  // The tier 0 files run on it, every real test when not given. A fault only a later step's files can catch names
  // the step, run with --ref on a branch that has it
  tests?: string[]
  needs?: string
}

export const patchFile = (patch: string) => path.join(import.meta.dirname, patch)

export const faults: readonly Fault[] = [
  {
    name: 'X13',
    id: 'X13, #273',
    // The method that marks a note gone returns at once, as before the two commits that added it
    plants: [{ repo: 'hetu', file: 'core/frontend/editor/notes.ts', find: /^([ \t]*private async markGone\(.*\{)$/m, replace: '$1\n    return' }],
    what: 'an open note moved or removed by hetu is no longer marked gone, its unsaved text is saved to the path it left',
    expected: ['journeys/notes-gone.real.test.ts', 'state.real.test.ts'],
  },
  {
    name: 'W2',
    id: 'W2, #257',
    // Main answers the folder picked and the page asks for it, as before a335efa
    plants: [
      { repo: 'hetu', file: 'core/backend/runtime/trusted.ts', find: "return folder === null ? null : ask({ kind: 'luoshu.pick', folder })", replace: 'return folder as T | null' },
      {
        repo: 'hetu',
        file: 'core/frontend/trusted/view.ts',
        find: "this.call('app.pickFolder', undefined, reply => {",
        replace: "this.call('app.pickFolder', undefined, reply => {\n      if (reply.ok === true && typeof reply.result === 'string') {\n        answered()\n        return this.ask({ kind: 'luoshu.pick', folder: reply.result }, () => {}, FOLDER_PLACE)\n      }",
      },
    ],
    what: 'the folder pick is asked from the trusted page again, so the picker closing restarts the input delay and the pick is refused while changes apply with no Confirm',
    expected: ['journeys/first-run.real.test.ts'],
  },
  {
    name: 'X1',
    id: 'X1, hetu-plugins d6e6dcc',
    // Links draws its rows in a frame of its own now, so d6e6dcc's revert no longer applies: the frame sends the path
    // to the worker, which opens it, as the Files patch does
    plants: [
      { repo: 'plugins', file: 'links/src/frame/links.ts', find: 'open: path => view.open(path)', replace: "open: path => view.post({ type: 'open', path })" },
      {
        repo: 'plugins',
        file: 'links/src/worker.ts',
        find: 'new FrameLines<Line>(ctx, () => {}, threw)',
        replace: "new FrameLines<Line>(ctx, data => {\n    const { type, path } = data as { type?: unknown, path?: unknown }\n    if (type === 'open' && typeof path === 'string') void ctx.try(ctx.editor.open(path))\n  }, threw)",
      },
      { repo: 'plugins', patch: 'x1-explorer.patch' },
    ],
    what: 'a Files row and a Links row open their note through the worker\'s editor.open, in the background and never as the human\'s',
    expected: ['input.real.test.ts', 'state.real.test.ts', 'journeys/notes.real.test.ts'],
  },
  {
    name: 'F1',
    id: 'sealed 1',
    plants: [{ repo: 'hetu', patch: 'f1.patch' }],
    what: 'the title keeps (unsaved) after a save',
    expected: ['input.real.test.ts', 'state.real.test.ts', 'journeys/notes.real.test.ts'],
  },
  {
    name: 'F2',
    id: 'sealed 2',
    plants: [{ repo: 'hetu', patch: 'f2.patch' }],
    what: 'the Views menu keep box stays unticked after it is clicked',
    expected: ['state.real.test.ts'],
  },
  {
    name: 'F3',
    id: 'sealed 3',
    plants: [{ repo: 'hetu', patch: 'f3.patch' }],
    what: 'Installed is shown before the install\'s Confirm',
    expected: ['journeys/first-run.real.test.ts'],
  },
  {
    name: 'F4',
    id: 'sealed 4',
    plants: [{ repo: 'hetu', patch: 'f4.patch' }],
    what: 'Escape no longer closes the Views menu',
    expected: ['journeys/notes.real.test.ts'],
  },
  {
    name: 'F5',
    id: 'sealed 5',
    plants: [{ repo: 'hetu', patch: 'f5.patch' }],
    what: 'focus lands on the Real text button when the raw view closes',
    expected: ['journeys/notes.real.test.ts'],
  },
  {
    name: 'F6',
    id: 'sealed 6',
    plants: [{ repo: 'hetu', patch: 'f6.patch' }],
    what: 'the editor window shows 1.5 s after it is ready',
    expected: ['timing.real.test.ts'],
    tests: ['timing.real.test.ts'],
    needs: 'step 7, the timing baseline',
  },
  {
    name: 'F7',
    id: 'sealed 7',
    plants: [{ repo: 'plugins', patch: 'f7.patch' }],
    what: 'the Footnotes view is blank for a note with no footnotes',
    expected: ['state.real.test.ts'],
  },
  {
    name: 'F8',
    id: 'sealed 8',
    plants: [{ repo: 'plugins', patch: 'f8.patch' }],
    what: 'Files keeps the old name after a rename',
    expected: ['state.real.test.ts', 'journeys/notes-gone.real.test.ts'],
  },
  {
    name: 'F9',
    id: 'sealed 9',
    plants: [{ repo: 'plugins', patch: 'f9.patch' }],
    what: 'Links keeps a note renamed or deleted in Files',
    expected: ['state.real.test.ts'],
  },
  {
    name: 'F10',
    id: 'sealed 10',
    plants: [{ repo: 'plugins', patch: 'f10.patch' }],
    what: 'search never finds a note whose path has a space or a CJK character',
    expected: ['journeys/notes.real.test.ts'],
  },
]

// Tests that fail on main for a reason written here, so a replay still counts against main. Any other failure on main
// refuses the whole replay. Each is listed with its reason in the summary
export const knownReds: readonly KnownRed[] = []

// One fault, several with commas between them, or all
export function faultsNamed(names: string): Fault[] {
  if (names === 'all') return [...faults]
  return names.split(',').map(name => {
    const found = faults.find(fault => fault.name.toLowerCase() === name.toLowerCase())
    if (found === undefined) throw new Error(`no fault named ${name}: one of ${faults.map(fault => fault.name).join(', ')} or all`)
    return found
  })
}
