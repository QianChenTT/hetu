// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { bridgeCall, type Mark, MAX_MARKS } from '../api/editor.ts'
import { VERSION } from '../api/version.ts'
import { editorOn } from './hidden-view.ts'

// As many marks as one plugin may hold, overlapping in every way, never stop the human typing (EP-19.37). CodeMirror goes a
// call deeper and an element deeper for each mark over a place, so what it draws from may not grow with them

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { pluginMarks, setMarks } = await import('../frontend/editor/editor.ts')

const LONG = 11_000
const START = 5
const text = `top\n\n${'abcdefghi '.repeat(LONG / 10)}\nend`

const shapes: Record<string, (i: number) => [number, number]> = {
  'nested': i => [START + i, START + LONG - i],
  'a staircase': i => [START + i, START + i + 3],
  'a staircase of long steps': i => [START + i, START + i + 5000],
  'all over one range': () => [START, START + 5],
  'touching end to end': i => [START + i, START + i + 1],
}
const kinds: Record<string, (from: number, to: number, i: number) => Mark> = {
  'hidden ranges': (from, to) => ({ kind: 'hide', from, to }),
  'hidden ranges with groups': (from, to, i) => ({ kind: 'hide', from, to, group: `g${i % 7}`, edge: i % 2 === 0 ? 'open' : 'close' }),
  'hidden ranges with widgets over ranges among them': (from, to, i) => (i % 2 === 0 ? { kind: 'hide', from, to } : { kind: 'widget', from, to, text: 'w' }),
  'hidden ranges with widgets at points among them': (from, to, i) => (i % 2 === 0 ? { kind: 'hide', from, to } : { kind: 'widget', from, to: from, text: 'w' }),
  'widgets': (from, to) => ({ kind: 'widget', from, to, text: 'w' }),
  'one style': (from, to) => ({ kind: 'mark', from, to, style: 'em' }),
  'links': (from, to, i) => ({ kind: 'link', from, to, id: `l${i}` }),
}
const cases = Object.keys(kinds).flatMap(kind => Object.keys(shapes).map(shape => [kind, shape] as const))

// The marks as the bridge hands them on, through the check of a plugin's call
function sent(kind: string, shape: string, count: number): Mark[] {
  const marks = Array.from({ length: count }, (_, i) => kinds[kind]!(...shapes[shape]!(i), i))
  const call = bridgeCall.parse({ v: VERSION, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } })
  if (call.verb !== 'editor.decorate') throw new Error('another call')
  return call.args.marks
}

function depthOf(element: Element): number {
  return 1 + Math.max(0, ...[...element.children].map(depthOf))
}

describe('as many marks as a plugin may hold', () => {
  it.each(cases)('%s, %s, leave every key typed where it was typed', async (kind, shape) => {
    const made = await note(text, false)
    await made.answer(sent(kind, shape, MAX_MARKS))
    await made.put(2)
    await made.type('x')
    await made.type('y')
    expect(made.text()).toBe(`toxyp${text.slice(3)}`)
    // On an empty line, where nothing but a space is seen and the hidden ranges on it are looked for
    await made.put(6)
    await made.type(' ')
    expect(made.text()).toBe(`toxyp\n ${text.slice(4)}`)
    // On the line they are on, wherever the caret comes to rest
    await made.put(START + 2500)
    const at = made.head()
    const before = made.text()
    await made.type('z')
    expect(made.text()).toBe(`${before.slice(0, at)}z${before.slice(at)}`)
    await made.press({ key: 'ArrowRight' })
    await made.press({ key: 'Backspace' })
    await made.range(1, START + 2500)
  })

  it.each(cases)('%s, %s, hold a key in the state alone, before any drawing', (kind, shape) => {
    let state = EditorState.create({ doc: text, extensions: [pluginMarks] })
    state = state.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks: sent(kind, shape, MAX_MARKS) }) }).state
    for (const [at, char] of [[2, 'x'], [5, ' ']] as const) state = state.update({ changes: { from: at, insert: char }, selection: { anchor: at + 1 } }).state
    expect(state.sliceDoc(0, 7)).toBe('toxp\n \n')
  })
})

describe('marks over one place', () => {
  it.each(cases)('%s, %s, are drawn no deeper than one', async (kind, shape) => {
    const made = await note(text, false)
    await made.answer(sent(kind, shape, 100))
    // The content, its lines and one element over the text
    const content = document.body.lastElementChild!.querySelector('.cm-content')!
    expect(depthOf(content)).toBeLessThanOrEqual(3)
  })
})

describe('hidden ranges and widgets that overlap', () => {
  const drawn = async (marks: Mark[], text = '0123456789 x') => {
    await (await note(text, false)).answer(marks)
    const line = document.body.lastElementChild!.querySelector('.cm-line')!
    return [...line.childNodes].filter(node => (node as Element).className !== 'cm-hetu-hidden' && node.textContent !== '').map(node => node.textContent)
  }
  const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
  const widget = (from: number, to: number, words: string): Mark => ({ kind: 'widget', from, to, text: words })

  it.each<[string, Mark[], string[]]>([
    ['hidden ranges as one', [hide(1, 5), hide(3, 8)], ['0', '89 x']],
    ['a widget reaching out of two hidden ranges that overlap', [hide(0, 5), hide(4, 10), widget(3, 6, 'w')], ['w', ' x']],
    ['no widget strictly inside a hidden range', [hide(0, 9), widget(3, 6, 'w')], ['9 x']],
    ['a widget at the edge of a hidden range', [hide(0, 6), widget(3, 6, 'w')], ['w', '6789 x']],
    ['the rest of a widget where another ends', [widget(1, 5, 'a'), widget(3, 8, 'b')], ['0', 'a', 'b', '89 x']],
    ['the later of two widgets over one range', [widget(1, 5, 'a'), widget(1, 5, 'b')], ['0', 'b', '56789 x']],
    ['widgets at one point in the order sent', [widget(3, 3, 'a'), widget(3, 3, 'b'), widget(3, 3, 'c')], ['012', 'a', 'b', 'c', '3456789 x']],
    ['no rest of a widget strictly inside a hidden range', [widget(1, 5, 'a'), hide(2, 10), widget(3, 8, 'b')], ['0', 'a', ' x']],
  ])('show %s', async (_what, marks, seen) => {
    expect(await drawn(marks)).toEqual(seen)
  })

  it('show a widget rather than hidden text over the same range with a line break, whichever was sent first', async () => {
    const text = '0123\n56789 x'
    expect(await drawn([hide(2, 7), widget(2, 7, 'w')], text)).toEqual(['01', 'w', '789 x'])
    expect(await drawn([widget(2, 7, 'w'), hide(2, 7)], text)).toEqual(['01', 'w', '789 x'])
  })
})
