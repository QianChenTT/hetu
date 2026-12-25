// What waits for room stays waiting until the window grows
import { describe, expect, it } from 'vitest'
import { EDITOR, fit, shelveForRoom, keepWaiting, regrow, shelve } from './index.ts'
import type { Arrangement } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

describe('what waits for room stays waiting until the window grows', () => {
  const crowded = (): Arrangement => withRoot(
    row(leaf('files'), leaf('search'), column(leaf(EDITOR), leaf('footnotes')), leaf('links'), leaf('history')),
    { recent: { files: 5, footnotes: 4, history: 3, links: 2, search: 1 } },
  )
  const NINE = { width: 872, height: 700 }

  it('holds the views waiting on the shelf by room, each with the place it left', () => {
    const a = crowded()
    const queued = fit(a, sizeOf, NINE).queued
    expect(queued.length).toBeGreaterThan(0)
    const held = shelveForRoom(a, queued)
    expect(held.shelf.map(each => each.key)).toEqual(queued)
    expect(held.shelf.every(each => each.by === 'room' && each.place !== undefined)).toBe(true)
    // With the room freed by putting Footnotes away, nothing held comes back by itself
    const freed = fit(shelve(held, 'footnotes'), sizeOf, NINE)
    for (const key of queued) expect(freed.windows.has(key)).toBe(false)
    // Not held, the same arrangement has no more views waiting than were
    expect(fit(shelve(a, 'footnotes'), sizeOf, NINE).queued.length).toBeLessThanOrEqual(queued.length)
  })

  it('brings them back when the room grows and the note keeps its reading size', () => {
    const a = shelveForRoom(crowded(), fit(crowded(), sizeOf, NINE).queued)
    const grown = { width: 1500, height: 800 }
    const { arrangement, back } = regrow(a, sizeOf, grown)
    expect(back.length).toBeGreaterThan(0)
    expect(fit(arrangement, sizeOf, grown).windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(600)
    expect(arrangement.shelf.length).toBe(a.shelf.length - back.length)
  })

  it('keeps one waiting while the room would leave the note under its reading size', () => {
    const a = shelveForRoom(crowded(), fit(crowded(), sizeOf, NINE).queued)
    const small = { width: 1000, height: 800 }
    const noteNow = fit(a, sizeOf, small).windows.get(EDITOR)!.width
    const { arrangement, back } = regrow(a, sizeOf, small)
    // The note is under 640 already with what stays, so nothing may take more of it
    expect(noteNow).toBeLessThan(640)
    expect(back).toEqual([])
    expect(arrangement).toEqual(a)
  })

  it('a view that would return by itself while the note is under its reading size is held back', () => {
    const a = crowded()
    const waiting = fit(a, sizeOf, NINE).queued
    const room = { width: 1100, height: 700 }
    expect(fit(a, sizeOf, room).windows.get(EDITOR)!.width).toBeLessThan(640)
    const next = keepWaiting(a, waiting, sizeOf, room)
    expect(next.shelf.length).toBeGreaterThan(0)
    expect(next.shelf.every(each => each.by === 'room' && waiting.includes(each.key))).toBe(true)
    expect(fit(next, sizeOf, room).windows.size).toBeLessThan(fit(a, sizeOf, room).windows.size)
  })
})
