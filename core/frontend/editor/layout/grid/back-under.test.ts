// A view put away from under or over a row of several windows, or beside a stack of them, comes back along those windows alone
import { describe, expect, it } from 'vitest'
import { EDITOR, fit, remembered, shelve, showView } from './index.ts'
import type { Arrangement, Key } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const ROOM = { width: 1600, height: 900 }
const laid = (arrangement: Arrangement) => fit(arrangement, sizeOf, ROOM)
// As the page puts a view away, what its window was kept with it
const away = (arrangement: Arrangement, key: Key) => remembered(shelve(arrangement, key), arrangement, laid(arrangement), ROOM, sizeOf)
const back = (arrangement: Arrangement, key: Key) => {
  const done = showView(arrangement, key, laid(arrangement), sizeOf)
  if (!done.ok) throw new Error(`refused: ${done.why}`)
  return done.arrangement.root
}

const under = withRoot(row(column(row(leaf('files'), leaf('search')), leaf('links')), leaf(EDITOR)))

describe('a view put away from along several windows', () => {
  it('comes back under the two it stood under, never under the editor too', () => {
    expect(back(away(under, 'links'), 'links')).toEqual(under.root)
  })

  it('and with nothing kept of its window, as one put away before it was ever drawn', () => {
    expect(back(shelve(under, 'links'), 'links')).toEqual(under.root)
  })

  it('and never under one that stands before them', () => {
    const three = withRoot(row(leaf('history'), column(row(leaf('files'), leaf('search')), leaf('links')), leaf(EDITOR)))
    expect(back(away(three, 'links'), 'links')).toEqual(three.root)
    expect(back(shelve(three, 'links'), 'links')).toEqual(three.root)
  })

  it('on the note’s other side the same', () => {
    const right = withRoot(row(leaf(EDITOR), column(leaf('links'), row(leaf('files'), leaf('search')))))
    expect(back(away(right, 'links'), 'links')).toEqual(right.root)
    expect(back(shelve(right, 'links'), 'links')).toEqual(right.root)
  })

  it('beside a stack of two in the note’s column the same', () => {
    const stack = withRoot(column(leaf(EDITOR), row(column(leaf('files'), leaf('search')), leaf('links'))))
    expect(back(away(stack, 'links'), 'links')).toEqual(stack.root)
  })

  it('leaves out a window that stood beside them, though all three are one row meanwhile', () => {
    const three = withRoot(row(column(row(leaf('files'), leaf('search')), leaf('links')), leaf('history'), leaf(EDITOR)))
    expect(back(away(three, 'links'), 'links')).toEqual(three.root)
  })

  it('still spans the note where it did span it', () => {
    const whole = withRoot(column(row(leaf('files'), leaf(EDITOR)), leaf('links')))
    expect(back(away(whole, 'links'), 'links')).toEqual(whole.root)
    expect(back(shelve(whole, 'links'), 'links')).toEqual(whole.root)
  })

  it('stands under the one that is left when the other went too', () => {
    const waiting = away(away(under, 'links'), 'search')
    expect(back(waiting, 'links')).toEqual(row(column(leaf('files'), leaf('links')), leaf(EDITOR)))
    // The one its place is named by among them
    expect(back(away(away(under, 'links'), 'files'), 'links')).toEqual(row(column(leaf('search'), leaf('links')), leaf(EDITOR)))
  })
})
