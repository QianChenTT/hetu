import { describe, expect, it } from 'vitest'
import { Held } from '../frontend/trusted/held.ts'

// What the trusted page keeps from a greyed control, which is marked and not disabled
describe('a greyed control', () => {
  it('acts on no click, key or text', () => {
    const held = new Held()
    expect(held.holds('click', true)).toBe(true)
    for (const key of ['Enter', ' ', 'a', 'ArrowDown', 'Escape']) expect(held.holds('keydown', true, key), key).toBe(true)
    expect(held.holds('beforeinput', true)).toBe(true)
    // A list opens on the press itself
    expect(held.holds('mousedown', true)).toBe(true)
  })

  it('lets Tab move on', () => {
    expect(new Held().holds('keydown', true, 'Tab')).toBe(false)
  })

  it('takes no click whose press went down while it was grey', () => {
    const held = new Held()
    expect(held.holds('pointerdown', true)).toBe(false)
    expect(held.holds('click', false)).toBe(true)
    expect(held.holds('click', false)).toBe(false)
  })

  it('takes the next press, and a key after a press held back', () => {
    const held = new Held()
    held.holds('pointerdown', true)
    held.holds('pointerdown', false)
    expect(held.holds('click', false)).toBe(false)
    held.holds('pointerdown', true)
    expect(held.holds('keydown', false, 'Enter')).toBe(false)
    expect(held.holds('click', false)).toBe(false)
  })

  it('holds back nothing on a control that isn’t grey', () => {
    const held = new Held()
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput'] as const) expect(held.holds(type, false, 'Enter'), type).toBe(false)
  })
})
