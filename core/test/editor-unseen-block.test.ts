// @vitest-environment happy-dom
import { EditorState, StateEffect, Text } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import { bridgeCall, type Mark, MAX_MARKS } from '../api/editor.ts'
import { VERSION } from '../api/version.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// What a selection takes beside text a plugin hides with nothing of it seen, whatever made the selection and whatever
// removes it (EP-19.25). The marks go through the check of a plugin's call, on a real view

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { undo } = await import('@codemirror/commands')
const { pluginMarks } = await import('../frontend/editor/editor.ts')
const { remove } = await import('../frontend/editor/hidden-rules.ts')
const { EditorView } = await import('@codemirror/view')
type Note = Awaited<ReturnType<typeof note>>

function sent(marks: Mark[]): Mark[] {
  const call = bridgeCall.parse({ v: VERSION, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } })
  if (call.verb !== 'editor.decorate') throw new Error('another call')
  return call.args.marks
}

async function marked(text: string, marks: Mark[]) {
  const made = await note(text, false)
  await made.answer(sent(marks))
  return made
}

const SHIFT_LEFT: KeyboardEventInit = { key: 'ArrowLeft', shiftKey: true }
const SHIFT_RIGHT: KeyboardEventInit = { key: 'ArrowRight', shiftKey: true }
const pressed = (key: KeyboardEventInit, times = 1) => async (made: Note) => {
  for (let i = 0; i < times; i++) await made.press(key)
}
// What the mouse dragged from one place to another leaves
const dragged = (anchor: number, head: number) => async (made: Note) => {
  made.view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' })
  await made.range(made.view.state.selection.main.anchor, made.view.state.selection.main.head)
}
const fromMenu = (made: Note) => made.pick('selectAll')
const selected = ({ view: { state } }: Note) => state.sliceDoc(state.selection.main.from, state.selection.main.to)

// Every act that takes a selection away, with what it puts in its place
const carried = (text: string) => ({ getData: () => text, setData() {}, clearData() {}, files: [] })
const REMOVES: Record<string, KeyboardEventInit> = {
  'Delete': { key: 'Delete' },
  'Backspace': { key: 'Backspace' },
  'a word delete back': { key: 'Backspace', altKey: true },
  'a word delete on': { key: 'Delete', altKey: true },
  'a line delete back': { key: 'Backspace', metaKey: true },
  'a line delete on': { key: 'Delete', metaKey: true },
  'the delete to the end of the line': { key: 'k', ctrlKey: true },
}
// What the browser does itself where no rule took the event
const menuDelete = (inputType: string) => async (made: Note) => {
  if (await made.tell('beforeinput', { inputType, data: null })) await made.cut(made.view.state.selection.main)
}
const ACTS: Record<string, [act: (made: Note) => Promise<unknown>, put: string]> = {
  ...Object.fromEntries(Object.entries(REMOVES).map(([name, key]) => [name, [made => made.press(key), '']])),
  "the menu's Delete": [menuDelete('deleteContentBackward'), ''],
  "the menu's Delete on": [menuDelete('deleteContentForward'), ''],
  'a letter': [made => made.input('x'), 'x'],
  'Enter': [made => made.press({ key: 'Enter' }), '\n'],
  'a paste': [made => made.tell('paste', { clipboardData: carried('pasted') }), 'pasted'],
  // CodeMirror cuts only with the page's own selection in the note, which this page may not have, so its cut is made here
  'a cut': [async made => {
    if (await made.tell('cut', { clipboardData: carried('') })) await made.cut(made.view.state.selection.main)
  }, ''],
  // The browser reads the selection once the composition's start was told, then puts the text in its place
  'a composition': [async made => {
    await made.tell('compositionstart')
    const { from, to } = made.view.state.selection.main
    await made.change({ from, to, insert: 'ni' }, 'input.type.compose', from + 2)
  }, 'ni'],
}

const LINE = 'one two'
const DEFINITIONS = '\n\n[^1]: a\n[^2]: b'
const FOOTNOTES = LINE + DEFINITIONS
// As the footnotes plugin sends it
const block = (from: number, to: number): Mark => ({ kind: 'hide', from, to, group: 'definitions', edge: 'close' })

const CODE = 'top\n```js\ncode\n```\nafter'
const END = CODE.indexOf('\n```\nafter')
const AFTER = CODE.indexOf('after')
const HEAD = CODE.slice(0, END)

// Where the caret starts, how the selection is made and what the human sees selected
const SELECTIONS: Record<string, [number, (made: Note) => Promise<void>, string]> = {
  'Shift and ArrowLeft from the end of the line': [7, pressed(SHIFT_LEFT), 'o'],
  'Shift and ArrowRight up to the block': [6, pressed(SHIFT_RIGHT), 'o'],
  'Shift and ArrowRight pressed on at the block': [5, pressed(SHIFT_RIGHT, 5), 'wo'],
  'a word back': [7, pressed({ ...SHIFT_LEFT, altKey: true }), 'two'],
  'a word on, twice': [4, pressed({ ...SHIFT_RIGHT, altKey: true }, 2), 'two'],
  'Shift and End': [4, pressed({ key: 'End', shiftKey: true }), 'two'],
  'Shift to the end of the line': [4, pressed({ ...SHIFT_RIGHT, metaKey: true }), 'two'],
  'Shift to the end of the note': [4, pressed({ key: 'ArrowDown', shiftKey: true, metaKey: true }), 'two'],
  'Shift to the start of the note': [7, pressed({ key: 'ArrowUp', shiftKey: true, metaKey: true }), LINE],
  'Shift to the end of the note from its start': [0, pressed({ key: 'ArrowDown', shiftKey: true, metaKey: true }), LINE],
  'Shift and ArrowRight from the start on past the end': [0, pressed(SHIFT_RIGHT, 12), LINE],
  'the mouse from the start past the end of the note, or a triple click': [0, dragged(0, FOOTNOTES.length), LINE],
  'the mouse from past the end of the note to its start': [0, dragged(FOOTNOTES.length, 0), LINE],
  'the mouse to the end of the line': [0, dragged(4, 7), 'two'],
  'the mouse past the end of the note': [0, dragged(4, FOOTNOTES.length), 'two'],
  'the mouse from past the end of the note': [0, dragged(FOOTNOTES.length, 4), 'two'],
}
const ways = Object.entries(SELECTIONS)
const acts = Object.entries(ACTS)

describe("a selection beside the footnotes' definitions", () => {
  it.each(ways)('holds what the human sees selected: %s', async (_name, [at, select, seen]) => {
    const made = await marked(FOOTNOTES, [block(7, FOOTNOTES.length)])
    await made.put(at)
    await select(made)
    expect(selected(made)).toBe(seen)
  })

  it.each(ways.flatMap(([way, selection]) => acts.map(([name, act]) => [way, name, selection, act] as const)))('loses only that, by %s and then %s', async (_way, _name, [at, select, seen], [act, put]) => {
    const made = await marked(FOOTNOTES, [block(7, FOOTNOTES.length)])
    await made.put(at)
    await select(made)
    await act(made)
    expect(made.text()).toBe(LINE.slice(0, -seen.length) + put + DEFINITIONS)
  })

  it('is no selection when it reaches over the block alone', async () => {
    for (const [anchor, head] of [[7, FOOTNOTES.length], [FOOTNOTES.length, 7], [9, 12]] as const) {
      const made = await marked(FOOTNOTES, [block(7, FOOTNOTES.length)])
      await dragged(anchor, head)(made)
      expect([made.view.state.selection.main.empty, made.head()]).toEqual([true, 7])
    }
  })

  const ungrouped: Mark = { kind: 'hide', from: 7, to: FOOTNOTES.length }
  const icon = (at: number, group?: string): Mark => ({ kind: 'widget', from: at, to: at, text: '•', ...group === undefined ? {} : { group } })
  const end: Mark = { kind: 'widget', from: FOOTNOTES.length - 1, to: FOOTNOTES.length, text: '•', group: 'definitions' }
  it.each([
    ['in no group', [ungrouped], 4, 7],
    ['in no group, the whole line above selected', [ungrouped], 0, 7],
    ["with another plugin's icon at the end of the line", [block(7, FOOTNOTES.length), icon(7)], 4, 7],
    ["with another plugin's icon there and the mouse past the end", [block(7, FOOTNOTES.length), icon(7)], 4, FOOTNOTES.length],
    ['with an icon of their own at the end of the line', [block(7, FOOTNOTES.length), icon(7, 'definitions')], 4, 7],
    ['with a widget to see at their own end', [block(7, FOOTNOTES.length), end], 4, 7],
  ] as [string, Mark[], number, number][])('leaves them hidden %s', async (_name, marks, from, to) => {
    const made = await marked(FOOTNOTES, marks)
    await dragged(from, to)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe(LINE.slice(0, from) + DEFINITIONS)
  })

  it('leaves a block hidden above the text too, with an icon of its own where the text starts', async () => {
    const made = await marked('x\none two', [{ kind: 'hide', from: 0, to: 2, group: 'top' }, icon(2, 'top')])
    await dragged(2, 5)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('x\n two')
  })

  it('stays below every paragraph selected by hand', async () => {
    const text = `para one\n\npara two${DEFINITIONS}`
    const made = await marked(text, [block(18, text.length)])
    await made.put(0)
    await pressed({ key: 'ArrowDown', shiftKey: true, metaKey: true })(made)
    expect(selected(made)).toBe('para one\n\npara two')
    await made.input('x')
    expect(made.text()).toBe(`x${DEFINITIONS}`)
  })

  it.each([
    ['its key', pressed({ key: 'a', metaKey: true })],
    ['the menu', fromMenu],
  ])('empties the note by Select all from %s with every act', async (_from, select) => {
    for (const [name, [act, put]] of acts) {
      const made = await marked(FOOTNOTES, [block(7, FOOTNOTES.length)])
      await select(made)
      expect(selected(made)).toBe(FOOTNOTES)
      await act(made)
      expect(made.text(), name).toBe(put)
    }
  })
})

describe('Select all', () => {
  const beside = () => marked(FOOTNOTES, [block(7, FOOTNOTES.length)])
  const byHand = dragged(0, FOOTNOTES.length)

  it('ends with the next selection and the next change of the text', async () => {
    const moved = await beside()
    await moved.press({ key: 'a', metaKey: true })
    await byHand(moved)
    await moved.range(0, 3)
    await byHand(moved)
    expect(selected(moved)).toBe(LINE)
    const changed = await beside()
    await changed.press({ key: 'a', metaKey: true })
    await changed.edit({ from: 0, to: 3, insert: 'six' })
    expect(selected(changed)).toBe('six two')
  })

  it('from the menu takes a line hidden at the start too', async () => {
    const text = `***\n${FOOTNOTES}`
    const made = await marked(text, [{ kind: 'hide', from: 0, to: 3 }, block(11, text.length)])
    await fromMenu(made)
    expect(selected(made)).toBe(text)
  })

  // The browser tells the note so at a right click below the text and a screen reader's selection too
  it('is no selection the page made, whatever the browser says of where it starts', async () => {
    for (const target of ['.cm-content', '.cm-line']) {
      for (const [from, to, seen] of [[0, FOOTNOTES.length, LINE], [4, FOOTNOTES.length, 'two'], [0, 3, 'one']] as const) {
        const made = await beside()
        made.view.dom.querySelector(target)!.dispatchEvent(new Event('selectstart', { bubbles: true }))
        await made.range(from, to)
        expect(selected(made), `${target} ${from} to ${to}`).toBe(seen)
      }
    }
  })
})

describe("two plugins' groups of one name", () => {
  const em = (from: number, to: number, group: string): Mark => ({ kind: 'mark', from, to, style: 'em', group })
  const deleted = async (text: string, own: Mark[], other: Mark[], anchor: number, head: number) => {
    const made = await marked(text, own)
    await made.answer(sent(other), 'other')
    await dragged(anchor, head)(made)
    await made.press({ key: 'Delete' })
    return made.text()
  }

  it('are two elements: a style over the text above takes no block, one elsewhere keeps no marker', async () => {
    expect(await deleted(FOOTNOTES, [block(7, FOOTNOTES.length)], [em(4, 7, 'definitions')], 4, 7)).toBe(`one ${DEFINITIONS}`)
    const heading = 'a\n## Ti\nb'
    const marks: Mark[] = [{ kind: 'hide', from: 2, to: 5, group: 'g1' }, { kind: 'line', from: 2, style: 'h2', group: 'g1' }]
    expect(await deleted(heading, marks, [em(0, 1, 'g1')], 5, 7)).toBe('a\n\nb')
  })
})

describe('what the browser is left to do itself', () => {
  // Whether the rules leave it an input over the selection
  const left = async (text: string, anchor: number, head: number, inputType = 'insertText', before = async (_made: Note) => {}) => {
    const made = await marked(text, pluginShaped(text))
    await dragged(anchor, head)(made)
    await before(made)
    return made.tell('beforeinput', { inputType, data: 'x' })
  }
  const BREAK = [CODE, END, END + 1] as const

  it.each([['a **bold** b', 4, 8], ['a [text](u) b', 3, 7], ['a `code` b', 3, 7], ['a ~~gone~~ b', 4, 8], ['## Title', 3, 8]])('text typed over an element within one line: %s', async (text, from, to) => {
    expect(await left(text, from, to)).toBe(true)
    expect(await left(text, to, from)).toBe(true)
  })

  it('no text typed or put back by Ctrl+Y over a line break beside hidden text', async () => {
    expect(await left(...BREAK)).toBe(false)
    expect(await left(...BREAK, 'insertFromYank')).toBe(false)
  })

  it('a delete at a caret with nothing hidden near, another kind of input and text over lines with nothing hidden', async () => {
    expect(await left('ab\ncd', 1, 4)).toBe(true)
    expect(await left('ab\ncd', 4, 4, 'deleteContentBackward')).toBe(true)
    expect(await left(...BREAK, 'insertReplacementText')).toBe(true)
  })

  it.each(['insertText', 'deleteContentBackward'])('all of it during a composition and in a note that is read-only: %s', async inputType => {
    expect(await left(CODE, END - 2, AFTER, inputType, async made => void await made.tell('compositionstart'))).toBe(true)
    const readOnly = async ({ view }: Note) => view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
    expect(await left(CODE, END - 2, AFTER, inputType, readOnly)).toBe(true)
  })
})

describe('a selection of the line break beside a hidden fence', () => {
  const fenced = () => marked(CODE, pluginShaped(CODE))

  it.each(acts)('keeps the fence on its own line, from the code by %s', async (_name, [act, put]) => {
    for (const key of [SHIFT_RIGHT, { ...SHIFT_RIGHT, altKey: true }]) {
      const made = await fenced()
      await made.put(END)
      await made.press(key)
      expect(selected(made)).toBe('\n')
      await act(made)
      expect(made.text()).toBe(`${HEAD}${put}\n\`\`\`\nafter`)
    }
  })

  it.each(acts)('keeps it with the code before the break selected too, by %s', async (_name, [act, put]) => {
    const made = await fenced()
    await made.put(END - 2)
    await pressed(SHIFT_RIGHT, 3)(made)
    expect(selected(made)).toBe('de\n')
    await act(made)
    expect(made.text()).toBe(`${HEAD.slice(0, -2)}${put}\n\`\`\`\nafter`)
  })

  it.each(acts)('keeps it from the line below, by %s', async (_name, [act, put]) => {
    const made = await fenced()
    await made.put(AFTER)
    await made.press(SHIFT_LEFT)
    expect(selected(made)).toBe('\n')
    await act(made)
    expect(made.text()).toBe(`${HEAD}\n\`\`\`\n${put}after`)
  })

  it.each(acts)('between two hidden lines takes nothing and puts nothing on them, by %s', async (_name, [act, put]) => {
    const text = 'Ti\n===\n~~~\nde\n~~~'
    const made = await marked(text, pluginShaped(text))
    await dragged(6, 7)(made)
    expect(selected(made)).toBe('\n')
    await act(made)
    expect(made.text()).toBe(`Ti${put}\n===\n~~~\nde\n~~~`)
  })

  it('lets a whole line go with its break, and what replaces it stands on a line of its own', async () => {
    for (const [name, [act, put]] of acts) {
      const made = await fenced()
      await dragged(END - 4, END + 1)(made)
      await act(made)
      const joined = put === '' ? '' : `${put}\n`
      expect(made.text(), name).toBe(`top\n\`\`\`js\n${joined}\`\`\`\nafter`)
    }
  })

  it('is dragged without that break, and not at all alone', async () => {
    const made = await fenced()
    await made.put(END - 2)
    await pressed(SHIFT_RIGHT, 3)(made)
    expect(await made.tell('dragstart')).toBe(true)
    expect(selected(made)).toBe('de')
    await dragged(END, END + 1)(made)
    expect(await made.tell('dragstart')).toBe(false)
  })
})

describe('what a selection takes as before', () => {
  const after = async (text: string, marks: Mark[], anchor: number, head: number) => {
    const made = await marked(text, marks)
    await dragged(anchor, head)(made)
    const held = selected(made)
    await made.press({ key: 'Delete' })
    return [held, made.text()]
  }

  it('a hidden block between text on both sides', async () => {
    const text = `${FOOTNOTES}\nend`
    expect(await after(text, [block(7, FOOTNOTES.length)], 4, text.length - 1)).toEqual([`two${DEFINITIONS}\nen`, 'one d'])
  })

  it('an element held whole, with its markers', async () => {
    const bold = 'a **bold** b'
    expect(await after(bold, pluginShaped(bold), 4, 8)).toEqual(['**bold**', 'a  b'])
    const heading = 'a\n## Title\nb'
    expect(await after(heading, pluginShaped(heading), 5, 10)).toEqual(['## Title', 'a\n\nb'])
    const under = 'Title\n==\nb'
    expect(await after(under, [{ kind: 'line', from: 0, style: 'h1', group: 'h' }, { kind: 'hide', from: 6, to: 8, group: 'h', edge: 'close' }], 0, 8)).toEqual(['Title\n==', '\nb'])
    expect(await after(CODE, pluginShaped(CODE), 4, AFTER - 1)).toEqual(['```js\ncode\n```', 'top\n\nafter'])
  })

  it('a hidden line with an icon to see on it, its element selected whole', async () => {
    const callout = 'a\n> [!note]\nb'
    const marks: Mark[] = [{ kind: 'hide', from: 2, to: 11, group: 'c' }, { kind: 'widget', from: 11, to: 11, text: 'i', group: 'c' }]
    expect(await after(callout, marks, 1, 11)).toEqual(['\n> [!note]', 'a\nb'])
  })
})

// The text is selected on one side of the hidden line alone, with no more than a line break past it (EP-19.71)
describe('a selection that goes past a hidden line by its line break alone', () => {
  const FENCED = 'text\n```js\ncode\n```\nend'
  // What it reaches from and to, and what is left with put in its place, null for nothing
  type Kept = [string, text: string, from: number, to: number, left: (put: string | null) => string]
  const line = (put: string | null) => (put === null ? '' : `${put}\n`)
  const KEPT: Kept[] = [
    ['the line above a code block, down to the code', FENCED, 0, 11, put => `${line(put)}\`\`\`js\ncode\n\`\`\`\nend`],
    ['a part of it', FENCED, 2, 11, put => `te${put ?? ''}\n\`\`\`js\ncode\n\`\`\`\nend`],
    ['the last code line, down to the line below the block', FENCED, 11, 20, put => `text\n\`\`\`js\n${line(put)}\`\`\`\nend`],
    ['the first code line, up to the line above the block', FENCED, 4, 15, put => `text\n\`\`\`js\n${line(put)}\`\`\`\nend`],
    ['a part of it, upwards', FENCED, 4, 13, put => `text\n\`\`\`js\n${put ?? ''}de\n\`\`\`\nend`],
    ['the line below a code block, up to the code', FENCED, 15, 23, put => `text\n\`\`\`js\ncode\n\`\`\`${put === null ? '' : `\n${put}`}`],
    ['down past an empty code block', 'text\n```\n```\nend', 0, 13, put => `${line(put)}\`\`\`\n\`\`\`\nend`],
    ['up past an empty code block', 'top\n```\n```\ntext', 3, 16, put => `top\n\`\`\`\n\`\`\`${put === null ? '' : `\n${put}`}`],
    ['an empty line above the block', 'top\n\n```js\ncode\n```', 4, 11, put => `top\n${line(put)}\`\`\`js\ncode\n\`\`\``],
    ['the line above it, down to an empty code line', 'text\n```js\n\ncode\n```', 0, 11, put => `${line(put)}\`\`\`js\n\ncode\n\`\`\``],
    ['an empty line below the block, from the end of the code', 'code\n```\n\nend', 4, 9, put => `code\n\`\`\`\n${line(put)}end`],
    ['down to a heading, past its marker', 'text\n```\n```\n## Title', 0, 16, put => `${line(put)}\`\`\`\n\`\`\`\n## Title`],
    ['bold text, with its markers', '**text**\n```js\ncode\n```', 2, 15, put => `${line(put)}\`\`\`js\ncode\n\`\`\``],
    ['a title with its underline, above a code block', 'Title\n===\n```js\ncode\n```', 0, 16, put => `${line(put)}\`\`\`js\ncode\n\`\`\``],
    ['frontmatter, which hides nothing', '---\na: b\n---\n```js\ncode\n```', 0, 19, put => `${line(put)}\`\`\`js\ncode\n\`\`\``],
  ]
  const shaped = (text: string) => (text.startsWith('---') ? pluginShaped(text).filter(mark => mark.from > 12) : pluginShaped(text))

  it.each(KEPT.flatMap(kept => acts.map(([name, act]) => [kept[0], name, kept, act] as const)))('leaves the hidden line on a line of its own: %s, by %s', async (_name, _act, [, text, from, to, left], [act, put]) => {
    for (const [anchor, head] of [[from, to], [to, from]] as const) {
      const made = await marked(text, shaped(text))
      await dragged(anchor, head)(made)
      await act(made)
      expect(made.text()).toBe(left(put === '' ? null : put))
    }
  })

  it('takes a hidden line as before when it is part of what is seen', async () => {
    const took = async (text: string, from: number, to: number, own = pluginShaped(text)) => {
      const made = await marked(text, own)
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      return made.text()
    }
    const title = 'Title\n===\nbody'
    expect(await took(title, 0, 10)).toBe('body')
    expect(await took('ab\n***\ncd', 0, 7)).toBe('cd')
    expect(await took('ab\n***\ncd', 2, 9)).toBe('ab')
    // Its marker belongs to the whole quote, which goes on below
    expect(await took('ab\n> ---\n> cd', 0, 9)).toBe('> cd')
    expect(await took('> Title\n> ===\n> body', 0, 14)).toBe('> > body')
    expect(await took(FENCED, 0, 20)).toBe('end')
    expect(await took(FENCED, 4, 20)).toBe('textend')
  })

  it("leaves another plugin's hidden line, whatever is drawn on it", async () => {
    const made = await marked('ab\nsecret\ncd', [{ kind: 'hide', from: 3, to: 9 }])
    await made.answer(sent([{ kind: 'line', from: 3, style: 'rule' }]), 'other')
    await dragged(0, 10)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('secret\ncd')
  })

  it("leaves the footnotes' definitions in the middle of a note", async () => {
    const text = `${FOOTNOTES}\nend`
    for (const from of [0, 6]) {
      const made = await marked(text, [block(7, FOOTNOTES.length)])
      await dragged(from, FOOTNOTES.length + 1)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(`${LINE.slice(0, from)}${DEFINITIONS}\nend`)
    }
  })

  // Marks no shipped plugin sends, but for the first two
  const hide = (from: number, to: number, group?: string): Mark => ({ kind: 'hide', from, to, ...group === undefined ? {} : { group } })
  const em = (from: number, to: number, group: string): Mark => ({ kind: 'mark', from, to, style: 'em', group })
  it.each([
    ['an empty line above goes alone when one below is there too', '```\n\n```\n', pluginShaped('```\n\n```\n'), 4, 9, '```\n```\n', 8],
    ['an empty line goes from a selection that starts on a hidden line', '~~~\n~~~\n\n---', pluginShaped('~~~\n~~~\n\n---'), 3, 9, '~~~\n~~~\n---', null],
    ['a hidden line under a blank widget goes with the element it belongs to', 'ab\n  \ncd', [em(0, 2, 'g'), { kind: 'widget', from: 3, to: 5, text: ' ', group: 'g' }], 0, 6, 'cd', null],
    ['a rule whose hidden text takes in its line break is no line above', '\na\n', [{ kind: 'line', from: 0, style: 'rule', group: 'g' }, hide(0, 2, 'g')], 0, 3, '', null],
    ['the caret goes to no hidden line', ' \n\n \nb\n a', [hide(7, 9), hide(3, 6, 'g')], 2, 7, ' \n \nb\n a', 1],
  ] as [string, string, Mark[], number, number, string, number | null][])('%s', async (_name, text, marks, from, to, left, head) => {
    const made = await marked(text, marks)
    await dragged(from, to)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe(left)
    if (head !== null) expect(made.head()).toBe(head)
  })

  // On the hidden line the caret would show its text and the next letter would go into it
  it.each([
    [FENCED, 0, 11, '```js\nZcode\n```\nend'],
    [`top\n${FENCED}`, 4, 15, 'top\n```js\nZcode\n```\nend'],
    [FENCED, 11, 20, 'text\n```js\n```\nZend'],
    [FENCED, 4, 15, 'textZ\n```js\n```\nend'],
    [FENCED, 15, 23, 'text\n```js\ncodeZ\n```'],
    [FENCED, 2, 11, 'teZ\n```js\ncode\n```\nend'],
    ['text\n```\n```\nend', 0, 13, '```\n```\nZend'],
    ['top\n\n```js\ncode\n```', 4, 15, 'top\nZ\n```js\n```'],
    // The whole line below the hidden one goes with the break above it (EP-19.76)
    ['top\nTi\n---\nmore\nend', 10, 15, 'top\nTi\n---\nZend'],
    ['top\nTi\n---\nmore\n\nend', 10, 15, 'top\nTi\n---\nZ\nend'],
    ['top\nTi\n---\nmore\n***\nend', 10, 15, 'top\nTi\n---\n***\nZend'],
    ['top\nTi\n---\n\nend', 10, 11, 'top\nTi\n---\nZend'],
    ['ab\nTi\n===\nmore\n~~~\n~~~', 9, 14, 'ab\nTiZ\n===\n~~~\n~~~'],
    ['ab\n~~~js\n\n~~~', 9, 10, 'abZ\n~~~js\n~~~'],
    ['```\nb\n```\ncd\nend', 0, 11, 'Zd\nend'],
    ['ab\n```\nco\n```\nend', 1, 13, 'aZ\nend'],
    ['~~~js\n\n~~~\n---', 6, 14, '~~~js\n~~~\nZ'],
    ['- a\n~~~\nde\n~~~\n', 0, 4, '~~~\nZde\n~~~\n'],
    ['top\nTi\n---\nmore', 10, 15, 'top\nTiZ\n---'],
    ['```\n```\nmore\nend', 7, 12, '```\n```\nZend'],
  ] as const)('leaves the caret on a line the human sees after a delete: %j from %i to %i', async (text, from, to, then) => {
    for (const [name, [act]] of acts.filter(([, [, put]]) => put === '')) {
      const made = await marked(text, pluginShaped(text))
      await dragged(from, to)(made)
      await act(made)
      await made.answer(sent(pluginShaped(made.text())))
      await made.input('Z')
      expect(made.text(), name).toBe(then)
    }
  })
})

// A code block hides two fences, so a delete that took one would turn the rest of the note into code or code into text (EP-19.75)
describe('a selection over a hidden line of a block it holds only a part of', () => {
  const FENCED = 'text\n```js\ncode\n```\nend'
  const TWO = '```js\nab\n```\nmid\n~~~\ncd\n~~~\nend'
  // What it reaches from and to, what is left with put in its place, null for nothing, and what a cut or a drag carries
  type Half = [string, text: string, from: number, to: number, left: (put: string | null) => string, carried: string]
  const line = (put: string | null) => (put === null ? '' : `${put}\n`)
  const HALVES: Half[] = [
    ['text above into the code', FENCED, 2, 13, put => `te${put ?? ''}\n\`\`\`js\nde\n\`\`\`\nend`, 'xt\nco'],
    ['the whole line above into the code', FENCED, 0, 13, put => `${line(put)}\`\`\`js\nde\n\`\`\`\nend`, 'text\nco'],
    ['the code into the text below', FENCED, 13, 22, put => `text\n\`\`\`js\nco${put ?? ''}\n\`\`\`\nd`, 'de\nen'],
    ['the code into the text below, to its end', FENCED, 11, 23, put => `text\n\`\`\`js\n${line(put)}\`\`\`\n`, 'code\nend'],
    ['the end of the code into the text below', FENCED, 15, 22, put => `text\n\`\`\`js\ncode\n\`\`\`\n${put ?? ''}d`, 'en'],
    ['one block into another over a line', TWO, 7, 22, put => `\`\`\`js\na${put ?? ''}\n\`\`\`\n~~~\nd\n~~~\nend`, 'b\nmid\nc'],
    ['one block into another over an empty line', TWO.replace('mid', ''), 7, 19, put => `\`\`\`js\na${put ?? ''}\n\`\`\`\n~~~\nd\n~~~\nend`, 'b\n\nc'],
    ['one block to the start of another', TWO, 7, 21, put => `\`\`\`js\na${put ?? ''}\n\`\`\`\n~~~\ncd\n~~~\nend`, 'b\nmid'],
    ['a block held whole and a part of the next', `text\n${TWO}`, 2, 27, put => `te${put ?? ''}\n~~~\nd\n~~~\nend`, 'xt\n```js\nab\n```\nmid\nc'],
    ['a part of a title and the text below', 'Title\n===\nbody', 2, 12, put => `Ti${put ?? ''}\n===\ndy`, 'tle\nbo'],
    ['a quote into the code in it, whose marker stays', '> qu\n> ```\n> co\n> ```\n> rs', 3, 14, put => `> q${put ?? ''}\n> \`\`\`\n> o\n> \`\`\`\n> rs`, 'u\nc'],
    ['the end of a block over an empty line into the next', TWO.replace('mid', ''), 8, 20, put => `\`\`\`js\nab\n\`\`\`\n${line(put)}~~~\n\n~~~\nend`, '\ncd'],
    ['a part of bold text above, whose marker stays', 'a **bold**\n```\ncode\n```', 6, 17, put => `a **bo${put ?? ''}**\n\`\`\`\nde\n\`\`\``, 'ld\nco'],
  ]

  it.each(HALVES.flatMap(half => acts.map(([name, act]) => [half[0], name, half, act] as const)))('goes without that line, in one step of undo: %s, by %s', async (_name, _act, [, text, from, to, left], [act, put]) => {
    for (const [anchor, head] of [[from, to], [to, from]] as const) {
      const made = await marked(text, pluginShaped(text))
      await dragged(anchor, head)(made)
      await act(made)
      expect(made.text()).toBe(left(put === '' ? null : put))
      if (put !== '') expect(made.text().slice(0, made.head()).endsWith(put)).toBe(true)
      undo(made.view)
      expect(made.text()).toBe(text)
    }
  })

  it.each(HALVES)('is carried by a cut without that line: %s', async (_name, text, from, to, left, carries) => {
    const made = await marked(text, pluginShaped(text))
    await dragged(from, to)(made)
    let got = ''
    // CodeMirror cuts it itself here, the page's own selection being in the note
    await made.tell('cut', { clipboardData: { setData: (_type: string, all: string) => void (got = all), clearData() {} } })
    expect(got).toBe(carries)
    expect(made.text()).toBe(left(null))
  })

  const drop = async (made: Note, at: number) => {
    const { from, to } = made.view.state.selection.main
    const changes = made.view.state.changes([{ from, to }, { from: at, insert: 'moved' }])
    made.view.dispatch({ changes, selection: { anchor: changes.mapPos(at, -1), head: changes.mapPos(at, 1) }, userEvent: 'move.drop' })
  }
  it('is dragged elsewhere without that line, with what was moved selected', async () => {
    for (const [text, at, left] of [[`${FENCED}\nlast`, 24, 'te\n```js\nde\n```\nend\nmovedlast'], [`first\n${FENCED}`, 0, 'movedfirst\nte\n```js\nde\n```\nend']] as const) {
      const made = await marked(text, pluginShaped(text))
      const start = text.indexOf('text')
      await dragged(start + 2, start + 13)(made)
      await made.tell('dragstart')
      await drop(made, at)
      expect(made.text()).toBe(left)
      expect(selected(made)).toBe('moved')
    }
  })

  // What CodeMirror drops: the text it read as the drag began, over the place it holds since, whatever is selected by then
  const dropped = async (made: Note, at: number) => {
    let text = ''
    await made.tell('dragstart', { dataTransfer: { setData: (_type: string, all: string) => void (text = all) } })
    return async () => {
      const { from, to } = (made.view as unknown as { inputState: { draggedContent: { from: number, to: number } } }).inputState.draggedContent
      const changes = made.view.state.changes([{ from, to }, { from: at < 0 ? made.view.state.doc.length : at, insert: text }])
      made.view.dispatch({ changes, selection: { anchor: 0 }, userEvent: 'move.drop' })
    }
  }
  const left = 'te\n```js\nde\n```\nend'
  it.each<[string, (made: Note) => Promise<unknown>, string]>([
    ['an edit of a plugin elsewhere', made => made.edit({ from: FENCED.length, insert: '!' }), `${left}!xt\nco`],
    ['text a plugin put in at the start of what is dragged', made => made.edit({ from: 2, insert: '!' }), `te!${left.slice(2)}xt\nco`],
    ['text a plugin put in before the hidden line', made => made.edit({ from: 4, insert: '!' }), `te!${left.slice(2)}xt\nco`],
    ['text a plugin put in at the end of what is dragged', made => made.edit({ from: 13, insert: '!' }), `${left.replace('de', '!de')}xt\nco`],
    ['an edit of a plugin that puts the caret elsewhere', made => made.edit({ from: FENCED.length, insert: '!' }, 0), `${left}!xt\nco`],
    ['a change from outside', made => made.replace(`>${FENCED}`, true), `>${left}xt\nco`],
    ['a change from outside that takes the text above the hidden line', made => made.change({ from: 1, to: 5, insert: 'N' }, 'input.remote'), 'tN```js\nde\n```\nendxt\nco'],
    ['a change from outside that takes the hidden line too', made => made.change({ from: 1, to: 12, insert: 'N' }, 'input.remote'), 'tNde\n```\nendxt\nco'],
    ["the same marks again", made => made.answer(sent(pluginShaped(FENCED))), `${left}xt\nco`],
    ['marks that hide more at its start', made => made.answer(sent([{ kind: 'hide', from: 0, to: 3, group: 'late' }, { kind: 'mark', from: 0, to: FENCED.length, style: 'em', group: 'late' }]), 'late'), `${left}xt\nco`],
  ])('is dropped without that line after %s during the drag', async (_what, during, after) => {
    const made = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(made)
    const letGo = await dropped(made, -1)
    await during(made)
    await letGo()
    expect(made.text()).toBe(after)
  })

  it('is cut and dragged from a note of Windows line breaks with those breaks', async () => {
    for (const act of ['cut', 'dragstart']) {
      const made = await note(FENCED.replaceAll('\n', '\r\n'), false)
      await made.answer(sent(pluginShaped(FENCED)))
      await dragged(2, 13)(made)
      let got = ''
      const carries = { setData: (_type: string, all: string) => void (got = all), clearData() {} }
      await made.tell(act, { clipboardData: carries, dataTransfer: carries })
      expect(got, act).toBe('xt\r\nco')
    }
  })

  it('is the first fence of a quoted block whose last one stays though all its code is selected', async () => {
    const text = 'one\n> ```\n> co\n> ```\n> qu\n> rs'
    const made = await marked(text, pluginShaped(text))
    await made.put(0)
    await pressed(SHIFT_RIGHT, 8)(made)
    expect(selected(made)).toBe('one\n> ```\n> co\n')
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('> ```\n> ```\n> qu\n> rs')
  })

  // The plugin names a quote in a quote's lines after the first as the inner quote's alone
  it.each(acts)('is the fence of a code block in a quote in a quote, from the text above into the code, by %s', async (_name, [act, put]) => {
    const text = 'text\n> > ```\n> > code\n> > ```\nend'
    const made = await marked(text, pluginShaped(text).filter(mark => !(mark.kind === 'line' && mark.group === 'blockquote5' && mark.from > 5)))
    await dragged(2, 18)(made)
    await act(made)
    expect(made.text()).toBe(`te${put}\n> > \`\`\`\n> > ode\n> > \`\`\`\nend`)
  })

  it('is either fence of an empty block at the end of a quote selected whole', async () => {
    const text = '> qu\n> ```js\n> \n> ```'
    const made = await marked(text, pluginShaped(text))
    for (const to of [18, 21]) {
      const state = made.view.state.update({ selection: { anchor: 0, head: to } }).state
      const spec = remove(state, [state.field(pluginMarks).drawn.hidden], true)
      expect(spec === null ? text : state.update(spec).state.doc.toString(), `to ${to}`).toBe('> ```js\n> ```')
    }
  })

  it('stays as it is when a drag is let go inside it', async () => {
    const made = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(made)
    await made.tell('dragstart')
    await drop(made, 12)
    expect(made.text()).toBe(FENCED)
  })

  it('goes with its whole block though the block begins or ends with a line break left out, hidden with a fence by its plugin', async () => {
    for (const [text, from, to, left] of [
      ['---\n```\nab\n```\ncd', 8, 16, '---\nd'],
      ['cd\n```\nab\n```\n---', 1, 10, 'c\n---'],
    ] as const) {
      const breaksToo = (mark: Mark): Mark => (mark.kind === 'hide' ? { ...mark, from: Math.max(mark.from - 1, 0), to: Math.min(mark.to + 1, text.length) } : mark)
      const made = await marked(text, pluginShaped(text).map(breaksToo))
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it('takes the markers in the middle of it that hide no whole line', async () => {
    for (const [text, from, to, left] of [
      ['ab\n> cd\n> ef', 1, 6, 'ad\n> ef'],
      // The title's underline is no line hidden whole, as its > shows
      ['> Ti\n> ===\n> ```\n> co\n> ```', 3, 21, '> T\n> ```\n> \n> ```'],
    ] as const) {
      const made = await marked(text, pluginShaped(text))
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it('is cut from no note that is read-only, where a cut only copies', async () => {
    const made = await marked(FENCED, pluginShaped(FENCED))
    made.view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
    await dragged(2, 13)(made)
    let got = ''
    await made.tell('cut', { clipboardData: { setData: (_type: string, all: string) => void (got = all), clearData() {} } })
    expect(got).toBe('xt\n```js\nco')
    expect(made.text()).toBe(FENCED)
  })

  it('is told for one act alone, not for a wider change nor the next selection', async () => {
    const wider = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(wider)
    await wider.tell('dragstart')
    await wider.change({ from: 0, to: FENCED.length, insert: 'x' }, 'input.type')
    expect(wider.text()).toBe('x')
    const next = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(next)
    await next.tell('dragstart')
    await dragged(0, 1)(next)
    expect(next.view.state.facet(EditorView.clipboardOutputFilter)[0]('t', next.view.state)).toBe('t')
  })

  it('is a change that scrolls to the caret and tells what the act told with it', async () => {
    const made = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(made)
    const told = StateEffect.define<string>()
    const seen: unknown[] = []
    made.view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of(({ transactions }) => {
      for (const tr of transactions) if (tr.docChanged) seen.push(tr.scrollIntoView, tr.effects.filter(one => one.is(told)).map(one => one.value))
    })) })
    await made.tell('dragstart')
    const { from, to } = made.view.state.selection.main
    made.view.dispatch({ changes: { from, to, insert: 'x' }, effects: told.of('with it'), scrollIntoView: true, userEvent: 'input.type' })
    expect(made.text()).toBe('tex\n```js\nde\n```\nend')
    expect(seen).toEqual([true, ['with it']])
  })

  it('leaves hidden text over a line break too, with something seen on both its lines', async () => {
    const made = await marked('abcd\nefgh\nij', [{ kind: 'hide', from: 2, to: 7, group: 'g' }, { kind: 'line', from: 10, style: 'quote', group: 'g' }])
    await dragged(0, 9)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('cd\nef\nij')
  })

  it('is whole again for the clipboard once a drag ended nowhere, and for a change of another kind', async () => {
    const made = await marked(FENCED, pluginShaped(FENCED))
    await dragged(2, 13)(made)
    const copy = () => made.view.state.facet(EditorView.clipboardOutputFilter)[0]('all', made.view.state)
    await made.tell('dragstart')
    expect(copy()).toBe('xt\nco')
    await made.tell('dragend')
    expect(copy()).toBe('all')
    await made.tell('dragstart')
    await made.edit({ from: 2, to: 13 })
    expect(made.text()).toBe('tede\n```\nend')
  })

  it('is one step of undo with the first text composed on an empty line in it', async () => {
    const text = TWO.replace('mid', '')
    const made = await marked(text, pluginShaped(text))
    await dragged(8, 20)(made)
    await made.tell('compositionstart')
    const { from, to } = made.view.state.selection.main
    // CodeMirror's own name for the first change of a composition, which joins only a change right beside it
    await made.change({ from, to, insert: 'n' }, 'input.type.compose.start', from + 1)
    expect(made.text()).toBe('```js\nab\n```\nn\n~~~\n\n~~~\nend')
    undo(made.view)
    expect(made.text()).toBe(text)
  })

  it('is no whole line past the hidden line where the break after it is hidden too', async () => {
    const made = await note('\n\nb\n\nb\n\nb', false)
    await made.answer(sent([{ kind: 'line', from: 1, style: 'quote' }, { kind: 'hide', from: 5, to: 8, group: 'g1' }, { kind: 'hide', from: 2, to: 3, group: 'g1' }]), 'p')
    await made.answer(sent([{ kind: 'hide', from: 6, to: 9, group: 'g0' }]), 'q')
    await dragged(1, 8)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('\nb\n\nb')
  })

  it('takes nothing when it is only the breaks around that line', async () => {
    for (const [from, to] of [[4, 11], [15, 20]] as const) {
      for (const act of [REMOVES.Delete, REMOVES.Backspace, null]) {
        const made = await marked(FENCED, pluginShaped(FENCED))
        await dragged(from, to)(made)
        await (act === null ? menuDelete('deleteContentBackward')(made) : made.press(act))
        expect(made.text()).toBe(FENCED)
      }
      const made = await marked(FENCED, pluginShaped(FENCED))
      await dragged(from, to)(made)
      await made.input('x')
      expect(made.text()).toBe(`${FENCED.slice(0, from)}x${FENCED.slice(from)}`)
    }
  })

  it('is one whole line when that is all it holds past the hidden line, and what replaces it stands on a line of its own', async () => {
    const text = 'Title\n===\n---\n```\n```'
    for (const [act, left] of [[REMOVES.Delete, 'Title\n===\n```\n```'], [null, 'Title\n===\nx\n```\n```']] as const) {
      const made = await marked(text, pluginShaped(text))
      await dragged(5, 14)(made)
      await (act === null ? made.input('x') : made.press(act))
      expect(made.text()).toBe(left)
    }
  })

  it('takes an empty line between two hidden ones, selected with both its breaks', async () => {
    const text = '```js\nab\n```\n\n```js\ncd\n```\nend'
    for (const [from, to] of [[12, 14], [8, 20]] as const) {
      const made = await marked(text, pluginShaped(text))
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe('```js\nab\n```\n```js\ncd\n```\nend')
    }
  })

  it('leaves the caret on a line the human sees, where the selection was', async () => {
    for (const [text, from, to, left] of [
      [FENCED, 2, 13, 'te|\n```js\nde\n```\nend'],
      [FENCED, 0, 13, '```js\n|de\n```\nend'],
      [FENCED, 11, 22, 'text\n```js\n```\n|d'],
      ['~~~\nde\n~~~\ntwo **b**\n---', 4, 19, '~~~\n~~~\n|\n---'],
      // The link's address goes too, past the selection's end
      ['top\n~~~\nde\n~~~\n[li](http://u.v) on', 8, 18, 'top\n~~~\n~~~\n| on'],
    ] as const) {
      const made = await marked(text, pluginShaped(text))
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      const at = made.head()
      expect(`${made.text().slice(0, at)}|${made.text().slice(at)}`).toBe(left)
    }
  })
})

describe('hidden lines one after another with nothing on screen between them', () => {
  it.each([
    ['an empty code block below the text', 'ab cd\n```\n```', 3, 13, 'ab \n```\n```'],
    ['a fence above a blank line, which goes', 'ab\n```\n', 3, 7, 'ab\n```'],
    ['the first of two rules sent with no style that draws them, from the text above', 'ab\n\n---\n***\nx', 1, 8, 'a\n---\n***\nx'],
  ] as const)('stay when a selection ends on them: %s', async (_name, text, from, to, left) => {
    for (const act of [REMOVES.Delete, null]) {
      const made = await marked(text, pluginShaped(text).filter(mark => mark.kind !== 'line' || mark.style !== 'rule'))
      await dragged(from, to)(made)
      await (act === null ? menuDelete('deleteContentBackward')(made) : made.press(act))
      expect(made.text()).toBe(left)
    }
  })

  // The element's own hidden text takes in the break above the next hidden line, so the selection ends past that break again
  // once it was left out
  it('stay on a line of their own below an element that hides its last line break', async () => {
    const text = 'T\n===\n***\nend'
    const marks: Mark[] = [{ kind: 'line', from: 0, style: 'h1', group: 'h' }, { kind: 'hide', from: 2, to: 6, group: 'h' }, { kind: 'hide', from: 6, to: 9, group: 'r' }]
    const made = await marked(text, marks)
    await dragged(0, 7)(made)
    expect(selected(made)).toBe('T\n===\n')
    // Text that goes back out over the break is read again without end, so the reads are held to a number
    const { lineAt } = Text.prototype
    let reads = 0
    const spy = vi.spyOn(Text.prototype, 'lineAt').mockImplementation(function (this: Text, pos) {
      if (++reads > 10_000) throw new Error('the selection is read without end')
      return lineAt.call(this, pos)
    })
    try {
      await made.input('x')
    } finally {
      spy.mockRestore()
    }
    expect(reads).toBeLessThan(10_000)
    expect(made.text()).toBe('x\n***\nend')
  })

  // The first of two markers at one place belongs to an element that starts on the hidden line above, which is left out once
  // the other end moves in. The other marker's element is still selected
  it('stay above, with the marker of the element selected below them gone', async () => {
    const text = 'h1\nword**'
    const made = await marked(text, [
      { kind: 'hide', from: 0, to: 2, group: 'line' },
      { kind: 'line', from: 0, style: 'quote', group: 'far' }, { kind: 'hide', from: 7, to: 9, group: 'far' },
      { kind: 'mark', from: 3, to: 7, style: 'em', group: 'near' }, { kind: 'hide', from: 7, to: 9, group: 'near' },
    ])
    await dragged(0, 9)(made)
    expect(selected(made)).toBe('\nword**')
    await made.input('x')
    expect(made.text()).toBe('h1\nx')
  })

  // The marker next to the selection belongs to the hidden line left out, so it stays and the one past it does too
  it.each([
    ['above', 'ab\nseen\n***\nend', [[1, 8], [0, 3]], 0, 11, 'ab\nx\n***\nend'],
    ['below', '***\nseen\nab', [[9, 0], [10, 4]], 0, 11, '***\nx\nab'],
  ] as const)('stay, with the markers %s from the first that belongs to one', async (_where, text, markers, from, to, left) => {
    const marks = markers.flatMap(([at, line], i): Mark[] => [{ kind: 'hide', from: at, to: at + 1, group: `s${i}` }, { kind: 'line', from: line, style: 'quote', group: `s${i}` }])
    const made = await marked(text, [...marks, { kind: 'hide', from: text.indexOf('***'), to: text.indexOf('***') + 3, group: 'l' }])
    await dragged(from, to)(made)
    await made.input('x')
    expect(made.text()).toBe(left)
  })

  // Marks for a part of a note that starts at from
  const movedOn = (marks: Mark[], by: number): Mark[] => marks.map(mark => ({ ...mark, from: mark.from + by, ...'to' in mark ? { to: mark.to + by } : {} }) as Mark)
  const shaped = (part: string) => pluginShaped(part)
  const inNone = (part: string): Mark[] => [...part.matchAll(/^.+$/gm)].map(({ index, 0: { length } }) => ({ kind: 'hide', from: index, to: index + length }))
  const title = (part: string): Mark[] => [{ kind: 'line', from: 0, style: 'h1', group: 'title' }, { kind: 'hide', from: part.indexOf('==='), to: part.length, group: 'title', edge: 'close' }]
  const muted = (part: string): Mark[] => [{ kind: 'mark', from: 0, to: 3, style: 'muted' }, { kind: 'mark', from: part.length - 3, to: part.length, style: 'muted' }]
  type Shape = [string, seen: string, seenMarks: (part: string) => Mark[], rest: string, restMarks: (part: string) => Mark[]]
  const SHAPES: Shape[] = [
    ['an empty code block', 'ab', shaped, '```\n```', shaped],
    ['two empty code blocks', 'ab', shaped, '```\n```\n~~~\n~~~', shaped],
    ['an empty code block, beside a title with its underline', 'Title\n===', title, '```\n```', shaped],
    ['an empty code block, beside frontmatter, which hides nothing', '---\na: b\n---', muted, '```\n```', shaped],
    ['an empty code block, beside a rule', 'ab\n***', shaped, '```\n```', shaped],
    ['an empty code block, beside a rule between two lines', 'ab\n***\ncd', shaped, '```\n```', shaped],
    ['definitions hidden one by one in no group', 'ab', shaped, '[^1]: a\n[^2]: b\n[^3]: c', inNone],
  ]
  // Every whole line selected goes with its own line break, so no empty line is left and nothing is joined to a hidden one
  it.each(SHAPES.flatMap(shape => acts.map(([name, act]) => [shape[0], name, shape, act] as const)))('stay with whole lines selected from the first on: %s, by %s', async (_name, _act, [, seen, seenMarks, rest, restMarks], [act, put]) => {
    const above = `${seen}\n${rest}`
    const marks = [...seenMarks(seen), ...movedOn(restMarks(rest), seen.length + 1)]
    const selects = [dragged(0, above.length), dragged(above.length, 0), pressed({ key: 'ArrowDown', shiftKey: true, metaKey: true }), pressed(SHIFT_RIGHT, above.length + 2)]
    for (const [i, select] of selects.entries()) {
      const made = await marked(above, marks)
      await made.put(0)
      await select(made)
      await act(made)
      expect(made.text(), `selected in way ${i}`).toBe(put === '' ? rest : `${put}\n${rest}`)
    }
    const between = await marked(`${above}\nend`, marks)
    await dragged(0, above.length)(between)
    await act(between)
    expect(between.text()).toBe(`${put === '' ? '' : `${put}\n`}${rest}\nend`)
  })

  it.each(SHAPES.flatMap(shape => acts.map(([name, act]) => [shape[0], name, shape, act] as const)))('stay with whole lines below them selected: %s, by %s', async (_name, _act, [, seen, seenMarks, rest, restMarks], [act, put]) => {
    const text = `${rest}\n${seen}`
    const marks = [...restMarks(rest), ...movedOn(seenMarks(seen), rest.length + 1)]
    for (const select of [dragged(text.length, 0), dragged(0, text.length), pressed({ key: 'ArrowUp', shiftKey: true, metaKey: true })]) {
      const made = await marked(text, marks)
      await made.put(text.length)
      // The caret rests on no line hidden whole, so the keys would start above one that ends the note
      if (made.head() < text.length) await dragged(text.length, 0)(made)
      else await select(made)
      await act(made)
      expect(made.text()).toBe(put === '' ? rest : `${rest}\n${put}`)
    }
  })

  // Which break goes with whole lines and how far an end is read, with marks no shipped plugin sends
  const hide = (from: number, to: number, group?: string): Mark => ({ kind: 'hide', from, to, ...group === undefined ? {} : { group } })
  const drawn = (from: number, style: 'rule' | 'quote', group?: string): Mark => ({ kind: 'line', from, style, ...group === undefined ? {} : { group } })
  const em = (from: number, to: number, group: string): Mark => ({ kind: 'mark', from, to, style: 'em', group })
  it.each([
    ['both breaks beside one line stay', 'b\nb\na', [hide(0, 1), hide(4, 5)], 1, 4, 'Delete', 'b\n\na'],
    ['a break hidden itself stays below the line', 'b\n\nb', [hide(3, 4), hide(1, 2)], 0, 4, 'Delete', '\n\nb'],
    ['a break hidden itself stays above the line', '\naba\n \n\n\n', [hide(7, 8, 'b'), hide(1, 6, 'a')], 4, 9, 'Delete', '\naba\n \n\n'],
    ['the break below stays with a marker at the start', '\nb\naa\nb\n\n\n ', [hide(6, 9, 'b'), hide(1, 4, 'a'), em(4, 6, 'a'), drawn(3, 'quote')], 3, 6, 'Delete', '\nb\na\nb\n\n\n '],
    ['the break above stays with a marker at the end', ' b\n  a\n\n', [hide(0, 2), drawn(0, 'quote', 'a'), hide(4, 7, 'a')], 0, 6, 'Delete', ' b\n a\n\n'],
    ['nothing past the selection goes where no break stays', 'a  \nab\n', [hide(0, 3), drawn(2, 'rule', 'a'), hide(1, 6, 'a')], 0, 2, 'Delete', 'a\nab\n'],
    ['each end is read anew from the other', '\n\nb', [hide(0, 2), drawn(0, 'rule', 'a'), hide(0, 3, 'b')], 0, 3, 'x', '\nx\nb'],
    ['the break between two hidden lines stays', 'a\na', [hide(0, 1), hide(2, 3)], 1, 2, 'x', 'ax\na'],
    ['a rule in a quote goes from between two more', '> ---\n> ---\n> ---', pluginShaped('> ---\n> ---\n> ---'), 2, 6, 'Delete', '> \n> ---\n> ---'],
  ] as [string, string, Mark[], number, number, string, string][])('%s', async (_name, text, marks, from, to, key, left) => {
    const made = await marked(text, marks)
    await dragged(from, to)(made)
    await (key === 'x' ? made.input('x') : made.press({ key }))
    expect(made.text()).toBe(left)
  })

  it('go with the blank line between them', async () => {
    const text = 'ab\n```\n\n```'
    const made = await marked(text, pluginShaped(text))
    await dragged(1, text.length)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('a')
  })
})

describe('a rule, which is drawn as a line with its text hidden', () => {
  // The shipped plugins' own marks, the footnotes' block among them
  const ruled = async (text: string, anchor: number, head: number) => {
    const made = await marked(text, pluginShaped(text.replace(DEFINITIONS, '')))
    if (text.includes(DEFINITIONS)) await made.answer(sent([block(text.indexOf(DEFINITIONS), text.length)]), 'footnotes')
    await dragged(anchor, head)(made)
    return made
  }

  it.each([
    ["the note's end", 'ab\n\n---', 0, 7, 'ab\n\n---', ''],
    ["the note's end, right under the text", 'ab\n***', 1, 6, 'b\n***', 'a'],
    ["the note's start", '***\n\nab', 0, 7, '***\n\nab', ''],
    ["the note's start, where the caret rests past it", '***\n\nab', 3, 5, '***\n\n', 'ab'],
    ['the footnotes', `ab\n\n---${DEFINITIONS}`, 0, 7 + DEFINITIONS.length, 'ab\n\n---', DEFINITIONS],
    ['the footnotes, with the line break above it alone', `ab\n***${DEFINITIONS}`, 2, 6, '\n***', `ab${DEFINITIONS}`],
    ['a fence', '---\n```', 0, 7, '---\n', '```'],
  ] as const)('goes with a selection over it, at or beside %s', async (_where, text, from, to, seen, left) => {
    for (const [anchor, head] of [[from, to], [to, from]] as const) {
      const made = await ruled(text, anchor, head)
      expect(selected(made)).toBe(seen)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it.each(acts)('goes alone between a hidden line above and a hidden block below, by %s', async (_name, [act, put]) => {
    const above = 'ab\n```\n```'
    const made = await ruled(`${above}\n***${DEFINITIONS}`, above.length, above.length + 4)
    expect(selected(made)).toBe('\n***')
    await act(made)
    expect(made.text()).toBe(`${above}${put === '' ? '' : `\n${put}`}${DEFINITIONS}`)
  })

  it("goes from inside a quote, whose marker is another element's", async () => {
    for (const [text, left] of [['ab\n> ---', 'a'], ['ab\n> ---\ncd', 'a\ncd']] as const) {
      const made = await ruled(text, 1, 8)
      expect(selected(made)).toBe('b\n> ---')
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it('goes with one step of Shift with an arrow onto it, from either side', async () => {
    const text = 'ab\n***\ncd'
    for (const [at, key, seen, left] of [[2, SHIFT_RIGHT, '\n***', 'ab\ncd'], [7, SHIFT_LEFT, '***\n', 'ab\ncd']] as const) {
      const made = await marked(text, pluginShaped(text))
      await made.put(at)
      await made.press(key)
      expect(selected(made)).toBe(seen)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it('stays on its line below a line selected with its break, as a triple click does', async () => {
    const made = await ruled('ab\n***\ncd', 0, 3)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('***\ncd')
  })

  it('goes alone where the plugin sent the rules from the last to the first', async () => {
    const text = 'ab\n***\ncd\n***'
    const alone: Mark[] = [10, 3].flatMap((from): Mark[] => [rule(from), { kind: 'hide', from, to: from + 3 }])
    for (const marks of [pluginShaped(text).reverse(), alone]) {
      const made = await marked(text, marks)
      await dragged(0, 6)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe('\ncd\n***')
    }
  })

  it("goes with its text under a blank widget of its own and stays under another plugin's", async () => {
    for (const [owner, left] of [['marks', 'a'], ['other', 'a\n***']]) {
      const made = await marked('ab\n***', [{ kind: 'widget', from: 3, to: 6, text: ' ' }])
      await made.answer(sent(owner === 'marks' ? [{ kind: 'widget', from: 3, to: 6, text: ' ' }, rule(3)] : [rule(3)]), owner)
      await dragged(1, 6)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })

  it('leaves the hidden line above it', async () => {
    const made = await marked('***\n---\nab', [{ kind: 'hide', from: 0, to: 3 }, { kind: 'hide', from: 4, to: 7 }, rule(4)])
    await dragged(0, 7)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('***\nab')
  })

  it('takes no hidden text at the start of a line with more to see on it', async () => {
    const made = await marked('ab\n--x', [{ kind: 'hide', from: 3, to: 5, group: 'm' }, rule(3)])
    await dragged(1, 5)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('a--x')
  })

  const rule = (from: number, group?: string): Mark => ({ kind: 'line', from, style: 'rule', ...group === undefined ? {} : { group } })
  const own = (from: number, to: number, group = 'mine'): Mark => ({ kind: 'hide', from, to, group })
  it.each([
    // The line is on screen above the block's text, so a selection past it takes the element and one beside it does not
    ['over its own block, with the selection past the line', [own(9, 24), rule(9, 'mine')], 4, 24, 'one '],
    ['over its own block, with the selection short of the line', [own(9, 24), rule(9, 'mine')], 4, 8, 'one \n[^1]: a\n[^2]: b'],
    ['on a line of its block that another hidden line break joins to the text above, where none is drawn', [own(7, 24), rule(9, 'mine')], 4, 24, `one ${DEFINITIONS}`],
    ["on a line of another plugin's block below its start, where none is drawn", [block(7, 24), rule(9), rule(17)], 4, 24, `one ${DEFINITIONS}`],
    ['on a line of its own block above where the selection starts', [own(9, 24), rule(9, 'mine')], 18, 24, FOOTNOTES],
    ['on a line outside the element', [own(9, 24), rule(0)], 4, 24, 'one \n[^1]: a\n[^2]: b'],
    ['on a line outside the element, both in no group', [{ kind: 'hide', from: 9, to: 24 }, rule(0)], 4, 24, 'one \n[^1]: a\n[^2]: b'],
    ['over its own block, from another element of its own', [own(9, 24), rule(9, 'other')], 4, 24, 'one '],
    ['with a quote and a code block, which draw nothing on a hidden line', [own(9, 24), { kind: 'line', from: 9, style: 'quote', group: 'mine' }, { kind: 'line', from: 9, style: 'codeblock', group: 'mine' }], 4, 24, 'one \n[^1]: a\n[^2]: b'],
  ] as [string, Mark[], number, number, string][])('sent by a plugin %s', async (_what, marks, from, to, left) => {
    const made = await marked(FOOTNOTES, marks)
    await dragged(from, to)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe(left)
  })

  // Two hidden lines of one plugin's and a rule on each from another, which draws a line there but shows none of the text
  const SECRETS = 'ab\nsecret 1\nsecret 2'
  const lines = (group?: string): Mark[] => [3, 12].map(from => ({ kind: 'hide', from, to: from + 8, ...group === undefined ? {} : { group } }))
  it.each([
    ['in a group, with a rule in none', lines('g'), [rule(3), rule(12)]],
    ['in a group, with a rule in a group of that name', lines('g'), [rule(3, 'g'), rule(12, 'g')]],
    ['in no group, with a rule in none', lines(), [rule(3), rule(12)]],
    ['in no group, with a rule in a group', lines(), [rule(3, 'g'), rule(12, 'g')]],
  ] as [string, Mark[], Mark[]][])("shows nothing of another plugin's lines, hidden %s", async (_what, hides, rules) => {
    const made = await marked(SECRETS, hides)
    await made.answer(sent(rules), 'other')
    await dragged(1, SECRETS.length)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('a\nsecret 1\nsecret 2')
  })

  it("goes with its own text where another plugin's rule is on the line too", async () => {
    for (const [mine, others] of [[undefined, undefined], ['g', undefined], [undefined, 'g'], ['g', 'g']]) {
      for (const first of ['marks', 'other']) {
        const made = await note('ab\n***\ncd', false)
        const own: Mark[] = [{ kind: 'hide', from: 3, to: 6, ...mine === undefined ? {} : { group: mine } }, rule(3, mine)]
        const both = [['marks', own], ['other', [rule(3, others)]]] as const
        for (const [owner, marks] of first === 'marks' ? both : [...both].reverse()) await made.answer(sent([...marks]), owner)
        await dragged(0, 6)(made)
        await made.press({ key: 'Delete' })
        expect(made.text()).toBe('\ncd')
      }
    }
  })
})

describe('an element held in part', () => {
  it('keeps its markers', async () => {
    const heading = '## Title'
    const made = await marked(heading, pluginShaped(heading))
    await made.put(3)
    await made.press(SHIFT_RIGHT)
    expect(selected(made)).toBe('T')
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('## itle')
  })
})

describe('an element with nothing left to see', () => {
  it('is left by a selection beside it', async () => {
    const text = 'say ****'
    const marks: Mark[] = [{ kind: 'hide', from: 4, to: 6, group: 'b', edge: 'open' }, { kind: 'hide', from: 6, to: 8, group: 'b', edge: 'close' }]
    const made = await marked(`${text} on`, marks)
    await dragged(1, 4)(made)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('s**** on')
  })
})

// Timed on the test's own thread, since the whole process counts the memory freed after the tests before too, once 0.9 s of it
describe('as many hidden ranges as a plugin may hold', () => {
  const N = MAX_MARKS / 2
  // One line hidden whole by ranges that touch, each looked at for a selection that ends past them all
  it.each([
    ['in no group', (i: number): Mark[] => [{ kind: 'hide', from: 4 + i, to: 5 + i }, { kind: 'widget', from: 4 + i, to: 4 + i, text: '•' }], 'tox\nend'],
    ['each in a group over the whole line', (i: number): Mark[] => [{ kind: 'hide', from: 4 + i, to: 5 + i, group: `g${i}` }, { kind: 'line', from: 4, style: 'quote', group: `g${i}` }], `tox\n${'s'.repeat(N)}\nend`],
  ] as [string, (i: number) => Mark[], string][])('answer a selection over them at once, %s', async (_name, marks, left) => {
    const text = `top\n${'s'.repeat(N)}\nend`
    const made = await marked(text, Array.from({ length: N }, (_, i) => marks(i)).flat())
    await dragged(2, 4 + N)(made)
    await made.input('x')
    expect(made.text()).toBe(left)
  })

  // A line hidden whole at the selection's end is left out and the one above it is looked at then, to the first line
  const line = (from: number, group?: string): Mark => ({ kind: 'hide', from, to: from + 3, ...group === undefined ? {} : { group } })
  const rows = (count: number) => Array(count).fill('***').join('\n')
  const each = (count: number, marks: (i: number) => Mark) => Array.from({ length: count }, (_, i) => marks(i))
  const LINES = `top\n${rows(MAX_MARKS)}\nend`
  const text = 's'.repeat(N)
  const BELOW = `${text}\nseen\n${rows(N)}\nend`
  const START = N + 6
  const below = each(N, i => line(START + i * 4, `l${i}`))
  const markers = each(N, i => ({ kind: 'hide', from: i, to: i + 1, group: `s${i}` }))
  // The end of marker i's element, on one of the hidden lines
  const reaching = (i: number, at: number): Mark => ({ kind: 'line', from: START + at * 4, style: 'quote', group: `s${i}` })
  it.each([
    ['each its own element', LINES, [each(MAX_MARKS, i => line(4 + i * 4, `l${i}`))], 1, `tx\n${rows(MAX_MARKS)}\nend`],
    ['in no group', LINES, [each(MAX_MARKS, i => line(4 + i * 4))], 1, `tx\n${rows(MAX_MARKS)}\nend`],
    ['all one element', LINES, [each(MAX_MARKS, i => line(4 + i * 4, 'one'))], 1, `tx\n${rows(MAX_MARKS)}\nend`],
    ['below as many widgets', BELOW, [below, each(N, i => ({ kind: 'widget', from: i, to: i, text: '•' }))], 0, `x\n${rows(N)}\nend`],
    ['with as many markers whose elements reach down to them, the first the furthest', BELOW, [below, [...markers, ...each(N, i => reaching(i, N - 1 - i))]], 0, `${text}\nx\n${rows(N)}\nend`],
    ['with as many markers whose elements reach down to them, the last the furthest', BELOW, [below, [...markers, ...each(N, i => reaching(i, i))]], 0, `${text}\nx\n${rows(N)}\nend`],
  ] as [string, string, Mark[][], number, string][])('leave out as many hidden lines at once, %s', async (_name, whole, sets, from, left) => {
    // Down to the last hidden line, then past its line break too
    for (const [act, past] of [[REMOVES.Delete, 0], [null, 0], [REMOVES.Delete, 1], [null, 1]] as const) {
      const made = await note(whole, false)
      for (const [i, marks] of sets.entries()) await made.answer(sent(marks), `plugin${i}`)
      await dragged(from, whole.length - 4 + past)(made)
      const before = process.threadCpuUsage()
      await (act === null ? made.input('x') : made.press(act))
      const { user } = process.threadCpuUsage(before)
      // It takes 10 to 170 ms, drawing included, and took 2 to 9 s when each line left out had the selection read again
      expect(user / 1000).toBeLessThan(1000)
      // A whole line goes with its line break
      expect(made.text()).toBe(act === null ? left : left.replace(/^x\n|x/m, ''))
    }
  })

  // Markers all at one place, each asked about once, whose elements reach down to as many hidden lines
  it('leave out as many hidden lines at once with all the markers at one place', async () => {
    const top = 's\nseen\n'
    const made = await note(`${top}${rows(2 * MAX_MARKS)}\nend`, false)
    for (const k of [0, 1]) await made.answer(sent(each(MAX_MARKS, i => line(top.length + (k * MAX_MARKS + i) * 4, `l${i}`))), `lines${k}`)
    for (const k of [0, 1, 2]) {
      await made.answer(sent([...each(N, i => ({ kind: 'hide', from: 0, to: 1, group: `s${i}` })), ...each(N, i => ({ kind: 'line', from: top.length + (2 * MAX_MARKS - 1 - k * N - i) * 4, style: 'quote', group: `s${i}` }))]), `markers${k}`)
    }
    await dragged(0, made.text().length - 4)(made)
    const before = process.threadCpuUsage()
    await made.input('x')
    const ms = process.threadCpuUsage(before).user / 1000
    expect(ms).toBeLessThan(1000)
    expect(made.text()).toBe(`s\nx\n${rows(2 * MAX_MARKS)}\nend`)
  })

  // The same from the other side: hidden lines above, left out from the first one down, and markers below that reach up
  it.each([['first', (i: number) => i], ['last', (i: number) => N - 1 - i]] as const)('leave out as many hidden lines above at once, with markers below, the %s the furthest', async (_which, at) => {
    const made = await note(`${rows(N)}\nseen\n${text}`, false)
    const lines = N * 4 + 5
    await made.answer(sent(each(N, i => line(i * 4, `l${i}`))), 'lines')
    await made.answer(sent([...each(N, i => ({ kind: 'hide', from: lines + i, to: lines + i + 1, group: `s${i}` })), ...each(N, i => ({ kind: 'line', from: at(i) * 4, style: 'quote', group: `s${i}` }))]), 'markers')
    await dragged(0, lines + N)(made)
    const before = process.threadCpuUsage()
    await made.input('x')
    expect(process.threadCpuUsage(before).user / 1000).toBeLessThan(1000)
    expect(made.text()).toBe(`${rows(N)}\nx\n${text}`)
  })

  // Each a part of its own, which took about 4 s when every mark was moved through all of them from the first
  it('leave as many hidden lines in the selection at once, of three plugins', async () => {
    const count = MAX_MARKS - 1
    const whole = `top\n${'---\nab\n'.repeat(3 * count)}end`
    const made = await note(whole, false)
    for (const k of [0, 1, 2]) {
      await made.answer(sent([...each(count, i => ({ kind: 'hide', from: 4 + 7 * (i * 3 + k), to: 7 + 7 * (i * 3 + k), group: 'g' })), { kind: 'line', from: whole.length - 3, style: 'quote', group: 'g' }]), `plugin${k}`)
    }
    await dragged(1, whole.length - 2)(made)
    const before = process.threadCpuUsage()
    await made.press({ key: 'Delete' })
    expect(process.threadCpuUsage(before).user / 1000).toBeLessThan(1000)
    expect(made.text()).toBe(`t\n${'---\n'.repeat(3 * count)}nd`)
  })

  // Both ends in one stretch of hidden text: empty lines with a range of its own over each break, all of one rule's element
  // above them or one widget's below. Each break left out has the hidden ranges read again
  const ruleAbove = (count: number): [string, Mark[], number, number] => [`x\n***${'\n'.repeat(count)}\n\nz\nend`, [
    { kind: 'hide', from: 0, to: 1, group: 'x' }, { kind: 'hide', from: 2, to: 5, group: 'g' }, { kind: 'line', from: 2, style: 'rule', group: 'g' },
    ...each(count, i => ({ kind: 'hide', from: 5 + i, to: 6 + i, group: 'g' })), { kind: 'hide', from: 4 + count, to: 7 + count, group: 'other' },
  ], 0, 6 + count]
  const widgetBelow = (count: number): [string, Mark[], number, number] => [`end\n${'\n'.repeat(count)}***\nx`, [
    { kind: 'hide', from: 0, to: 4, group: 'top' }, { kind: 'hide', from: count + 8, to: count + 9, group: 'x' },
    ...each(count, i => ({ kind: 'hide', from: 3 + i, to: count + 7, group: `g${i}` })), ...each(count, i => ({ kind: 'widget', from: count + 7, to: count + 7, text: '•', group: `g${i}` })),
  ], 3, count + 9]
  it.each([['a rule above', ruleAbove(MAX_MARKS - 4)], ['a widget below', widgetBelow(N - 1)]] as const)('leave out as many empty lines hidden one by one at once, with %s', async (_what, [whole, marks, from, to]) => {
    for (const act of [REMOVES.Delete, null]) {
      const made = await marked(whole, marks)
      await dragged(from, to)(made)
      const before = process.threadCpuUsage()
      await (act === null ? made.input('x') : made.press(act))
      expect(process.threadCpuUsage(before).user / 1000).toBeLessThan(1000)
      // Nothing goes, and the letter stands on an empty line of its own
      const left = made.text()
      if (act === null) expect(left).toMatch(/\n\nx\n\n/)
      expect(act === null ? left.replace('\n\nx\n\n', '\n\n\n\n') : left).toBe(whole)
    }
  })

  it('take the rule from as many empty lines as are left out one after another', async () => {
    for (const [count, left] of [[65, `x${'\n'.repeat(67)}z\nend`], [66, ruleAbove(66)[0]]] as const) {
      const [whole, marks, from, to] = ruleAbove(count)
      const made = await marked(whole, marks)
      await dragged(from, to)(made)
      await made.press({ key: 'Delete' })
      expect(made.text()).toBe(left)
    }
  })
})
