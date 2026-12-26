import { describe, expect, it } from 'vitest'
import { bindingKey, closesFocusedTab, DIVIDER_STEP, dividerDelta, picksTab, tabTarget } from '../frontend/editor/keys.ts'

describe('the key a plugin\'s bindings hear', () => {
  const down = { key: 'ArrowDown', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }

  it('is none while an input method composes, whose candidate an arrow picks', () => {
    expect(bindingKey({ ...down, isComposing: false }, false)).toBe('ArrowDown')
    expect(bindingKey({ ...down, isComposing: true }, false)).toBe(null)
    expect(bindingKey({ ...down, key: 'p', ctrlKey: true, isComposing: true }, false)).toBe(null)
  })
})

describe('the keys of a divider', () => {
  it('moves 20 pixels with Left and Right across a row, Up and Down along a column, and leaves other keys alone', () => {
    expect(DIVIDER_STEP).toBe(20)
    expect(dividerDelta('ArrowRight', 'row')).toBe(20)
    expect(dividerDelta('ArrowLeft', 'row')).toBe(-20)
    expect(dividerDelta('ArrowDown', 'column')).toBe(20)
    expect(dividerDelta('ArrowUp', 'column')).toBe(-20)
    expect(dividerDelta('ArrowUp', 'row')).toBe(null)
    expect(dividerDelta('ArrowLeft', 'column')).toBe(null)
    expect(dividerDelta('Enter', 'row')).toBe(null)
  })
})

describe('the keys of a tab strip', () => {
  it('moves focus one tab with Left and Right, wrapping, and to the first and last with Home and End', () => {
    expect(tabTarget('ArrowRight', 0, 3)).toBe(1)
    expect(tabTarget('ArrowRight', 2, 3)).toBe(0)
    expect(tabTarget('ArrowLeft', 1, 3)).toBe(0)
    expect(tabTarget('ArrowLeft', 0, 3)).toBe(2)
    expect(tabTarget('Home', 2, 3)).toBe(0)
    expect(tabTarget('End', 0, 3)).toBe(2)
  })

  it('leaves every other key, and a strip with no tab, alone', () => {
    expect(tabTarget('ArrowDown', 0, 3)).toBe(null)
    expect(tabTarget('Tab', 0, 3)).toBe(null)
    expect(tabTarget('ArrowRight', 0, 0)).toBe(null)
  })

  it('picks the focused tab with Enter or Space only', () => {
    expect(picksTab('Enter')).toBe(true)
    expect(picksTab(' ')).toBe(true)
    expect(picksTab('a')).toBe(false)
  })
})

describe('the key that closes the focused tab', () => {
  it('is Delete, and on macOS Backspace too, which its key labelled delete sends', () => {
    expect([closesFocusedTab('Delete', false), closesFocusedTab('Delete', true), closesFocusedTab('Backspace', true)]).toEqual([true, true, true])
    expect([closesFocusedTab('Backspace', false), closesFocusedTab('d', true), closesFocusedTab('Enter', true)]).toEqual([false, false, false])
  })
})
