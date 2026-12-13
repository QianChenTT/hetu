import { describe, expect, it } from 'vitest'
import {
  editorVerbs, FRONT_MS, frontEvent, frontWord, lineStyles, mark, markStyles, MAX_BINDINGS, MAX_MARKS, parseBridgeCall, refused, reply,
  verbNeeds,
} from '../api/editor.ts'

const call = (verb: string, args: unknown, id = 1) => JSON.stringify({ v: 1, kind: 'call', id, verb, args })

describe("the bridge's verbs", () => {
  it('names each verb with what it needs: a read of the note, ui.edit on it for an edit and a ui item', () => {
    expect(editorVerbs).toEqual([
      'editor.instances', 'editor.read', 'editor.decorate', 'editor.edit', 'editor.bind', 'editor.keystream', 'editor.viewports', 'editor.follow',
    ])
    expect(verbNeeds['editor.instances']).toEqual({ read: false, edit: false, ui: null })
    expect(verbNeeds['editor.read']).toEqual({ read: true, edit: false, ui: null })
    expect(verbNeeds['editor.decorate']).toEqual({ read: true, edit: false, ui: 'ui.decoration' })
    expect(verbNeeds['editor.edit']).toEqual({ read: true, edit: true, ui: null })
    expect(verbNeeds['editor.bind']).toEqual({ read: false, edit: false, ui: 'ui.command' })
    expect(verbNeeds['editor.keystream']).toEqual({ read: false, edit: false, ui: 'ui.keystream' })
    // The range goes only to a plugin that reads its note, checked at each send, so the ask needs nothing of its own
    expect(verbNeeds['editor.viewports']).toEqual({ read: false, edit: false, ui: null })
    // The note in front goes only to a plugin that reads it, checked at each word, so the ask names no note and needs no
    // ui item (D-899)
    expect(verbNeeds['editor.follow']).toEqual({ read: false, edit: false, ui: null })
  })

  it('is frozen, so a slip in the page or a host half changes nothing it decides', () => {
    expect(Object.isFrozen(verbNeeds)).toBe(true)
    expect(Object.isFrozen(verbNeeds['editor.edit'])).toBe(true)
    expect(Object.getPrototypeOf(verbNeeds)).toBe(null)
  })
})

describe('a mark', () => {
  it('takes a styled range, a hidden range, a widget of text and a line style', () => {
    expect(mark.safeParse({ kind: 'mark', from: 0, to: 4, style: 'strong' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'hide', from: 0, to: 2 }).success).toBe(true)
    expect(mark.safeParse({ kind: 'widget', from: 2, to: 2, text: '•' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'widget', from: 0, to: 3, text: '—' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'line', from: 0, style: 'h1' }).success).toBe(true)
  })

  it("takes a hidden range's element as a group and its edge as open or close", () => {
    const given = { kind: 'hide', from: 0, to: 2, group: 'bold0', edge: 'open' }
    expect(mark.safeParse(given).data).toEqual(given)
    expect(mark.safeParse({ kind: 'hide', from: 5, to: 7, edge: 'close' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'hide', from: 0, to: 2, group: 'g' }).success).toBe(true)
  })

  it("takes a styled range, a line style and a widget into an element's group, so its visible part is the element too", () => {
    for (const given of [
      { kind: 'mark', from: 0, to: 2, style: 'em', group: 'g' },
      { kind: 'line', from: 0, style: 'h1', group: 'g' },
      { kind: 'widget', from: 0, to: 1, text: '•', group: 'g' },
    ]) expect(mark.safeParse(given).data).toEqual(given)
  })

  it.each([
    ['an edge other than open or close', { kind: 'hide', from: 0, to: 2, edge: 'middle' }],
    ['a group that is no name', { kind: 'hide', from: 0, to: 2, group: 'a b' }],
    ['a group past 64 characters', { kind: 'hide', from: 0, to: 2, group: 'g'.repeat(65) }],
    ['a group on a line style that is no name', { kind: 'line', from: 0, style: 'h1', group: 'a b' }],
    ['an edge on a styled range', { kind: 'mark', from: 0, to: 2, style: 'em', edge: 'open' }],
    ['an edge on a widget', { kind: 'widget', from: 0, to: 1, text: '•', edge: 'open' }],
  ])('refuses %s', (_name, given) => {
    expect(mark.safeParse(given).success).toBe(false)
  })

  it('knows a fixed list of styles and no class or CSS of its own', () => {
    expect(markStyles).toEqual(['strong', 'em', 'strike', 'highlight', 'code', 'link', 'muted', 'error', 'warning', 'info'])
    expect(lineStyles).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote', 'codeblock', 'rule'])
    expect(mark.safeParse({ kind: 'mark', from: 0, to: 4, style: 'red' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'mark', from: 0, to: 4, style: 'strong', class: 'x' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'line', from: 0, style: 'strong' }).success).toBe(false)
  })

  it.each([
    ['a negative position', { kind: 'hide', from: -1, to: 2 }],
    ['to before from', { kind: 'mark', from: 5, to: 2, style: 'em' }],
    ['an empty styled range', { kind: 'mark', from: 2, to: 2, style: 'em' }],
    ['an empty hidden range', { kind: 'hide', from: 2, to: 2 }],
    ['a fraction', { kind: 'hide', from: 0.5, to: 2 }],
    ['a widget with a bidi control', { kind: 'widget', from: 0, to: 0, text: `a${String.fromCodePoint(0x202e)}b` }],
    ['a widget with no text', { kind: 'widget', from: 0, to: 0, text: '' }],
    ['a widget past 200 characters', { kind: 'widget', from: 0, to: 0, text: 'x'.repeat(201) }],
  ])('refuses %s', (_name, given) => {
    expect(mark.safeParse(given).success).toBe(false)
  })
})

describe('a call on the bridge', () => {
  it('reads each verb with its args', () => {
    expect(parseBridgeCall(call('editor.instances', undefined))).toEqual({ v: 1, kind: 'call', id: 1, verb: 'editor.instances' })
    expect(parseBridgeCall(call('editor.read', { instance: 'n1' }))?.verb).toBe('editor.read')
    const marks = [{ kind: 'hide', from: 0, to: 2 }]
    expect(parseBridgeCall(call('editor.decorate', { instance: 'n1', version: 3, set: 'spelling', marks }))?.args)
      .toEqual({ instance: 'n1', version: 3, set: 'spelling', marks })
    expect(parseBridgeCall(call('editor.edit', { instance: 'n1', version: 0, changes: [3, [0, 'x'], 2, [1]] }))?.verb).toBe('editor.edit')
    expect(parseBridgeCall(call('editor.edit', { instance: 'n1', version: 0, changes: [3], selection: { anchor: 3, head: 3 } }))?.args)
      .toEqual({ instance: 'n1', version: 0, changes: [3], selection: { anchor: 3, head: 3 } })
    expect(parseBridgeCall(call('editor.bind', { bindings: [{ key: 'Mod-Shift-k', command: 'kill' }] }))?.verb).toBe('editor.bind')
    expect(parseBridgeCall(call('editor.keystream', { on: true }))?.verb).toBe('editor.keystream')
    expect(parseBridgeCall(call('editor.viewports', { on: false }))?.args).toEqual({ on: false })
    expect(parseBridgeCall(call('editor.follow', { on: true }))?.args).toEqual({ on: true })
    expect(parseBridgeCall(call('editor.follow', { on: false }))?.verb).toBe('editor.follow')
  })

  it.each([
    ['text that is no JSON', '{'],
    ['a __proto__ key', '{"v":1,"kind":"call","id":1,"verb":"editor.read","args":{"instance":"n1","__proto__":{"x":1}}}'],
    ['an unknown verb', call('editor.open', { path: 'a.md' })],
    ['a core action', call('core.status', undefined)],
    ['an id of 0', call('editor.read', { instance: 'n1' }, 0)],
    ['an instance id outside the grammar', call('editor.read', { instance: '../a' })],
    ['an extra field', call('editor.read', { instance: 'n1', path: 'a.md' })],
    ['5,001 marks', call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: Array.from({ length: MAX_MARKS + 1 }, () => ({ kind: 'hide', from: 0, to: 1 })) })],
    ['a set name outside the grammar', call('editor.decorate', { instance: 'n1', version: 0, set: 'a b', marks: [] })],
    ['a cursor with a field past anchor and head', call('editor.edit', { instance: 'n1', version: 0, changes: [3], selection: { anchor: 3, head: 3, goal: 1 } })],
    ['a change list that is no change set', call('editor.edit', { instance: 'n1', version: 0, changes: [[0, 1]] })],
    ['a change list as text', call('editor.edit', { instance: 'n1', version: 0, changes: 'abc' })],
    ['a negative version', call('editor.edit', { instance: 'n1', version: -1, changes: [1] })],
    ['a binding naming no command', call('editor.bind', { bindings: [{ key: 'Mod-k' }] })],
    ['a binding on no key', call('editor.bind', { bindings: [{ key: 'Mod-', command: 'kill' }] })],
    ['a binding on a bare letter', call('editor.bind', { bindings: [{ key: 'k', command: 'kill' }] })],
    ['a binding with Shift alone', call('editor.bind', { bindings: [{ key: 'Shift-k', command: 'kill' }] })],
    ['65 bindings', call('editor.bind', { bindings: Array.from({ length: MAX_BINDINGS + 1 }, () => ({ key: 'Mod-k', command: 'kill' })) })],
    ['a key stream switch that is no boolean', call('editor.keystream', { on: 'yes' })],
    ['a viewport switch that is no boolean', call('editor.viewports', { on: 1 })],
    ['a viewport switch naming a note', call('editor.viewports', { on: true, instance: 'n1' })],
    ['a follow switch that is no boolean', call('editor.follow', { on: 'yes' })],
    ['a follow switch naming a note', call('editor.follow', { on: true, instance: 'n1' })],
    ['a follow with no args', call('editor.follow', undefined)],
  ])('answers null for %s', (_name, text) => {
    expect(parseBridgeCall(text)).toBe(null)
  })
})

describe('what the drawer sends back', () => {
  it('answers a call with its result or a refusal code, never text', () => {
    expect(reply(4, { version: 2 })).toEqual({ v: 1, kind: 'reply', id: 4, ok: true, result: { version: 2 } })
    expect(refused(4, 'stale')).toEqual({ v: 1, kind: 'reply', id: 4, ok: false, refusal: { code: 'stale' } })
  })
})

// The note in front as one plugin may know it, the answer to editor.follow and what editor.front carries (D-899)
describe('the note in front', () => {
  const head = { v: 1, kind: 'event', topic: 'editor.front' }

  it('names an open note by its instance and path, or none', () => {
    expect(frontWord.parse({ seq: 1, note: null })).toEqual({ seq: 1, note: null })
    expect(frontWord.parse({ seq: 3, note: { instance: 'n1', path: 'notes/a.md' } })).toEqual({ seq: 3, note: { instance: 'n1', path: 'notes/a.md' } })
    expect(frontEvent.parse({ ...head, seq: 1, note: { instance: 'n2', path: 'b.md' } }).note).toEqual({ instance: 'n2', path: 'b.md' })
    expect(frontEvent.parse({ ...head, seq: 2, note: null }).note).toBe(null)
  })

  it('holds a word to one in 50 ms per plugin', () => {
    expect(FRONT_MS).toBe(50)
  })

  it.each([
    ['a zero seq, since seq counts from 1', { seq: 0, note: null }],
    ['a negative seq', { seq: -1, note: null }],
    ['a fractional seq', { seq: 1.5, note: null }],
    ['a seq as text', { seq: '1', note: null }],
    ['no seq', { note: null }],
    ['no note', { seq: 1 }],
    ['a field past seq and note', { seq: 1, note: null, reason: 'closed' }],
    ['a note with a field past instance and path', { seq: 1, note: { instance: 'n1', path: 'a.md', version: 2 } }],
    ['a note with no path', { seq: 1, note: { instance: 'n1' } }],
    ['an instance id outside the grammar', { seq: 1, note: { instance: '../a', path: 'a.md' } }],
    ['a path with a dot segment', { seq: 1, note: { instance: 'n1', path: '../a.md' } }],
    ['an absolute path', { seq: 1, note: { instance: 'n1', path: '/etc/a.md' } }],
    ['an empty path', { seq: 1, note: { instance: 'n1', path: '' } }],
    ['a path with a NUL', { seq: 1, note: { instance: 'n1', path: 'a\u0000b.md' } }],
    ['a path with a backslash', { seq: 1, note: { instance: 'n1', path: 'a\\b.md' } }],
    ['a path with a lone surrogate', { seq: 1, note: { instance: 'n1', path: 'a\ud800.md' } }],
  ])('refuses %s', (_name, given) => {
    expect(frontWord.safeParse(given).success).toBe(false)
    expect(frontEvent.safeParse({ ...head, ...given }).success).toBe(false)
  })

  it.each([
    ['another topic', { ...head, topic: 'editor.opened', seq: 1, note: null }],
    ['another kind', { ...head, kind: 'reply', seq: 1, note: null }],
    ['another version', { ...head, v: 2, seq: 1, note: null }],
    ['an instance beside the note', { ...head, seq: 1, note: null, instance: 'n1' }],
  ])('refuses an event with %s', (_name, given) => {
    expect(frontEvent.safeParse(given).success).toBe(false)
  })
})
