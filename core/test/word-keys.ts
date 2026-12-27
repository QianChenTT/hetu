import { EditorSelection, Text } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, type Platform, pluginShaped, pressOf } from './hidden-view.ts'

// The keys that move the caret by a character, a word, an element or to a matching bracket beside hidden markers, for a
// test file on each platform (EP-19.33). What the human sees is read from the text and the marks alone

const NOTES = [
  'x **bold** y', 'x *it* y', 'x ==hi== y', 'x `co de` y', 'x [t](http://u.v) y', 'x ~~st~~ y', 'x ***both*** y', 'a**b**c d', '**bo** z', 'z **bo**',
  '**a** **b** **c**', 'x **a *b* c** y', 'x **(hi)** y', 'x **"q"** y', 'one **two**\n**three** four', '> quo ted\n> more on', 'top\n\n> quo ted\n\nend',
  'top\n\n> > deep er\n> > up', '> **bo** x\n> *i*', '- a **b**\n- c d', 'top\n\n## Head ing\n\nend', 'top\n***\nend on', 'top\n\n```js\nco de\n```\n\nend', '中文 **粗体字** 好',
]
// The keys that go one step, whose name says the way
const STEPS = {
  mac: { char: ['Arrow*', 'Ctrl-f', 'Ctrl-b'], word: ['Alt-Arrow*'], element: ['Ctrl-Arrow*'] },
  win: { char: ['Arrow*'], word: ['Mod-Arrow*'], element: ['Alt-Arrow*'] },
}
const named = (names: readonly string[]) => names.flatMap(name => (name.includes('*') ? [name.replaceAll('*', 'Right'), name.replaceAll('*', 'Left')] : [name]))
const isRight = (name: string) => /Right$|-f$/.test(name)

// The text between two places that the human sees, a widget as one sign
function seenIn(text: string, marks: readonly Mark[], from: number, to: number): string {
  let out = ''
  for (let at = from; at < to; at++) {
    const over = (kind: Mark['kind']) => marks.find(mark => mark.kind === kind && 'to' in mark && mark.from <= at && (mark.to ?? 0) > at)
    if (over('hide') !== undefined) continue
    const widget = over('widget')
    out += widget === undefined ? text[at] : widget.from === at ? '•' : ''
  }
  return out
}

export function everyStep(platform: Platform): void {
  describe('a key that moves by a step beside hidden text', () => {
    for (const [by, names] of Object.entries(STEPS[platform])) {
      it.each(named(names).flatMap(name => [name, `Shift-${name}`]))(`moves by one ${by} and never stays with something seen ahead: %s`, async name => {
        const { note } = await editorOn(platform)
        const wrong: string[] = []
        for (const text of NOTES) {
          const marks = pluginShaped(text)
          const at = await note(text, false)
          await at.answer(marks)
          const rests = new Set<number>()
          for (let pos = 0; pos <= text.length; pos++) {
            await at.put(pos)
            rests.add(at.head())
          }
          const first = Math.min(...rests)
          for (const pos of rests) {
            await at.put(pos)
            await at.press(pressOf(name, platform))
            const head = at.head()
            const say = (what: string) => wrong.push(`${JSON.stringify(text)} ${what} ${pos} to ${head}`)
            const ahead = isRight(name) ? seenIn(text, marks, pos, text.length) : seenIn(text, marks, first, pos)
            if (ahead !== '' && (isRight(name) ? head <= pos : head >= pos)) say('stays')
            const passed = seenIn(text, marks, Math.min(pos, head), Math.max(pos, head))
            if (by === 'word' && (passed.match(/[\p{L}\p{N}]+/gu) ?? []).length > 1) say('passes a word')
            if (by === 'char' && !name.startsWith('Shift') && [...passed.replace(/\n+(?:• ?)?/g, '|')].length > 1) say('passes a character')
          }
        }
        expect(wrong).toEqual([])
      })
    }
  })

  describe('a word key beside a widget over several characters', () => {
    const text = '- [ ] do it\n- [x] done'
    const marks: Mark[] = [{ kind: 'task', from: 0, to: 6 }, { kind: 'task', from: 12, to: 18 }]
    const word = named(STEPS[platform].word)
    const went = async (from: number, name: string) => {
      const { note } = await editorOn(platform)
      const at = await note(text, false)
      await at.answer(marks)
      await at.put(from)
      const heads: number[] = []
      for (let press = 0; press < 5; press++) {
        await at.press(pressOf(name, platform))
        heads.push(at.head())
      }
      return heads
    }

    it("goes past a task's box whole and never into it", async () => {
      expect(await went(6, word[0])).toEqual([8, 11, 18, 22, 22])
      expect(await went(22, word[1])).toEqual([18, 9, 6, 6, 6])
    })

    it("takes the note's first box into a selection", async () => {
      expect(await went(22, `Shift-${word[1]}`)).toEqual([18, 12, 9, 6, 0])
    })
  })

  describe('a key toward lines hidden whole', () => {
    const forward = named([...STEPS[platform].char, ...STEPS[platform].word]).filter(isRight)

    it.each(forward)('stays when they reach the end of the note and asks about each once: %s', async name => {
      const { note } = await editorOn(platform)
      const text = `ab\n${Array.from({ length: 1500 }, () => 'xy').join('\n')}`
      const at = await note(text, false)
      await at.answer(Array.from({ length: 1500 }, (_, i) => ({ kind: 'hide', from: 3 + 3 * i, to: 5 + 3 * i })))
      await at.put(2)
      const asked = vi.spyOn(Text.prototype, 'lineAt')
      await at.press(pressOf(name, platform))
      const { length } = asked.mock.calls
      asked.mockRestore()
      expect(at.head()).toBe(2)
      expect(length).toBeLessThan(100_000)
    })
  })

  // What a press selects shows nothing where it is a line hidden whole, so the press goes on (EP-19.106)
  describe('Shift with a step key over lines hidden whole', () => {
    const [on, back] = named(STEPS[platform].word)
    const run = 'top one\nxy a\nxy b\nxy c\nend on'
    const lines: Mark[] = [8, 13, 18].map(from => ({ kind: 'hide', from, to: from + 4 }))
    const went = async (text: string, marks: Mark[], from: number, name: string, presses: number) => {
      const { note } = await editorOn(platform)
      const at = await note(text, false)
      await at.answer(marks)
      await at.put(from)
      const heads: number[] = []
      for (let press = 0; press < presses; press++) {
        await at.press(pressOf(`Shift-${name}`, platform))
        heads.push(at.head())
      }
      return heads
    }

    it('passes a run of them with the word after it in one press', async () => {
      expect(await went(run, lines, 4, on, 4)).toEqual([7, 8, 26, 29])
      expect(await went(run, lines, 29, back, 4)).toEqual([27, 23, 4, 0])
    })

    it.each(STEPS[platform].char.filter(name => !name.includes('*')))('passes a run of them with one character: %s', async name => {
      expect(await went(run, lines, isRight(name) ? 6 : 24, name, 3)).toEqual(isRight(name) ? [7, 8, 24] : [23, 7, 6])
    })

    it('passes the fences where two code blocks touch in one press', async () => {
      const text = '```\nco\n```\n```\nef\n```\nend'
      const marks = pluginShaped(text)
      expect(await went(text, marks, 4, on, 3)).toEqual([6, 7, 17])
      expect(await went(text, marks, 17, back, 2)).toEqual([15, 4])
    })

    it('still stops at each rule, which is drawn', async () => {
      const text = 'ab\n***\n***\ncd'
      expect(await went(text, pluginShaped(text), 2, on, 3)).toEqual([6, 10, 13])
      expect(await went(text, pluginShaped(text), 11, back, 3)).toEqual([7, 3, 0])
    })

    it('stops at a rule below or above a run of them', async () => {
      const text = 'ab\nxy a\nxy b\n***\nxy c\nxy d\nef'
      const marks: Mark[] = [...[3, 8, 17, 22].map((from): Mark => ({ kind: 'hide', from, to: from + 4 })), { kind: 'line', from: 13, style: 'rule' }, { kind: 'hide', from: 13, to: 16 }]
      expect(await went(text, marks, 2, on, 3)).toEqual([3, 16, 29])
      expect(await went(text, marks, 27, back, 2)).toEqual([13, 0])
    })

    it('leaves the plain arrows to take one line at a time', async () => {
      expect(await went(run, lines, 7, 'ArrowRight', 5)).toEqual([8, 13, 18, 23, 24])
    })

    it('asks about each line of a long run a few times at most', async () => {
      const { note } = await editorOn(platform)
      const text = `ab\n${Array.from({ length: 1500 }, () => 'xy').join('\n')}\nend`
      const at = await note(text, false)
      await at.answer(Array.from({ length: 1500 }, (_, i) => ({ kind: 'hide', from: 3 + 3 * i, to: 5 + 3 * i })))
      for (const [from, name, to] of [[3, on, text.length], [text.length - 3, back, 0]] as const) {
        await at.put(from === 3 ? 2 : from)
        if (from === 3) await at.press(pressOf(`Shift-${name}`, platform))
        const asked = vi.spyOn(Text.prototype, 'lineAt')
        await at.press(pressOf(`Shift-${name}`, platform))
        const { length } = asked.mock.calls
        asked.mockRestore()
        expect(at.head()).toBe(to)
        expect(length).toBeLessThan(100_000)
      }
    })
  })

  describe('a step key as CodeMirror has it', () => {
    const [right, left] = named(STEPS[platform].word)
    const all = named(Object.values(STEPS[platform]).flat())

    // The same keys on a view of CodeMirror's alone say where each goes
    it.each(all.flatMap(name => [name, `Shift-${name}`]))('moves a caret and a selection as CodeMirror does with nothing hidden: %s', async name => {
      const { note } = await editorOn(platform)
      // After the platform is set, which CodeMirror reads as it loads
      const { markdown } = await import('@codemirror/lang-markdown')
      const { EditorView, keymap } = await import('@codemirror/view')
      const { defaultKeymap } = await import('@codemirror/commands')
      const text = 'one two  three.four, five\n\nsix'
      const at = await note(text, false)
      const plain = new EditorView({ doc: text, extensions: [markdown(), keymap.of(defaultKeymap)], parent: document.body })
      const wrong: string[] = []
      for (let anchor = 0; anchor <= text.length; anchor += 2) {
        for (let head = 0; head <= text.length; head++) {
          await at.range(anchor, head)
          plain.dispatch({ selection: { anchor, head } })
          await at.press(pressOf(name, platform))
          plain.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { ...pressOf(name, platform), bubbles: true, cancelable: true }))
          const [ours, theirs] = [at.view, plain].map(({ state: { selection: { main } } }) => `${main.anchor} to ${main.head}`)
          if (ours !== theirs) wrong.push(`${anchor} to ${head}: ${ours}, CodeMirror ${theirs}`)
        }
      }
      plain.destroy()
      expect(wrong).toEqual([])
    })

    it('stays at the edge of a line in the other direction', async () => {
      const { note } = await editorOn(platform)
      const at = await note('שלום עולם טוב', false)
      const heads: number[] = []
      for (let press = 0; press < 4; press++) {
        await at.press(pressOf(STEPS[platform].char.at(-2) === 'Ctrl-f' ? 'Ctrl-f' : right, platform))
        heads.push(at.head())
      }
      expect(heads.slice(2)).toEqual([heads[1], heads[1]])
    })

    it('grows a word taken by a double click at the end the key goes to', async () => {
      const { note } = await editorOn(platform)
      for (const [name, taken] of [[right, 'two three'], [left, 'one two']]) {
        const at = await note('one two three', false)
        at.view.dispatch({ selection: EditorSelection.create([EditorSelection.undirectionalRange(4, 7)]) })
        await at.press(pressOf(`Shift-${name}`, platform))
        const { from, to } = at.view.state.selection.main
        expect(at.text().slice(from, to)).toBe(taken)
      }
    })
  })

  describe('the key to the matching bracket', () => {
    it('goes there and back from beside a bracket next to a hidden marker', async () => {
      const { note } = await editorOn(platform)
      const text = 'x **(hi)** y'
      const at = await note(text, false)
      await at.answer(pluginShaped(text))
      const went: number[] = []
      await at.put(2)
      for (let press = 0; press < 3; press++) {
        await at.press(pressOf('Shift-Mod-\\', platform))
        went.push(at.head())
      }
      expect(went).toEqual([8, 2, 8])
    })
  })
}
