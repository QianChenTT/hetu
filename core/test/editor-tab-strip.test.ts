import { describe, expect, it } from 'vitest'
import { arrange, disambiguated, middleCut, noteWidths, viewWidths } from '../frontend/editor/tab-strip.ts'

// One cell is 7 px, as a mono face
const measure = (text: string) => [...text].length * 7

describe('disambiguated', () => {
  it('drops what long names share and starts at the segment before the one that differs (VS Code)', () => {
    expect(disambiguated(['Meeting notes 2026-12-01', 'Meeting notes 2026-12-02'])).toEqual(['…notes 2026-12-01', '…notes 2026-12-02'])
  })

  it('never leaves a name under 12 cells, so a short one stays whole', () => {
    expect(disambiguated(['2026-12-01', '2026-12-02'])).toEqual(['2026-12-01', '2026-12-02'])
    expect(disambiguated(['Notes 1', 'Notes 3'])).toEqual(['Notes 1', 'Notes 3'])
    for (const shown of disambiguated(['project plan draft 1', 'project plan draft 3'])) expect([...shown].length).toBeGreaterThanOrEqual(12)
  })

  it('leaves a name that shares little with its siblings whole, spaces kept, and a lone name', () => {
    expect(disambiguated(['A rather long name', 'Plan', 'Home'])).toEqual(['A rather long name', 'Plan', 'Home'])
    expect(disambiguated(['Meeting notes 2026-12-01'])).toEqual(['Meeting notes 2026-12-01'])
  })
})

describe('middleCut', () => {
  it('keeps a name that fits', () => {
    expect(middleCut('Plan', 100, measure)).toBe('Plan')
  })

  it('cuts in the middle with head and tail balanced', () => {
    const cut = middleCut('Space name that is long', 12 * 7, measure)
    expect(cut).toContain('…')
    expect([...cut].length).toBeLessThanOrEqual(12)
    expect(cut.startsWith('Space')).toBe(true)
    expect(cut.endsWith('long')).toBe(true)
  })

  it('keeps more than one character of the head and of the tail', () => {
    const [head, tail] = middleCut('Spreadsheet', 7 * 7, measure).split('…')
    expect(head!.length).toBeGreaterThan(1)
    expect(tail!.length).toBeGreaterThan(1)
  })

  it('never splits a character a person sees as one', () => {
    const cut = middleCut('Garden\u{1F331}\u{1F331}\u{1F331}\u{1F331}Seedlings', 9 * 7, measure)
    expect(cut).not.toMatch(/[\uD800-\uDBFF]…|…[\uDC00-\uDFFF]/)
  })
})

describe('the widths a tab takes and gives way to', () => {
  it('keeps 12 cells of a note\'s name beside its mark and the close room', () => {
    const long = noteWidths({ name: 'a'.repeat(40), folder: '', mark: 'unsaved' }, measure)
    const bare = noteWidths({ name: '', folder: '', mark: 'unsaved' }, measure)
    expect(long.least - bare.least).toBe(12 * 7)
    expect(long.natural - bare.natural).toBe(40 * 7)
    expect(long.fixed).toBe(bare.fixed)
    expect(long.name).toBe(12 * 7)
  })

  it('gives a short name no more than it has, and a folder gives way before the name', () => {
    const short = noteWidths({ name: 'Plan', folder: '', mark: null }, measure)
    expect(short.least).toBe(short.natural)
    expect(short.name).toBe(4 * 7)
    const foldered = noteWidths({ name: 'Plan', folder: 'a long folder name/', mark: null }, measure)
    expect(foldered.folder).toBe(4 * 7)
    expect(foldered.natural - short.natural).toBe(19 * 7)
    expect(foldered.least - short.least).toBe(4 * 7)
  })

  it('never cuts a view\'s owner, only its own name, down to 12 cells', () => {
    const got = viewWidths('note-history', 'a'.repeat(40), measure)
    expect(got.natural - got.least).toBe(28 * 7)
    expect(viewWidths('links', 'Links', measure).least).toBe(viewWidths('links', 'Links', measure).natural)
  })
})

describe('arrange', () => {
  it('keeps the widths held after a close while every tab left has one and they fit', () => {
    const tabs = ['b', 'c'].map(id => ({ id, natural: 300, least: 100, current: id === 'b' }))
    const held = new Map([['a', 150], ['b', 150], ['c', 150]])
    expect(arrange(tabs, 450, 40, false, false, held).shown).toEqual([{ id: 'b', width: 150 }, { id: 'c', width: 150 }])
    expect(arrange(tabs, 450, 40).shown).toEqual([{ id: 'b', width: 225 }, { id: 'c', width: 225 }])
    // One that has none, as a tab opened since or one from behind +n, and a room too narrow are laid as ever
    expect(arrange([...tabs, { id: 'd', natural: 300, least: 100, current: false }], 450, 40, false, false, held).shown.map(each => each.width)).toEqual([150, 150, 150])
    expect(arrange(tabs, 280, 40, false, false, held).shown.map(each => each.width)).toEqual([140, 140])
  })

  const tab = (id: string, natural: number, current = false, least = Math.min(natural, 84)) => ({ id, natural, least, current })

  it('lets tabs hug their names when they fit', () => {
    expect(arrange([tab('a', 100), tab('b', 120)], 400, 50).shown).toEqual([{ id: 'a', width: 100 }, { id: 'b', width: 120 }])
  })

  it('lets a lone note hug and a lone view fill', () => {
    expect(arrange([tab('a', 100)], 400, 50).shown).toEqual([{ id: 'a', width: 100 }])
    expect(arrange([tab('a', 100)], 400, 50, true).shown).toEqual([{ id: 'a', width: 400 }])
  })

  it('shrinks the tabs together, the longest first, down to their least', () => {
    const got = arrange([tab('a', 100), tab('b', 300), tab('c', 300)], 400, 50)
    expect(got.hidden).toEqual([])
    expect(got.shown.reduce((sum, each) => sum + each.width, 0)).toBe(400)
    expect(got.shown[0]!.width).toBe(100)
    expect(got.shown[1]!.width).toBe(got.shown[2]!.width)
  })

  it('puts the tabs past the room behind +n and keeps the current one shown', () => {
    const tabs = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => tab(id, 150, id === 'f'))
    const got = arrange(tabs, 400, 50)
    expect(got.shown.map(each => each.id)).toContain('f')
    expect(got.hidden.length).toBeGreaterThan(0)
    expect(got.shown.length + got.hidden.length).toBe(6)
    expect(got.shown.reduce((sum, each) => sum + each.width, 0)).toBeLessThanOrEqual(350)
    for (const each of got.shown) expect(each.width).toBeGreaterThanOrEqual(84)
  })

  it('never cuts a tab that gives way to nothing, the second goes behind +n instead', () => {
    const got = arrange([tab('a', 160, true, 160), tab('b', 170, false, 170)], 240, 40)
    expect(got.shown).toEqual([{ id: 'a', width: 160 }])
    expect(got.hidden).toEqual(['b'])
  })

  it('keeps every tab of a strip with no note, shrinking them together, so a view is never out of reach', () => {
    const got = arrange([tab('a', 160, true, 160), tab('b', 170, false, 170), tab('c', 40)], 240, 40, false, true)
    expect(got.hidden).toEqual([])
    expect(got.shown.map(each => each.width)).toEqual([100, 100, 40])
  })

  it('holds the one tab left beside +n to the room, never over the button', () => {
    const got = arrange([tab('a', 300, true, 260), tab('b', 300, false, 260)], 200, 40)
    expect(got.shown).toEqual([{ id: 'a', width: 160 }])
    expect(got.hidden).toEqual(['b'])
  })

  it('reads each tab a number of times that does not grow with the tabs, however many go behind +n', () => {
    let reads = 0
    const tabs = Array.from({ length: 400 }, (_, at) => ({
      id: `n${at}`, natural: 150, current: at === 399, get least() { reads++; return 84 },
    }))
    const got = arrange(tabs, 400, 50)
    expect(got.hidden.length).toBeGreaterThan(390)
    expect(reads).toBeLessThan(400 * 20)
  })
})
