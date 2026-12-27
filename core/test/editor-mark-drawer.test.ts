import { describe, expect, it } from 'vitest'
import { type Mark, MARKS_PER_SECOND, MAX_MARKS } from '../api/editor.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { fakeCore, settle as turns } from './editor-fakes.ts'

// What the drawer asks of a decorate call with marks that are a range alone, which its own parse then draws or not

const GRID = '| a | b |\n|---|---|\n| c | d |'
const TASK = '- [ ] one and others'

// A drawer with one note of this text and a plugin with this reach on it
function plugin(text: string, reach: { read: boolean, verbs: string[] }) {
  const set: Mark[][] = []
  const instance: Instance = {
    id: 'n1', path: 'a.md', versions: new Versions(text.length), text: () => text, selection: () => [{ anchor: 0, head: 0 }], composing: () => false, apply() {},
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

describe('a decorate call with table or task marks', () => {
  // end is where the one table or task of the text ends
  it.each([
    { kind: 'table', text: GRID, end: GRID.length },
    { kind: 'task', text: TASK, end: 6 },
  ] as const)('needs ui.decoration and a read of the note and answers the same for a $kind, for none and past the text', async ({ kind, text, end }) => {
    const at = (from: number, to: number): Mark => ({ kind, from, to })
    for (const reach of [{ read: true, verbs: [] }, { read: false, verbs: ['ui.decoration'] }]) {
      const { set, decorate } = plugin(text, reach)
      expect(await decorate([at(0, end)])).toBe('not-granted')
      expect(set).toEqual([])
    }
    const { decorate } = plugin(text, { read: true, verbs: ['ui.decoration'] })
    for (const marks of [[at(0, end)], [at(0, 5)], [at(7, 12)], [at(0, text.length)], [at(0, 900)]]) expect(await decorate(marks)).toBe(null)
  })

  // The drawer counts marks by number and never by kind, so one kind says it for both
  it('counts toward the marks a note holds and a second draws', async () => {
    const { decorate } = plugin(TASK, { read: true, verbs: ['ui.decoration'] })
    const many = (n: number) => Array.from({ length: n }, (): Mark => ({ kind: 'task', from: 0, to: 6 }))
    expect(await decorate(many(MAX_MARKS + 1))).toBe('invalid')
    for (let spent = 0; spent < MARKS_PER_SECOND; spent += MAX_MARKS) expect(await decorate(many(MAX_MARKS))).toBe(null)
    expect(await decorate(many(1))).toBe('throttled')
  })
})
