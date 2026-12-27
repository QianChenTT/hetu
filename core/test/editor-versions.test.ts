import { ChangeSet, EditorState, MapMode, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { MAX_KEPT_VERSIONS, type Mark } from '../api/editor.ts'
import { Versions } from '../frontend/editor/versions.ts'

// A note typed into: each change made against the text as it is, kept in versions as the editor keeps them
function typing(text: string) {
  let doc = Text.of(text.split('\n'))
  const versions = new Versions(doc.length)
  return {
    versions,
    // Inserts at a place in the text as it is now
    insert(from: number, insert: string) {
      const changes = ChangeSet.of({ from, insert }, doc.length)
      doc = changes.apply(doc)
      versions.push(changes)
    },
    remove(from: number, to: number) {
      const changes = ChangeSet.of({ from, to }, doc.length)
      doc = changes.apply(doc)
      versions.push(changes)
    },
    apply(changes: ChangeSet) {
      doc = changes.apply(doc)
      versions.push(changes)
    },
    text: () => doc.toString(),
    slice: (from: number, to: number) => doc.sliceString(from, to),
  }
}

const strong = (from: number, to: number): Mark => ({ kind: 'mark', from, to, style: 'strong' })

describe('versions', () => {
  it('counts each change from 0', () => {
    const note = typing('hello')
    expect(note.versions.version).toBe(0)
    note.insert(5, '!')
    note.insert(0, '>')
    expect(note.versions.version).toBe(2)
  })

  it('refuses a change made against another length, which would map nothing right', () => {
    const versions = new Versions(5)
    expect(() => versions.push(ChangeSet.of({ from: 0, insert: 'x' }, 6))).toThrow()
  })

  it('gives the changes since a version, nothing for one newer than now and none past what it keeps', () => {
    const note = typing('hello')
    note.insert(5, ' world')
    expect(note.versions.since(1)?.empty).toBe(true)
    expect(note.versions.since(0)?.length).toBe(5)
    expect(note.versions.since(2)).toBe(null)
    expect(note.versions.since(-1)).toBe(null)
    for (let i = 0; i < MAX_KEPT_VERSIONS; i++) note.insert(0, 'x')
    expect(note.versions.since(0)).toBe(null)
    expect(note.versions.since(1)?.length).toBe(11)
  })
})

describe('a late mark', () => {
  it('lands on the text it was made for after inserts before it and inside it', () => {
    const note = typing('hello world')
    // Made for version 0 on "world"
    const made = strong(6, 11)
    note.insert(0, 'oh ')
    note.insert(0, '> ')
    // "> oh hello world" with world at 11
    note.insert(13, '-')
    const [mapped] = note.versions.mapMarks([made], 0)!
    expect(mapped.kind).toBe('mark')
    const { from, to } = mapped as { from: number, to: number }
    expect(note.slice(from, to)).toBe('wo-rld')
  })

  it('drops a mark whose text was deleted and keeps the rest', () => {
    const note = typing('one two three')
    const marks = [strong(0, 3), strong(4, 7), { kind: 'hide', from: 8, to: 13 } as Mark]
    note.remove(3, 8)
    const mapped = note.versions.mapMarks(marks, 0)!
    expect(mapped.map(m => note.slice(m.from, 'to' in m ? m.to : m.from))).toEqual(['one', 'three'])
  })

  it('keeps a point widget at its place and a line style on its line', () => {
    const note = typing('a\nb')
    const marks: Mark[] = [{ kind: 'widget', from: 2, to: 2, text: '•' }, { kind: 'line', from: 2, style: 'h1' }]
    note.insert(0, 'zz\n')
    const mapped = note.versions.mapMarks(marks, 0)!
    expect(mapped).toEqual([{ kind: 'widget', from: 5, to: 5, text: '•' }, { kind: 'line', from: 5, style: 'h1' }])
  })

  it('answers null for marks made for a version it no longer keeps or one not made yet', () => {
    const note = typing('abc')
    for (let i = 0; i <= MAX_KEPT_VERSIONS; i++) note.insert(0, 'x')
    expect(note.versions.mapMarks([strong(0, 1)], 0)).toBe(null)
    expect(note.versions.mapMarks([strong(0, 1)], note.versions.version + 1)).toBe(null)
  })

  it('drops a mark reaching past the text it was made for', () => {
    const note = typing('abc')
    expect(note.versions.mapMarks([strong(1, 9)], 0)).toEqual([])
  })
})

describe('a stale edit', () => {
  it('applies as it is when made for the version now', () => {
    const note = typing('abc')
    const edit = ChangeSet.of({ from: 3, insert: '!' }, 3)
    const rebased = note.versions.rebase(edit, 0)
    expect(rebased).not.toBe('stale')
    note.apply(rebased as ChangeSet)
    expect(note.text()).toBe('abc!')
  })

  it('is mapped through the human typing elsewhere since its version', () => {
    const note = typing('first line\nsecond line')
    // The plugin read version 0 and fixes "second" while the human types at the top
    const edit = ChangeSet.of({ from: 11, to: 17, insert: 'Second' }, note.text().length)
    note.insert(0, 'typed ')
    note.insert(6, 'more ')
    const rebased = note.versions.rebase(edit, 0)
    expect(rebased).not.toBe('stale')
    note.apply(rebased as ChangeSet)
    expect(note.text()).toBe('typed more first line\nSecond line')
  })

  it('answers stale when it touches text changed since', () => {
    const note = typing('first line\nsecond line')
    const edit = ChangeSet.of({ from: 11, to: 17, insert: 'Second' }, note.text().length)
    note.insert(14, 'x')
    expect(note.versions.rebase(edit, 0)).toBe('stale')
  })

  it("answers stale for an emptied run's markers taken away after the human typed between them", () => {
    const note = typing('a **b** c')
    note.remove(4, 5)
    const edit = ChangeSet.of([{ from: 2, to: 4 }, { from: 4, to: 6 }], note.text().length)
    note.insert(4, 'x')
    expect(note.versions.rebase(edit, 1)).toBe('stale')
    expect(note.text()).toBe('a **x** c')
  })

  it('answers stale when its length is not the length at its version', () => {
    const note = typing('abc')
    note.insert(0, 'x')
    expect(note.versions.rebase(ChangeSet.of({ from: 0, insert: '!' }, 4), 0)).toBe('stale')
  })

  it('answers stale for a version it no longer keeps or one not made yet', () => {
    const note = typing('abc')
    for (let i = 0; i <= MAX_KEPT_VERSIONS; i++) note.insert(0, 'x')
    expect(note.versions.rebase(ChangeSet.of({ from: 0, insert: '!' }, 3), 0)).toBe('stale')
    expect(note.versions.rebase(ChangeSet.empty(note.text().length), note.versions.version + 1)).toBe('stale')
  })
})

describe('the human typing', () => {
  it('maps with what EditorState makes, as the editor will push them', () => {
    let state = EditorState.create({ doc: 'abc' })
    const versions = new Versions(state.doc.length)
    const tr = state.update({ changes: { from: 1, insert: 'Z' } })
    versions.push(tr.changes)
    state = tr.state
    expect(versions.mapMarks([strong(1, 3)], 0)).toEqual([strong(2, 4)])
  })
})

describe('the edges of mapping', () => {
  it('answers stale for an edit inside text the human replaced whole since', () => {
    const note = typing('hello world')
    // touchesRange answers 'cover' when the human's change holds the range with text to spare on both sides
    const edit = ChangeSet.of({ from: 6, to: 9, insert: 'WOR' }, 11)
    note.remove(3, 11)
    expect(note.versions.rebase(edit, 0)).toBe('stale')
  })

  it('keeps a point widget before text typed at its place', () => {
    const note = typing('hello')
    const widget: Mark = { kind: 'widget', from: 5, to: 5, text: '•' }
    note.insert(5, '!')
    expect(note.versions.mapMarks([widget], 0)).toEqual([widget])
  })

  it('keeps a mark from growing over text typed at its end', () => {
    const note = typing('hello')
    note.insert(5, '!')
    expect(note.versions.mapMarks([strong(0, 5)], 0)).toEqual([strong(0, 5)])
  })

  it('drops a line style whose line was deleted, rather than moving it to the line before', () => {
    const note = typing('a\nb\nc')
    note.remove(1, 3)
    expect(note.versions.mapMarks([{ kind: 'line', from: 2, style: 'h1' }], 0)).toEqual([])
  })
})

describe('marks moved through many changes', () => {
  // As CodeMirror's mapPos places each end, read here one mark at a time
  const placed = (mark: Mark, changes: ChangeSet): Mark | null => {
    if (mark.kind === 'line') {
      const from = changes.mapPos(mark.from, 1, MapMode.TrackDel)
      return from === null ? null : { ...mark, from }
    }
    const point = mark.from === mark.to
    const from = changes.mapPos(mark.from, point ? -1 : 1)
    const to = changes.mapPos(mark.to, -1)
    return point || to > from ? { ...mark, from, to } : null
  }

  it('land where each change leaves them, at every place beside and inside deletes, inserts and both', () => {
    const LENGTH = 14
    const sets = [
      ChangeSet.of([{ from: 0, to: 2 }, { from: 4, insert: 'xy' }, { from: 6, to: 9, insert: 'z' }, { from: 9, to: 10 }, { from: 14, insert: '!' }], LENGTH),
      ChangeSet.of([{ from: 0, insert: 'x' }, { from: 3, to: 5 }, { from: 5, insert: 'y' }, { from: 5, to: 8 }, { from: 11, to: 14 }], LENGTH),
      ChangeSet.empty(LENGTH),
    ]
    for (const changes of sets) {
      const marks: Mark[] = []
      for (let from = 0; from <= LENGTH; from++) {
        marks.push({ kind: 'line', from, style: 'h1' }, { kind: 'widget', from, to: from, text: '•' })
        for (let to = from + 1; to <= LENGTH; to++) marks.push({ kind: 'hide', from, to })
      }
      const versions = new Versions(LENGTH)
      versions.push(changes)
      expect(versions.mapMarks(marks, 0)).toEqual(marks.map(mark => placed(mark, changes)).filter(mark => mark !== null))
    }
  })
})
