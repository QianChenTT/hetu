import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenNote } from '../frontend/editor/note-types.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { CLOSED_SAYS_MS, closesTab, TabClose } from '../frontend/editor/tab-close.ts'
import { encodeName } from '../frontend/editor/tab-name.ts'

// What closing a note's tab does to the page, in its order, over notes that close at once, stay or wait

type Close = (instance: string, go: (note: OpenNote) => void) => Promise<boolean>

function made(paths: Record<string, { path: string, dirty?: boolean }>, current: string | null, how: { focused?: string, close?: Close } = {}) {
  const did: string[] = []
  const open = new Map(Object.entries(paths).map(([instance, note]) => [instance, { instance, gone: false, dirty: false, draft: null, stored: null, ...note } as unknown as OpenNote]))
  const views = new Set(open.keys())
  const store = new EditorStore(id => {
    const note = open.get(id)
    return note === undefined ? null : encodeName({ path: note.path, unsaved: note.dirty, gone: note.gone })
  })
  for (const id of open.keys()) store.noteChanged(id)
  store.setCurrent(current)
  store.watch(state => state.current, now => did.push(`current ${now}`))
  const now: Close = async (instance, go) => {
    const note = open.get(instance)
    if (note === undefined) return false
    go(note)
    open.delete(instance)
    did.push(`forget ${instance}`)
    return true
  }
  const close: Close = how.close ?? now
  const tabs = new TabClose({
    mac: false,
    notes: { opened: open, close, openClosed: async note => `again ${note.path}` },
    views: {
      ids: () => [...views], current: () => store.snapshot().current,
      destroy: id => {
        views.delete(id)
        did.push(`destroy ${id}`)
        if (store.snapshot().current === id) store.setCurrent(null)
      },
    },
    drawer: { closed: id => did.push(`closed ${id}, open ${[...views].join()}`) },
    store,
    show: (id, focus) => {
      did.push(`show ${id}${focus ? '' : ' without focus'}`)
      store.setCurrent(id)
    },
    tabHasFocus: id => how.focused === id,
    toNote: () => did.push('to note'),
    restore: id => did.push(`restore ${id}`),
    failed: path => did.push(`failed ${path}`),
  })
  return { tabs, did, store, open, views, now }
}
const three = { n1: { path: 'a.md' }, n2: { path: 'b.md' }, n3: { path: 'c.md' } }

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => void vi.useRealTimers())

describe('closing a note\'s tab', () => {
  it('shows the note to its right before it goes, then tells the drawer once, then forgets it', async () => {
    const { tabs, did } = made(three, 'n2')
    await tabs.close('n2')
    expect(did).toEqual(['show n3', 'current n3', 'destroy n2', 'closed n2, open n1,n3', 'forget n2'])
  })

  it('shows the one to its left when it is the last in the strip', async () => {
    const { tabs, did } = made(three, 'n3')
    await tabs.close('n3')
    expect(did.slice(0, 3)).toEqual(['show n2', 'current n2', 'destroy n3'])
  })

  it('leaves the current note and focus where they are when another tab closes', async () => {
    const { tabs, did, store } = made(three, 'n1')
    await tabs.close('n3')
    expect(did).toEqual(['destroy n3', 'closed n3, open n1,n2', 'forget n3'])
    expect(store.snapshot().names.has('n3')).toBe(false)
  })

  it('leaves no note current once the last one closed, focus off what went', async () => {
    const { tabs, did, store } = made({ n1: { path: 'a.md' } }, 'n1')
    await tabs.close('n1')
    expect(did).toEqual(['destroy n1', 'current null', 'closed n1, open ', 'forget n1', 'to note'])
    expect(store.snapshot().current).toBeNull()
  })

  it('gives the next note no focus when its own tab had it, which goes to the tab beside it', async () => {
    const { tabs, did } = made(three, 'n2', { focused: 'n2' })
    await tabs.close('n2')
    expect(did[0]).toBe('show n3 without focus')
  })

  it('takes the view away and tells the drawer when showing the next note throws', async () => {
    const { did, open, views, now, store } = made(three, 'n1')
    const closed: string[] = []
    const tabs = new TabClose({
      mac: false, notes: { opened: open, close: now, openClosed: async () => '' }, store,
      views: { ids: () => [...views], current: () => 'n1', destroy: id => void views.delete(id) },
      drawer: { closed: id => closed.push(id) }, show: () => { throw new Error('the layout failed') },
      tabHasFocus: () => false, toNote: () => {}, restore: () => {}, failed: () => {},
    })
    await expect(tabs.close('n1')).rejects.toThrow('the layout failed')
    expect([closed, views.has('n1'), did]).toEqual([['n1'], false, []])
  })

  it('goes once for a second close while the first waits', async () => {
    let end: () => void = () => {}
    const close = vi.fn<Close>((instance, go) => new Promise(resolve => {
      end = () => {
        go({ instance, path: 'a.md' } as OpenNote)
        resolve(true)
      }
    }))
    const { tabs, did } = made(three, 'n1', { close })
    const both = [tabs.close('n1'), tabs.close('n1')]
    end()
    await Promise.all(both)
    expect(close).toHaveBeenCalledTimes(1)
    expect(did.filter(each => each.startsWith('closed'))).toHaveLength(1)
  })

  it('shows a tab that stays, whose row says why, unless the human went to another note meanwhile', async () => {
    const stays = made(three, 'n1', { close: async () => false })
    await stays.tabs.close('n2')
    expect(stays.did).toEqual(['show n2', 'current n2'])
    expect(stays.store.snapshot().closed).toBeNull()
    let end: (went: boolean) => void = () => {}
    const slow = made(three, 'n1', { close: () => new Promise(resolve => { end = resolve }) })
    const closing = slow.tabs.close('n2')
    slow.store.setCurrent('n3')
    end(false)
    await closing
    expect(slow.did).toEqual(['current n3'])
  })
})

describe('what the row says of a tab that closed', () => {
  const dirty = { n1: { path: 'x/a.md', dirty: true }, n2: { path: 'b.md' } }

  it('is its name once its text went to a draft, for a while', async () => {
    const { tabs, store } = made(dirty, 'n1')
    await tabs.close('n1')
    expect(store.snapshot().closed).toEqual({ path: 'x/a.md', name: 'a' })
    vi.advanceTimersByTime(CLOSED_SAYS_MS - 1)
    expect(store.snapshot().closed).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(store.snapshot().closed).toBeNull()
  })

  it('is nothing for one with nothing unsaved, which ends no word about the one before', async () => {
    const { tabs, store } = made({ ...dirty, n3: { path: 'c.md' } }, 'n1')
    await tabs.close('n2')
    expect(store.snapshot().closed).toBeNull()
    await tabs.close('n1')
    await tabs.close('n3')
    expect(store.snapshot().closed).toEqual({ path: 'x/a.md', name: 'a' })
  })

  it('shows a character that is hidden or sets the direction of text as U+FFFD', async () => {
    const { tabs, store } = made({ n1: { path: 'a\u202eb.md', dirty: true } }, 'n1')
    await tabs.close('n1')
    expect(store.snapshot().closed?.name).toBe('a\ufffdb')
  })

  it('ends with Reopen, which shows the note and restores only the draft the tab was closed with', async () => {
    const { tabs, store, did, open } = made(dirty, 'n1')
    const draft = { path: 'x/a.md', base: 'v', text: 'typed', at: 5, edits: [] }
    Object.assign(open.get('n1')!, { stored: draft })
    await tabs.close('n1')
    did.length = 0
    open.set('again x/a.md', { gone: false, dirty: false, version: 'v', draft } as unknown as OpenNote)
    await tabs.reopen()
    expect(did).toEqual(['show again x/a.md', 'current again x/a.md', 'restore again x/a.md'])
    expect(store.snapshot().closed).toBeNull()
    // Pressed again it has nothing left to open
    await tabs.reopen()
    expect(did).toHaveLength(3)
  })

  it('leaves another draft an offer', async () => {
    const { tabs, did, open } = made(dirty, 'n1')
    await tabs.close('n1')
    open.set('again x/a.md', { gone: false, dirty: false, version: 'v', draft: { path: 'x/a.md', base: 'v', text: 'other', at: 9, edits: [] } } as unknown as OpenNote)
    await tabs.reopen()
    expect(did.some(each => each.startsWith('restore'))).toBe(false)
  })
})

describe('the key that closes the current tab', () => {
  const key = (event: Partial<KeyboardEvent>) => ({ key: 'w', code: 'KeyW', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...event })

  it('is Ctrl+W, Cmd+W on macOS, with no Shift and no Alt', () => {
    expect(closesTab(key({ ctrlKey: true }), false)).toBe(true)
    expect(closesTab(key({ metaKey: true }), true)).toBe(true)
    expect(closesTab(key({ ctrlKey: true, key: 'W' }), false)).toBe(true)
    for (const other of [{}, { metaKey: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }]) expect(closesTab(key(other), false)).toBe(false)
    expect(closesTab(key({ ctrlKey: true }), true)).toBe(false)
  })

  it('is the letter typed where the layout types Latin letters, so Undo on a French layout never closes a tab', () => {
    expect(closesTab(key({ ctrlKey: true, key: 'z', code: 'KeyW' }), false)).toBe(false)
    expect(closesTab(key({ ctrlKey: true, key: 'w', code: 'KeyZ' }), false)).toBe(true)
    expect(closesTab(key({ ctrlKey: true, key: 'ц', code: 'KeyW' }), false)).toBe(true)
  })

  it('closes the current tab once however long it is held, is taken with none open and does nothing for a script\'s event', async () => {
    const { tabs, did, store } = made(three, 'n1')
    const press = (event: object = {}) => {
      const taken = vi.fn()
      tabs.key({ ...key({ ctrlKey: true }), isTrusted: true, repeat: false, preventDefault: taken, stopPropagation: () => {}, ...event })
      return taken.mock.calls.length
    }
    expect(press({ isTrusted: false })).toBe(0)
    expect(press({ repeat: true })).toBe(1)
    expect(did).toEqual([])
    expect(press()).toBe(1)
    await Promise.resolve()
    expect(did.filter(each => each.startsWith('closed'))).toEqual(['closed n1, open n2,n3'])
    store.setCurrent(null)
    did.length = 0
    expect(press()).toBe(1)
    expect(did).toEqual([])
  })
})
