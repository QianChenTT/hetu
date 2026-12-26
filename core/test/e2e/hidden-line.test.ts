import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginShaped } from '../hidden-view.ts'
import { cleanup, until } from './helpers.ts'
import { caretAt, compose, doc, read, settle, started, state } from './marking.ts'

// EP-19.18: a caret on a line the drawer hides whole (a setext underline, a rule) had its key land on the line above or
// below. The drawer's rule for every plugin's marks (D-300): the caret never rests on a line hidden whole, a key goes past
// it the way it travels, the line typed on is never hidden whole until the caret leaves it and no key deletes into such a
// line

afterEach(cleanup)

const hide = (from: number, to: number) => ({ kind: 'hide' as const, from, to })

// The note open with its hidden range drawn, as a plugin marking it does
async function marked(text: string, from: number, to: number) {
  const { editor, folder, plugin } = await started(text, { marks: read })
  const marks = await plugin('marks')
  expect(await marks.marks([hide(from, to)])).toBe(null)
  await settle(editor)
  return { editor, folder, marks }
}
const onDisk = (folder: string) => readFile(path.join(folder, 'a.md'), 'utf8')
const drawn = async (text: string, from: number, to: number) => (await marked(text, from, to)).editor

// Where the caret was, then the note after the key typed there
async function typed(editor: Page, key = '=') {
  const before = await state(editor)
  await editor.keyboard.type(key)
  await settle(editor)
  return { before, after: await doc(editor) }
}
const inserted = (text: string, at: number, key = '=') => text.slice(0, at) + key + text.slice(at)

const SETEXT = 'Title\n==\nbody'
const UNDERLINE = { from: 6, to: 8 }
const onHidden = (head: number) => head >= UNDERLINE.from && head <= UNDERLINE.to

describe('a caret on a line hidden whole, a setext underline', () => {
  it('is never left on it by ArrowRight from the end of the line above, and the key lands where the caret is', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    await caretAt(editor, 5)
    await editor.keyboard.press('ArrowRight')
    await settle(editor)
    const { before, after } = await typed(editor)
    expect(onHidden(before.head)).toBe(false)
    expect(after).toBe(inserted(SETEXT, before.head))
  })

  it('is never left on it by ArrowLeft from the start of the line below, and the key lands on the line above where the caret went', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    await caretAt(editor, 9)
    await editor.keyboard.press('ArrowLeft')
    await settle(editor)
    const { before, after } = await typed(editor)
    expect(onHidden(before.head)).toBe(false)
    expect(after).toBe(inserted(SETEXT, before.head))
    expect(after).toBe('Title=\n==\nbody')
  })

  it('is never left on it by ArrowUp, and the key lands where the caret is', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    await caretAt(editor, 11)
    await editor.keyboard.press('ArrowUp')
    await settle(editor)
    const { before, after } = await typed(editor)
    expect(onHidden(before.head)).toBe(false)
    expect(after).toBe(inserted(SETEXT, before.head))
  })

  it('is never left on it by ArrowDown from the line above', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    await caretAt(editor, 3)
    await editor.keyboard.press('ArrowDown')
    await settle(editor)
    const { before, after } = await typed(editor)
    expect(onHidden(before.head)).toBe(false)
    expect(after).toBe(inserted(SETEXT, before.head))
  })

  it('is settled off it when put on it by anything else, such as a plugin or a drag, and the key lands where the caret is', async () => {
    for (const at of [6, 7, 8]) {
      const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
      await caretAt(editor, at)
      const { before, after } = await typed(editor)
      expect(onHidden(before.head), `caret put at ${at}`).toBe(false)
      expect(after, `caret put at ${at}`).toBe(inserted(SETEXT, before.head))
      await cleanup()
    }
  })

  it('takes a key typed at the end of the line above where the caret is, which holds today', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    await caretAt(editor, 5)
    const { after } = await typed(editor)
    expect(after).toBe('Title=\n==\nbody')
  })
})

describe('a click near a line hidden whole', () => {
  // A hidden line has no height, so the human's mouse never hits it: a click lands on the line above or below, and the
  // caret reaches the hidden line only by a key or a plugin's edit, which the tests above hold
  it('on the end of the line above puts the caret there and the key lands there, which holds today', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    const line = (await editor.locator('.editor:not([hidden]) .cm-line').first().boundingBox())!
    await editor.mouse.click(line.x + line.width - 2, line.y + line.height / 2)
    await settle(editor)
    const { after } = await typed(editor)
    expect(after).toBe('Title=\n==\nbody')
  })

  it('on the start of the line below puts the caret there and the key lands there, which holds today', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    const line = (await editor.locator('.editor:not([hidden]) .cm-line').last().boundingBox())!
    await editor.mouse.click(line.x + 1, line.y + line.height / 2)
    await settle(editor)
    const { after } = await typed(editor)
    expect(after).toBe('Title\n==\n=body')
  })
})

describe('a line hidden whole that ends the note', () => {
  const RULE = 'Title\n---'
  it('is never left on by ArrowRight from the line above, and the key lands where the caret is', async () => {
    const editor = await drawn(RULE, 6, 9)
    await caretAt(editor, 5)
    await editor.keyboard.press('ArrowRight')
    await settle(editor)
    const { before, after } = await typed(editor)
    expect(before.head).toBeLessThanOrEqual(5)
    expect(after).toBe(inserted(RULE, before.head))
  })
})

describe('the keys that delete at a line hidden whole', () => {
  const DELETES = ['Backspace', 'Delete', 'ControlOrMeta+Backspace', 'ControlOrMeta+Delete']
  const pressed = async (editor: Page, at: number, keys: string[]) => {
    await caretAt(editor, at)
    for (const key of keys) {
      await editor.keyboard.press(key)
      await settle(editor)
    }
    return state(editor)
  }

  it('remove neither its text nor the line break beside it, from the line below and the line above', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    const [backspace, del, wordBack, wordOn] = DELETES as [string, string, string, string]
    expect(await pressed(editor, 9, [backspace, wordBack])).toEqual({ doc: SETEXT, anchor: 9, head: 9 })
    expect(await pressed(editor, 5, [del, wordOn])).toEqual({ doc: SETEXT, anchor: 5, head: 5 })
    // The key still deletes what the human sees
    expect((await pressed(editor, 5, [backspace])).doc).toBe('Titl\n==\nbody')
  })

  it("take no text of the footnotes' definitions, hidden from the end of the last line to the note's end", async () => {
    const text = 'text\n\n[^1]: a\n[^2]: b'
    const editor = await drawn(text, 4, text.length)
    expect((await pressed(editor, 4, ['Delete', 'ControlOrMeta+Delete'])).doc).toBe(text)
    expect(await pressed(editor, 4, ['Backspace'])).toEqual({ doc: `tex${text.slice(4)}`, anchor: 3, head: 3 })
  })

  it('delete a selection made across it with Shift and an arrow, which holds today', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    expect((await pressed(editor, 5, ['Shift+ArrowRight', 'Delete'])).doc).toBe('Title\nbody')
  })
})

describe('a key that travels to a line hidden whole', () => {
  const WORD = process.platform === 'darwin' ? 'Alt' : 'Control'
  // Every key that goes a character, a word or a line, pressed until it stops
  const KEYS: [string, string][] = [
    ['ArrowRight', 'ArrowLeft'], [`${WORD}+ArrowRight`, `${WORD}+ArrowLeft`], ['ArrowDown', 'ArrowUp'],
    ...process.platform === 'darwin' ? [['Control+f', 'Control+b'], ['Control+n', 'Control+p']] as [string, string][] : [],
  ]
  it.each(KEYS)('goes past it both ways: %s and %s', async (down, up) => {
    const text = 'above\n***\nbelow'
    const editor = await drawn(text, 6, 9)
    await caretAt(editor, 0)
    for (let times = 0; times < 7; times++) await editor.keyboard.press(down)
    await settle(editor)
    expect((await state(editor)).head).toBeGreaterThanOrEqual(10)
    await caretAt(editor, text.length)
    for (let times = 0; times < 7; times++) await editor.keyboard.press(up)
    await settle(editor)
    expect((await state(editor)).head).toBeLessThanOrEqual(5)
  })

  it('and the text typed after a word key lands below it on disk', async () => {
    const { editor, folder, marks } = await marked('above\n***\nbelow', 6, 9)
    await caretAt(editor, 5)
    await editor.keyboard.press(`${WORD}+ArrowRight`)
    await settle(editor)
    expect((await state(editor)).head).toBeGreaterThanOrEqual(10)
    await editor.keyboard.press('Home')
    await editor.keyboard.type('Q')
    expect(await marks.marks([hide(6, 9)])).toBe(null)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === 'above\n***\nQbelow', 'the note on disk')
  })
})

describe('a code block typed key by key, its plugin marking the text after each', () => {
  it.each([['in the middle of a note', '\nend'], ['at its end', '']])('is on disk as typed %s', async (_where, end) => {
    const { editor, folder, plugin } = await started(`before\n${end}`, { marks: read })
    const marks = await plugin('marks')
    await caretAt(editor, 7)
    for (const char of '```js\ncode\n```\nafter') {
      await (char === '\n' ? editor.keyboard.press('Enter') : editor.keyboard.type(char))
      await settle(editor)
      const text = await doc(editor)
      const fences = [...text.matchAll(/^```\w*$/gm)].map(({ 0: fence, index }) => hide(index, index + fence.length))
      expect(await marks.marks(fences)).toBe(null)
      await settle(editor)
    }
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === `before\n\`\`\`js\ncode\n\`\`\`\nafter${end}`, 'the note on disk')
  })
})

describe('a line typed or emptied beside marks of the shape hidden-marks sends', () => {
  async function shaped(text: string) {
    const { editor, folder, plugin } = await started(text, { marks: read })
    const marks = await plugin('marks')
    const answer = async () => {
      await settle(editor)
      expect(await marks.marks(pluginShaped(await doc(editor)))).toBe(null)
      await settle(editor)
    }
    await answer()
    const typed = async (keys: string) => {
      for (const char of keys) {
        await (char === '\n' ? editor.keyboard.press('Enter') : editor.keyboard.type(char))
        await answer()
      }
    }
    const saved = async (expected: string) => {
      await editor.keyboard.press('ControlOrMeta+s')
      await until(async () => await onDisk(folder) === expected, 'the note on disk')
    }
    return { editor, answer, typed, saved }
  }

  it.each(['**a**', '`a`', '[a](u)', '## **a**'])('has what is typed on it on disk once %s was emptied', async line => {
    const { editor, typed, saved } = await shaped(`before\n\n${line}\n\nafter`)
    await caretAt(editor, 8 + line.indexOf('a') + 1)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    await typed('new')
    await saved(`before\n\n${line.replace('a', 'new')}\n\nafter`)
  })

  it('is on disk as typed with a space in a fence, in a list item too', async () => {
    const { editor, typed, saved } = await shaped('- a\n\n  \n\nend')
    await caretAt(editor, 7)
    await typed('``` js\ncode\n```')
    await saved('- a\n\n  ``` js\n  code\n  ```\n\nend')
  })

  it.each([['an empty note', '', ''], ['the middle of a note', 'before\n\n', '\n\nend']])('takes the next keys after an undo of the line below it in %s', async (_where, before, after) => {
    const { editor, answer, typed, saved } = await shaped(before + after)
    await caretAt(editor, before.length)
    await typed('```')
    // At once, so one undo takes both back
    await editor.keyboard.press('Enter')
    await editor.keyboard.type('co')
    await answer()
    await editor.keyboard.press('ControlOrMeta+z')
    await answer()
    expect(await state(editor)).toEqual({ doc: `${before}\`\`\`${after}`, anchor: before.length + 3, head: before.length + 3 })
    await typed('xy')
    await saved(`${before}\`\`\`xy${after}`)
  })
})

describe('a line that becomes hidden whole under the caret', () => {
  it('keeps the caret when Backspace emptied it, so the next key lands on it, and once the plugin hides it as it is', async () => {
    const { editor, marks } = await marked('abc\n## x', 4, 7)
    await caretAt(editor, 8)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: 'abc\n## ', anchor: 7, head: 7 })
    await editor.keyboard.type('y')
    await settle(editor)
    expect(await doc(editor)).toBe('abc\n## y')
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await marks.marks([hide(4, 7)])).toBe(null)
    await settle(editor)
    expect((await state(editor)).head).toBe(7)
    await editor.keyboard.type('z')
    await settle(editor)
    expect(await doc(editor)).toBe('abc\n## z')
  })

  // The plugin here never answers. The footnotes plugin's answer hides the emptied line too, by a range from the line above
  it('keeps the caret when Backspace emptied the last line above the footnotes, until their plugin answers', async () => {
    const text = 'abc\nx\n\n[^1]: a'
    const editor = await drawn(text, 5, text.length)
    await caretAt(editor, 5)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: 'abc\n\n\n[^1]: a', anchor: 4, head: 4 })
    await editor.keyboard.type('y')
    await settle(editor)
    expect(await doc(editor)).toBe('abc\ny\n\n[^1]: a')
  })

  // EP-19.26: the new line was made after the definitions, at the note's end, and hidden with them
  it('goes to a new line of its own on Enter at the end of the last line above the footnotes, before their plugin answers and after', async () => {
    const text = 'abc\n\n[^1]: a'
    const block = (from: number, length: number) => ({ ...hide(from, length), group: 'definitions', edge: 'close' as const })
    for (const answered of [false, true]) {
      const { editor, plugin } = await started(text, { marks: read })
      const marks = await plugin('marks')
      expect(await marks.marks([block(3, text.length)])).toBe(null)
      await caretAt(editor, 3)
      await editor.keyboard.press('Enter')
      await settle(editor)
      if (answered) {
        expect(await marks.marks([block(4, text.length + 1)])).toBe(null)
        await settle(editor)
      }
      expect(await state(editor), `answered ${answered}`).toEqual({ doc: 'abc\n\n\n[^1]: a', anchor: 4, head: 4 })
      await editor.keyboard.type('yz')
      await settle(editor)
      expect(await doc(editor), `answered ${answered}`).toBe('abc\nyz\n\n[^1]: a')
      await cleanup()
    }
  })

  // The browser's own events stand in for an input method that opened and typed nothing yet, which CodeMirror calls
  // started and not yet composing
  it('keeps the caret from the start of a composition, before its first change, to its end', async () => {
    const { editor, marks } = await marked(SETEXT, 0, 1)
    await caretAt(editor, 8)
    const tell = (type: string) => editor.evaluate(type => {
      document.querySelector('.editor:not([hidden]) .cm-content')!.dispatchEvent(new CompositionEvent(type, { bubbles: true }))
    }, type)
    await tell('compositionstart')
    expect(await marks.marks([hide(UNDERLINE.from, UNDERLINE.to)])).toBe(null)
    await settle(editor)
    expect((await state(editor)).head).toBe(8)
    await tell('compositionend')
    await settle(editor)
    expect((await state(editor)).head).toBe(5)
  })

  it('keeps the caret when a composition after its marker is cancelled', async () => {
    const { app, editor, plugin } = await started('abc\n## x', { marks: read })
    expect(await (await plugin('marks')).marks([hide(4, 7)])).toBe(null)
    await caretAt(editor, 8)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    await compose(app, 'ni')
    await settle(editor)
    expect(await doc(editor)).toBe('abc\n## ni')
    await compose(app, '')
    await settle(editor)
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: 'abc\n## ', anchor: 7, head: 7 })
  })
})

// EP-19.57: a table is drawn while the caret is off it, so a hide over its text and one over the line break after it sent
// the caret from one end of that break to the other for good, and the page never drew or took a key again
describe('a table whose marks send the caret on from each place beside it', () => {
  it('leaves the page alive with the caret put at its end, and the next key lands in the note and on disk', async () => {
    const table = '| a |\n|---|\n| b |'
    const text = `top\n\n${table}\n\nwords\n\nend`
    const { editor, folder, plugin } = await started(text, { marks: read })
    const marks = await plugin('marks')
    const [from, to] = [5, 5 + table.length]
    expect(await marks.marks([{ kind: 'table', from, to }, hide(from, to), hide(to, to + 4)])).toBe(null)
    await settle(editor)
    for (const at of [to, to + 4]) {
      await caretAt(editor, at)
      const { head } = await state(editor)
      expect([to, to + 4]).toContain(head)
    }
    await caretAt(editor, text.length)
    await editor.keyboard.type('!')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === `${text}!`)
  })
})

// EP-19.59: CodeMirror takes an undrawn line for a full one, so past a few hundred lines hidden one by one it gave up drawing
// and the text after them never came on screen. With 5,000 a drag over that place threw
describe('text after many lines hidden one by one', () => {
  it.each([1000, 5000])('is on screen right under them with %i, with no other update of the note, and a drag down to it selects to it', async count => {
    const top = 'first line\nsecond line\n'
    const text = `${top}${'secret\n'.repeat(count)}the tail`
    const { editor, plugin } = await started(text, { marks: read })
    const thrown: string[] = []
    editor.on('pageerror', error => void thrown.push(error.message))
    const marks = await plugin('marks')
    await caretAt(editor, 0)
    expect(await marks.marks(Array.from({ length: count }, (_, i) => hide(top.length + i * 7, top.length + i * 7 + 6)))).toBe(null)
    const line = (text: string) => editor.locator('.editor:not([hidden]) .cm-line').getByText(text, { exact: true })
    const tail = (await line('the tail').boundingBox())!
    const second = (await line('second line').boundingBox())!
    // A hidden line takes no height
    expect(tail.y - second.y).toBeLessThan(second.height * 2)
    await editor.mouse.move(second.x + 2, second.y + second.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(second.x + 40, tail.y + tail.height * 8, { steps: 6 })
    await editor.mouse.up()
    await settle(editor)
    expect((await state(editor)).head).toBe(text.length)
    expect(thrown).toEqual([])
  })

  // Such a key's command measures, which may draw, and then moves the caret from the state it read before
  it('takes each key that moves the caret while the lines are still being drawn', async () => {
    const top = 'first line\nsecond\n'
    const { editor, plugin } = await started(`${top}${'secret\n'.repeat(5000)}the tail`, { marks: read })
    const thrown: string[] = []
    editor.on('pageerror', error => void thrown.push(error.message))
    const marks = await plugin('marks')
    await caretAt(editor, 3)
    expect(await marks.marks(Array.from({ length: 5000 }, (_, i) => hide(top.length + i * 7, top.length + i * 7 + 6)))).toBe(null)
    const heads: number[] = []
    for (const key of ['End', 'ArrowDown', 'Home', 'ArrowUp']) {
      await editor.keyboard.press(key)
      heads.push((await state(editor)).head)
    }
    expect(heads).toEqual([10, 17, 11, 0])
    expect(thrown).toEqual([])
  })

  // Its command reads the caret's place and then the line's edge there. Lines drawn between the two moved another one there
  it.each([['Home', 0], ['End', 8]])('takes %s on the line under them to its own edge', async (key, column) => {
    const top = 'first line\nsecond\n'
    const above = `${top}${'secret\n'.repeat(5000)}`
    const { editor, plugin } = await started(`${above}the tail\nlast line`, { marks: read })
    const marks = await plugin('marks')
    await caretAt(editor, above.length + 4)
    await editor.locator('.editor:not([hidden]) .cm-scroller').evaluate(scroller => {
      scroller.scrollTop = scroller.scrollHeight
    })
    await settle(editor)
    expect(await marks.marks(Array.from({ length: 5000 }, (_, i) => hide(top.length + i * 7, top.length + i * 7 + 6)))).toBe(null)
    await editor.keyboard.press(key)
    expect((await state(editor)).head).toBe(above.length + column)
  })

  // The place is read from the lines drawn, and those still to come move other text under the mouse
  it('takes a click made while the lines above are still being drawn to the text there once they are', async () => {
    const top = 'first line\nsecond\n'
    const { editor, plugin } = await started(`${top}${'secret\n'.repeat(5000)}the tail\nlast line`, { marks: read })
    const marks = await plugin('marks')
    const second = (await editor.locator('.editor:not([hidden]) .cm-line').nth(1).boundingBox())!
    await caretAt(editor, top.length + 5000 * 7 + 4)
    await editor.locator('.editor:not([hidden]) .cm-scroller').evaluate(scroller => {
      scroller.scrollTop = scroller.scrollHeight
    })
    await settle(editor)
    expect(await marks.marks(Array.from({ length: 5000 }, (_, i) => hide(top.length + i * 7, top.length + i * 7 + 6)))).toBe(null)
    await editor.mouse.click(second.x + 1, second.y + second.height / 2)
    expect((await state(editor)).head).toBe('first line\n'.length)
  })
})
