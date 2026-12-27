// The core keys, which main reads off a window's input before the page and the editor page reads again: their names and
// how a key event is told to be one. Both sides need them, so they are the contract's

// A key event as both sides see it
export type Pressed = { key: string, ctrlKey: boolean, metaKey: boolean, altKey: boolean, shiftKey: boolean }

export const CORE_KEY_NAMES = Object.freeze(['raw', 'save', 'quit', 'arrange'] as const)
export type CoreKey = typeof CORE_KEY_NAMES[number]

const printableAscii = /^[ -~]$/
const latinLetter = /^\p{Script=Latin}$/u

// Whether a press is a letter, given in lower case along with the code of its physical key. The character typed counts.
// The physical key counts only where the key typed is no single printable ASCII character and no single Latin letter,
// as on a Russian layout or while an input method holds the key, or is one of others, punctuation a layout with no
// Latin letters types there
export function pressedLetter(event: { key: string, code: string }, letter: string, code: string, others: readonly string[] = []): boolean {
  if (event.key.toLowerCase() === letter || (event.code === code && others.includes(event.key))) return true
  return event.code === code && !printableAscii.test(event.key) && !latinLetter.test(event.key)
}

// What a Greek and a Bulgarian layout type on the physical Q, neither typing q anywhere. Left-hand Dvorak and Programmer
// Dvorak with its national versions type ; there too and quit on it, as one press can't tell them from a Greek one
const quitTypes: readonly string[] = Object.freeze([';', ','])

// What the physical Backslash types on a layout that has \ elsewhere and may be bound there: a Latin letter, a digit, or a
// bracket, as on a Japanese and a Brazilian layout, which the note indents by
const backslashTypes = /^[\p{Script=Latin}\d[\]]$/u

// The core keys as the page takes them, before CodeMirror and any binding: Mod with /, S, Q or \ and no Alt. S and Q are
// read as pressedLetter reads a letter, so an AZERTY or Dvorak layout saves and quits by the letters it types. The raw
// view takes / typed, with or without Shift, as on a German layout, or the physical Slash unless a Latin letter is typed
// there, which leaves Dvorak its Mod+Z. S and Q take no Shift, which plugins may bind. Mod+P is a plugin's to bind.
// Arrange takes \ typed, or the physical Backslash where a layout types other punctuation, as # on a German one, whose \ needs
// AltGr. It takes no Shift, which leaves the note its jump to the matching bracket
export function coreKeyOf(event: Pressed & { code: string }, mac: boolean): CoreKey | null {
  if (!(mac ? event.metaKey : event.ctrlKey) || event.altKey) return null
  if (event.key === '/' || (event.code === 'Slash' && !latinLetter.test(event.key))) return 'raw'
  if (event.shiftKey) return null
  if (pressedLetter(event, 's', 'KeyS')) return 'save'
  if (pressedLetter(event, 'q', 'KeyQ', quitTypes)) return 'quit'
  if (event.key === '\\' || (event.code === 'Backslash' && !backslashTypes.test(event.key))) return 'arrange'
  return null
}

// The core keys by name, taken before CodeMirror or any binding: the raw view, save, Quit and Arrange
export const CORE_KEYS: readonly string[] = Object.freeze(['Mod-/', 'Mod-s', 'Mod-q', 'Mod-\\'])
// No binding and no view's shortcut takes these: the core keys, the raw view's key where / needs Shift, the editor's own
// copy, cut, paste, undo, redo and select all, the tabs' close, reopen, next and previous, and Mod-1, kept for a key of
// hetu's own that moves focus to the note. Ctrl+Tab is named Mod-Tab off macOS
export const RESERVED_KEYS: readonly string[] = Object.freeze([
  ...CORE_KEYS, 'Mod-Shift-/', 'Mod-c', 'Mod-x', 'Mod-v', 'Mod-z', 'Mod-y', 'Mod-Shift-z', 'Mod-a', 'Mod-1',
  'Mod-w', 'Mod-Shift-t', 'Ctrl-Tab', 'Ctrl-Shift-Tab', 'Mod-Tab', 'Mod-Shift-Tab',
])

// The key a view may declare to be opened with: Mod and one letter, digit or F key, so never Alt, which types characters
// on macOS, and never a key typing alone makes
export const SHORTCUT = /^Mod-(?:[a-z0-9]|F(?:[1-9]|1[0-2]))$/
// How many keys that is
export const MAX_SHORTCUTS = 48

// The view of a plugin that names a shortcut, with it, null for none. A manifest names at most one
export type Opens = { key: string, focus: string }
export function shortcutOf(views: Readonly<Record<string, { opens?: Opens | undefined }>> | undefined): Opens & { view: string } | null {
  for (const [view, { opens }] of Object.entries(views ?? {})) if (opens !== undefined) return { view, ...opens }
  return null
}

// A shortcut as the human reads it on their keyboard, Ctrl+P or Cmd+P
export function shortcutText(key: string, mac: boolean): string {
  return key.replace(/^Mod-/, mac ? 'Cmd+' : 'Ctrl+').replace(/[a-z]$/, letter => letter.toUpperCase())
}

// Key names as the drawer compares them, and main for a key pressed in a frame: Mod, Ctrl, Alt, Shift and Meta in that
// order, then the key, a single character in lower case. Mod is Ctrl off macOS and Cmd on it, as CodeMirror reads it,
// so a binding and a key pressed name the same key whichever way a plugin spelled it

const ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta']
const lone = new Set(['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'OS'])

function named(mods: Set<string>, key: string): string {
  const base = key.length === 1 ? key.toLowerCase() : key
  return [...ORDER.filter(mod => mods.has(mod)), base].join('-')
}

// A key event's name, null for a modifier pressed alone
export function keyName(event: Pressed, mac: boolean): string | null {
  if (lone.has(event.key)) return null
  const mods = new Set<string>()
  if (mac ? event.metaKey : event.ctrlKey) mods.add('Mod')
  if (mac && event.ctrlKey) mods.add('Ctrl')
  if (!mac && event.metaKey) mods.add('Meta')
  if (event.altKey) mods.add('Alt')
  if (event.shiftKey) mods.add('Shift')
  return named(mods, event.key)
}

// A key a binding names, in the same form. Ctrl off macOS and Cmd on it are Mod
export function normalKey(spec: string, mac: boolean): string {
  const parts = spec.split(/-(?!$)/)
  const key = parts.pop() ?? ''
  const mods = new Set<string>()
  for (const part of parts) {
    if (part === 'Mod' || part === 'Cmd' || (mac ? part === 'Meta' : part === 'Ctrl')) mods.add('Mod')
    else mods.add(part)
  }
  return named(mods, key)
}
