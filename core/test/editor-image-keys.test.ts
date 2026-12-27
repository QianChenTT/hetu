// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn } from './hidden-view.ts'

// The keys that delete beside a picture hetu draws. Its Markdown isn't seen while the caret is away from it, so a key never
// takes a part of it: a widget goes whole. With the caret at its edge the Markdown shows and goes a character at a time

const { note } = await editorOn('mac')

const PIC = '![a](x.png)'
const WORD_BACK = { key: 'Backspace', altKey: true }
const WORD_ON = { key: 'Delete', altKey: true }

// The text before and after the caret at |, with the picture marked and what is between ~ hidden, once the key was pressed
async function after(given: string, key: KeyboardEventInit): Promise<string> {
  const caret = given.replaceAll('~', '').indexOf('|')
  const parts = given.replaceAll('|', '').split('~')
  const text = parts.join('')
  const marks: Mark[] = [{ kind: 'image', from: text.indexOf(PIC), to: text.indexOf(PIC) + PIC.length }]
  let at = 0
  parts.forEach((part, i) => {
    if (i % 2 === 1) marks.push({ kind: 'hide', from: at, to: at + part.length })
    at += part.length
  })
  const made = await note(text, false)
  await made.answer(marks)
  await made.put(caret)
  expect(made.view.contentDOM.querySelectorAll('.cm-hetu-image'), 'drawn before the key').toHaveLength(1)
  await made.press(key)
  return `${made.text().slice(0, made.head())}|${made.text().slice(made.head())}`
}

describe('a key that deletes beside a drawn picture', () => {
  it.each([
    ['a word back over the space after it', `ab ${PIC} |cd`, WORD_BACK, 'ab |cd'],
    ['a word on over the space before it', `ab| ${PIC} cd`, WORD_ON, 'ab| cd'],
    ['a word on past signs hidden before it', `ab |~**~${PIC}~**~ cd`, WORD_ON, 'ab |**** cd'],
    ['Delete past signs hidden before it', `ab |~[~${PIC}~](b.md)~ cd`, { key: 'Delete' }, 'ab |[](b.md) cd'],
  ])('takes it whole: %s', async (_what, given, key, left) => {
    expect(await after(given, key)).toBe(left)
  })

  it.each([
    ['Backspace after the space', `ab ${PIC} |cd`, { key: 'Backspace' }, `ab ${PIC}|cd`],
    ['Backspace after an accent of its own', `ab ${PIC}\u0301| cd`, { key: 'Backspace' }, `ab ${PIC}| cd`],
    ['Backspace on the line below', `ab\n${PIC}\n|cd`, { key: 'Backspace' }, `ab\n${PIC}|cd`],
    ['a word back on the line below', `ab\n${PIC}\n|cd`, WORD_BACK, `ab\n${PIC}|cd`],
    ['Delete on the line above', `ab|\n${PIC}\ncd`, { key: 'Delete' }, `ab|${PIC}\ncd`],
  ])('takes what is beside it alone: %s', async (_what, given, key, left) => {
    expect(await after(given, key)).toBe(left)
  })

  // The Mac's deletes no key of the rules has, which the browser would make by itself
  it.each([
    ['a word back', 'deleteWordBackward', 'ab cd'],
    ['a word on from before it', 'deleteWordForward', 'ab cd'],
    ['the rest of the line back', 'deleteHardLineBackward', 'cd'],
    ['the character beside it', 'deleteContentBackward', `ab ${PIC}cd`],
  ])('goes whole or stays by a delete of the browser too: %s', async (_what, inputType, left) => {
    const made = await note(`ab ${PIC} cd`, false)
    await made.answer([{ kind: 'image', from: 3, to: 14 }])
    await made.put(inputType === 'deleteWordForward' ? 2 : 15)
    expect(await made.tell('beforeinput', { inputType, data: null })).toBe(false)
    expect(made.text()).toBe(left)
  })

  // Loaded, refused or waited for alike: here no picture ever loads
  it('counts as seen on its line, whatever a plugin hides in it or puts over its words', async () => {
    const text = `ab\n${PIC}\ncd`
    const over: Mark[][] = [
      [{ kind: 'hide', from: 3, to: 14 }], [{ kind: 'widget', from: 3, to: 14, text: '\u200b' }], [{ kind: 'hide', from: 3, to: 5, group: 'g' }, { kind: 'hide', from: 6, to: 14, group: 'g' }],
    ]
    for (const marks of over) {
      const made = await note(text, false)
      await made.answer([{ kind: 'image', from: 3, to: 14 }])
      await made.answer(marks, 'other')
      await made.put(15)
      expect(made.view.contentDOM.querySelectorAll('.cm-hetu-image')).toHaveLength(1)
      await made.press({ key: 'Backspace' })
      expect([made.text(), made.head()]).toEqual([`ab\n${PIC}cd`, 14])
    }
  })

  it('leaves the line break between it and a line hidden whole, above and below', async () => {
    for (const [given, key] of [[`ab\n~secret~\n|cd ${PIC}`, { key: 'Backspace' }], [`${PIC} cd|\n~secret~\nend`, { key: 'Delete' }]] as const) {
      expect(await after(given, key)).toBe(given.replaceAll('~', ''))
    }
  })
})
