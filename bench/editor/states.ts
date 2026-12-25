// The named states on the index. A state is a fake core's start (the notes folder, which plugins run, what the core refuses)
// and what the bench does as a person would once the page is up: notes opened in the background in order,
// a note scrolled, text typed, a key pressed. The page and the plugins do the rest
import type { CoreState } from './model.ts'

export type Step =
  // Scroll the note in front, 0 the top and 1 the end
  | { scroll: number }
  // Type text into the note in front as the human would
  | { type: string }
  // A key the page takes: Mod-s saves, Mod-/ shows the raw view
  | { key: 'Mod-s' | 'Mod-/' }
  // Wait, in milliseconds
  | { wait: number }
  // Press a button of the core layer by its text, such as Views
  | { press: string }
  // Another program saves the note at this path, as the luoshu's watcher tells it
  | { outside: { path: string, text: string } }

// A state's last step must leave no timer of its own that fires later than the look wait's rest span (REST_SPAN in
// core/test/look/look.ts, 500 ms) after it, or the still rule reads that timer's draw as a move with no input. Today every typing
// state ends in a wait of 1500 ms or more or a save for this (the draft pause is 1000 ms, core/frontend/editor/notes.ts)
export type State = CoreState & {
  title: string
  // Notes the bench's hand opens, in order, in the background. The first becomes the one in front
  open: string[]
  steps?: Step[]
  // The window starts maximized, so its bar says Restore
  maximized?: boolean
}

export const states: Record<string, State> = {
  fresh: {
    title: 'Fresh window, one note open, Files beside it',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
  },
  tabs: {
    title: 'Several tabs open',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md', 'Projects/Alpha/Plan.md', '学习/笔记/并发编程.md', '🌱 Garden/Seedlings.md', 'Reading list/Books/Space name.md', 'Journal/2026/12/2026-12-01.md'],
  },
  tabsmany: {
    title: 'Ten tabs, a run of daily notes among them',
    folder: 'full',
    plugins: ['file-explorer'],
    open: [
      'Home.md', 'Projects/Alpha/Plan.md', 'Journal/2026/12/2026-12-01.md', 'Journal/2026/12/2026-12-02.md', 'Journal/2026/12/2026-12-03.md',
      'Journal/2026/12/2026-12-04.md', 'Journal/2026/12/2026-12-05.md', 'Journal/2026/12/2026-12-06.md', 'Journal/2026/12/2026-12-07.md', 'Reference/Cheatsheet.md',
    ],
  },
  names: {
    title: 'Tabs whose names are very long, right to left or hold a control character',
    folder: 'full',
    plugins: ['file-explorer'],
    open: [
      'Meta/A very long name that keeps going past what a tab can hold, so its end is what tells it apart.md', 'Meta/ملاحظات الاجتماع.md', 'Meta/tab\u202ename.md', 'Home.md',
    ],
  },
  split: {
    title: 'Split panes: five views around the note',
    folder: 'full',
    plugins: ['file-explorer', 'links', 'footnotes', 'images', 'note-history'],
    open: ['Home.md', 'Projects/Alpha/Plan.md'],
  },
  long: {
    title: 'A long note, scrolled half way',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Reference/Long note.md'],
    steps: [{ scroll: 0.5 }],
  },
  hidden: {
    title: 'A note with hidden marks and a table',
    folder: 'full',
    plugins: ['file-explorer', 'hidden-marks'],
    open: ['Home.md'],
  },
  files: {
    title: 'Side pane: Files',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Projects/Alpha/Plan.md'],
  },
  search: {
    title: 'Side pane: Search',
    folder: 'full',
    plugins: ['search'],
    open: ['Home.md'],
  },
  links: {
    title: 'Side pane: Links',
    folder: 'full',
    plugins: ['links'],
    open: ['Home.md'],
  },
  footnotes: {
    title: 'Side pane: Footnotes',
    folder: 'full',
    plugins: ['footnotes'],
    open: ['Home.md'],
  },
  everything: {
    title: 'Every plugin running, hidden marks too',
    folder: 'full',
    plugins: ['file-explorer', 'search', 'links', 'footnotes', 'images', 'hidden-marks', 'note-history'],
    open: ['Home.md', 'Projects/Alpha/Plan.md'],
  },
  failed: {
    title: 'A note that is not there, its draft kept',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    drafts: [{ path: 'Meta/Missing note.md', text: 'Text typed before the note was deleted' }],
  },
  refused: {
    title: 'The core refused to keep a draft',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    refuse: { 'storage.set': 'failed' },
    steps: [{ type: ' edited' }, { wait: 2000 }],
  },
  locked: {
    title: 'A save refused, the note locked',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Projects/Alpha/Plan.md'],
    locked: ['Projects/Alpha/Plan.md'],
    steps: [{ type: ' edited' }, { key: 'Mod-s' }],
  },
  outside: {
    title: 'A note changed by another program while it has unsaved text',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    steps: [{ type: ' edited' }, { wait: 1500 }, { outside: { path: 'Home.md', text: '# Home\n\nChanged by another program\n' } }],
  },
  stale: {
    title: 'A save refused because the note changed outside hetu',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    steps: [{ type: ' edited' }, { wait: 1500 }, { outside: { path: 'Home.md', text: '# Home\n\nChanged by another program\n' } }, { key: 'Mod-s' }],
  },
  empty: {
    title: 'An empty notes folder',
    folder: 'empty',
    plugins: ['file-explorer'],
    open: [],
  },
  raw: {
    title: 'The raw view over a note',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    steps: [{ key: 'Mod-/' }],
  },
  menu: {
    title: 'The views menu',
    folder: 'full',
    plugins: ['file-explorer', 'links', 'footnotes', 'note-history'],
    open: ['Home.md'],
    steps: [{ press: 'Views' }],
  },
  banner: {
    title: 'The banner with a line of every kind',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    status: {
      policyJobs: { gate: 'off', 'grant-risk-classifier': 'on' },
      crashed: ['links', 'search'],
      devMode: ['notes-dev'],
      allowUnsigned: 2,
      skipVerification: true,
      modulesOff: ['luoshu'],
      logWrites: false,
      suspect: ['switches'],
    },
  },
  bannerfew: {
    title: 'The banner as it is most often met: two lines',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    status: { crashed: ['links'], allowUnsigned: 1 },
  },
  asks: {
    title: 'Requests waiting for the human: one, then three',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    pending: [{ id: 'r1', kind: 'item.on', plugin: 'search' }],
  },
  asksmany: {
    title: 'Three requests waiting',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    pending: [
      { id: 'r1', kind: 'item.on', plugin: 'search' },
      { id: 'r2', kind: 'plugin.approve', plugin: 'daily-notes' },
      { id: 'r3', kind: 'plugin.update', plugin: 'links' },
    ],
  },
  menuitems: {
    title: 'The views menu with a status row item among the views',
    folder: 'full',
    plugins: ['file-explorer', 'links', 'hidden-marks'],
    open: ['Home.md'],
    steps: [{ press: 'Views' }],
  },
  maximized: {
    title: 'The window maximized, its bar saying Restore',
    folder: 'full',
    plugins: ['file-explorer'],
    open: ['Home.md'],
    maximized: true,
  },
}
