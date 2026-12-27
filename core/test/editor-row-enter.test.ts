import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Enter, UiNode } from '../api/ui.ts'
import { keepHeldKey, keyActs, placeSince, textActs } from '../frontend/editor/acts.ts'
import { type DrawHooks, TreeView } from '../frontend/editor/draw.ts'
import { FOCUS_HOLD_MS } from '../frontend/editor/frames.ts'
import { ENTER_WAIT_MS, type EnterKey } from '../frontend/editor/row-enter.ts'

// Enter in an input opening the row its plugin named (D-930, threat 107), on a tree drawn by the drawer's own TreeView
// into elements that stand in for the page's. Real focus and a real input method are end to end

type Listener = (event: object) => void

// As much of an element as TreeView touches here
class FakeElement {
  readonly localName: string
  readonly children: FakeElement[] = []
  readonly dataset: Record<string, string> = {}
  readonly classList = { add() {}, toggle() {} }
  readonly style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }
  private readonly listeners = new Map<string, Listener[]>()
  parentElement: FakeElement | null = null
  isConnected = true
  value = ''
  ariaDisabled = null

  constructor(name: string) {
    this.localName = name
  }

  get firstElementChild() { return this.children[0] ?? null }
  get nextElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null }

  removeAttribute() {}
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }

  insertBefore(child: FakeElement, before: FakeElement | null) {
    child.remove()
    this.children.splice(before === null ? this.children.length : this.children.indexOf(before), 0, child)
    child.parentElement = this
  }

  remove() {
    const among = this.parentElement?.children
    among?.splice(among.indexOf(this), 1)
    this.parentElement = null
  }

  send(type: string, event: object) {
    for (const listener of this.listeners.get(type) ?? []) listener({ target: this, isTrusted: true, ...event })
  }
}

const row = (id: string, note: string): UiNode => ({ kind: 'button', id, text: note, drag: { type: 'note', value: note } })
const finder = (enter: Enter | undefined, rows: UiNode[], more: object = {}): UiNode => ({
  kind: 'box', id: 'root', children: [{ kind: 'input', id: 'query', value: '', ...(enter === undefined ? {} : { enter }), ...more }, ...rows],
})
const meeting = row('r1', 'Meeting.md')
const plain: Omit<EnterKey, 'isTrusted'> = { key: 'Enter', repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }

let now = 0
beforeEach(() => {
  now = 1000
  vi.stubGlobal('document', { createElement: (name: string) => new FakeElement(name), activeElement: null })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function drawn(tree: UiNode) {
  const page = { acts: 0 }
  const opened: [string, number][] = []
  const events: string[] = []
  const activated: string[] = []
  const hooks: Partial<DrawHooks> = {
    event: (node, type, value) => void events.push(`${node} ${type} ${String(value)}`),
    payloadActivated: (_node, payload) => void activated.push(payload.value),
    rowEntered: (note, acts) => void opened.push([note, acts]),
    acts: () => page.acts,
  }
  const view = new TreeView('quick', 'v1', hooks as DrawHooks)
  view.render(tree)
  const input = () => view.element('query') as unknown as FakeElement
  // The page counts the key before the input hears it, but for a held Enter's repeats
  const enter = (key: Partial<EnterKey> = {}) => {
    if (key.repeat !== true) page.acts++
    input().send('keydown', { ...plain, ...key })
  }
  const type = (text: string) => {
    page.acts++
    input().value = text
    input().send('input', {})
  }
  return { view, page, opened, events, activated, enter, type }
}

describe('Enter in an input that names a row', () => {
  it('opens the note on that row and still sends submit', () => {
    const { opened, events, enter, type, view } = drawn(finder(undefined, []))
    type('mee')
    view.render(finder({ node: 'r1', typed: 'mee' }, [meeting]))
    enter()
    expect(opened).toEqual([['Meeting.md', 2]])
    expect(events).toEqual(['query input mee', 'query submit mee'])
  })

  // Threat 107: each of these is no Enter the human meant for a row
  it.each<Partial<EnterKey>>([{ isTrusted: false }, { repeat: true }, { isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { key: 'a' }])('opens nothing with %o', key => {
    const { opened, enter, view } = drawn(finder({ node: 'r1', typed: '' }, [meeting]))
    enter(key)
    view.render(finder({ node: 'r1', typed: '' }, [meeting]))
    expect(opened).toEqual([])
  })

  it.each([
    ['no enter', finder(undefined, [meeting])],
    ['a row that isn\'t there', finder({ node: 'gone', typed: '' }, [meeting])],
    ['a row carrying text', finder({ node: 'r1', typed: '' }, [{ kind: 'button', id: 'r1', text: 'a', drag: { type: 'text', value: 'a.md' } }])],
    ['a row carrying nothing', finder({ node: 'r1', typed: '' }, [{ kind: 'button', id: 'r1', text: 'a.md' }])],
  ])('opens nothing with %s, then or at the next draw, and sends submit', (_name, tree) => {
    const { opened, events, enter, view } = drawn(tree)
    enter()
    view.render(finder({ node: 'r1', typed: '' }, [meeting]))
    expect(opened).toEqual([])
    expect(events).toEqual(['query submit '])
  })

  it('opens the note the row carried as the key went down, not one drawn on it after', () => {
    const { opened, enter, view } = drawn(finder({ node: 'r1', typed: '' }, [meeting]))
    enter()
    view.render(finder({ node: 'r1', typed: '' }, [row('r1', 'secret.md')]))
    expect(opened).toEqual([['Meeting.md', 1]])
  })

  it('leaves Enter on a row itself as it was', () => {
    const { view, activated, opened } = drawn(finder({ node: 'r1', typed: '' }, [row('r2', 'b.md')]))
    const button = view.element('r2') as unknown as FakeElement
    button.send('keydown', plain)
    button.send('click', { detail: 0, stopPropagation() {} })
    expect([activated, opened]).toEqual([['b.md'], []])
  })
})

describe('Enter with rows older than the text', () => {
  const stale = finder({ node: 'r1', typed: 'me' }, [row('r1', 'Menu.md')])
  const fresh = finder({ node: 'r1', typed: 'mee' }, [meeting])
  function waiting() {
    const made = drawn(stale)
    made.type('mee')
    made.enter()
    expect(made.opened).toEqual([])
    return made
  }

  it('opens the row of the draw that catches up, once, with the acts at the Enter', () => {
    const { view, opened } = waiting()
    view.render(stale)
    expect(opened).toEqual([])
    now += ENTER_WAIT_MS
    view.render(fresh)
    view.render(fresh)
    expect(opened).toEqual([['Meeting.md', 2]])
  })

  it(`waits ${ENTER_WAIT_MS} ms and no longer`, () => {
    const { view, opened } = waiting()
    now += ENTER_WAIT_MS + 1
    view.render(fresh)
    expect(opened).toEqual([])
  })

  it('is dropped by anything the human does, for good', () => {
    const { view, page, opened } = waiting()
    page.acts++
    view.render(fresh)
    page.acts--
    view.render(fresh)
    expect(opened).toEqual([])
  })

  // Text can come with no key, as by dictation
  it('is dropped once the input holds other text, by the human or the plugin', () => {
    const { view, opened } = waiting()
    ;(view.element('query') as unknown as FakeElement).value = 'meet'
    view.render(fresh)
    expect(opened).toEqual([])
    const other = waiting()
    other.view.render(finder({ node: 'r1', typed: 'mee' }, [meeting], { value: 'secret' }))
    expect(other.opened).toEqual([])
  })

  it.each([['taken out', { kind: 'box', id: 'root', children: [meeting] } as UiNode], ['disabled', finder({ node: 'r1', typed: 'mee' }, [meeting], { disabled: true })]])('is dropped with its input %s', (_how, tree) => {
    const { view, opened } = waiting()
    view.render(tree)
    view.render(fresh)
    expect(opened).toEqual([])
  })

  it('goes on under the held Enter\'s repeats, which open nothing more', () => {
    const { view, enter, opened } = waiting()
    enter({ repeat: true })
    view.render(fresh)
    enter({ repeat: true })
    expect(opened).toEqual([['Meeting.md', 2]])
  })
})

describe('what counts as an act', () => {
  const key = (over: object, target = 'input') => ({ ...plain, isTrusted: true, target: { localName: target }, ...over }) as unknown as KeyboardEvent

  it('is every key of the human\'s but a modifier alone and a held Enter\'s repeats in an input', () => {
    expect(keyActs(key({}), false)).toBe(true)
    expect(keyActs(key({ key: 'a', repeat: true }), false)).toBe(true)
    expect(keyActs(key({ repeat: true }, 'div'), false)).toBe(true)
    expect(keyActs(key({ repeat: true }), false)).toBe(false)
    expect(keyActs(key({ key: 'Shift' }), false)).toBe(false)
    expect(keyActs(key({ isTrusted: false }), false)).toBe(false)
  })

  it('is text that came with no key, and never the line break of an Enter counted already', () => {
    const text = (over: object) => textActs(over as Event)
    expect(text({ isTrusted: true, inputType: 'insertText' })).toBe(true)
    expect(text({ isTrusted: true })).toBe(true)
    expect(text({ isTrusted: true, inputType: 'insertLineBreak' })).toBe(false)
    expect(text({ isTrusted: false, inputType: 'insertText' })).toBe(false)
  })
})

describe('focus after the note opened', () => {
  // The window's keydown listeners, and whether a key went on past them
  function keys() {
    const listeners = new Set<Listener>()
    vi.stubGlobal('window', {
      addEventListener: (_type: string, listener: Listener) => void listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => void listeners.delete(listener),
    })
    return (repeat: boolean) => {
      const stopped = { prevented: false, still: true }
      for (const listener of [...listeners]) listener({ repeat, preventDefault: () => void (stopped.prevented = true), stopImmediatePropagation: () => void (stopped.still = false) })
      expect(stopped.prevented).toBe(!stopped.still)
      return stopped.still
    }
  }

  // Threat 107: a held Enter's repeats never reach the note
  it('goes to the note with nothing done since, the key still held kept from it until any key goes down anew', async () => {
    const goesOn = keys()
    expect(await placeSince(() => 3, 3)).toBe('focus')
    expect([goesOn(true), goesOn(true), goesOn(false), goesOn(true)]).toEqual([false, false, true, true])
  })

  // Threat 107: the next words land in the note only when nothing came since Enter, which main's push may tell late
  it('stays where it is once the human did anything since, a push that comes a little late counted', async () => {
    const goesOn = keys()
    expect(await placeSince(() => 4, 3)).toBe('stay')
    let acts = 3
    const placed = placeSince(() => acts, 3)
    setTimeout(() => acts++, FOCUS_HOLD_MS / 2)
    expect(await placed).toBe('stay')
    expect(goesOn(true)).toBe(true)
  })

  it('keeps nothing from a key pressed anew at once', () => {
    const goesOn = keys()
    keepHeldKey()
    expect([goesOn(false), goesOn(true)]).toEqual([true, true])
  })
})
