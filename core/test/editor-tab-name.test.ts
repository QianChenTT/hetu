import { describe, expect, it } from 'vitest'
import { decodeName, encodeName, folderOf, tabLabel } from '../frontend/editor/tab-name.ts'

const named = (path: string, unsaved = false, gone = false) => encodeName({ path, unsaved, gone })

describe('a tab\'s name', () => {
  it('keeps the path and the two status marks through its text, whatever character the path holds', () => {
    expect(decodeName(named('Projects/Alpha/Plan.md', true))).toEqual({ path: 'Projects/Alpha/Plan.md', unsaved: true, gone: false })
    expect(decodeName(named('a.md', false, true))).toEqual({ path: 'a.md', unsaved: false, gone: true })
    const odd = 'a\u001funsaved\u001fgone",true].md'
    expect(decodeName(named(odd))).toEqual({ path: odd, unsaved: false, gone: false })
  })

  it('takes the folder with its slash, none for a note at the top', () => {
    expect(folderOf('Projects/Alpha/Plan.md')).toBe('Projects/Alpha/')
    expect(folderOf('Plan.md')).toBe('')
  })

  it('shows the file name alone, and a folder only where open notes share a file name', () => {
    const names = new Map([['n1', named('Projects/Alpha/Plan.md')], ['n2', named('Projects/Beta/Plan.md')], ['n3', named('x/Home.md', true)]])
    expect(tabLabel(names, 'n1')).toMatchObject({ file: 'Plan', folder: 'Alpha/' })
    expect(tabLabel(names, 'n2')).toMatchObject({ file: 'Plan', folder: 'Beta/' })
    expect(tabLabel(names, 'n3')).toMatchObject({ path: 'x/Home.md', file: 'Home', folder: '', unsaved: true, gone: false })
    expect(tabLabel(names, 'n9')).toBeNull()
  })

  it('takes as many folders as it needs to tell two apart, and none for a note at the top', () => {
    const names = new Map([['n1', named('a/x/Plan.md')], ['n2', named('b/x/Plan.md')], ['n3', named('Plan.md')]])
    expect(tabLabel(names, 'n1')!.folder).toBe('a/x/')
    expect(tabLabel(names, 'n2')!.folder).toBe('b/x/')
    expect(tabLabel(names, 'n3')!.folder).toBe('')
  })
})
