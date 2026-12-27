import { describe, expect, it, vi } from 'vitest'
import type { NoteNotice } from '../frontend/editor/note-types.ts'
import { EditorStore, noticeOf, titleText } from '../frontend/editor/store.ts'

const named = (path: string, unsaved = false) => ({ path, unsaved, gone: false })

// The store over notes named by a map the test changes, as the open notes' paths and unsaved marks change
function made() {
  const names = new Map([['n1', named('a.md')], ['n2', named('b.md')]])
  const store = new EditorStore(id => names.get(id) ?? null)
  const told: ReturnType<EditorStore['snapshot']>[] = []
  store.subscribe(() => told.push(store.snapshot()))
  return { names, store, told }
}
const notice = (instance: string, kind: 'stale' | 'locked' = 'stale'): NoteNotice => ({ kind, instance, path: 'a.md' })

describe('the editor window\'s store', () => {
  it('starts with no note, no layer, no failure, no notice and an empty banner', () => {
    expect(made().store.snapshot()).toEqual({
      current: null, labels: new Map(), failed: null, layer: null, menu: null, closed: null, notices: new Map(), banner: { lines: [], notices: [] },
      raw: { box: { left: 0, top: 0, width: 0, height: 0 }, title: '', text: '', recent: [], pick: null },
    })
  })

  it('keeps one snapshot until something changed and tells each listener once a change, none after it left', () => {
    const { store, told } = made()
    const first = store.snapshot()
    store.setCurrent(null)
    store.setLayer(null)
    store.dropNotice('n1')
    store.noteChanged('n9')
    expect(store.snapshot()).toBe(first)
    expect(told).toEqual([])
    store.setCurrent('n1')
    const second = store.snapshot()
    expect(second).not.toBe(first)
    expect(first.current).toBeNull()
    store.setCurrent('n1')
    store.noteChanged('n1')
    expect(store.snapshot()).toBe(second)
    expect(told).toEqual([second])
    const leave = store.subscribe(() => told.push(store.snapshot()))
    leave()
    store.setLayer('menu')
    expect(told).toHaveLength(2)
  })

  it('says a tab closed until its note is open again or the current note has a notice of its own', () => {
    const { store } = made()
    store.setCurrent('n1')
    const closed = { path: 'c.md', name: 'c' }
    store.setClosed(closed)
    store.setNotice(notice('n2'))
    store.noteAt('n2', 'b.md')
    expect(store.snapshot().closed).toBe(closed)
    store.setNotice(notice('n1'))
    expect(store.snapshot().closed).toBeNull()
    store.setClosed(closed)
    store.noteAt('n3', 'c.md')
    expect(store.snapshot().closed).toBeNull()
  })

  it('takes a notice in place of another only while that one is up', () => {
    const { store } = made()
    const first = notice('n1')
    const next = notice('n1', 'locked')
    store.setNotice(first)
    store.setNotice(next, first)
    expect(store.snapshot().notices.get('n1')).toBe(next)
    store.setNotice(first, first)
    expect(store.snapshot().notices.get('n1')).toBe(next)
    store.dropNotice('n1')
    store.setNotice(first, next)
    expect(store.snapshot().notices.has('n1')).toBe(false)
  })

  it('names the current note and its name in one change, and its new name once the note changed', () => {
    const { names, store, told } = made()
    store.setCurrent('n1')
    store.setCurrent('n2')
    expect(told.map(state => [state.current, titleText(state)])).toEqual([['n1', 'a.md'], ['n2', 'b.md']])
    names.set('n2', named('moved.md', true))
    expect(titleText(store.snapshot())).toBe('b.md')
    store.noteChanged('n2')
    expect(titleText(store.snapshot())).toBe('moved.md (unsaved)')
    // A note that isn't current has no part in the title
    names.set('n1', named('a.md', true))
    store.noteChanged('n1')
    expect(titleText(store.snapshot())).toBe('moved.md (unsaved)')
    store.setCurrent(null)
    expect(titleText(store.snapshot())).toBe('No note open')
  })

  it('holds the label of each open note, one opened behind and one moved behind told as a change', () => {
    const { names, store } = made()
    const heard: [string, string][][] = []
    store.watch(state => state.labels, now => heard.push([...now].map(([id, label]) => [id, label.path])))
    store.setCurrent('n1')
    store.noteChanged('n2')
    expect(heard).toEqual([[['n1', 'a.md']], [['n1', 'a.md'], ['n2', 'b.md']]])
    const before = store.snapshot()
    names.set('n2', named('moved.md'))
    store.noteChanged('n2')
    expect(heard[2]).toEqual([['n1', 'a.md'], ['n2', 'moved.md']])
    expect(before.labels.get('n2')!.path).toBe('b.md')
    expect(titleText(store.snapshot())).toBe('a.md')
    // No name of its own, or the same names, changes nothing
    store.noteChanged('n9')
    store.setLayer('raw')
    expect(heard).toHaveLength(3)
  })

  it('works out no name again at an edit that changes none, with 100 notes open', () => {
    const names = new Map(Array.from({ length: 100 }, (_, at) => [`n${at}`, named(`a note with a long name ${at}.md`)]))
    const store = new EditorStore(id => ({ ...names.get(id)! }))
    for (const id of names.keys()) store.noteChanged(id)
    const before = store.snapshot().labels
    const segmented = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    store.typed('n7')
    store.noteChanged('n8')
    expect(segmented).not.toHaveBeenCalled()
    expect(store.snapshot().labels).toBe(before)
    segmented.mockRestore()
  })

  it('says a failed open over the note\'s name until a note is shown, the same one too, the human types or a note is at its path', () => {
    const { names, store } = made()
    store.setCurrent('n1')
    const ends = [() => store.setCurrent('n1'), () => store.setCurrent('n2'), () => store.typed('n2'), () => store.noteAt('n3', 'c.md')]
    for (const end of ends) {
      store.setFailed('c.md', '"c.md" couldn\'t be opened')
      store.setNotice(notice('n1'))
      store.setLayer('raw')
      store.setLayer(null)
      // A change to the note in front that isn't the human's typing, a plugin's edit, a save or a reload, ends nothing
      names.set('n1', names.get('n1') === named('a.md') ? named('a.md', true) : named('a.md'))
      store.noteChanged('n1')
      store.noteChanged('n2')
      // Nor does a note behind it or one opened or moved elsewhere
      store.typed('n9')
      store.noteAt('n9', 'd.md')
      expect(titleText(store.snapshot())).toBe('"c.md" couldn\'t be opened')
      end()
      expect(store.snapshot().failed).toBeNull()
    }
  })

  it('holds one layer, the one opened last, and none after its toggle again', () => {
    const { store, told } = made()
    store.toggle('menu')
    store.toggle('raw')
    store.toggle('menu')
    store.toggle('menu')
    expect(told.map(state => state.layer)).toEqual(['menu', 'raw', 'menu', null])
  })

  it('closes a layer only while it is the one open', () => {
    const { store } = made()
    store.toggle('raw')
    store.closeLayer('menu')
    expect(store.snapshot().layer).toBe('raw')
    store.closeLayer('raw')
    expect(store.snapshot().layer).toBe(null)
  })

  it('holds what the menu and the real text show, the real text told as a change only when a part of it is another', () => {
    const { store, told } = made()
    const menu = { look: 'dark' as const, themes: [], theme: null, themeFallback: false, views: [], conflicts: [] }
    store.setMenu(menu)
    expect(store.snapshot().menu).toBe(menu)
    store.setRaw({ title: 'a.md', text: 'alpha' })
    const before = store.snapshot().raw
    expect(before).toMatchObject({ title: 'a.md', text: 'alpha', pick: null })
    store.setRaw({ title: 'a.md', pick: null })
    expect(store.snapshot().raw).toBe(before)
    store.setRaw({ pick: 'b.md' })
    expect(store.snapshot().raw).toEqual({ ...before, pick: 'b.md' })
    expect(before.pick).toBe(null)
    expect(told).toHaveLength(3)
  })

  it('keeps the newest notice of each note and shows the current note\'s, older snapshots staying as they were', () => {
    const { store } = made()
    const [first, second, other] = [notice('n1'), notice('n1', 'locked'), notice('n2')]
    store.setNotice(first)
    const before = store.snapshot()
    expect(noticeOf(before)).toBeNull()
    store.setNotice(second)
    store.setNotice(other)
    expect(before.notices.get('n1')).toBe(first)
    store.setCurrent('n1')
    expect(noticeOf(store.snapshot())).toBe(second)
    store.setCurrent('n2')
    expect(noticeOf(store.snapshot())).toBe(other)
    store.dropNotice('n2')
    expect(noticeOf(store.snapshot())).toBeNull()
    expect(store.snapshot().notices.get('n1')).toBe(second)
  })

  it('tells a watcher only when what it picks changed, and what a listener changes meanwhile once', () => {
    const { store } = made()
    const heard: string[] = []
    store.watch(state => state.layer, layer => heard.push(`layer ${layer}`))
    store.watch(state => state.current, current => {
      heard.push(`current ${current}`)
      if (current === 'n1') store.setCurrent('n2')
    })
    store.watch(titleText, title => heard.push(`title ${title}`))
    store.setCurrent('n1')
    expect(heard).toEqual(['current n1', 'current n2', 'title b.md'])
    store.setLayer('raw')
    store.setBanner([{ text: 'down: git', hide: null }], [])
    expect(heard).toEqual(['current n1', 'current n2', 'title b.md', 'layer raw'])
    expect(store.snapshot().banner).toEqual({ lines: [{ text: 'down: git', hide: null }], notices: [] })
  })
})
