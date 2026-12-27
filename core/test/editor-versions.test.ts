import { ChangeSet, type ChangeSpec, EditorState, MapMode, Text } from '@codemirror/state'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_KEPT_VERSIONS, type Mark } from '../api/editor.ts'
import { MAX_JOINED_PARTS, mapThrough, Versions } from '../frontend/editor/versions.ts'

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

  it('hides no text put in place of the first or the last characters of a hidden range or a widget', () => {
    const over: Mark[] = [{ kind: 'hide', from: 2, to: 4 }, { kind: 'widget', from: 2, to: 4, text: '•' }]
    const mapped = (from: number, to: number, insert: string) => {
      const note = typing('a > ')
      note.apply(ChangeSet.of({ from, to, insert }, 4))
      return note.versions.mapMarks(over, 0)!.map(mark => 'to' in mark && note.slice(mark.from, mark.to))
    }
    expect(mapped(3, 4, '\n  > ')).toEqual(['>', '>'])
    expect(mapped(2, 3, '##')).toEqual([' ', ' '])
    expect(mapped(2, 4, 'b')).toEqual([])
    // Text put between two of its characters stays hidden with them
    expect(mapped(3, 3, 'x')).toEqual(['>x ', '>x '])
  })

  // As a format key puts a closing marker back to place the caret after it
  it('keeps a hidden range whose text is replaced by the same text', () => {
    const doc = Text.of(['a **b** c'])
    const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
    const through = (changes: ChangeSpec, ...marks: Mark[]) => mapThrough(marks, ChangeSet.of(changes, doc.length), doc)
    expect(through({ from: 5, to: 7, insert: '**' }, hide(5, 7))).toEqual([hide(5, 7)])
    expect(through([{ from: 0, insert: 'xy' }, { from: 5, to: 7, insert: '**' }], hide(2, 4), hide(5, 7))).toEqual([hide(4, 6), hide(7, 9)])
    // Other text as long isn't it, nor is the same with more put in beside it
    expect(through({ from: 5, to: 7, insert: '__' }, hide(5, 7))).toEqual([])
    expect(through({ from: 5, to: 7, insert: '**x' }, hide(5, 7))).toEqual([])
  })

  it('drops a line style whose line was deleted, rather than moving it to the line before', () => {
    const note = typing('a\nb\nc')
    note.remove(1, 3)
    expect(note.versions.mapMarks([{ kind: 'line', from: 2, style: 'h1' }], 0)).toEqual([])
  })
})

describe('marks moved through many changes', () => {
  // A hidden range or a widget over one goes from the first to the last of its characters still there. Any other mark goes
  // as CodeMirror's mapPos places each end. Read here one mark at a time
  const placed = (mark: Mark, changes: ChangeSet): Mark | null => {
    if (mark.kind === 'hide' || (mark.kind === 'widget' && mark.from < mark.to)) {
      const left = Array.from({ length: mark.to - mark.from }, (_, i) => changes.mapPos(mark.from + i, 1, MapMode.TrackAfter)).filter(at => at !== null)
      return left.length === 0 ? null : { ...mark, from: left[0], to: left[left.length - 1] + 1 }
    }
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
        for (let to = from + 1; to <= LENGTH; to++) marks.push({ kind: 'hide', from, to }, { kind: 'widget', from, to, text: '•' }, strong(from, to))
      }
      const versions = new Versions(LENGTH)
      versions.push(changes)
      expect(versions.mapMarks(marks, 0)).toEqual(marks.map(mark => placed(mark, changes)).filter(mark => mark !== null))
    }
  })
})

// A plugin's call is charged for its marks alone, so joining the changes again for each one kept the page busy (EP-19.105)
describe('what marks and edits for old versions make the page join', () => {
  // Counted by hand, as a spy of vitest's keeps every join it saw and runs out of memory
  const { compose } = ChangeSet.prototype
  let joins = 0
  afterEach(() => {
    ChangeSet.prototype.compose = compose
  })

  // A note with every version it keeps, typed at places apart, and a count of the changes joined from here on
  function full() {
    const note = typing('a line of text\n'.repeat(200))
    for (let i = 0; i < MAX_KEPT_VERSIONS; i++) note.insert((i * 37) % 3000, 'x')
    joins = 0
    ChangeSet.prototype.compose = function (this: ChangeSet, other) {
      joins++
      return compose.call(this, other)
    }
    return { note, joined: () => joins }
  }

  it.each([1, 100, 480, 499])('joins no change twice for one version %i back, asked by one plugin or three while the human types', back => {
    for (const plugins of [1, 3]) {
      const { note, joined } = full()
      const made = note.versions.version - back
      // The keys the version stays kept for
      const keys = Math.min(20, MAX_KEPT_VERSIONS - back)
      for (let key = 0; key < keys; key++) {
        for (let call = 0; call < 10 * plugins; call++) expect(note.versions.mapMarks([strong(0, 1)], made)).not.toBe(null)
        note.insert(5, 'k')
      }
      expect(joined()).toBeLessThanOrEqual(back + keys)
      ChangeSet.prototype.compose = compose
    }
  })

  it('joins one change for each version asked about after a key, when a plugin asks for a different one each time', () => {
    const { note, joined } = full()
    const everyVersion = () => {
      for (let back = 1; back < MAX_KEPT_VERSIONS; back++) expect(note.versions.mapMarks([], note.versions.version - back)).not.toBe(null)
    }
    everyVersion()
    const first = joined()
    everyVersion()
    expect(joined() - first).toBe(0)
    note.insert(5, 'k')
    everyVersion()
    expect(joined() - first).toBeLessThanOrEqual(MAX_KEPT_VERSIONS)
  })

  it('joins once for marks and edits of the same version', () => {
    const { note, joined } = full()
    const made = note.versions.version - 480
    const length = note.versions.since(made)!.length
    for (let call = 0; call < 20; call++) {
      note.versions.mapMarks([strong(0, 1)], made)
      note.versions.rebase(ChangeSet.of({ from: 1, insert: 'e' }, length), made)
    }
    expect(joined()).toBeLessThanOrEqual(480)
  })
})

// What a kept join answers is what joining the changes afresh from the first to the last answers, to the mark and the
// edit. CodeMirror's join isn't the same whichever two of three are joined first, so a join put together otherwise fails
describe('a join that was kept', () => {
  // Numbers that look random and are the same in every run
  function numbers(seed: number) {
    let at = seed
    return (below: number) => {
      at = (at * 48271) % 2147483647
      return Math.floor((at / 2147483647) * below)
    }
  }
  const afresh = (changes: readonly ChangeSet[], length: number) => changes.reduce((joined, next) => joined.compose(next), ChangeSet.empty(length))

  it.each([1, 2, 3, 4, 5, 6])('answers as one made afresh over random typing, undo and a note replaced whole, run %i', seed => {
    const below = numbers(seed * 7919)
    let doc = Text.of(['one two three', 'four five'])
    const versions = new Versions(doc.length)
    const made: ChangeSet[] = []
    const lengths = [doc.length]
    let undo: ChangeSet | null = null
    const changed = () => {
      const from = below(doc.length + 1)
      const to = Math.min(doc.length, from + below(4))
      const second = Math.min(doc.length, to + below(3))
      return ChangeSet.of([{ from, to, insert: 'abc'.slice(below(4)) }, { from: second, to: Math.min(doc.length, second + below(3)), insert: 'xy'.slice(below(3)) }], doc.length)
    }
    for (let i = 0; i < MAX_KEPT_VERSIONS + 100; i++) {
      const kind = below(40)
      const changes: ChangeSet = kind === 0 ? ChangeSet.of({ from: 0, to: doc.length, insert: 'a new note\nof two lines' }, doc.length) : kind < 8 && undo !== null ? undo : changed()
      undo = changes.invert(doc)
      doc = changes.apply(doc)
      versions.push(changes)
      made.push(changes)
      lengths.push(doc.length)
      if (below(4) !== 0) continue
      // Near versions, the oldest kept and those past it
      const n = Math.max(0, versions.version - [below(6), below(MAX_KEPT_VERSIONS), 480, 499, 500, 501][below(6)])
      if (n < versions.version - MAX_KEPT_VERSIONS) {
        expect(versions.since(n)).toBe(null)
        continue
      }
      const since = afresh(made.slice(n), lengths[n])
      expect(versions.since(n)!.toJSON()).toEqual(since.toJSON())
      const from = below(lengths[n] + 1)
      const to = Math.min(lengths[n], from + 3)
      const marks: Mark[] = [strong(from, to), { kind: 'hide', from, to }, { kind: 'line', from, style: 'h1' }, { kind: 'widget', from, to: from, text: '•' }]
      expect(versions.mapMarks(marks, n)).toEqual(mapThrough(marks, since))
      const edit = ChangeSet.of({ from, to, insert: 'E' }, lengths[n])
      const rebased = versions.rebase(edit, n)
      expect(rebased === 'stale' ? rebased : rebased.toJSON()).toEqual(since.touchesRange(from, to) === false ? edit.map(since).toJSON() : 'stale')
    }
  })

  it('answers the same once joins were let go past the bound on what is kept', () => {
    const length = 4000
    const versions = new Versions(length)
    const parts = 2000
    // Each change puts another letter in place of every second one, so the join of them all passes the bound alone
    const made = Array.from({ length: 80 }, (_, i) => ChangeSet.of(Array.from({ length: parts }, (_one, at) => ({ from: at * 2, to: at * 2 + 1, insert: 'ab'[i % 2] })), length))
    for (const changes of made) versions.push(changes)
    expect(parts * made.length).toBeGreaterThan(MAX_JOINED_PARTS)
    const first = versions.since(0)
    // The one just asked about is held whatever its size
    expect(versions.since(0)).toBe(first)
    for (const n of [0, 1, 20, 40, 60, 78, 79]) expect(versions.since(n)!.toJSON()).toEqual(afresh(made.slice(n), length).toJSON())
    expect(versions.since(0)).not.toBe(first)
    expect(versions.since(0)!.toJSON()).toEqual(first!.toJSON())
  })
})
