import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, Text } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Mark, mark, MARKS_PER_SECOND, MAX_MARKS } from '../api/editor.ts'
import { parseDrawerCall } from '../api/ui.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { hiddenBy, pluginMarks, revealClick, setMarks } from '../frontend/editor/editor.ts'
import { move, remove, settle } from '../frontend/editor/hidden-rules.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { carryFrontmatter, frontmatterEnd, markdownSupport, noteParser, taskAt } from '../frontend/editor/markdown.ts'
import { drawMarks } from '../frontend/editor/marks.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { fakeCore, settle as turns } from './editor-fakes.ts'

// The task mark: a range alone, drawn as a box only where the drawer's own parse finds a task's marker at exactly that
// range, the box read from the text

// The clock stands still, so a parse never runs out of the 20 ms CodeMirror gives one after a change. On a busy machine it
// would stop short of a box and a test would read a box missing. The tests of a long text take the real clock and finish
// the parse themselves
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(0))
afterEach(() => void vi.restoreAllMocks())
const realClock = () => void vi.restoreAllMocks()

const task = (from: number, to: number): Mark => ({ kind: 'task', from, to })

// A task mark for each line holding a box, as a plugin would find them, whether or not they are tasks
function marksOf(text: string): Mark[] {
  const marks: Mark[] = []
  let at = 0
  for (const line of text.split('\n')) {
    const found = /(?:[-*+]|\d+[.)])[ \t]+\[.\][ \t]/.exec(line)
    if (found !== null) marks.push(task(at + found.index, at + found.index + found[0].length))
    at += line.length + 1
  }
  return marks
}

// Every range of a text as a task mark
function everyRange(text: string): Mark[] {
  const marks: Mark[] = []
  for (let from = 0; from < text.length; from++) for (let to = from + 1; to <= text.length; to++) marks.push(task(from, to))
  return marks
}

function note(text: string, marks: Mark[], head = 0): EditorState {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks] })
  return state.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }), selection: { anchor: head } }).state
}

type Box = { from: number, to: number, checked: boolean }
function boxesIn(hidden: DecorationSet, length: number): Box[] {
  const out: Box[] = []
  hidden.between(0, length, (from, to, value) => {
    if (value.spec.task === true) out.push({ from, to, checked: (value.spec.widget as { checked: boolean }).checked })
  })
  return out
}
const boxes = (state: EditorState) => boxesIn(state.field(pluginMarks).drawn.hidden, state.doc.length)
const drawnIn = (text: string, marks = marksOf(text)) => boxesIn(drawMarks(marks, Text.of(text.split('\n')), noteParser.parse(text)).hidden, text.length)

describe("a task mark's shape", () => {
  it('takes a range and nothing else', () => {
    expect(mark.safeParse({ kind: 'task', from: 2, to: 8 }).success).toBe(true)
    for (const more of [{ group: 'g' }, { id: 'a' }, { text: '☑' }, { checked: true }, { style: 'strong' }, { forms: ['a', 'b'] }]) {
      expect(mark.safeParse({ kind: 'task', from: 2, to: 8, ...more }).success, JSON.stringify(more)).toBe(false)
    }
    for (const [from, to] of [[3, 3], [4, 3], [-1, 3]]) expect(mark.safeParse({ kind: 'task', from, to }).success).toBe(false)
  })

  it('comes in a decorate call the drawer reads', () => {
    const text = JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks: [task(0, 6)] } })
    expect(parseDrawerCall(text)).toMatchObject({ args: { marks: [{ kind: 'task', from: 0, to: 6 }] } })
  })
})

describe('where a task mark draws', () => {
  it('is an item\'s marker and box, bulleted or numbered, nested, in a quote and with nothing after it, checked as the text says', () => {
    const text = '- [ ] a\n* [x] b\n+ [X] c\n\n1. [ ] d\n   - [x] e\n\n> - [ ] f\n> > 2) [x] g\n\n- - [ ] h\n-   [ ] i\n- [ ] '
    expect(drawnIn(text).map(box => [text.slice(box.from, box.to), box.checked])).toEqual([
      ['- [ ] ', false], ['* [x] ', true], ['+ [X] ', true], ['1. [ ] ', false], ['- [x] ', true], ['- [ ] ', false], ['2) [x] ', true], ['- [ ] ', false],
      ['-   [ ] ', false], ['- [ ] ', false],
    ])
  })

  it('is nothing that only looks like one nor a task whose box is not beside its item\'s marker', () => {
    const texts = [
      'text - [ ] a', '[ ] a', '- [y] a', '- [ ]a', '- [ ]', '\\- [ ] a', '- \\[ ] a', '# - [ ] a', '`- [ ] a`', '<!--\n- [ ] a\n-->', '- text [ ] a',
      '```\n- [ ] a\n```', '    - [ ] a', '- a\n\n      - [ ] code', '~~~md\n- [x] a', '-\n  [ ] a', '- one\n\n  [ ] a',
    ]
    for (const text of texts) expect(drawnIn(text, everyRange(text)), JSON.stringify(text)).toEqual([])
  })

  it('is not frontmatter, which ends at its second --- and is none when it has no end or no first line', () => {
    const closed = '---\ntodo:\n- [ ] a\n---\n\n- [ ] b'
    expect(drawnIn(closed).map(box => box.from)).toEqual([closed.lastIndexOf('- [')])
    expect(drawnIn('---\n\n- [ ] a')).toHaveLength(1)
    expect(drawnIn('text\n\n---\n\n- [ ] a\n\n---')).toHaveLength(1)
  })

  it('is that range exactly, no wider, shorter or moved one, the whole line or the whole note', () => {
    const text = 'words\n\n- [ ] buy [milk](m.md)\n- [x] done'
    expect(drawnIn(text, everyRange(text)).map(box => text.slice(box.from, box.to))).toEqual(['- [ ] ', '- [x] '])
    expect(drawnIn(text, [task(7, 999), task(400, 406)])).toEqual([])
  })

  it('is drawn once for marks of two plugins or two sets on one task', () => {
    const made = EditorState.create({ doc: '- [ ] a', extensions: [markdownSupport(), pluginMarks] })
    const owners = [['a', 's'], ['a', 't'], ['b', 's']] as const
    const state = made.update({ effects: owners.map(([owner, set]) => setMarks.of({ owner, set, marks: [task(0, 6), task(0, 6)] })) }).state
    expect(boxes(state)).toEqual([{ from: 0, to: 6, checked: false }])
  })

  it('is drawn from a tree its caller always names', () => {
    expect(drawMarks).toHaveLength(3)
  })

  it('is a widget CodeMirror hears the clicks of', () => {
    const widgets: { ignoreEvent(event: Event): boolean }[] = []
    drawMarks([task(0, 6)], Text.of(['- [x] a']), noteParser.parse('- [x] a')).hidden.between(0, 7, (_from, _to, value) => void widgets.push(value.spec.widget as never))
    expect(widgets.map(widget => widget.ignoreEvent({} as Event))).toEqual([false])
  })
})

describe('a task mark as the text changes', () => {
  const text = 'top\n- [ ] one\n- [x] two'
  const marked = () => note(text, marksOf(text))

  it('moves with its task and reads the box again on each change', () => {
    let state = marked()
    expect(boxes(state)).toEqual([{ from: 4, to: 10, checked: false }, { from: 14, to: 20, checked: true }])
    state = state.update({ changes: { from: 0, insert: 'ab ' } }).state
    expect(boxes(state).map(box => box.from)).toEqual([7, 17])
    state = state.update({ changes: { from: 10, to: 11, insert: 'x' } }).state
    expect(boxes(state).map(box => box.checked)).toEqual([true, true])
  })

  it('draws nothing once its task is none and draws again once it is', () => {
    let state = marked()
    state = state.update({ changes: { from: 3, insert: '\n```' } }).state
    expect(boxes(state)).toEqual([])
    state = state.update({ changes: { from: 3, to: 7 } }).state
    expect(boxes(state)).toHaveLength(2)
    expect(boxes(state.update({ changes: { from: 7, to: 8 } }).state).map(box => box.from)).toEqual([13])
    expect(boxes(state.update({ changes: { from: 4, to: 10 } }).state).map(box => box.from)).toEqual([8])
  })

  it('draws a box past where the first parse reached once the parse gets there', () => {
    realClock()
    const long = `${'a line of words\n\n'.repeat(60_000)}- [ ] far`
    const at = long.length - 9
    const state = note(long, [task(at, at + 6)])
    expect(boxes(state)).toEqual([])
    ensureSyntaxTree(state, long.length, 10_000)
    // The next state takes the tree the parse has now, with no change to the text
    expect(boxes(state.update({ selection: { anchor: 1 } }).state)).toHaveLength(1)
  })

  it('has the marks drawn again for a parse gone further only when one is a task mark', () => {
    realClock()
    const long = 'a line of words\n\n'.repeat(60_000)
    const others: Mark[] = [{ kind: 'mark', from: 0, to: 3, style: 'strong' }, { kind: 'hide', from: 5, to: 6 }]
    for (const [marks, again] of [[others, false], [[...others, task(40, 46)], true]] as const) {
      const state = note(long, [...marks])
      const before = state.field(pluginMarks)
      ensureSyntaxTree(state, long.length, 10_000)
      expect(state.update({ selection: { anchor: 1 } }).state.field(pluginMarks) !== before, String(again)).toBe(again)
    }
  })

  it('is mapped from the version it was made for and left out past the text', () => {
    expect(new Versions(7).mapMarks([task(0, 6), task(2, 90)], 0)).toEqual([task(0, 6)])
  })

  it('names no plugin for a change to its text, which hetu drew the box from', () => {
    const state = marked()
    const tr = state.update({ changes: { from: 4, to: 10 } })
    expect(hiddenBy(state.field(pluginMarks).owned, tr.changes)).toEqual([])
    const hidden = state.update({ effects: setMarks.of({ owner: 'other', set: 's', marks: [{ kind: 'hide', from: 7, to: 8 }] }) }).state
    expect(hiddenBy(hidden.field(pluginMarks).owned, hidden.update({ changes: { from: 7, to: 8, insert: 'x' } }).changes)).toEqual(['other'])
  })

  it('draws 500 boxes, a change taking under 100 ms', () => {
    realClock()
    const many = Array.from({ length: 500 }, (_, i) => `- [${i % 2 === 0 ? ' ' : 'x'}] item ${i}`).join('\n')
    let state = note(many, marksOf(many))
    ensureSyntaxTree(state, state.doc.length, 5000)
    state = state.update({ changes: { from: 8, insert: 'z' } }).state
    const started = performance.now()
    for (let i = 0; i < 10; i++) state = state.update({ changes: { from: 8, insert: 'z' } }).state
    expect((performance.now() - started) / 10).toBeLessThan(100)
    // The boxes are counted outside the timed changes, on a state whose syntax tree is complete. The parse after a change runs
    // on a clock budget, so on a busy runner the tree after the last change can stop short of a box and the count comes up short
    ensureSyntaxTree(state, state.doc.length, 10_000)
    expect(boxes(state.update({ selection: { anchor: 1 } }).state)).toHaveLength(500)
  })
})

describe('the caret beside a box', () => {
  const text = 'top\n- [ ] one\n  - [x] two\n> - [ ] three\n- - [ ] four'
  const sets = (state: EditorState) => [state.field(pluginMarks).drawn.hidden]
  const settled = (state: EditorState) => {
    const selection = settle(state, sets(state))
    return selection === null ? state : state.update({ selection }).state
  }
  const head = (state: EditorState) => state.selection.main.head
  const step = (state: EditorState, forward: boolean) => settled(state.update(move(state, sets(state), forward, false)).state)

  it('rests after it at a line\'s start, nested and in a quote, so what is typed there stays in the task', () => {
    for (const word of ['one', 'two', 'three', 'four']) {
      const after = text.indexOf(word)
      for (const pos of [after - 6, after]) {
        const state = settled(note(text, marksOf(text), pos))
        expect(head(state), word).toBe(after)
        expect(boxes(state.update({ changes: { from: head(state), insert: 'Z' } }).state), word).toHaveLength(4)
      }
    }
  })

  it('steps over it with the arrows both ways', () => {
    for (const word of ['one', 'two', 'three', 'four']) {
      const back = step(note(text, marksOf(text), text.indexOf(word)), false)
      expect(head(back), word).toBe(text.indexOf(word) - 7)
      expect(head(step(back, true)), word).toBe(text.indexOf(word))
    }
  })

  it('is taken whole by Backspace', () => {
    const state = note(text, marksOf(text), text.indexOf('two'))
    expect(state.update(remove(state, sets(state), false)!).state.doc.line(3).text).toBe('  two')
  })
})

describe('an Alt+click on a box', () => {
  const text = '- [ ] one\n- [x] two'

  it('shows its text alone until no cursor is in it, whatever any plugin sends then', () => {
    const start = note(text, marksOf(text))
    let state = start.update(revealClick(start, 6, { from: 0, to: 6 })!).state
    expect(boxes(state).map(box => box.from)).toEqual([10])
    expect(state.selection.main.head).toBe(6)
    state = state.update({ effects: setMarks.of({ owner: 'other', set: 's', marks: marksOf(text) }) }).state
    expect(boxes(state).map(box => box.from)).toEqual([10])
    state = state.update({ changes: { from: 3, to: 4 } }).state
    state = state.update({ changes: { from: 3, insert: 'x' } }).state
    expect(boxes(state).map(box => box.from)).toEqual([10])
    expect(boxes(state.update({ selection: { anchor: 8 } }).state).map(box => [box.from, box.checked])).toEqual([[0, true], [10, true]])
  })

  it('shows nothing with no box under it and no group there', () => {
    expect(revealClick(note(text, marksOf(text)), 6, null)).toBe(null)
    expect(revealClick(note(text, marksOf(text)), 6)).toBe(null)
  })
})

describe('taskAt', () => {
  it('answers the marker\'s range, the place of its one character and whether it is checked', () => {
    const doc = Text.of(['1. [x] a'])
    const tree = noteParser.parse('1. [x] a')
    expect(taskAt(tree, doc, 0)).toEqual({ from: 0, to: 7, at: 4, checked: true })
    expect(taskAt(tree, doc, 1)).toBe(null)
    expect(taskAt(tree, doc, 99)).toBe(null)
  })

  it('finds frontmatter\'s end carried through a change as a fresh read of the text finds it', () => {
    const starts = ['---\na\n---\n- [ ] b\n---\nc', '---\na\n- [ ] b\nc', 'x\n---\n- [ ] b\n---', '---\n---\n- [ ] b', '--- \na\n--\n- [ ] b', '---', '']
    const inserts = ['', '-', '---', '\n', '\n---\n', 'z', '---\n']
    for (const start of starts) {
      for (let from = 0; from <= start.length; from++) {
        for (let to = from; to <= Math.min(start.length, from + 5); to++) {
          for (const insert of inserts) {
            const state = EditorState.create({ doc: start })
            frontmatterEnd(state.doc)
            const tr = state.update({ changes: { from, to, insert } })
            carryFrontmatter(state.doc, tr.newDoc, tr.changes)
            expect(frontmatterEnd(tr.newDoc), JSON.stringify([start, from, to, insert])).toBe(frontmatterEnd(Text.of(tr.newDoc.toString().split('\n'))))
          }
        }
      }
    }
  })

  it('finds no frontmatter in 1 MB after a first --- without reading it all again on each key', () => {
    let state = EditorState.create({ doc: `---\n${'a\n'.repeat(500_000)}` })
    frontmatterEnd(state.doc)
    const costs: number[] = []
    for (let i = 0; i < 20; i++) {
      const tr = state.update({ changes: { from: 500, insert: 'z' } })
      const { newDoc } = tr
      const started = performance.now()
      carryFrontmatter(state.doc, newDoc, tr.changes)
      expect(frontmatterEnd(newDoc)).toBe(-1)
      costs.push(performance.now() - started)
      state = tr.state
    }
    expect(costs.sort((a, b) => a - b)[10]).toBeLessThan(1)
  })
})

describe('a decorate call with task marks', () => {
  // A drawer with one note of 20 characters and a plugin with this reach on it
  function plugin(reach: { read: boolean, verbs: string[] }) {
    const set: Mark[][] = []
    const instance: Instance = {
      id: 'n1', path: 'a.md', versions: new Versions(20), text: () => '- [ ] one and others', selection: () => [{ anchor: 0, head: 0 }], composing: () => false, apply() {},
      setMarks: (_owner, _set, marks) => void set.push(marks), clearMarks() {},
    }
    const core = fakeCore({
      'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
      'gate.reach': () => ({ ok: true, result: { edit: false, uiRead: false, list: false, ...reach } }),
    })
    const coreLink = new CoreLink(core.bridge)
    coreLink.start()
    const drawer = new Drawer(coreLink, () => [instance], () => {}, { clock: () => 0 })
    const sent: { kind: string, id: number, ok: boolean, refusal?: { code: string } }[] = []
    const port: PortLike = { onmessage: null, postMessage: message => void sent.push(JSON.parse(message as string)), close() {} }
    drawer.connect('alpha', 1, port)
    let id = 0
    const decorate = async (marks: Mark[]) => {
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: ++id, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } }) })
      for (let i = 0; i < 3; i++) await turns()
      const answer = sent.find(message => message.kind === 'reply' && message.id === id)
      return answer?.ok === true ? null : answer?.refusal?.code
    }
    return { set, decorate }
  }
  const many = (n: number) => Array.from({ length: n }, () => task(0, 6))

  it('needs ui.decoration and a read of the note and answers the same for a task, for none and past the text', async () => {
    for (const reach of [{ read: true, verbs: [] }, { read: false, verbs: ['ui.decoration'] }]) {
      const { set, decorate } = plugin(reach)
      expect(await decorate([task(0, 6)])).toBe('not-granted')
      expect(set).toEqual([])
    }
    const { decorate } = plugin({ read: true, verbs: ['ui.decoration'] })
    for (const marks of [[task(0, 6)], [task(0, 5)], [task(7, 12)], [task(0, 20)], [task(0, 900)]]) expect(await decorate(marks)).toBe(null)
  })

  it('counts toward the marks a note holds and a second draws', async () => {
    const { decorate } = plugin({ read: true, verbs: ['ui.decoration'] })
    expect(await decorate(many(MAX_MARKS + 1))).toBe('invalid')
    for (let spent = 0; spent < MARKS_PER_SECOND; spent += MAX_MARKS) expect(await decorate(many(MAX_MARKS))).toBe(null)
    expect(await decorate(many(1))).toBe('throttled')
  })
})
