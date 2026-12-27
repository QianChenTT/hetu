// @vitest-environment happy-dom
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, type StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { EditorViews, pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { hiddenRules } from '../frontend/editor/hidden-rules.ts'
import { type ImageUrl, imageRules, noteMoved } from '../frontend/editor/image-widget.ts'
import { markdownSupport, noteParser } from '../frontend/editor/markdown.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { until } from './until.ts'

// The picture drawn over a picture's Markdown, on a real view of CodeMirror's in happy-dom's page, which loads nothing: a
// test says when a load ends and how. The e2e tests load real files

const open: EditorView[] = []
afterEach(() => {
  for (const view of open.splice(0)) view.destroy()
})

// An image mark for each image the parse finds
function marksOf(text: string): Mark[] {
  const marks: Mark[] = []
  noteParser.parse(text).iterate({ enter: node => void (node.name === 'Image' && marks.push({ kind: 'image', from: node.from, to: node.to })) })
  return marks
}
const marked = (owner: string, marks: Mark[], set = 's') => setMarks.of({ owner, set, marks })

// reads says which plugin reads which file. Each picture main was asked for is in asked and each load begun in begun
function noteOf(text: string, marks: Record<string, Mark[]> = { a: marksOf(text) }, reads: (plugin: string, path: string) => boolean = () => true, path = 'sub/n.md') {
  const asked: string[] = []
  const begun: HTMLImageElement[] = []
  const make = document.createElement.bind(document)
  document.createElement = ((name: string, options?: ElementCreationOptions) => {
    const made = make(name, options)
    if (name === 'img') queueMicrotask(() => { if ((made as HTMLImageElement).getAttribute('src')?.startsWith('hetu:') === true) begun.push(made as HTMLImageElement) })
    return made
  }) as typeof document.createElement
  const ask: ImageUrl = (plugin, file) => {
    asked.push(`${plugin} ${file}`)
    return Promise.resolve(reads(plugin, file) ? `hetu://images/${asked.length}` : null)
  }
  const host = make('div')
  document.body.append(host)
  const state = EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [markdownSupport(), imageRules(path, ask, at => at.field(pluginMarks).drawnImages), pluginMarks] })
  ensureSyntaxTree(state, text.length)
  const view = new EditorView({ parent: host, state })
  open.push(view)
  const send = (...effects: StateEffect<unknown>[]) => view.dispatch({ effects })
  send(...Object.entries(marks).map(([owner, each]) => marked(owner, each)))
  return {
    view, asked, begun, send,
    boxes: () => [...view.contentDOM.querySelectorAll('.cm-hetu-image')],
    // What each drawn box holds: its text, or the picture's words
    seen: () => [...view.contentDOM.querySelectorAll('.cm-hetu-image')].map(box => (box.querySelector('img') === null ? box.textContent : `<${box.querySelector('img')!.alt}>`)),
    async end(how: 'load' | 'error', nth = 0) {
      await until(() => begun.length > nth)
      begun[nth]!.dispatchEvent(new Event(how))
      await new Promise(resolve => setTimeout(resolve))
    },
  }
}
const turn = () => new Promise(resolve => setTimeout(resolve))

const TEXT = 'a ![cat](x.png) b\n\nend'

describe('a marked picture', () => {
  it('is its Markdown as text until it has loaded, then the picture with its words', async () => {
    const note = noteOf(TEXT)
    expect(note.seen()).toEqual(['![cat](x.png)'])
    await until(() => note.begun.length === 1)
    expect([note.seen(), note.asked]).toEqual([['![cat](x.png)'], ['a sub/x.png']])
    await note.end('load')
    expect(note.seen()).toEqual(['<cat>'])
    expect(note.begun[0]!.draggable).toBe(false)
    expect(note.view.state.doc.toString()).toBe(TEXT)
  })

  it('stays text when no plugin reads it or it can\'t be loaded, asked for once', async () => {
    const refused = noteOf(TEXT, undefined, () => false)
    await turn()
    expect([refused.seen(), refused.asked, refused.begun]).toEqual([['![cat](x.png)'], ['a sub/x.png'], []])
    const broken = noteOf(TEXT)
    await broken.end('error')
    expect([broken.seen(), broken.asked]).toEqual([['![cat](x.png)'], ['a sub/x.png']])
  })

  it('is asked for by nothing when the text names no file of the notes folder', async () => {
    const text = '![a](https://a.b/x.png) ![b](../../x.png) ![c](C:/x.png) ![d](x.md) ![e](../sub/x.png/..) ![f](data:image/png;base64,AA) end'
    const note = noteOf(text)
    await turn()
    expect([note.boxes(), note.asked]).toEqual([[], []])
  })

  // R1: the read is the marking plugin's, so another's mark never shows what only the first may read, nor the other way
  it('of two plugins is drawn once, by the first in the order of ids whose read shows it', async () => {
    const marks = marksOf(TEXT)
    const second = noteOf(TEXT, { zed: marks, amy: marks }, plugin => plugin === 'zed')
    await second.end('load')
    expect([second.seen(), second.asked]).toEqual([['<cat>'], ['amy sub/x.png', 'zed sub/x.png']])
    const first = noteOf(TEXT, { zed: marks, amy: marks })
    await first.end('load')
    expect([first.seen(), first.asked]).toEqual([['<cat>'], ['amy sub/x.png']])
  })

  it('goes with the plugin whose read shows it, though another marks it still, and is asked of no plugin that marks another', async () => {
    const text = '![one](x.png) ![two](y.png) end'
    const [one, two] = marksOf(text)
    const note = noteOf(text, { amy: [one!, two!], zed: [one!] }, plugin => plugin === 'amy')
    await note.end('load', 0)
    await note.end('load', 1)
    expect(note.seen()).toEqual(['<one>', '<two>'])
    note.send(marked('amy', []))
    await turn()
    expect(note.seen()).toEqual(['![one](x.png)'])
    expect(note.asked).toEqual(['amy sub/x.png', 'amy sub/y.png', 'zed sub/x.png'])
  })

  it('shows its Markdown with a caret in it or at an edge or a selection ending in it, and is drawn again past it', () => {
    const [from, to] = [2, 15]
    for (const [anchor, head, drawn] of [
      [from, from, 0], [from + 1, from + 1, 0], [to, to, 0], [from - 1, from - 1, 1], [to + 1, to + 1, 1],
      [0, from, 1], [0, from + 1, 0], [to, 20, 1], [to - 1, 20, 0], [from, to, 1], [0, 20, 1],
    ] as const) {
      const note = noteOf(TEXT)
      note.view.dispatch({ selection: { anchor, head } })
      expect(note.boxes().length, `${anchor} ${head}`).toBe(drawn)
    }
  })

  it('keeps its element while its text moves or a plugin sends the same mark again, asked for once', async () => {
    const note = noteOf(TEXT)
    await note.end('load')
    const [box] = note.boxes()
    note.view.dispatch({ changes: { from: 0, insert: 'more ' } })
    note.send(marked('a', marksOf(note.view.state.doc.toString())))
    await turn()
    expect(note.boxes()).toEqual([box])
    expect([note.seen(), note.asked.length]).toEqual([['<cat>'], 1])
  })

  it('whose address changes while it loads drops that load and asks for the new one', async () => {
    const note = noteOf(TEXT)
    await until(() => note.begun.length === 1)
    const at = TEXT.indexOf('x.png')
    note.view.dispatch({ changes: { from: at, to: at + 1, insert: 'y' } })
    expect(note.begun[0]!.hasAttribute('src')).toBe(false)
    await note.end('load', 0)
    expect(note.seen()).toEqual(['![cat](y.png)'])
    await note.end('load', 1)
    expect([note.seen(), note.asked]).toEqual([['<cat>'], ['a sub/x.png', 'a sub/y.png']])
  })

  it('begins no load once its plugin stopped, the caret came to it or the editor went while main was asked', async () => {
    for (const away of [
      (note: ReturnType<typeof noteOf>) => note.send(marked('a', [])),
      (note: ReturnType<typeof noteOf>) => note.view.dispatch({ selection: { anchor: 4 } }),
      (note: ReturnType<typeof noteOf>) => note.view.destroy(),
    ]) {
      const note = noteOf(TEXT)
      expect(note.asked).toHaveLength(1)
      away(note)
      await turn()
      expect(note.begun).toEqual([])
    }
  })

  it('asks no other plugin once it went while it loaded', async () => {
    const marks = marksOf(TEXT)
    const note = noteOf(TEXT, { amy: marks, zed: marks })
    await until(() => note.begun.length === 1)
    note.view.dispatch({ selection: { anchor: 4 } })
    await turn()
    expect(note.asked).toEqual(['amy sub/x.png'])
  })

  // Its height kept for another plugin would tell that one how tall a picture is it may not read
  it('keeps the height it was drawn at for the plugins that marked it alone', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(77)
    const text = '![tall](tall.png) end'
    const first = noteOf(text)
    await first.end('load')
    await until(() => (noteOf(text).boxes()[0] as HTMLElement).style.minHeight === '77px')
    expect((noteOf(text, { b: marksOf(text) }).boxes()[0] as HTMLElement).style.minHeight).toBe('')
    height.mockRestore()
  })

  it('is worked out from the note\'s new folder once the note moved', async () => {
    const note = noteOf('![a](x.png) ![b](/y.png) end')
    await turn()
    note.send(noteMoved.of('other/deep/n.md'))
    await turn()
    expect(note.asked).toEqual(['a sub/x.png', 'a y.png', 'a other/deep/x.png'])
  })

  it('is worked out from the folder of the note the drawer opened', async () => {
    const asked: string[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const views = new EditorViews(host, new EditorStore(() => null), {
      created() {}, changed() {}, key: () => false, link() {}, viewport() {}, releaseHeld() {},
      imageUrl: (plugin, file) => {
        asked.push(`${plugin} ${file}`)
        return Promise.resolve(null)
      },
    }, '', false, run => run())
    const text = 'top\n\n![a](x.png)'
    views.create('n', text, 'sub/n.md')
    open.push(EditorView.findFromDOM(host)!)
    views.instance('n')!.setMarks('a', 's', marksOf(text))
    await turn()
    expect(asked).toEqual(['a sub/x.png'])
  })
})

describe('other marks beside a picture', () => {
  const [from, to] = [2, 15]
  const hide = (a: number, b: number): Mark => ({ kind: 'hide', from: a, to: b })
  const hidden = (note: ReturnType<typeof noteOf>) => {
    const out: number[][] = []
    note.view.state.field(pluginMarks).drawn.hidden.between(0, 99, (a, b) => void out.push([a, b]))
    return out
  }

  it('inside one are not drawn, with the caret in its Markdown neither', () => {
    const note = noteOf(TEXT, { a: marksOf(TEXT), b: [hide(from, from + 2), hide(from + 5, to), hide(to, to + 1)] })
    expect([hidden(note), note.boxes().length]).toEqual([[[to, to + 1]], 1])
    note.view.dispatch({ selection: { anchor: from + 3 } })
    expect([hidden(note), note.boxes().length]).toEqual([[[to, to + 1]], 0])
  })

  // The rules for hidden text move a caret off a hidden range in a microtask, so a loop would never give the page a turn.
  // Updates past a bound are dropped here, or a red run would never end
  it.each([
    ['one plugin hides it whole and what follows it', '![](x.png)abcdef', [[0, 10], [10, 13]], [0, 10]],
    ['another hides the signs of a link around it', '[![](x.png)](b.md) words', [[0, 1], [1, 11], [11, 18]], [1, 11]],
    ['another hides the signs of bold around it', '**![](x.png)** words', [[0, 2], [2, 12], [12, 14]], [2, 12]],
  ] as const)('leave the caret at rest beside it when %s', async (_says, line, hides, [start, end]) => {
    const text = `top\n\n${line}\n\nend`
    for (const at of [0, start, end, hides.at(-1)![1]]) {
      let updates = 0
      const view: EditorView = new EditorView({
        state: EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [markdownSupport(), hiddenRules, imageRules('a.md', () => Promise.resolve(null), state => state.field(pluginMarks).drawnImages), pluginMarks] }),
        dispatch: tr => { if (++updates <= 50) view.update([tr]) },
      })
      open.push(view)
      view.dispatch({ effects: marked('pics', [{ kind: 'image', from: 5 + start, to: 5 + end }]) })
      view.dispatch({ effects: marked('hider', hides.map(([a, b]) => hide(5 + a, 5 + b))) })
      await turn()
      updates = 0
      view.dispatch({ selection: { anchor: 5 + at } })
      await turn()
      // A loop ends too, by the limit on the moves of a caret, but only after five
      expect(updates, `caret at ${at}`).toBeLessThan(5)
    }
  })

  it('over an edge of it or over more than it leave it as text, and a widget at its edge stays', () => {
    for (const mark of [hide(0, from + 1), hide(to - 1, to + 1), hide(0, to + 1), hide(0, to)]) expect(noteOf(TEXT, { a: marksOf(TEXT), b: [mark] }).boxes(), JSON.stringify(mark)).toEqual([])
    const note = noteOf(TEXT, { a: marksOf(TEXT), b: [{ kind: 'widget', from, to: from, text: '<' }, { kind: 'widget', from: to, to, text: '>' }, { kind: 'widget', from: from + 3, to: from + 3, text: '!' }] })
    expect([hidden(note), note.boxes().length]).toEqual([[[from, from], [to, to]], 1])
  })

  it('leave out a picture in another\'s words, whichever plugin marks which', () => {
    const text = '![![in](x.png)](y.png) end'
    const [outer, inner] = marksOf(text)
    const both = noteOf(text, { a: [inner!], b: [outer!] })
    expect([both.seen(), both.view.state.field(pluginMarks).drawnImages.map(each => each.path)]).toEqual([['![![in](x.png)](y.png)'], ['sub/y.png']])
    expect(noteOf(text, { a: [inner!] }).seen()).toEqual(['![in](x.png)'])
  })
})
