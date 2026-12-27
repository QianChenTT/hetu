import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { defaultKeymap, history, historyKeymap, indentWithTab, insertBlankLine, isolateHistory, redo, undo } from '@codemirror/commands'
import {
  Annotation, type ChangeSet, EditorState, type Extension, MapMode, Prec, RangeSet, StateEffect, StateField, type Text, Transaction, type TransactionSpec,
} from '@codemirror/state'
import { type BlockWrapper, Decoration, type DecorationSet, EditorView, type KeyBinding, keymap } from '@codemirror/view'
import { type LinkHit, linkAt, type Mark, ownsLink } from '../../api/editor.ts'
import type { Instance } from './bridge.ts'
import { hiddenRules, hiddenText, placeCaret, selectAll } from './hidden-rules.ts'
import { bareLine, drawnOf, hiddenRuns, runsDrawn } from './hidden-text.ts'
import type { Rect } from './drag.ts'
import { holdsCaret } from './spans.ts'
import { type MarkedImage, markedImages, underImage } from './image.ts'
import { drawImages, imageRules, type ImageUrl, noteMoved, notePathOf } from './image-widget.ts'
import { lay } from './lay.ts'
import { lineBelow } from './line-below.ts'
import { drawnPictures } from './picture-deletes.ts'
import { carryFrontmatter, markdownLinkAt, markdownSupport, PARSE_MS } from './markdown.ts'
import { type MarkSet, MarkTurns, type NextFrame } from './mark-turns.ts'
import { buried, drawMarks, hullsOf } from './marks.ts'
import { nativeStyle } from './native-style.ts'
import type { Editors } from './note-types.ts'
import { RowView } from './row-moves.ts'
import type { EditorStore } from './store.ts'
import { covered, showsMarkdown, type Table, tablesOf } from './table.ts'
import { drawTables, tableRules, tableUnder } from './table-widget.ts'
import { taskClicks, taskLabels, taskUnder } from './task-box.ts'
import { unfinishedDraw } from './unfinished-draw.ts'
import { firstWhere, mapThrough, Versions } from './versions.ts'

// The drawer's editor slots: a CodeMirror view per open note, each laid over the box of the editor slot the layout
// placed for it, in the lifted layer, and hidden while no slot holds it. The current one is the store's, marked here on
// its element.
// CodeMirror is core mechanism here and decides nothing. Plugins' marks, hidden marks' among them, come only through
// the bridge, drawn with the drawer's own classes. Nothing here reaches the core: the notes and the drawer do

export type ViewHooks = {
  created(instance: Instance): void
  // by is outside for a change from outside, kept out of undo. hid names the plugins whose hidden text the human's change
  // removed, which the save then names too
  changed(instance: Instance, changes: ChangeSet, by: 'human' | 'plugin' | 'outside', hid: string[]): void
  // A key CodeMirror's own keymaps left, for the plugins' bindings. True when one took it
  key(instance: string, event: KeyboardEvent): boolean
  // The human moved into another open note
  focused?(instance: string): void
  // hetu moved the note an instance holds, which is named by its new path from now on
  moved?(instance: Instance): void
  // A Ctrl+click, Cmd+click on macOS, on a link mark: the link it landed on or tied when two tied for it. human is null
  // for an event a script made or a click outside a Markdown link of that plugin's alone, else whether the note it opens
  // may take focus, which a note composed in keeps
  link(instance: string, hit: LinkHit | 'tied', human: 'focus' | 'stay' | null): void
  // The range of the text the editor draws moved, told once as it is made and again each time it moves. CodeMirror's
  // viewport: the lines on screen with a margin past them and any hidden stretch inside it whole
  viewport(instance: Instance, from: number, to: number): void
  // The human's composition with an input method ended, once CodeMirror took its last change, and no other started, or
  // the view went: the plugins' edits held for the note go on
  releaseHeld(instance: string): void
  // A URL for one load of a picture a plugin marked, null when its read doesn't reach it. No picture shows without it
  imageUrl?: ImageUrl
}

// Which plugin made a change
const fromPlugin = Annotation.define<string>()
// A plugin's edit whose marks the next frame draws on the text it leaves
const drawnLater = Annotation.define<true>()

// hidden is every hidden range and widget, for the rules, shown what CodeMirror draws of them and runs the
// long runs of lines hidden whole
type Drawn = { marks: DecorationSet, hidden: DecorationSet, shown: DecorationSet, runs: RangeSet<BlockWrapper>, tables: DecorationSet, images: DecorationSet }
const none: Drawn = { marks: Decoration.none, hidden: Decoration.none, shown: Decoration.none, runs: RangeSet.empty, tables: Decoration.none, images: Decoration.none }

// The plugins' marks by owner and then by set, mapped through each change
type Owned = ReadonlyMap<string, ReadonlyMap<string, readonly Mark[]>>
const anyParsed = (owned: Owned) => [...owned.values()].some(sets => [...sets.values()].some(marks => marks.some(mark => mark.kind === 'task' || mark.kind === 'table' || mark.kind === 'image')))
export const setMarks = StateEffect.define<MarkSet>()
const clearMarks = StateEffect.define<string>()
// Draws the marks edits left to be drawn, with none sent
const redraw = StateEffect.define<null>()

// An element shown on an Alt+click: one plugin's group, so no plugin's name reaches another's hidden text, or the range
// of a task's marker, which the drawer draws and no group holds
type Shown = { owner: string, group: string } | { from: number, to: number }
const sameShown = (a: Shown, b: Shown) => ('group' in a ? 'group' in b && a.owner === b.owner && a.group === b.group : 'from' in b && a.from === b.from && a.to === b.to)
const reveal = StateEffect.define<Shown[]>()

// What an Alt+click at pos shows: the task whose box it is on, each plugin's innermost group whose span holds pos and the
// cursor put there. Null when it is on no box and pos in no group, so the click goes on as a plain one
export function revealClick(state: EditorState, pos: number, task: { from: number, to: number } | null = null): TransactionSpec | null {
  const shown: Shown[] = task === null ? [] : [{ from: task.from, to: task.to }]
  for (const [owner, sets] of state.field(pluginMarks).owned) {
    let best: { group: string, size: number } | null = null
    for (const [group, hull] of hullsOf([...sets.values()].flat(), state.doc)) {
      if (pos < hull.from || pos > hull.to) continue
      if (best === null || hull.to - hull.from < best.size) best = { group, size: hull.to - hull.from }
    }
    if (best !== null) shown.push({ owner, group: best.group })
  }
  return shown.length === 0 ? null : { effects: reveal.of(shown), selection: { anchor: pos } }
}

// Who made a change: a plugin, a change from outside, else the human, whatever key or act of theirs made it, a draft they
// restore included
function madeBy(tr: Transaction): 'human' | 'plugin' | 'outside' {
  if (tr.annotation(Transaction.remote) === true) return 'outside'
  return tr.annotation(fromPlugin) === undefined ? 'human' : 'plugin'
}

// Whether the caret is on a line the human typed on and has not left since. Any change of the human's starts it on the
// line it leaves the caret on, an undo and a redo included. No plugin's edit, caret or marks start it,
// and it goes on through them while the caret's line starts where that line did: text a plugin puts at its start, a line
// break it puts before the caret, a delete of its first character or a caret it places on another line ends it
function onTypedLine(before: boolean, tr: Transaction): boolean {
  if (tr.docChanged && madeBy(tr) === 'human') return true
  const left = tr.startState.doc.lineAt(tr.startState.selection.main.head)
  return before && tr.changes.mapPos(left.from, 1, MapMode.TrackAfter) === tr.newDoc.lineAt(tr.newSelection.main.head).from
}

// typed says the caret is on a line the human typed on. A hidden line has no place for a caret and the browser would put
// the next key on another line, so its hidden ranges are left undrawn while nothing of it would be seen. parsed are those
// the marks draw and the caret shows the Markdown of, drawnTables those of them drawn. images and drawnImages are the same of
// pictures. owed says edits came since the marks were drawn: owned and typed are right, what is drawn only moved with the text,
// and the rules for hidden text, whose caret is settled after each edit, find none. Any transaction but another such edit draws
// them anew
type Field = {
  owned: Owned, typed: boolean, shown: readonly Shown[], parsed: readonly Table[], drawnTables: readonly Table[],
  images: readonly MarkedImage[], drawnImages: readonly MarkedImage[], drawn: Drawn, owed: boolean
}
const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((one, i) => one === b[i])
export const pluginMarks = StateField.define<Field>({
  create: () => ({ owned: new Map(), typed: false, shown: [], parsed: [], drawnTables: [], images: [], drawnImages: [], drawn: none, owed: false }),
  update(value, tr) {
    let owned = value.owned
    let shown = value.shown
    let moved = value.owed
    if (tr.docChanged) {
      carryFrontmatter(tr.startState.doc, tr.newDoc, tr.changes)
      owned = new Map([...owned].map(([owner, sets]) => [owner, new Map([...sets].map(([set, marks]) => [set, mapThrough(marks, tr.changes, tr.startState.doc)]))]))
      shown = shown.map(one => ('from' in one ? { from: tr.changes.mapPos(one.from, -1), to: tr.changes.mapPos(one.to, 1) } : one))
      moved = true
    }
    if (tr.annotation(drawnLater) === true) {
      const { marks, shown: hides, runs, tables, images } = value.drawn
      const drawnImages = value.drawnImages.map(image => ({ ...image, from: tr.changes.mapPos(image.from, 1), to: tr.changes.mapPos(image.to, -1) })).filter(image => image.from < image.to)
      return {
        ...value, owned, shown, drawnImages, typed: onTypedLine(value.typed, tr), owed: true,
        drawn: { marks: marks.map(tr.changes), hidden: Decoration.none, shown: hides.map(tr.changes), runs: runs.map(tr.changes), tables: tables.map(tr.changes), images: images.map(tr.changes) },
      }
    }
    for (const effect of tr.effects) {
      if (effect.is(setMarks)) {
        const next = new Map(owned)
        const sets = new Map(next.get(effect.value.owner) ?? [])
        // An empty set isn't held, or a new name each time would grow what every key goes through
        if (effect.value.marks.length === 0) sets.delete(effect.value.set)
        else sets.set(effect.value.set, effect.value.marks)
        next.set(effect.value.owner, sets)
        owned = next
        moved = true
      } else if (effect.is(clearMarks) && owned.has(effect.value)) {
        const next = new Map(owned)
        next.delete(effect.value)
        owned = next
        moved = true
      } else if (effect.is(reveal)) {
        shown = [...shown, ...effect.value.filter(one => !shown.some(had => sameShown(had, one)))]
        moved = true
      } else if (effect.is(noteMoved)) moved = true
    }
    // An element is hidden again once no cursor is inside it, its edges included
    if (shown.length > 0 && (moved || tr.selection !== undefined)) {
      const heads = tr.newSelection.ranges.map(range => range.head)
      const kept = shown.filter(one => {
        const hull = 'from' in one ? one : hullsOf([...owned.get(one.owner)?.values() ?? []].flat(), tr.state.doc).get(one.group)
        return hull !== undefined && heads.some(head => head >= hull.from && head <= hull.to)
      })
      if (kept.length !== shown.length) moved = true
      shown = kept
    }
    const typed = onTypedLine(value.typed, tr)
    if (value.typed && !typed) moved = true
    // A task, a table or an image mark draws by the parse, which may reach further with no change
    const tree = syntaxTree(tr.state)
    moved ||= tree !== syntaxTree(tr.startState) && anyParsed(owned)
    const parsed = moved ? tablesOf([...owned.values()].flatMap(sets => [...sets.values()].flat()), tr.newDoc, tree) : value.parsed
    const drawnTables = parsed.filter(table => !showsMarkdown(table, tr.newSelection, tr.newDoc.length))
    // By owner, since a picture shows only by the read of a plugin that marks it
    const images = moved ? markedImages(new Map([...owned].map(([owner, sets]) => [owner, [...sets.values()].flat()])), tr.newDoc, tree, notePathOf(tr.state)) : value.images
    const drawnImages = images.filter(image => !holdsCaret(image, tr.newSelection))
    if (!moved && same(drawnTables, value.drawnTables) && same(drawnImages, value.drawnImages)) return value
    // A plugin's widget at a point inside its own hidden text is left out, as hidden text would take it off the screen
    const all = [...owned].flatMap(([owner, sets]) => {
      const flat = [...sets.values()].flat()
      const out = buried(flat)
      return flat.filter(mark => !out.has(mark) && !covered(drawnTables, mark) && !underImage(images, mark)
        && ((mark.kind !== 'hide' && mark.kind !== 'widget') || !shown.some(one => 'group' in one && one.owner === owner && one.group === mark.group))
        && (mark.kind !== 'task' || !shown.some(one => 'from' in one && one.from <= mark.from && one.to >= mark.to)))
        // Two plugins' groups of one name are two elements, and a plugin's rule shows nothing of another's hidden text
        .map(mark => ({ ...mark, owner, ...'group' in mark && mark.group !== undefined ? { group: `${owner} ${mark.group}` } : {} }))
    })
    if (all.length === 0) return { owned, typed, shown, parsed, drawnTables, images, drawnImages, drawn: none, owed: false }
    const { marks, hidden } = drawMarks(all, tr.newDoc, tree)
    const left = typed ? bareLine(hidden, tr.newDoc.lineAt(tr.newSelection.main.head)) : hidden
    return {
      owned, typed, shown, parsed, drawnTables, images, drawnImages, owed: false,
      drawn: { marks, hidden: left, shown: drawnOf(left), runs: hiddenRuns(left, tr.newDoc), tables: drawTables(drawnTables), images: drawImages(drawnImages, tr.newDoc) },
    }
  },
  // The drawer's rules for hidden text read the hidden ranges, so no plugin's are atomic
  provide: field => [
    hiddenText.of(view => view.state.field(field).drawn.hidden),
    drawnPictures.of(state => state.field(field).drawnImages),
    EditorView.decorations.from(field, value => value.drawn.marks),
    EditorView.decorations.from(field, value => value.drawn.shown),
    EditorView.blockWrappers.of(view => runsDrawn(view.state.field(field).drawn.runs, view.viewport)),
    EditorView.decorations.from(field, value => value.drawn.tables),
    EditorView.decorations.from(field, value => value.drawn.images),
  ],
})

const tablesDrawn = (state: EditorState) => state.field(pluginMarks).drawnTables

// An Alt+click on a note shows the element under the pointer, the click taken whole. False for a click it leaves to
// CodeMirror
function altClick(view: EditorView, event: MouseEvent): boolean {
  if (!event.altKey) return false
  const table = tableUnder(view, event.target, tablesDrawn)
  const pos = table === null ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : table.from + table.at
  const shown = pos === null ? null : revealClick(view.state, pos, taskUnder(view, event.target))
  const spec = shown ?? (table === null ? null : { selection: { anchor: table.from + table.at } })
  if (spec === null) return false
  event.preventDefault()
  view.dispatch(spec)
  view.focus()
  return true
}

// The plugins whose hidden ranges or widgets a change removes text from, in the text before it. None for a task, a table
// or an image mark, whose drawing is hetu's and stands for the text it covers
export function hiddenBy(owned: Owned, changes: ChangeSet): string[] {
  const gone: { from: number, to: number }[] = []
  changes.iterChangedRanges((from, to) => {
    if (to > from) gone.push({ from, to })
  })
  const loses = (mark: Mark) => (mark.kind === 'hide' || mark.kind === 'widget') && (firstWhere(gone, ({ to }) => to > mark.from)?.from ?? Infinity) < mark.to
  return [...owned].filter(([, sets]) => [...sets.values()].some(marks => marks.some(loses))).map(([owner]) => owner)
}

// At a composition's end: told once CodeMirror took its last change, which it reads from the page in a microtask after
// the event, unless another composition started by then or the view went
export function composedAfter(view: { readonly compositionStarted: boolean }, open: () => boolean, told: () => void): void {
  setTimeout(() => {
    if (open() && !view.compositionStarted) told()
  })
}

// The index of the character under the point: the one whose box holds it, after or before the place nearest it. Null off
// the text
function charIndexUnder(view: EditorView, x: number, y: number): number | null {
  const pos = view.posAtCoords({ x, y })
  if (pos === null) return null
  for (const at of [pos, pos - 1]) {
    const box = at < 0 || at >= view.state.doc.length ? null : view.coordsForChar(at)
    if (box !== null && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return at
  }
  return null
}

// The link mark a click on the character at pos lands on, null for none, with whether it counts: it is inside a Markdown
// link the parse every editor makes finds there, with no other plugin's link mark in that link. In none when the parse
// doesn't reach the line in PARSE_MS
export function linkClickAt(state: EditorState, pos: number): { hit: LinkHit | 'tied', counts: boolean } | null {
  const { owned } = state.field(pluginMarks)
  const hit = linkAt(owned, pos)
  if (hit === null) return null
  const tree = hit === 'tied' ? null : ensureSyntaxTree(state, state.doc.lineAt(pos).to, PARSE_MS)
  const link = tree === null ? null : markdownLinkAt(tree, pos)
  return { hit, counts: hit !== 'tied' && link !== null && ownsLink(owned, hit.owner, pos, link) }
}

// CodeMirror's own keys, less Mod-i, which selects the syntax node around the cursor and would keep italic's key from
// reaching a plugin's binding, and with Mod+Enter mended by line-below.ts. Tab indents inside the note, and Escape then Tab
// leaves it for the next part, which CodeMirror holds for 2 seconds after Escape (its documented way out of a Tab trap, WCAG
// 2.1.2)
export const editorKeys: readonly KeyBinding[] = [
  ...defaultKeymap.filter(binding => binding.key !== 'Mod-i').map(binding => (binding.run === insertBlankLine ? { ...binding, run: lineBelow } : binding)), ...historyKeymap, indentWithTab,
]

// What the Edit menu's items do in a note, each by the function its key calls
const EDITS = { undo, redo, selectAll }

// What the human does in a note that a rule may answer by the marks drawn
const HUMAN_ACTS = ['keydown', 'beforeinput', 'compositionstart', 'selectstart', 'pointerdown', 'mousedown', 'mouseup', 'click', 'contextmenu', 'copy', 'cut', 'paste', 'dragstart', 'drop']

type Open = { view: EditorView, element: HTMLElement, instance: Instance }

export class EditorViews implements Editors {
  private readonly host: HTMLElement
  private readonly hooks: ViewHooks
  private readonly open = new Map<string, Open>()
  private readonly store: EditorStore
  private readonly nonce: string
  private readonly mac: boolean
  private readonly turns: MarkTurns<EditorView>

  // nonce is the one the page's policy names for its style elements, so CodeMirror's own style sheet applies. mac says
  // Mod is Cmd, as the page names keys. nextFrame runs the draw of marks that wait for a frame, the page's own without it
  constructor(host: HTMLElement, store: EditorStore, hooks: ViewHooks, nonce: string, mac: boolean, nextFrame?: NextFrame) {
    this.host = host
    this.store = store
    this.hooks = hooks
    this.nonce = nonce
    this.mac = mac
    this.turns = new MarkTurns(
      (view, sets) => view.dispatch({ effects: sets.length === 0 ? redraw.of(null) : sets.map(one => setMarks.of(one)) }),
      (view, owner, set) => view.state.field(pluginMarks).owned.get(owner)?.has(set) === true,
      nextFrame,
    )
    // The current note marked on its element for readers outside the page
    store.watch(state => state.current, current => {
      for (const [id, { element }] of this.open) element.toggleAttribute('data-hetu-current', id === current)
    })
  }

  create(id: string, text: string, path = ''): void {
    const element = document.createElement('div')
    element.className = 'editor'
    element.dataset.hetuEditor = id
    element.hidden = true
    this.host.append(element)
    // Before CodeMirror hears of it, in a listener of its own so the caret is settled by then too
    for (const act of HUMAN_ACTS) element.addEventListener(act, () => this.turns.drawEdited(view), true)
    // A note saved with CRLF keeps it: CodeMirror counts a line break as one place whichever it is
    const separator: Extension = text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : []
    let instance: Instance | null = null
    const view = new RowView({
      parent: element,
      state: EditorState.create({
        doc: text,
        extensions: [
          separator,
          EditorView.cspNonce.of(this.nonce),
          history(),
          markdownSupport(),
          nativeStyle(),
          hiddenRules,
          EditorView.lineWrapping,
          keymap.of(editorKeys),
          Prec.lowest(EditorView.domEventHandlers({ keydown: event => this.hooks.key(id, event) })),
          taskClicks(),
          taskLabels(),
          tableRules(tablesDrawn),
          imageRules(path, this.hooks.imageUrl, state => state.field(pluginMarks).drawnImages),
          // A click into a note another slot shows makes it the current one
          EditorView.domEventHandlers({
            focus: () => {
              if (this.current() === id) return
              this.store.setCurrent(id)
              this.hooks.focused?.(id)
            },
            compositionend: (_event, view) => composedAfter(view, () => this.open.get(id)?.view === view, () => this.hooks.releaseHeld(id)),
            // Alt+click shows the element under the pointer. The click is taken whole, so the cursor stays at the place
            // pointed at, not where the shown markers push the text to. A Ctrl+click, Cmd+click on macOS, on a link mark
            // goes to the drawer and is taken whole too, so CodeMirror adds no cursor
            mousedown: (event, view) => {
              if (event.button !== 0) return false
              if (!event.altKey && (this.mac ? event.metaKey : event.ctrlKey)) return this.linkClick(id, view, event)
              return altClick(view, event)
            },
          }),
          pluginMarks,
          unfinishedDraw,
          EditorView.updateListener.of(update => {
            if (instance === null) return
            for (const tr of update.transactions) {
              if (!tr.docChanged) continue
              instance.versions.push(tr.changes)
              this.turns.changed(update.view, tr.changes, tr.startState.doc)
              const by = madeBy(tr)
              const hid = by === 'human' ? hiddenBy(tr.startState.field(pluginMarks).owned, tr.changes) : []
              this.hooks.changed(instance, tr.changes, by, hid)
            }
            // After the changes reached versions, so the range counts in the version it was drawn at
            if (update.viewportChanged) this.hooks.viewport(instance, update.view.viewport.from, update.view.viewport.to)
          }),
        ],
      }),
    })
    instance = this.instanceOf(id, path, view)
    this.open.set(id, { view, element, instance })
    this.hooks.created(instance)
    this.hooks.viewport(instance, view.viewport.from, view.viewport.to)
  }

  // The note as the drawer serves it
  private instanceOf(id: string, path: string, view: EditorView): Instance {
    return {
      id, path,
      versions: new Versions(view.state.doc.length),
      // Line breaks as one character, as positions count them
      text: () => view.state.doc.toString(),
      selection: () => view.state.selection.ranges.map(range => ({ anchor: range.anchor, head: range.head })),
      composing: () => view.compositionStarted,
      // Marks sent before an edit that places the caret are drawn before it and with it, so the caret settles by them. The
      // human's key allows one such edit. Any other has its marks drawn at most once a frame
      apply: (changes, plugin, selection) => {
        if (selection !== undefined) this.turns.draw(view)
        const later = selection === undefined && this.turns.leavesDraw(view)
        view.dispatch({
          changes,
          annotations: [fromPlugin.of(plugin), isolateHistory.of('full'), ...later ? [drawnLater.of(true)] : []],
          userEvent: 'input.plugin',
          ...selection === undefined ? {} : { selection, effects: placeCaret.of(selection.head) },
        })
      },
      setMarks: (owner, set, marks) => this.turns.put(view, { owner, set, marks }),
      clearMarks: owner => {
        this.turns.drop(view, owner)
        view.dispatch({ effects: clearMarks.of(owner) })
      },
    }
  }

  private linkClick(id: string, view: EditorView, event: MouseEvent): boolean {
    const char = charIndexUnder(view, event.clientX, event.clientY)
    const click = char === null ? null : linkClickAt(view.state, char)
    if (click === null) return false
    event.preventDefault()
    this.hooks.link(id, click.hit, !event.isTrusted || !click.counts ? null : view.compositionStarted ? 'stay' : 'focus')
    return true
  }

  // The note's text as it saves, its own line breaks kept
  text(id: string): string {
    return this.open.get(id)?.view.state.sliceDoc() ?? ''
  }

  // Whether the human composes with an input method in the note's view, from the composition's start, null once no view
  // holds it
  composing(id: string): boolean | null {
    return this.open.get(id)?.view.compositionStarted ?? null
  }

  // One change over the span that differs, so lines outside it keep their place and the cursor stays. A change from
  // outside stays out of undo
  replace(id: string, text: string, remote: boolean): void {
    const open = this.open.get(id)
    if (open === undefined) return
    const { state } = open.view
    const separator = state.lineBreak
    const prev = state.doc.toString()
    const next = separator === '\n' ? text : text.split(separator).join('\n')
    if (prev === next) return
    let start = 0
    while (start < prev.length && start < next.length && prev[start] === next[start]) start++
    let endPrev = prev.length
    let endNext = next.length
    while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
      endPrev--
      endNext--
    }
    const insert = state.toText(next.slice(start, endNext).split('\n').join(separator))
    open.view.dispatch({
      changes: { from: start, to: endPrev, insert },
      annotations: remote ? [Transaction.addToHistory.of(false), Transaction.remote.of(true)] : [],
      userEvent: remote ? 'input.remote' : 'input.restore',
    })
  }

  moved(id: string, path: string): void {
    const open = this.open.get(id)
    if (open === undefined) return
    open.instance.path = path
    this.hooks.moved?.(open.instance)
    open.view.dispatch({ effects: noteMoved.of(path) })
  }

  destroy(id: string): void {
    const open = this.open.get(id)
    if (open === undefined) return
    this.turns.drop(open.view)
    open.view.destroy()
    open.element.remove()
    this.open.delete(id)
    if (this.current() === id) this.store.setCurrent(null)
    this.hooks.releaseHeld(id)
  }

  // Makes the note current, has it laid out and focuses it unless told not to
  show(id: string, focus = true): void {
    this.store.setCurrent(this.open.has(id) ? id : null)
    this.onShow?.()
    if (focus) this.open.get(id)?.view.focus()
  }

  // Told each time a note is shown, so the layers place it before it takes focus
  onShow: (() => void) | null = null

  ids(): string[] {
    return [...this.open.keys()]
  }

  // The editor laid over the box of its slot, or hidden
  place(id: string, box: Rect | null): void {
    const open = this.open.get(id)
    if (open === undefined) return
    const wasHidden = open.element.hidden
    lay(open.element, box)
    if (wasHidden && box !== null) open.view.requestMeasure()
  }

  current(): string | null {
    return this.store.snapshot().current
  }

  // Where an editor is in the window's pixels, not the stage's that place takes, null while it is hidden
  windowBox(id: string): Rect | null {
    const open = this.open.get(id)
    if (open === undefined || open.element.hidden) return null
    const { left, top, width, height } = open.element.getBoundingClientRect()
    return { left, top, width, height }
  }

  focus(): void {
    const current = this.current()
    if (current !== null) this.open.get(current)?.view.focus()
  }

  // Undo, redo or Select all of the note focus is in, as its keys do each. False with focus in no note
  edit(which: keyof typeof EDITS): boolean {
    const focused = [...this.open.values()].find(open => open.element.contains(document.activeElement))
    if (focused === undefined) return false
    // A pick is no act the page hears
    this.turns.drawEdited(focused.view)
    EDITS[which](focused.view)
    return true
  }

  instance(id: string): Instance | undefined {
    return this.open.get(id)?.instance
  }

  instances(): Instance[] {
    return [...this.open.values()].map(open => open.instance)
  }
}
