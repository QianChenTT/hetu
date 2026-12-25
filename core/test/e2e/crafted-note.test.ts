import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from './helpers.ts'
import { caretAt, doc, saved, settle, started } from './marking.ts'

// Notes crafted to stop the page's parser, opened, typed in and saved as the human does. Without the parse's limits the
// first two have no editor at all and the others hold the page for 10 s and more at the open and at each key

afterEach(cleanup)

describe('a crafted note', () => {
  it.each([
    ['stars nested deep', `${'*'.repeat(30_000)}a${'*'.repeat(30_000)}`],
    ['images nested deep', `${'!['.repeat(20_000)}a${'](b)'.repeat(20_000)}`],
    ['lists nested on a line', `${'- '.repeat(50_000)}a`],
    ['links never closed', '[a]('.repeat(25_000)],
    ['spaces ending a line', `a${' '.repeat(100_000)}`],
  ])('of %s opens, takes keys and saves, the rest of its text as it was', async (_name, text) => {
    const { editor, dataDir, folder } = await started(`first\n\n${text}\n\nlast`, {})
    expect(await doc(editor)).toBe(`first\n\n${text}\n\nlast`)
    await caretAt(editor, 5)
    await editor.keyboard.type(' line')
    // A key in the crafted paragraph itself, which parses it again
    await caretAt(editor, 12)
    await editor.keyboard.type('x')
    await settle(editor)
    const typed = `first line\n\nx${text}\n\nlast`
    expect(await doc(editor)).toBe(typed)
    await saved(editor, dataDir, 1)
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe(typed)
  })
})
