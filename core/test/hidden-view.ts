import type { EditorView, KeyBinding } from '@codemirror/view'
import { GFM, parser } from '@lezer/markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { broken, isReadable, swapped } from './line-oracle.ts'

// The drawer's editor on a real view of CodeMirror's beside lines a plugin hides whole (EP-19.18), for tests that run in
// happy-dom's page. That page has no layout, so a move up or down a line goes to the note's end at once. The e2e tests
// press those

const PLATFORMS = { mac: 'MacIntel', win: 'Win32' } as const
export type Platform = keyof typeof PLATFORMS

const HIDDEN = /^(?:=+|-{3,}|\*{3}|(?:```|~~~)\w*|## |> )/

// Marks as a plugin that hides setext underlines, rules, fences and the markers of headings and quotes sends them, a code
// block's two fences as one element
function marksOf(text: string): Mark[] {
  const marks: Mark[] = []
  let at = 0
  for (const line of text.split('\n')) {
    const hidden = HIDDEN.exec(line)?.[0].length ?? 0
    if (hidden > 0) marks.push({ kind: 'hide', from: at, to: at + hidden, ...(/^(?:```|~~~)/.test(line) ? { group: 'fence' } : {}) })
    at += line.length + 1
  }
  return marks
}

const STYLES: Record<string, 'strong' | 'em' | 'code' | 'strike' | 'link'> = { StrongEmphasis: 'strong', Emphasis: 'em', InlineCode: 'code', Strikethrough: 'strike', Link: 'link' }
const MARKERS = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'CodeInfo', 'LinkMark', 'URL', 'HeaderMark', 'QuoteMark', 'HorizontalRule'])
const LINES: Record<string, 'h1' | 'h2' | 'quote' | 'codeblock' | 'rule'> = { ATXHeading2: 'h2', SetextHeading1: 'h1', SetextHeading2: 'h2', Blockquote: 'quote', FencedCode: 'codeblock', HorizontalRule: 'rule' }
const markdown = parser.configure(GFM)
const groupOf = ({ name, from }: { name: string, from: number }) => `${name.toLowerCase()}${from}`

// Marks in the shape the hidden-marks plugin sends them, from a parse of the text: an element's style over it, its line
// style on each of its lines and its markers hidden one by one, a bullet drawn as a widget
export function pluginShaped(text: string): Mark[] {
  const marks: Mark[] = []
  markdown.parse(text).iterate({
    enter(node) {
      const { name, from, to } = node
      let parent = node.node.parent ?? node
      // A quote's marker on a line of code in it is parsed as the code's, and the plugin sends it as the quote's
      if (name === 'QuoteMark') while (parent.name !== 'Blockquote' && parent.node.parent !== null) parent = parent.node.parent
      // Text in brackets alone is no link
      if (name === 'Link' && node.node.getChild('URL') === null) return false
      const style = STYLES[name]
      if (style !== undefined) marks.push({ kind: 'mark', from, to, style })
      const line = LINES[name]
      if (line !== undefined) {
        for (let at = text.lastIndexOf('\n', from - 1) + 1; at <= to; at = text.indexOf('\n', at) + 1) {
          marks.push({ kind: 'line', from: at, style: line, group: groupOf(node) })
          if (!text.includes('\n', at)) break
        }
      }
      if (name === 'ListMark' && text[from] === '-') marks.push({ kind: 'widget', from, to, text: '•', group: groupOf(parent) })
      if (!MARKERS.has(name)) return
      // A heading's or a quote's marker is hidden with the space beside it
      const opens = from === parent.from
      const start = name === 'HeaderMark' && !opens && text[from - 1] === ' ' ? from - 1 : from
      const end = (name === 'QuoteMark' || (name === 'HeaderMark' && opens)) && text[to] === ' ' ? to + 1 : to
      marks.push({ kind: 'hide', from: start, to: end, group: groupOf(name === 'HorizontalRule' ? node : parent), ...name === 'HorizontalRule' ? {} : { edge: opens ? 'open' : 'close' } })
    },
  })
  for (const { index, 0: all } of text.matchAll(/==[^=\n]+==/g)) {
    const group = groupOf({ name: 'Highlight', from: index })
    const to = index + all.length
    marks.push({ kind: 'mark', from: index, to, style: 'highlight' }, { kind: 'hide', from: index, to: index + 2, group, edge: 'open' }, { kind: 'hide', from: to - 2, to, group, edge: 'close' })
  }
  return marks
}

// happy-dom tells of a change of the page's selection at once, also in the middle of CodeMirror's own update, where a
// browser tells of it later. So CodeMirror hears of none
export const quietSelection = (event: Event) => event.stopImmediatePropagation()

const open: EditorView[] = []
afterEach(() => {
  for (const view of open.splice(0)) view.destroy()
})

// The editor as the drawer makes it. CodeMirror reads the platform once as it loads, so a test file has one
export async function editorOn(platform: Platform) {
  vi.stubGlobal('navigator', { platform: PLATFORMS[platform], userAgent: '', vendor: '', maxTouchPoints: 0 })
  const { EditorViews, editorKeys } = await import('../frontend/editor/editor.ts')
  const { EditorStore } = await import('../frontend/editor/store.ts')
  const { hiddenKeys } = await import('../frontend/editor/hidden-rules.ts')
  const { EditorView, keymap, runScopeHandlers } = await import('@codemirror/view')
  const { EditorState } = await import('@codemirror/state')
  // Loaded before, CodeMirror goes by another platform and the keys a test presses do nothing (EP-19.108)
  const probe = new EditorView({ state: EditorState.create({ extensions: keymap.of([{ [platform]: 'F9', run: () => true }]) }) })
  const reads = runScopeHandlers(probe, new KeyboardEvent('keydown', { key: 'F9', keyCode: 120 }), 'editor')
  probe.destroy()
  if (!reads) throw new Error(`CodeMirror loaded before the platform was ${platform}: import it after editorOn, by await import()`)
  window.addEventListener('selectionchange', quietSelection, true)
  const note = async (text: string, marked = true) => {
    const host = document.createElement('div')
    document.body.append(host)
    const by: string[] = []
    const views = new EditorViews(host, new EditorStore(() => null), {
      created() {}, changed: (_instance, _changes, who) => void by.push(who), key: () => false, link() {}, viewport() {}, releaseHeld() {},
    // The next frame comes right after each act, so what waits for one is drawn before the act is settled
    }, '', platform === 'mac', run => queueMicrotask(run))
    views.create('n', text)
    const view = EditorView.findFromDOM(host) as EditorView
    const instance = views.instance('n')!
    open.push(view)
    const now = () => view.state.doc.toString()
    // Each act with the drawer's settling after it
    const settled = () => new Promise<void>(resolve => queueMicrotask(resolve))
    const act = (run: () => void) => {
      run()
      return settled()
    }
    const made = {
      view, views,
      text: now,
      head: () => view.state.selection.main.head,
      // Who the drawer was told made each change
      by,
      hidden: () => [...view.contentDOM.querySelectorAll('.cm-hetu-hidden')].map(each => each.textContent),
      // The lines drawn as a quote's
      quoted: () => [...view.contentDOM.querySelectorAll('.cm-hetu-line-quote')].map(each => each.textContent),
      // The text as it saves
      saved: () => views.text('n'),
      compose: () => act(() => void view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))),
      // The plugin marks the text as it is
      answer: (marks = marksOf(now()), owner = 'marks') => act(() => instance.setMarks(owner, 's', marks)),
      stop: () => act(() => instance.clearMarks('marks')),
      edit: (changes: { from: number, to?: number, insert?: string }, caret?: number) => act(() => instance.apply(view.state.changes(changes), 'other', caret === undefined ? undefined : { anchor: caret, head: caret })),
      // The note's text put in by the drawer, as an outside change or else a restored draft
      replace: (text: string, remote: boolean) => act(() => views.replace('n', text, remote)),
      change: (changes: { from: number, to?: number, insert?: string }, userEvent: string, caret?: number) => act(() => view.dispatch({ changes, userEvent, ...caret === undefined ? {} : { selection: { anchor: caret } } })),
      range: (anchor: number, head: number) => act(() => view.dispatch({ selection: { anchor, head } })),
      put: (at: number, userEvent?: string) => act(() => view.dispatch({ selection: { anchor: at }, ...userEvent === undefined ? {} : { userEvent } })),
      press: (key: KeyboardEventInit) => act(() => void view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }))),
      cut: (span: { from: number, to: number }) => act(() => view.dispatch({ changes: span, selection: { anchor: span.from }, userEvent: 'delete.cut' })),
      // An event of the page's own, such as a paste, with what it carries. Answers whether nothing took it
      async tell(type: string, carries: object = {}) {
        const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), carries)
        await act(() => void view.contentDOM.dispatchEvent(event))
        return !event.defaultPrevented
      },
      // An item of the Edit menu picked with focus in the note. Answers whether the note did it
      async pick(which: Parameters<typeof views.edit>[0]) {
        view.focus()
        let did = false
        await act(() => void (did = views.edit(which)))
        return did
      },
      // A key's text as the browser gives it, which puts it in place of the selection when nothing took it
      async input(text: string) {
        if (await made.tell('beforeinput', { inputType: 'insertText', data: text })) await made.type(text)
      },
      type: (char: string) => act(() => view.dispatch({ ...view.state.replaceSelection(char), userEvent: 'input.type' })),
      // Keys typed one at a time, the plugin's marks in after each
      async keys(text: string) {
        for (const char of text) {
          await (char === '\n' ? made.press({ key: 'Enter' }) : made.type(char))
          await made.answer()
        }
      },
    }
    if (marked) await made.answer()
    return made
  }
  return { keys: [...hiddenKeys, ...editorKeys], note }
}
type Editor = Awaited<ReturnType<typeof editorOn>>

// A press of a key as a binding names it
export function pressOf(name: string, platform: Platform): KeyboardEventInit {
  const parts = name.split(/-(?!$)/)
  const key = parts.pop() as string
  const mod = parts.includes('Mod')
  const mac = platform === 'mac'
  // A letter comes with Shift as its capital, and CodeMirror then reads the key's own code
  const letter = parts.includes('Shift') && /^[a-z]$/.test(key)
  return {
    ...letter ? { key: key.toUpperCase(), keyCode: key.toUpperCase().charCodeAt(0) } : { key }, altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'),
    ctrlKey: parts.includes('Ctrl') || (mod && !mac), metaKey: parts.includes('Cmd') || (mod && mac),
  }
}

// The names the platform gives the bindings, with Shift too for one that has a command for it
function namesOf(keys: readonly KeyBinding[], platform: Platform): string[] {
  return [...new Set(keys.flatMap(binding => {
    const name = binding[platform] ?? binding.key
    if (name === undefined) return []
    return [...binding.run === undefined ? [] : [name], ...binding.shift === undefined ? [] : [`Shift-${name}`]]
  }))]
}

// Where a key pressed from a place until it stops ends up, null for a key that changes the text
async function pressed(editor: Editor, text: string, from: number, key: KeyboardEventInit): Promise<number | null> {
  const note = await editor.note(text)
  await note.put(from)
  // Some keys go back and forth, such as the one to a matching bracket, so no more presses than there are places
  for (let last = -1, times = 0; last !== note.head() && times <= text.length; times++) {
    last = note.head()
    await note.press(key)
    if (note.text() !== text) return null
  }
  return note.head()
}

const NOTES = [
  ['a setext underline', 'one Title\n===\nbody two'],
  ['a rule right under text', 'one above\n***\nbelow two'],
  ['a rule after an empty line', 'one above\n\n---\n\nbelow two'],
  ['two rules one after another', 'one above\n***\n***\nbelow two'],
  ['a code block', 'one above\n```js\ncode x\n```\nbelow two'],
  ['a rule that ends it', 'one above\nmore two\n***'],
  ['a rule that starts it', '***\none above\nbelow two'],
] as const

// Every key of the whole keymap that goes from one end of a note to the other does so past its hidden lines. The note
// without those lines says which keys do. some are ones that must be among them
export function everyMotion(platform: Platform, some: string[]): void {
  describe('every key that moves the caret', () => {
    it.each(NOTES)('goes past %s both ways', async (_what, text) => {
      const editor = await editorOn(platform)
      const seen = text.split('\n').filter(line => !HIDDEN.test(line)).join('\n')
      const first = text.startsWith('***') ? 4 : 0
      const last = text.endsWith('***') ? text.length - 4 : text.length
      const moved: string[] = []
      const stuck: string[] = []
      for (const name of namesOf(editor.keys, platform)) {
        const key = pressOf(name, platform)
        if (await pressed(editor, seen, 0, key) === seen.length) {
          moved.push(name)
          const end = await pressed(editor, text, first, key)
          if (end === null || end < last) stuck.push(`${name} down stops at ${end}`)
        }
        if (await pressed(editor, seen, seen.length, key) === 0) {
          moved.push(name)
          const end = await pressed(editor, text, last, key)
          if (end === null || end > first) stuck.push(`${name} up stops at ${end}`)
        }
      }
      expect(stuck).toEqual([])
      expect(moved).toEqual(expect.arrayContaining(some))
    })
  })
}

// Blocks as notes have them, each line with a text of its own. A number makes one its own, by its length where a letter would
// change what it is
const of = (char: string, length: number) => char.repeat(length)
const BLOCKS: ((n: number) => string)[] = [
  n => `text ${n}`, n => `text ${n}`, () => '', () => '', n => `**bold ${n}** here`, n => `one **bold ${n}\nto here ${n}** two`,
  n => `Title ${n}\n${of('=', n + 3)}`, n => `long ${n}\ntitle ${n}\n${of('=', n + 3)}`, n => `## Head ${n}`, n => of('*', n + 3), n => `\n${of('-', n + 3)}`,
  n => `${of('`', n + 3)}js\ncode ${n}\n${of('`', n + 3)}`, n => `${of('~', n + 3)}\ncode ${n}\nmore ${n}\n${of('~', n + 3)}`,
  n => `> quote ${n}`, n => `> quote ${n}\n> goes on ${n}`, n => `> ${of('`', n + 3)}\n> code ${n}\n> ${of('`', n + 3)}`, n => `- item ${n}\n- **item** ${n}`,
]

// Keys with rules of their own: those that delete and those that break the line at the caret
const OWN = /^(?:.*(?:Backspace|Delete)|(?:Shift-)?Enter|Ctrl-(?:Alt-)?h|Ctrl-[dko])$/

// Every other key of the whole keymap that changes text leaves hidden text with its element, over random notes. keys are the
// ones there are
export function everyLineKey(platform: Platform, keys: string[]): void {
  describe('every key that changes lines', () => {
    it('moves, takes, copies and parts no hidden text without its element', async () => {
      const editor = await editorOn(platform)
      const found: string[] = []
      for (const name of namesOf(editor.keys, platform)) {
        for (const [anchor, head] of [[12, 12], [10, 25]]) {
          const it = await editor.note('one two\n  three four\nfive six', false)
          await it.range(anchor, head)
          await it.press(pressOf(name, platform))
          if (it.text() !== 'one two\n  three four\nfive six' && !OWN.test(name) && !found.includes(name)) found.push(name)
        }
      }
      expect(found.sort()).toEqual([...keys].sort())
      let seed = 11
      const random = (below: number) => {
        seed = (seed * 48271) % 2147483647
        return seed % below
      }
      const wrong: string[] = []
      let changed = 0
      for (let run = 0; run < 400; run++) {
        const text = Array.from({ length: 2 + random(4) }, (_, n) => BLOCKS[random(BLOCKS.length)](n)).join(random(2) === 0 ? '\n' : '\n\n')
        if (!isReadable(text)) continue
        const marks = pluginShaped(text)
        // Some with the line breaks of Windows, which count as one character
        const breaks = random(4) === 0 ? '\r\n' : '\n'
        for (const name of found) {
          const it = await editor.note(text.replaceAll('\n', breaks), false)
          await it.answer(marks)
          await it.range(random(text.length + 1), random(3) === 0 ? random(text.length + 1) : it.head())
          if (random(3) !== 0) await it.put(random(text.length + 1))
          const { from, to, empty } = it.view.state.selection.main
          const { doc } = it.view.state
          await it.press(pressOf(name, platform))
          if (it.text() === text) continue
          changed++
          if (text.includes('\n') && it.saved() !== it.text().replaceAll('\n', breaks)) wrong.push(`${name} mixes the line breaks of ${JSON.stringify(text)}`)
          const last = doc.lineAt(!empty && doc.lineAt(to).from === to ? to - 1 : to).number - 1
          const why = name.endsWith('Ctrl-t') ? (swapped(text, marks, it.text()) ? 'hidden text swapped' : null) : broken(text, marks, it.text(), doc.lineAt(from).number - 1, last)
          if (why !== null) wrong.push(`${name} at ${from}-${to} of ${JSON.stringify(text)} gives ${JSON.stringify(it.text())}, ${why}`)
        }
        for (const view of open.splice(0)) view.destroy()
      }
      expect(wrong.length, wrong.sort((a, b) => a.length - b.length).slice(0, 12).join('\n')).toBe(0)
      expect(changed).toBeGreaterThan(1500)
    })
  })
}
