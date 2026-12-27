import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginShaped } from '../hidden-view.ts'
import { cleanup, until } from './helpers.ts'
import { caretAt, commit, compose, doc, read, settle, started, state } from './marking.ts'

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

describe('a line hidden whole', () => {
  it('takes no place on screen, a setext underline under its heading', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    const height = await editor.locator('.editor:not([hidden]) .cm-line').nth(1).evaluate(line => line.getBoundingClientRect().height)
    expect(height).toBe(0)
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

// EP-19.73: hidden lines with an empty line between them show as its one row. A click there or an arrow took the caret to the
// far end of the hidden text and the letter went into it
describe('the empty line between two hidden blocks', () => {
  const FRONT = '---\nt: x\n---\n'
  const DEFINITIONS = '\n[^1]: a\n[^2]: b'
  it.each([['at the start of the note', ''], ['below a line of text', 'top\n']])('takes the letter after a click left or right on its row and after an arrow, %s', async (_where, above) => {
    const text = `${above}${FRONT}${DEFINITIONS}`
    const row = above.length + FRONT.length
    for (const way of ['left', 'right', 'ArrowDown', 'ArrowRight']) {
      const { editor, folder, plugin } = await started(text, { marks: read })
      expect(await (await plugin('marks')).marks([hide(above.length, row), { ...hide(row, text.length), group: 'definitions', edge: 'close' }])).toBe(null)
      await caretAt(editor, 0)
      if (way.startsWith('Arrow')) {
        // From the end of the line above, or in place where there is none
        await caretAt(editor, Math.max(above.length - 1, 0))
        await editor.keyboard.press(way)
      } else {
        // The row drawn below the text above, the only one with none
        const line = (await editor.locator('.editor:not([hidden]) .cm-line').last().boundingBox())!
        expect(line.height).toBeGreaterThan(0)
        await editor.mouse.click(way === 'left' ? line.x + 1 : line.x + line.width - 5, line.y + line.height / 2)
      }
      await settle(editor)
      expect((await state(editor)).head, way).toBe(row)
      await editor.keyboard.type('Z')
      await settle(editor)
      const typed = `${text.slice(0, row)}Z${text.slice(row)}`
      expect(await doc(editor), way).toBe(typed)
      await editor.keyboard.press('ControlOrMeta+s')
      await until(async () => await onDisk(folder) === typed, 'the note on disk')
      await cleanup()
    }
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

  // EP-19.25: the selection of the first press held the hidden line, which went with nothing of it on screen
  it('delete a selection made across it with Shift and an arrow, and nothing while it only reaches the line break before it', async () => {
    const editor = await drawn(SETEXT, UNDERLINE.from, UNDERLINE.to)
    expect((await pressed(editor, 5, ['Shift+ArrowRight', 'Delete'])).doc).toBe(SETEXT)
    expect((await pressed(editor, 5, ['Shift+ArrowRight', 'Shift+ArrowRight', 'Delete'])).doc).toBe('Titlebody')
  })
})

// The Edit menu's Delete as its role runs it, which presses no key
const menuDelete = (app: ElectronApplication) => app.evaluate(({ webContents }) => {
  webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!.delete()
})
// Its Select All as a pick of the item runs it
const menuSelectAll = (app: ElectronApplication) => app.evaluate(({ BrowserWindow, Menu }) => {
  const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!
  Menu.getApplicationMenu()!.items.find(item => item.label === 'Edit')!.submenu!.items.find(item => item.label === 'Select All')!.click(undefined, window, window.webContents)
})

// EP-19.25: a selection beside a hidden block held it, so a letter over one character took the block too
describe('a selection beside a hidden block', () => {
  const text = 'one two\n\n[^1]: a\n[^2]: b'
  const rest = text.slice(7)
  const beside = async () => {
    const { app, editor, folder, plugin } = await started(text, { marks: read })
    const marks = await plugin('marks')
    expect(await marks.marks([{ ...hide(7, text.length), group: 'definitions', edge: 'close' }])).toBe(null)
    await settle(editor)
    return { app, editor, folder }
  }

  it.each([['Shift+ArrowRight', 3, 'one x'], ['Shift+End', 1, 'one x']])('loses only what is seen to a letter after %s, on disk too', async (key, times, line) => {
    const { editor, folder } = await beside()
    await caretAt(editor, 4)
    for (let i = 0; i < times; i++) await editor.keyboard.press(key)
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: text, anchor: 4, head: 7 })
    await editor.keyboard.type('x')
    await settle(editor)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === line + rest, 'the note on disk')
  })

  it.each(['Shift+End', 'ControlOrMeta+Shift+End', 'a triple click'])('holds only what is seen from the start of the note by %s, and a letter leaves the block', async way => {
    const { editor } = await beside()
    await caretAt(editor, 0)
    if (way === 'a triple click') await editor.locator('.editor:not([hidden]) .cm-line').first().click({ clickCount: 3, position: { x: 5, y: 5 } })
    else await editor.keyboard.press(way)
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: text, anchor: 0, head: 7 })
    await editor.keyboard.type('xy')
    await settle(editor)
    expect(await doc(editor)).toBe(`xy${rest}`)
  })

  // The menu bar is macOS's alone
  it.each(['its key', ...process.platform === 'darwin' ? ['the menu'] : []])('goes with it by Select all from %s', async from => {
    for (const removes of ['x', 'the menu']) {
      const { app, editor } = await beside()
      await caretAt(editor, 3)
      if (from === 'the menu') await menuSelectAll(app)
      else await editor.keyboard.press('ControlOrMeta+a')
      // The pick goes by way of main
      await until(async () => (await state(editor)).head === text.length, 'the whole note selected')
      expect(await state(editor)).toEqual({ doc: text, anchor: 0, head: text.length })
      if (removes === 'the menu') await menuDelete(app)
      else await editor.keyboard.type(removes)
      await settle(editor)
      expect(await doc(editor)).toBe(removes === 'x' ? 'x' : '')
      await cleanup()
    }
  })

  // EP-19.67: only the part drawn was selected, from the note's start to the end of the window
  it.skipIf(process.platform !== 'darwin')('goes with a long note by Select all from the menu, wherever the caret is and the note is scrolled to', async () => {
    const long = `${Array.from({ length: 1500 }, (_, i) => `## Title ${i}`).join('\n')}\nend`
    const { app, editor, folder, plugin } = await started(long, { marks: read })
    expect(await (await plugin('marks')).marks(pluginShaped(long.slice(0, 2000)))).toBe(null)
    for (const caret of [0, long.length / 2, long.length]) {
      for (const scrolled of [0, 0.5]) {
        await caretAt(editor, Math.round(caret))
        await editor.locator('.editor:not([hidden]) .cm-scroller').evaluate((scroller, scrolled) => { scroller.scrollTop = scrolled * scroller.scrollHeight }, scrolled)
        await settle(editor)
        await menuSelectAll(app)
        await until(async () => (await state(editor)).anchor !== Math.round(caret) || (await state(editor)).head !== Math.round(caret), 'a selection')
        await settle(editor)
        expect(await state(editor), `caret ${caret}, scrolled ${scrolled}`).toEqual({ doc: long, anchor: 0, head: long.length })
      }
    }
    await editor.keyboard.type('x')
    await settle(editor)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === 'x', 'the note on disk')
  })

  it('made with the mouse, past the end of the text, loses only what is seen', async () => {
    const { editor } = await beside()
    const line = (await editor.locator('.editor:not([hidden]) .cm-line').first().boundingBox())!
    await editor.mouse.move(line.x + line.width - 5, line.y + line.height * 4)
    await editor.mouse.down()
    const start = await editor.evaluate(() => {
      const { view } = (document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: { coordsAtPos(pos: number): { left: number, top: number } } } } }).cmTile.root
      return view.coordsAtPos(4)
    })
    await editor.mouse.move(start.left + 1, start.top + 5, { steps: 5 })
    await editor.mouse.up()
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: text, anchor: 7, head: 4 })
    await editor.keyboard.press('Delete')
    await settle(editor)
    expect(await doc(editor)).toBe(`one ${rest}`)
  })

  it.each([['above the block', rest], ['at the end of the note', '']])('takes a rule %s with it, which is drawn', async (_where, below) => {
    const ruled = `ab\n\n---${below}`
    const { editor, plugin } = await started(ruled, { marks: read })
    const marks = pluginShaped('ab\n\n---')
    if (below !== '') marks.push({ ...hide(7, ruled.length), group: 'definitions', edge: 'close' })
    expect(await (await plugin('marks')).marks(marks)).toBe(null)
    await caretAt(editor, 0)
    await editor.keyboard.press('ControlOrMeta+Shift+End')
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: ruled, anchor: 0, head: 7 })
    await editor.keyboard.press('Delete')
    await settle(editor)
    expect(await doc(editor)).toBe(below)
  })

  it.each([['the line break alone', 0], ['the break and the text before it', 2]])('keeps a fence on its own line, from %s, by a letter, a composition and the menu', async (_what, before) => {
    const code = '```js\ncode\n```\nafter'
    const end = code.indexOf('\n```\nafter')
    for (const [act, put] of [['type', 'ni'], ['compose', 'ni'], ['menu', '']] as const) {
      const { app, editor, plugin } = await started(code, { marks: read })
      expect(await (await plugin('marks')).marks(pluginShaped(code))).toBe(null)
      await caretAt(editor, end - before)
      for (let i = 0; i <= before; i++) await editor.keyboard.press('Shift+ArrowRight')
      await settle(editor)
      expect(await state(editor)).toEqual({ doc: code, anchor: end - before, head: end + 1 })
      if (act === 'compose') {
        await compose(app, 'n')
        await compose(app, 'ni')
        await commit(app, 'ni')
      } else if (act === 'menu') await menuDelete(app)
      else await editor.keyboard.type('ni')
      await settle(editor)
      expect(await doc(editor), act).toBe(`${code.slice(0, end - before)}${put}\n\`\`\`\nafter`)
      await cleanup()
    }
  })
})

// EP-19.71: Shift and an arrow down or up a line ends past the hidden line there, which went with the line selected
describe('a line selected with Shift and an arrow past a hidden line', () => {
  const code = 'text\n```js\ncode\n```\nends'
  const at = (seen: string) => code.indexOf(seen)
  it.each([
    ['the line above a code block', at('text'), 'Shift+ArrowDown', at('code'), (put: string) => `${put}\`\`\`js\ncode\n\`\`\`\nends`, '```js\nZcode\n```\nends'],
    ['the last code line', at('code'), 'Shift+ArrowDown', at('ends'), (put: string) => `text\n\`\`\`js\n${put}\`\`\`\nends`, 'text\n```js\n```\nZends'],
    ['the first code line, upwards', at('code') + 4, 'Shift+ArrowUp', 4, (put: string) => `text\n\`\`\`js\n${put}\`\`\`\nends`, 'textZ\n```js\n```\nends'],
  ] as const)('goes with one line break and leaves the hidden line: %s', async (_what, from, key, head, left, then) => {
    for (const act of ['Delete', 'the menu', 'type', 'compose']) {
      const { app, editor, folder, plugin } = await started(code, { marks: read })
      const marks = await plugin('marks')
      expect(await marks.marks(pluginShaped(code))).toBe(null)
      await caretAt(editor, from)
      await editor.keyboard.press(key)
      await settle(editor)
      expect(await state(editor)).toEqual({ doc: code, anchor: from, head })
      if (act === 'compose') {
        await compose(app, 'n')
        await compose(app, 'ni')
        await commit(app, 'ni')
      } else if (act === 'the menu') await menuDelete(app)
      else if (act === 'type') await editor.keyboard.type('ni')
      else await editor.keyboard.press(act)
      await settle(editor)
      const typed = act === 'type' || act === 'compose'
      expect(await doc(editor), act).toBe(left(typed ? 'ni\n' : ''))
      if (!typed) {
        expect(await marks.marks(pluginShaped(await doc(editor)))).toBe(null)
        await settle(editor)
        await editor.keyboard.type('Z')
        await settle(editor)
        expect(await doc(editor), act).toBe(then)
      }
      await editor.keyboard.press('ControlOrMeta+s')
      const now = await doc(editor)
      await until(async () => await onDisk(folder) === now, 'the note on disk')
      await cleanup()
    }
  })
})

// EP-19.75: the hidden line in the middle went with the text dragged, so half of the block's fences stayed behind
describe('text dragged with the mouse over a hidden line of a block selected in part', () => {
  const code = 'text\n```js\ncode\n```\nends'
  const left = 'te\n```js\nde\n```\nends'
  const placeOf = (editor: Page, pos: number) => editor.evaluate(pos => {
    const { view } = (document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: { coordsAtPos(pos: number): { left: number, top: number, bottom: number } } } } }).cmTile.root
    const { left, top, bottom } = view.coordsAtPos(pos)
    return { x: left + 1, y: (top + bottom) / 2 }
  }, pos)
  // The drag begun on the selected text, with the button still down
  async function begun() {
    const { editor, folder, plugin } = await started(code, { marks: read })
    const marks = await plugin('marks')
    expect(await marks.marks(pluginShaped(code))).toBe(null)
    await caretAt(editor, 2, 13)
    const { x, y } = await placeOf(editor, 3)
    await editor.mouse.move(x, y)
    await editor.mouse.down()
    // The Mac takes a press on selected text for a drag only once it was held
    await editor.waitForTimeout(400)
    const drags = editor.evaluate(() => new Promise<string>(resolve => {
      document.addEventListener('dragstart', event => resolve(event.dataTransfer!.getData('text/plain')), { once: true })
    }))
    await editor.mouse.move(x + 12, y + 4, { steps: 4 })
    expect(await drags).toBe('xt\nco')
    return { editor, folder }
  }
  const letGo = async (editor: Page, pos: number) => {
    const { x, y } = await placeOf(editor, pos)
    await editor.mouse.move(x, y, { steps: 6 })
    await editor.mouse.up()
    await settle(editor)
  }

  it('leaves that line within a note, with what was moved selected, in one step of undo and on disk', async () => {
    const { editor, folder } = await begun()
    await letGo(editor, code.length)
    expect(await state(editor)).toEqual({ doc: `${left}xt\nco`, anchor: left.length, head: left.length + 5 })
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => await onDisk(folder) === `${left}xt\nco`, 'the note on disk')
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    expect(await doc(editor)).toBe(code)
  })

  // The drawer shows one note at a time, so no drag goes from one note to another
  it('leaves the note as it was when let go outside it, and a Delete after it leaves that line too', async () => {
    const { editor } = await begun()
    const title = (await editor.locator('#title').boundingBox())!
    const ended = editor.evaluate(() => new Promise<void>(resolve => {
      document.addEventListener('dragend', () => resolve(), { once: true })
    }))
    await editor.mouse.move(title.x + title.width / 2, title.y + title.height / 2, { steps: 6 })
    await editor.mouse.up()
    await ended
    expect(await state(editor)).toEqual({ doc: code, anchor: 2, head: 13 })
    await editor.keyboard.press('Delete')
    await settle(editor)
    expect(await doc(editor)).toBe(left)
  })
})

describe('a letter over a line break beside text hidden within its line', () => {
  it("keeps a heading's marker", async () => {
    const text = 'abc\n## Title'
    const { editor, plugin } = await started(text, { marks: read })
    expect(await (await plugin('marks')).marks(pluginShaped(text))).toBe(null)
    await caretAt(editor, 3)
    await editor.keyboard.press('Shift+ArrowRight')
    await editor.keyboard.type('xy')
    await settle(editor)
    expect(await doc(editor)).toBe('abcxy## Title')
  })
})

describe('a letter over an element within one line', () => {
  it.each([['a **bold** b', 'bold'], ['## Title', 'Title'], ['a [text](http://u.v) b', 'text']])('leaves its hidden markers around what is typed: %s', async (text, seen) => {
    const { editor, plugin } = await started(text, { marks: read })
    expect(await (await plugin('marks')).marks(pluginShaped(text))).toBe(null)
    const from = text.indexOf(seen)
    await caretAt(editor, from, from + seen.length)
    await editor.keyboard.type('xy')
    await settle(editor)
    expect(await doc(editor)).toBe(text.replace(seen, 'xy'))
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

// EP-19.77: the first character of a quote's or a heading's line is its hidden marker, drawn nowhere. CodeMirror took such a
// line for blank space, so ArrowUp went past every one of them at once, and ArrowDown past one whose end is hidden
describe('a move up or down beside lines whose first or last character is hidden', () => {
  const lines = ['above it', '', '> one here', '> two here', '> > three in', '', '# Title of it', '**bold one**', '**bold two**', '- item one', 'below it']
  const TEXT = lines.join('\n')
  const opened = async (text: string) => {
    const { editor, plugin } = await started(text, { marks: read })
    expect(await (await plugin('marks')).marks(pluginShaped(text))).toBe(null)
    return editor
  }
  const lineOf = (at: number) => TEXT.slice(0, at).split('\n').length - 1
  const macs: [string, string][] = process.platform === 'darwin' ? [['Control+n', 'Control+p']] : []
  const moves: [string, string][] = [['ArrowDown', 'ArrowUp'], ['Shift+ArrowDown', 'Shift+ArrowUp'], ...macs]

  it.each(moves)('goes one line at a press of %s and of %s', async (down, up) => {
    const editor = await opened(TEXT)
    const heads = async (from: number, key: string) => {
      await caretAt(editor, from)
      const out = [(await state(editor)).head]
      for (let i = 1; i < lines.length; i++) {
        await editor.keyboard.press(key)
        await settle(editor)
        out.push((await state(editor)).head)
      }
      return out
    }
    const all = lines.map((_line, i) => i)
    expect((await heads(4, down)).map(lineOf)).toEqual(all)
    expect((await heads(TEXT.length - 4, up)).map(lineOf)).toEqual([...all].reverse())
  })

  // With Shift each press may trim the selection made (EP-19.97), and the first one starts from a caret. A bullet in a quote has
  // hidden text before it, and a selection may start on either side of it
  it.each(['', 'Shift+'])('keeps the column on the way there and back: %sthe arrows', async shift => {
    const text = `${TEXT}\n> - aa one\n> - bb two\nlast line`
    const count = text.split('\n').length
    const editor = await opened(text)
    for (const [from, there, back] of [[4, 'ArrowDown', 'ArrowUp'], [0, 'ArrowDown', 'ArrowUp'], [text.length - 4, 'ArrowUp', 'ArrowDown'], [text.length - 7, 'ArrowUp', 'ArrowDown']] as const) {
      await caretAt(editor, from)
      const heads = [from]
      for (let i = 1; i < count; i++) {
        await editor.keyboard.press(shift + there)
        await settle(editor)
        heads.push((await state(editor)).head)
      }
      for (const head of heads.slice(0, -1).reverse()) {
        await editor.keyboard.press(shift + back)
        await settle(editor)
        expect((await state(editor)).head, `${back} from ${from}`).toBe(head)
      }
    }
  })

  it('goes one row up in a quoted line that wraps, and a page up stays in a quote longer than a page', async () => {
    const long = `above\n\n> ${'word '.repeat(120)}end`
    const editor = await opened(long)
    await caretAt(editor, long.length)
    await editor.keyboard.press('ArrowUp')
    await settle(editor)
    const { head } = await state(editor)
    expect(head).toBeGreaterThan(long.indexOf('word') + 5)
    expect(head).toBeLessThan(long.length - 5)
    await cleanup()
    const quote = `above\n\n${'> quoted\n'.repeat(200)}`
    const tall = await opened(quote)
    await caretAt(tall, quote.length - 3)
    await tall.keyboard.press('PageUp')
    await settle(tall)
    const paged = (await state(tall)).head
    expect(paged).toBeLessThan(quote.length - 30)
    expect(paged).toBeGreaterThan(quote.indexOf('>'))
  })

  it('stops at a quoted line between the caret and a drawn table', async () => {
    const table = '| a | b |\n| - | - |\n| 1 | 2 |'
    const text = `top\n\n${table}\n\n> quoted\nbelow`
    const { editor, plugin } = await started(text, { marks: read })
    const from = text.indexOf(table)
    expect(await (await plugin('marks')).marks([...pluginShaped(text), { kind: 'table', from, to: from + table.length }])).toBe(null)
    await caretAt(editor, text.length - 2)
    await editor.locator('.editor:not([hidden]) .cm-hetu-table').waitFor()
    const heads: number[] = []
    for (let i = 0; i < 3; i++) {
      await editor.keyboard.press('ArrowUp')
      await settle(editor)
      heads.push((await state(editor)).head)
    }
    const quoted = text.indexOf('quoted')
    expect(heads[0]).toBeGreaterThanOrEqual(quoted)
    expect(heads[1]).toBe(from + table.length + 1)
    expect(text.slice(0, heads[2]).split('\n')).toHaveLength(5)
  })

  it('ends at the note\'s edge where a drawn table is all there is that way', async () => {
    const table = '| a | b |\n| - | - |\n| 1 | 2 |'
    for (const [text, at, keys] of [[`top\n\n${table}`, 1, ['ArrowDown', 'Shift+ArrowDown', 'PageDown']], [`${table}\n\nend`, table.length + 3, ['ArrowUp', 'Shift+ArrowUp', 'PageUp']]] as const) {
      const { editor, plugin } = await started(text, { marks: read })
      const from = text.indexOf(table)
      expect(await (await plugin('marks')).marks([{ kind: 'table', from, to: from + table.length }])).toBe(null)
      await caretAt(editor, at)
      await editor.locator('.editor:not([hidden]) .cm-hetu-table').waitFor()
      for (const key of keys) {
        await caretAt(editor, at)
        for (let i = 0; i < 4; i++) await editor.keyboard.press(key)
        await settle(editor)
        const { head } = await state(editor)
        expect(head >= from && head <= from + table.length, `${key} to ${head}`).toBe(true)
      }
      await cleanup()
    }
  })

  // As high as a picture and standing on the line of text as one does. A widget of a plugin's is text, so the page sets that
  it('leaves a line with something much higher than its text on it at one press', async () => {
    const text = 'above it\nab P cd\nbelow it'
    const { editor, plugin } = await started(text, { marks: read })
    expect(await (await plugin('marks')).marks([{ kind: 'widget', from: 12, to: 13, text: 'P' }])).toBe(null)
    const high = editor.locator('.editor:not([hidden]) .cm-hetu-widget')
    await high.evaluate(widget => {
      Object.assign((widget as HTMLElement).style, { display: 'inline-block', width: '40px', height: '120px', overflow: 'hidden' })
    })
    await settle(editor)
    const line = async () => text.slice(0, (await state(editor)).head).split('\n').length - 1
    for (const at of [9, 11, 12, 13, 14, 16]) {
      for (const [key, to] of [['ArrowUp', 0], ['ArrowDown', 2]] as const) {
        await caretAt(editor, at)
        await editor.keyboard.press(key)
        await settle(editor)
        expect(await line(), `${key} from ${at}`).toBe(to)
      }
    }
    for (const [at, key] of [[4, 'ArrowDown'], [text.length - 2, 'ArrowUp']] as const) {
      await caretAt(editor, at)
      await editor.keyboard.press(key)
      await settle(editor)
      expect(await line(), `${key} from ${at}`).toBe(1)
    }
    expect(await high.evaluate(widget => widget.getBoundingClientRect().height)).toBe(120)
  })
})

// CodeMirror answers with the row's left or right edge, which in Hebrew is not where the row starts or ends. The unit tests'
// page has no rows (EP-19.104)
describe.skipIf(process.platform !== 'darwin')('a delete to the end of a row in text from right to left that wraps', () => {
  const TEXT = 'שלום עולם זה טקסט ארוך 2026 מאוד '.repeat(12).trimEnd()

  it.each([['Meta+Backspace', false], ['Meta+Delete', true]] as const)('takes the rest of the row with %s and no more', async (key, forward) => {
    const { editor } = await started(TEXT, {})
    // The middle of each character as the page draws it
    const rows = await editor.locator('.editor:not([hidden]) .cm-line').evaluate(line => {
      const text = line.firstChild!
      return Array.from({ length: text.textContent!.length }, (_, i) => {
        const range = document.createRange()
        range.setStart(text, i)
        range.setEnd(text, i + 1)
        const { top, bottom } = range.getBoundingClientRect()
        return Math.round((top + bottom) / 2)
      })
    })
    const starts = rows.flatMap((row, i) => (i === 0 || row > rows[i - 1]! + 8 ? [i] : []))
    expect(starts.length).toBeGreaterThan(2)
    const [, from, to] = starts as [number, number, number]
    const caret = Math.floor((from + to) / 2)
    await caretAt(editor, caret)
    await editor.keyboard.press(key)
    await settle(editor)
    expect(await doc(editor)).toBe(forward ? TEXT.slice(0, caret) + TEXT.slice(to) : TEXT.slice(0, from) + TEXT.slice(caret))
  })
})

// EP-19.45: it went before the marker, so the heading was gone. Only a real page picks the text a click and a letter go to
describe('the start of the text after a hidden marker in a list item', () => {
  const opened = async (text: string) => {
    const { app, editor, plugin } = await started(text, { marks: read })
    expect(await (await plugin('marks')).marks(pluginShaped(text))).toBe(null)
    await settle(editor)
    return { app, editor, line: (words: string) => editor.locator('.editor:not([hidden]) .cm-line', { hasText: words }) }
  }

  it.each([['a heading', '- ## ', 'Title'], ['a quote on a later line', '- a\n  > ', 'said']])('takes a letter and a composed word after a click there, in %s', async (_what, before, words) => {
    const { app, editor, line } = await opened(`${before}${words}\n\nend`)
    const start = await line(words).evaluate((line, words) => {
      const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
      while (texts.nextNode()) if (texts.currentNode.textContent === words) break
      const range = document.createRange()
      range.selectNodeContents(texts.currentNode)
      const { left, top, height } = range.getBoundingClientRect()
      return { x: left + 1, y: top + height / 2 }
    }, words)
    await editor.mouse.click(start.x, start.y)
    await settle(editor)
    await editor.keyboard.type('x')
    await compose(app, 'ni')
    await commit(app, '你')
    await settle(editor)
    expect(await doc(editor)).toBe(`${before}x你${words}\n\nend`)
  })

  it("lets Home, and the Mac's Cmd+Left, go on to the start of the row, on a line no taller for it", async () => {
    const { editor, line } = await opened('- a\n\n  ## Title\n\n## Plain')
    const height = async (words: string) => (await line(words).boundingBox())!.height
    expect(await height('Title')).toBe(await height('Plain'))
    for (const key of ['Home', ...process.platform === 'darwin' ? ['Meta+ArrowLeft'] : []]) {
      await caretAt(editor, 10)
      await editor.keyboard.press(key)
      await settle(editor)
      expect((await state(editor)).head, key).toBe(5)
    }
  })
})
