// How a strip of tabs is laid, kept apart from the DOM so it runs in tests. The tabs hug their names and give way together
// (VS Code `tabSizing: shrink`), a name keeps 12 cells and the tabs that don't fit at their least go behind +n with the
// current tab always shown (Chrome, Obsidian), names are cut in the middle with their ends kept (macOS Finder) and a long
// name drops what its siblings share at its start (VS Code's label disambiguation)

// The width of a text in the interface's face
export type Measure = (text: string) => number

let segmenter: { segment(text: string): Iterable<{ segment: string }> } | null | undefined

const graphemes = (text: string): string[] => {
  if (segmenter === undefined) {
    const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => NonNullable<typeof segmenter> }).Segmenter
    segmenter = Segmenter === undefined ? null : new Segmenter(undefined, { granularity: 'grapheme' })
  }
  return segmenter === null ? [...text] : [...segmenter.segment(text)].map(each => each.segment)
}

// The cells of a name a tab never gives up
const NAME_CELLS = 12

const SEPARATORS = /[-_ /.]/
const wordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char)

// What each name shows when open notes share the start of their names, as VS Code does: the part they share is left out and
// replaced by …, from the segment before the one that tells them apart. A name with no sibling sharing at least 4
// characters is shown whole, and no name is left under its 12 cells
export function disambiguated(names: readonly string[]): string[] {
  const split = names.map(graphemes)
  return names.map((name, at) => {
    const chars = split[at]!
    let shared = 0
    names.forEach((other, to) => {
      if (to === at || other === name) return
      const theirs = split[to]!
      let same = 0
      while (same < chars.length && same < theirs.length && chars[same] === theirs[same]) same++
      shared = Math.max(shared, same)
    })
    if (shared < 4) return name
    // Where a segment starts: after each separator before the first character that differs
    const starts: number[] = []
    for (let each = 0; each < shared && each < chars.length; each++) if (SEPARATORS.test(chars[each] as string)) starts.push(each + 1)
    const wanted = starts.at(-2) ?? starts.at(-1) ?? 0
    // The … takes one of the cells
    const latest = Math.min(wanted, chars.length - (NAME_CELLS - 1))
    const from = starts.filter(each => each <= latest).at(-1) ?? 0
    return from <= 1 ? name : `…${chars.slice(from).join('')}`
  })
}

// A name cut in the middle to fit the room, head and tail balanced, each cut moved to a word break when one is within 2
// characters (macOS Finder). A name that fits is left whole. Cut by characters as a person sees them, so no mark or pair is split
export function middleCut(name: string, room: number, measure: Measure): string {
  if (measure(name) <= room) return name
  const chars = graphemes(name)
  const make = (keep: number): string => {
    let head = Math.ceil(keep / 2)
    let tail = Math.floor(keep / 2)
    // A cut inside a word moves to a break within 2 characters, which only ever drops characters
    for (let step = 1; step <= 2 && head > 1; step++) {
      if (wordChar(chars[head - 1]) && wordChar(chars[head]) && !wordChar(chars[head - 1 - step])) { head -= step; break }
    }
    for (let step = 1; step <= 2 && tail > 1; step++) {
      const start = chars.length - tail
      if (wordChar(chars[start - 1]) && wordChar(chars[start]) && !wordChar(chars[start + step - 1])) { tail -= step; break }
    }
    return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`
  }
  let best = '…'
  for (let keep = chars.length - 1; keep >= 2; keep--) {
    const cut = make(keep)
    if (measure(cut) <= room) {
      best = cut
      break
    }
  }
  return best
}

// What a note's tab takes whole and at its least. fixed is all of it but the folder and the name, name and folder the room
// each keeps at the tab's least. The folder gives way before the name, down to 4 cells
export function noteWidths(tab: { name: string, folder: string, mark: string | null }, measure: Measure): { natural: number, least: number, fixed: number, name: number, folder: number } {
  const ch = measure('0')
  // A cell either side, a cell after the name, a cell between it and each word after it and the line at the tab's end
  const fixed = 3 * ch + 1 + (tab.mark === null ? 0 : measure(tab.mark) + ch) + ch + measure('close')
  const name = Math.min(measure(tab.name), NAME_CELLS * ch)
  const folder = tab.folder === '' ? 0 : measure(tab.folder)
  const natural = Math.ceil(fixed + folder + measure(tab.name)) + 1
  const kept = Math.min(folder, 4 * ch)
  return { natural, least: Math.min(natural, Math.ceil(fixed + kept + name) + 1), fixed, name, folder: kept }
}

// What a view's tab takes: its owner's id is never cut, only the view's own name gives way
export function viewWidths(owner: string, name: string, measure: Measure): { natural: number, least: number } {
  const ch = measure('0')
  const around = 2 * ch + 1 + measure(`${owner} · `)
  return { natural: Math.ceil(around + measure(name)) + 1, least: Math.ceil(around + Math.min(measure(name), NAME_CELLS * ch)) + 1 }
}

export type TabIn = {
  id: string
  // The width it takes whole, and the least it gives way to. A tab that never gives way has the two equal
  natural: number
  least: number
  current: boolean
}

export type Arranged = {
  // The tabs shown, left to right, with their widths
  shown: { id: string, width: number }[]
  // The ones behind +n, in order
  hidden: string[]
}

// The widths of every tab given the room. more is the room +n takes. A lone tab fills the strip when fill says so, as a
// view's title does, and else hugs its name like any other. With keepAll no tab goes behind +n: past the room at their
// least each gives way to an even share. widths is what a strip keeps for a while after a close, taken while they fit
// and every tab has one
export function arrange(tabs: readonly TabIn[], room: number, more: number, fill = false, keepAll = false, widths?: ReadonlyMap<string, number>): Arranged {
  if (tabs.length === 0) return { shown: [], hidden: [] }
  if (tabs.length === 1) return { shown: [{ id: tabs[0]!.id, width: Math.floor(fill ? room : Math.min(tabs[0]!.natural, room)) }], hidden: [] }
  if (keepAll) {
    const share = Math.floor(room / tabs.length)
    tabs = tabs.map(tab => ({ ...tab, least: Math.min(tab.least, share) }))
  }
  const kept = tabs.flatMap(({ id }) => {
    const width = widths?.get(id)
    return width === undefined ? [] : [{ id, width }]
  })
  if (kept.length === tabs.length && kept.reduce((sum, { width }) => sum + width, 0) <= room) return { shown: kept, hidden: [] }
  const total = tabs.reduce((sum, tab) => sum + tab.natural, 0)
  if (total <= room) return { shown: tabs.map(tab => ({ id: tab.id, width: tab.natural })), hidden: [] }
  // Shrinking: every tab at its least fits, so they give way together
  if (tabs.reduce((sum, tab) => sum + tab.least, 0) <= room) return { shown: waterFill(tabs, room), hidden: [] }
  // Past the room at their least: the ones that fit, a run holding the current tab, and +n for the rest
  const space = Math.max(0, room - more)
  const current = Math.max(0, tabs.findIndex(tab => tab.current))
  let end = tabs.length
  let start = 0
  const used = (from: number, to: number) => tabs.slice(from, to).reduce((sum, tab) => sum + tab.least, 0)
  // The first tabs that fit, then the window slides to end on the current tab when it is past them. Each tab is taken off
  // the sum once, so the work stays in step with the tabs
  let held = used(0, end)
  while (end > 0 && held > space) held -= tabs[--end]!.least
  if (current >= end) {
    end = current + 1
    held = used(0, end)
    while (start < end - 1 && held > space) held -= tabs[start++]!.least
  }
  const run = tabs.slice(start, Math.max(start + 1, end))
  return {
    shown: waterFill(run, space),
    hidden: [...tabs.slice(0, start), ...tabs.slice(Math.max(start + 1, end))].map(tab => tab.id),
  }
}

// Every tab at its natural width or the one level they share, which is the highest at which all fit, never under a tab's least
function waterFill(tabs: readonly TabIn[], room: number): { id: string, width: number }[] {
  let low = Math.max(...tabs.map(tab => tab.least))
  let high = Math.max(...tabs.map(tab => tab.natural))
  const taken = (level: number) => tabs.reduce((sum, tab) => sum + Math.max(tab.least, Math.min(tab.natural, level)), 0)
  // One tab alone past the room, beside +n, takes what there is
  if (taken(low) > room) return tabs.map(tab => ({ id: tab.id, width: Math.floor(Math.min(tab.least, room)) }))
  for (let round = 0; round < 24; round++) {
    const mid = (low + high) / 2
    if (taken(mid) <= room) low = mid
    else high = mid
  }
  const widths = tabs.map(tab => Math.floor(Math.max(tab.least, Math.min(tab.natural, low))))
  // The pixels the rounding left go to the tabs still cut, one each from the left
  let spare = Math.floor(room) - widths.reduce((sum, width) => sum + width, 0)
  return tabs.map((tab, at) => {
    const cut = widths[at]! < tab.natural && spare > 0
    if (cut) spare--
    return { id: tab.id, width: widths[at]! + (cut ? 1 : 0) }
  })
}
