// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { bridgeCall, type Mark, MAX_MARKS } from '../api/editor.ts'
import { VERSION } from '../api/version.ts'
import { editorOn } from './hidden-view.ts'

// A widget nobody can see doesn't make a line hidden whole a line the human sees, so no key deletes that line unseen
// (EP-19.36). The marks go through the check of a plugin's call, on a real view

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { Text } = await import('@codemirror/state')
const { Decoration, WidgetType } = await import('@codemirror/view')
const { hiddenSet, near } = await import('../frontend/editor/hidden-text.ts')

const text = 'top\nsecret line\nbelow'
const FROM = 4
const TO = 15
const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
const widget = (from: number, to: number, shown: string): Mark => ({ kind: 'widget', from, to, text: shown })

function sent(marks: Mark[]): Mark[] {
  const call = bridgeCall.parse({ v: VERSION, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } })
  if (call.verb !== 'editor.decorate') throw new Error('another call')
  return call.args.marks
}

async function marked(marks: Mark[], on = text) {
  const made = await note(on, false)
  await made.answer(sent(marks))
  return made
}

const BACK: KeyboardEventInit[] = [{ key: 'Backspace' }, { key: 'Backspace', altKey: true }, { key: 'Backspace', metaKey: true }, { key: 'h', ctrlKey: true }, { key: 'h', ctrlKey: true, altKey: true }]
const ON: KeyboardEventInit[] = [{ key: 'Delete' }, { key: 'Delete', altKey: true }, { key: 'Delete', metaKey: true }, { key: 'd', ctrlKey: true }, { key: 'k', ctrlKey: true }]
const LEFT: KeyboardEventInit = { key: 'ArrowLeft' }
const RIGHT: KeyboardEventInit = { key: 'ArrowRight' }

// What every key that deletes leaves, pressed from the line below and from the line above, right there and after a step
// towards the hidden line
async function left(marks: Mark[], on: string, below: number, times = 3): Promise<string[]> {
  const out: string[] = []
  for (const [keys, step, at] of [[BACK, LEFT, below], [ON, RIGHT, 3]] as const) {
    for (const key of keys) {
      for (const first of [[], [step]]) {
        const made = await marked(marks, on)
        await made.put(at)
        for (const press of [...first, ...Array.from({ length: times }, () => key)]) await made.press(press)
        out.push(made.text())
      }
    }
  }
  return out
}

// A widget with a text that draws as nothing, wherever it stands on the line
const places: Record<string, (shown: string) => Mark[]> = {
  "at the hidden line's start": shown => [hide(FROM, TO), widget(FROM, FROM, shown)],
  "at the hidden line's end": shown => [hide(FROM, TO), widget(TO, TO, shown)],
  'over the start of a line hidden from there on': shown => [widget(FROM, 7, shown), hide(7, TO)],
  'over the end of a line hidden up to there': shown => [hide(FROM, 7), widget(7, TO, shown)],
  'over the middle of a line hidden around it': shown => [hide(FROM, 7), widget(7, 9, shown), hide(9, TO)],
  'over the whole line with nothing hidden': shown => [widget(FROM, TO, shown)],
  'over the line and the break above it': shown => [widget(FROM - 1, TO, shown)],
}
const texts: Record<string, string> = {
  'a space': ' ',
  'spaces of other widths': '\u00a0\u2003\u3000',
  'a zero width space': '\u200b',
  'joiners': '\u200c\u200d\u2060',
  'direction marks': '\u200e\u200f\u061c',
  'a soft hyphen': '\u00ad',
  'a variation selector': '\ufe0f',
  'a combining mark': '\u0301',
  'the Hangul fillers': '\u3164\uffa0\u115f',
  'an empty Braille cell': '\u2800',
  'tag characters': '\u{e0041}',
  'a line separator': '\u2028',
  'marks Unicode has for programs': '\u070f\ufff9\ufffa\ufffb\ufffc',
  'blanks among hieroglyphs and notes': '\u{13441}\u{13442}\u{1d159}',
  'characters fonts leave blank': '\u0e00\uf860',
}
// A widget with a text to see that isn't drawn
const undrawn: Record<string, Mark[]> = {
  'over a range inside the hidden one': [hide(FROM, TO), widget(6, 9, '•')],
  'at the end of a hide over several lines': [hide(FROM - 1, TO), widget(12, TO, '•')],
  'inside a blank one over the line': [widget(FROM, TO, ' '), widget(6, 9, '•')],
}
const cases = [
  ...Object.entries(places).flatMap(([place, marks]) => Object.entries(texts).map(([name, shown]) => [`${name} ${place}`, marks(shown)] as const)),
  ...Object.entries(undrawn).map(([name, marks]) => [`a bullet ${name}`, marks] as const),
]

describe('a line hidden whole with a widget on it nobody can see', () => {
  it.each(cases)('is left by every key that deletes: %s', async (_name, marks) => {
    for (const after of await left(marks, text, TO + 1)) expect(after).toMatch(/^[top]*\nsecret line\n[below]*$/)
  })

  it('is left with a widget another plugin puts inside the hidden text', async () => {
    const made = await marked([hide(FROM, TO)])
    await made.answer(sent([widget(8, 8, '•')]), 'other')
    await made.put(TO + 1)
    await made.press(LEFT)
    await made.press({ key: 'Backspace' })
    expect(made.text()).toBe('to\nsecret line\nbelow')
  })

  it('is left where only blank text of the note shows beside a blank widget', async () => {
    const on = 'top\n  secret line\nbelow'
    // A step goes onto the line, where the first key that takes one of its spaces shows its text
    for (const after of await left([widget(6, 17, ' ')], on, 18, 1)) expect(after).toMatch(/\n *secret line\n/)
    for (const key of BACK) {
      const made = await marked([widget(6, 17, ' ')], on)
      await made.put(18)
      for (const press of [key, key, key]) await made.press(press)
      expect(made.text()).toBe(on)
    }
  })

  it.each(cases.filter(([, marks]) => marks[0].from === FROM))('is taken by a selection of a line break beside it as one with no widget is: %s', async (_name, marks) => {
    const taken = async (given: Mark[]) => {
      const out: string[] = []
      for (const [from, to] of [[TO, TO + 1], [FROM - 1, FROM]] as const) {
        const made = await marked(given)
        await made.range(from, to)
        await made.press({ key: 'Backspace' })
        out.push(made.text())
      }
      return out
    }
    expect(await taken(marks)).toEqual(await taken([hide(FROM, TO)]))
  })

  it.each([
    ...Object.entries(places).slice(0, 6).map(([place, marks]) => [`a blank one ${place}`, marks('\u200b')] as const),
    ['a bullet inside the hidden text', undrawn['over a range inside the hidden one']!] as const,
  ])('shows its text once the human empties it: %s', async (_name, marks) => {
    const made = await marked(marks, 'top\nsecret linex\nbelow')
    await made.put(TO + 1)
    await made.press({ key: 'Backspace' })
    expect([made.text(), made.head(), made.hidden()]).toEqual([text, TO, []])
    await made.type('y')
    expect(made.text()).toBe('top\nsecret liney\nbelow')
  })
})

// A widget the human sees, touching the hidden line but drawn on the line above or below it. Pressed three times, but for
// one the first press may leave over the hidden line's own break, drawn on that line
const beside: Record<string, [string, Mark[], number?]> = {
  'over the end of the line above and its break': [text, [widget(2, FROM, '•'), hide(FROM, TO)]],
  'the same with a blank widget over the line': [text, [widget(2, FROM, '•'), widget(FROM, TO, '\u200b')]],
  'the same with the break hidden too': [text, [widget(2, FROM, '•'), hide(FROM - 1, TO)]],
  'over the hidden break below, a blank one over the line': [text, [widget(FROM, TO, '\u200b'), hide(TO, TO + 1), widget(TO, TO + 2, '•')], 1],
  'over the end of a hide of the line and the break below': [text, [hide(FROM, TO + 1), widget(TO, TO + 2, '•')]],
  'over the break of an empty line above': ['top\n\nsecret line\nbelow', [widget(4, 5, '•'), hide(5, 16)]],
  'over the break of an empty line above, a blank one over the line': ['top\n\nsecret line\nbelow', [widget(4, 5, '•'), widget(5, 16, ' ')]],
  'over spaces hidden with the line': ['top\n  secret line\nbelow', [widget(FROM, 6, ' '), hide(FROM, 17)]],
}

describe('a line hidden whole with a widget drawn beside it', () => {
  it.each(Object.entries(beside))('is left by every key that deletes, from every place: %s', async (_name, [on, marks, times = 3]) => {
    const lost: string[] = []
    for (let at = 0; at <= on.length; at++) {
      for (const [keys, step] of [[BACK, LEFT], [ON, RIGHT]] as const) {
        for (const key of keys) {
          for (const first of [[], [step]]) {
            const made = await marked(marks, on)
            await made.put(at)
            for (const press of [...first, ...Array.from({ length: times }, () => key)]) await made.press(press)
            if (!/\n *secret line(?:\n|$)/.test(made.text())) lost.push(`${at} ${first.length} ${JSON.stringify(key)} ${JSON.stringify(made.text())}`)
          }
        }
      }
    }
    expect(lost).toEqual([])
  })
})

describe('the pieces the rules read', () => {
  const drawn = new class extends WidgetType {
    toDOM = () => document.createElement('span')
  }()

  it('have a blank widget as hidden text in a set made with no note to read', () => {
    const set = Decoration.set(Decoration.replace({ widget: drawn, blank: true }).range(FROM, TO))
    expect(near([set], FROM, TO).map(piece => piece.widget)).toEqual([false])
  })

  it('are all found where a widget drawn later than its range starts passes one after it', () => {
    const hidden = Decoration.replace({})
    const set = hiddenSet([hidden.range(2, 6), Decoration.replace({ widget: drawn }).range(3, 12), hidden.range(4, TO)], Text.of(text.split('\n')))
    expect(near([set], 5, 5).map(({ from, to }) => [from, to])).toEqual([[2, 6], [4, TO]])
    expect(near([set], 7, 7).map(({ from, to }) => [from, to])).toEqual([[6, 12], [4, TO]])
  })
})

describe('the line break beside a line some of which is seen', () => {
  const taken = async (on: string, marks: Mark[], at: number) => {
    const made = await marked(marks, on)
    await made.put(at)
    await made.press({ key: 'Backspace' })
    return made.text()
  }

  it('is taken where a blank widget covers only the start of the line', async () => {
    expect(await taken('top\nab seen\nbelow', [widget(2, 6, '\u200b')], 12)).toBe('top\nab seenbelow')
  })

  it("is taken where the line's own spaces show beside hidden text", async () => {
    expect(await taken('top\n  secret line\nbelow', [hide(6, 17)], 18)).toBe('top\n  secret linebelow')
    // A blank widget drawn over the spaces alone, the rest of its range being hidden before it
    expect(await taken('top\nab   \nbelow', [hide(2, 6), widget(5, 9, ' ')], 10)).toBe('top\nab   below')
    // A blank widget that only ends where the line starts is over the line above
    expect(await taken('top\n  secret line\nbelow', [widget(1, FROM, '\u200b'), hide(6, 17)], 18)).toBe('top\n  secret linebelow')
  })

  it.each([['over some of its spaces', [widget(6, 8, '\u2003')]], ['over all of them', [widget(FROM, 8, '\u200b')]]])('is taken from both sides of a line of spaces with a blank widget %s', async (_name, marks) => {
    const on = 'top\n    \nbelow'
    expect(await taken(on, marks, 9)).toBe('top\n    below')
    const made = await marked(marks, on)
    await made.put(3)
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('top    \nbelow')
  })
})

describe('a widget the human sees', () => {
  it.each([['at a point', [hide(FROM, TO), widget(TO, TO, '•')]], ['with blanks around its text', [hide(FROM, TO), widget(TO, TO, ' \u200b• ')]], ['over the end of the hidden text', [hide(FROM, TO), widget(12, TO, '•')]]])('%s gives the line its place, where the caret rests', async (_name, marks) => {
    const made = await marked(marks)
    await made.put(TO + 1)
    await made.press(LEFT)
    expect(made.head()).toBeGreaterThanOrEqual(FROM)
    expect(made.head()).toBeLessThanOrEqual(TO)
  })

  // Signs of their own to see, though Unicode has them among its format characters and marks
  it.each([['an Arabic number sign', '\u0600'], ['the end of an ayah', '\u06dd'], ['a Devanagari vowel sign', '\u093e'], ['an enclosing circle', '\u20dd']])('gives the line its place with %s', async (_name, shown) => {
    const made = await marked([hide(FROM, TO), widget(TO, TO, shown)])
    await made.put(TO + 1)
    await made.press(LEFT)
    expect(made.head()).toBe(TO)
  })

  it('is taken from where it is drawn, not with the hidden text before it', async () => {
    const made = await marked([hide(2, 6), widget(5, 8, '•')], 'foo\nbar baz')
    await made.put(8)
    await made.press({ key: 'Backspace' })
    expect(made.text()).toBe('foo\nbabaz')
  })

  it("that is a task's box beside a bullet over its marker keeps the caret after the box from anywhere in its own marker", async () => {
    const made = await marked([widget(0, 3, '•'), { kind: 'task', from: 2, to: 8 }], '  - [ ] do')
    await made.put(2)
    expect(made.head()).toBe(8)
  })

  it('that is blank over spaces among text the human sees stays one character', async () => {
    const made = await marked([widget(3, 5, ' ')], 'foo  bar')
    await made.put(5)
    expect(made.head()).toBe(5)
    await made.press({ key: 'Backspace' })
    expect(made.text()).toBe('foobar')
  })
})

describe('as many blank widgets as a plugin may hold', () => {
  it.each([['each over a line of its own', (i: number) => [i * 2, i * 2 + 1]], ['one after another on one line', (i: number) => [10_000 + i, 10_000 + i + 1]]] as [string, (i: number) => [number, number]][])('leave every key typed where it was typed, %s', async (_name, range) => {
    const on = `${'a\n'.repeat(MAX_MARKS)}${'b'.repeat(MAX_MARKS)}\nend`
    const made = await marked(Array.from({ length: MAX_MARKS }, (_, i) => widget(...range(i), ' ')), on)
    await made.put(on.length)
    await made.type('x')
    await made.type('y')
    expect(made.text()).toBe(`${on}xy`)
  })
})
