import { describe, expect, it } from 'vitest'
import { NoteRefused } from '../frontend/editor/note-types.ts'
import { noteOpener, type OpenHost } from '../frontend/editor/open-note.ts'

// What the page does with a note opened by its path. The host tells what it was asked for

function made(options: { current?: string, refused?: NoteRefused } = {}) {
  const told: string[] = []
  const opened = new Map<string, unknown>()
  const host = {
    notes: {
      opened,
      open: async () => {
        if (options.refused !== undefined) throw options.refused
        opened.set('n1', {})
        return 'n1'
      },
    },
    views: { current: () => options.current ?? null, instance: (id: string) => ({ id }), show: (id: string, focus: boolean) => void told.push(`show ${id} ${focus}`) },
    humanOpened: ({ id }: { id: string }, via: string) => void told.push(`human ${id} ${via}`),
    showNote: (id: string) => void told.push(`note ${id}`),
    noteOpened: () => void told.push('main'),
    placeSoon: () => void told.push('placed'),
    restFocus: async () => void told.push('rest'),
    failed: (_path: string, text: string) => void told.push(text),
  }
  return { open: noteOpener(host as unknown as OpenHost), told, opened }
}

describe('a note opened by its path', () => {
  it('is shown in main with focus, or without it where the human pressed elsewhere', async () => {
    const { open, told } = made()
    await open('a.md', 'files')
    await open('a.md', null, undefined, () => 'stay')
    expect(told).toEqual(['human n1 files', 'note n1', 'main', 'show n1 false', 'rest'])
  })

  it('opened by a plugin goes beside the current one, and is the current one with none', async () => {
    const beside = made({ current: 'n0' })
    await beside.open('a.md', null, undefined, () => 'behind')
    const alone = made()
    await alone.open('a.md', null, undefined, () => 'behind')
    expect([beside.told, alone.told]).toEqual([['placed'], ['show n1 false']])
  })

  // Shown, it would take the current note from the human and bring main in front for a tab that is gone
  it.each(['focus', 'stay', 'behind'] as const)('is not shown when it closed as its folder was left meanwhile, %s', async place => {
    const { open, told, opened } = made()
    await open('a.md', null, undefined, async () => {
      opened.delete('n1')
      return place
    })
    expect(told).toEqual([])
  })

  it('says why it couldn\'t be opened, but for a plugin\'s own', async () => {
    const { open, told } = made({ refused: new NoteRefused('not-found') })
    await open('a.md', null, undefined, () => 'behind')
    expect(told).toEqual([])
    await open('a.md', null)
    expect(told).toEqual(['"a.md" couldn\'t be opened, no note is there'])
  })
})
