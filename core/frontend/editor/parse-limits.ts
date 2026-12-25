import { type NodeType, type PartialParse, Tree } from '@lezer/common'
import type { BlockContext, InlineContext, LeafBlock, LeafBlockParser, Line, MarkdownConfig, MarkdownParser } from '@lezer/markdown'

// Limits on what one note's markdown may cost the page, since anyone may have written the note. Lezer reads one block of
// text in one step nothing can interrupt, some of it again for each mark, so its time can grow with the square of the
// block, and it runs out of stack on marks or HTML nested deep. What is past a limit is parsed as plain text. The note's
// text is never touched

// The most blocks open around a line: a quote is one, a list with its item two
export const MAX_BLOCKS = 100
// How long the text of one block may take, past which the rest of it is plain. An ordinary block takes a few ms, so only
// a crafted one reads differently on a slower machine
const MAX_MS = 1000
// What runs after a text is read, where no clock is asked, held by count instead: the parts the text's * and _ may each
// look back over, and the parts its block's quote marks are each put among
const MAX_STEPS = 200_000_000
// The parts moved along, for each * or _ of a run that closes one mark and is left with more
const MAX_MOVES = 500_000_000
// The most quote marks inside one paragraph, each put in its place through every element around it. In a table they lie
// between its rows, each put in its place past all of them, so what is held is the marks times the rows
const MAX_QUOTE_MARKS = 1000
const MAX_ROW_MOVES = 1_000_000_000
// The lines a link's definition may take once it is this long, since Lezer reads it again from its start at each
const MAX_DEFINITION = { lines: 10, length: 2000 }
// The most spaces and quote marks a line may start with where the table rule looks ahead at it, which reads them in every
// split, the rest of the line again for each. More for a line of nothing else, which costs less and is often left by an editor
const MAX_LEAD = { text: 100, blank: 1000 }
// The longest host read as an address, and the most characters counted over again as its end is cut
const MAX_HOST = 2000
const MAX_CUT = 10_000_000

// The block being read: when its text began, whether it ran out of time and the quote marks in it so far. A block is read
// in one step, so no two are ever read at once
const block = { since: 0, late: false, quoteMarks: 0 }
// The parts read so far in one run of text, what they had looked over and where the next character is read when no rule
// takes more than the one before it
type Seen = { parts: number, steps: number, left: number, next: number }
const seenIn = new WeakMap<InlineContext, Seen>()
// The text asked about last, nearly always the one asked about next
let last: { cx: InlineContext, seen: Seen } | null = null
function seenOf(cx: InlineContext, pos: number): Seen {
  if (last?.cx === cx) return last.seen
  let seen = seenIn.get(cx)
  if (seen === undefined) seenIn.set(cx, seen = { parts: 0, steps: 0, left: 0, next: pos })
  last = { cx, seen }
  return seen
}

const code = (char: string) => char.charCodeAt(0)
const [SPACE, STAR, UNDERSCORE] = [...' *_'].map(code)
// The characters a rule starts from, and those that are a mark in twos
const MARKS = new Set([...'\\&`<*_[]!~=^:'].map(code))
const DOUBLED = new Set([...'~='].map(code))
const OPEN = code('[')
const WORD = /\w/
// Whether a character is a letter or a digit of ASCII
const inWord = (char: number) => (char >= 97 && char <= 122) || (char >= 65 && char <= 90) || (char >= 48 && char <= 57)
// The letters an address starts with
const STARTS = new Set([...'hmwx'].map(code))
const ADDRESS = new RegExp(`^(?:www\\.|https?:\\/\\/|mailto:|xmpp:)([\\w.:-]{0,${MAX_HOST + 1}})(?:\\/[^\\s<]*)?`)
const CUT = new Set('?!.,:*_~)')

// Whether the text of the block being read ran out of time
const late = () => (block.late ||= performance.now() - block.since > MAX_MS)

// Whether an address costs too much to read: one with a host too long, or an end cut off a character at a time
function costly([address, host]: RegExpExecArray): boolean {
  let end = address.length
  while (end > 0 && CUT.has(address[end - 1])) end--
  // An entity is cut whole, so what is before its ; may be more of them
  const cuts = address[end - 1] === ';' ? address.length / 3 : address.length - end
  return host.length > MAX_HOST || cuts * address.length > MAX_CUT
}

// Asked at each place of a text before any other rule. Takes the place as text by returning where to go on, or leaves it
// to the rules after it with -1
function limitInline(cx: InlineContext, char: number, pos: number): number {
  const seen = seenOf(cx, pos)
  // Something took more than one character, such as code or an address
  if (pos > seen.next) seen.parts++
  seen.next = pos + 1
  // Only the first of a run of spaces can start a line break, and Lezer reads the run to its end from each
  if (char === SPACE) return pos > cx.offset && cx.char(pos - 1) === SPACE ? pos + 1 : -1
  const before = pos > cx.offset ? cx.char(pos - 1) : -1
  const wordBefore = inWord(before) || before === UNDERSCORE
  if (inWord(char) && wordBefore) {
    // No rule starts inside a word, so the rest of it is passed over at once
    let to = pos + 1
    while (inWord(cx.char(to))) to++
    seen.next = to
    return to
  }
  if (!MARKS.has(char)) {
    const address = STARTS.has(char) ? ADDRESS.exec(cx.slice(pos, cx.end)) : null
    if (address === null) return -1
    return late() ? cx.end : costly(address) ? pos + 1 : -1
  }
  if (char === OPEN) seen.parts++
  if (DOUBLED.has(char) && cx.char(pos + 1) === char && cx.char(pos + 2) !== char) {
    // One mark of two characters, which may close another and looks back for it
    seen.parts++
    seen.next = pos + 2
    seen.steps += seen.parts
  } else if (char === STAR || char === UNDERSCORE) {
    let to = pos + 1
    while (to < cx.end && cx.char(to) === char) to++
    seen.next = to
    const pairs = Math.ceil((to - pos) / 2)
    seen.parts += pairs
    // Each pair of a run may close another and looks back for it. One after a space, or a _ inside a word, closes nothing
    const closes = /\S/.test(cx.slice(pos - 1, pos)) && (char === STAR || !wordBefore || !WORD.test(cx.slice(to, to + 1)))
    if (closes) seen.steps += pairs * seen.parts
    if (closes && to - pos > 1) seen.left += pairs
  }
  const spent = seen.steps > MAX_STEPS || seen.parts * block.quoteMarks > MAX_STEPS || seen.left * seen.parts > MAX_MOVES
  return spent || late() ? cx.end : -1
}

// Beside the parsers of each paragraph, asked before them at each line after its first
class ParagraphLimits implements LeafBlockParser {
  // Whether the paragraph is still tried as a link's definition
  private defines: boolean
  private lines = 1

  constructor(leaf: LeafBlock) {
    this.defines = leaf.content.startsWith('[')
  }

  nextLine(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
    const { start, content, parsers } = leaf
    this.lines++
    // The definition's parser is the one after this. Without it the paragraph goes on as any other, or as a table
    if (this.defines && this.lines > MAX_DEFINITION.lines && content.length > MAX_DEFINITION.length) {
      this.defines = false
      parsers.splice(parsers.indexOf(this) + 1, 1)
    }
    const marks = block.quoteMarks + line.markers.length
    const table = parsers.some(parser => Array.isArray((parser as { rows?: unknown }).rows))
    if (table ? marks * this.lines <= MAX_ROW_MOVES : marks <= MAX_QUOTE_MARKS) {
      block.quoteMarks = marks
      return false
    }
    // The paragraph ends here, as what it is so far, and the line starts another
    if (parsers.some(parser => parser !== this && parser.finish(cx, leaf))) return true
    cx.addLeafElement(leaf, cx.elt('Paragraph', start, start + content.length, cx.parser.parseInline(content, start)))
    return true
  }

  finish(): boolean {
    return false
  }
}

const limits: MarkdownConfig = {
  defineNodes: [{ name: 'DeepText', block: true }],
  parseBlock: [{
    name: 'DeepText',
    // Asked first at each block, so its clock starts here. Takes the rest of a line nested too deep
    parse(cx, line) {
      Object.assign(block, { since: performance.now(), late: false, quoteMarks: 0 })
      if (cx.depth <= MAX_BLOCKS) return false
      cx.addElement(cx.elt('DeepText', cx.lineStart + line.pos, cx.lineStart + line.text.length))
      cx.nextLine()
      return true
    },
    leaf: (_cx, leaf) => new ParagraphLimits(leaf),
    before: 'LinkReference',
  }],
  parseInline: [{ name: 'Limits', parse: limitInline, before: 'Escape' }],
}

// Whether a paragraph ends before a line with a | since the one after it starts with too many spaces. Asked only where the
// table rule would look at that one, in a paragraph it has not tried as a table yet
function endsBeforeLead(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
  if (leaf.parsers.some(parser => 'rows' in parser) || !line.text.includes('|', line.basePos)) return false
  const next = cx.peekLine()
  const lead = /^[>\s]*/.exec(next)![0].length
  return lead > (lead === next.length ? MAX_LEAD.blank : MAX_LEAD.text)
}

// A parse that ends as one plain text when the parser runs out of stack, so a note nested past what the limits count, as
// its HTML may, still opens
class PlainWhenStackFull implements PartialParse {
  private readonly inner: PartialParse
  private readonly top: NodeType
  private readonly end: number

  constructor(inner: PartialParse, top: NodeType, end: number) {
    this.inner = inner
    this.top = top
    this.end = end
  }

  get parsedPos(): number {
    return this.inner.parsedPos
  }

  get stoppedAt(): number | null {
    return this.inner.stoppedAt
  }

  stopAt(pos: number): void {
    this.inner.stopAt(pos)
  }

  advance(): Tree | null {
    try {
      return this.inner.advance()
    } catch (error) {
      // The engine's own error for a full stack. Safe to swallow since the parse is dropped whole
      if (!(error instanceof RangeError && error.message.includes('call stack'))) throw error
      return new Tree(this.top, [], [], this.stoppedAt ?? this.end)
    }
  }
}

// A markdown parser held to the limits. Given the parser whole, so its rules come after them
export function limited(parser: MarkdownParser): MarkdownParser {
  const held = parser.configure(limits)
  // The rules that end a paragraph are asked in order and configure only adds last, after the table rule this one is for.
  // Lezer keeps the list off its types, and a test fails when it goes
  const { endLeafBlock } = held as unknown as { endLeafBlock: (typeof endsBeforeLead)[] }
  endLeafBlock.unshift(endsBeforeLead)
  const top = held.nodeSet.types.find(type => type.isTop)!
  return held.configure({ wrap: (inner, _input, _fragments, ranges) => new PlainWhenStackFull(inner, top, ranges.at(-1)!.to) })
}
