import { describe, expect, it } from 'vitest'
import { Held, type HeldEvent } from '../frontend/trusted/held.ts'

// What the trusted page keeps from a control, greyed

// An event of a press
const event = (type: HeldEvent, over: { key?: string, repeat?: boolean } = {}) => ({ type, key: over.key, repeat: over.repeat ?? false })
const key = (name: string, over: { repeat?: boolean } = {}) => event('keydown', { key: name, ...over })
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
