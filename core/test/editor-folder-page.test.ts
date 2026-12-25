import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { folderPage, servedInstances } from '../frontend/editor/folder-page.ts'
import type { ClosedTab, NoteNotice } from '../frontend/editor/note-types.ts'
import { EditorStore } from '../frontend/editor/store.ts'

// What the page draws as its notes folder is left, over its real store. Each other part counts what it is told

const tab = (instance: string, path: string): ClosedTab => ({ instance, path, gone: false })
const notice = (instance: string): NoteNotice => ({ kind: 'stale', instance, path: 'a.md' })

function made(options: { left?: string[], again?: Record<string, string>, kept?: [string, boolean][], inMain?: boolean, layer?: 'raw', served?: boolean } = {}) {
  const names = new Map([['n1', 'a.md'], ['n2', 'b.md']])
  const store = new EditorStore(id => names.get(id) ?? null)
  const told: string[] = []
  const views = {
    current: () => store.snapshot().current,
    show: (id: string, focus: boolean) => {
      told.push(`show ${id} ${focus}`)
      names.set(id, `${id}.md`)
      store.setCurrent(id)
    },
    ids: () => options.left ?? [],
    instances: () => (options.left ?? []).map(id => ({ id })),
  }
  const parts = {
    store, views,
    notes: {
      served: () => options.served ?? true,
      openAgain: async (tabs: readonly ClosedTab[]) => {
        if (tabs.length > 0) told.push('tabs')
        return new Map(Object.entries(options.again ?? {}))
      },
      reopen: async (shown: (id: string, late: boolean) => void) => {
        told.push('reopen')
        for (const [id, late] of options.kept ?? []) shown(id, late)
      },
    },
    drawer: { closed: (id: string) => told.push(`closed ${id}`), opened: ({ id }: { id: string }) => told.push(`opened ${id}`), ui: { viewInMain: () => options.inMain ?? false } },
    layers: { schedule: () => told.push('placed') },
    raw: { forget: () => told.push('forgot') },
  }
  let ready: () => void = () => {}
  const page = folderPage(parts as unknown as Parameters<typeof folderPage>[0], new Promise<void>(resolve => { ready = resolve }), () => told.push('raw drawn'))
  if (options.layer !== undefined) store.setLayer(options.layer)
  return { page, store, names, told, ready }
}

describe('the page as its notes folder is left', () => {
  it('tells the plugins of each tab and drops its name and its notice, one that stays closed to the plugins alone', () => {
    const { page, store, names, told } = made({ left: ['n2'] })
    for (const id of ['n1', 'n2']) {
      store.noteChanged(id)
      store.setNotice(notice(id))
    }
    names.delete('n1')
    page.closed([tab('n1', 'a.md')])
    expect(told).toEqual(['closed n1', 'closed n2', 'placed'])
    expect([[...store.snapshot().names], [...store.snapshot().notices.keys()]]).toEqual([[['n2', 'b.md']], ['n2']])
  })

  it('forgets what was written last in the folder before, and only once another one is picked', () => {
    const same = made({ left: ['n2'], layer: 'raw' })
    same.page.arrived(true)
    expect(same.told).toEqual(['opened n2'])
    const other = made({ layer: 'raw' })
    other.page.arrived(false)
    expect(other.told).toEqual(['forgot', 'raw drawn'])
  })

  it('makes a tab left behind the current one, or its note bar would be seen by nobody, with no focus', () => {
    const { page, told } = made({ left: ['n1', 'n2'], served: false })
    page.arrived(false)
    expect(told).toEqual(['show n1 false', 'forgot'])
    page.arrived(false)
    expect(told).toEqual(['show n1 false', 'forgot', 'forgot'])
  })

  it('hands the plugins no note once its folder is being left, on the page itself too', async () => {
    const instances = [{ id: 'n1' }, { id: 'n2' }] as ReturnType<typeof servedInstances>
    expect(servedInstances({ instances: () => instances }, { served: id => id === 'n2' })).toEqual([instances[1]])
    const source = await readFile(new URL('../frontend/editor/page.ts', import.meta.url), 'utf8')
    expect(source).toContain('new Drawer(link, () => servedInstances(views, theNotes),')
    expect(source).not.toContain('views.instances(')
  })

  // The folder's id goes to nothing that outlives the page but its own storage in the core
  it('leaves nothing in the window, neither in its name nor in what the browser stores', async () => {
    const dir = new URL('../frontend/editor/', import.meta.url)
    const files = (await readdir(dir)).filter(name => /\.tsx?$/.test(name))
    expect(files).toContain('page.ts')
    for (const name of files) expect(await readFile(new URL(name, dir), 'utf8'), name).not.toMatch(/window\.name|named: window|sessionStorage|localStorage|history\.(replace|push)State/)
  })

  it('makes the tab the human was in current again, with no focus and ahead of the drafts', async () => {
    const { page, told, ready } = made({ again: { n1: 'n3', n2: 'n4' }, kept: [['n5', false]] })
    const done = page.reopen([tab('n1', 'a.md'), tab('n2', 'b.md')], 'n2', () => true)
    await Promise.resolve()
    expect(told).toEqual([])
    ready()
    await done
    expect(told).toEqual(['tabs', 'show n4 false', 'reopen'])
  })

  it('shows a draft\'s tab with none current, and one that came late never over a view in main', async () => {
    const first = made({ kept: [['n5', false], ['n6', false]] })
    first.ready()
    await first.page.reopen([], null, () => true)
    expect(first.told).toEqual(['reopen', 'show n5 false'])
    const late = made({ kept: [['n5', true]], inMain: true })
    late.ready()
    await late.page.reopen([], null, () => true)
    expect(late.told).toEqual(['reopen', 'placed'])
  })

  it('opens nothing when the folder was left again before the page was ready', async () => {
    const { page, told, ready } = made({ again: { n1: 'n3' } })
    ready()
    await page.reopen([tab('n1', 'a.md')], 'n1', () => false)
    expect(told).toEqual([])
  })
})
