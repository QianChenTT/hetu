import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { type Mark, mark } from '../api/editor.ts'
import { parseDrawerCall } from '../api/ui.ts'
import { pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { imagesOf } from '../frontend/editor/image.ts'
import { markdownSupport, noteParser } from '../frontend/editor/markdown.ts'

// The image mark: a range alone, its file read from the note's text where the parse finds an image at exactly that range,
// worked out from the note's folder and never one outside the notes folder

const image = (from: number, to: number): Mark => ({ kind: 'image', from, to })

// Every range of a text as an image mark
function everyRange(text: string): Mark[] {
  const marks: Mark[] = []
  for (let from = 0; from < text.length; from++) for (let to = from + 1; to <= text.length; to++) marks.push(image(from, to))
  return marks
}

const found = (text: string, marks = everyRange(text), path = 'notes/sub/a.md') => imagesOf(marks, Text.of(text.split('\n')), noteParser.parse(text), path)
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
    expect(found(text)).toEqual([{ from: 2, to: 12, path: 'notes/sub/x.png' }, { from: 15, to: 28, path: 'notes/sub/y.png' }])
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
    expect(found('![![](x.png)](y.png)')).toEqual([{ from: 0, to: 20, path: 'notes/sub/y.png' }, { from: 2, to: 12, path: 'notes/sub/x.png' }])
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

describe('an image mark in the editor', () => {
  it('draws the note as it was, beside the marks of others', () => {
    const text = 'a ![](x.png) b'
    const drawn = (marks: Mark[]) => {
      const made = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks] })
      ensureSyntaxTree(made, text.length)
      const out: unknown[] = []
      const sets = made.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }) }).state.field(pluginMarks).drawn
      for (const kind of ['marks', 'hidden', 'tables'] as const) sets[kind].between(0, text.length, (from, to, value) => void out.push([kind, from, to, value.spec]))
      return out
    }
    const strong: Mark = { kind: 'mark', from: 0, to: 1, style: 'strong' }
    expect(drawn([image(2, 12)])).toEqual([])
    expect(drawn([strong])).toHaveLength(1)
    expect(drawn([image(2, 12), strong])).toEqual(drawn([strong]))
  })
})
