import { insertNewlineAndIndent } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { DecorationSet, EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { beforeBreak, hiddenKeys, hiddenRules, move, placeCaret, remove, removeTo, settle, typedAt } from '../frontend/editor/hidden-rules.ts'

// x **bold** y, then ## Title: the bold markers at 2-4 and 8-10, the heading's marker at 13-16
const bold = 'x **bold** y\n## Title'
const boldMarks: Mark[] = [
  { kind: 'hide', from: 2, to: 4, group: 'b', edge: 'open' },
  { kind: 'mark', from: 4, to: 8, style: 'strong' },
  { kind: 'hide', from: 8, to: 10, group: 'b', edge: 'close' },
  { kind: 'line', from: 13, style: 'h2' },
  { kind: 'hide', from: 13, to: 16 },
]
// **a** b, then a bullet drawn as a widget over "- " at 8-10 before **c**
const list = '**a** b\n- **c**'
const listMarks: Mark[] = [
  { kind: 'hide', from: 0, to: 2, group: 'a', edge: 'open' },
  { kind: 'hide', from: 3, to: 5, group: 'a', edge: 'close' },
  { kind: 'widget', from: 8, to: 10, text: '•' },
  { kind: 'hide', from: 10, to: 12, group: 'c', edge: 'open' },
  { kind: 'hide', from: 13, to: 15, group: 'c', edge: 'close' },
]

function note(text: string, marks: Mark[], anchor = 0, head = anchor): EditorState {
  const state = EditorState.create({ doc: text, extensions: [pluginMarks] })
  return state.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }), selection: { anchor, head } }).state
}

const sets = (state: EditorState): DecorationSet[] => [state.field(pluginMarks).drawn.hidden]

// The state once the drawer's settling ran, as it does after every update
function settled(state: EditorState): EditorState {
  const selection = settle(state, sets(state))
  return selection === null ? state : state.update({ selection }).state
}

type Command = (state: EditorState, sets: DecorationSet[]) => TransactionSpec | null
function press(state: EditorState, command: Command): EditorState {
  const spec = command(state, sets(state))
  return settled(spec === null ? state : state.update(spec).state)
}

const right: Command = (state, given) => move(state, given, true, false)
const left: Command = (state, given) => move(state, given, false, false)
const shiftRight: Command = (state, given) => move(state, given, true, true)
const shiftLeft: Command = (state, given) => move(state, given, false, true)
const backspace: Command = (state, given) => remove(state, given, false)
const del: Command = (state, given) => remove(state, given, true)

const head = (state: EditorState) => state.selection.main.head
const selected = (state: EditorState) => state.sliceDoc(state.selection.main.from, state.selection.main.to)

describe("the caret's rest beside hidden text", () => {
  it('rests before hidden text with visible text to its left, so typing after a bold word stays bold', () => {
    for (const [at, rest] of [[10, 8], [9, 8], [8, 8], [4, 2], [3, 2]]) expect(head(settled(note(bold, boldMarks, at)))).toBe(rest)
  })

  it('rests after hidden text that starts its line, so typing at a heading or a bold first word joins it', () => {
    for (const [at, rest] of [[13, 16], [14, 16]]) expect(head(settled(note(bold, boldMarks, at)))).toBe(rest)
    expect(head(settled(note(list, listMarks, 0)))).toBe(2)
  })

  it("counts a widget as visible text, resting after a bullet and before the item's hidden marker", () => {
    expect(head(settled(note(list, listMarks, 12)))).toBe(10)
    expect(head(settled(note(list, listMarks, 8)))).toBe(10)
  })

  it('leaves a caret in visible text where it is and settles each place once', () => {
    const inText = note(bold, boldMarks, 6)
    expect(settle(inText, sets(inText))).toBe(null)
    for (let at = 0; at <= bold.length; at++) {
      const once = settled(note(bold, boldMarks, at))
      expect(settle(once, sets(once))).toBe(null)
    }
  })

  it('treats a shown element as visible text', () => {
    const state = note(bold, boldMarks.filter(mark => mark.kind !== 'hide' || mark.group !== 'b'), 10)
    expect(settle(state, sets(state))).toBe(null)
  })
})

// A callout whose marker "> [!note] " at 0-10 is hidden with an icon at a point after it, then ab cd at 16-21 with a
// widget at a point after ab and another at the end of the note
const callout = '> [!note] Title\nab cd'
const calloutMarks: Mark[] = [
  { kind: 'line', from: 0, style: 'quote', group: 'c' },
  { kind: 'hide', from: 0, to: 10, group: 'c' },
  { kind: 'widget', from: 10, to: 10, text: 'i', group: 'c' },
  { kind: 'widget', from: 18, to: 18, text: '*' },
  { kind: 'widget', from: 21, to: 21, text: '.' },
]
const drawnPoints = (state: EditorState) => {
  const out: number[] = []
  sets(state)[0].between(0, state.doc.length, (from, to) => {
    if (from === to) out.push(from)
  })
  return out
}

describe('the caret beside a widget at a point', () => {
  it('rests after hidden text opening the line and the widget at a point there, so typing joins the title', () => {
    for (let at = 0; at <= 10; at++) expect(head(settled(note(callout, calloutMarks, at)))).toBe(10)
    const alone = note('ab\ncd', [{ kind: 'widget', from: 3, to: 3, text: '>' }], 3)
    expect(settle(alone, sets(alone))).toBe(null)
  })

  it('stays where it is beside a widget at a point mid-line or at the end of the note', () => {
    for (const at of [17, 18, 19, 21]) {
      const state = note(callout, calloutMarks, at)
      expect(settle(state, sets(state))).toBe(null)
    }
  })

  it('steps with the arrows by the characters around a widget at a point, which holds no place of its own', () => {
    let state = note(callout, calloutMarks, 17)
    const heads: number[] = []
    for (let i = 0; i < 5; i++) heads.push(head(state = press(state, right)))
    expect(heads).toEqual([18, 19, 20, 21, 21])
    expect(head(press(note(callout, calloutMarks, 18), left))).toBe(17)
  })

  it('keeps a widget at a point before text typed at its place, where its caret is drawn', () => {
    const state = note(callout, calloutMarks, 18).update({ changes: { from: 18, insert: 'x' }, selection: { anchor: 19 } }).state
    expect(state.doc.toString()).toBe('> [!note] Title\nabx cd')
    expect(drawnPoints(state)).toEqual([10, 18, 22])
  })

  it('takes the characters beside a widget at a point with Backspace and Delete and leaves the widget', () => {
    const back = press(note(callout, calloutMarks, 18), backspace)
    expect(back.doc.toString()).toBe('> [!note] Title\na cd')
    expect(drawnPoints(back)).toEqual([10, 17, 20])
    expect(press(note(callout, calloutMarks, 18), del).doc.toString()).toBe('> [!note] Title\nabcd')
  })

  it("takes the line break before hidden text and a widget at a point opening a line and leaves both, at the note's start nothing", () => {
    const text = 'ab\n> [!note] Title'
    const marks: Mark[] = [{ kind: 'hide', from: 3, to: 13, group: 'c' }, { kind: 'widget', from: 13, to: 13, text: 'i', group: 'c' }]
    const back = press(note(text, marks, 13), backspace)
    expect(back.doc.toString()).toBe('ab> [!note] Title')
    expect(head(back)).toBe(2)
    expect(drawnPoints(back)).toEqual([12])
    const first = press(note(callout, calloutMarks, 10), backspace)
    expect(first.doc.toString()).toBe(callout)
    expect(drawnPoints(first)).toEqual([10, 18, 21])
  })

  it("leaves out a widget at a point inside its own plugin's hidden text and draws one at its edges", () => {
    const text = '0123456789 x'
    const inside: Mark = { kind: 'widget', from: 5, to: 5, text: 'w' }
    const marks: Mark[] = [
      { kind: 'hide', from: 0, to: 10 },
      inside,
      { kind: 'widget', from: 0, to: 0, text: 'a' },
      { kind: 'widget', from: 10, to: 10, text: 'b' },
    ]
    expect(drawnPoints(note(text, marks))).toEqual([0, 10])
    for (let at = 0; at <= 10; at++) expect(head(settled(note(text, marks, at)))).toBe(10)
    // Hidden ranges that only touch leave a point between them drawn, overlapping ones hold it
    expect(drawnPoints(note(text, [{ kind: 'hide', from: 0, to: 5 }, { kind: 'hide', from: 5, to: 10 }, inside]))).toEqual([5])
    expect(drawnPoints(note(text, [{ kind: 'hide', from: 0, to: 6 }, { kind: 'hide', from: 4, to: 10 }, inside]))).toEqual([])
  })

  it("draws a widget at a point inside another plugin's hidden text, which the plugin can't see", () => {
    const state = note('0123456789 x', [{ kind: 'hide', from: 0, to: 10 }]).update({
      effects: setMarks.of({ owner: 'other', set: 's', marks: [{ kind: 'widget', from: 5, to: 5, text: 'w' }] }),
    }).state
    expect(drawnPoints(state)).toEqual([5])
  })
})

// A setext heading's underline at 6-8 hidden whole, then two lines hidden whole by one range at 6-21
const setext = 'Title\n==\nbody'
const underline: Mark[] = [{ kind: 'line', from: 0, style: 'h1' }, { kind: 'hide', from: 6, to: 8 }]
const twoLines = 'text\n\n[^1]: a\n[^2]: b\nend'
const block: Mark[] = [{ kind: 'hide', from: 6, to: 21 }]
// What the footnotes plugin sends: one range from the end of the last line above the definitions to the note's end
const footnotes = 'text\n\n[^1]: a\n[^2]: b'
const definitions: Mark[] = [{ kind: 'hide', from: 4, to: 21, group: 'definitions', edge: 'close' }]

describe('a line hidden whole, which has no place on screen for the caret (D-300)', () => {
  it('rests the caret at the end of the line above, so a key typed lands where the caret is drawn', () => {
    for (const at of [6, 7, 8]) expect(head(settled(note(setext, underline, at)))).toBe(5)
    for (let at = 6; at <= 21; at++) expect(head(settled(note(twoLines, block, at)))).toBe(5)
  })

  it("rests the caret at the start of the line below at the note's start, and at the end of the line above at its end", () => {
    for (const at of [0, 1, 2]) expect(head(settled(note('==\nbody', [{ kind: 'hide', from: 0, to: 2 }], at)))).toBe(3)
    for (const at of [6, 7, 8, 9]) expect(head(settled(note('Title\n---', [{ kind: 'hide', from: 6, to: 9 }], at)))).toBe(5)
  })

  it('rests the caret past lines hidden whole one after another, and where it is when the whole note is hidden', () => {
    const stacked: Mark[] = [{ kind: 'hide', from: 2, to: 5 }, { kind: 'hide', from: 6, to: 9 }]
    for (let at = 2; at <= 9; at++) expect(head(settled(note('a\n---\n***\nb', stacked, at)))).toBe(1)
    const first: Mark[] = [{ kind: 'hide', from: 0, to: 3 }, { kind: 'hide', from: 4, to: 7 }]
    for (let at = 0; at <= 7; at++) expect(head(settled(note('---\n***\nb', first, at)))).toBe(8)
    for (let at = 0; at <= 3; at++) expect(head(settled(note('---', [{ kind: 'hide', from: 0, to: 3 }], at)))).toBe(3)
    for (let at = 0; at <= 7; at++) {
      const once = settled(note('---\n***', first, at))
      expect(settle(once, sets(once))).toBe(null)
    }
  })

  // Lines hidden with the line break after them leave the empty line below them on screen, as one row
  it('rests the caret on an empty line below lines hidden with their line break, from any place in them (EP-19.73)', () => {
    const above: Mark[] = [{ kind: 'hide', from: 4, to: 12 }]
    for (let at = 4; at <= 12; at++) expect(head(settled(note('top\n@a1\n@a2\n\nend', above, at)))).toBe(12)
    for (let at = 0; at <= 8; at++) expect(head(settled(note('@a1\n@a2\n\nend', [{ kind: 'hide', from: 0, to: 8 }], at)))).toBe(8)
    expect(head(settled(note('top\n@a1\n', [{ kind: 'hide', from: 4, to: 8 }], 8)))).toBe(8)
    // With text on the line the caret rests before it, and with no break hidden the empty line is a row of its own
    expect(head(settled(note('top\n@a1\nend', [{ kind: 'hide', from: 4, to: 8 }], 8)))).toBe(8)
    expect(head(settled(note('top\n@a1\n\nend', [{ kind: 'hide', from: 4, to: 7 }], 8)))).toBe(8)
  })

  it('leaves the caret on an empty line between two hidden ranges, never in the text hidden after it (EP-19.73)', () => {
    const around: Mark[] = [{ kind: 'hide', from: 0, to: 4 }, { kind: 'hide', from: 4, to: 8 }]
    for (const text of ['@a1\n\n@b1', '@a1\n\n@b1\nend']) {
      const state = note(text, around, 4)
      expect(settle(state, sets(state))).toBe(null)
    }
    // One range over the empty line too hides it, whatever other ranges meet there
    expect(head(settled(note('@a1\n\n@b1\nend', [{ kind: 'hide', from: 0, to: 8 }], 4)))).toBe(9)
    expect(head(settled(note('@a1\n\n@b1\nend', [{ kind: 'hide', from: 0, to: 8 }, ...around], 4)))).toBe(9)
  })

  // A click right of that row and an arrow land elsewhere in the lines hidden around it
  it('brings the caret to that empty line from any place in the lines hidden around it, the way it travels too (EP-19.73)', () => {
    const between: Mark[] = [{ kind: 'hide', from: 4, to: 8 }, { kind: 'hide', from: 8, to: 12 }]
    for (const text of ['top\n@a1\n\n@b1', 'top\n@a1\n\n@b1\nend']) {
      for (let at = 4; at <= 12; at++) {
        for (const from of [null, 0, text.length]) {
          const state = note(text, between, at)
          expect(settle(state, sets(state), from)?.main.head ?? at, `${at} from ${from}`).toBe(8)
        }
      }
      expect(head(press(note(text, between, 3), right))).toBe(8)
      expect(head(press(note(text, between, 8), left))).toBe(3)
    }
    const below = note('top\n@a1\n\n@b1\nend', between, 13)
    expect(head(press(below, left))).toBe(8)
    expect(head(press(note('top\n@a1\n\n@b1\nend', between, 8), right))).toBe(13)
    // Two empty lines with each break hidden are one row, and a caret on either stays
    const two: Mark[] = [{ kind: 'hide', from: 0, to: 4 }, { kind: 'hide', from: 4, to: 5 }, { kind: 'hide', from: 5, to: 9 }]
    for (const [at, rest] of [[0, 4], [4, 4], [5, 5], [7, 4], [9, 4]]) expect(head(settled(note('@a1\n\n\n@b1', two, at)))).toBe(rest)
  })

  it('brings the caret to that empty line past a widget drawn on its row (EP-19.73)', () => {
    const between: Mark[] = [{ kind: 'hide', from: 4, to: 8 }, { kind: 'hide', from: 8, to: 12 }]
    for (const place of [4, 8, 12]) {
      const marks: Mark[] = [...between, { kind: 'widget', from: place, to: place, text: 'i' }]
      for (let at = 4; at <= 12; at++) expect(head(settled(note('top\n@a1\n\n@b1', marks, at))), `widget at ${place}, put at ${at}`).toBe(8)
    }
  })

  // Hidden marks and a plugin's marks come as sets of their own, in either order
  it('takes no line for that empty line that another set of marks hides, whichever comes first (EP-19.73)', () => {
    const text = '@a1\n\n@b1\nend'
    const [over, after] = [0, 4].map(from => sets(note(text, [{ kind: 'hide', from, to: 8 }])))
    for (const both of [[...after!, ...over!], [...over!, ...after!]]) {
      expect(settle(note(text, [], 4), both)?.main.head).toBe(9)
    }
  })

  it('rests the caret before a widget over the line break above lines hidden down to an empty line (EP-19.73)', () => {
    const marks: Mark[] = [{ kind: 'hide', from: 0, to: 3 }, { kind: 'widget', from: 3, to: 4, text: 'w' }, { kind: 'hide', from: 4, to: 8 }]
    expect(head(settled(note('## \n@a1\n\nend', marks, 0)))).toBe(3)
  })

  it('deletes and breaks the line on that empty line alone, leaving the hidden lines (EP-19.73)', () => {
    const state = note('top\n@a1\n\nend', [{ kind: 'hide', from: 4, to: 8 }], 8)
    expect(backspace(state, sets(state))).toBe(null)
    expect(press(state, del).doc.toString()).toBe('top\n@a1\nend')
    expect(beforeBreak(state, sets(state))).toBe(null)
    expect(head(press(state, left))).toBe(3)
    expect(head(press(state, right))).toBe(9)
    const between = note('@a1\n\n@b1', [{ kind: 'hide', from: 0, to: 4 }, { kind: 'hide', from: 4, to: 8 }], 4)
    expect(beforeBreak(between, sets(between))).toBe(null)
  })

  it('leaves the caret on a hidden line a widget draws on, such as an untitled callout with its icon', () => {
    const state = note('> [!note]\nab', [{ kind: 'hide', from: 0, to: 9 }, { kind: 'widget', from: 9, to: 9, text: 'i' }], 9)
    expect(settle(state, sets(state))).toBe(null)
  })

  it('settles each place in a note with lines hidden whole once', () => {
    for (let at = 0; at <= setext.length; at++) {
      const once = settled(note(setext, underline, at))
      expect(settle(once, sets(once))).toBe(null)
    }
    for (let at = 0; at <= twoLines.length; at++) {
      const once = settled(note(twoLines, block, at))
      expect(settle(once, sets(once))).toBe(null)
    }
  })

  it('steps the arrows over it between the end of the line above and the start of the line below', () => {
    let state = note(setext, underline, 3)
    const heads: number[] = []
    for (let i = 0; i < 4; i++) heads.push(head(state = press(state, right)))
    expect(heads).toEqual([4, 5, 9, 10])
    const back: number[] = []
    for (let i = 0; i < 4; i++) back.push(head(state = press(state, left)))
    expect(back).toEqual([9, 5, 4, 3])
    expect(head(press(note(twoLines, block, 5), right))).toBe(22)
    expect(head(press(note(twoLines, block, 22), left))).toBe(5)
  })

  it("stops the arrows at the note's edge when it is hidden whole beyond the caret", () => {
    expect(head(press(note('Title\n---', [{ kind: 'hide', from: 6, to: 9 }], 5), right))).toBe(5)
    expect(head(press(note('==\nbody', [{ kind: 'hide', from: 0, to: 2 }], 3), left))).toBe(3)
  })

  const wordBack: Command = (state, given) => removeTo(state, given, false, 'word')
  const wordOn: Command = (state, given) => removeTo(state, given, true, 'word')
  const lineBack: Command = (state, given) => removeTo(state, given, false, 'line')
  const lineOn: Command = (state, given) => removeTo(state, given, true, 'line')
  // The keys that delete backward and forward, none of which takes the hidden text or the line break beside it, since the
  // break alone leaves the text beside it joined to text the human can't see
  const stops = (text: string, marks: Mark[], at: number, forward: boolean) => {
    for (const command of forward ? [del, wordOn, lineOn] : [backspace, wordBack, lineBack]) {
      const state = note(text, marks, at)
      expect(command(state, sets(state))).toBe(null)
    }
  }

  it('stops every key that deletes at it, from the line below and from the line above', () => {
    stops(setext, underline, 9, false)
    stops(setext, underline, 5, true)
    stops('==\nbody', [{ kind: 'hide', from: 0, to: 2 }], 3, false)
    stops('Title\n---', [{ kind: 'hide', from: 6, to: 9 }], 5, true)
  })

  it('stops them at several lines hidden by one range and at lines hidden one after another', () => {
    stops(twoLines, block, 22, false)
    stops(twoLines, block, 5, true)
    const stacked: Mark[] = [{ kind: 'hide', from: 2, to: 5 }, { kind: 'hide', from: 6, to: 9 }]
    stops('a\n---\n***\nb', stacked, 10, false)
    stops('a\n---\n***\nb', stacked, 1, true)
  })

  it('stops them at lines hidden by a range that starts at the end of the line above, on both sides', () => {
    const text = `${footnotes}\nend`
    stops(text, definitions, 22, false)
    stops(text, definitions, 4, true)
  })

  it("stops Backspace on a callout's own hidden line with its icon when the line above is hidden whole", () => {
    const text = 'a\n---\n> [!note]\nb'
    const marks: Mark[] = [{ kind: 'hide', from: 2, to: 5 }, { kind: 'hide', from: 6, to: 15 }, { kind: 'widget', from: 15, to: 15, text: 'i' }]
    stops(text, marks, 15, false)
  })

  it('deletes within the lines beside it as anywhere', () => {
    expect(press(note(setext, underline, 5), backspace).doc.toString()).toBe('Titl\n==\nbody')
    expect(press(note(setext, underline, 9), del).doc.toString()).toBe('Title\n==\nody')
    expect(press(note(setext, underline, 5), wordBack).doc.toString()).toBe('\n==\nbody')
    expect(press(note(setext, underline, 9), lineOn).doc.toString()).toBe('Title\n==\n')
  })

  it('takes the text of a note hidden whole on Backspace or Delete', () => {
    for (const command of [backspace, del]) expect(press(note('---', [{ kind: 'hide', from: 0, to: 3 }], 3), command).doc.toString()).toBe('')
  })

  it("takes the footnotes' definitions as one place after the last line, which no key deletes into", () => {
    for (let at = 4; at <= footnotes.length; at++) expect(head(settled(note(footnotes, definitions, at)))).toBe(4)
    expect(head(press(note(footnotes, definitions, 4), right))).toBe(4)
    expect(head(press(note(footnotes, definitions, 4), left))).toBe(3)
    stops(footnotes, definitions, 4, true)
    expect(press(note(footnotes, definitions, 4), backspace).doc.toString()).toBe('tex\n\n[^1]: a\n[^2]: b')
    for (const command of [wordBack, lineBack]) expect(press(note(footnotes, definitions, 4), command).doc.toString()).toBe('\n\n[^1]: a\n[^2]: b')
  })

  // A step of Shift with an arrow takes the line break before the hidden line, which goes with no key while the line is
  // left out, and the next takes the line in with the break past it (EP-19.25)
  it('is taken into a selection by Shift with an arrow only with the line break on its other side, and deleted with both', () => {
    const once = press(note(setext, underline, 5), shiftRight)
    expect(selected(once)).toBe('\n')
    expect(press(once, del).doc.toString()).toBe(setext)
    const twice = press(once, shiftRight)
    expect(selected(twice)).toBe('\n==\n')
    expect(press(twice, del).doc.toString()).toBe('Titlebody')
    const up = press(note(setext, underline, 9), shiftLeft)
    expect(selected(up)).toBe('\n')
    expect(press(up, backspace).doc.toString()).toBe(setext)
    expect(selected(press(up, shiftLeft))).toBe('\n==\n')
  })
})

describe('a line typed on whose text its plugin hides whole', () => {
  // The drawer's state with its rules, as the editor makes it, marked for its text
  const drawer = (text: string, marks: Mark[], at: number) => settled(EditorState.create({ doc: text, extensions: [pluginMarks, hiddenRules], selection: { anchor: at } })
    .update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }) }).state)
  const answer = (state: EditorState, marks: Mark[], owner = 'marks') =>
    settled(state.update({ effects: setMarks.of({ owner, set: 's', marks }) }).state)
  const type = (state: EditorState, text: string) => settled(state.update({ changes: { from: head(state), insert: text }, selection: { anchor: head(state) + text.length }, userEvent: 'input.type' }).state)
  const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
  const HEADING = 'abc\n## x'
  const emptied = () => press(drawer(HEADING, [hide(4, 7)], 8), backspace)

  it.each([
    ['a heading by Backspace', HEADING, [hide(4, 7)], backspace, 'abc\n## ', 7],
    ['a quote by Backspace', 'abc\n> x', [hide(4, 6)], backspace, 'abc\n> ', 6],
    ['a bold word by Backspace', 'abc\n**a**', [hide(4, 6), hide(7, 9)], backspace, 'abc\n****', 6],
    ['a heading by a word delete', 'abc\n## xyz', [hide(4, 7)], ((state, given) => removeTo(state, given, false, 'word')) as Command, 'abc\n## ', 7],
    ['a heading by a line delete', 'abc\n## xyz', [hide(4, 7)], ((state, given) => removeTo(state, given, false, 'line')) as Command, 'abc\n## ', 7],
  ] as [string, string, Mark[], Command, string, number][])('keeps the caret when it empties %s, so the next key lands on it', (_case, text, marks, command, left, at) => {
    const state = press(drawer(text, marks, text.length - (text.endsWith('**') ? 2 : 0)), command)
    expect([state.doc.toString(), head(state)]).toEqual([left, at])
    expect(type(state, 'y').doc.toString()).toBe(`${left.slice(0, at)}y${left.slice(at)}`)
  })

  it('keeps it where the last line above the footnotes is emptied, until their plugin answers', () => {
    const state = press(drawer('abc\nx\n\n[^1]: a', [hide(5, 14)], 5), backspace)
    expect([state.doc.toString(), head(state)]).toEqual(['abc\n\n\n[^1]: a', 4])
  })

  it('keeps it when text composed after the marker is cancelled', () => {
    const typed = type(emptied(), 'ni')
    const cancelled = settled(typed.update({ changes: { from: 7, to: 9 }, selection: { anchor: 7 } }).state)
    expect([cancelled.doc.toString(), head(cancelled)]).toEqual(['abc\n## ', 7])
  })

  it('keeps it through the marks its plugin and another send for the text as it is', () => {
    let state = answer(emptied(), [hide(4, 7)])
    expect(head(state)).toBe(7)
    state = answer(state, [], 'links')
    expect(head(state)).toBe(7)
    state = answer(state, [])
    expect(head(state)).toBe(7)
    expect(head(answer(state, [hide(4, 7)]))).toBe(7)
  })

  it('keeps it on a line its plugin hides whole once it is typed, and rests it off that line once it left', () => {
    const state = answer(type(drawer('abc\n--', [], 6), '-'), [hide(4, 7)])
    expect(head(state)).toBe(7)
    expect(head(settled(press(state, left).update({ selection: { anchor: 3 } }).state.update({ selection: { anchor: 7 } }).state))).toBe(3)
  })

  it('lets the arrows step through it, and rests the caret off it once it left', () => {
    let above = emptied()
    const heads: number[] = []
    for (let i = 0; i < 4; i++) heads.push(head(above = press(above, left)))
    expect(heads).toEqual([6, 5, 4, 3])
    expect(head(settled(above.update({ selection: { anchor: 7 } }).state))).toBe(3)
  })

  it('shows its text while the caret is on it, so the caret has a place on screen, and hides it once it left', () => {
    const hidden = (state: EditorState) => {
      const out: number[][] = []
      sets(state)[0].between(0, state.doc.length, (from, to) => void out.push([from, to]))
      return out
    }
    const state = press(drawer(`${HEADING}\n## z`, [hide(4, 7), hide(9, 12)], 8), backspace)
    expect(hidden(state)).toEqual([[8, 11]])
    expect(hidden(settled(state.update({ selection: { anchor: 3 } }).state))).toEqual([[4, 7], [8, 11]])
    expect(hidden(type(state, 'y'))).toEqual([[4, 7], [9, 12]])
    expect(hidden(drawer(HEADING, [hide(4, 7)], 8))).toEqual([[4, 7]])
  })

  it('takes the characters shown on a second Backspace, before the plugin answered and after', () => {
    expect(press(emptied(), backspace).doc.toString()).toBe('abc\n##')
    expect(press(answer(emptied(), [hide(4, 7)]), backspace).doc.toString()).toBe('abc\n##')
    const under = press(drawer('a\n---\n## x', [hide(2, 5), hide(6, 9)], 10), backspace)
    expect(press(under, backspace).doc.toString()).toBe('a\n---\n##')
  })
})

describe('a selection over hidden text', () => {
  it('takes the markers of an element it holds whole, so a copy gives the markdown', () => {
    expect(selected(settled(note(bold, boldMarks, 0, 10)))).toBe('x **bold**')
    expect(selected(settled(note(bold, boldMarks, 0, 8)))).toBe('x **bold**')
    expect(selected(settled(note(bold, boldMarks, 4, 8)))).toBe('**bold**')
  })

  it("leaves hidden text at its edges that belongs to an element it doesn't hold whole, so a cut takes only what it showed", () => {
    expect(selected(settled(note(bold, boldMarks, 6, 10)))).toBe('ld')
    expect(selected(settled(note(bold, boldMarks, 10, 0)))).toBe('x **bold**')
  })

  // ## Title, then **a** b, hidden with no group as any plugin may send it: such text belongs to its line
  it('takes hidden text with no group when it holds its whole line, so select-all copies the markdown and a cut line leaves nothing', () => {
    const text = '## Title\n**a** b'
    const plain: Mark[] = [{ kind: 'hide', from: 0, to: 3 }, { kind: 'hide', from: 9, to: 11 }, { kind: 'hide', from: 12, to: 14 }]
    expect(selected(settled(note(text, plain, 0, text.length)))).toBe(text)
    expect(selected(settled(note(bold, boldMarks, 21, 13)))).toBe('## Title')
    expect(press(note(text, plain, 0, 8), backspace).doc.toString()).toBe('\n**a** b')
    expect(selected(settled(note(text, plain, 11, 14)))).toBe('a')
  })

  it('keeps hidden text between the visible text it holds', () => {
    expect(selected(settled(note(bold, boldMarks, 1, 21)))).toBe(' **bold** y\n## Title')
  })
})

describe('the arrows', () => {
  it('step over hidden text to the next character the human sees, never staying at one spot', () => {
    let state = note(bold, boldMarks, 0)
    const heads: number[] = []
    for (let i = 0; i < 15; i++) heads.push(head(state = press(state, right)))
    expect(heads).toEqual([1, 2, 5, 6, 7, 8, 11, 12, 16, 17, 18, 19, 20, 21, 21])
    const back: number[] = []
    for (let i = 0; i < 15; i++) back.push(head(state = press(state, left)))
    expect(back).toEqual([20, 19, 18, 17, 16, 12, 11, 8, 7, 6, 5, 2, 1, 0, 0])
  })

  it('step over a widget as one character', () => {
    let state = note(list, listMarks, 7)
    state = press(state, right)
    expect(head(state)).toBe(10)
    expect(head(press(state, right))).toBe(13)
    expect(head(press(state, left))).toBe(7)
  })

  it('extend a selection by what the human sees and collapse one to its end', () => {
    let state = note(bold, boldMarks, 6)
    for (let i = 0; i < 3; i++) state = press(state, shiftRight)
    expect([state.selection.main.anchor, head(state)]).toEqual([6, 11])
    expect(head(press(note(bold, boldMarks, 2, 10), right))).toBe(8)
  })
})

describe('Backspace and Delete', () => {
  it("take the visible character before or after a run's hidden markers, never a marker", () => {
    for (const at of [8, 9, 10]) expect(press(note(bold, boldMarks, at), backspace).doc.toString()).toBe('x **bol** y\n## Title')
    for (const at of [8, 10]) expect(press(note(bold, boldMarks, at), del).doc.toString()).toBe('x **bold**y\n## Title')
    expect(press(note(bold, boldMarks, 2), backspace).doc.toString()).toBe('x**bold** y\n## Title')
    expect(press(note(bold, boldMarks, 4), del).doc.toString()).toBe('x **old** y\n## Title')
  })

  it('take the line break before a heading, never its marker', () => {
    expect(press(note(bold, boldMarks, 16), backspace).doc.toString()).toBe('x **bold** y## Title')
  })

  it('take a line hidden whole, such as a rule, with one line break', () => {
    const text = 'abc\n\n---\ndef'
    const rule: Mark[] = [{ kind: 'line', from: 5, style: 'rule' }, { kind: 'hide', from: 5, to: 8 }]
    expect(press(note(text, rule, 8), backspace).doc.toString()).toBe('abc\n\ndef')
    expect(press(note(text, rule, 8), del).doc.toString()).toBe('abc\n\ndef')
    expect(press(note('---', [{ kind: 'hide', from: 0, to: 3 }], 3), backspace).doc.toString()).toBe('')
  })

  it('take a widget whole', () => {
    expect(press(note(list, listMarks, 10), backspace).doc.toString()).toBe('**a** b\n**c**')
    expect(press(note(list, listMarks, 7), del).doc.toString()).toBe('**a** b- **c**')
  })

  it('take a selection as far as it holds hidden text', () => {
    expect(press(note(bold, boldMarks, 6, 10), backspace).doc.toString()).toBe('x **bo** y\n## Title')
    expect(press(note(bold, boldMarks, 0, 10), del).doc.toString()).toBe(' y\n## Title')
  })

  it('leaves the caret at the end of what went when the marker there goes too, before the selection is settled', () => {
    const text = 'x\n~~~\nde\n~~~\n**b** y'
    const fences: Mark[] = [[2, 5], [9, 12]].map(([from, to]) => ({ kind: 'hide', from, to, group: 'f' }))
    const state = note(text, [...fences, { kind: 'hide', from: 13, to: 15, group: 'b' }, { kind: 'hide', from: 16, to: 18, group: 'b' }], 6, 16)
    const spec = remove(state, sets(state), true)!
    const next = state.update(spec).state
    expect(next.doc.toString()).toBe('x\n~~~\n~~~\n y')
    expect(head(next)).toBe(10)
  })

  it('do nothing at the ends of the note', () => {
    expect(remove(note(bold, boldMarks, 0), sets(note(bold, boldMarks)), false)).toBe(null)
    expect(remove(note(bold, boldMarks, 21), sets(note(bold, boldMarks)), true)).toBe(null)
  })

  it('take a word with Ctrl less any hidden text inside it', () => {
    const word = (at: number, forward: boolean) => press(note(bold, boldMarks, at), (state, given) => removeTo(state, given, forward, 'word')).doc.toString()
    expect(word(8, false)).toBe('x **** y\n## Title')
    expect(word(11, false)).toBe('x **bold**y\n## Title')
    expect(word(2, true)).toBe('x **** y\n## Title')
  })

  it('take a word with Ctrl less a hidden range that starts lines above, with a shorter one beside its start', () => {
    const marks: Mark[] = [{ kind: 'hide', from: 1, to: 9 }, { kind: 'hide', from: 1, to: 2, edge: 'close' }, { kind: 'hide', from: 11, to: 12 }]
    const state = note(' .\nbdc baa. ', marks, 10)
    expect(removeTo(state, sets(state), false, 'word')?.changes).toEqual([{ from: 9, to: 10 }])
  })
})

describe('Enter', () => {
  // The caret moved where the break goes, then CodeMirror's own Enter
  function enter(state: EditorState): string {
    const spec = beforeBreak(state, sets(state))
    let out = spec === null ? state : state.update(spec).state
    insertNewlineAndIndent({ state: out, dispatch: tr => { out = tr.state } })
    return out.doc.toString()
  }

  it('breaks the line after a closing marker and before an opening one, never inside hidden text', () => {
    expect(enter(note('x **bold**', boldMarks.slice(0, 3), 8))).toBe('x **bold**\n')
    expect(enter(note(list, listMarks, 13))).toBe('**a** b\n- **c**\n')
    expect(enter(note(bold, boldMarks, 2))).toBe('x \n**bold** y\n## Title')
    expect(enter(note(bold, boldMarks, 16))).toBe('x **bold** y\n\n## Title')
  })

  it('takes a marker with no edge after a space as opening and any other as closing', () => {
    const plain: Mark[] = [{ kind: 'hide', from: 2, to: 4 }, { kind: 'hide', from: 8, to: 10 }]
    expect(enter(note('x **bold**', plain, 8))).toBe('x **bold**\n')
    expect(enter(note('x **bold**', plain, 2))).toBe('x \n**bold**')
  })

  it('goes by the marker sent first of two hidden over one range', () => {
    const marker = (edge: 'open' | 'close'): Mark => ({ kind: 'hide', from: 2, to: 4, edge })
    const at = (marks: Mark[]) => {
      const state = note('ab**cd', marks, 3)
      return beforeBreak(state, sets(state))?.selection
    }
    expect(at([marker('close'), marker('open')])).toEqual({ anchor: 4 })
    expect(at([marker('open'), marker('close')])).toEqual({ anchor: 2 })
  })

  // The footnotes' definitions are one hidden piece to the note's end that says it closes. Past it, the break would be made
  // after them, where the human sees nothing change
  it('breaks the line where it ends when what is hidden there goes on over the lines below', () => {
    const below = '\n\n[^1]: one\n[^2]: two'
    const block = (from: number, text: string): Mark => ({ kind: 'hide', from, to: text.length, group: 'definitions', edge: 'close' })
    const plain = `Body${below}`
    expect(enter(note(plain, [block(4, plain)], 4))).toBe(`Body\n${below}`)
    const none = 'Body\n[^1]: one'
    expect(enter(note(none, [block(4, none)], 4))).toBe('Body\n\n[^1]: one')
    // After the bold's own marker, from any place of the hidden stretch
    const styled = `x **bold**${below}`
    for (const at of [8, 10]) expect(enter(note(styled, [...boldMarks.slice(0, 3), block(10, styled)], at)), `caret at ${at}`).toBe(`x **bold**\n${below}`)
  })

  it('still breaks after a closing marker that starts within the line and ends on the next, as a link\'s title does', () => {
    const text = 'see [a](u "one\ntwo") end'
    const link: Mark[] = [{ kind: 'hide', from: 4, to: 5, group: 'l', edge: 'open' }, { kind: 'hide', from: 6, to: 20, group: 'l', edge: 'close' }]
    expect(enter(note(text, link, 6))).toBe('see [a](u "one\ntwo")\nend')
  })
})

describe('the keys', () => {
  // A view as far as the keys use one. composing stays false until a composition's first change, so the keys ask
  // whether one started
  function keyView(state: EditorState, compositionStarted = false) {
    const view = {
      state,
      composing: false,
      compositionStarted,
      // A line of one row
      moveToLineBoundary({ head }: { head: number }, forward: boolean) {
        const line = view.state.doc.lineAt(head)
        return { head: forward ? line.to : line.from }
      },
      dispatch(spec: TransactionSpec) {
        view.state = view.state.update(spec).state
      },
    }
    return view
  }

  // The doc after a key, as the PC or the Mac binds it, or null when the rules leave the key to CodeMirror
  function pressKey(state: EditorState, name: string, mac = false, composing = false): string | null {
    const shift = name.startsWith('Shift-')
    const bare = shift ? name.slice(6) : name
    const binding = hiddenKeys.find(one => (mac ? one.mac ?? one.key : one.key) === bare)
    const run = shift ? binding?.shift : binding?.run
    if (run === undefined) throw new Error(`no binding for ${name}`)
    const view = keyView(state, composing)
    return run(view as unknown as EditorView) ? settled(view.state).doc.toString() : null
  }

  it('run the rules for every key CodeMirror deletes with on the PC', () => {
    expect(pressKey(note(bold, boldMarks, 10), 'Backspace')).toBe('x **bol** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 10), 'Shift-Backspace')).toBe('x **bol** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Delete')).toBe('x **bold**y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Mod-Backspace')).toBe('x **** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 2), 'Mod-Delete')).toBe('x **** y\n## Title')
  })

  it('run the rules for every key CodeMirror deletes with on the Mac and leave hidden text out of a swap', () => {
    expect(pressKey(note(bold, boldMarks, 10), 'Ctrl-h', true)).toBe('x **bol** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Ctrl-d', true)).toBe('x **bold**y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Ctrl-k', true)).toBe('x **bold**\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Alt-Backspace', true)).toBe('x **** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Ctrl-Alt-h', true)).toBe('x **** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 2), 'Alt-Delete', true)).toBe('x **** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Mod-Backspace', true)).toBe('**** y\n## Title')
    expect(pressKey(note(bold, boldMarks, 2), 'Mod-Delete', true)).toBe('x ****\n## Title')
    expect(pressKey(note(bold, boldMarks, 8), 'Ctrl-t', true)).toBe(bold)
    expect(pressKey(note(bold, boldMarks, 6), 'Ctrl-t', true)).toBe(null)
  })

  it('do nothing from the start of an IME composition, before its first change too', () => {
    expect(pressKey(note(bold, boldMarks, 10), 'Backspace', false, true)).toBe(null)
    expect(pressKey(note(bold, boldMarks, 10), 'ArrowRight', false, true)).toBe(null)
  })
})

describe('a caret a plugin placed in answer to the human', () => {
  // The editor's state with its rules, the cursor at the end of "bold", then a plugin's edit putting the closing marker
  // back with the cursor at pos
  function placed(pos: number): EditorState {
    const state = EditorState.create({ doc: bold, extensions: [pluginMarks, hiddenRules], selection: { anchor: 8 } })
      .update({ effects: setMarks.of({ owner: 'marks', set: 's', marks: boldMarks }) }).state
    return settled(state.update({ changes: { from: 8, to: 10, insert: '**' }, selection: { anchor: pos }, effects: placeCaret.of(pos) }).state)
  }

  it('stays just after a closing marker, so typing goes past the run', () => {
    const state = placed(10)
    expect(head(state)).toBe(10)
    expect(state.update({ changes: { from: 10, insert: ' next' } }).state.doc.toString()).toBe('x **bold** next y\n## Title')
  })

  it('takes text typed there past the closing marker, where Chromium puts it before the hidden text', () => {
    const state = placed(10)
    expect(typedAt(state, sets(state), 8, 8)).toBe(10)
    expect(typedAt(state, sets(state), 4, 4)).toBe(null)
    expect(typedAt(placed(3), sets(placed(3)), 2, 2)).toBe(null)
  })

  it('rests as any caret once the human moves it there or after it typed', () => {
    const state = placed(10)
    expect(head(settled(state.update({ selection: { anchor: 10 } }).state))).toBe(8)
    expect(head(settled(state.update({ changes: { from: 0, insert: 'a' } }).state))).toBe(9)
  })

  it('rests on the empty line of hidden lines when placed after a closing marker in them (EP-19.73)', () => {
    const above: Mark[] = [{ kind: 'hide', from: 4, to: 7, edge: 'close' }, { kind: 'hide', from: 7, to: 8 }]
    const cases: [string, Mark[]][] = [['top\n@a1\n\nend', above], ['top\n@a1\n\n@b1\nend', [...above, { kind: 'hide', from: 8, to: 12 }]]]
    for (const [doc, marks] of cases) {
      const state = EditorState.create({ doc, extensions: [pluginMarks, hiddenRules] }).update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }) }).state
      expect(head(settled(state.update({ selection: { anchor: 7 }, effects: placeCaret.of(7) }).state)), doc).toBe(8)
    }
  })

  it('rests as any caret when placed anywhere but just after a closing marker', () => {
    expect(head(placed(3))).toBe(2)
  })
})
