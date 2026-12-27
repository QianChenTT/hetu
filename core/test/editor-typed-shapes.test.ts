// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A line typed or emptied beside marks of the shape hidden-marks sends (EP-19.18), wherever the line is and whenever the
// plugin answers: the note reads as the same keys leave it with no marks and the caret is on the same line of it

const { note } = await editorOn('mac')
type Note = Awaited<ReturnType<typeof note>>

// The text around the line, before it and after it
const PLACES = {
  'between empty lines': ['before\n\n', '\n\nafter'],
  'right between lines': ['before\n', '\nafter'],
  'on the first line': ['', '\n\nafter'],
  'on the last line': ['before\n\n', ''],
  'as the whole note': ['', ''],
  'in a list item': ['- a\n\n  ', '\n\nafter'],
  'in a quote': ['before\n\n> ', '\n\nafter'],
} as const
const ANSWERS = ['after each key', 'late', 'never'] as const
type Answers = typeof ANSWERS[number]
const places = Object.entries(PLACES).flatMap(([where, around]) => ANSWERS.map(answers => ({ where, around, answers })))

const lineOf = (it: Note) => it.text().slice(0, it.head()).split('\n').length
const UNDO = { key: 'z', metaKey: true }
const REDO = { key: 'Z', keyCode: 90, metaKey: true, shiftKey: true }

type Step = string | KeyboardEventInit | ((it: Note) => Promise<unknown>)

// The note and the caret's line after the steps from the place, once with the plugin's marks and once with none
async function both(text: string, at: number, steps: readonly Step[], answers: Answers) {
  const run = async (marked: boolean) => {
    const it = await note(text, false)
    const answer = () => (marked ? it.answer(pluginShaped(it.text())) : Promise.resolve())
    await answer()
    await it.put(at)
    for (const step of steps) {
      if (typeof step === 'function') await step(it)
      else if (typeof step === 'string') await it.type(step)
      else await it.press(step)
      if (answers === 'after each key') await answer()
    }
    if (answers === 'late') await answer()
    return { text: it.text(), line: lineOf(it) }
  }
  return { seen: await run(true), plain: await run(false) }
}

const ENTER = { key: 'Enter' }
const keys = (text: string): Step[] => [...text].map(char => (char === '\n' ? ENTER : char))

describe('a line typed', () => {
  const LINES = ['```', '```js', '``` js', '~~~ js', '***', '## ', '> ', '**', '` `']
  // Enter puts its line break inside a marker that ends in a space, so the marker's hidden range reaches onto the new
  // line until the plugin answers and hides it
  const stretched = (where: string, line: string, act: string) => act.includes('below') && where !== 'as the whole note'
    && (line === '> ' || (line === '## ' && (where === 'in a list item' || where === 'in a quote')))
  it.each(places)('reads as with no marks $where, the plugin answering $answers', async ({ where, around: [before, after], answers }) => {
    const wrong: string[] = []
    for (const line of LINES) {
      const acts: Record<string, Step[]> = {
        typed: [...keys(line), ...keys('xy')],
        'typed, a line below it': keys(`${line}\nco`),
        'typed, a line below it undone': [...keys(`${line}\nco`), UNDO, ...keys('xy')],
        'undone and done again': [...keys(line), UNDO, REDO, ...keys('xy')],
        pasted: [it => it.change({ from: before.length, insert: line }, 'input.paste', before.length + line.length), ...keys('xy')],
        'restored as a draft': [it => it.replace(before + line + after, false), ...keys('xy')],
      }
      // A quote's marker is typed too, since a line that opens with nothing else is hidden whole before
      const lead = before.endsWith('> ') ? '> ' : ''
      const start = before.slice(0, before.length - lead.length)
      for (const [act, steps] of Object.entries(acts)) {
        const { seen, plain } = await both(start + after, start.length, [...keys(lead), ...steps], answers)
        const same = JSON.stringify(seen) === JSON.stringify(plain)
        const known = answers === 'after each key' && stretched(where, line, act)
        if (same === known) wrong.push(`${line} ${act}: ${JSON.stringify(seen)}, ${known ? 'known to differ from' : 'not'} ${JSON.stringify(plain)}`)
      }
    }
    expect(wrong).toEqual([])
  })

  // The next key joins what a closing marker hides, by the rule on where a caret rests
  it('reads otherwise only as these lines do', async () => {
    const other: string[] = []
    for (const line of [...LINES, '**new** x', '*new* x', '`new` x', '## a', '## a ##', '==a b==z', '- a', '- ```\nco', '1. ```js\nco', '> ```\nco', '> a\nb', '[a](u)']) {
      const { seen, plain } = await both('before\n\n\n\nafter', 8, keys(line), 'after each key')
      if (seen.text !== plain.text) other.push(line)
    }
    expect(other).toEqual(['**new** x', '*new* x', '`new` x', '## a ##', '==a b==z'])
  })
})

// A list marker shows beside what is typed after it, so the line is not hidden whole (EP-19.35)
describe('an opening marker typed after a list marker', () => {
  const LEADS = ['* ', '2) ', '- - ', '- 1. ', '- a\n', '1. a\n', '> - ', '-   ']
  const LINES = ['```\nco', '```js\nco', '~~~ js\nco', '```js\nco\n```\nxy', '## xy', '> xy', '> > xy', '> ```js\nco', '***\nxy']
  it.each(places)('reads as with no marks $where, the plugin answering $answers', async ({ around: [before, after], answers }) => {
    const wrong: string[] = []
    // A quote's marker before the item is typed too, since the plugin hides it alone on its line
    const quote = before.endsWith('> ') ? '> ' : ''
    const start = before.slice(0, before.length - quote.length)
    for (const line of [...LINES.flatMap(line => [`- ${line}`, `1. ${line}`]), ...LEADS.map(lead => `${lead}\`\`\`js\nco`)]) {
      const { seen, plain } = await both(start + after, start.length, keys(quote + line), answers)
      if (JSON.stringify(seen) !== JSON.stringify(plain)) wrong.push(`${line}: ${JSON.stringify(seen)}, not ${JSON.stringify(plain)}`)
    }
    expect(wrong).toEqual([])
  })

  const typed = async (line: string) => {
    const it = await note('before\n\n\n\nafter', false)
    await it.put(8)
    for (const char of line) {
      await it.type(char)
      await it.answer(pluginShaped(it.text()))
    }
    return it
  }

  it('shows until text follows it or the caret leaves the line', async () => {
    const heading = await typed('- ## ')
    expect(heading.hidden()).toEqual([])
    await heading.type('x')
    await heading.answer(pluginShaped(heading.text()))
    expect([heading.text(), heading.hidden()]).toEqual(['before\n\n- ## x\n\nafter', ['## ']])
    const fence = await typed('- ```js')
    expect(fence.hidden()).toEqual([])
    await fence.put(0)
    expect(fence.hidden()).toEqual(['```', 'js'])
  })

  it('shows no quote marker before the list marker, nor one beside text', async () => {
    expect((await typed('> - ```')).hidden()).toEqual(['> '])
    expect((await typed('- > a')).hidden()).toEqual(['> '])
  })

  it('takes what is typed back a character at a time', async () => {
    const it = await typed('1. ```js')
    for (const left of ['1. ```j', '1. ```', '1. ``']) {
      await it.press({ key: 'Backspace' })
      await it.answer(pluginShaped(it.text()))
      expect([it.text(), it.head()]).toEqual([`before\n\n${left}\n\nafter`, 8 + left.length])
    }
  })
})

describe('a line emptied', () => {
  // Each with the end of what the human sees on it, one character
  const LINES = [['**a**', 3], ['*a*', 2], ['`a`', 2], ['~~a~~', 3], ['==a==', 3], ['[a](u)', 2], ['## a', 4], ['> a', 3], ['## **a**', 6], ['> **a**', 5], ['## [a](u)', 5], ['***a***', 4]] as const
  const DELETES = {
    Backspace: [1, { key: 'Backspace' }], Delete: [0, { key: 'Delete' }], 'Option+Backspace': [1, { key: 'Backspace', altKey: true }], 'Cmd+Backspace': [1, { key: 'Backspace', metaKey: true }],
  } as const
  it.each(places)('keeps the caret and what is typed next $where, the plugin answering $answers', async ({ around: [before, after], answers }) => {
    const wrong: string[] = []
    for (const [line, end] of LINES) {
      const at = before.length + end - 1
      const text = before + line + after
      const on = text.slice(0, at).split('\n').length
      for (const [name, [side, key]] of Object.entries(DELETES)) {
        // The delete to the line's start takes the item's indentation too, which the human sees
        const indent = name === 'Cmd+Backspace' && before.endsWith('  ') ? 2 : 0
        const left = before.slice(0, before.length - indent) + text.slice(before.length, at) + text.slice(at + 1)
        const it = await note(text, false)
        const answer = () => it.answer(pluginShaped(it.text()))
        const check = (step: string, expected: string | null) => {
          const got = [it.text(), lineOf(it)]
          if ((expected !== null && got[0] !== expected) || got[1] !== on) wrong.push(`${line} by ${name}, ${step}: ${JSON.stringify(got)}`)
        }
        await answer()
        await it.put(at + side)
        await it.press(key)
        check('emptied', left)
        for (const char of 'new') {
          if (answers === 'after each key') await answer()
          await it.type(char)
        }
        const full = `${left.slice(0, at - indent)}new${left.slice(at - indent)}`
        check('typed on', full)
        if (answers !== 'never') await answer()
        for (let times = 0; times < 6 && it.text() !== text; times++) {
          await it.press(UNDO)
          check('undone', null)
          if (answers === 'after each key') await answer()
        }
        check('undone to the start', text)
        for (let times = 0; times < 6 && it.text() !== full; times++) await it.press(REDO)
        check('done again', full)
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('a line typed beside each kind of mark', () => {
  const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
  // The marks on a line of five characters at from, by owner, and whether its hidden ranges stay drawn
  const KINDS: Record<string, [marks: (from: number) => Mark[][], hidden: boolean]> = {
    'hidden ranges alone': [at => [[hide(at, at + 5)]], false],
    'a style': [at => [[hide(at, at + 5), { kind: 'mark', from: at, to: at + 5, style: 'strong' }]], false],
    'a link': [at => [[hide(at, at + 5), { kind: 'link', from: at, to: at + 5, id: 'l' }]], false],
    'a line style': [at => [[hide(at, at + 5), { kind: 'line', from: at, style: 'rule' }]], false],
    'a widget at its start': [at => [[hide(at, at + 5), { kind: 'widget', from: at, to: at, text: 'w' }]], true],
    'a widget at its end': [at => [[hide(at, at + 5), { kind: 'widget', from: at + 5, to: at + 5, text: 'w' }]], true],
    'a widget where two hidden ranges meet': [at => [[hide(at, at + 2), hide(at + 2, at + 5), { kind: 'widget', from: at + 2, to: at + 2, text: 'w' }]], true],
    'a widget buried by its plugin': [at => [[hide(at, at + 5), { kind: 'widget', from: at + 2, to: at + 2, text: 'w' }]], false],
    "a widget buried in another plugin's hidden range": [at => [[hide(at, at + 5)], [{ kind: 'widget', from: at + 1, to: at + 3, text: 'w' }]], false],
    'two owners': [at => [[hide(at, at + 3)], [hide(at + 2, at + 5)]], false],
    'a space that shows': [at => [[hide(at, at + 3), hide(at + 4, at + 5)]], false],
    'text that shows': [at => [[hide(at, at + 2), hide(at + 3, at + 5)]], true],
  }
  it.each(Object.entries(PLACES))('shows all of it %s unless something else draws there', async (_where, [before, after]) => {
    const from = before.length
    for (const [kind, [marks, hidden]] of Object.entries(KINDS)) {
      const it = await note(before + after, false)
      await it.put(from)
      for (const char of '%%% %') await it.type(char)
      if (before.endsWith('> ')) await it.answer([hide(from - 2, from)], 'quote')
      for (const [owner, given] of marks(from).entries()) await it.answer(given, `owner ${owner}`)
      expect([it.hidden().length > 0, lineOf(it)], kind).toEqual([hidden, before.split('\n').length])
      if (hidden) continue
      await it.type('x')
      expect(it.text(), kind).toBe(`${before}%%% %x${after}`)
    }
  })
})
