import { describe, expect, it } from 'vitest'
import { drawnName, folderOf, tabLabels, type TabName } from '../frontend/editor/tab-name.ts'

const named = (path: string, unsaved = false, gone = false): TabName => ({ path, unsaved, gone })
const labels = (...paths: string[]) => [...tabLabels(new Map(paths.map((path, at) => [`n${at + 1}`, named(path)]))).values()]

describe('a tab\'s name', () => {
  it('keeps the path whole and the two status marks, whatever character the path holds', () => {
    const odd = 'a\u001funsaved\u001fgone",true].md'
    const made = tabLabels(new Map([['n1', named('Projects/Plan.md', true)], ['n2', named(odd, false, true)]]))
    expect(made.get('n1')).toMatchObject({ path: 'Projects/Plan.md', unsaved: true, gone: false })
    expect(made.get('n2')).toMatchObject({ path: odd, unsaved: false, gone: true })
  })

  it('takes the folder with its slash, none for a note at the top', () => {
    expect(folderOf('Projects/Alpha/Plan.md')).toBe('Projects/Alpha/')
    expect(folderOf('Plan.md')).toBe('')
  })

  it('shows the file name alone, and a folder only where open notes share a file name', () => {
    const made = labels('Projects/Alpha/Plan.md', 'Projects/Beta/Plan.md', 'x/Home.md')
    expect(made.map(each => [each.folder, each.file])).toEqual([['Alpha/', 'Plan'], ['Beta/', 'Plan'], ['', 'Home']])
  })

  it('takes as many folders as it needs to tell two apart, and none for a note at the top', () => {
    expect(labels('a/x/Plan.md', 'b/x/Plan.md', 'Plan.md').map(each => each.folder)).toEqual(['a/x/', 'b/x/', ''])
  })

  it('holds each name\'s short form, without what its siblings share at its start', () => {
    expect(labels('Meeting notes 2026-12-01.md', 'Meeting notes 2026-12-02.md').map(each => each.short)).toEqual(['…notes 2026-12-01', '…notes 2026-12-02'])
  })

  it('draws a control character or a mark that sets the direction of text as U+FFFD, in the name and the folder', () => {
    expect(drawnName('a\u202eb\u0007c\u200fd')).toBe('a\ufffdb\ufffdc\ufffdd')
    const made = labels('x\u2066/Plan\u202e.md', 'y/Plan\u202e.md')
    expect(made.map(each => [each.folder, each.file, each.short])).toEqual([['x\ufffd/', 'Plan\ufffd', 'Plan\ufffd'], ['y/', 'Plan\ufffd', 'Plan\ufffd']])
    // The path stays as the disk has it
    expect(made[1]!.path).toBe('y/Plan\u202e.md')
  })
})
