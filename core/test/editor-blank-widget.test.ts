// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { bridgeCall, type Mark } from '../api/editor.ts'
import { VERSION } from '../api/version.ts'
import { editorOn } from './hidden-view.ts'

// Text under a widget that draws nothing is text the human can't see, so no key that deletes from the caret takes it,
// whatever is seen beside it (EP-19.66). The marks go through the check of a plugin's call, on a real view

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { drawsGap, drawsNothing } = await import('../frontend/editor/hidden-text.ts')

const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
const widget = (from: number, to: number, shown: string): Mark => ({ kind: 'widget', from, to, text: shown })

async function marked(text: string, marks: Mark[]) {
  const call = bridgeCall.parse({ v: VERSION, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } })
  if (call.verb !== 'editor.decorate') throw new Error('another call')
  const made = await note(text, false)
  await made.answer(call.args.marks)
  return made
}
type Note = Awaited<ReturnType<typeof marked>>

const BACK: KeyboardEventInit[] = [{ key: 'Backspace' }, { key: 'Backspace', shiftKey: true }, { key: 'Backspace', altKey: true }, { key: 'Backspace', metaKey: true }, { key: 'h', ctrlKey: true }, { key: 'h', ctrlKey: true, altKey: true }]
const ON: KeyboardEventInit[] = [{ key: 'Delete' }, { key: 'Delete', altKey: true }, { key: 'Delete', metaKey: true }, { key: 'd', ctrlKey: true }, { key: 'k', ctrlKey: true }]

// What the page draws of the note's text, read from the page alone: hidden text and what a widget stands for are not in it
function drawnText({ view }: Note): string {
  const page = view.contentDOM.cloneNode(true) as HTMLElement
  for (const each of page.querySelectorAll('.cm-hetu-hidden, .cm-hetu-widget')) each.remove()
  return page.textContent
}
const count = (text: string, char: string) => text.split(char).length - 1

type Blank = (from: number, to: number) => Mark
// Each note's text under the blank widget is the only one in capitals or, for a list, its marker
const shapes: Record<string, [string, string, (blank: Blank) => Mark[]]> = {
  'over a word among text': ['foo SECRET bar', 'SECRET', blank => [blank(4, 10)]],
  'over the word a line ends with': ['foo SECRET\nbar', 'SECRET', blank => [blank(4, 10)]],
  'over the word a line starts with': ['top\nSECRET foo', 'SECRET', blank => [blank(4, 10)]],
  'over a line with a bullet before it': ['top\nSECRET\nend', 'SECRET', blank => [widget(4, 4, '•'), blank(4, 10)]],
  'over a line with a bullet after it': ['top\nSECRET\nend', 'SECRET', blank => [blank(4, 10), widget(10, 10, '•')]],
  "over the note's first line with a bullet on it": ['SECRET\nend', 'SECRET', blank => [widget(0, 0, '•'), blank(0, 6)]],
  'over a hidden line with a bullet over its line break': ['top\nSECRET\nend', 'SECRET', blank => [hide(4, 10), blank(4, 10), widget(10, 11, '•')]],
  'over a line with a bullet over its line break': ['top\nSECRET\nend', 'SECRET', blank => [blank(4, 10), widget(10, 11, '•')]],
  'over a list marker with its space hidden': ['top\n- item', '-', blank => [blank(4, 5), hide(5, 6)]],
  'over a list marker with its space shown': ['top\n- item', '-', blank => [blank(4, 5)]],
}
// Texts that take no place on the line
const flat: Record<string, string> = { 'a zero width space': '\u200b', 'joiners and a soft hyphen': '\u2060\u200d\u00ad', 'direction marks': '\u200e\u200f', 'a lone accent': '\u0301' }

describe('text under a zero width widget', () => {
  it.each(Object.entries(shapes))('is left by every key that deletes, from every place: %s', async (_name, [text, under, marks]) => {
    const lost: string[] = []
    for (const [name, shown] of Object.entries(flat)) {
      for (let at = 0; at <= text.length; at++) {
        for (const keys of [BACK, ON]) {
          for (const key of keys) {
            const made = await marked(text, marks((from, to) => widget(from, to, shown)))
            expect(drawnText(made)).not.toContain(under)
            await made.put(at)
            // Once nothing else of the line is seen its text shows, and what is seen may go
            for (let press = 1; press <= 3 && !drawnText(made).includes(under); press++) {
              await made.press(key)
              if (!made.text().includes(under)) lost.push(`${name}, ${JSON.stringify(key)} at ${at}, press ${press}: ${JSON.stringify(made.text())}`)
            }
          }
        }
      }
    }
    expect(lost).toEqual([])
  })

  it('does not stop a key from taking the one character seen beside it', async () => {
    const taken = async (at: number, key: KeyboardEventInit) => {
      const made = await marked('foo SECRET bar', [widget(4, 10, '\u200b')])
      const before = drawnText(made)
      await made.put(at)
      await made.press(key)
      expect(drawnText(made)).toHaveLength(before.length - 1)
      return made.text()
    }
    expect(await taken(10, { key: 'Backspace' })).toBe('fooSECRET bar')
    expect(await taken(4, { key: 'Delete' })).toBe('foo SECRETbar')
  })

  it('stays as its line joins the one above, where a bullet is all that is seen of it', async () => {
    const made = await marked('top\nSECRET\nend', [widget(4, 4, '•'), widget(4, 10, '\u200b')])
    await made.put(10)
    await made.press({ key: 'Backspace' })
    expect(made.text()).toBe('topSECRET\nend')
    expect(drawnText(made)).toBe('topend')
  })

  it('goes and stays with a selection as hidden text does, by a key and by a cut', async () => {
    const text = 'top\nfoo SECRET bar\nend'
    const after = async (mark: Mark, from: number, to: number, cut: boolean) => {
      const made = await marked(text, [mark])
      await made.range(from, to)
      await (cut ? made.tell('cut', { clipboardData: { clearData() {}, setData() {} } }) : made.press({ key: 'Backspace' }))
      return made.text()
    }
    for (let from = 0; from < text.length; from++) {
      for (let to = from + 1; to <= text.length; to++) {
        for (const cut of [false, true]) expect(await after(widget(8, 14, '\u200b'), from, to, cut), `${from} to ${to}`).toBe(await after(hide(8, 14), from, to, cut))
      }
    }
    // One that ends at it leaves it
    expect(await after(widget(8, 14, '\u200b'), 4, 14, false)).toBe('top\nSECRET bar\nend')
  })

  it('is no reason to name its plugin when a key takes only what is seen beside it', async () => {
    const { hiddenBy } = await import('../frontend/editor/editor.ts')
    const mark = widget(4, 10, '\u200b')
    const made = await marked('foo SECRET bar', [mark])
    const before = made.view.state
    await made.put(10)
    await made.press({ key: 'Backspace' })
    expect(hiddenBy(new Map([['marks', new Map([['s', [mark]]])]]), before.changes({ from: 3, to: 4 }))).toEqual([])
    expect(made.text()).toBe(before.changes({ from: 3, to: 4 }).apply(before.doc).toString())
  })
})

describe('a text that draws nothing', () => {
  it.each(Object.entries(flat))('takes no place on the line: %s', (_name, shown) => {
    expect([drawsNothing(shown), drawsGap(shown)]).toEqual([true, false])
  })

  it.each([['a space', ' '], ['a no-break space among joiners', '\u200b\u00a0\u200b'], ['a wide space', '\u3000'], ['the Hangul fillers', '\u3164'], ['an empty Braille cell', '\u2800']])('draws a gap: %s', (_name, shown) => {
    expect([drawsNothing(shown), drawsGap(shown)]).toEqual([true, true])
  })

  it('is no gap once something is seen in it', () => {
    expect(drawsGap(' • ')).toBe(false)
  })

  it('is one character of a line, its gap, among what is seen', async () => {
    const made = await marked('foo--bar', [widget(3, 5, ' ')])
    expect(count(drawnText(made), '-')).toBe(0)
    await made.put(5)
    await made.press({ key: 'Backspace' })
    expect(made.text()).toBe('foobar')
  })
})
