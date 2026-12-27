import { describe, expect, it } from 'vitest'
import { editorOn, type Platform, pressOf } from './hidden-view.ts'

// Mod+Enter with a selection, for a test file on each platform (EP-19.99)

export function lineBelowASelection(platform: Platform): void {
  describe('Mod+Enter', () => {
    const pressed = async (text: string, anchor: number, head: number) => {
      const { note } = await editorOn(platform)
      const it = await note(text, false)
      await it.range(anchor, head)
      await it.press(pressOf('Mod-Enter', platform))
      return it
    }

    it.each([
      ['starts on an empty line', '\nabc\ndef', 0, 3, '\nabc\n\ndef', 5],
      ['starts on an empty line, made upwards', '\nabc\ndef', 3, 0, '\nabc\n\ndef', 5],
      ['starts on a line of white space', 'x\n  \nab\ncd', 3, 6, 'x\n  \nab\n\ncd', 8],
      ['goes over several lines', '\nab\ncd\nef', 0, 5, '\nab\ncd\n\nef', 7],
      ['starts on a line with text', 'ab\ncd\nef', 1, 4, 'ab\ncd\n\nef', 6],
      ['is within one line', 'ab cd\nef', 0, 2, 'ab cd\n\nef', 6],
      ['is the whole note', '\nab', 0, 3, '\nab\n', 4],
    ] as const)('adds a line below and keeps the text of a selection that %s', async (_what, text, anchor, head, after, caret) => {
      const it = await pressed(text, anchor, head)
      expect(it.text()).toBe(after)
      expect([it.view.state.selection.main.empty, it.head()]).toEqual([true, caret])
    })

    it('is undone in one step, the selection back', async () => {
      const it = await pressed('\nabc\ndef', 0, 3)
      await it.pick('undo')
      expect(it.text()).toBe('\nabc\ndef')
      const { anchor, head } = it.view.state.selection.main
      expect([anchor, head]).toEqual([0, 3])
    })

    it('never takes text, whatever is selected', async () => {
      const lost: string[] = []
      for (const text of ['\nabc\ndef', 'x\n\nabc\n\ng', '  \n  ab\n- c']) {
        for (let anchor = 0; anchor <= text.length; anchor++) {
          for (let head = 0; head <= text.length; head++) {
            const after = (await pressed(text, anchor, head)).text()
            // Markdown's next bullet may come with the line
            if (!after.replaceAll(/\s/g, '').startsWith(text.replaceAll(/\s/g, '').slice(0, -1))) lost.push(`${JSON.stringify(text)} ${anchor} to ${head}: ${JSON.stringify(after)}`)
          }
        }
      }
      expect(lost).toEqual([])
    })
  })
}
