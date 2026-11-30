import { describe, expect, it } from 'vitest'
import { Held, type HeldEvent } from '../frontend/trusted/held.ts'

// What the trusted page keeps from a control, greyed or right after the page scrolled the window itself

// An event of a press at a time by the page's clock
const event = (type: HeldEvent, over: { key?: string, repeat?: boolean, at?: number } = {}) => ({ type, timeStamp: over.at ?? 0, key: over.key, repeat: over.repeat ?? false })
const key = (name: string, over: { repeat?: boolean, at?: number } = {}) => event('keydown', { key: name, ...over })
const field = true

describe('a greyed control', () => {
  it('acts on no click, key or text', () => {
    const held = new Held()
    expect(held.holds(event('click'), true, false)).toBe(true)
    for (const name of ['Enter', ' ', 'a', 'ArrowDown', 'Escape']) expect(held.holds(key(name), true, false), name).toBe(true)
    expect(held.holds(event('beforeinput'), true, field)).toBe(true)
    // A list opens on the press itself
    expect(held.holds(event('mousedown'), true, false)).toBe(true)
  })

  it('lets Tab move on', () => {
    expect(new Held().holds(key('Tab'), true, false)).toBe(false)
  })

  it('takes no click whose press went down while it was grey', () => {
    const held = new Held()
    expect(held.holds(event('pointerdown'), true, false)).toBe(false)
    expect(held.holds(event('click'), false, false)).toBe(true)
    expect(held.holds(event('click'), false, false)).toBe(false)
  })

  it('takes the next press, and a key after a press held back', () => {
    const held = new Held()
    held.holds(event('pointerdown'), true, false)
    held.holds(event('pointerdown'), false, false)
    expect(held.holds(event('click'), false, false)).toBe(false)
    held.holds(event('pointerdown'), true, false)
    expect(held.holds(key('Enter'), false, false)).toBe(false)
    expect(held.holds(event('click'), false, false)).toBe(false)
  })

  it('takes no key that went down while it was grey and is still down after', () => {
    const held = new Held()
    held.holds(key(' '), true, false)
    expect(held.holds(key(' ', { repeat: true }), false, false)).toBe(true)
    expect(held.holds(key(' '), false, false)).toBe(false)
    expect(held.holds(key(' ', { repeat: true }), false, false)).toBe(false)
  })

  it('holds back nothing on a control that isn’t grey', () => {
    const held = new Held()
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput'] as const) expect(held.holds(event(type, { key: 'Enter' }), false, false), type).toBe(false)
  })
})

describe('a press after the page scrolled the window itself', () => {
  it('acts on nothing when it starts within 500 ms, let go whenever', () => {
    for (const at of [999, 1000, 1499]) {
      const held = new Held()
      held.scrolled(1000)
      expect(held.holds(event('pointerdown', { at }), false, false)).toBe(false)
      // A list opens on the press itself
      expect(held.holds(event('mousedown', { at }), false, false), String(at)).toBe(true)
      expect(held.holds(event('click', { at: 1800 }), false, false), String(at)).toBe(true)
    }
  })

  it('acts from 500 ms on', () => {
    const held = new Held()
    held.scrolled(1000)
    held.holds(event('pointerdown', { at: 1500 }), false, false)
    expect(held.holds(event('mousedown', { at: 1500 }), false, false)).toBe(false)
    expect(held.holds(event('click', { at: 1501 }), false, false)).toBe(false)
  })

  it('acts when it started before the scroll went on and was let go after', () => {
    const held = new Held()
    held.holds(event('pointerdown', { at: 900 }), false, false)
    held.scrolled(1000)
    expect(held.holds(event('click', { at: 1100 }), false, false)).toBe(false)
  })

  it('holds Enter and Space the same, their repeats after it too, and types in a field', () => {
    for (const name of ['Enter', ' ']) {
      const held = new Held()
      held.scrolled(1000)
      expect(held.holds(key(name, { at: 1200 }), false, false), name).toBe(true)
      expect(held.holds(key(name, { at: 1600, repeat: true }), false, false), name).toBe(true)
      expect(held.holds(key(name, { at: 1700 }), false, false), name).toBe(false)
    }
    const held = new Held()
    held.scrolled(1000)
    for (const name of [' ', 'a', 'Enter']) expect(held.holds(key(name, { at: 1200 }), false, field), name).toBe(false)
    expect(held.holds(event('beforeinput', { at: 1200 }), false, field)).toBe(false)
    expect(held.holds(key('Tab', { at: 1200 }), false, false)).toBe(false)
  })
})
