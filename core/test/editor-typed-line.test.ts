// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { editorOn } from './hidden-view.ts'

// The line the human types on is never hidden whole until the caret leaves it (EP-19.18), on a real view with the plugin
// marking the text after each key

const { note } = await editorOn('mac')

describe('a line typed that its plugin hides whole', () => {
  it.each(['```', '```js', '~~~', '***', '## ', '> '])('keeps every key of %s in order in the middle of a note, and what follows', async line => {
    const it = await note('before\n\nend')
    await it.put(7)
    await it.keys(line)
    expect([it.text(), it.head()]).toEqual([`before\n${line}\nend`, 7 + line.length])
    await it.keys('zz')
    expect(it.text()).toBe(`before\n${line}zz\nend`)
  })

  it.each([['in the middle of a note', '\nend'], ['at its end', '']])('keeps a code block typed key by key %s, both fences and the line after', async (_where, end) => {
    const it = await note(`before\n${end}`)
    await it.put(7)
    await it.keys('```js\ncode\n```\nafter')
    expect(it.text()).toBe(`before\n\`\`\`js\ncode\n\`\`\`\nafter${end}`)
    expect(it.hidden()).toEqual(['```js', '```'])
  })

  it('shows its marker until the caret leaves, and hides it then', async () => {
    const it = await note('before\n\nend')
    await it.put(7)
    await it.keys('```')
    expect(it.hidden()).toEqual([])
    await it.press({ key: 'ArrowLeft' })
    expect([it.hidden(), it.head()]).toEqual([[], 9])
    await it.put(2)
    expect(it.hidden()).toEqual(['```'])
    await it.put(9, 'select.pointer')
    expect([it.hidden(), it.head()]).toEqual([['```'], 6])
  })

  it.each([['## x', '## '], ['> x', '> ']])('keeps the caret on %s emptied while its plugin stops and starts again', async (line, left) => {
    const it = await note(`abc\n${line}\nend`)
    await it.put(4 + line.length)
    await it.press({ key: 'Backspace' })
    await it.answer()
    await it.stop()
    await it.answer()
    expect([it.text(), it.head()]).toEqual([`abc\n${left}\nend`, 4 + left.length])
    await it.keys('y')
    expect(it.text()).toBe(`abc\n${left}y\nend`)
  })
})

// A note with the caret on the line *** typed in its middle, which the plugin answered and which stays shown
const typed = async () => {
  const it = await note('before\n\nend')
  await it.put(7)
  await it.keys('***')
  return it
}
const whole = (from: number, to: number) => ({ kind: 'hide' as const, from, to })

describe('the line typed on beside marks on it that draw nothing', () => {
  it.each([
    ['a table mark that is no table', { kind: 'table', from: 7, to: 10 }],
    ['a task mark that is no task', { kind: 'task', from: 7, to: 10 }],
    ['a widget reaching past the note', { kind: 'widget', from: 7, to: 99, text: 'w' }],
    ['a widget inside what another plugin hides', { kind: 'widget', from: 8, to: 8, text: 'w' }],
  ] as const)('stays shown beside %s', async (_what, mark) => {
    const it = await typed()
    await it.answer([mark], 'another')
    expect(it.hidden()).toEqual([])
  })

  it('stays shown beside a widget its own plugin buries in it', async () => {
    const it = await typed()
    await it.answer([whole(7, 10), { kind: 'widget', from: 8, to: 8, text: 'w' }])
    expect(it.hidden()).toEqual([])
  })

  it('is left to a widget that draws on it', async () => {
    const it = await typed()
    await it.answer([{ kind: 'widget', from: 10, to: 10, text: 'w' }], 'another')
    expect(it.hidden()).toEqual(['***'])
  })
})

describe('what starts the line typed on', () => {
  it('is a restored draft, and no change from outside', async () => {
    for (const [remote, who, hidden, head] of [[false, 'human', [], 4], [true, 'outside', ['***'], 3]] as const) {
      const it = await note('abc\n\nend')
      await it.put(4)
      await it.replace('abc\n***\nend', remote)
      await it.answer()
      expect([it.by, it.hidden(), it.head()]).toEqual([[who], hidden, head])
    }
  })

  it('is the comment key', async () => {
    const it = await note('abc\n\nend')
    await it.put(4)
    await it.press({ key: '/', metaKey: true })
    expect(it.text()).toBe('abc\n<!--  -->\nend')
    await it.answer([whole(4, 13)])
    expect([it.by, it.hidden()]).toEqual([['human'], []])
  })

  it.each(['input.paste', 'input.drop', 'move.drop', 'input.type.compose'])('is %s', async event => {
    const it = await note('abc\n\nend')
    await it.put(4)
    await it.change({ from: 4, insert: '***' }, event)
    await it.answer()
    expect([it.by, it.hidden()]).toEqual([['human'], []])
  })

  it('is an undo that brings the line back under the caret, and the redo of its typing', async () => {
    const it = await typed()
    // Moves between them, so the history undoes the cut alone
    await it.press({ key: 'ArrowLeft' })
    await it.press({ key: 'ArrowRight' })
    await it.cut({ from: 7, to: 10 })
    await it.put(0)
    await it.press({ key: 'z', metaKey: true })
    await it.answer()
    expect([it.text(), it.head(), it.hidden()]).toEqual(['before\n***\nend', 10, []])
    await it.press({ key: 'z', metaKey: true })
    await it.put(0)
    await it.press({ key: 'Z', keyCode: 90, metaKey: true, shiftKey: true })
    await it.answer()
    expect([it.text(), it.hidden()]).toEqual(['before\n***\nend', []])
  })
})

describe('a plugin and the line typed on', () => {
  it.each([
    ['puts text at its start', { from: 7, insert: 'xx' }, undefined, [whole(7, 12)]],
    ['takes its first character', { from: 7, to: 8 }, undefined, [whole(7, 9)]],
    ['places the caret on another line', { from: 0, insert: 'x' }, 2, [whole(8, 11)]],
  ] as const)('ends it where it %s', async (_what, change, caret, marks) => {
    const it = await typed()
    await it.edit(change, caret)
    await it.answer([...marks])
    expect(it.hidden()).toHaveLength(1)
  })

  it('goes on through its edits elsewhere on and off the line, and its marks cleared and sent again', async () => {
    const it = await typed()
    await it.edit({ from: 10, insert: '*' })
    await it.edit({ from: 0, insert: 'x' })
    await it.stop()
    await it.answer([whole(8, 12)])
    expect([it.text(), it.hidden()]).toEqual(['xbefore\n****\nend', []])
  })
})

describe('a selection and a line hidden whole', () => {
  it.each([
    ['ArrowRight', { key: 'ArrowRight' }],
    ['Option+Right', { key: 'ArrowRight', altKey: true }],
    ['Ctrl+F', { key: 'f', ctrlKey: true }],
  ])('collapsed downward by %s, goes past it', async (_what, key) => {
    const shown = await note('one Title\n===\nbody two')
    await shown.range(2, 10)
    await shown.press(key)
    expect(shown.head()).toBe(14)
  })

  it.each([
    ['down to a closing fence that ends the note', 'one above\n```js\ncode x\n```', 20, 'ArrowRight', 23],
    ['up to an opening fence that starts it', '```js\ncode x\n```\nbelow', 9, 'ArrowLeft', 5],
  ])('grown by a word %s, holds the line break there at every further press', async (_what, text, from, key, held) => {
    const it = await note(text)
    await it.put(from)
    const heads: number[] = []
    for (let press = 0; press < 5; press++) {
      await it.press({ key, altKey: true, shiftKey: true })
      heads.push(it.head())
    }
    expect(heads.slice(1)).toEqual([held, held, held, held])
  })
})

describe('a line the human did not type on', () => {
  it('is hidden with the caret on it, whatever marks or edits a plugin sends, and the caret rests above', async () => {
    const it = await note('abc\nplain\nend')
    await it.put(6)
    await it.answer([{ kind: 'hide', from: 4, to: 9 }])
    expect([it.hidden(), it.head()]).toEqual([['plain'], 3])
    const edited = await note('abc\nx\nend')
    await edited.put(5)
    await edited.edit({ from: 4, to: 5, insert: '***' })
    await edited.answer()
    expect([edited.hidden(), edited.head()]).toEqual([['***'], 3])
  })

  it('is shown with the caret kept on it where the human deleted the line above it', async () => {
    const it = await note('abc\nx\n***\nend')
    await it.put(4)
    await it.keys('y')
    await it.cut({ from: 4, to: 7 })
    await it.answer()
    expect([it.text(), it.hidden(), it.head()]).toEqual(['abc\n***\nend', [], 4])
  })

  it('takes no caret a plugin places on it, even after a closing marker, such as a setext underline', async () => {
    const it = await note('Title\n==\nbody')
    const underline = { from: 6, to: 8 }
    const close = [{ kind: 'hide', ...underline, group: 'h', edge: 'close' }] as const
    await it.answer([...close])
    await it.put(3)
    await it.edit({ ...underline, insert: '==' }, underline.to)
    await it.answer([...close])
    expect([it.text(), it.hidden(), it.head()]).toEqual(['Title\n==\nbody', ['=='], 5])
  })

  it('is hidden where a plugin puts it before the line typed on, which stays shown', async () => {
    const it = await note('abc\n\nend')
    await it.put(4)
    await it.keys('***')
    await it.edit({ from: 4, insert: '---\n' })
    await it.answer()
    expect([it.text(), it.hidden(), it.head()]).toEqual(['abc\n---\n***\nend', ['---'], 11])
  })
})

describe('a caret that travels to a line hidden whole', () => {
  it('rests past it the way a key took it, and above it from a click', async () => {
    const it = await note('above\n***\nbelow')
    for (const [from, to, event, rest] of [[2, 7, 'select', 10], [12, 7, 'select', 5], [2, 7, 'select.pointer', 5], [12, 7, 'select.pointer', 5], [2, 7, undefined, 5]] as const) {
      await it.put(from)
      await it.put(to, event)
      expect(it.head(), `${from} to ${to} by ${event}`).toBe(rest)
    }
  })

  it('rests on the side it came from where the note ends with it', async () => {
    const end = await note('above\n***')
    await end.put(5)
    await end.put(7, 'select')
    expect(end.head()).toBe(5)
    const start = await note('***\nbelow')
    await start.put(4)
    await start.put(1, 'select')
    expect(start.head()).toBe(4)
  })
})
