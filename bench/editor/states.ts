// The named states on the index. A state is a fake core's start (the notes folder, which plugins run, what the core refuses)
// and what the bench does as a person would once the page is up: notes opened in the background in order,
// a note scrolled, text typed, a key pressed. The page and the plugins do the rest
import type { CoreState } from './fake-core.ts'
import { SHAPES } from './shapes.ts'

export type Step =
  // Scroll the note in front, 0 the top and 1 the end
  | { scroll: number }
  // Type text into the note in front as the human would
  | { type: string }
  // A key the page takes: Mod-s saves, Mod-/ shows the raw view, Mod-\ the map of the windows
  | { key: 'Mod-s' | 'Mod-/' | 'Mod-\\' }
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
  // The windows laid out by the grid, which hetu's own page has none of yet
  grid?: boolean
}

// The grid's arrangements, as the page stores them
const FILES = 'file-explorer/files'
const SEARCH = 'search/search'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'
const IMAGES = 'images/images'
const HISTORY = 'note-history/history'
const MARKS = 'hidden-marks/settings'
const UNLINKED = 'links/unlinked'
const EIGHT = { plugins: ['file-explorer', 'search', 'links', 'footnotes', 'images', 'hidden-marks', 'note-history'], views: [FILES, SEARCH, LINKS, FOOTNOTES, IMAGES, HISTORY, MARKS, UNLINKED] }
// Links has a second view in these, so there are eight
const eight = { adds: { links: { unlinked: { title: 'Unlinked', kind: 'view' as const } } } }
type Tree = { kind: 'leaf', key: string, tabs?: string[] } | { kind: 'split', axis: 'row' | 'column', children: Tree[] }
const leaf = (key: string): Tree => ({ kind: 'leaf', key })
// A window of several views, the first shown
const tabbed = (...tabs: string[]): Tree => ({ kind: 'leaf', key: tabs[0]!, tabs })
const row = (...children: Tree[]): Tree => ({ kind: 'split', axis: 'row', children })
const column = (...children: Tree[]): Tree => ({ kind: 'split', axis: 'column', children })
const EDITOR = leaf('editor')
// A state in the grid. used lists the views from the one used last, an invented order, as with none every view ranks as unused
const inGrid = (title: string, plugins: string[], open: string[], root: Tree, used: string[] = [], folded: string[] = []): State => ({
  title, folder: 'full', plugins, open, grid: true, declares: SHAPES,
  arrangement: { version: 2, root, shelf: [], folded, recent: Object.fromEntries(used.map((key, at) => [key, used.length - at])), byHand: [] },
})
// The views put away by hand, so none was opened since the start
function waiting(title: string, plugins: string[], root: Tree, views: string[]): State {
  const state = inGrid(title, plugins, ['Home.md'], root)
  return { ...state, arrangement: { ...(state.arrangement as object), shelf: views.map(key => ({ key, by: 'hand' })), byHand: views } }
}
const eightBeside = row(column(leaf(FILES), leaf(SEARCH)), column(leaf(MARKS), leaf(UNLINKED)), column(EDITOR, row(leaf(FOOTNOTES), leaf(IMAGES))), leaf(LINKS), leaf(HISTORY))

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
    title: 'A request waiting for the human',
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
  'grid-fresh': inGrid('Grid: Files and the editor', ['file-explorer'], ['Home.md'], row(leaf(FILES), EDITOR)),
  'grid-split': inGrid(
    'Grid: Files left, the editor with Footnotes under it, Links right', ['file-explorer', 'links', 'footnotes'], ['Home.md', 'Projects/Alpha/Plan.md'],
    row(leaf(FILES), column(EDITOR, leaf(FOOTNOTES)), leaf(LINKS)),
  ),
  'grid-frames': {
    ...inGrid(
      'Grid: as split, Links and Footnotes drawn by frames of another site', ['file-explorer', 'links', 'footnotes'], ['Home.md'],
      row(leaf(FILES), column(EDITOR, leaf(FOOTNOTES)), leaf(LINKS)),
    ),
    frames: ['links', 'footnotes'],
  },
  'grid-queue': {
    ...waiting(
      'Grid: Links and Footnotes, drawn by frames of another site, wait in the queue and were not opened since the start', ['file-explorer', 'links', 'footnotes'], row(leaf(FILES), EDITOR), [LINKS, FOOTNOTES],
    ),
    frames: ['links', 'footnotes'],
  },
  'grid-queue-eight': { ...waiting('Grid: eight views wait in the queue and were not opened since the start', EIGHT.plugins, EDITOR, EIGHT.views), ...eight },
  'grid-eight': { ...inGrid('Grid: eight views beside the editor, for a large window', EIGHT.plugins, ['Home.md'], eightBeside), ...eight },
  'grid-eight-frames': {
    ...inGrid('Grid: eight views beside the editor drawn by frames of another site, for a large window', EIGHT.plugins, ['Home.md'], eightBeside),
    ...eight,
    frames: EIGHT.plugins,
  },
  'grid-crowded': inGrid(
    'Grid: the editor and six views, some of which wait for room at 900 × 700', ['file-explorer', 'search', 'links', 'footnotes', 'images', 'hidden-marks', 'note-history'], ['Home.md'],
    row(leaf(FILES), leaf(SEARCH), column(EDITOR, row(leaf(FOOTNOTES), leaf(IMAGES))), leaf(LINKS), leaf(HISTORY)), [FILES, FOOTNOTES, HISTORY, IMAGES, LINKS, SEARCH],
  ),
  'grid-folded': inGrid(
    'Grid: Files over Search folded whole at the left, Footnotes folded under the editor, Links open', ['file-explorer', 'search', 'links', 'footnotes'], ['Home.md', 'Projects/Alpha/Plan.md'],
    row(column(leaf(FILES), leaf(SEARCH)), column(EDITOR, leaf(FOOTNOTES)), leaf(LINKS)), [], [FILES, SEARCH, FOOTNOTES],
  ),
  'grid-tabs': inGrid(
    'Grid: Files, Search and Links as tabs of one window, the editor over Footnotes and Images', ['file-explorer', 'search', 'links', 'footnotes', 'images'], ['Home.md', 'Projects/Alpha/Plan.md'],
    row(tabbed(FILES, SEARCH, LINKS), column(EDITOR, tabbed(FOOTNOTES, IMAGES))),
  ),
  'grid-tabs-many': inGrid(
    'Grid: six views in one window, some of them behind +n', ['file-explorer', 'search', 'links', 'footnotes', 'images', 'note-history'], ['Home.md'],
    row(tabbed(FILES, SEARCH, LINKS, FOOTNOTES, IMAGES, HISTORY), EDITOR),
  ),
  'grid-tabs-named': {
    ...inGrid(
      'Grid: as tabs-many, Search naming its view Links', ['file-explorer', 'search', 'links', 'footnotes', 'images', 'note-history'], ['Home.md'],
      row(tabbed(FILES, SEARCH, LINKS, FOOTNOTES, IMAGES, HISTORY), EDITOR),
    ),
    declares: { ...SHAPES, [SEARCH]: { ...SHAPES[SEARCH], title: 'Links' } },
  },
  'grid-tabs-frames': {
    ...inGrid(
      'Grid: five views in one window, some of them behind +n, beside Links drawn by a frame of another site', ['file-explorer', 'search', 'links', 'footnotes', 'images', 'note-history'], ['Home.md'],
      row(tabbed(FILES, SEARCH, FOOTNOTES, IMAGES, HISTORY), EDITOR, leaf(LINKS)),
    ),
    frames: ['links'],
  },
  'grid-arrange': {
    ...inGrid(
      'Grid: Arrange open, the map of the windows', ['file-explorer', 'search', 'links', 'footnotes'], ['Home.md'],
      row(tabbed(FILES, SEARCH), column(EDITOR, leaf(FOOTNOTES)), leaf(LINKS)),
    ),
    steps: [{ key: 'Mod-\\' }],
  },
  'grid-shortcut': {
    ...inGrid('Grid: Files and the editor, Search by its shortcut Mod+P', ['file-explorer', 'search'], ['Home.md'], row(leaf(FILES), EDITOR)),
    declares: { ...SHAPES, [SEARCH]: { ...SHAPES[SEARCH], opens: { key: 'Mod-p', focus: 'words' } } },
    grants: { search: ['ui.command'] },
  },
}
