// The real check planned for each part with a fake, read by scripts/behaviour-table.ts into docs/behaviours.md. A part
// names the side each contract run goes by, the first part of its tests' names, and the tier 0 tests that drive it on
// the driven build, each with what of the part it asserts, or one line saying none is planned. Read the test before
// naming it: a test that only passes through a part asserts nothing of it

export type RealCheck = { test: string, meets: string }
export type Part = {
  name: string
  fake: string
  // The real part's side run from source, and its side on the driven build, null where it has none
  source: string | null
  driven: string | null
  checks: RealCheck[] | string
}

const notesGone = 'an open note leaving its path on the driven build'
const drawer = 'the drawer on the driven build'
const firstRun = 'first run and plugins on the driven build'
const places = 'the places showing hetu\'s state on the driven build'

export const parts: Part[] = [
  {
    name: 'storage', fake: 'MemoryStorage', source: 'the storage module', driven: null,
    checks: [
      {
        test: `${notesGone} > offers the unsaved text of a note as a draft after a crash and restores it`,
        meets: 'part of the first case: a value the editor window set in its own space is read back after a restart',
      },
      {
        test: `${notesGone} > opens the note holding a draft at the next start with no click, the draft offered, and saves it once restored`,
        meets: 'part of the first case: the editor window\'s own values are read back after a restart and a draft it deletes is gone. Spaces of other callers, the cache, the refusals and the quotas, so every other case, are not driven',
      },
    ],
  },
  {
    name: 'gate', fake: 'ModeGate', source: 'the gate module', driven: null,
    checks: [
      {
        test: `${drawer} > takes the worker's editor.open as the plugin's own, refusing a note it only lists and spending no press`,
        meets: 'part of the case on reading only through luoshu.read: a plugin is refused not-granted on a note it may list and not read',
      },
      {
        test: `${drawer} > gives the frame a drag token for a note its luoshu.read reaches and none for one it only lists`,
        meets: 'part of the same case: a note reached by luoshu.list alone gives no drag token',
      },
      {
        test: `${firstRun} > asks for the first write's Confirm on the explorer's first rename, writing nothing before it`,
        meets: 'an item asking at first use, which no contract case covers: nothing is written before the Confirm and the write made again after it lands. No other case is driven by the three tests here',
      },
    ],
  },
  {
    name: 'luoshu', fake: 'MemoryLuoshu', source: 'the luoshu module', driven: null,
    checks: [
      {
        test: `${places} > agree through opening, typing, saving and renaming a note, a background tab and starring a view`,
        meets: 'part of the first case: the Files view lists the notes on disk, a few at the top of the folder. Paging, a folder argument, what canList leaves out, dot names and the refusals are not driven',
      },
    ],
  },
  {
    name: 'history', fake: 'MemoryHistory', source: 'the history module', driven: null,
    checks: [
      {
        test: 'keeps the text a note held before a save made after the batch under way at the open landed, while the baseline runs',
        meets: 'no case whole: commits made through note history keep a note\'s earlier and saved text in order, read with git and not through history.log. history.read, the authors and an unchanged commit are not driven',
      },
    ],
  },
  { name: 'lock', fake: 'memoryLock', source: 'the lock module', driven: null, checks: 'No tier 0 test sets, reads or clears a lock, none is planned' },
  {
    name: 'drawer', fake: 'FakeDrawer', source: null, driven: drawer,
    checks: [
      {
        test: `${drawer} > counts a click on the shipped explorer's row as the human's open, reached through another plugin's ui.read`,
        meets: 'the cases run on the driven build in the column above. This one adds the shipped explorer\'s own row click as the human\'s open',
      },
      {
        test: 'a note\'s life on the driven build > opens a note to the front from its row in Links',
        meets: 'only that a click on the shipped Links row brings its note to the front',
      },
    ],
  },
]
