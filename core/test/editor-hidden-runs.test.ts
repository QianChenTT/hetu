// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn } from './hidden-view.ts'

// Lines hidden whole one after another are drawn by the hundred in elements of their own (EP-19.63). Chromium looks for the
// nearest text shown when a selection ends on one, for seconds past thousands of them side by side. This page has no
// Chromium, so what is held here is how they are drawn

const { note } = await editorOn('mac')
const { pluginMarks } = await import('../frontend/editor/editor.ts')
type Note = Awaited<ReturnType<typeof note>>

const SHIFT_RIGHT = { key: 'ArrowRight', shiftKey: true }
const lines = (count: number, text = 'xy') => Array.from({ length: count }, () => text)
// Every line that is xy hidden, each by a mark of its own
function hides(text: string): Mark[] {
  const marks: Mark[] = []
  let at = 0
  for (const line of text.split('\n')) {
    if (line === 'xy') marks.push({ kind: 'hide', from: at, to: at + 2 })
    at += line.length + 1
  }
  return marks
}

async function hidden(text: string): Promise<Note> {
  const made = await note(text, false)
  await made.answer(hides(text))
  return made
}

// Where each element of their own starts and ends, with the lines not drawn yet
function runsOf({ view }: Note): [number, number][] {
  const runs: [number, number][] = []
  view.state.field(pluginMarks).drawn.runs.between(0, view.state.doc.length, (from, to) => void runs.push([from, to]))
  return runs
}
const drawn = ({ view }: Note) => [...view.contentDOM.querySelectorAll('.cm-line')].map(line => line.outerHTML)
// A page with no layout draws the first lines alone
const ofItsOwn = ({ view }: Note) => [...view.contentDOM.querySelectorAll('.cm-line')].filter(line => line.parentElement !== view.contentDOM).length

describe('lines hidden whole one after another', () => {
  it('are drawn by the hundred in elements of their own, the rest beside the text', async () => {
    const made = await hidden(['ab', ...lines(250), 'end'].join('\n'))
    expect(runsOf(made)).toEqual([[3, 302], [303, 602]])
    expect(ofItsOwn(made)).toBe(drawn(made).length - 1)
    expect(drawn(made).length).toBeGreaterThan(2)
  })

  it('leave the gap for the lines not drawn beside the text, where CodeMirror watches it', async () => {
    const { view } = await hidden(['ab', ...lines(2000), 'end'].join('\n'))
    const gaps = [...view.contentDOM.querySelectorAll('.cm-gap')]
    expect(gaps.map(gap => gap.parentElement === view.contentDOM)).toEqual([true])
  })

  it('are each drawn as a line hidden alone is', async () => {
    const made = await hidden(['ab', ...lines(250), 'end'].join('\n'))
    const alone = await hidden('ab\nxy\nend')
    const [above, one] = drawn(alone)
    expect(drawn(made)).toEqual([above, ...lines(drawn(made).length - 1, one)])
  })

  it.each([
    ['fewer than a hundred', [...lines(99)]],
    ['a hundred with a line the human sees among them', [...lines(60), 'seen', ...lines(60)]],
    ['a hundred with an empty line among them', [...lines(60), '', ...lines(60)]],
  ])('are drawn beside the text, %s', async (_what, between) => {
    expect(runsOf(await hidden(['ab', ...between, 'end'].join('\n')))).toEqual([])
  })

  it.each([
    ['last hidden from its start', [...lines(99), 'xyz'], 'xyz'],
    ['first hidden to its end', ['zxy', ...lines(99)], 'zxy'],
  ])('are drawn beside the text, a hundred with the %s alone', async (_what, between, half) => {
    const text = ['ab', ...between, 'end'].join('\n')
    const made = await note(text, false)
    const at = text.indexOf(half) + half.indexOf('xy')
    await made.answer([...hides(text), { kind: 'hide' as const, from: at, to: at + 2 }].sort((a, b) => a.from - b.from))
    expect(made.hidden()[0]).toBe('xy')
    expect(runsOf(made)).toEqual([])
  })

  it('are drawn beside the text, a hundred with a widget seen on one', async () => {
    const text = ['ab', ...lines(100), 'end'].join('\n')
    const made = await note(text, false)
    const widget = (shown: string): Mark[] => [...hides(text), { kind: 'widget', from: 153, to: 153, text: shown }]
    await made.answer(widget('W'))
    expect(runsOf(made)).toEqual([])
    // One that draws nothing is not seen
    await made.answer(widget(' '))
    expect(runsOf(made)).toEqual([[3, 302]])
  })

  it('leave out the line the human types on, which shows', async () => {
    const text = ['ab', ...lines(49), 'x', ...lines(50), 'end'].join('\n')
    const made = await note(text, false)
    await made.answer(hides(text))
    await made.put(151)
    await made.type('y')
    await made.answer(hides(made.text()))
    expect(made.text()).toBe(['ab', ...lines(100), 'end'].join('\n'))
    expect(runsOf(made)).toEqual([])
    await made.put(1)
    expect(runsOf(made)).toEqual([[3, 302]])
  })

  it('are drawn so whichever plugin hid each', async () => {
    const text = ['ab', ...lines(100), 'end'].join('\n')
    const made = await note(text, false)
    await made.answer(hides(text).filter((_mark, i) => i % 2 === 0), 'one')
    expect(runsOf(made)).toEqual([])
    await made.answer(hides(text).filter((_mark, i) => i % 2 === 1), 'two')
    expect(runsOf(made)).toEqual([[3, 302]])
  })

  it('come out of it once they are shown', async () => {
    const made = await hidden(['ab', ...lines(100), 'end'].join('\n'))
    expect(runsOf(made)).toEqual([[3, 302]])
    await made.answer([])
    expect(runsOf(made)).toEqual([])
    expect(ofItsOwn(made)).toBe(0)
    expect(made.hidden()).toEqual([])
  })

  it('are selected one at a time by Shift with an arrow, over the end of an element too', async () => {
    const made = await hidden(['ab', ...lines(250), 'end'].join('\n'))
    await made.put(2)
    const heads: number[] = []
    for (let i = 0; i < 254; i++) {
      await made.press(SHIFT_RIGHT)
      heads.push(made.head())
    }
    // The break above them, each line with its break and the text below
    expect(heads).toEqual([3, ...Array.from({ length: 250 }, (_, i) => 6 + 3 * i), 754, 755, 756])
    expect(made.view.state.selection.main.anchor).toBe(2)
  })
})

describe('a heading at the top of its element', () => {
  // The lines the sheet gives no space above
  const flush = async ({ view }: Note) => {
    const css = (await readFile(path.join(import.meta.dirname, '..', 'frontend', 'editor', 'shell.css'), 'utf8')).replaceAll(/\/\*[^]*?\*\//g, '')
    const rule = css.split('}').find(each => each.includes('cm-hetu-line-h1:first-child'))!
    const [selector, style] = rule.split('{') as [string, string]
    expect(style.trim()).toBe('padding-top: 0;')
    return [...document.querySelectorAll(selector.trim())].filter(line => view.dom.contains(line)).map(line => view.posAtDOM(line))
  }
  const styled = async (text: string) => {
    const made = await note(text, false)
    await made.answer(hides(text).flatMap((mark): Mark[] => [{ kind: 'line', from: (mark as { from: number }).from, style: 'h1' }, mark]))
    return made
  }

  it('has no space above as the note\'s first line, in an element of its own or not', async () => {
    expect(await flush(await styled(['xy', 'end'].join('\n')))).toEqual([0])
    const made = await styled([...lines(100), 'end'].join('\n'))
    expect(runsOf(made)).toEqual([[0, 299]])
    expect(await flush(made)).toEqual([0])
  })

  it('keeps it below other lines', async () => {
    const made = await styled(['ab', ...lines(100), 'end'].join('\n'))
    expect(runsOf(made)).toEqual([[3, 302]])
    expect(ofItsOwn(made)).toBeGreaterThan(1)
    expect(await flush(made)).toEqual([])
  })
})
