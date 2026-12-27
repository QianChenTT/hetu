// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A bullet is drawn over the list marker alone, so between it and its space is a place nobody sees, where a letter ends the
// item (EP-19.111). On a real view with the marks as hidden marks sends them

const { note } = await editorOn('mac')

// A note written with | where the caret is, or with two for a selection from the first to the second
async function at(written: string, marks: (text: string) => Mark[] = pluginShaped) {
  const text = written.replaceAll('|', '')
  const made = await note(text, false)
  await made.answer(marks(text))
  const from = written.indexOf('|')
  const second = written.indexOf('|', from + 1)
  if (second < 0) await made.put(from)
  else await made.range(from, second - 1)
  return {
    ...made,
    now() {
      const { from, to } = made.view.state.selection.main
      const now = made.text()
      return `${now.slice(0, from)}|${now.slice(from, to)}${from < to ? '|' : ''}${now.slice(to)}`
    },
    answerAnew: () => made.answer(marks(made.text())),
  }
}

describe('a caret put between a drawn bullet and its space', () => {
  it.each([
    ['a bullet', '-| word', '- |word'],
    ['a bullet of a star', '*| word', '* |word'],
    ['a nested bullet', '- a\n  -| word', '- a\n  - |word'],
    ['a bullet in a quote', '> -| word', '> - |word'],
    ['a bullet before bold text', '-| **bold** x', '- |**bold** x'],
    ['a bullet before a heading', '-| ## Title', '- ## |Title'],
    ['a bullet in a bullet', '- -| word', '- - |word'],
    ['a bullet of a bullet', '-| - word', '- |- word'],
    ['a bullet and a tab', '-|\tword', '-\t|word'],
    ['a bullet and two spaces', '-|  word', '- | word'],
    ['an empty item', '-| ', '- |'],
    ["the start of an item's line", 'a\n\n|- word', 'a\n\n- |word'],
  ])('rests at the text, where a letter stays in the item: %s', async (_what, before, after) => {
    // Written with -, as the marks draw no other bullet here
    const made = await at(before, text => pluginShaped(text.replaceAll(/^\*(?= )/g, '-')))
    expect(made.now()).toBe(after)
    await made.type('x')
    expect(made.text()).toBe(after.replaceAll('|', 'x'))
  })

  it.each([
    ['a nested bullet, before it', '- a\n  |- word'],
    ['a number, which is seen as it is', '1.| word'],
    ['a marker with no space yet', '- a\n-|\n- b'],
  ])('stays where a person sees it: %s', async (_what, written) => {
    expect((await at(written)).now()).toBe(written)
  })

  it('stays with the bullet not drawn, or a widget over a - within a line', async () => {
    expect((await at('-| word', () => [])).now()).toBe('-| word')
    expect((await at('a -| b', () => [{ kind: 'widget', from: 2, to: 3, text: '–' }])).now()).toBe('a -| b')
  })
})

describe('the keys beside a drawn bullet', () => {
  it.each([
    ['ArrowLeft goes from the text to the line above', 'a\n\n- |b', { key: 'ArrowLeft' }, 'a\n|\n- b'],
    ['ArrowLeft goes from the text to before a nested bullet', '- a\n  - |b', { key: 'ArrowLeft' }, '- a\n  |- b'],
    ['ArrowRight goes over a nested bullet to the text', '- a\n  |- b', { key: 'ArrowRight' }, '- a\n  - |b'],
    ['ArrowRight goes from the line above to the text', 'a\n|\n- b', { key: 'ArrowRight' }, 'a\n\n- |b'],
    ['Shift+ArrowLeft takes a nested bullet with its space', '- a\n  - |b', { key: 'ArrowLeft', shiftKey: true }, '- a\n  |- |b'],
    ['Shift+ArrowRight takes a nested bullet with its space', '- a\n  |- b', { key: 'ArrowRight', shiftKey: true }, '- a\n  |- |b'],
    ['Backspace takes the bullet, as markdown does', '- |b', { key: 'Backspace' }, '|b'],
    ['Backspace takes a second bullet', '- a\n- |b', { key: 'Backspace' }, '- a\n  |b'],
    ['Enter in an empty item ends the list', 'a\n\n- |', { key: 'Enter' }, 'a\n\n|'],
    ['Delete takes the first letter', '- |bc', { key: 'Delete' }, '- |c'],
  ])('%s', async (_what, before, key, after) => {
    const made = await at(before)
    await made.press(key)
    await made.answerAnew()
    expect(made.now()).toBe(after)
  })
})

describe('a selection that starts between a drawn bullet and its space', () => {
  it.each([
    ['from the bullet on', '-| word|', '- |word|'],
    ['nested', '- a\n  -| word|', '- a\n  - |word|'],
    ['before a heading', '-| ## Title|', '- ## |Title|'],
  ])('starts at the text, and what is typed over it stays in the item: %s', async (_what, before, after) => {
    const made = await at(before)
    expect(made.now()).toBe(after)
    await made.input('x')
    expect(made.text()).toBe(after.replace(/\|.*\|/, 'x'))
  })

  it('starts there made backward too, and one of the space alone is a caret at the text', async () => {
    const made = await at('- |word')
    await made.range(6, 1)
    expect([made.now(), made.head()]).toEqual(['- |word|', 2])
    await made.range(2, 1)
    expect(made.now()).toBe('- |word')
  })

  it('still takes a bullet it goes over whole', async () => {
    expect((await at('a\n\n|- word|')).now()).toBe('a\n\n|- word|')
  })
})

describe('a list marker being typed before a space', () => {
  const typed = async () => {
    const made = await at('| word')
    await made.type('-')
    await made.answerAnew()
    return made
  }

  it('leaves the caret after it, whatever marks come, so -5 can be typed', async () => {
    const made = await typed()
    await made.answerAnew()
    expect(made.now()).toBe('-| word')
    await made.edit({ from: 5, insert: 'Q' })
    expect(made.now()).toBe('-| worQd')
    await made.type('5')
    expect(made.text()).toBe('-5 worQd')
  })

  it('leaves it there once a letter is taken out, or the marker undone and redone', async () => {
    const out = await at('-x| word')
    await out.press({ key: 'Backspace' })
    await out.answerAnew()
    expect(out.now()).toBe('-| word')
    const made = await typed()
    await made.press({ key: 'z', metaKey: true })
    await made.press({ key: 'z', metaKey: true, shiftKey: true })
    await made.answerAnew()
    expect(made.now()).toBe('-| word')
  })

  it('leaves it there when a plugin puts a line in above', async () => {
    const made = await typed()
    await made.edit({ from: 0, insert: 'a\n' })
    await made.answerAnew()
    expect(made.now()).toBe('a\n-| word')
  })

  it('takes a selection from there on', async () => {
    const made = await typed()
    await made.press({ key: 'ArrowRight', shiftKey: true })
    expect(made.now()).toBe('-| |word')
  })

  it('lets the caret go once it moves', async () => {
    const made = await typed()
    await made.press({ key: 'ArrowRight' })
    expect(made.now()).toBe('- |word')
    await made.put(1)
    expect(made.now()).toBe('- |word')
  })

  it("is not what a plugin's edit does, which leaves the caret at the text", async () => {
    const made = await at('|word')
    await made.edit({ from: 0, insert: '- ' })
    await made.answerAnew()
    expect(made.now()).toBe('- |word')
    const placed = await at('a\n| word')
    await placed.edit({ from: 2, insert: '-' }, 3)
    await placed.answerAnew()
    expect(placed.now()).toBe('a\n- |word')
  })
})
