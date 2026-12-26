import { keyName, type Pressed } from '../../api/keys.ts'

// What the keys mean in the editor window's tab strips and on its dividers, with no DOM, which the drawer and the layers
// drive. Plain keys only: no Ctrl or Alt shortcut is bound here

// The key as plugins' bindings name it, null for one they never hear: while an input method composes a key is its own, as
// an arrow picking a candidate is
export const bindingKey = (event: Pressed & { isComposing: boolean }, mac: boolean): string | null => event.isComposing ? null : keyName(event, mac)

// How far one press of an arrow key moves a divider, in pixels
export const DIVIDER_STEP = 20

// The travel an arrow key means for a divider of a split in this direction, null for any other key. Left and Right move
// a divider between columns, Up and Down one between rows (WAI-ARIA window splitter)
export function dividerDelta(key: string, direction: 'row' | 'column'): number | null {
  const [less, more] = direction === 'row' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  return key === less ? -DIVIDER_STEP : key === more ? DIVIDER_STEP : null
}

// The tab a key moves focus to in a strip of count tabs with focus on at, null for a key the strip leaves alone.
// Left and Right wrap round (WAI-ARIA tabs)
export function tabTarget(key: string, at: number, count: number): number | null {
  if (count === 0) return null
  if (key === 'ArrowRight') return (at + 1) % count
  if (key === 'ArrowLeft') return (at - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

// Whether a key closes the focused tab. The key a Mac's keyboard labels delete sends Backspace
export const closesFocusedTab = (key: string, mac: boolean): boolean => key === 'Delete' || (mac && key === 'Backspace')

// Whether a key picks the focused tab
export const picksTab = (key: string): boolean => key === 'Enter' || key === ' '
