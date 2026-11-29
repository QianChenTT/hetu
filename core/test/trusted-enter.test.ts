import { describe, expect, it } from 'vitest'
import { EnterPress } from '../frontend/trusted/enter.ts'

// Enter on a button of the trusted page. The page holds back the button's own answer to the key going down
describe('Enter on a button', () => {
  it('acts on its release, on the button it went down on', () => {
    const enter = new EnterPress<string>()
    expect(enter.down('Enter', false, 'confirm')).toBe(true)
    expect(enter.up('Enter', 'confirm')).toBe('confirm')
    expect(enter.up('Enter', 'confirm')).toBeNull()
  })

  it('acts once for a key held down, its repeats held back too', () => {
    const enter = new EnterPress<string>()
    enter.down('Enter', false, 'confirm')
    for (let i = 0; i < 3; i++) expect(enter.down('Enter', true, 'confirm')).toBe(true)
    expect(enter.up('Enter', 'confirm')).toBe('confirm')
  })

  it('acts on nothing once the button was drawn anew or focus moved', () => {
    const enter = new EnterPress<object>()
    enter.down('Enter', false, {})
    expect(enter.up('Enter', {})).toBeNull()
    enter.down('Enter', false, {})
    expect(enter.up('Enter', null)).toBeNull()
  })

  it('acts on nothing for a key that went down elsewhere, in a field or before the window lost focus', () => {
    const enter = new EnterPress<string>()
    expect(enter.up('Enter', 'confirm')).toBeNull()
    expect(enter.down('Enter', true, 'confirm')).toBe(true)
    expect(enter.up('Enter', 'confirm')).toBeNull()
    expect(enter.down('Enter', false, null)).toBe(false)
    expect(enter.up('Enter', 'confirm')).toBeNull()
    enter.down('Enter', false, 'confirm')
    enter.lost()
    expect(enter.up('Enter', 'confirm')).toBeNull()
  })

  it('leaves every other key to the button, Space included', () => {
    const enter = new EnterPress<string>()
    expect(enter.down(' ', false, 'confirm')).toBe(false)
    expect(enter.up(' ', 'confirm')).toBeNull()
    expect(enter.down('Enter', false, 'confirm')).toBe(true)
    expect(enter.down('Shift', false, 'confirm')).toBe(false)
    expect(enter.up('Shift', 'confirm')).toBeNull()
    expect(enter.up('Enter', 'confirm')).toBe('confirm')
  })
})
