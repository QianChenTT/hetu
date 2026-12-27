// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { bridgeCall, type Mark } from '../api/editor.ts'
import { VERSION } from '../api/version.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A character that Unicode joins to hidden text beside it, as an accent right after a hidden marker, is one the human sees on
// its own, so a key takes, steps over or swaps it alone (EP-19.62). The marks go through the check of a plugin's call, on a
// real view

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { EditorState } = await import('@codemirror/state')
const { pluginMarks, setMarks } = await import('../frontend/editor/editor.ts')
const { hiddenRules, move, remove, settle } = await import('../frontend/editor/hidden-rules.ts')

function sent(marks: Mark[]): Mark[] {
  const call = bridgeCall.parse({ v: VERSION, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } })
  if (call.verb !== 'editor.decorate') throw new Error('another call')
  return call.args.marks
}

const ACUTE = '\u0301'
const ZWJ = '\u200d'
const VS16 = '\ufe0f'
const FAMILY = `👨${ZWJ}👩${ZWJ}👧`

// A note written with | where the caret goes, marked as hidden marks does or with the marks given
async function at(written: string, marks?: Mark[]) {
  const text = written.replaceAll('|', '')
  const it = await note(text, false)
  await it.answer(sent(marks ?? pluginShaped(text)))
  await it.put(written.indexOf('|'))
  return { ...it, now: () => `${it.text().slice(0, it.head())}|${it.text().slice(it.head())}` }
}
const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to, group: 'g' })

const BACK = { key: 'Backspace' }
const DELETE = { key: 'Delete' }
const LEFT = { key: 'ArrowLeft' }
const RIGHT = { key: 'ArrowRight' }
const SWAP = { key: 't', ctrlKey: true }

// Each note, what the human presses and the note after it
const CASES: [string, string, KeyboardEventInit, string, Mark[]?][] = [
  ["Backspace on an accent after a quote's marker", `>${ACUTE}|a`, BACK, '>|a'],
  ["Backspace on a joiner after a quote's marker", `>${ZWJ}|a`, BACK, '>|a'],
  ["Backspace on an accent after a bold's end", `**a**${ACUTE}|b`, BACK, '**a|**b'],
  ["Backspace on a variation selector after a bold's end", `**a**${VS16}|b`, BACK, '**a|**b'],
  ["Delete on an accent after a bold's end", `**a|**${ACUTE}b`, DELETE, '**a|**b'],
  ['Delete on a character whose accent is after hidden text', `x|e**${ACUTE}b`, DELETE, `x|**${ACUTE}b`, [hide(2, 4)]],
  ['Backspace on a family after hidden text', `**a**${FAMILY}|`, BACK, '**a|**'],
  ['Delete on a family before hidden text', `x|${FAMILY}**a**`, DELETE, 'x|**a**'],
  ['Backspace on a flag after a hidden half of one', '🇫🇩🇪|', BACK, '🇫|', [hide(0, 2)]],
  ['Delete on a flag before a hidden half of one', 'x|🇩🇪🇫', DELETE, 'x|🇫', [hide(5, 7)]],
  ['Backspace on a flag after two hidden ones with a letter', 'a🇫🇷🇩🇪|', BACK, 'a|🇫🇷', [hide(1, 5)]],
  ['Backspace on what is seen of a family with one hidden', `👨${ZWJ}👩|`, BACK, `👨|${ZWJ}`, [hide(2, 3)]],
  ['Backspace on a character whose half a plugin hid', 'a😀|', BACK, 'a|', [hide(1, 2)]],
  ['Backspace on a word after a widget it is joined to', `x (u)${ACUTE}|b`, { key: 'Backspace', altKey: true }, 'x (u)|b', [{ kind: 'widget', from: 2, to: 5, text: 'pic' }]],
  ['Delete on a word right before a widget', 'x |a(u) b', { key: 'Delete', altKey: true }, 'x | b', [{ kind: 'widget', from: 2, to: 6, text: 'pic' }]],
  ['Backspace on a word right after a widget', 'x a(u)| b', { key: 'Backspace', altKey: true }, 'x | b', [{ kind: 'widget', from: 2, to: 6, text: 'pic' }]],
  ['Backspace on a word after a widget over the line break below a hidden line', '***\n|b c', { key: 'Backspace', altKey: true }, '***\n|b c', [hide(0, 3), { kind: 'widget', from: 3, to: 4, text: 'pic' }]],
  ['Backspace on a widget over the line break below a hidden line', '***\n|b c', BACK, '***\n|b c', [hide(0, 3), { kind: 'widget', from: 3, to: 4, text: 'pic' }]],
  ['Delete on a word before a widget that goes on into a hidden line', 'a|b\n***', { key: 'Delete', altKey: true }, 'a|b\n***', [hide(3, 6), { kind: 'widget', from: 1, to: 4, text: 'pic' }]],
  ["Backspace on an accent after a widget", `a)${ACUTE}|b`, BACK, 'a)|b', [{ kind: 'widget', from: 1, to: 2, text: 'pic' }]],
  ["the left arrow over an accent after a bold's end", `**a**${ACUTE}|b`, LEFT, `**a|**${ACUTE}b`],
  ["the right arrow over an accent after a bold's end", `**a|**${ACUTE}b`, RIGHT, `**a**${ACUTE}|b`],
  ['the left arrow over a flag after a hidden half of one', 'a🇫🇩🇪|', LEFT, 'a|🇫🇩🇪', [hide(1, 3)]],
  ["Ctrl+T after an accent after a bold's end", `**a**${ACUTE}|b`, SWAP, `**a**${ACUTE}|b`],
  ['Ctrl+T after an accent after a widget', `a)${ACUTE}|b`, SWAP, `a)${ACUTE}|b`, [{ kind: 'widget', from: 1, to: 2, text: 'pic' }]],
  ['Ctrl+T before a character whose accent is after hidden text', `ab|e**${ACUTE}`, SWAP, `aeb|**${ACUTE}`, [hide(3, 5)]],
]

describe('a character joined to hidden text beside it', () => {
  it.each(CASES)('%s', async (_what, written, key, after, marks) => {
    const it = await at(written, marks)
    await it.press(key)
    expect(it.now()).toBe(after)
  })
})

// Characters as the page draws them: each stretch between two edges of hidden ranges and widgets read on its own, by the
// language's own segmenter, and a widget as one
type Seen = { from: number, to: number }
function seenIn(text: string, cuts: readonly number[], kinds: readonly string[]): Seen[] {
  const out: Seen[] = []
  kinds.forEach((kind, i) => {
    const [from, to] = [cuts[i], cuts[i + 1]]
    if (kind === 'widget') out.push({ from, to })
    if (kind !== 'seen') return
    for (const { index, segment } of new Intl.Segmenter().segment(text.slice(from, to))) {
      const last = out.at(-1)
      const end = from + index + segment.length
      // CodeMirror joins a joiner to anything after it, where the segmenter does to a picture only
      if (index > 0 && last !== undefined && text.slice(last.from, last.to).endsWith(ZWJ)) last.to = end
      else out.push({ from: from + index, to: end })
    }
  })
  return out
}

const PARTS = ['a', 'b', ' ', 'e', ACUTE, ACUTE, ZWJ, VS16, '👨', '👩', '👍', '🏽', '🇩', '🇪', '🇫', '한']

describe('every key over random characters beside hidden text and widgets', () => {
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }

  it('takes, steps over and stops at what the human sees as one character', () => {
    let tried = 0
    for (let run = 0; run < 3000; run++) {
      const parts = Array.from({ length: 2 + random(8) }, () => PARTS[random(PARTS.length)])
      const text = parts.join('')
      let at = 0
      const places = parts.map(part => at += part.length)
      const cuts = [0, ...places.filter(place => place === text.length || random(3) === 0)]
      const kinds: string[] = []
      for (let i = 1; i < cuts.length; i++) kinds.push(['hide', 'widget', 'seen', 'seen'][random(kinds.at(-1) === 'seen' ? 2 : 4)])
      const marks = kinds.flatMap((kind, i): Mark[] => (kind === 'seen' ? [] : [kind === 'hide' ? { kind, from: cuts[i], to: cuts[i + 1] } : { kind: 'widget', from: cuts[i], to: cuts[i + 1], text: 'w' }]))
      const seen = seenIn(text, cuts, kinds)
      if (seen.length === 0) continue
      const by = [0, 1].map(owner => setMarks.of({ owner: `p${owner}`, set: 's', marks: marks.filter((_mark, i) => i % 2 === owner) }))
      const marked = EditorState.create({ doc: text, extensions: [pluginMarks, hiddenRules] }).update({ effects: by }).state
      const sets = [marked.field(pluginMarks).drawn.hidden]
      for (const caret of [0, ...seen.map(({ to }) => to)]) {
        const there = marked.update({ selection: { anchor: caret } }).state
        // Only where the caret may rest
        if (settle(there, sets) !== null) continue
        for (const forward of [false, true]) {
          const next = forward ? seen.find(({ from }) => from >= caret) : seen.findLast(({ to }) => to <= caret)
          const said = JSON.stringify({ text, cuts, kinds, caret, forward })
          tried++
          const spec = remove(there, sets, forward)
          expect(spec === null ? text : there.update(spec).state.doc.toString(), said).toBe(next === undefined ? text : text.slice(0, next.from) + text.slice(next.to))
          // A selection's end never rests before a widget that opens the line
          if (next === undefined || (next === seen[0] && marks.some(({ kind, from }) => kind === 'widget' && from === next.from))) continue
          const { head } = there.update(move(there, sets, forward, true)).state.selection.main
          const passed = (one: Seen) => (forward ? one.from >= caret && one.to <= head : one.to <= caret && one.from >= head)
          expect(seen.filter(passed), said).toEqual([next])
        }
      }
    }
    expect(tried).toBeGreaterThan(15_000)
  })
})
