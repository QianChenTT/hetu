import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenNote } from '../frontend/editor/note-types.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { CLOSED_SAYS_MS, closesTab, TabClose } from '../frontend/editor/tab-close.ts'

// What closing a note's tab does to the page, in its order, over notes that close at once, stay or wait

type Close = (instance: string, go: (note: OpenNote) => void) => Promise<boolean>

function made(paths: Record<string, { path: string, dirty?: boolean }>, current: string | null, how: { focused?: 'note' | 'tab' | 'elsewhere', close?: Close, openClosed?: (note: OpenNote) => Promise<string> } = {}) {
  // Where focus is, whether a view is in front in main and how often the human acted
  const at = { focus: how.focused ?? 'note', view: null as string | null, acts: 0, press: false }
  const did: string[] = []
  // The moves of focus made outside the page's own, which would count as the human's
  const counted: string[] = []
  let ours = false
  const moves = (what: string) => void (ours || counted.push(what))
  const open = new Map(Object.entries(paths).map(([instance, note]) => [instance, { instance, gone: false, dirty: false, draft: null, stored: null, ...note } as unknown as OpenNote]))
  const views = new Set(open.keys())
  const store = new EditorStore(id => {
    const note = open.get(id)
    return note === undefined ? null : { path: note.path, unsaved: note.dirty, gone: note.gone }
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
    notes: {
      opened: open, close, openClosed: how.openClosed ?? (async note => `again ${note.path}`),
      wanted: (id, stays) => did.push(`wanted ${id} ${stays}`),
    },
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
      moves(`show ${id}`)
      did.push(`show ${id}${focus ? '' : ' without focus'}`)
      store.setCurrent(id)
    },
    focusAt: () => at.focus, viewInMain: () => at.view, acts: () => at.acts,
    uncover: () => {
      moves('uncover')
      did.push('main to the note')
    },
    heldKey: () => did.push('held key'),
    toNote: () => {
      moves('to note')
      did.push('to note')
    },
    pressing: () => at.press,
    restLater: () => did.push('rest later'),
    own: move => {
      ours = true
      move()
      ours = false
    },
    restore: id => did.push(`restore ${id}`),
    failed: path => did.push(`failed ${path}`),
  })
  return { tabs, did, store, open, views, now, at, counted }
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
    expect(store.snapshot().labels.has('n3')).toBe(false)
  })

  it('leaves no note current once the last one closed, focus off what went', async () => {
    const { tabs, did, store } = made({ n1: { path: 'a.md' } }, 'n1')
    await tabs.close('n1')
    expect(did).toEqual(['main to the note', 'destroy n1', 'current null', 'closed n1, open ', 'forget n1', 'to note'])
    expect(store.snapshot().current).toBeNull()
  })

  it('gives the next note no focus when its own tab had it, which goes to the tab beside it', async () => {
    const { tabs, did } = made(three, 'n2', { focused: 'tab' })
    await tabs.close('n2')
    expect(did[0]).toBe('show n3 without focus')
  })

  it('takes the view away and tells the drawer when showing the next note throws', async () => {
    const { did, open, views, now, store } = made(three, 'n1')
    const closed: string[] = []
    const tabs = new TabClose({
      mac: false, notes: { opened: open, close: now, openClosed: async () => '', wanted: () => {} }, store,
      views: { ids: () => [...views], current: () => 'n1', destroy: id => void views.delete(id) },
      drawer: { closed: id => closed.push(id) }, show: () => { throw new Error('the layout failed') },
      focusAt: () => 'note', viewInMain: () => null, acts: () => 0, pressing: () => false, restLater: () => {}, own: move => move(), uncover: () => {}, heldKey: () => {}, toNote: () => {}, restore: () => {}, failed: () => {},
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

  // The close waits for a save or a draft, and the human goes on meanwhile
  const waiting = (paths: Record<string, { path: string, dirty?: boolean }>, current: string) => {
    let end: () => void = () => {}
    const held: { close: Close } = { close: async () => false }
    const all = made(paths, current, { close: (instance, go) => new Promise(resolve => { end = () => void held.close(instance, go).then(resolve) }) })
    held.close = all.now
    const closing = all.tabs.close(current)
    return { ...all, end: async () => {
      end()
      await closing
    } }
  }

  it('leaves a view the human opened while it waited in front with focus, another note current behind it', async () => {
    const { at, did, end, store } = waiting(three, 'n2')
    Object.assign(at, { view: 'p/quick', focus: 'elsewhere', acts: 2 })
    await end()
    expect(did).toEqual(['current n3', 'destroy n2', 'closed n2, open n1,n3', 'forget n2'])
    expect(store.snapshot().current).toBe('n3')
    const last = waiting({ n1: { path: 'a.md' } }, 'n1')
    Object.assign(last.at, { view: 'p/quick', focus: 'elsewhere', acts: 2 })
    await last.end()
    expect(last.did).toEqual(['destroy n1', 'current null', 'closed n1, open ', 'forget n1'])
  })

  it('takes no focus from where the human went on while it waited, and does when they only typed on in the note', async () => {
    const went = waiting(three, 'n2')
    Object.assign(went.at, { focus: 'elsewhere', acts: 1 })
    await went.end()
    expect(went.did[0]).toBe('show n3 without focus')
    const typed = waiting(three, 'n2')
    typed.at.acts = 9
    await typed.end()
    expect(typed.did[0]).toBe('show n3')
    const last = waiting({ n1: { path: 'a.md' } }, 'n1')
    Object.assign(last.at, { focus: 'elsewhere', acts: 1 })
    await last.end()
    expect(last.did).not.toContain('to note')
  })

  it('leaves a view the human opened while it waited over another one that was in front', async () => {
    let end: () => void = () => {}
    const held: { close: Close } = { close: async () => false }
    const all = made(three, 'n2', { close: (instance, go) => new Promise(resolve => { end = () => void held.close(instance, go).then(resolve) }) })
    held.close = all.now
    all.at.view = 'p/tree'
    const closing = all.tabs.close('n2')
    Object.assign(all.at, { view: 'p/quick', focus: 'elsewhere', acts: 1 })
    end()
    await closing
    expect(all.did).toEqual(['current n3', 'destroy n2', 'closed n2, open n1,n3', 'forget n2'])
  })

  it('shows the next note in place of a view that was in front as it was closed', async () => {
    const { tabs, did, at } = made(three, 'n2', { focused: 'elsewhere' })
    at.view = 'p/tree'
    await tabs.close('n2')
    expect(did[0]).toBe('show n3')
  })

  it('tells the notes of a second close while the first waits, which takes back an ask for the note', async () => {
    const { tabs, did, end } = waiting(three, 'n1')
    void tabs.close('n1')
    expect(did).toEqual(['wanted n1 false'])
    await end()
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

  it('ends a closed tab\'s word when it stays for a refused draft, whose notice the word would hide', async () => {
    const { tabs, store } = made(three, 'n1', { close: async () => false })
    const word = { path: 'x.md', name: 'x' }
    store.setNotice({ kind: 'refused', instance: 'n2', path: 'b.md', code: 'failed' })
    store.setClosed(word)
    await tabs.close('n2')
    expect(store.snapshot().closed).toBeNull()
    // The notice of a refused save says it too, and one whose text is kept says nothing the word would hide
    for (const [notice, closed] of [[{ kind: 'stale', unkept: true }, null], [{ kind: 'locked', unkept: true }, null], [{ kind: 'outside', unkept: true }, null], [{ kind: 'stale' }, word], [{ kind: 'outside' }, word]] as const) {
      store.setNotice({ ...notice, instance: 'n2', path: 'b.md' })
      store.setClosed(word)
      await tabs.close('n2')
      expect(store.snapshot().closed, JSON.stringify(notice)).toEqual(closed)
    }
    // One that stays as its note was asked for hides nothing
    store.setClosed(word)
    await tabs.close('n3')
    expect(store.snapshot().closed).toEqual(word)
  })
})

describe('the focus a close moves', () => {
  it('is the page\'s own move, which counts as nothing the human did', async () => {
    const next = made(three, 'n2')
    await next.tabs.close('n2')
    const last = made({ n1: { path: 'a.md' } }, 'n1')
    await last.tabs.close('n1')
    const stays = made(three, 'n1', { close: async () => false })
    await stays.tabs.close('n2')
    expect([next.counted, last.counted, stays.counted]).toEqual([[], [], []])
    expect(last.did).toContain('to note')
  })

  it('is none while a press in a frame is on its way, and looked at again after', async () => {
    const next = made(three, 'n2')
    next.at.press = true
    await next.tabs.close('n2')
    expect(next.did[0]).toBe('show n3 without focus')
    const last = made({ n1: { path: 'a.md' } }, 'n1')
    last.at.press = true
    await last.tabs.close('n1')
    expect(last.did).not.toContain('to note')
    const stays = made(three, 'n1', { close: async () => false })
    stays.at.press = true
    await stays.tabs.close('n2')
    expect(stays.did[0]).toBe('show n2 without focus')
    for (const { did } of [next, last, stays]) expect(did.at(-1)).toBe('rest later')
    const none = made(three, 'n2')
    await none.tabs.close('n2')
    expect(none.did).not.toContain('rest later')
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
    open.set('again x/a.md', { path: 'x/a.md', gone: false, dirty: false, version: 'v', draft } as unknown as OpenNote)
    await tabs.reopen()
    expect(did).toEqual(['show again x/a.md', 'current again x/a.md', 'restore again x/a.md'])
    expect(store.snapshot().closed).toBeNull()
    // Pressed again it has nothing left to open
    await tabs.reopen()
    expect(did).toHaveLength(3)
  })

  it('opens one note for two presses, and leaves the word of another tab closed meanwhile', async () => {
    let end: () => void = () => {}
    const asked: string[] = []
    const { tabs, store, did } = made({ n1: { path: 'a.md', dirty: true }, n2: { path: 'b.md', dirty: true }, n3: { path: 'c.md' } }, 'n3', {
      openClosed: ({ path }) => new Promise(resolve => {
        asked.push(path)
        end = () => resolve(`again ${path}`)
      }),
    })
    await tabs.close('n1')
    const both = [tabs.reopen(), tabs.reopen()]
    expect(asked).toEqual(['a.md'])
    await tabs.close('n2')
    end()
    await Promise.all(both)
    expect(did.filter(each => each.startsWith('show'))).toEqual(['show again a.md'])
    expect(store.snapshot().closed).toEqual({ path: 'b.md', name: 'b' })
  })

  it('keeps its word when the note couldn\'t be opened, so it can be pressed again', async () => {
    const fails = { on: true }
    const { tabs, store, did } = made(dirty, 'n1', { openClosed: async () => fails.on ? Promise.reject(new Error('no')) : 'again' })
    await tabs.close('n1')
    did.length = 0
    await tabs.reopen()
    expect(did).toEqual(['failed x/a.md'])
    expect(store.snapshot().closed).not.toBeNull()
    fails.on = false
    await tabs.reopen()
    expect(did).toContain('show again')
  })

  it('leaves another draft an offer', async () => {
    const { tabs, did, open } = made(dirty, 'n1')
    await tabs.close('n1')
    open.set('again x/a.md', { path: 'x/a.md', gone: false, dirty: false, version: 'v', draft: { path: 'x/a.md', base: 'v', text: 'other', at: 9, edits: [] } } as unknown as OpenNote)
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
    // The other one held too is another key, which a plugin may bind
    for (const mac of [false, true]) expect(closesTab(key({ ctrlKey: true, metaKey: true }), mac)).toBe(false)
  })

  it('is the letter typed where the layout types Latin letters, so Undo on a French layout never closes a tab', () => {
    expect(closesTab(key({ ctrlKey: true, key: 'z', code: 'KeyW' }), false)).toBe(false)
    expect(closesTab(key({ ctrlKey: true, key: 'w', code: 'KeyZ' }), false)).toBe(true)
    expect(closesTab(key({ ctrlKey: true, key: 'ц', code: 'KeyW' }), false)).toBe(true)
  })

  it.each([
    ['Dvorak, whose key there types a comma', ',', false, false],
    ['Dvorak on macOS', ',', true, false],
    ['Bépo, whose key there types é', 'é', false, false],
    ['Hebrew on Windows, whose key there types an apostrophe', "'", false, true],
    ['Hebrew on macOS, which types w under Cmd', 'w', true, true],
    ['an apostrophe on macOS', "'", true, false],
  ])('on the physical W of %s: %s, macOS %s, closes %s', (_layout, typed, mac, closes) => {
    expect(closesTab(key({ ...mac ? { metaKey: true } : { ctrlKey: true }, key: typed }), mac)).toBe(closes)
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
    // Its repeats, Ctrl let go of or not, go nowhere
    expect(did.filter(each => each === 'held key')).toHaveLength(1)
    await Promise.resolve()
    expect(did.filter(each => each.startsWith('closed'))).toEqual(['closed n1, open n2,n3'])
    store.setCurrent(null)
    did.length = 0
    expect(press()).toBe(1)
    expect(did).toEqual(['held key'])
  })
})
