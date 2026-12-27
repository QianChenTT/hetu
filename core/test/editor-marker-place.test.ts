// @vitest-environment happy-dom
import { Text } from '@codemirror/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A caret put beside a heading's, a quote's or a fence's marker hidden after a list marker or spaces (EP-19.45, EP-19.103),
// on a real view. Which text node a browser types into needs its own editing, so here only the place drawn for it is read

const { note } = await editorOn('mac')
// CodeMirror reads the platform as it loads, so after the line above
const { drawnOf, hiddenSet, hiddenStyle } = await import('../frontend/editor/hidden-text.ts')

afterEach(() => void vi.restoreAllMocks())

// A note written with | where the caret is put, and read with it where it rests
async function at(written: string, marks: (text: string) => Mark[] = pluginShaped) {
  const where = written.indexOf('|')
  const text = written.slice(0, where) + written.slice(where + 1)
  const it = await note(text, false)
  await it.answer(marks(text))
  await it.put(where)
  return {
    ...it,
    now: () => `${it.text().slice(0, it.head())}|${it.text().slice(it.head())}`,
    // The text of the hidden ranges each with a place right after it
    places: () => [...it.view.contentDOM.querySelectorAll('.cm-hetu-place')].map(place => place.previousElementSibling?.textContent),
  }
}

const OPENED: [string, string, string][] = [
  ['a heading in an item', '- ## |Title', '## '],
  ['a heading in a numbered item', '1. ### |Title', '### '],
  ['a heading in a nested item', '- a\n  - # |Title', '# '],
  ['a heading in an item in an item', '- - ## |Title', '## '],
  ['a heading on a later line of an item', '- a\n\n  ## |Title', '## '],
  ['a quote in an item', '- > |said', '> '],
  ['a quote on a later line of an item', '- a\n\n  > |said', '> '],
  ['an empty heading', '- ## |', '## '],
  ['an empty quote', '- > |', '> '],
  ['an empty quote on a later line of an item', '- a\n  > |', '> '],
  ['a fence', '- ```|\n  code\n  ```', '```'],
  ['a fence of tildes', '- ~~~|\n  code\n  ~~~', '~~~'],
]

describe('a caret put beside the hidden marker of a block', () => {
  it.each(OPENED)('rests after it, where a place is drawn: %s', async (_what, written, hidden) => {
    const it = await at(written)
    expect(it.now()).toBe(written)
    expect(it.places()).toEqual([hidden])
    // From before the marker and from inside it too
    for (const back of [hidden.length, 1]) {
      await it.put(written.indexOf('|') - back)
      expect(it.now()).toBe(written)
    }
    await it.type('x')
    expect(it.text()).toBe(written.replaceAll('|', 'x'))
  })

  it('rests after a fence and its language, hidden one after the other', async () => {
    const it = await at('- |```js\n  code\n  ```')
    expect(it.now()).toBe('- ```js|\n  code\n  ```')
    expect(it.places()).toEqual(['js'])
  })

  it('rests after a quote marker hidden before a heading marker that is shown', async () => {
    const it = await at('- > |## a', () => [{ kind: 'hide', from: 2, to: 4 }])
    expect([it.now(), it.places()]).toEqual(['- > |## a', ['> ']])
  })

  it.each([
    ['bold text', '- |**a** b'],
    ['code', '- |`a` b'],
    ['code in three backticks', '- |```a``` b'],
    ['a link', '- |[a](b) c'],
    ['a marker after text', 'a |## b'],
    ['a fence that closes', '- ```\n  code\n  |```'],
  ])('rests before it, with no place drawn, beside %s', async (_what, written) => {
    const it = await at(written, text => {
      const from = written.indexOf('|')
      const [marker] = /^(?:\*\*|`+|\[|## )/.exec(text.slice(from))!
      return [{ kind: 'hide', from, to: from + marker.length }]
    })
    expect(it.now()).toBe(written)
    expect(it.places()).toEqual([])
  })

  it('has no place after a marker hidden without the space after it, nor on a line it starts', async () => {
    expect((await at('- |## a', () => [{ kind: 'hide', from: 2, to: 4 }])).now()).toBe('- |## a')
    const heading = await at('## |a')
    expect([heading.now(), heading.places()]).toEqual(['## |a', []])
  })
})

describe('the keys from a caret after the hidden marker of a block', () => {
  it.each([
    ['Backspace takes the bullet, as markdown does', '- ## |Title', { key: 'Backspace' }, '## |Title'],
    ['Backspace takes the number, as markdown does', '1. ## |Title', { key: 'Backspace' }, '## |Title'],
    ['Backspace takes the quote off', '- a\n\n  > |said', { key: 'Backspace' }, '- a\n\n  |said'],
    ['Enter breaks the line before the marker', '- a\n- ## |b', { key: 'Enter' }, '- a\n-\n- ## |b'],
    ['ArrowLeft goes on past the marker', 'a - ##\n- ## |b', { key: 'ArrowLeft' }, 'a - ##|\n- ## b'],
    ['a word to the left goes on past the marker', 'a\n\n- a\n  - ## |b', { key: 'ArrowLeft', altKey: true }, 'a\n\n- a\n  |- ## b'],
    ['Ctrl+B goes on past the marker', 'a\n- ## |b', { key: 'b', ctrlKey: true }, 'a|\n- ## b'],
    ['a word to the right goes on to its end', '- ## |b', { key: 'ArrowRight', altKey: true }, '- ## b|'],
  ])('%s', async (_what, before, key, after) => {
    const it = await at(before)
    await it.press(key)
    await it.answer(pluginShaped(it.text()))
    expect(it.now()).toBe(after)
  })

  // Written with the selection between two |s
  it.each([
    ['a bold word stays bold', '- ## |**b**| x', '- ## **n|** x', '**|b|**'],
    ['more than the bold word goes with its markers', '- ## |**b** x|', '- ## n|', '|**b** x|'],
    ['two bold words go with theirs', '- ## |**b** **c**|', '- ## n|', '|**b** **c**|'],
  ])('text typed or composed over the start of a heading leaves the heading: %s', async (_what, written, after, taken) => {
    const [before, over] = written.split('|')
    for (const composed of [false, true]) {
      const it = await at(written.replace(/\|(?=[^|]*$)/, ''))
      await it.range(before.length, before.length + over.length)
      await (composed ? it.compose() : it.input('n'))
      const { from, to } = it.view.state.selection.main
      if (composed) expect(`${it.text().slice(before.length, from)}|${it.text().slice(from, to)}|`).toBe(taken.slice(0, taken.lastIndexOf('|') + 1))
      else expect(it.now()).toBe(after)
    }
  })
})

// Counted by the text its patterns are given, since a clock says little on a busy machine
describe('a line with thousands of hidden stretches', () => {
  it.each([
    ['quotes in an item', `-  ${'>'.repeat(10_000)}x`, 99],
    ['quotes with spaces between them', `   ${'> '.repeat(5000)}x`, 99],
    ['quotes before a fence that closes', `   ${'>'.repeat(10_000)}~~~`, 0],
  ])('has its start read once for them all and places near it alone: %s', (_what, line, places) => {
    const set = hiddenSet(Array.from({ length: 5000 }, (_, i) => hiddenStyle.range(3 + 2 * i, 4 + 2 * i)), Text.of([line]))
    const exec = RegExp.prototype.exec
    let read = 0
    vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, text) {
      read += text.length
      return exec.call(this, text)
    })
    let drawn = 0
    drawnOf(set).between(0, line.length, (_from, _to, { spec }) => {
      if (spec.widget !== undefined) drawn++
    })
    expect(read).toBeLessThan(5 * line.length)
    expect(drawn).toBe(places)
  })
})
