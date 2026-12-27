import type { Mark } from '../api/editor.ts'

// What a key did to a note beside hidden text, judged by the two texts and the marks alone and never by the rules' own code
// (EP-19.32). A line hidden whole keeps its text and its place beside its element, and it goes, moves or is copied only as the
// whole element does. A marker on a line with something seen is that line's own: the line may go anywhere or go for good, but
// never without its marker. A note's lines are told by their text, so each has its own

// Without what indenting and commenting put on a line
const opened = (line: string) => line.split('<!--').map((part, i) => (i > 0 && part.startsWith(' ') ? part.slice(1) : part))
const closed = (part: string) => part.split('-->').map((piece, i, all) => (i < all.length - 1 && piece.endsWith(' ') ? piece.slice(0, -1) : piece)).join('')
const bare = (line: string) => opened(line).map(closed).join('').trim()
// The letters of a line, which stay the same when only a marker of it goes
const letters = (line: string) => line.replace(/[^\p{L}\p{N}]/gu, '')
type Element = { lines: number[], hidden: number[], shows: boolean, gaps: boolean }

// The elements with a line hidden whole but a quote, whose marker is its line's own on any line, by their lines, the lines
// with nothing seen and those with a marker and something seen
function read(text: string, marks: readonly Mark[]): { lines: string[], blank: boolean[], marked: number[], elements: Element[] } {
  const lines = text.split('\n')
  const starts: number[] = []
  let at = 0
  for (const line of lines) {
    starts.push(at)
    at += line.length + 1
  }
  const lineAt = (pos: number) => starts.findLastIndex(start => start <= pos)
  const unseen = new Set<number>()
  const groups = new Map<string, Mark[]>()
  for (const mark of marks) {
    if (mark.kind === 'hide') for (let pos = mark.from; pos < mark.to; pos++) unseen.add(pos)
    if (!('group' in mark) || mark.group === undefined || mark.group.startsWith('blockquote')) continue
    groups.set(mark.group, [...groups.get(mark.group) ?? [], mark])
  }
  const blank = lines.map((line, i) => line !== '' && [...line].every((_char, k) => unseen.has(starts[i] + k)))
  const elements = [...groups.values()].flatMap((group): Element[] => {
    // One hidden from the end of a line on is of the lines below it
    const start = (from: number) => lineAt(text[from] === '\n' && text[from - 1] !== '\n' ? from + 1 : from)
    const hidden = [...new Set(group.flatMap(mark => (mark.kind === 'hide' ? [start(mark.from), lineAt(mark.to - 1)] : [])))].filter(i => blank[i])
    if (hidden.length === 0) return []
    const places = group.flatMap(mark => ('to' in mark ? [start(mark.from), lineAt(mark.to - 1)] : [lineAt(mark.from)]))
    const own: number[] = []
    for (let i = Math.min(...places); i <= Math.max(...places); i++) if (lines[i] !== '') own.push(i)
    return [{ lines: own, hidden, shows: own.some(i => !blank[i]) || group.some(mark => mark.kind === 'line' && mark.style === 'rule'), gaps: own.length <= Math.max(...places) - Math.min(...places) }]
  })
  const marked = [...lines.keys()].filter(i => !blank[i] && [...lines[i]].some((_char, k) => unseen.has(starts[i] + k)))
  return { lines, blank, marked, elements }
}

// Whether the oracle can read a note: every line that isn't empty has a text of its own
export function isReadable(text: string): boolean {
  const lines = text.split('\n').map(bare).filter(line => line !== '')
  return new Set(lines).size === lines.length
}

// What of the rule a change broke, null when it holds. first and last are the lines the key acted on. An element with nothing
// seen goes with the lines the human sees above and below it, as it does with a selection over them
export function broken(before: string, marks: readonly Mark[], after: string, first: number, last: number): string | null {
  const { lines, blank, marked, elements } = read(before, marks)
  const now = after.split('\n')
  const at = lines.map(line => now.flatMap((other, i) => (line !== '' && bare(other) === bare(line) ? [i] : [])))
  const flips = (a: number, b: number) => at[a].length === 1 && at[b].length === 1 && a !== b && (a < b) !== (at[a][0] < at[b][0])
  const were = new Set(lines.map(bare))
  const made = new Set(now.filter(line => !were.has(bare(line))).map(letters))
  for (const i of marked) if (at[i].length === 0 && made.has(letters(lines[i]))) return `a line lost its own marker: ${JSON.stringify(lines[i])}`
  for (const { lines: own, hidden, shows, gaps } of elements) {
    const say = (what: string) => `${what}: ${JSON.stringify(own.map(i => lines[i]))}`
    const inside = own.every(i => i > first && i < last) && !blank[first] && !blank[last]
    const enclosed = own.length > 1 && blank[own[0]] && blank[own.at(-1)!]
    for (const line of hidden) {
      const times = at[line].length
      if (times !== 1 && own.some(i => at[i].length !== times)) return say(times === 0 ? 'hidden text went without its element' : 'hidden text was copied without its element')
      if (times === 0 && !shows && !inside) return say('an element with nothing seen went')
      if (times === 0) continue
      for (const other of lines.keys()) {
        if (lines[other] === '' || !flips(line, other)) continue
        if (own.includes(other)) return say('hidden text moved in its element')
        if (!shows && !inside) return say('a line went past one with nothing seen')
        if (!own.every(i => flips(i, other))) return say('hidden text moved without its element')
      }
      for (const place of at[line]) {
        if (now[place] !== lines[line] && own.some(i => i < first || i > last)) return say('a hidden line changed')
        // An empty line of its own may be there too
        const beside = own[0] < line ? place - 1 : place + 1
        if (own.length > 1 && !enclosed && !own.some(i => at[i].includes(beside)) && !(gaps && now[beside] === '')) return say('a hidden line was parted from its block')
      }
    }
  }
  return null
}

// Whether two characters were swapped with a hidden one among them, or over a line break beside hidden text
export function swapped(before: string, marks: readonly Mark[], after: string): boolean {
  let from = 0
  while (before[from] === after[from] && from < before.length) from++
  let to = before.length
  while (to > from && before[to - 1] === after[to - 1]) to--
  const breaks = before.slice(from, to).includes('\n')
  return marks.some(mark => mark.kind === 'hide' && (breaks ? mark.from <= to && mark.to >= from : mark.from < to && mark.to > from))
}
