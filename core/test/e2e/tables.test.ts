import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import type { Mark } from '../../api/editor.ts'
import { noteParser } from '../../frontend/editor/markdown.ts'
import { cleanup, records, resize, tabOn, tick, until } from './helpers.ts'
import { caretAt, commit, compose, doc, edits, read, saved, settle, started as startedWith, state, type View } from './marking.ts'

// The table the drawer draws over a table's Markdown, clicked by the human through the page's own input

afterEach(cleanup)

const started = (text: string, grants: Record<string, Capability[]> = { tables: read }) => startedWith(text, grants)

const table = (from: number, to: number) => ({ kind: 'table' as const, from, to })
// A table mark for each table the parse finds
function tablesIn(text: string): Mark[] {
  const marks: Mark[] = []
  noteParser.parse(text).iterate({ enter: node => void (node.name === 'Table' && marks.push(table(node.from, node.to))) })
  return marks
}

const tables = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-hetu-table')
const cells = (editor: Page, nth = 0) => tables(editor).nth(nth).locator('th, td')
const drawn = async (editor: Page, count: number) => {
  await until(async () => (await tables(editor).count()) === count, `${count} tables`)
  await settle(editor)
}
const middle = async (element: Locator) => {
  const box = (await element.boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as const
}
const click = async (editor: Page, element: Locator) => {
  await editor.mouse.click(...await middle(element))
  await settle(editor)
}
const copied = async (editor: Page, key = 'c') => {
  await editor.evaluate(() => {
    document.addEventListener('copy', event => {
      Object.assign(window, { copied: event.clipboardData?.getData('text/plain') })
    })
    document.addEventListener('cut', event => {
      Object.assign(window, { copied: event.clipboardData?.getData('text/plain') })
    })
  })
  await editor.keyboard.press(`ControlOrMeta+${key}`)
  return editor.evaluate(() => (window as unknown as { copied: string }).copied)
}

const GRID = '| Name | Count |\n|---|--:|\n| *ann* | `1` |\n| [bob](b.md) | **2** |\n|  | 3 |'
const NOTE = `first line\n\n${GRID}\n\nlast line`
const from = NOTE.indexOf(GRID)
const to = from + GRID.length

describe('a drawn table', () => {
  it('is a table with header cells, its text as text with its alignment and styles', async () => {
    const text = `x\n\n${GRID}\n\n| <b>h</b> | <img src=x onerror=alert(1)> | a \\| b |\n|:-:|---|---|\n| <script>x</script> | &amp; [[w]] ~~s~~ | one |\n| short |\n| a | b | c | extra |\n\n> | q |\n> |---|\n> | r |\n\n- | l |\n  |---|\n  | m |\n\nend`
    const { editor, plugin } = await started(text)
    expect(await (await plugin('tables')).marks(tablesIn(text))).toBe(null)
    await drawn(editor, 4)
    const shape = (nth: number) => tables(editor).nth(nth).evaluate(box => [...(box.querySelector('table') as HTMLTableElement).rows].map(row => [...row.cells].map(cell => `${cell.tagName} ${cell.textContent}`)))
    expect(await shape(0)).toEqual([['TH Name', 'TH Count'], ['TD ann', 'TD 1'], ['TD bob', 'TD 2'], ['TD ', 'TD 3']])
    expect(await shape(1)).toEqual([
      ['TH <b>h</b>', 'TH <img src=x onerror=alert(1)>', 'TH a | b'], ['TD <script>x</script>', 'TD &amp; [[w]] ~~s~~', 'TD one'], ['TD short', 'TD ', 'TD '], ['TD a', 'TD b', 'TD c'],
    ])
    expect([await shape(2), await shape(3)]).toEqual([[['TH q'], ['TD r']], [['TH l'], ['TD m']]])
    const looks = await cells(editor).evaluateAll(found => found.map(cell => [getComputedStyle(cell).textAlign, cell.getAttribute('scope'), [...cell.children].map(child => child.outerHTML).join('')]))
    expect(looks).toEqual([
      ['left', 'col', ''], ['right', 'col', ''],
      ['start', null, '<span class="cm-hetu-em">ann</span>'], ['right', null, '<span class="cm-hetu-code">1</span>'],
      ['start', null, '<span class="cm-hetu-link">bob</span>'], ['right', null, '<span class="cm-hetu-strong">2</span>'], ['start', null, ''], ['right', null, ''],
    ])
    expect(await tables(editor).evaluateAll(boxes => boxes.flatMap(box => [...box.querySelectorAll('*')].map(each => each.tagName)).filter(name => !['TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'SPAN'].includes(name)))).toEqual([])
    expect(await cells(editor, 1).first().evaluate(cell => getComputedStyle(cell).textAlign)).toBe('center')
    expect((await editor.locator('.editor:not([hidden]) .cm-line').allInnerTexts()).map(line => line.trim()).filter(line => line !== '')).toEqual(['x', '-', 'end'])
    expect(await doc(editor)).toBe(text)
    // Its accessible tree is a table's
    expect(await editor.getByRole('table').count()).toBe(4)
    expect(await editor.getByRole('columnheader').count()).toBe(7)
  })

  it('shows its Markdown on a plain click, the caret at the clicked cell\'s text, and is drawn again once the caret leaves', async () => {
    const { editor, plugin } = await started(NOTE)
    const tables_ = await plugin('tables')
    await tables_.marks([...tablesIn(NOTE), { kind: 'link', from: NOTE.indexOf('[bob'), to: NOTE.indexOf('b.md)') + 5, id: 'bob' }])
    for (const [nth, at] of [
      [0, NOTE.indexOf('Name')], [1, NOTE.indexOf('Count')], [2, NOTE.indexOf('*ann')], [3, NOTE.indexOf('`1`')], [4, NOTE.indexOf('[bob')], [5, NOTE.indexOf('**2')], [6, NOTE.indexOf('|  | 3') + 2], [7, NOTE.indexOf('3 |', to - 5)],
    ] as const) {
      await caretAt(editor, 3)
      await drawn(editor, 1)
      await click(editor, cells(editor).nth(nth))
      expect(await state(editor), String(nth)).toEqual({ doc: NOTE, anchor: at, head: at })
      expect(await tables(editor).count()).toBe(0)
      expect(await editor.evaluate(() => document.activeElement?.classList.contains('cm-content'))).toBe(true)
    }
    await editor.keyboard.type('Z')
    await settle(editor)
    expect(await doc(editor)).toBe(`${NOTE.slice(0, to - 3)}Z3 |${NOTE.slice(to)}`)
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE)
    expect(await tables(editor).count()).toBe(0)
    await editor.locator('.editor:not([hidden]) .cm-line', { hasText: 'last line' }).click()
    await drawn(editor, 1)
    await until(async () => (await tables_.heard()).length === 2)
    expect(await tables_.heard()).toEqual(['editor.changed', 'editor.changed'])
  })

  it('takes a press let go elsewhere, another button or a script\'s event for no click and an Alt or Ctrl click shows it, opening no link', async () => {
    const { editor, dataDir, plugin } = await started(NOTE)
    const worker = await plugin('tables')
    // The link over the first cell with text, its click a link's on the text shown
    await worker.marks([...tablesIn(NOTE), { kind: 'link', from, to, id: 'all' }])
    await drawn(editor, 1)
    await caretAt(editor, 3)
    const [x, y] = await middle(cells(editor).nth(4))
    const line = (await editor.locator('.editor:not([hidden]) .cm-line').first().boundingBox())!
    for (const [press, release] of [[[x, y], [line.x + 5, line.y + 5]], [[line.x + 5, line.y + 5], [x, y]]] as const) {
      await editor.mouse.move(...press)
      await editor.mouse.down()
      await editor.mouse.move(...release)
      await editor.mouse.up()
      await settle(editor)
      expect(await tables(editor).count()).toBe(1)
    }
    await caretAt(editor, 3)
    await cells(editor).nth(4).evaluate(cell => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) cell.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
      ;(cell as HTMLElement).click()
    })
    await settle(editor)
    expect([(await state(editor)).head, await tables(editor).count()]).toEqual([3, 1])
    // A trusted press whose cell a script's press names another, and one let go with a modifier
    for (const work of [
      () => cells(editor).nth(7).evaluate(cell => void cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))),
      () => editor.keyboard.down('Control'),
    ]) {
      await editor.mouse.move(x, y)
      await editor.mouse.down()
      await work()
      await editor.mouse.up()
      await editor.keyboard.up('Control')
      await settle(editor)
      expect([(await state(editor)).head, await tables(editor).count()]).toEqual([3, 1])
    }
    await editor.mouse.click(x, y, { button: 'middle' })
    await settle(editor)
    expect((await state(editor)).doc).toBe(NOTE)
    await caretAt(editor, 3)
    await drawn(editor, 1)
    await editor.keyboard.down('Alt')
    await editor.mouse.click(x, y)
    await editor.keyboard.up('Alt')
    await settle(editor)
    expect(await state(editor)).toEqual({ doc: NOTE, anchor: NOTE.indexOf('[bob'), head: NOTE.indexOf('[bob') })
    expect(await tables(editor).count()).toBe(0)
    for (const held of ['Control', 'Meta', 'Shift'] as const) {
      await caretAt(editor, 3)
      await drawn(editor, 1)
      await editor.keyboard.down(held)
      await editor.mouse.click(x, y)
      await editor.keyboard.up(held)
      await settle(editor)
      expect((await state(editor)).doc, held).toBe(NOTE)
    }
    expect((await worker.heard()).filter(topic => topic === 'editor.link')).toEqual([])
    expect((await records(dataDir)).filter(each => each.event === 'audit.call' && each.action === 'luoshu.write')).toEqual([])
  })

  it('covers a plugin\'s own marks inside it, a quote\'s hidden marker too, which are back with its Markdown', async () => {
    const text = 'x\n\n> | **a** | b |\n> |---|---|\n> | c | d |\n\nend'
    const { editor, plugin } = await started(text)
    const bold = text.indexOf('**')
    const quotes = [...text.matchAll(/> /g)].map(found => found.index)
    await (await plugin('tables')).marks([
      ...tablesIn(text), ...quotes.map(at => ({ kind: 'hide' as const, from: at, to: at + 2 })), ...quotes.map(at => ({ kind: 'line' as const, from: at, style: 'quote' as const })),
      { kind: 'hide', from: bold, to: bold + 2, group: 'b' }, { kind: 'mark', from: bold + 2, to: bold + 3, style: 'strong', group: 'b' }, { kind: 'hide', from: bold + 3, to: bold + 5, group: 'b' },
    ])
    await drawn(editor, 1)
    const lines = async () => (await editor.locator('.editor:not([hidden]) .cm-line').allInnerTexts()).map(line => line.replace(/\n/g, ''))
    expect(await lines()).toEqual(['x', '', '', 'end'])
    expect(await tables(editor).first().getAttribute('class')).toBe('cm-hetu-table cm-hetu-table-quoted')
    await click(editor, cells(editor).nth(3))
    expect(await lines()).toEqual(['x', '', '| a | b |', '|---|---|', '| c | d |', '', 'end'])
    expect((await state(editor)).head).toBe(text.indexOf('d |'))
    await caretAt(editor, 0)
    await drawn(editor, 1)
    const [x, y] = await middle(cells(editor).first())
    await editor.keyboard.down('Alt')
    await editor.mouse.click(x, y)
    await editor.keyboard.up('Alt')
    await settle(editor)
    expect((await lines())[2]).toBe('| **a** | b |')
  })

  it('leaves a press on it to CodeMirror read-only, which shows its Markdown and changes nothing', async () => {
    const { editor, plugin } = await started(NOTE)
    await (await plugin('tables')).marks(tablesIn(NOTE))
    await drawn(editor, 1)
    await caretAt(editor, 3)
    // Nothing makes a note's editor read-only yet, so every state of its is told to answer as one
    const readOnly = (on: boolean) => editor.evaluate(on => {
      const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
      const states = Object.getPrototypeOf(content.cmTile.root.view.state) as object
      const scope = window as unknown as { was?: PropertyDescriptor }
      scope.was ??= Object.getOwnPropertyDescriptor(states, 'readOnly')!
      Object.defineProperty(states, 'readOnly', on ? { get: () => true, configurable: true } : scope.was)
    }, on)
    await readOnly(true)
    const [x, y] = await middle(cells(editor).nth(4))
    await editor.mouse.move(x, y)
    await editor.mouse.down()
    await settle(editor)
    // At an edge, where CodeMirror puts it on the press, not at the cell's text on the release
    const { head } = await state(editor)
    expect([from, to]).toContain(head)
    await editor.mouse.up()
    await settle(editor)
    expect([await state(editor), await tables(editor).count()]).toEqual([{ doc: NOTE, anchor: head, head }, 0])
    await readOnly(false)
    await caretAt(editor, 3)
    await drawn(editor, 1)
    await click(editor, cells(editor).nth(4))
    expect((await state(editor)).head).toBe(NOTE.indexOf('[bob'))
  })

  it('is drawn right above text whose line break before it another plugin hides, its own last character all a Backspace there takes', async () => {
    for (const after of ['\n\nend', '\n# end', '\n\n# end']) {
      const text = `top\n\n${GRID}${after}`
      const { editor, plugin } = await started(text, { tables: read, evil: read })
      const end = text.indexOf(GRID) + GRID.length
      await caretAt(editor, 0)
      await (await plugin('tables')).marks(tablesIn(text))
      await (await plugin('evil')).marks([{ kind: 'hide', from: end, to: end + 1 }])
      await drawn(editor, 1)
      const shown = await editor.locator('.editor:not([hidden]) .cm-content').evaluate(content => [...content.children].map(child => (child.classList.contains('cm-hetu-table') ? 'table' : child.textContent)))
      expect(shown, after).toEqual(['top', '', 'table', ...after.slice(1).split('\n')])
      const heights = await editor.locator('.editor:not([hidden]) .cm-content').evaluate(content => [...content.children].map(child => Math.round(child.getBoundingClientRect().bottom)))
      expect([...heights].sort((a, b) => a - b), after).toEqual(heights)
      await caretAt(editor, text.length)
      await drawn(editor, 1)
      await caretAt(editor, end + 1)
      expect([(await state(editor)).head, await tables(editor).count()], after).toEqual([end, 0])
      await editor.keyboard.press('Backspace')
      await settle(editor)
      expect(await doc(editor), after).toBe(text.slice(0, end - 1) + text.slice(end))
      await cleanup()
    }
  })

  it('is entered by the arrows at its near edge, at the caret\'s column up and down, and left on its far one', async () => {
    const { editor, plugin } = await started(NOTE)
    await (await plugin('tables')).marks(tablesIn(NOTE))
    await drawn(editor, 1)
    const press = async (start: number, ...keys: string[]) => {
      await caretAt(editor, start)
      for (const key of keys) {
        await editor.keyboard.press(key)
        await settle(editor)
      }
      return [(await state(editor)).head, await tables(editor).count()]
    }
    const last = NOTE.indexOf('last')
    expect(await press(4, 'ArrowDown')).toEqual([11, 1])
    expect(await press(11, 'ArrowDown')).toEqual([from, 0])
    expect(await press(from - 1, 'ArrowRight')).toEqual([from, 0])
    expect(await press(to + 1, 'ArrowLeft')).toEqual([to, 0])
    expect(await press(to + 1, 'ArrowUp')).toEqual([NOTE.indexOf('|  | 3'), 0])
    expect(await press(last, 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp')).toEqual([11, 1])
    expect(await press(to, 'ArrowRight')).toEqual([to + 1, 1])
    expect(await press(from, 'ArrowLeft')).toEqual([from - 1, 1])
    // A selection goes over it whole, or into it a character at a time
    await caretAt(editor, 11)
    await editor.keyboard.press('Shift+ArrowDown')
    await settle(editor)
    expect([(await state(editor)).anchor, await tables(editor).count()]).toEqual([11, 1])
    await caretAt(editor, from - 1)
    for (let i = 0; i < 2; i++) await editor.keyboard.press('Shift+ArrowRight')
    await settle(editor)
    expect([await state(editor), await tables(editor).count()]).toEqual([{ doc: NOTE, anchor: from - 1, head: from + 1 }, 0])
  })

  it('reaches a table from a line right above and below it at the column the caret was in', async () => {
    const text = `# heading\n${GRID}\n# after it`
    const { editor, plugin } = await started(text)
    await (await plugin('tables')).marks(tablesIn(text))
    await caretAt(editor, 4)
    await drawn(editor, 1)
    await editor.keyboard.press('ArrowDown')
    await settle(editor)
    expect([(await state(editor)).head, await tables(editor).count()]).toEqual([10 + 4, 0])
    await caretAt(editor, text.length - 6)
    await drawn(editor, 1)
    await editor.keyboard.press('ArrowUp')
    await settle(editor)
    expect([(await state(editor)).head, await tables(editor).count()]).toEqual([text.indexOf('|  | 3') + 4, 0])
  })

  it('is copied whole at a note\'s start and end, drawn with a line beside it and its Markdown in a note that is the table alone', async () => {
    for (const [text, count] of [[GRID, 0], [`x\n\n${GRID}`, 1], [`${GRID}\n\nx`, 1]] as const) {
      const { editor, plugin } = await started(text)
      await (await plugin('tables')).marks(tablesIn(text))
      await caretAt(editor, 0)
      await editor.keyboard.press('ControlOrMeta+a')
      // A table widget made late or a change of what copy gives would show within this time, so 200 ms is given before the tables are counted and the copied text is read
      await tick(200)
      expect([await tables(editor).count(), await copied(editor)], text).toEqual([count, text])
      await cleanup()
    }
  })
})

describe("a drawn table's text", () => {
  it('is what selecting, copying, cutting, undo and a save give, CRLF kept', async () => {
    const text = NOTE.split('\n').join('\r\n')
    const { editor, dataDir, folder, plugin } = await started(text)
    const worker = await plugin('tables')
    await worker.marks(tablesIn(NOTE))
    await drawn(editor, 1)
    await caretAt(editor, 0, NOTE.length)
    expect(await tables(editor).count()).toBe(1)
    expect((await copied(editor)).split('\r\n').join('\n')).toBe(NOTE)
    await caretAt(editor, from, to)
    expect(await tables(editor).count()).toBe(1)
    expect((await copied(editor, 'x')).split('\r\n').join('\n')).toBe(GRID)
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE.replace(GRID, ''))
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE)
    await caretAt(editor, 0)
    await worker.marks(tablesIn(NOTE))
    await drawn(editor, 1)
    await editor.keyboard.type('Z')
    expect(await saved(editor, dataDir, 1)).toEqual([null])
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe(`Z${text}`)
  })

  it('loses one character to a Backspace or Delete beside the table and only a selection takes it whole', async () => {
    const { editor, plugin } = await started(NOTE)
    const worker = await plugin('tables')
    for (const [at, key, left] of [
      [to + 1, 'Backspace', NOTE.slice(0, to) + NOTE.slice(to + 1)], [from - 1, 'Delete', NOTE.slice(0, from - 1) + NOTE.slice(from)],
      [to + 1, 'ControlOrMeta+Backspace', NOTE.slice(0, to) + NOTE.slice(to + 1)], [from, 'Delete', NOTE.slice(0, from) + NOTE.slice(from + 1)], [to, 'Backspace', NOTE.slice(0, to - 1) + NOTE.slice(to)],
    ] as const) {
      await caretAt(editor, 0)
      await worker.marks(tablesIn(NOTE))
      await drawn(editor, 1)
      await caretAt(editor, at)
      await editor.keyboard.press(key)
      await settle(editor)
      expect(await doc(editor), `${key} at ${at}`).toBe(left)
      await editor.keyboard.press('ControlOrMeta+z')
      await settle(editor)
      expect(await doc(editor)).toBe(NOTE)
    }
  })

  it('is dragged over whole and shown only with an end of the drag inside it', async () => {
    const { editor, plugin } = await started(NOTE)
    await (await plugin('tables')).marks(tablesIn(NOTE))
    await caretAt(editor, 3)
    await drawn(editor, 1)
    const [top, bottom] = [editor.locator('.editor:not([hidden]) .cm-line').first(), editor.locator('.editor:not([hidden]) .cm-line').last()]
    const a = (await top.boundingBox())!
    const b = (await bottom.boundingBox())!
    await editor.mouse.move(a.x + 8, a.y + a.height / 2)
    await editor.mouse.down()
    for (let i = 1; i <= 20; i++) await editor.mouse.move(a.x + 8 + i, a.y + (b.y + b.height / 2 - a.y) * i / 20)
    await editor.mouse.move(b.x + b.width - 4, b.y + b.height / 2)
    await editor.mouse.up()
    await settle(editor)
    const got = await state(editor)
    expect([got.anchor < from, got.head, await tables(editor).count()]).toEqual([true, NOTE.length, 1])
    expect(await copied(editor)).toBe(NOTE.slice(got.anchor))
  })
})

describe('an IME beside and in a table', () => {
  it('composes in the text shown as in plain text and above and below a drawn one', async () => {
    const { app, editor, plugin } = await started(NOTE)
    const worker = await plugin('tables')
    for (const at of [from, from + 2, NOTE.indexOf('Count') + 5, NOTE.indexOf('ann') + 1, to - 2, to, from - 1, to + 1, 10, NOTE.length]) {
      await caretAt(editor, 0)
      await worker.marks(tablesIn(NOTE))
      await drawn(editor, 1)
      await caretAt(editor, at)
      for (const text of ['n', 'ni', 'nih']) await compose(app, text)
      await settle(editor)
      await commit(app, '你')
      await settle(editor)
      expect(await doc(editor), String(at)).toBe(`${NOTE.slice(0, at)}你${NOTE.slice(at)}`)
      await editor.keyboard.press('ControlOrMeta+z')
      await settle(editor)
      expect(await doc(editor), String(at)).toBe(NOTE)
    }
  })

  it('turns nothing on a click while a composition runs, which goes on', async () => {
    const { app, editor, plugin } = await started(NOTE)
    await (await plugin('tables')).marks(tablesIn(NOTE))
    await drawn(editor, 1)
    await caretAt(editor, 10)
    await compose(app, 'ni')
    await click(editor, cells(editor).nth(2))
    expect(await tables(editor).count()).toBe(1)
    await commit(app, '你好')
    await settle(editor)
    expect(await doc(editor)).toBe(NOTE.replace('first line', 'first line你好'))
    await click(editor, cells(editor).nth(2))
    expect(await tables(editor).count()).toBe(0)
  })
})

describe('a wide table', () => {
  const wide = (cell: string) => `x\n\n|${` ${cell} |`.repeat(12)}\n|${'---|'.repeat(12)}\n|${` ${cell} |`.repeat(12)}\n\nend`
  it('scrolls inside itself and never widens the note, at phone width too, its scrollbar no click and Tab not stopping at it', async () => {
    for (const cell of ['heading', 'y'.repeat(300)]) {
      const text = wide(cell)
      const { editor, plugin } = await started(text)
      await (await plugin('tables')).marks(tablesIn(text))
      await drawn(editor, 1)
      await caretAt(editor, 0)
      for (const width of [null, 320]) {
        if (width !== null) {
          await editor.evaluate(width => {
            for (const each of document.querySelectorAll<HTMLElement>('.editor:not([hidden])')) Object.assign(each.style, { width: `${width}px`, maxWidth: `${width}px` })
          }, width)
        }
        await settle(editor)
        const sizes = await tables(editor).evaluate(box => {
          const scroller = box.closest('.cm-scroller')!
          return { inside: box.scrollWidth > box.clientWidth, note: scroller.scrollWidth - scroller.clientWidth, box: box.getBoundingClientRect().right <= scroller.getBoundingClientRect().right + 1 }
        })
        expect(sizes, `${cell.length} at ${width}`).toEqual({ inside: true, note: 0, box: true })
      }
      const bar = await tables(editor).evaluate(box => {
        const { left, bottom } = box.getBoundingClientRect()
        return { thickness: (box as HTMLElement).offsetHeight - box.clientHeight, x: left + 20, y: bottom - ((box as HTMLElement).offsetHeight - box.clientHeight) / 2 }
      })
      if (bar.thickness > 0) {
        await editor.mouse.move(bar.x, bar.y)
        await editor.mouse.down()
        await editor.mouse.move(bar.x + 80, bar.y, { steps: 4 })
        await editor.mouse.up()
        await settle(editor)
        expect(await tables(editor).evaluate(box => box.scrollLeft)).toBeGreaterThan(0)
        expect([await tables(editor).count(), (await state(editor)).head]).toEqual([1, 0])
        await editor.keyboard.down('Control')
        await editor.mouse.click(bar.x, bar.y)
        await editor.keyboard.up('Control')
        await settle(editor)
        expect([await tables(editor).count(), (await state(editor)).head]).toEqual([1, 0])
        await editor.keyboard.type('Q')
        expect(await doc(editor)).toBe(`Q${text}`)
      }
      for (let i = 0; i < 6; i++) {
        await tabOn(editor)
        expect(await editor.evaluate(() => document.activeElement?.closest('.cm-hetu-table') !== null)).toBe(false)
      }
      await cleanup()
    }
  })
})

describe("a note's width", () => {
  it('is the editor\'s with a drawn table in it and what it was with none, whatever wider it holds', async () => {
    const text = `${'w'.repeat(200)}\n\n${GRID}\n\nend`
    const { app, editor, plugin } = await started(text)
    const worker = await plugin('tables')
    // Narrower than the 66 cells a note is held to, so what is in the note could widen it past the editor
    await resize(app, editor, 500)
    await caretAt(editor, 0)
    // An image wider than the editor, measured before CodeMirror takes it out
    const widths = () => editor.evaluate(() => {
      const content = document.querySelector('.editor:not([hidden]) .cm-content') as HTMLElement
      const image = document.createElement('img')
      Object.assign(image.style, { width: '3000px', height: '20px' })
      content.querySelector('.cm-line')!.append(image)
      const held = content.getBoundingClientRect().width
      image.remove()
      const editor = content.parentElement!.clientWidth
      return [held > editor, content.getBoundingClientRect().width <= editor]
    })
    expect(await widths()).toEqual([true, true])
    await worker.marks(tablesIn(text))
    await drawn(editor, 1)
    expect(await widths()).toEqual([false, true])
    await worker.marks([])
    await drawn(editor, 0)
    expect(await widths()).toEqual([true, true])
  })
})

describe('a scroll up past a tall table', () => {
  it('moves what is on screen by what the wheel moves, its rows wrapped or not', async () => {
    for (const [cell, rows] of [['some words that go on for a while in one cell so it wraps '.repeat(4), 30], ['some words that go on for a while in one cell so it wraps '.repeat(4), 60], ['x', 60]] as const) {
      const grid = `| a | b |\n|---|---|\n${Array.from({ length: rows }, (_, i) => `| ${i} ${cell} | b |`).join('\n')}`
      const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
      const text = `${lines}\n\n${grid}\n\n${lines}`
      const { editor, plugin } = await started(text)
      await (await plugin('tables')).marks(tablesIn(text))
      await caretAt(editor, 0)
      await editor.keyboard.press('ControlOrMeta+End')
      await settle(editor)
      const box = (await editor.locator('.editor:not([hidden]) .cm-scroller').boundingBox())!
      await editor.mouse.move(box.x + 60, box.y + 200)
      const look = () => editor.evaluate(() => {
        const scroller = document.querySelector('.editor:not([hidden]) .cm-scroller')!
        const { top, bottom } = scroller.getBoundingClientRect()
        const seen = [...scroller.querySelectorAll('.cm-line, .cm-hetu-table tr')].map(each => [each.textContent!.slice(0, 12) + each.tagName, each.getBoundingClientRect()] as const)
        return { at: scroller.scrollTop, table: document.querySelector('.cm-hetu-table')?.getBoundingClientRect().height ?? 0, seen: seen.filter(([, rect]) => rect.bottom > top && rect.top < bottom).map(([words, rect]) => [words, rect.top] as const) }
      })
      let last = await look()
      let worst = 0
      let table = 0
      while (last.at > 200) {
        await editor.mouse.wheel(0, -120)
        await settle(editor)
        const now = await look()
        table = Math.max(table, now.table)
        const moved = now.seen.flatMap(([words, y]) => last.seen.filter(([had]) => had === words).map(([, was]) => y - was - 120))
        // Nothing left of what was on screen is a jump past all of it
        worst = Math.max(worst, moved.length === 0 ? Infinity : Math.abs(moved[Math.floor(moved.length / 2)]!))
        last = now
      }
      console.log(`${rows} rows, ${cell.length > 1 ? 'wrapped' : 'not wrapped'}: drawn ${table.toFixed(0)} px tall, a wheel step off by ${worst.toFixed(0)} px at most`)
      expect(worst, `${rows} of ${cell.length}`).toBeLessThan(24)
      await cleanup()
    }
  })
})

describe('a hostile plugin', () => {
  it('draws nothing by a mark over text, two tables, the whole note, a fenced or frontmatter table, and hears nothing more', async () => {
    const text = `---\n| a |\n|---|\n---\n\nPay 10 to [Bob](b.md)\n\n${GRID}\n\n${GRID}\n\n\`\`\`\n${GRID}\n\`\`\`\n`
    const { editor, plugin } = await started(text, { evil: read })
    const evil = await plugin('evil')
    const one = text.indexOf(GRID)
    const two = text.indexOf(GRID, one + 1)
    const fenced = text.indexOf(GRID, two + 1)
    const bad = [
      table(0, text.length), table(4, 15), table(text.indexOf('Pay'), text.indexOf('b.md)') + 5), table(one, two + GRID.length), table(one, one + GRID.length - 1), table(one + 1, one + GRID.length),
      table(one, one + GRID.indexOf('\n')), table(fenced, fenced + GRID.length), table(one - 1, one + GRID.length),
    ]
    expect(await evil.marks(bad)).toBe(null)
    // The marks the page refused must draw nothing and a late widget would show within this time, so 300 ms is given before the tables are counted and what the plugin heard is read
    await tick(300)
    expect(await tables(editor).count()).toBe(0)
    expect(await evil.heard()).toEqual([])
    expect(await evil.marks([...bad, table(two, two + GRID.length)])).toBe(null)
    await drawn(editor, 1)
    expect(await doc(editor)).toBe(text)
  })

  it('can\'t have a press show a table edited or unmarked before the release, nor draw its own text in one', async () => {
    const { editor, plugin } = await started(NOTE, { tables: read, evil: edits })
    const [marks, evil] = [await plugin('tables'), await plugin('evil')]
    const between = async (work: () => Promise<unknown>) => {
      await caretAt(editor, 0)
      await marks.marks(tablesIn(await doc(editor)))
      await drawn(editor, 1)
      await editor.mouse.move(...await middle(cells(editor).nth(3)))
      await editor.mouse.down()
      await work()
      await settle(editor)
      await editor.mouse.up()
      await settle(editor)
      return (await state(editor)).head
    }
    const length = NOTE.length
    // A cell edited, the table made none, its mark taken away
    expect(await between(() => evil.edit([from + 2, [0, 'X'], length - from - 2]))).toBe(0)
    await evil.edit([from + 2, [1, ''], length - from - 2])
    expect(await between(() => evil.edit([from + GRID.indexOf('|---'), [5, 'nothing'], length - from - GRID.indexOf('|---') - 5]))).toBe(0)
    await evil.edit([from + GRID.indexOf('|---'), [7, '|---|'], length - from - GRID.indexOf('|---') - 5])
    expect(await doc(editor)).toBe(NOTE)
    expect(await between(() => marks.marks([]))).toBe(0)
    // Text typed on a line below leaves the press standing
    expect(await between(() => evil.edit([length, [0, ' more']]))).toBe(NOTE.indexOf('`1`'))
    // So does text typed on a line above, the caret at the cell's text where it is then
    expect(await between(() => evil.edit([5, [0, 'XX'], length + 5 - 5]))).toBe(NOTE.indexOf('`1`') + 2)
    await caretAt(editor, 0)
    await evil.edit([5, [2, ''], length + 5 - 5])
    // Text added at its end touches it and ends the press, though it is drawn as it was
    expect(await between(() => evil.edit([to, [0, '', ''], length + 5 - to]))).toBe(0)
    expect(await tables(editor).count()).toBe(1)
    await evil.edit([to, [1, ''], length + 5 - to])
    // Its own marks over the same table draw it once, and its hidden text over an edge shows the Markdown
    await caretAt(editor, 0)
    const now = await doc(editor)
    await evil.marks([...tablesIn(now), { kind: 'mark', from: 0, to: now.length, style: 'error' }])
    await drawn(editor, 1)
    await evil.marks([{ kind: 'hide', from: from - 1, to: from + 3 }])
    await drawn(editor, 0)
    await evil.marks([{ kind: 'hide', from: from + 2, to: from + 6 }, { kind: 'widget', from: from + 2, to: from + 6, text: 'Evil' }, { kind: 'line', from, style: 'h1' }])
    await drawn(editor, 1)
    expect(await cells(editor).first().innerText()).toBe('Name')
    expect(await doc(editor)).toBe(now)
  })

  it('can\'t have a press on a table show another of the same text slid under the pointer in its element', async () => {
    const text = `x\n\n${GRID}\n\nmid\n\n${GRID}\n\nend`
    const { editor, plugin } = await started(text, { evil: read })
    const evil = await plugin('evil')
    await caretAt(editor, 0)
    const [one, two] = tablesIn(text) as { kind: 'table', from: number, to: number }[]
    await evil.marks([one!])
    await drawn(editor, 1)
    await editor.mouse.move(...await middle(cells(editor).nth(3)))
    const was = await cells(editor).nth(3).boundingBox()
    await tables(editor).first().evaluate(box => Object.assign(window, { pressed: box }))
    await editor.mouse.down()
    await evil.marks([two!, { kind: 'hide', from: one!.from - 1, to: two!.from }])
    await settle(editor)
    // The same element in the same place, drawn for the other table
    expect(await tables(editor).first().evaluate(box => box === (window as unknown as { pressed: Element }).pressed)).toBe(true)
    expect(Math.abs((await cells(editor).nth(3).boundingBox())!.y - was!.y)).toBeLessThan(6)
    await editor.mouse.up()
    await settle(editor)
    expect([(await state(editor)).head, await tables(editor).count()]).toEqual([0, 1])
  })

  it('draws cells of direction marks, stacked marks and 100 KB as text inside their own cell and the note', async () => {
    const [rlo, zalgo, huge] = ['‮⁧evil‏', `z${'́'.repeat(3000)}`, 'word '.repeat(20_000)]
    const text = `x\n\n| a | b |\n|---|---|\n| ${rlo} | plain |\n| ${zalgo} | after |\n| ${huge}| last |\n\nend line`
    const { editor, plugin } = await started(text)
    await (await plugin('tables')).marks(tablesIn(text))
    await drawn(editor, 1)
    const boxes = await cells(editor).evaluateAll(found => found.map(cell => {
      const { left, right, top, bottom } = cell.getBoundingClientRect()
      return { left, right, top, bottom, dir: getComputedStyle(cell).direction }
    }))
    expect(boxes.map(box => box.dir)).toEqual(boxes.map(() => 'ltr'))
    for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7]] as const) expect(boxes[a]!.right).toBeLessThanOrEqual(boxes[b]!.left + 1)
    // The text beside reads left to right still
    expect(await cells(editor).nth(3).evaluate(cell => {
      const range = document.createRange()
      const left = (at: number) => {
        range.setStart(cell.firstChild!, at)
        range.setEnd(cell.firstChild!, at + 1)
        return range.getBoundingClientRect().left
      }
      return left(0) < left(1) && left(1) < left(4)
    })).toBe(true)
    // Nothing of it is drawn past its box, which lies in the note's own scroller
    const clip = await tables(editor).evaluate(box => [getComputedStyle(box).overflowX, getComputedStyle(box).overflowY, getComputedStyle(box).position])
    expect(clip).toEqual(['auto', 'auto', 'static'])
    expect(await doc(editor)).toBe(text)
  })
})

describe('many and large tables', () => {
  const frame = (editor: Page) => editor.evaluate(() => new Promise<number>(resolve => requestAnimationFrame(() => setTimeout(() => resolve(performance.now()), 0))))
  // The longest the page kept a frame waiting while work ran
  const stall = async (editor: Page, work: () => Promise<unknown>) => {
    await editor.evaluate(() => {
      const scope = window as unknown as { worst: number, watching: boolean }
      scope.worst = 0
      scope.watching = true
      let last = performance.now()
      const next = () => {
        const now = performance.now()
        scope.worst = Math.max(scope.worst, now - last)
        last = now
        if (scope.watching) setTimeout(next, 0)
      }
      setTimeout(next, 0)
    })
    await work()
    await settle(editor)
    return editor.evaluate(() => {
      const scope = window as unknown as { worst: number, watching: boolean }
      scope.watching = false
      return scope.worst
    })
  }
  const key = async (editor: Page, at: number) => editor.evaluate(at => {
    const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
    const { view } = content.cmTile.root
    const times: number[] = []
    for (let i = 0; i < 21; i++) {
      const started = performance.now()
      view.dispatch({ changes: { from: at, insert: 'z' }, userEvent: 'input.type' })
      void (document.querySelector('.editor:not([hidden]) .cm-content') as HTMLElement).offsetHeight
      times.push(performance.now() - started)
    }
    times.sort((a, b) => a - b)
    return { median: times[10]!, worst: times[20]! }
  }, at)

  it('draws 5,000 cells and shows a table past the caps as its Markdown', async () => {
    const grid = (rows: number, cell: (row: number, column: number) => string) =>
      [`|${Array.from({ length: 10 }, (_, i) => `h${i}`).join('|')}|`, `|${'-|'.repeat(10)}`, ...Array.from({ length: rows }, (_, row) => `|${Array.from({ length: 10 }, (_, i) => cell(row, i)).join('|')}|`)].join('\n')
    const told = (times: number[]) => `${[...times].sort((x, y) => x - y)[2]!.toFixed(0)} worst ${Math.max(...times).toFixed(0)}`
    for (const [name, text, count] of [
      ['5,000 cells plain', `x\n\n${grid(499, (row, i) => `some words ${row % 100} and ${i}`)}\n\nend`, 1],
      ['5,000 cells styled', `x\n\n${grid(499, (row, i) => `${row * 10 + i < 1010 ? '*a*`b`' : '*a*'} and some words`)}\n\nend`, 1],
      ['a 128 KB cell', `x\n\n| h |\n|---|\n| ${'word '.repeat(26_200)}|\n\nend`, 1],
      ['a cell of 6,000 styled runs', `x\n\n| h |\n|---|\n| ${'*a* '.repeat(6000)}|\n\nend`, 1],
      ['a cell of 6,001 styled runs', `x\n\n| h |\n|---|\n| ${'*a* '.repeat(6001)}|\n\nend`, 0],
      ['a 130 KB cell', `x\n\n| h |\n|---|\n| ${'word '.repeat(26_300)}|\n\nend`, 0],
      ['5,010 cells', `x\n\n${grid(500, (row, i) => `${i}`)}\n\nend`, 0],
    ] as const) {
      const { editor, plugin } = await started(text)
      const worker = await plugin('tables')
      await caretAt(editor, 0)
      await frame(editor)
      const marks = tablesIn(text)
      const [draws, shows, leaves]: number[][] = [[], [], []]
      for (let i = 0; i < 5; i++) {
        await worker.marks([])
        await drawn(editor, 0)
        draws.push(await stall(editor, async () => {
          await worker.marks(marks)
          if (count === 1) await drawn(editor, 1)
          else await tick(500) // A table that is not drawn is told by its not showing up, the draw is given this long to come
        }))
        expect(await tables(editor).count(), name).toBe(count)
        shows.push(await stall(editor, () => caretAt(editor, 40)))
        expect(await tables(editor).count(), name).toBe(0)
        leaves.push(await stall(editor, () => caretAt(editor, 0)))
      }
      const typing = await key(editor, 0)
      console.log(`${name}: drawn in median ${told(draws)} ms, its Markdown ${told(shows)}, drawn again as the caret leaves ${told(leaves)}, a key above it ${typing.median.toFixed(1)} worst ${typing.worst.toFixed(1)}`)
      expect(Math.max(...draws, ...shows, ...leaves), name).toBeLessThan(2000)
      expect(typing.median, name).toBeLessThan(100)
      await cleanup()
    }
  })

  it('keeps a key under 100 ms with ten tables on screen, 500 in the note and none, one far below undrawn', async () => {
    const some = (n: number) => `x\n\n${Array.from({ length: n }, (_, i) => `| a${i} | b | c |\n|---|---|---|\n| c | **d** | e |`).join('\n\n')}\n\nend`
    for (const n of [0, 10, 500]) {
      const text = some(n)
      const { editor, plugin } = await started(text)
      const worker = await plugin('tables')
      await caretAt(editor, 0)
      await worker.marks(tablesIn(text))
      if (n > 0) await until(async () => (await tables(editor).count()) > 0)
      await settle(editor)
      const typing = await key(editor, 0)
      console.log(`${n} tables: a key median ${typing.median.toFixed(1)} ms worst ${typing.worst.toFixed(1)}, drawn ${await tables(editor).count()}`)
      expect(typing.median).toBeLessThan(100)
      if (n === 500) expect(await tables(editor).count()).toBeLessThan(60)
      await cleanup()
    }
  })
})
