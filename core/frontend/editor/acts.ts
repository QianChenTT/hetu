import { keyName } from '../../api/keys.ts'

// What counts as the human doing something else since a gesture that opens a note, which keeps focus where it is

// How long an open waits for main's push of a press made by then
export const PRESS_PUSH_MS = 50

// A key going down that is an act. A held Enter's repeats in a one line input type nothing there and are the Enter
// already counted
export function keyActs(event: KeyboardEvent, mac: boolean): boolean {
  if (!event.isTrusted || keyName(event, mac) === null) return false
  return !(event.repeat && event.key === 'Enter' && (event.target as Element | null)?.localName === 'input')
}

// Text coming with no key, as by dictation or an input method. Enter's own line break in an input is the key counted
export function textActs(event: Event): boolean {
  return event.isTrusted && (event as InputEvent).inputType !== 'insertLineBreak'
}

// Keeps a key still held from being typed into what gets focus now, until any key goes down anew
export function keepHeldKey(): void {
  const held = (event: KeyboardEvent) => {
    if (!event.repeat) {
      window.removeEventListener('keydown', held, true)
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener('keydown', held, true)
}

// Whether a note opened by a gesture takes focus: only if the human did nothing since, when since was how many times
// they had acted. Read once main's push of a press made by now has had its time to come. A key held since the gesture
// is kept from the note
export async function placeSince(acts: () => number, since: number): Promise<'focus' | 'stay'> {
  await new Promise(resolve => setTimeout(resolve, PRESS_PUSH_MS))
  if (acts() !== since) return 'stay'
  keepHeldKey()
  return 'focus'
}
