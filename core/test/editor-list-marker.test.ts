// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A list marker a plugin hid under Backspace, which markdown's own Backspace would take unseen (EP-19.56), on a real view.
// The shipped plugin draws a bullet as a widget and leaves a number, so its lists go as before

const { note } = await editorOn('mac')
const BACKSPACE = { key: 'Backspace' }

// Every list marker hidden, with its box and the space after it or, with spaces shown, without that space
const LIST = /^((?: |> ?)*)((?:[-+*]|\d+[.)])(?: \[[ x]\])?)( ?)/gm
const hidesOf = (spaces: 'hidden' | 'shown') => (text: string): Mark[] => [...text.matchAll(LIST)].map(({ index, 1: before, 2: marker, 3: space }) => {
  const from = index + before.length
  return { kind: 'hide', from, to: from + marker.length + (spaces === 'hidden' ? space.length : 0) }
})

// A note written with | where the caret goes
async function at(written: string, marks: (text: string) => Mark[]) {
  const text = written.replace('|', '')
  const it = await note(text, false)
  await it.answer(marks(text))
  await it.put(written.indexOf('|'))
  return { ...it, now: () => `${it.text().slice(0, it.head())}|${it.text().slice(it.head())}` }
}

describe('Backspace after a list marker a plugin hid', () => {
  it.each([
    ['a bullet at the start of the note', '- |a', '- |a'],
    ['a bullet under text', 'top\n- |a', 'top|- a'],
    ['a second bullet', '- a\n- |b', '- a|- b'],
    ['a number', '1. |a', '1. |a'],
    ['a second number', '1. a\n2. |b', '1. a|2. b'],
    ['a number after an empty line', 'top\n\n1. |a', 'top\n1. |a'],
    ['a task', 'top\n- [ ] |a', 'top|- [ ] a'],
  ])('leaves the marker and takes what is seen before it: %s', async (_what, before, after) => {
    const it = await at(before, hidesOf('hidden'))
    await it.press(BACKSPACE)
    expect(it.now()).toBe(after)
  })

  it.each([
    ['a task', 'top\n- [ ] |\nbelow', 'top\n- [ ]\nbelow'],
    ['a second task', '- [ ] a\n- [ ] |\nbelow', '- [ ] a\n- [ ]\nbelow'],
    ['a bullet', 'top\n- |a', 'top\n-a'],
    ['a number', 'top\n1. |a', 'top\n1.a'],
    ['a second number', '1. a\n2. |b', '1. a\n2.b'],
  ])('takes only the space that is seen after it: %s', async (_what, before, after) => {
    const it = await at(before, hidesOf('shown'))
    await it.press(BACKSPACE)
    expect(it.text()).toBe(after)
  })
})

it('Backspace after a hidden quote marker and a hidden bullet takes the line out of the quote and leaves the bullet', async () => {
  const it = await at('> a\n> - |b', () => [{ kind: 'hide', from: 4, to: 6 }, { kind: 'hide', from: 6, to: 8 }])
  await it.press(BACKSPACE)
  expect(it.text()).toBe('> a\n- b')
})

// The caret rests before a hidden marker that doesn't start its line, right after text that is seen
describe('Backspace before a hidden list marker', () => {
  it.each([
    ['the indent of a bullet in a bullet', '- a\n  |- b', '- a\n- |b'],
    ["a quote's marker that is seen", '> |- a', '- |a'],
  ])('takes what is seen there as markdown does: %s', async (_what, before, after) => {
    const it = await at(before, hidesOf('hidden'))
    expect(it.now()).toBe(before)
    await it.press(BACKSPACE)
    await it.answer(hidesOf('hidden')(it.text()))
    expect(it.now()).toBe(after)
  })
})

describe('Backspace after a list marker that is seen', () => {
  it.each([
    ['a bullet', '- |a', '|a'],
    ['a bullet under text', 'top\n- |a', 'top\n|a'],
    ['a second bullet', '- a\n- |b', '- a\n  |b'],
    ['spaces after a bullet', '- a\n-   |b', '- a\n- |b'],
    ['a bullet in a bullet', '- a\n  - |b', '- a\n  |b'],
    ['a second number', '1. a\n2. |b', '1. a\n   |b'],
    ['a task', '- [ ] |a', '|a'],
    ['a second bullet in a quote', '> - a\n> - |b', '> - a\n>   |b'],
  ])('goes as markdown takes it, with the marks as hidden marks sends them: %s', async (_what, before, after) => {
    for (const marks of [pluginShaped, () => []]) {
      const it = await at(before, marks)
      await it.press(BACKSPACE)
      expect(it.now()).toBe(after)
    }
  })
})

// The bullet drawn and more hidden with it, as two plugins may send
describe('Backspace after a bullet that is drawn', () => {
  const bullet: Mark = { kind: 'widget', from: 4, to: 5, text: '•' }
  it.each([
    ['another plugin hides the marker and its space', 'top\n- |a', { from: 4, to: 6 }, 'top\na'],
    ['the space after it is hidden', 'top\n- |a', { from: 5, to: 6 }, 'top\n a'],
    ['a box after it is hidden, which stays', 'top\n- [ ] |a', { from: 5, to: 10 }, 'top\n [ ] a'],
  ])('takes the bullet the human sees: %s', async (_what, before, hidden, after) => {
    const it = await at(before, () => [bullet])
    await it.answer([{ kind: 'hide', ...hidden }], 'other')
    await it.put(before.indexOf('|'))
    await it.press(BACKSPACE)
    expect(it.text()).toBe(after)
  })
})

// Seen some other way than by its own text shown whole: it goes in one press, as with nothing hidden
describe('Backspace after a list marker the human sees, with hidden text beside it', () => {
  const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
  const drawn = (from: number, to: number): Mark => ({ kind: 'widget', from, to, text: '•' })
  it.each<[string, string, Mark[], Mark[], string]>([
    ['its plugin draws a bullet at a point before the hidden marker', 'top\n- |a', [drawn(4, 4), hide(4, 6)], [], 'top\n|a'],
    ['its plugin draws a bullet at a point after it', 'top\n- |a', [drawn(6, 6), hide(4, 6)], [], 'top\n|a'],
    ['another plugin hides the spaces after a bullet that is drawn', 'top\n-   |a', [drawn(4, 5)], [hide(4, 8)], 'top\n- |a'],
    ['the indent of a number is hidden', 'top\n\n   1. |a', [hide(5, 8)], [], 'top\n\n|a'],
  ])('takes the marker: %s', async (_what, before, marks, others, after) => {
    const it = await at(before, () => marks)
    await it.answer(others, 'other')
    await it.put(before.indexOf('|'))
    await it.press(BACKSPACE)
    expect(it.now()).toBe(after)
  })

  it.each<[string, string, Mark[], Mark[], string]>([
    ["another plugin's widget stands beside it", 'top\n- |a', [hide(4, 6)], [drawn(6, 6)], 'top|- a'],
    ['the spaces after it are hidden with it', 'top\n-   |a', [hide(4, 8)], [], 'top|-   a'],
  ])('leaves a marker nobody sees: %s', async (_what, before, marks, others, after) => {
    const it = await at(before, () => marks)
    await it.answer(others, 'other')
    await it.put(before.indexOf('|'))
    await it.press(BACKSPACE)
    expect(it.now()).toBe(after)
  })

  it('leaves the hidden indent of a line in an item', async () => {
    const it = await at('- a\n\n  |b', () => [hide(5, 7)])
    await it.press(BACKSPACE)
    expect(it.now()).toBe('- a\n  |b')
  })
})

it('Backspace in an IME composition goes to CodeMirror as before', async () => {
  const it = await at('top\n- |a', hidesOf('hidden'))
  await it.compose()
  await it.press(BACKSPACE)
  expect(it.text()).toBe('top\na')
})
