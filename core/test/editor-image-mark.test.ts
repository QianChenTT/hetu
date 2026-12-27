import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { type Mark, mark, MAX_MARKS } from '../api/editor.ts'
import { parseDrawerCall } from '../api/ui.ts'
import { pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { altOf, imagesOf, markedImages } from '../frontend/editor/image.ts'
import { markdownSupport, noteParser } from '../frontend/editor/markdown.ts'
import { MAX_BLOCKS } from '../frontend/editor/parse-limits.ts'

// The image mark: a range alone, its file read from the note's text where the parse finds an image at exactly that range,
// worked out from the note's folder and never one outside the notes folder

const image = (from: number, to: number): Mark => ({ kind: 'image', from, to })

// Every range of a text as an image mark
function everyRange(text: string): Mark[] {
  const marks: Mark[] = []
  for (let from = 0; from < text.length; from++) for (let to = from + 1; to <= text.length; to++) marks.push(image(from, to))
  return marks
}

const found = (text: string, marks = everyRange(text), path = 'notes/sub/a.md') => {
  const doc = Text.of(text.split('\n'))
  return imagesOf(marks, doc, noteParser.parse(text), path).map(image => ({ from: image.from, to: image.to, path: image.path, alt: altOf(image, doc) }))
}
// The files a text's images name, whatever range a plugin marks
const files = (text: string, path?: string) => found(text, undefined, path).map(each => each.path)
// The file of a picture with this between its parentheses, in notes/sub/a.md
const file = (inside: string, path?: string) => files(`![](${inside})`, path)[0] ?? null

describe("an image mark's shape", () => {
  it('takes a range and nothing else, no path, size or address', () => {
    expect(mark.safeParse({ kind: 'image', from: 2, to: 8 }).success).toBe(true)
    for (const more of [{ path: 'x.png' }, { src: 'x.png' }, { url: 'https://a.b/x.png' }, { width: 5 }, { height: 5 }, { size: 5 }, { alt: 'x' }, { text: 'x' }, { group: 'g' }, { id: 'a' }]) {
      expect(mark.safeParse({ kind: 'image', from: 2, to: 8, ...more }).success, JSON.stringify(more)).toBe(false)
    }
    for (const [from, to] of [[3, 3], [4, 3], [-1, 3]]) expect(mark.safeParse({ kind: 'image', from, to }).success).toBe(false)
  })

  it('comes in a decorate call the drawer reads, and one with a path refuses the call', () => {
    const call = (one: object) => JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks: [one] } })
    expect(parseDrawerCall(call(image(0, 6)))).toMatchObject({ args: { marks: [{ kind: 'image', from: 0, to: 6 }] } })
    expect(parseDrawerCall(call({ ...image(0, 6), path: 'x.png' }))).toBe(null)
  })
})

describe('where an image mark finds a picture', () => {
  it('is an image at exactly the range, none a character off either end', () => {
    const text = 'a ![](x.png) b ![two](y.png) c'
    expect(found(text)).toEqual([{ from: 2, to: 12, path: 'notes/sub/x.png', alt: '' }, { from: 15, to: 28, path: 'notes/sub/y.png', alt: 'two' }])
    for (const [from, to] of [[1, 12], [3, 12], [2, 11], [2, 13], [2, 28], [0, text.length], [2, 999], [400, 410]] as const) expect(found(text, [image(from, to)]), `${from} ${to}`).toEqual([])
  })

  it('is given once for marks of several sets, in the order of the text', () => {
    expect(found('![](x.png) ![](y.png)', [image(11, 21), image(0, 10), image(11, 21)]).map(each => each.from)).toEqual([0, 11])
  })

  it('is found in a list, a quote, a heading and a link, by its own address and never the link\'s', () => {
    for (const text of ['- ![](x.png)', '> ![](x.png)', '# ![](x.png)', '**![](x.png)**', '[![](x.png)](https://a.b/y.png)', '[![](x.png)](y.png)']) expect(files(text), text).toEqual(['notes/sub/x.png'])
    expect(files('[![](https://a.b/y.png)](x.png)')).toEqual([])
  })

  it('takes the outer address of an image in an image\'s words only at the outer range', () => {
    expect(found('![![](x.png)](y.png)')).toEqual([{ from: 0, to: 20, path: 'notes/sub/y.png', alt: '![](x.png)' }, { from: 2, to: 12, path: 'notes/sub/x.png', alt: '' }])
  })

  it('is none in a table, in frontmatter or over two lines', () => {
    for (const text of ['| a |\n|---|\n| ![](x.png) |', '| ![](x.png) |\n|---|', '---\na: ![](x.png)\n---\n', '---\n\n![](x.png)\n\n---\n', '![a\nb](x.png)', '![](\nx.png)', '![](x.png\n"t")']) expect(files(text), JSON.stringify(text)).toEqual([])
    expect(files('---\na: b\n---\n![](x.png)')).toEqual(['notes/sub/x.png'])
  })

  it('is none where nothing is an image with an address of its own', () => {
    const texts = [
      '`![](x.png)`', '```\n![](x.png)\n```', '    ![](x.png)', '<!-- ![](x.png) -->', '\\![](x.png)', '[](x.png)', '![]()', '![](<>)', '![a]', '![a][b]\n\n[b]: x.png', '![b]\n\n[b]: x.png', '![[x.png]]', '![x.png]',
      '![](a b.png)', '![https://a.b/x.png]',
    ]
    for (const text of texts) expect(files(text), JSON.stringify(text)).toEqual([])
  })
})

describe("a picture's words", () => {
  it('are what is between its brackets, as written but for Markdown\'s escapes', () => {
    const words = (text: string) => found(text)[0]!.alt
    expect(['![a cat](x.png)', '![a \\[cat\\]](x.png "t")', '![a [cat]](x.png)', '![*a* <b>](x.png)'].map(words)).toEqual(['a cat', 'a [cat]', 'a [cat]', '*a* <b>'])
  })
})

describe('pictures nested in each other\'s words', () => {
  it('have only the outer one\'s words copied, so a long text in them is not copied for each', () => {
    const text = `${'!['.repeat(200)}${'x'.repeat(10_000)}${'](x.png)'.repeat(200)}`
    let copied = 0
    const doc = Object.create(Text.of([text])) as Text
    doc.sliceString = (from, to = text.length) => {
      copied += to - from
      return text.slice(from, to)
    }
    expect(markedImages(new Map([['a', marksIn(text)]]), doc, noteParser.parse(text), 'a.md')).toHaveLength(1)
    expect(copied).toBeLessThan(5 * text.length)
  })
})

describe('the file a picture names', () => {
  it('is worked out from the note\'s folder, or from the top of the notes folder after a slash', () => {
    expect(['x.png', './x.png', 'b/x.png', 'b/./c/x.png', '/x.png', '/b/x.png', '%2Fx.png'].map(each => file(each)))
      .toEqual(['notes/sub/x.png', 'notes/sub/x.png', 'notes/sub/b/x.png', 'notes/sub/b/c/x.png', 'x.png', 'b/x.png', 'x.png'])
    expect(file('x.png', 'a.md')).toBe('x.png')
  })

  it('may go up with .. while it ends inside the notes folder', () => {
    expect(['../x.png', '../../x.png', '../../00%20-%20Assets/x.png', 'b/../x.png', '/b/../x.png', '../../notes/sub/x.png'].map(each => file(each)))
      .toEqual(['notes/x.png', 'x.png', '00 - Assets/x.png', 'notes/sub/x.png', 'x.png', 'notes/sub/x.png'])
  })

  it('is none past the top of the notes folder, held there or come back in by a folder\'s name', () => {
    for (const each of ['../../../x.png', '../../../notes/x.png', '../../../../x.png', '/../x.png', '/b/../../x.png', '/../notes/sub/x.png', 'b/../../../../x.png']) expect(file(each), each).toBe(null)
    for (const each of ['../x.png', '../notes/x.png', '../a.md/../x.png', 'b/../../x.png']) expect(file(each, 'a.md'), each).toBe(null)
  })

  it('is judged after its %, taken off once', () => {
    expect(['%2e%2e%2fx.png', '%2E%2E/x.png', '..%2f..%2fx.png', 'a%20b.png', '%E5%9B%BE.png', 'x%2Epng'].map(each => file(each)))
      .toEqual(['notes/x.png', 'notes/x.png', 'x.png', 'notes/sub/a b.png', 'notes/sub/图.png', 'notes/sub/x.png'])
    for (const each of ['%2e%2e%2fx.png', '%2e%2e/x.png', '.%2e/x.png']) expect(file(each, 'a.md'), each).toBe(null)
    // Twice encoded, its % is a part of a name and climbs nowhere
    expect(file('b%252e%252e%252fx.png', 'a.md')).toBe('b%2e%2e%2fx.png')
  })

  it('is none with a broken %, a control character or a lone surrogate, one .. takes away again too', () => {
    for (const each of ['%.png', '%2.png', '%zz.png', '100%.png', '%ff.png', '%c0%ae%c0%ae/x.png', '%00.png', 'x.png%00', 'x%00.png', '%0a.png', '%7f.png', '%00/../x.png', 'x\ud800.png', '\ud800/../x.png']) expect(file(each), JSON.stringify(each)).toBe(null)
  })

  it('is none with a backslash, spelled or encoded, but for one Markdown escapes a sign with', () => {
    for (const each of ['b\\x.png', '..\\x.png', '\\\\server\\x.png', '\\\\x.png', '%5cx.png', '..%5cx.png', '%5c%5cserver/x.png', 'b%5c../x.png', 'b%5cc/../x.png']) expect(file(each), each).toBe(null)
    expect(file('a\\(1\\).png')).toBe('notes/sub/a(1).png')
    expect(file('\\../x.png', 'a.md')).toBe(null)
  })

  it('is none for a drive letter, a server or an address, one .. takes away again too', () => {
    const addresses = [
      'C:/x.png', 'C%3A/x.png', 'C:x.png', '/C:/x.png', '//server/x.png', '//server/share/../../x.png', '%2f%2fserver/x.png', '/%2fserver/x.png', '///x.png', 'https://a.b/x.png', 'HTTPS://a.b/x.png', 'http:x.png', 'https%3a//a.b/x.png',
      'https://a.b/../../x.png', 'https:/../x.png', 'data:image/png;base64,AAAA', 'data:image/svg+xml,x.svg', 'file:///x.png', 'file:/x.png', 'hetu://images/x.png', 'hetu:x.png', 'javascript:x.png', 'blob:x.png', 'x.png:s.png',
    ]
    for (const each of addresses) for (const spelled of [each, `<${each}>`]) expect(file(spelled), spelled).toBe(null)
  })

  it('is none through an empty segment or to a dot name', () => {
    for (const each of ['b//x.png', 'b//../x.png', 'b/', '/', '.', '..', '.x.png', '.git/x.png', 'b/.obsidian/x.png', '..\u200c/x.png', '\u200c.git/x.png']) expect(file(each), each).toBe(null)
  })

  // The folder it would end at is called like a picture here, so the extension alone would let it through
  it('is none for an address ending in . or .., which names a folder', () => {
    for (const each of ['.', './', '..', 'b/..', '%2e', '%2E%2e', './.']) expect(file(each, 'cat.png/n.md'), each).toBe(null)
    for (const each of ['..', '../.', 'b/../..']) expect(file(each, 'cat.png/deep/n.md'), each).toBe(null)
    expect(file('../x.png', 'cat.png/deep/n.md')).toBe('cat.png/x.png')
  })

  it('is one of the picture types by its extension in any case, and nothing else', () => {
    for (const each of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'PNG']) expect(file(`x.${each}`), each).toBe(`notes/sub/x.${each}`)
    for (const each of ['x', 'x.md', 'x.html', 'x.png.exe', 'x.pdf', 'png', 'x.png.', 'x.png%20', 'x.png?a=1', 'x.png#a', 'x.svg#a']) expect(file(each), each).toBe(null)
  })

  it('leaves out a title, takes an address in <> and one with brackets', () => {
    for (const each of ['x.png "t"', "x.png 't'", 'x.png (t)', 'x.png "../../../y.png"', 'x.png "https://a.b"', '<x.png>', '<x.png> "t"', ' x.png ']) expect(file(each), each).toBe('notes/sub/x.png')
    expect(['<a b.png>', '<a (1).png>', 'a(1).png', 'a[1].png', '<a\\>b.png>'].map(each => file(each)))
      .toEqual(['notes/sub/a b.png', 'notes/sub/a (1).png', 'notes/sub/a(1).png', 'notes/sub/a[1].png', 'notes/sub/a>b.png'])
    expect(files('![x [1]](x.png)')).toEqual(['notes/sub/x.png'])
    expect(files('![https://a.b/y.png](x.png)')).toEqual(['notes/sub/x.png'])
  })

  it('is none past the longest path an action takes', () => {
    const long = (length: number) => `/${'a/'.repeat(100)}${'b'.repeat(length - 204)}.png`
    expect(file(long(512))).toHaveLength(512)
    expect(file(long(513))).toBe(null)
  })
})

function editorOf(text: string, marks = marksIn(text), anchor = 0): EditorState {
  const made = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks] })
  return made.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }), selection: { anchor } }).state
}
// An image mark for each image the parse finds
function marksIn(text: string): Mark[] {
  const marks: Mark[] = []
  noteParser.parse(text).iterate({ enter: node => void (node.name === 'Image' && marks.push(image(node.from, node.to))) })
  return marks
}
const drawnIn = (state: EditorState) => state.field(pluginMarks).drawnImages.map(each => [each.from, each.to])

describe('an image mark in the editor', () => {
  it('draws the picture over its text and leaves the marks of others as they were', () => {
    const state = editorOf('a ![](x.png) b', [image(2, 12), { kind: 'mark', from: 0, to: 1, style: 'strong' }])
    const { drawn } = state.field(pluginMarks)
    const out: unknown[] = []
    for (const kind of ['marks', 'hidden', 'tables', 'images'] as const) drawn[kind].between(0, 14, (from, to) => void out.push([kind, from, to]))
    expect(out).toEqual([['marks', 0, 1], ['images', 2, 12]])
  })

  it('moves with an edit before it and goes with one that ends it', () => {
    const state = editorOf('a ![](x.png) b')
    const moved = state.update({ changes: { from: 0, insert: 'zz' } }).state
    expect(drawnIn(moved)).toEqual([[4, 14]])
    expect(drawnIn(moved.update({ changes: { from: 13, to: 14 } }).state)).toEqual([])
  })

  // The parse goes on after a note is opened, with no change to say so
  it('is drawn once the parse reaches it', () => {
    const text = `${'words\n\n'.repeat(60_000)}![](x.png)`
    const state = editorOf(text)
    expect([syntaxTree(state).length < text.length, drawnIn(state)]).toEqual([true, []])
    ensureSyntaxTree(state, text.length, 10_000)
    expect(drawnIn(state.update({}).state)).toEqual([[text.length - 10, text.length]])
  })
})

describe('a crafted note of pictures', () => {
  // Past the limits on what a block may cost, its text is plain, so nothing there is a picture however it is marked
  it('has none in the text past the most quotes around a line or past the time of its block', () => {
    const at = (text: string) => image(text.indexOf('!['), text.indexOf('![') + 10)
    const nested = (blocks: number) => `${'>'.repeat(blocks)}![](x.png)`
    expect(found(nested(MAX_BLOCKS - 1), [at(nested(MAX_BLOCKS - 1))])).toHaveLength(1)
    expect(found(nested(MAX_BLOCKS + 1), [at(nested(MAX_BLOCKS + 1))])).toEqual([])
    const costly = `${'*a* '.repeat(20_000)}![](x.png)\n\n![](x.png)`
    expect(found(costly, [at(costly), image(costly.length - 10, costly.length)]).map(each => each.from)).toEqual([costly.length - 10])
  })

  // Read again on each key, so a key has to stay quick with as many as a plugin may mark. Far over what each takes
  it.each([
    ['behind thousands of quote marks', `${'>'.repeat(5000)}${'![](x.png) '.repeat(MAX_MARKS)}`],
    ['behind as many quote marks as nest', `${'>'.repeat(MAX_BLOCKS - 1)}${'![](x.png) '.repeat(MAX_MARKS)}`],
    ['each on a line of quote marks', `${'>'.repeat(MAX_BLOCKS - 1)}![](x.png)\n`.repeat(MAX_MARKS)],
    ['nested deep', `${'!['.repeat(MAX_MARKS)}a${'](x.png)'.repeat(MAX_MARKS)}`],
  ])('takes a key in time with 5,000 %s', (_what, text) => {
    const spans = [...text.matchAll(/!\[\]\(x\.png\)/g)].map(each => image(each.index, each.index + 10))
    // Nested, each is marked where the parse would find it, from the outermost in
    const marks = spans.length > 0 ? spans : Array.from({ length: MAX_MARKS }, (_, i) => image(2 * i, text.length - 8 * i))
    const made = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks] })
    ensureSyntaxTree(made, text.length, 10_000)
    const marked = made.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }) }).state
    const start = performance.now()
    const typed = marked.update({ changes: { from: text.length, insert: ' x' } }).state
    const took = performance.now() - start
    expect(typed.field(pluginMarks).owned.size).toBe(1)
    expect(took).toBeLessThan(2000)
  }, 60_000)
})
