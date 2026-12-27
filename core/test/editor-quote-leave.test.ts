// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// Backspace at the start of a quoted line takes the line out of the quote, the one time a key deletes text a plugin hid
// (EP-19.30), on a real view with the plugin marking the text as hidden marks does

const { note } = await editorOn('mac')
// Loaded after the platform is set, which CodeMirror reads once
const { ensureSyntaxTree } = await import('@codemirror/language')
const { EditorState } = await import('@codemirror/state')
const { markdownSupport } = await import('../frontend/editor/markdown.ts')
const { leaveQuote, quoteMarkers } = await import('../frontend/editor/quote.ts')
const BACKSPACE = { key: 'Backspace' }
const UNDO = { key: 'z', metaKey: true }

// A callout's marker is hidden with its quote's, in one range, as hidden marks sends it
const TITLE = /^> \[!\w+\] (?=\S)/
const marksOf = (text: string): Mark[] => {
  const marks = pluginShaped(text)
  const title = TITLE.exec(text)?.[0].length
  return title === undefined ? marks : marks.map(mark => (mark.kind === 'hide' && mark.from === 0 ? { ...mark, to: title } : mark))
}

// A note written with | where the caret goes
const caretIn = (written: string) => ({ text: written.split('|').join(''), at: written.indexOf('|') })
async function at(written: string, marks = marksOf) {
  const { text, at } = caretIn(written)
  const it = await note(text, false)
  await it.answer(marks(text))
  await it.put(at)
  return { ...it, now: () => `${it.text().slice(0, it.head())}|${it.text().slice(it.head())}` }
}

// Each place, the note after the key and the lines still drawn as a quote's
const LEAVES: [string, string, string, string[]][] = [
  ['the only line', '> |a', '|a', []],
  ['the first line', '> |a\n> b', '|a\n> b', ['> b']],
  ['the first line under text', 'x\n> |a', 'x\n|a', []],
  ['a middle line', '> a\n> |b\n> c', '> a\n\n|b\n> c', ['> a', '> c']],
  ['the last line', '> a\n> |b', '> a\n\n|b', ['> a']],
  ['the last line under an empty one', '> a\n>\n> |b', '> a\n>\n|b', ['> a', '>']],
  ['a line with no space after its marker', '> a\n>|b', '> a\n\n|b', ['> a']],
  ['a line above one with no marker', '> a\n> |b\nc', '> a\n\n|b\nc', ['> a']],
  ['a line that starts with bold', '> a\n> |**b**', '> a\n\n**|b**', ['> a']],
  ['a nested quote', '> > |a', '|a', []],
  ['a nested quote, its last line', '> > a\n> > |b', '> > a\n\n|b', ['> > a']],
  ['a line of the outer quote under the inner', '> > a\n> |b', '> > a\n\n|b', ['> > a']],
  ["a callout's body", '> [!note] T\n> |b', '> [!note] T\n\n|b', ['> [!note] T']],
  ["a callout's title", '> [!note] |T\n> b', '[!note] |T\n> b', ['> b']],
  ['a quote in a list, its first line', '- |> a\n  > b', '- |a\n  > b', ['  > b']],
  ['a quote in a list, its last line', '- > a\n  |> b', '- > a\n\n  |b', ['• > a']],
  ["a number's line in the quote", '> 1. a\n> |2. b', '> 1. a\n|2. b', ['> 1. a']],
  ["a list's text line in the quote", '> - a\n> |b', '> - a\n\n|b', ['> • a']],
  ['a heading in the quote', '> a\n> ## |b', '> a\n## |b', ['> a']],
  ['a line of === under text', 'x\n> |===', 'x\n\n|===', []],
  ['a line with a tab after its marker, which is code then', '> a\n>|\tb', '> a\n\n|\tb', ['> a']],
  ['a line right under a list, which it joins', '- x\n> |b\n- y', '- x\n|b\n- y', []],
  ["a line above a number's, which starts a list then", '> a\n> |b\n> 2. c', '> a\n\n|b\n> 2. c', ['> a', '> 2. c']],
  ['a line above an indented one, which is code then', '> a\n> |b\n>     c', '> a\n\n|b\n>     c', ['> a', '>     c']],
]

describe('Backspace at the start of a quoted line', () => {
  it.each(LEAVES)('takes it out of the quote on screen: %s', async (_place, before, after, quoted) => {
    const it = await at(before)
    const rested = it.now()
    await it.press(BACKSPACE)
    await it.answer(marksOf(it.text()))
    expect(it.text()).toBe(caretIn(after).text)
    expect(it.quoted()).toEqual(quoted)
    // Text typed next is on the line that left
    await it.type('Z')
    expect(it.text()).toBe(after.split('|').join('Z'))
    await it.press(UNDO)
    await it.press(UNDO)
    await it.answer(marksOf(it.text()))
    expect(it.now()).toBe(rested)
  })

  it("puts the empty line in with the note's own line breaks", async () => {
    const it = await note('> a\r\n> b', false)
    await it.answer(marksOf('> a\n> b'))
    await it.put(6)
    await it.press(BACKSPACE)
    expect(it.saved()).toBe('> a\r\n\r\nb')
  })

  it('takes the > with its space where the plugin hides the > alone', async () => {
    const it = await at('> a\n> |b', () => [{ kind: 'hide', from: 4, to: 5 }])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> a\n\nb')
  })

  it('is an undo step of its own beside deletes right before and after it', async () => {
    const it = await at('> a\n> x|b')
    for (const _ of [1, 2, 3]) await it.press(BACKSPACE)
    expect(it.text()).toBe('> a\nb')
    for (const want of ['> a\n\n|b', '> a\n> |b', '> a\n> x|b']) {
      await it.press(UNDO)
      expect(it.now()).toBe(want)
    }
  })

  it('takes the > alone where the plugin hides more beside it, whose text stays', async () => {
    for (const [text, hidden, after] of [['> a\n> no b', 9, '> a\n\nno b'], ['> a\n> no > b', 11, '> a\n\nno > b']] as const) {
      const it = await at(`${text.slice(0, hidden)}|${text.slice(hidden)}`, () => [{ kind: 'hide', from: 4, to: hidden }])
      await it.press(BACKSPACE)
      expect(it.text()).toBe(after)
    }
  })
})

// Places whose line can't leave without changing what other lines are
const STAYS: [string, string][] = [
  ["a code block's line", '> ```\n> a\n> |b\n> ```'],
  ["an open code block's line", '> ```\n> |a'],
  ["a table's row", '> | a |\n> | - |\n> || 1 |'],
  ['a heading over its underline', '> |a\n> ==='],
  ['an HTML block', '> <div>\n> |a\n> </div>'],
  ['a line over === with no marker', '> |a\n==='],
]

describe('Backspace at the start of a quoted line that is part of a larger block', () => {
  it.each(STAYS)('changes nothing: %s', async (_place, written) => {
    const at = written.indexOf('|', written.includes('||') ? written.indexOf('||') : 0)
    const text = written.slice(0, at) + written.slice(at + 1)
    const it = await note(text, false)
    // The markers alone, so the lines' own text is all drawn
    await it.answer(marksOf(text).filter(mark => mark.kind === 'hide' && text[mark.from] === '>'))
    await it.put(at)
    await it.press(BACKSPACE)
    expect(it.text()).toBe(text)
  })

  it('changes nothing in frontmatter, whatever a plugin hides there', async () => {
    const text = '---\n> a\n\n---\nb'
    const it = await note(text, false)
    await it.answer([{ kind: 'hide', from: 4, to: 6 }])
    await it.put(6)
    await it.press(BACKSPACE)
    expect(it.text()).toBe(text)
  })

  it('leaves a code block alone that would run on into the lines below', async () => {
    const it = await at('> |```\nx', text => [{ kind: 'hide', from: 0, to: text.indexOf('`') }])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> ```\nx')
  })
})

// Seen white space between the hidden > and the caret goes a character a press, as any seen text, before the line leaves
const SPACED: [string, string[]][] = [
  ['a tab', ['> a\n>\t|b', '> a\n>|b', '> a\n\n|b']],
  ['a tab in a nested quote', ['> > a\n> >\t|b', '> > a\n> >|b', '> > a\n\n|b']],
  ['a tab in a quote in a list', ['- > a\n  >\t|b', '- > a\n  |>b', '- > a\n\n  |b']],
  ['a space and a tab', ['> a\n> \t|b', '> a\n> |b', '> a\n\n|b']],
  ['tabs and a space', ['> a\n>\t \t|b', '> a\n>\t |b', '> a\n>\t|b', '> a\n>|b']],
  ['spaces', ['> a\n>   |b', '> a\n>  |b', '> a\n> |b']],
  ['a tab between two markers', ['>a\n>\t|> b', '>a\n>> |b', '>a\n\n|b']],
]

describe('Backspace after white space that follows a hidden >', () => {
  it.each(SPACED)('takes the one character seen before the caret: %s', async (_what, [first, ...rest]) => {
    const it = await at(first)
    for (const want of rest) {
      await it.press(BACKSPACE)
      await it.answer(marksOf(it.text()))
      expect(it.now()).toBe(want)
    }
  })

  it.each([
    ['another hidden > after a tab', '>a\n>|\t> b', marksOf],
    ['a > that is shown', '>a\n> |> b', () => [{ kind: 'hide', from: 3, to: 5 }]],
    ['a space the plugin leaves shown', '>a\n>| b', () => [{ kind: 'hide', from: 3, to: 4 }]],
  ] as [string, string, (text: string) => Mark[]][])('changes nothing right after a hidden > with more of the opening to come: %s', async (_what, written, marks) => {
    const it = await at(written, marks)
    expect(it.now()).toBe(written)
    await it.press(BACKSPACE)
    expect(it.now()).toBe(written)
  })

  it('takes no hidden > while the line stays in the quote, whatever the two lines open with', async () => {
    const OPENINGS = ['', '> ', '>', '>\t', '>  ', '> > ', '> - ', '- > ', '>\t> ', '> \t', '  ']
    const wrong: string[] = []
    for (const above of OPENINGS) {
      for (const opening of OPENINGS.filter(each => each.includes('>'))) {
        const text = `${above}a\n${opening}b`
        for (let caret = above.length + 2; caret <= text.length - 1; caret++) {
          const it = await note(text, false)
          await it.answer(pluginShaped(text))
          await it.put(caret)
          await it.press(BACKSPACE)
          if (it.text().split('>').length === text.split('>').length) continue
          await it.answer(pluginShaped(it.text()))
          const line = it.text().slice(it.text().lastIndexOf('\n') + 1)
          if (it.quoted().length > (above.includes('>') ? 1 : 0)) wrong.push(JSON.stringify([text, caret, line]))
        }
      }
    }
    expect(wrong).toEqual([])
  })
})

// The parse reads the time after each block. On a clock that stands still it is never late, on one that jumps a second at
// each reading it always is, one block on, however fast the machine
const clock = (step: number) => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now += step)
}
const still = () => clock(0)
const jumping = () => clock(1000)
afterEach(() => {
  vi.restoreAllMocks()
})

describe('Backspace while the parse is late', () => {
  // The heading under the line is the block the parse doesn't reach
  const BELOW = '\n# c'

  it.each([
    ['a line of a quote', '> a\n> |b'],
    ['a line of a nested quote', '> > a\n> > |b'],
    ['a quote in a list', '- > a\n  > |b'],
    ['a quote after a number', '1. |> a'],
    ['no space after the marker', '> a\n>|b'],
  ])('changes nothing: %s', async (_place, written) => {
    jumping()
    const it = await at(written + BELOW)
    await it.press(BACKSPACE)
    expect(it.text()).toBe(caretIn(written + BELOW).text)
  })

  it.each([
    ['a tab', '> a\n>\t|b', '> a\n>|b'],
    ['a tab between two markers', '>a\n>\t|> b', '>a\n>> |b'],
    ['a tab after the caret', '>a\n>|\t> b', '>a\n>|\t> b'],
  ])('takes no hidden > beside white space that is seen: %s', async (_place, before, after) => {
    jumping()
    const it = await at(before + BELOW)
    await it.press(BACKSPACE)
    expect(it.now()).toBe(after + BELOW)
  })

  it.each([
    ['text with no quote', 'ab|c', 'a|c', marksOf],
    ['a > that is on screen', '> a\n> |b', '> a\n|b', () => []],
    ['text further on in a quoted line', '> a\n> bc|d', '> a\n> b|d', marksOf],
    ['a hidden > in the middle of a line', 'a > |b', 'a|> b', () => [{ kind: 'hide', from: 2, to: 4 }]],
    ['a hidden > after a dash that is no bullet', 'x\n-> |b', 'x\n|> b', () => [{ kind: 'hide', from: 3, to: 5 }]],
    ['other hidden text at the start of a line', 'x\n## |b', 'x|## b', () => [{ kind: 'hide', from: 2, to: 5 }]],
  ] as [string, string, string, (text: string) => Mark[]][])('goes on as before: %s', async (_place, before, after, marks) => {
    jumping()
    const it = await at(before + BELOW, marks)
    await it.press(BACKSPACE)
    expect(it.text()).toBe(caretIn(after + BELOW).text)
  })

  it('changes nothing where only the parse of the text after is late', async () => {
    still()
    const it = await at(`> a\n> |b${BELOW}`)
    jumping()
    await it.press(BACKSPACE)
    expect(it.text()).toBe(`> a\n> b${BELOW}`)
  })

  it('gives no edit for a late parse of the note or of the text after', () => {
    const TEXT = `> a\n> b${BELOW}`
    const markers = [{ from: 4, to: 6 }]
    const opened = () => EditorState.create({ doc: TEXT, selection: { anchor: 6 }, extensions: markdownSupport() })
    jumping()
    const late = opened()
    expect(leaveQuote(late, late.doc.line(2), markers)).toBe(null)
    const other = opened()
    expect(quoteMarkers(other, other.doc.line(2))).toBe(null)
    vi.restoreAllMocks()
    still()
    const state = opened()
    expect(ensureSyntaxTree(state, TEXT.length)).not.toBe(null)
    expect(quoteMarkers(state, state.doc.line(2))).toEqual(markers)
    expect(leaveQuote(state, state.doc.line(2), markers)).not.toBe(null)
    vi.restoreAllMocks()
    jumping()
    expect(leaveQuote(state, state.doc.line(2), markers)).toBe(null)
  })
})

describe('what the exception does not reach', () => {
  const TEXT = '> a\n> |b c'
  it.each([
    ['Delete', { key: 'Delete' }, '> a\n>  c'],
    ['Shift+Backspace', { key: 'Backspace', shiftKey: true }, '> a> b c'],
    ['a word delete', { key: 'Backspace', altKey: true }, '> a> b c'],
    ['a line delete', { key: 'Backspace', metaKey: true }, '> a> b c'],
    ['Ctrl+H', { key: 'h', ctrlKey: true }, '> a> b c'],
  ])('%s goes by the rules it had', async (_what, key, after) => {
    const it = await at(TEXT)
    await it.press(key)
    expect(it.text()).toBe(after)
  })

  it('a key in an IME composition goes to CodeMirror as before, with no empty line put in', async () => {
    const it = await at(TEXT)
    await it.compose()
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> a\nb c')
  })

  it('a selection goes by the rules it had', async () => {
    const shown = await at(TEXT, () => [{ kind: 'hide', from: 0, to: 2, group: 'q' }, { kind: 'hide', from: 4, to: 6, group: 'q' }])
    await shown.range(7, 6)
    await shown.press(BACKSPACE)
    expect(shown.text()).toBe('> a\n>  c')
  })

  it("a > the plugin hides that is no quote's stays, the character before it going", async () => {
    const it = await at('a > |b', () => [{ kind: 'hide', from: 2, to: 4 }])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('a> b')
  })

  it('a bullet in the quote, shown between the > and the caret, goes first', async () => {
    const it = await at('> - |a')
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> a')
  })

  it("a bullet before the quote's line goes when it is a quote inside a quote's list", async () => {
    const it = await at('> - |> a')
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> > a')
  })

  it("an untitled callout's title, drawn over its marker, goes first", async () => {
    const it = await at('> [!note]|\n> b', () => [
      { kind: 'hide', from: 0, to: 2 }, { kind: 'widget', from: 2, to: 9, text: 'Note' }, { kind: 'hide', from: 10, to: 12 },
    ])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> \n> b')
  })

  it("a quote's marker inside a quote's list stays where a plugin hides the > and not its space", async () => {
    const it = await at('> - > |a', () => [{ kind: 'hide', from: 0, to: 1 }, { kind: 'hide', from: 4, to: 5 }])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> - > a')
  })

  it('the inner > shown beside a hidden outer one goes alone', async () => {
    const it = await at('> > |a', () => [{ kind: 'hide', from: 0, to: 2 }])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> a')
  })

  it('a > that is shown goes as CodeMirror takes it', async () => {
    const it = await at('> a\n> |b', () => [])
    await it.press(BACKSPACE)
    expect(it.text()).toBe('> a\nb')
  })
})
